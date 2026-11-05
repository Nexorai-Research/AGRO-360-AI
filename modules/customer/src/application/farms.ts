import { DomainError, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { acresGreater, parseFarm, parsePlot } from '../domain/agri.ts';
import { assertId, audit, emit, fieldError, notFound, staleVersion } from './common.ts';
import { getCustomer } from './customers.ts';

// UC-142 farm profile (plots with area, soil, irrigation, ownership), UC-337 several plots per farm, UC-338 several farms per farmer.
// Area is stored in acres (1 hectare = 2.4711 acres, 1 acre = 40 guntha). The survey number is stored masked only; a location is kept only with the farmer's consent and
// rounded to about 1 km (D3001). Archived farms and plots keep their history and still count for old crop cycles.

export interface PlotView {
  id: string;
  farmId: string;
  name: string;
  areaValue: string;
  areaUnit: string;
  areaAcres: string;
  soilType: string | null;
  irrigationSource: string | null;
  surveyNoMasked: string | null;
  ownership: string;
  geoLat: string | null;
  geoLng: string | null;
  geoConsent: boolean;
  status: string;
  version: number;
}
export interface FarmView {
  id: string;
  customerId: string;
  name: string;
  ownership: string;
  areaAcres: string | null;
  villageId: string | null;
  status: string;
  version: number;
  plotAcres: string;
  plots: PlotView[];
}
const PCOLS = `id, farm_id, name, area_value, area_unit, area_acres, soil_type, irrigation_source, survey_no_masked, ownership, geo_lat, geo_lng, geo_consent, status, version`;
const pview = (r: Record<string, unknown>, showGeo: boolean): PlotView => ({
  id: r.id as string,
  farmId: r.farm_id as string,
  name: r.name as string,
  areaValue: String(r.area_value),
  areaUnit: r.area_unit as string,
  areaAcres: String(r.area_acres),
  soilType: r.soil_type as string | null,
  irrigationSource: r.irrigation_source as string | null,
  surveyNoMasked: r.survey_no_masked as string | null,
  ownership: r.ownership as string,
  geoLat: showGeo && r.geo_lat !== null ? String(r.geo_lat) : null,
  geoLng: showGeo && r.geo_lng !== null ? String(r.geo_lng) : null,
  geoConsent: r.geo_consent as boolean,
  status: r.status as string,
  version: r.version as number,
});
const sumAcres = (rows: Record<string, unknown>[]): string =>
  toFixed(
    rows.reduce((a, r) => add(a, dec(String(r.area_acres))), 0n),
    4,
  );

export async function listFarms(tx: Tx, customerId: string, o: { includeArchived?: boolean; showGeo?: boolean } = {}): Promise<FarmView[]> {
  await getCustomer(tx, customerId);
  const farms = await tx.query(
    `SELECT id, customer_id, name, ownership, area_acres, village_id, status, version FROM customer.farm WHERE customer_id = $1 ${o.includeArchived ? '' : `AND status = 'ACTIVE'`} ORDER BY created_at, id`,
    [customerId],
  );
  const plots = await tx.query(
    `SELECT ${PCOLS} FROM customer.plot WHERE customer_id = $1 ${o.includeArchived ? '' : `AND status = 'ACTIVE'`} ORDER BY created_at, id`,
    [customerId],
  );
  return farms.rows.map((f) => {
    const mine = plots.rows.filter((p) => p.farm_id === f.id);
    return {
      id: f.id as string,
      customerId: f.customer_id as string,
      name: f.name as string,
      ownership: f.ownership as string,
      areaAcres: f.area_acres === null ? null : String(f.area_acres),
      villageId: f.village_id as string | null,
      status: f.status as string,
      version: f.version as number,
      plotAcres: sumAcres(mine.filter((p) => p.status === 'ACTIVE')),
      plots: mine.map((p) => pview(p, o.showGeo ?? false)),
    };
  });
}

async function farmRow(tx: Tx, customerId: string, farmId: string): Promise<Record<string, unknown>> {
  assertId(farmId, 'farm');
  const r = await tx.query(
    `SELECT id, customer_id, name, ownership, area_acres, village_id, status, version FROM customer.farm WHERE id = $1 AND customer_id = $2 FOR UPDATE`,
    [farmId, customerId],
  );
  if (!r.rows[0]) throw notFound('farm');
  return r.rows[0];
}
async function plotsAcres(tx: Tx, farmId: string, exceptPlotId?: string): Promise<string> {
  const r = await tx.query(`SELECT area_acres FROM customer.plot WHERE farm_id = $1 AND status = 'ACTIVE' AND ($2::uuid IS NULL OR id <> $2)`, [
    farmId,
    exceptPlotId ?? null,
  ]);
  return sumAcres(r.rows);
}
/** The plots of a farm cannot add up to more than the farm's own area (D3001 rule 1). */
function assertFits(farmArea: unknown, others: string, thisAcres: string, field: string): void {
  if (farmArea === null || farmArea === undefined) return;
  const total = toFixed(add(dec(others), dec(thisAcres)), 4);
  if (acresGreater(total, String(farmArea)))
    throw new DomainError('AREA_EXCEEDS_FARM', `${field}: the plots would add up to ${total} acres, more than the farm's ${farmArea} acres`, {
      errors: [{ field, message: `the plots would add up to ${total} acres, more than the farm's ${farmArea} acres` }],
    });
}

async function checkVillage(tx: Tx, id: string | null | undefined): Promise<void> {
  if (id && !(await tx.query(`SELECT 1 FROM customer.village WHERE id = $1`, [id])).rowCount)
    throw fieldError('villageId', 'is not a village of this franchise');
}
export async function createFarm(tx: Tx, customerId: string, body: unknown): Promise<FarmView> {
  const i = parseFarm(body, 'create');
  await getCustomer(tx, customerId);
  await checkVillage(tx, i.villageId);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.farm (tenant_id, id, customer_id, name, ownership, area_acres, village_id, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7)`,
    [id, customerId, i.name, i.ownership ?? 'OWNED', i.areaAcres ?? null, i.villageId ?? null, tx.ctx.actorId],
  );
  await audit(tx, 'customer.farm.create', 'customer.farm', id, { customerId });
  await emit(tx, 'Farm', id, 'FarmRegistered', { farmId: id, customerId });
  return (await listFarms(tx, customerId, { includeArchived: true })).find((f) => f.id === id)!;
}
export async function updateFarm(tx: Tx, customerId: string, farmId: string, body: unknown, expectedVersion: number): Promise<FarmView> {
  const i = parseFarm(body, 'update');
  const cur = await farmRow(tx, customerId, farmId);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version as number);
  await checkVillage(tx, i.villageId);
  const area = i.areaAcres !== undefined ? i.areaAcres : cur.area_acres;
  const have = await plotsAcres(tx, farmId);
  if (area !== null && area !== undefined && acresGreater(have, String(area)))
    throw fieldError('areaValue', `the active plots already add up to ${have} acres`, 'AREA_EXCEEDS_FARM');
  await tx.query(
    `UPDATE customer.farm SET name = $2, ownership = $3, area_acres = $4, village_id = $5, status = $6, version = version + 1, updated_at = now() WHERE id = $1`,
    [farmId, i.name ?? cur.name, i.ownership ?? cur.ownership, area ?? null, i.villageId !== undefined ? i.villageId : cur.village_id, i.status ?? cur.status],
  );
  await audit(tx, 'customer.farm.update', 'customer.farm', farmId, { fields: Object.keys(i) });
  return (await listFarms(tx, customerId, { includeArchived: true })).find((f) => f.id === farmId)!;
}

export async function createPlot(tx: Tx, customerId: string, body: unknown, showGeo = true): Promise<PlotView> {
  const i = parsePlot(body, 'create');
  await getCustomer(tx, customerId);
  let farmId = i.farmId ?? null;
  if (farmId) {
    const f = await farmRow(tx, customerId, farmId);
    if (f.status !== 'ACTIVE') throw fieldError('farmId', 'the farm is archived');
  } else {
    // UC-142: a plot can be added straight onto the customer; it lands on the first active farm, or on a new "Main farm".
    const f = await tx.query<{ id: string }>(`SELECT id FROM customer.farm WHERE customer_id = $1 AND status = 'ACTIVE' ORDER BY created_at, id LIMIT 1`, [
      customerId,
    ]);
    farmId = f.rows[0]?.id ?? uuidv7();
    if (!f.rows[0])
      await tx.query(
        `INSERT INTO customer.farm (tenant_id, id, customer_id, name, ownership, created_by) VALUES (shared.current_tenant(), $1,$2,'Main farm',$3,$4)`,
        [farmId, customerId, i.ownership ?? 'OWNED', tx.ctx.actorId],
      );
  }
  const farm = await farmRow(tx, customerId, farmId);
  assertFits(farm.area_acres, await plotsAcres(tx, farmId), i.areaAcres!, 'areaValue');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.plot (tenant_id, id, customer_id, farm_id, name, area_value, area_unit, area_acres, soil_type, irrigation_source, survey_no_masked, ownership, geo_lat, geo_lng, geo_consent, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      id,
      customerId,
      farmId,
      i.name,
      i.areaValue,
      i.areaUnit,
      i.areaAcres,
      i.soilType ?? null,
      i.irrigationSource ?? null,
      i.surveyNoMasked ?? null,
      i.ownership ?? 'OWNED',
      i.geoLat ?? null,
      i.geoLng ?? null,
      i.geoConsent ?? false,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'customer.plot.create', 'customer.plot', id, { customerId, acres: i.areaAcres });
  return getPlot(tx, customerId, id, showGeo);
}
export async function getPlot(tx: Tx, customerId: string, plotId: string, showGeo = true): Promise<PlotView> {
  assertId(plotId, 'plot');
  const r = await tx.query(`SELECT ${PCOLS} FROM customer.plot WHERE id = $1 AND customer_id = $2`, [plotId, customerId]);
  if (!r.rows[0]) throw notFound('plot');
  return pview(r.rows[0], showGeo);
}
export async function updatePlot(tx: Tx, customerId: string, plotId: string, body: unknown, expectedVersion: number, showGeo = true): Promise<PlotView> {
  const i = parsePlot(body, 'update');
  assertId(plotId, 'plot');
  const cur = (await tx.query(`SELECT ${PCOLS}, area_acres FROM customer.plot WHERE id = $1 AND customer_id = $2 FOR UPDATE`, [plotId, customerId])).rows[0];
  if (!cur) throw notFound('plot');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  let farmId = cur.farm_id as string;
  if (i.farmId && i.farmId !== farmId) {
    const f = await farmRow(tx, customerId, i.farmId);
    if (f.status !== 'ACTIVE') throw fieldError('farmId', 'the farm is archived');
    farmId = i.farmId;
  }
  const farm = await farmRow(tx, customerId, farmId);
  const acres = i.areaAcres ?? String(cur.area_acres);
  const status = i.status ?? cur.status;
  if (status === 'ACTIVE') assertFits(farm.area_acres, await plotsAcres(tx, farmId, plotId), acres, 'areaValue');
  if (
    status === 'ARCHIVED' &&
    (await tx.query(`SELECT 1 FROM customer.crop_plan WHERE plot_id = $1 AND status IN ('PLANNED','SOWN','GROWING')`, [plotId])).rowCount
  )
    throw new DomainError('PLOT_IN_USE', 'the plot has a crop that is still planned, sown or growing; finish or abandon it first');
  const geoTouched = i.geoLat !== undefined || i.geoLng !== undefined || i.geoConsent !== undefined;
  const consent = i.geoConsent ?? cur.geo_consent;
  const lat = i.geoLat !== undefined ? i.geoLat : cur.geo_lat;
  const lng = i.geoLng !== undefined ? i.geoLng : cur.geo_lng;
  // withdrawing the consent removes the stored location with it
  const keep = consent === true;
  await tx.query(
    `UPDATE customer.plot SET farm_id = $2, name = $3, area_value = $4, area_unit = $5, area_acres = $6, soil_type = $7, irrigation_source = $8, survey_no_masked = $9, ownership = $10,
       geo_lat = $11, geo_lng = $12, geo_consent = $13, status = $14, version = version + 1, updated_at = now() WHERE id = $1`,
    [
      plotId,
      farmId,
      i.name ?? cur.name,
      i.areaValue ?? cur.area_value,
      i.areaUnit ?? cur.area_unit,
      acres,
      i.soilType ?? cur.soil_type,
      i.irrigationSource ?? cur.irrigation_source,
      i.surveyNoMasked !== undefined ? i.surveyNoMasked : cur.survey_no_masked,
      i.ownership ?? cur.ownership,
      keep ? (lat ?? null) : null,
      keep ? (lng ?? null) : null,
      consent,
      status,
    ],
  );
  await audit(tx, 'customer.plot.update', 'customer.plot', plotId, { fields: Object.keys(i), geoChanged: geoTouched });
  return getPlot(tx, customerId, plotId, showGeo);
}

/** Total land of a customer (UC-142 acceptance: shown on the 360 view): active plots only, in acres. */
export async function landSummary(tx: Tx, customerId: string): Promise<{ farms: number; plots: number; totalAcres: string }> {
  const f = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM customer.farm WHERE customer_id = $1 AND status = 'ACTIVE'`, [customerId]);
  const p = await tx.query(`SELECT area_acres FROM customer.plot WHERE customer_id = $1 AND status = 'ACTIVE'`, [customerId]);
  return { farms: Number(f.rows[0]!.n), plots: p.rows.length, totalAcres: sumAcres(p.rows) };
}
