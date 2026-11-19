import { DomainError, UUID_RE, addDays, dec, toFixed, uuidv7 } from '#kernel';
import { scopeFilter } from './scope.ts';
import type { ScopeWho } from './scope.ts';
import type { Tx } from '#kernel';
import {
  acresGreater,
  canMove,
  deriveStage,
  parseCrop,
  parsePlan,
  parsePurchasePlan,
  parseStageLog,
  parseTransition,
  rangesOverlap,
  seasonOf,
  seasonWindow,
  previousSeason,
} from '../domain/agri.ts';
import type { PlanStatus, Season, StageDef } from '../domain/agri.ts';
import { assertId, audit, emit, fieldError, nameKeyOf, notFound, staleVersion, today } from './common.ts';
import { getCustomer } from './customers.ts';

// UC-143 seasonal crop plan, UC-339 crop-cycle history, UC-341 seasonal purchase plan, and the crop master of D3001. A crop plan is the cycle of one plot (or of the farmer when
// no plot is named): its status only moves forward, every move and every observed stage is logged, and the stage shown is derived from the sowing date and the crop master.

// ---- crop master ----------------------------------------------------------------------------------------------------------------------------------------------
export interface CropView {
  id: string;
  name: string;
  durationDays: number;
  seasons: string[];
  isLocal: boolean;
  source: string;
  reviewed: boolean;
  reviewedAt: string | null;
  status: string;
  stages: StageDef[];
  varieties: { id: string; name: string; durationDays: number | null }[];
}
async function cropViews(tx: Tx, where: string, params: unknown[]): Promise<CropView[]> {
  const c = await tx.query(
    `SELECT id, name, duration_days, seasons, is_local, source, to_char(reviewed_at, 'YYYY-MM-DD') AS reviewed_at, status FROM customer.crop ${where} ORDER BY lower(name)`,
    params,
  );
  if (!c.rows.length) return [];
  const ids = c.rows.map((x) => x.id as string);
  const st = await tx.query(`SELECT crop_id, seq, name, from_day FROM customer.crop_stage WHERE crop_id = ANY($1::uuid[]) ORDER BY crop_id, seq`, [ids]);
  const va = await tx.query(`SELECT id, crop_id, name, duration_days FROM customer.crop_variety WHERE crop_id = ANY($1::uuid[]) ORDER BY lower(name)`, [ids]);
  return c.rows.map((x) => ({
    id: x.id as string,
    name: x.name as string,
    durationDays: x.duration_days as number,
    seasons: x.seasons as string[],
    isLocal: x.is_local as boolean,
    source: x.source as string,
    reviewed: x.reviewed_at !== null,
    reviewedAt: x.reviewed_at as string | null,
    status: x.status as string,
    stages: st.rows.filter((s) => s.crop_id === x.id).map((s) => ({ seq: s.seq as number, name: s.name as string, fromDay: s.from_day as number })),
    varieties: va.rows
      .filter((v) => v.crop_id === x.id)
      .map((v) => ({ id: v.id as string, name: v.name as string, durationDays: v.duration_days as number | null })),
  }));
}
export async function listCrops(tx: Tx, f: { q?: string; season?: string; status?: string } = {}): Promise<CropView[]> {
  const p: unknown[] = [];
  const w: string[] = [];
  if (f.q?.trim()) {
    p.push(`%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    w.push(`name ILIKE $${p.length}`);
  }
  if (f.season) {
    p.push(f.season);
    w.push(`$${p.length} = ANY(seasons)`);
  }
  if (f.status) {
    p.push(f.status);
    w.push(`status = $${p.length}`);
  }
  return cropViews(tx, w.length ? `WHERE ${w.join(' AND ')}` : '', p);
}
export async function getCrop(tx: Tx, id: string): Promise<CropView> {
  assertId(id, 'crop');
  const r = await cropViews(tx, 'WHERE id = $1', [id]);
  if (!r[0]) throw notFound('crop');
  return r[0];
}
/** Four generic stages by share of the duration - used only when a local crop is added without stage definitions. They are flagged unreviewed like the crop itself. */
const genericStages = (days: number): { name: string; fromDay: number }[] => [
  { name: 'Germination and establishment', fromDay: 0 },
  { name: 'Vegetative growth', fromDay: Math.floor((days * 25) / 100) },
  { name: 'Flowering and fruiting', fromDay: Math.floor((days * 55) / 100) },
  { name: 'Maturity and harvest', fromDay: Math.floor((days * 85) / 100) },
];
/** UC-143 alternative: a crop that is not in the master is added locally. Local crops are unreviewed until someone with the reference-data permission reviews them. */
export async function createCrop(tx: Tx, body: unknown): Promise<CropView> {
  const i = parseCrop(body);
  if ((await tx.query(`SELECT 1 FROM customer.crop WHERE name_key = $1`, [nameKeyOf(i.name)])).rowCount)
    throw fieldError('name', 'a crop with this name exists', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.crop (tenant_id, id, name, name_key, duration_days, seasons, is_local, source) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,true,'Added locally by this franchise')`,
    [id, i.name, nameKeyOf(i.name), i.durationDays, i.seasons],
  );
  const stages = i.stages ?? genericStages(i.durationDays);
  for (const [n, s] of stages.entries())
    await tx.query(`INSERT INTO customer.crop_stage (tenant_id, crop_id, seq, name, from_day) VALUES (shared.current_tenant(), $1,$2,$3,$4)`, [
      id,
      n + 1,
      s.name,
      s.fromDay,
    ]);
  for (const v of i.varieties ?? [])
    await tx.query(
      `INSERT INTO customer.crop_variety (tenant_id, id, crop_id, name, name_key, duration_days) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5)`,
      [uuidv7(), id, v.name, nameKeyOf(v.name), v.durationDays ?? null],
    );
  await audit(tx, 'customer.crop.create', 'customer.crop', id, { name: i.name, local: true });
  return getCrop(tx, id);
}
export async function addVariety(tx: Tx, cropId: string, body: unknown): Promise<CropView> {
  assertId(cropId, 'crop');
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const i = parseCrop({ name: 'x-variety-holder', durationDays: 1, varieties: [b] });
  const v = i.varieties![0]!;
  await getCrop(tx, cropId);
  if ((await tx.query(`SELECT 1 FROM customer.crop_variety WHERE crop_id = $1 AND name_key = $2`, [cropId, nameKeyOf(v.name)])).rowCount)
    throw fieldError('name', 'this variety exists', 'DUPLICATE');
  await tx.query(`INSERT INTO customer.crop_variety (tenant_id, id, crop_id, name, name_key, duration_days) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5)`, [
    uuidv7(),
    cropId,
    v.name,
    nameKeyOf(v.name),
    v.durationDays ?? null,
  ]);
  await audit(tx, 'customer.crop.variety', 'customer.crop', cropId, { name: v.name });
  return getCrop(tx, cropId);
}
/** Marks a crop's reference data as reviewed (D3001 rule 5), optionally correcting the duration, seasons and stages in the same step. */
export async function reviewCrop(tx: Tx, id: string, body: unknown): Promise<CropView> {
  assertId(id, 'crop');
  const cur = await getCrop(tx, id);
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const corrected = Object.keys(b).some((k) => ['durationDays', 'seasons', 'stages'].includes(k));
  if (corrected) {
    const i = parseCrop({ name: cur.name, durationDays: cur.durationDays, seasons: cur.seasons, ...b });
    await tx.query(`UPDATE customer.crop SET duration_days = $2, seasons = $3, version = version + 1 WHERE id = $1`, [id, i.durationDays, i.seasons]);
    if (i.stages) {
      await tx.query(`DELETE FROM customer.crop_stage WHERE crop_id = $1`, [id]);
      for (const [n, s] of i.stages.entries())
        await tx.query(`INSERT INTO customer.crop_stage (tenant_id, crop_id, seq, name, from_day) VALUES (shared.current_tenant(), $1,$2,$3,$4)`, [
          id,
          n + 1,
          s.name,
          s.fromDay,
        ]);
    }
  }
  await tx.query(`UPDATE customer.crop SET reviewed_at = (now() AT TIME ZONE 'Asia/Kolkata')::date, reviewed_by = $2 WHERE id = $1`, [id, tx.ctx.actorId]);
  await audit(tx, 'customer.crop.review', 'customer.crop', id, { corrected });
  return getCrop(tx, id);
}
export async function setCropStatus(tx: Tx, id: string, status: unknown): Promise<CropView> {
  assertId(id, 'crop');
  if (status !== 'ACTIVE' && status !== 'INACTIVE') throw fieldError('status', 'must be ACTIVE or INACTIVE');
  if (!(await tx.query(`UPDATE customer.crop SET status = $2, version = version + 1 WHERE id = $1 RETURNING id`, [id, status])).rowCount)
    throw notFound('crop');
  await audit(tx, 'customer.crop.status', 'customer.crop', id, { status });
  return getCrop(tx, id);
}

// ---- crop plans / cycles ------------------------------------------------------------------------------------------------------------------------------------
export interface PlanView {
  id: string;
  customerId: string;
  season: string;
  seasonYear: number;
  cropId: string;
  cropName: string;
  varietyId: string | null;
  varietyName: string | null;
  plotId: string | null;
  plotName: string | null;
  areaAcres: string;
  sowingDate: string;
  expectedHarvestDate: string;
  actualHarvestDate: string | null;
  yieldQty: string | null;
  yieldUnit: string | null;
  status: PlanStatus;
  stage: string | null;
  daysToHarvest: number | null;
  intercrop: boolean;
  notes: string | null;
  version: number;
}
const PLAN_SELECT = `SELECT p.id, p.customer_id, p.season, p.season_year, p.crop_id, c.name AS crop_name, p.variety_id, v.name AS variety_name, p.plot_id, pl.name AS plot_name, p.area_acres,
    to_char(p.sowing_date,'YYYY-MM-DD') AS sowing_date, to_char(p.expected_harvest_date,'YYYY-MM-DD') AS expected_harvest_date, to_char(p.actual_harvest_date,'YYYY-MM-DD') AS actual_harvest_date,
    p.yield_qty, p.yield_unit, p.status, p.intercrop, p.notes, p.version
  FROM customer.crop_plan p JOIN customer.crop c ON c.tenant_id = p.tenant_id AND c.id = p.crop_id
  LEFT JOIN customer.crop_variety v ON v.tenant_id = p.tenant_id AND v.id = p.variety_id
  LEFT JOIN customer.plot pl ON pl.tenant_id = p.tenant_id AND pl.id = p.plot_id`;
async function stagesOf(tx: Tx, cropIds: string[]): Promise<Map<string, StageDef[]>> {
  const m = new Map<string, StageDef[]>();
  if (!cropIds.length) return m;
  const r = await tx.query(`SELECT crop_id, seq, name, from_day FROM customer.crop_stage WHERE crop_id = ANY($1::uuid[]) ORDER BY crop_id, seq`, [cropIds]);
  for (const s of r.rows) {
    const k = s.crop_id as string;
    m.set(k, [...(m.get(k) ?? []), { seq: s.seq as number, name: s.name as string, fromDay: s.from_day as number }]);
  }
  return m;
}
async function planViews(tx: Tx, rows: Record<string, unknown>[], onDate: string): Promise<PlanView[]> {
  const stages = await stagesOf(tx, [...new Set(rows.map((r) => r.crop_id as string))]);
  return rows.map((r) => {
    const status = r.status as PlanStatus;
    const harvest = r.expected_harvest_date as string;
    const open = status === 'PLANNED' || status === 'SOWN' || status === 'GROWING';
    return {
      id: r.id as string,
      customerId: r.customer_id as string,
      season: r.season as string,
      seasonYear: r.season_year as number,
      cropId: r.crop_id as string,
      cropName: r.crop_name as string,
      varietyId: r.variety_id as string | null,
      varietyName: r.variety_name as string | null,
      plotId: r.plot_id as string | null,
      plotName: r.plot_name as string | null,
      areaAcres: String(r.area_acres),
      sowingDate: r.sowing_date as string,
      expectedHarvestDate: harvest,
      actualHarvestDate: r.actual_harvest_date as string | null,
      yieldQty: r.yield_qty === null ? null : String(r.yield_qty),
      yieldUnit: r.yield_unit as string | null,
      status,
      stage: deriveStage(stages.get(r.crop_id as string) ?? [], r.sowing_date as string, onDate, status),
      daysToHarvest: open ? Math.round((Date.parse(harvest) - Date.parse(onDate)) / 86_400_000) : null,
      intercrop: r.intercrop as boolean,
      notes: r.notes as string | null,
      version: r.version as number,
    };
  });
}
export async function listPlans(tx: Tx, customerId: string, f: { season?: string; year?: number; status?: string; plotId?: string } = {}): Promise<PlanView[]> {
  await getCustomer(tx, customerId);
  const p: unknown[] = [customerId];
  const w = ['p.customer_id = $1'];
  if (f.season) {
    p.push(f.season);
    w.push(`p.season = $${p.length}`);
  }
  if (f.year) {
    p.push(f.year);
    w.push(`p.season_year = $${p.length}`);
  }
  if (f.status) {
    p.push(f.status);
    w.push(`p.status = $${p.length}`);
  }
  if (f.plotId) {
    p.push(f.plotId);
    w.push(`p.plot_id::text = $${p.length}`);
  }
  const r = await tx.query(`${PLAN_SELECT} WHERE ${w.join(' AND ')} ORDER BY p.sowing_date DESC, p.id DESC`, p);
  return planViews(tx, r.rows, await today(tx));
}
export async function getPlan(tx: Tx, customerId: string, planId: string): Promise<PlanView> {
  assertId(planId, 'crop plan');
  const r = await tx.query(`${PLAN_SELECT} WHERE p.id = $1 AND p.customer_id = $2`, [planId, customerId]);
  if (!r.rows[0]) throw notFound('crop plan');
  return (await planViews(tx, r.rows, await today(tx)))[0]!;
}

interface PlanFacts {
  cropId: string;
  varietyId: string | null;
  plotId: string | null;
  areaAcres: string;
  sowingDate: string;
  expectedHarvestDate: string;
  intercrop: boolean;
}
/** Everything a plan has to satisfy: an active crop, a variety of that crop, a plot of this customer, area within the plot, and no overlapping cycle on the same plot (intercropping excepted). */
async function checkPlan(tx: Tx, customerId: string, f: PlanFacts, exceptId?: string): Promise<void> {
  const crop = (await tx.query(`SELECT status FROM customer.crop WHERE id = $1`, [f.cropId])).rows[0];
  if (!crop) throw fieldError('cropId', 'is not a crop of this franchise');
  if (crop.status !== 'ACTIVE') throw fieldError('cropId', 'the crop is inactive');
  if (f.varietyId && !(await tx.query(`SELECT 1 FROM customer.crop_variety WHERE id = $1 AND crop_id = $2`, [f.varietyId, f.cropId])).rowCount)
    throw fieldError('varietyId', 'is not a variety of this crop');
  if (f.plotId) {
    const plot = (await tx.query(`SELECT area_acres, status FROM customer.plot WHERE id = $1 AND customer_id = $2`, [f.plotId, customerId])).rows[0];
    if (!plot) throw fieldError('plotId', 'is not a plot of this customer');
    if (plot.status !== 'ACTIVE') throw fieldError('plotId', 'the plot is archived');
    if (acresGreater(f.areaAcres, String(plot.area_acres)))
      throw new DomainError('AREA_EXCEEDS_PLOT', `areaValue: the crop area (${f.areaAcres} acres) cannot exceed the plot (${plot.area_acres} acres)`, {
        errors: [{ field: 'areaValue', message: `the crop area (${f.areaAcres} acres) cannot exceed the plot (${plot.area_acres} acres)` }],
      });
    const others = await tx.query(
      `SELECT c.name, to_char(p.sowing_date,'YYYY-MM-DD') AS s, to_char(coalesce(p.actual_harvest_date, p.expected_harvest_date),'YYYY-MM-DD') AS e, p.intercrop
         FROM customer.crop_plan p JOIN customer.crop c ON c.tenant_id = p.tenant_id AND c.id = p.crop_id
        WHERE p.plot_id = $1 AND p.status <> 'ABANDONED' AND ($2::uuid IS NULL OR p.id <> $2)`,
      [f.plotId, exceptId ?? null],
    );
    for (const o of others.rows)
      if (rangesOverlap(f.sowingDate, f.expectedHarvestDate, o.s as string, o.e as string) && !(f.intercrop && o.intercrop))
        throw new DomainError('CROP_OVERLAP', `this plot already has ${o.name} from ${o.s} to ${o.e}; mark both as intercrop if they grow together`, {
          errors: [{ field: 'plotId', message: `this plot already has ${o.name} from ${o.s} to ${o.e}; mark both as intercrop if they grow together` }],
        });
  }
}
async function durationOf(tx: Tx, cropId: string, varietyId: string | null | undefined): Promise<number> {
  const r = (
    await tx.query<{ d: number }>(
      `SELECT coalesce((SELECT duration_days FROM customer.crop_variety WHERE id = $2 AND crop_id = $1), c.duration_days) AS d FROM customer.crop c WHERE c.id = $1`,
      [cropId, varietyId ?? null],
    )
  ).rows[0];
  if (!r) throw fieldError('cropId', 'is not a crop of this franchise');
  return r.d;
}

export async function createPlan(tx: Tx, customerId: string, body: unknown): Promise<PlanView> {
  const i = parsePlan(body, 'create');
  await getCustomer(tx, customerId);
  const duration = await durationOf(tx, i.cropId!, i.varietyId);
  const harvest = i.expectedHarvestDate ?? addDays(i.sowingDate!, duration);
  const facts: PlanFacts = {
    cropId: i.cropId!,
    varietyId: i.varietyId ?? null,
    plotId: i.plotId ?? null,
    areaAcres: i.areaAcres!,
    sowingDate: i.sowingDate!,
    expectedHarvestDate: harvest,
    intercrop: i.intercrop ?? false,
  };
  await checkPlan(tx, customerId, facts);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.crop_plan (tenant_id, id, customer_id, season, season_year, crop_id, variety_id, plot_id, area_acres, sowing_date, expected_harvest_date, intercrop, notes, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11,$12,$13)`,
    [
      id,
      customerId,
      i.season,
      i.seasonYear,
      facts.cropId,
      facts.varietyId,
      facts.plotId,
      facts.areaAcres,
      facts.sowingDate,
      harvest,
      facts.intercrop,
      i.notes ?? null,
      tx.ctx.actorId,
    ],
  );
  await tx.query(
    `INSERT INTO customer.crop_plan_log (tenant_id, id, plan_id, kind, to_status, observed_on, recorded_by) VALUES (shared.current_tenant(), $1,$2,'STATUS','PLANNED',$3::date,$4)`,
    [uuidv7(), id, await today(tx), tx.ctx.actorId],
  );
  await audit(tx, 'customer.crop_plan.create', 'customer.crop_plan', id, { customerId });
  await emit(tx, 'CropPlan', id, 'CropPlanUpdated', { cropPlanId: id, customerId, status: 'PLANNED' });
  return getPlan(tx, customerId, id);
}
export async function updatePlan(tx: Tx, customerId: string, planId: string, body: unknown, expectedVersion: number): Promise<PlanView> {
  const i = parsePlan(body, 'update');
  const cur = await getPlan(tx, customerId, planId);
  await tx.query(`SELECT 1 FROM customer.crop_plan WHERE id = $1 FOR UPDATE`, [planId]);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status === 'HARVESTED' || cur.status === 'ABANDONED')
    throw new DomainError('INVALID_TRANSITION', 'a harvested or abandoned crop cannot be edited; it is history');
  const cropId = i.cropId ?? cur.cropId;
  const varietyId = i.varietyId !== undefined ? i.varietyId : cur.varietyId;
  const sowing = i.sowingDate ?? cur.sowingDate;
  const harvest =
    i.expectedHarvestDate ??
    (i.sowingDate || i.cropId || i.varietyId !== undefined ? addDays(sowing, await durationOf(tx, cropId, varietyId)) : cur.expectedHarvestDate);
  const facts: PlanFacts = {
    cropId,
    varietyId,
    plotId: i.plotId !== undefined ? i.plotId : cur.plotId,
    areaAcres: i.areaAcres ?? cur.areaAcres,
    sowingDate: sowing,
    expectedHarvestDate: harvest,
    intercrop: i.intercrop ?? cur.intercrop,
  };
  await checkPlan(tx, customerId, facts, planId);
  await tx.query(
    `UPDATE customer.crop_plan SET season = $2, season_year = $3, crop_id = $4, variety_id = $5, plot_id = $6, area_acres = $7, sowing_date = $8::date, expected_harvest_date = $9::date,
       intercrop = $10, notes = $11, version = version + 1, updated_at = now() WHERE id = $1`,
    [
      planId,
      i.season ?? cur.season,
      i.seasonYear ?? cur.seasonYear,
      cropId,
      varietyId,
      facts.plotId,
      facts.areaAcres,
      sowing,
      harvest,
      facts.intercrop,
      i.notes !== undefined ? i.notes : cur.notes,
    ],
  );
  await audit(tx, 'customer.crop_plan.update', 'customer.crop_plan', planId, { fields: Object.keys(i) });
  await emit(tx, 'CropPlan', planId, 'CropPlanUpdated', { cropPlanId: planId, customerId, status: cur.status });
  return getPlan(tx, customerId, planId);
}
/** UC-339: planned -> sown -> growing -> harvested (or abandoned). Never backwards; every move is a log row. */
export async function transitionPlan(tx: Tx, customerId: string, planId: string, body: unknown): Promise<PlanView> {
  const i = parseTransition(body);
  const cur = await getPlan(tx, customerId, planId);
  await tx.query(`SELECT 1 FROM customer.crop_plan WHERE id = $1 FOR UPDATE`, [planId]);
  if (!canMove(cur.status, i.status))
    throw new DomainError('INVALID_TRANSITION', `a crop that is ${cur.status.toLowerCase()} cannot become ${i.status.toLowerCase()}`);
  const t = await today(tx);
  const on = i.date ?? t;
  if (on > t) throw fieldError('date', 'cannot be in the future');
  if (i.status === 'HARVESTED' && on < cur.sowingDate) throw fieldError('date', 'the harvest cannot be before the sowing date');
  await tx.query(
    `UPDATE customer.crop_plan SET status = $2, actual_harvest_date = $3::date, yield_qty = $4, yield_unit = $5, sowing_date = CASE WHEN $2 = 'SOWN' AND $6::date IS NOT NULL THEN $6::date ELSE sowing_date END,
       version = version + 1, updated_at = now() WHERE id = $1`,
    [planId, i.status, i.status === 'HARVESTED' ? on : null, i.yieldQty ?? null, i.yieldUnit ?? null, i.status === 'SOWN' ? on : null],
  );
  await tx.query(
    `INSERT INTO customer.crop_plan_log (tenant_id, id, plan_id, kind, from_status, to_status, observed_on, note, recorded_by) VALUES (shared.current_tenant(), $1,$2,'STATUS',$3,$4,$5::date,$6,$7)`,
    [uuidv7(), planId, cur.status, i.status, on, i.note ?? null, tx.ctx.actorId],
  );
  await audit(tx, 'customer.crop_plan.transition', 'customer.crop_plan', planId, { from: cur.status, to: i.status });
  await emit(tx, 'CropPlan', planId, i.status === 'HARVESTED' ? 'CropCycleHarvested' : i.status === 'SOWN' ? 'CropCycleStarted' : 'CropPlanUpdated', {
    cropPlanId: planId,
    customerId,
    status: i.status,
  });
  return getPlan(tx, customerId, planId);
}
/** A stage observed in the field. The name must be one of the crop's own stages (the master, not free text); it is history, never a status change. */
export async function logPlanStage(tx: Tx, customerId: string, planId: string, body: unknown): Promise<PlanLogView[]> {
  const i = parseStageLog(body);
  const cur = await getPlan(tx, customerId, planId);
  const stages = (await stagesOf(tx, [cur.cropId])).get(cur.cropId) ?? [];
  if (!stages.some((s) => s.name.toLowerCase() === i.stage.toLowerCase()))
    throw fieldError('stage', `must be a stage of ${cur.cropName}: ${stages.map((s) => s.name).join(', ')}`);
  if (i.observedOn > (await today(tx))) throw fieldError('observedOn', 'cannot be in the future');
  await tx.query(
    `INSERT INTO customer.crop_plan_log (tenant_id, id, plan_id, kind, stage, observed_on, note, recorded_by) VALUES (shared.current_tenant(), $1,$2,'STAGE',$3,$4::date,$5,$6)`,
    [uuidv7(), planId, stages.find((s) => s.name.toLowerCase() === i.stage.toLowerCase())!.name, i.observedOn, i.note, tx.ctx.actorId],
  );
  await audit(tx, 'customer.crop_plan.stage', 'customer.crop_plan', planId, { stage: i.stage });
  return planLog(tx, customerId, planId);
}
export interface PlanLogView {
  id: string;
  kind: string;
  fromStatus: string | null;
  toStatus: string | null;
  stage: string | null;
  observedOn: string;
  note: string | null;
  recordedAt: string;
}
export async function planLog(tx: Tx, customerId: string, planId: string): Promise<PlanLogView[]> {
  await getPlan(tx, customerId, planId);
  const r = await tx.query(
    `SELECT id, kind, from_status, to_status, stage, to_char(observed_on,'YYYY-MM-DD') AS observed_on, note, recorded_at FROM customer.crop_plan_log WHERE plan_id = $1 ORDER BY recorded_at, id`,
    [planId],
  );
  return r.rows.map((x) => ({
    id: x.id as string,
    kind: x.kind as string,
    fromStatus: x.from_status as string | null,
    toStatus: x.to_status as string | null,
    stage: x.stage as string | null,
    observedOn: x.observed_on as string,
    note: x.note as string | null,
    recordedAt: new Date(x.recorded_at as string).toISOString(),
  }));
}

/** The plot's crop history across seasons, newest first (UC-339: an unbroken, auditable cycle history). */
export async function plotHistory(tx: Tx, customerId: string, plotId: string): Promise<PlanView[]> {
  assertId(plotId, 'plot');
  if (!(await tx.query(`SELECT 1 FROM customer.plot WHERE id = $1 AND customer_id = $2`, [plotId, customerId])).rowCount) throw notFound('plot');
  return listPlans(tx, customerId, { plotId });
}

/**
 * The expected harvest of the customer's current crop, used by M09 for crop-linked credit terms (UC-162): the earliest harvest on or after `onDate` among
 * planned, sown or growing crops. Null when the customer has no such crop.
 */
export async function expectedHarvestFor(tx: Tx, customerId: string, onDate: string): Promise<string | null> {
  if (!UUID_RE.test(customerId)) return null;
  const r = await tx.query<{ d: string }>(
    `SELECT to_char(min(expected_harvest_date), 'YYYY-MM-DD') AS d FROM customer.crop_plan WHERE customer_id = $1 AND status IN ('PLANNED','SOWN','GROWING') AND expected_harvest_date >= $2::date`,
    [customerId, onDate],
  );
  return r.rows[0]?.d ?? null;
}
/** Crops being grown now (sown or growing) - the "current crops" card of the 360 view. */
export async function currentCrops(tx: Tx, customerId: string): Promise<PlanView[]> {
  const all = await listPlans(tx, customerId);
  return all.filter((p) => p.status === 'SOWN' || p.status === 'GROWING');
}

// ---- UC-341 seasonal purchase plan --------------------------------------------------------------------------------------------------------------------------
export interface PurchasePlanLine {
  id: string;
  skuId: string | null;
  description: string;
  qty: string;
  neededBy: string | null;
  confirmed: boolean;
}
export interface PurchasePlanView {
  id: string;
  customerId: string;
  season: string;
  seasonYear: number;
  status: string;
  notes: string | null;
  version: number;
  lines: PurchasePlanLine[];
}
async function ppViews(tx: Tx, rows: Record<string, unknown>[]): Promise<PurchasePlanView[]> {
  if (!rows.length) return [];
  const ls = await tx.query(
    `SELECT id, plan_id, sku_id, description, qty, to_char(needed_by,'YYYY-MM-DD') AS needed_by, confirmed FROM customer.purchase_plan_line WHERE plan_id = ANY($1::uuid[]) ORDER BY needed_by NULLS LAST, description`,
    [rows.map((r) => r.id as string)],
  );
  return rows.map((r) => ({
    id: r.id as string,
    customerId: r.customer_id as string,
    season: r.season as string,
    seasonYear: r.season_year as number,
    status: r.status as string,
    notes: r.notes as string | null,
    version: r.version as number,
    lines: ls.rows
      .filter((l) => l.plan_id === r.id)
      .map((l) => ({
        id: l.id as string,
        skuId: l.sku_id as string | null,
        description: l.description as string,
        qty: String(l.qty),
        neededBy: l.needed_by as string | null,
        confirmed: l.confirmed as boolean,
      })),
  }));
}
export async function listPurchasePlans(tx: Tx, customerId: string): Promise<PurchasePlanView[]> {
  await getCustomer(tx, customerId);
  return ppViews(
    tx,
    (
      await tx.query(
        `SELECT id, customer_id, season, season_year, status, notes, version FROM customer.purchase_plan WHERE customer_id = $1 ORDER BY season_year DESC, created_at DESC`,
        [customerId],
      )
    ).rows,
  );
}
export async function getPurchasePlan(tx: Tx, customerId: string, id: string): Promise<PurchasePlanView> {
  assertId(id, 'purchase plan');
  const r = await tx.query(
    `SELECT id, customer_id, season, season_year, status, notes, version FROM customer.purchase_plan WHERE id = $1 AND customer_id = $2`,
    [id, customerId],
  );
  if (!r.rows[0]) throw notFound('purchase plan');
  return (await ppViews(tx, r.rows))[0]!;
}
async function writeLines(
  tx: Tx,
  planId: string,
  lines: { skuId?: string | null; description: string; qty: string; neededBy?: string | null }[],
): Promise<void> {
  await tx.query(`DELETE FROM customer.purchase_plan_line WHERE plan_id = $1`, [planId]);
  for (const l of lines)
    await tx.query(
      `INSERT INTO customer.purchase_plan_line (tenant_id, id, plan_id, sku_id, description, qty, needed_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6::date)`,
      [uuidv7(), planId, l.skuId ?? null, l.description, l.qty, l.neededBy ?? null],
    );
}
export async function createPurchasePlan(tx: Tx, customerId: string, body: unknown): Promise<PurchasePlanView> {
  const i = parsePurchasePlan(body, 'create');
  await getCustomer(tx, customerId);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.purchase_plan (tenant_id, id, customer_id, season, season_year, notes, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6)`,
    [id, customerId, i.season, i.seasonYear, i.notes ?? null, tx.ctx.actorId],
  );
  await writeLines(tx, id, i.lines ?? []);
  await audit(tx, 'customer.purchase_plan.create', 'customer.purchase_plan', id, { customerId });
  return getPurchasePlan(tx, customerId, id);
}
export async function updatePurchasePlan(tx: Tx, customerId: string, id: string, body: unknown, expectedVersion: number): Promise<PurchasePlanView> {
  const i = parsePurchasePlan(body, 'update');
  const cur = await getPurchasePlan(tx, customerId, id);
  await tx.query(`SELECT 1 FROM customer.purchase_plan WHERE id = $1 FOR UPDATE`, [id]);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'only a draft plan can be edited; the farmer has already confirmed this one');
  await tx.query(`UPDATE customer.purchase_plan SET season = $2, season_year = $3, notes = $4, version = version + 1, updated_at = now() WHERE id = $1`, [
    id,
    i.season ?? cur.season,
    i.seasonYear ?? cur.seasonYear,
    i.notes !== undefined ? i.notes : cur.notes,
  ]);
  if (i.lines) await writeLines(tx, id, i.lines);
  await audit(tx, 'customer.purchase_plan.update', 'customer.purchase_plan', id, { fields: Object.keys(i) });
  return getPurchasePlan(tx, customerId, id);
}
/** A draft plan is non-binding and can be removed outright (a confirmed one is closed instead, so the farmer's commitment stays on record). */
export async function deletePurchasePlan(tx: Tx, customerId: string, id: string): Promise<{ id: string }> {
  const cur = await getPurchasePlan(tx, customerId, id);
  await tx.query(`SELECT 1 FROM customer.purchase_plan WHERE id = $1 FOR UPDATE`, [id]);
  if (cur.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'only a draft plan can be deleted; close a confirmed plan instead');
  await tx.query(`DELETE FROM customer.purchase_plan_line WHERE plan_id = $1`, [id]);
  await tx.query(`DELETE FROM customer.purchase_plan WHERE id = $1`, [id]);
  await audit(tx, 'customer.purchase_plan.delete', 'customer.purchase_plan', id, { customerId });
  return { id };
}
/** The farmer confirms the items and timing (UC-341 step 3). The plan stays non-binding: nothing is reserved or ordered. */
export async function setPurchasePlanStatus(tx: Tx, customerId: string, id: string, status: unknown): Promise<PurchasePlanView> {
  if (status !== 'CONFIRMED' && status !== 'CLOSED') throw fieldError('status', 'must be CONFIRMED or CLOSED');
  const cur = await getPurchasePlan(tx, customerId, id);
  const ok = (cur.status === 'DRAFT' && status === 'CONFIRMED') || (cur.status === 'CONFIRMED' && status === 'CLOSED');
  if (!ok) throw new DomainError('INVALID_TRANSITION', `a ${cur.status.toLowerCase()} plan cannot become ${String(status).toLowerCase()}`);
  if (status === 'CONFIRMED' && cur.lines.length === 0) throw fieldError('lines', 'add at least one item before confirming');
  await tx.query(`UPDATE customer.purchase_plan SET status = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, status]);
  if (status === 'CONFIRMED') await tx.query(`UPDATE customer.purchase_plan_line SET confirmed = true WHERE plan_id = $1`, [id]);
  await audit(tx, 'customer.purchase_plan.status', 'customer.purchase_plan', id, { status });
  await emit(tx, 'PurchasePlan', id, 'PurchasePlanChanged', { purchasePlanId: id, customerId, status });
  return getPurchasePlan(tx, customerId, id);
}
/** Planned vs bought, per line: `actualBySku` is what the customer bought in the season (from M07, passed in by the API). Lines without a product have no actual. */
export function planVariation(
  plan: PurchasePlanView,
  actualBySku: ReadonlyMap<string, string>,
): { lineId: string; description: string; planned: string; actual: string | null; variation: string | null }[] {
  return plan.lines.map((l) => {
    const actual = l.skuId ? (actualBySku.get(l.skuId) ?? '0') : null;
    return {
      lineId: l.id,
      description: l.description,
      planned: l.qty,
      actual,
      variation: actual === null ? null : toFixed(dec(actual) - dec(l.qty), 3),
    };
  });
}
/** The date window of a plan's season, for matching actual purchases. Perennial plans cover their calendar year. */
export function planWindow(season: string, year: number): { from: string; to: string } {
  if (season === 'PERENNIAL') return { from: `${year}-01-01`, to: `${year}-12-31` };
  return seasonWindow(season as Exclude<Season, 'PERENNIAL'>, year);
}
/** Demand estimate (UC-341 step 4): what the confirmed plans of a season will need, by product, optionally for one village or territory. */
export async function demandEstimate(
  tx: Tx,
  f: { season: string; year: number; villageId?: string; territoryId?: string; includeDraft?: boolean; scope?: ScopeWho },
): Promise<{ skuId: string | null; description: string; qty: string; farmers: number }[]> {
  const p: unknown[] = [f.season, f.year];
  let join = '';
  const w = [`pp.season = $1`, `pp.season_year = $2`, f.includeDraft ? `pp.status IN ('DRAFT','CONFIRMED')` : `pp.status = 'CONFIRMED'`];
  if (f.villageId) {
    p.push(f.villageId);
    w.push(`c.village_id::text = $${p.length}`);
  }
  if (f.territoryId) {
    p.push(f.territoryId);
    join = ` JOIN customer.territory_village tv ON tv.tenant_id = c.tenant_id AND tv.village_id = c.village_id`;
    w.push(`tv.territory_id::text = $${p.length}`);
  }
  if (f.scope) w.push(scopeFilter(f.scope, p, 'pp.customer_id'));
  const r = await tx.query(
    `SELECT l.sku_id, min(l.description) AS description, sum(l.qty) AS qty, count(DISTINCT pp.customer_id) AS farmers
       FROM customer.purchase_plan pp JOIN customer.purchase_plan_line l ON l.tenant_id = pp.tenant_id AND l.plan_id = pp.id
       JOIN customer.customer c ON c.tenant_id = pp.tenant_id AND c.id = pp.customer_id${join}
      WHERE ${w.join(' AND ')} GROUP BY l.sku_id, CASE WHEN l.sku_id IS NULL THEN lower(l.description) END ORDER BY description`,
    p,
  );
  return r.rows.map((x) => ({ skuId: x.sku_id as string | null, description: x.description as string, qty: String(x.qty), farmers: Number(x.farmers) }));
}
/** Confirmed plan lines needed within the next `days` days - the feed for purchase reminders (sent through M14 once it exists). */
export async function upcomingNeeds(
  tx: Tx,
  days: number,
): Promise<{ customerId: string; planId: string; description: string; qty: string; neededBy: string }[]> {
  const t = await today(tx);
  const r = await tx.query(
    `SELECT pp.customer_id, pp.id AS plan_id, l.description, l.qty, to_char(l.needed_by,'YYYY-MM-DD') AS needed_by FROM customer.purchase_plan pp
       JOIN customer.purchase_plan_line l ON l.tenant_id = pp.tenant_id AND l.plan_id = pp.id WHERE pp.status = 'CONFIRMED' AND l.needed_by BETWEEN $1::date AND $2::date ORDER BY l.needed_by`,
    [t, addDays(t, days)],
  );
  return r.rows.map((x) => ({
    customerId: x.customer_id as string,
    planId: x.plan_id as string,
    description: x.description as string,
    qty: String(x.qty),
    neededBy: x.needed_by as string,
  }));
}

/** The season a date falls in plus the previous one - the two windows of the 360 purchase summary (this season, last season). */
export function seasonPair(date: string): {
  current: { season: string; year: number; from: string; to: string };
  previous: { season: string; year: number; from: string; to: string };
} {
  const cur = seasonOf(date);
  const prev = previousSeason(cur.season, cur.year);
  return { current: { ...cur, ...seasonWindow(cur.season, cur.year) }, previous: { ...prev, ...seasonWindow(prev.season, prev.year) } };
}
