import { DomainError, cmp, dec, mul, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { listHsnMap, resolveHsnTax, taxRateOn } from '#org';
import {
  internalEan13,
  isInternalEan13,
  isValidEan13,
  parseBarcode,
  parseBulkTax,
  parseComposition,
  parseUnits,
  quantityFitsPrecision,
  decimalPlaces,
  taxGapMessage,
} from '../domain/catalogue.ts';
import type { BarcodeInput, BulkTaxInput, CompositionRow, PriceInput, TaxMappingInput, UnitRow } from '../domain/catalogue.ts';
import { audit, businessToday, emit, fieldError, nextCounter, notFound } from './common.ts';
import type { Access } from './common.ts';
import { asText, loadSku, writeHistory } from './sku-core.ts';
import type { SkuRow } from './sku-core.ts';

// The product's satellite data: effective-dated prices (UC-048/057) and tax mapping (UC-053), alternate units (UC-051), composition (UC-054), barcodes (UC-059).

// ---- prices ------------------------------------------------------------------------------------------------------------------------------
export interface PriceRowView {
  id: string;
  effectiveFrom: string;
  mrp: string | null;
  sellingPrice: string;
  purchasePrice: string | null;
  reason: string | null;
  createdBy: string | null;
  createdAt: string;
}
/** The default price row in force on a date: the latest effective_from <= date; a correction made later on the same day wins (created_at breaks the tie). */
export async function priceOn(
  tx: Tx,
  skuId: string,
  onDate: string,
): Promise<{ mrp: string | null; selling: string; purchase: string | null; effectiveFrom: string } | null> {
  const r = await tx.query<{ mrp: string | null; selling_price: string; purchase_price: string | null; ef: string }>(
    `SELECT mrp::text, selling_price::text, purchase_price::text, to_char(effective_from, 'YYYY-MM-DD') AS ef FROM catalogue.sku_price
      WHERE sku_id = $1 AND effective_from <= $2::date ORDER BY effective_from DESC, created_at DESC LIMIT 1`,
    [skuId, onDate],
  );
  const x = r.rows[0];
  return x ? { mrp: x.mrp, selling: x.selling_price, purchase: x.purchase_price, effectiveFrom: x.ef } : null;
}
export async function listPrices(tx: Tx, skuId: string, access: Access): Promise<PriceRowView[]> {
  await loadSku(tx, skuId);
  const r = await tx.query(
    `SELECT id, to_char(effective_from, 'YYYY-MM-DD') AS ef, mrp::text, selling_price::text, purchase_price::text, reason, created_by, created_at
       FROM catalogue.sku_price WHERE sku_id = $1 ORDER BY effective_from DESC, created_at DESC`,
    [skuId],
  );
  return r.rows.map((x) => ({
    id: x.id,
    effectiveFrom: x.ef,
    mrp: x.mrp,
    sellingPrice: x.selling_price,
    purchasePrice: access.canSeeCost ? x.purchase_price : null,
    reason: x.reason,
    createdBy: x.created_by,
    createdAt: new Date(x.created_at).toISOString(),
  }));
}
/**
 * Adds a price row effective from a date (today or later). Prices are never overwritten and never back-dated: an invoice always shows the price of its own date.
 * Fields not given carry over from the row in force on that date. Returns false when nothing would change.
 */
export async function changePrice(tx: Tx, sku: SkuRow, input: PriceInput, access: Access): Promise<boolean> {
  const today = await businessToday(tx);
  const effectiveFrom = input.effectiveFrom ?? today;
  if (effectiveFrom < today) throw fieldError('effectiveFrom', 'cannot be in the past; prices are effective-dated and never rewritten');
  if (input.purchasePrice !== undefined && !access.canSeeCost) throw new DomainError('FORBIDDEN', 'cost prices need the inventory.value.view permission');
  const prior = await priceOn(tx, sku.id, effectiveFrom);
  const mrp = input.mrp !== undefined ? input.mrp : (prior?.mrp ?? null);
  const selling = input.sellingPrice ?? prior?.selling;
  const purchase = input.purchasePrice !== undefined ? input.purchasePrice : (prior?.purchase ?? null);
  if (selling === undefined) throw fieldError('sellingPrice', 'is required');
  if (sku.mrp_controlled) {
    if (mrp === null) throw fieldError('mrp', 'is required for an MRP-controlled item (turn off mrpControlled for items sold without an MRP)');
    if (cmp(dec(selling), dec(mrp)) > 0) throw fieldError('sellingPrice', 'cannot exceed the MRP of an MRP-controlled item', 'PRICE_ABOVE_MRP');
  }
  const eq = (a: string | null | undefined, b: string | null | undefined): boolean =>
    (a ?? null) === null ? (b ?? null) === null : (b ?? null) !== null && dec(a!) === dec(b!);
  const changes = [
    { field: 'mrp', o: prior?.mrp ?? null, n: mrp, s: false },
    { field: 'sellingPrice', o: prior?.selling ?? null, n: selling, s: false },
    { field: 'purchasePrice', o: prior?.purchase ?? null, n: purchase, s: true },
  ].filter((c) => !eq(c.o, c.n));
  if (changes.length === 0) return false;
  await tx.query(
    `INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price, purchase_price, reason, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [uuidv7(), sku.id, effectiveFrom, mrp, selling, purchase, input.reason ?? null, tx.ctx.actorId],
  );
  await writeHistory(
    tx,
    sku.id,
    'PRICE',
    changes.map((c) => ({ field: `${c.field}@${effectiveFrom}`, oldValue: asText(c.o), newValue: asText(c.n), sensitive: c.s })),
    input.reason,
  );
  return true;
}

// ---- tax mapping ---------------------------------------------------------------------------------------------------------------------------
export interface TaxMappingView {
  id: string;
  effectiveFrom: string;
  hsnCode: string | null;
  taxCode: string | null;
  hsnConfirmed: boolean;
  reason: string | null;
}
export async function taxMappingOn(tx: Tx, skuId: string, onDate: string): Promise<TaxMappingView | null> {
  const r = await tx.query(
    `SELECT id, to_char(effective_from, 'YYYY-MM-DD') AS ef, hsn_code, tax_code, hsn_confirmed, reason FROM catalogue.sku_tax
      WHERE sku_id = $1 AND effective_from <= $2::date ORDER BY effective_from DESC, created_at DESC LIMIT 1`,
    [skuId, onDate],
  );
  const x = r.rows[0];
  return x ? { id: x.id, effectiveFrom: x.ef, hsnCode: x.hsn_code, taxCode: x.tax_code, hsnConfirmed: x.hsn_confirmed, reason: x.reason } : null;
}
/** "HSN must exist in library or be explicitly confirmed": the library is the franchise HSN map of M03. Returns whether the code was found there. */
async function checkHsnLibrary(tx: Tx, hsn: string, onDate: string, confirmed: boolean | undefined): Promise<boolean> {
  try {
    await resolveHsnTax(tx, hsn, onDate);
    return true;
  } catch (e) {
    if (e instanceof DomainError && e.code === 'TAX_RATE_NOT_FOUND') return true; // mapped, but the rate is configured elsewhere
    if (e instanceof DomainError && e.code === 'HSN_NOT_MAPPED') {
      if (confirmed) return false;
      throw fieldError(
        'hsnCode',
        `${hsn} is not in this franchise's HSN library (Settings > Tax); map it there or confirm it explicitly`,
        'HSN_NOT_IN_LIBRARY',
      );
    }
    throw e;
  }
}
async function checkTaxCode(tx: Tx, code: string, onDate: string): Promise<void> {
  try {
    await taxRateOn(tx, code, onDate);
  } catch (e) {
    if (e instanceof DomainError && e.code === 'TAX_RATE_NOT_FOUND')
      throw fieldError('taxCode', `${code} is not a configured tax category on ${onDate} (Settings > Tax)`);
    throw e;
  }
}
/** Adds a mapping row effective from a date. Absent fields carry over from the mapping in force then; null clears a field. Returns false when nothing changes. */
export async function setTaxMapping(tx: Tx, sku: SkuRow, input: TaxMappingInput): Promise<boolean> {
  const today = await businessToday(tx);
  if (input.effectiveFrom < today) throw fieldError('effectiveFrom', 'cannot be in the past; tax mappings are effective-dated and never rewritten');
  const prior = await taxMappingOn(tx, sku.id, input.effectiveFrom);
  const hsn = input.hsnCode !== undefined ? input.hsnCode : (prior?.hsnCode ?? null);
  const tax = input.taxCode !== undefined ? input.taxCode : (prior?.taxCode ?? null);
  if (!hsn && !tax) throw fieldError('hsnCode', 'a product needs an HSN code or a tax category');
  if (hsn === (prior?.hsnCode ?? null) && tax === (prior?.taxCode ?? null)) return false;
  let confirmed = false;
  if (hsn && hsn !== (prior?.hsnCode ?? null)) confirmed = !(await checkHsnLibrary(tx, hsn, input.effectiveFrom, input.hsnConfirmed));
  else if (hsn) confirmed = prior?.hsnConfirmed ?? false;
  if (tax && tax !== (prior?.taxCode ?? null)) await checkTaxCode(tx, tax, input.effectiveFrom);
  await tx.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, hsn_code, tax_code, hsn_confirmed, reason, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [uuidv7(), sku.id, input.effectiveFrom, hsn, tax, confirmed, input.reason ?? null, tx.ctx.actorId],
  );
  await writeHistory(
    tx,
    sku.id,
    'TAX',
    [
      ...(hsn !== (prior?.hsnCode ?? null) ? [{ field: `hsnCode@${input.effectiveFrom}`, oldValue: prior?.hsnCode ?? null, newValue: hsn }] : []),
      ...(tax !== (prior?.taxCode ?? null) ? [{ field: `taxCode@${input.effectiveFrom}`, oldValue: prior?.taxCode ?? null, newValue: tax }] : []),
    ],
    input.reason,
  );
  return true;
}
export async function getTaxMapping(tx: Tx, skuId: string, onDate?: string) {
  await loadSku(tx, skuId);
  const date = onDate ?? (await businessToday(tx));
  const history = await tx.query(
    `SELECT id, to_char(effective_from, 'YYYY-MM-DD') AS ef, hsn_code, tax_code, hsn_confirmed, reason FROM catalogue.sku_tax WHERE sku_id = $1 ORDER BY effective_from DESC, created_at DESC`,
    [skuId],
  );
  let resolved: { hsnMatched?: string; code: string; kind: string; ratePct: string } | { problem: string };
  try {
    const t = await taxFor(tx, skuId, date);
    resolved = { ...(t.hsnMatched ? { hsnMatched: t.hsnMatched } : {}), code: t.taxCode, kind: t.kind, ratePct: t.ratePct };
  } catch (e) {
    resolved = { problem: e instanceof DomainError ? e.code : 'ERROR' };
  }
  return {
    onDate: date,
    current: await taxMappingOn(tx, skuId, date),
    resolved,
    history: history.rows.map((x) => ({
      id: x.id,
      effectiveFrom: x.ef,
      hsnCode: x.hsn_code,
      taxCode: x.tax_code,
      hsnConfirmed: x.hsn_confirmed,
      reason: x.reason,
    })) as TaxMappingView[],
  };
}
export interface ProductTax {
  skuId: string;
  hsnCode: string | null;
  hsnMatched: string | null;
  taxCode: string;
  kind: string;
  ratePct: string;
  mappingEffectiveFrom: string;
}
/**
 * Port for sales / purchase (UC-053 "invoice picks the rate valid on invoice date"): the tax of a product ON A DOCUMENT DATE. An explicit tax category wins; otherwise the HSN is
 * resolved through M03's HSN map. A product with no HSN and no category is HSN_MISSING - the caller must not guess a rate.
 */
export async function taxFor(tx: Tx, skuId: string, onDate: string): Promise<ProductTax> {
  const m = await taxMappingOn(tx, skuId, onDate);
  if (!m || (!m.hsnCode && !m.taxCode)) {
    const first = await tx.query<{ d: string | null }>(
      `SELECT to_char(min(effective_from), 'YYYY-MM-DD') AS d FROM catalogue.sku_tax
        WHERE sku_id = $1 AND effective_from > $2::date AND (hsn_code IS NOT NULL OR tax_code IS NOT NULL)`,
      [skuId, onDate],
    );
    const startsOn = m ? null : (first.rows[0]?.d ?? null); // a mapping that was cleared on this date is not "not started yet"
    throw new DomainError('HSN_MISSING', taxGapMessage(startsOn, onDate), { skuId, startsOn });
  }
  if (m.taxCode) {
    const rate = await taxRateOn(tx, m.taxCode, onDate);
    return { skuId, hsnCode: m.hsnCode, hsnMatched: null, taxCode: rate.code, kind: rate.kind, ratePct: rate.ratePct, mappingEffectiveFrom: m.effectiveFrom };
  }
  const t = await resolveHsnTax(tx, m.hsnCode!, onDate);
  return {
    skuId,
    hsnCode: m.hsnCode,
    hsnMatched: t.hsnMatched,
    taxCode: t.rate.code,
    kind: t.rate.kind,
    ratePct: t.rate.ratePct,
    mappingEffectiveFrom: m.effectiveFrom,
  };
}

/** UC-053 bulk update by category (with its sub-categories), HSN prefix or explicit products; an effective date is mandatory. `dryRun` previews without writing. */
export async function bulkTaxUpdate(
  tx: Tx,
  body: unknown,
): Promise<{ matched: number; changed: number; unchanged: number; dryRun: boolean; sample: { id: string; code: string; name: string }[] }> {
  const input: BulkTaxInput = parseBulkTax(body);
  const today = await businessToday(tx);
  if (input.effectiveFrom < today) throw fieldError('effectiveFrom', 'cannot be in the past');
  if (input.effectiveFrom > today) throw fieldError('effectiveFrom', 'cannot be in the future');
  const params: unknown[] = [input.effectiveFrom];
  const where: string[] = [`s.status <> 'ARCHIVED'`];
  let cte = '';
  if (input.categoryId) {
    params.push(input.categoryId);
    cte = `WITH RECURSIVE cats(id) AS (SELECT id FROM catalogue.category WHERE id = $${params.length} UNION ALL SELECT c.id FROM catalogue.category c JOIN cats ON c.parent_id = cats.id)`;
    where.push(`s.category_id IN (SELECT id FROM cats)`);
  }
  if (input.fromHsn) {
    params.push(`${input.fromHsn}%`);
    where.push(`t.hsn_code LIKE $${params.length}`);
  }
  if (input.skuIds) {
    params.push(input.skuIds);
    where.push(`s.id = ANY($${params.length}::uuid[])`);
  }
  const rows = await tx.query<{ id: string; code: string; name: string }>(
    `${cte} SELECT s.id, s.code, s.name FROM catalogue.sku s
       LEFT JOIN LATERAL (SELECT hsn_code FROM catalogue.sku_tax x WHERE x.tenant_id = s.tenant_id AND x.sku_id = s.id AND x.effective_from <= $1::date ORDER BY effective_from DESC, created_at DESC LIMIT 1) t ON true
      WHERE ${where.join(' AND ')} ORDER BY s.code LIMIT 5001`,
    params,
  );
  if (rows.rows.length > 5000) throw new DomainError('VALIDATION_FAILED', 'this selection matches more than 5000 products; narrow it down');
  const mapping: TaxMappingInput = {
    effectiveFrom: input.effectiveFrom,
    ...(input.set.hsnCode !== undefined ? { hsnCode: input.set.hsnCode } : {}),
    ...(input.set.taxCode !== undefined ? { taxCode: input.set.taxCode } : {}),
    ...(input.hsnConfirmed !== undefined ? { hsnConfirmed: input.hsnConfirmed } : {}),
    ...(input.reason !== undefined ? { reason: input.reason } : {}),
  };
  if (input.set.hsnCode) await checkHsnLibrary(tx, input.set.hsnCode, input.effectiveFrom, input.hsnConfirmed);
  if (input.set.taxCode) await checkTaxCode(tx, input.set.taxCode, input.effectiveFrom);
  let changed = 0;
  if (!input.dryRun) {
    for (const r of rows.rows) {
      if (await setTaxMapping(tx, await loadSku(tx, r.id), mapping)) changed++;
    }
    await audit(tx, 'catalogue.tax.bulk_update', 'catalogue.sku', undefined, { matched: rows.rows.length, changed, effectiveFrom: input.effectiveFrom });
    if (changed > 0)
      await emit(tx, 'catalogue.sku', tx.ctx.tenantId, 'ProductChanged', { bulk: true, fields: ['tax'], count: changed, effectiveFrom: input.effectiveFrom });
  } else {
    for (const r of rows.rows) {
      const prior = await taxMappingOn(tx, r.id, input.effectiveFrom);
      const hsn = input.set.hsnCode !== undefined ? input.set.hsnCode : (prior?.hsnCode ?? null);
      const tax = input.set.taxCode !== undefined ? input.set.taxCode : (prior?.taxCode ?? null);
      if ((hsn || tax) && !(hsn === (prior?.hsnCode ?? null) && tax === (prior?.taxCode ?? null))) changed++;
    }
  }
  return { matched: rows.rows.length, changed, unchanged: rows.rows.length - changed, dryRun: input.dryRun, sample: rows.rows.slice(0, 20) };
}

/**
 * UC-053 "Missing HSN report": active products whose tax a bill cannot work out today - no tax category, and either no HSN or an HSN the franchise has not mapped.
 * The same rule as `taxFor`, so a product that a bill would refuse is on this list.
 */
export async function missingHsn(
  tx: Tx,
  o: { limit?: number; offset?: number } = {},
): Promise<{ total: number; items: { id: string; code: string; name: string; categoryName: string | null }[] }> {
  const today = await businessToday(tx);
  const mapped = (await listHsnMap(tx)).current.map((m) => m.hsnCode);
  const base = `FROM catalogue.sku s LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
    LEFT JOIN LATERAL (SELECT hsn_code, tax_code FROM catalogue.sku_tax x WHERE x.tenant_id = s.tenant_id AND x.sku_id = s.id AND x.effective_from <= $1::date ORDER BY effective_from DESC, created_at DESC LIMIT 1) t ON true
    WHERE s.status = 'ACTIVE' AND t.tax_code IS NULL
      AND (t.hsn_code IS NULL OR NOT (t.hsn_code = ANY($2::text[]) OR left(t.hsn_code, 6) = ANY($2::text[]) OR left(t.hsn_code, 4) = ANY($2::text[])))`;
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n ${base}`, [today, mapped])).rows[0]!.n);
  const r = await tx.query(`SELECT s.id, s.code, s.name, c.name AS category_name ${base} ORDER BY s.code LIMIT $3 OFFSET $4`, [
    today,
    mapped,
    Math.min(o.limit ?? 100, 500),
    o.offset ?? 0,
  ]);
  return { total, items: r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, categoryName: x.category_name })) };
}

// ---- units (UC-051) ------------------------------------------------------------------------------------------------------------------------
export interface UnitView {
  uomId: string;
  code: string;
  name: string;
  precision: number;
  factor: string;
  isBase: boolean;
  validFrom?: string;
  validTo?: string | null;
}
export async function listUnits(tx: Tx, skuId: string, o: { history?: boolean } = {}): Promise<UnitView[]> {
  const sku = await loadSku(tx, skuId);
  const base = await tx.query(`SELECT id, code, name, "precision" FROM catalogue.uom WHERE id = $1`, [sku.base_uom_id]);
  const alt = await tx.query(
    `SELECT u.id, u.code, u.name, u."precision", x.factor::text, x.valid_from, x.valid_to FROM catalogue.sku_uom x JOIN catalogue.uom u ON u.tenant_id = x.tenant_id AND u.id = x.uom_id
      WHERE x.sku_id = $1 ${o.history ? '' : 'AND x.valid_to IS NULL'} ORDER BY lower(u.code), x.valid_from DESC`,
    [skuId],
  );
  const b = base.rows[0]!;
  return [
    { uomId: b.id, code: b.code, name: b.name, precision: b.precision, factor: '1', isBase: true },
    ...alt.rows.map((x) => ({
      uomId: x.id as string,
      code: x.code as string,
      name: x.name as string,
      precision: x.precision as number,
      factor: x.factor as string,
      isBase: false,
      validFrom: new Date(x.valid_from).toISOString(),
      validTo: x.valid_to ? new Date(x.valid_to).toISOString() : null,
    })),
  ];
}
/**
 * PUT the full list of alternate units (UC-051). A changed factor closes the current version and opens a new one; an omitted unit is closed; nothing is ever edited or
 * deleted, so history stays intact. Every unit is defined directly against the base unit, so no cycle or inconsistency is possible.
 */
export async function setUnits(tx: Tx, skuId: string, body: unknown): Promise<UnitView[]> {
  const { units } = parseUnits(body);
  const sku = await loadSku(tx, skuId, true);
  if (sku.status === 'ARCHIVED') throw new DomainError('PRODUCT_INACTIVE', 'an archived product cannot be changed');
  const ids = units.map((u) => u.uomId);
  const found = ids.length
    ? (await tx.query<{ id: string; active: boolean; code: string }>(`SELECT id, active, code FROM catalogue.uom WHERE id = ANY($1::uuid[])`, [ids])).rows
    : [];
  units.forEach((u, i) => {
    const f = found.find((x) => x.id === u.uomId);
    if (!f) throw fieldError(`units[${i}].uomId`, 'unit not found');
    if (!f.active) throw fieldError(`units[${i}].uomId`, `${f.code} is switched off`);
    if (u.uomId === sku.base_uom_id) throw fieldError(`units[${i}].uomId`, 'is the base unit (its factor is always 1)');
  });
  const cur = (
    await tx.query<{ id: string; uom_id: string; factor: string }>(
      `SELECT id, uom_id, factor::text FROM catalogue.sku_uom WHERE sku_id = $1 AND valid_to IS NULL`,
      [skuId],
    )
  ).rows;
  const changes: { field: string; oldValue: string | null; newValue: string | null }[] = [];
  const want = new Map<string, UnitRow>(units.map((u) => [u.uomId, u]));
  for (const c of cur) {
    const w = want.get(c.uom_id);
    if (!w || dec(w.factor) !== dec(c.factor)) {
      await tx.query(`UPDATE catalogue.sku_uom SET valid_to = now() WHERE id = $1`, [c.id]);
      if (!w) changes.push({ field: `unit:${found.find((f) => f.id === c.uom_id)?.code ?? c.uom_id}`, oldValue: c.factor, newValue: null });
    }
  }
  for (const w of units) {
    const c = cur.find((x) => x.uom_id === w.uomId);
    if (c && dec(c.factor) === dec(w.factor)) continue;
    await tx.query(`INSERT INTO catalogue.sku_uom (tenant_id, id, sku_id, uom_id, factor, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
      uuidv7(),
      skuId,
      w.uomId,
      w.factor,
      tx.ctx.actorId,
    ]);
    changes.push({ field: `unit:${found.find((f) => f.id === w.uomId)!.code}`, oldValue: c?.factor ?? null, newValue: w.factor });
  }
  if (changes.length) {
    await writeHistory(tx, skuId, 'UNIT', changes);
    await audit(tx, 'catalogue.product.units', 'catalogue.sku', skuId, { changed: changes.length });
    await emit(tx, 'catalogue.sku', skuId, 'ProductChanged', { skuId, code: sku.code, fields: ['units'] });
  }
  return listUnits(tx, skuId);
}
/**
 * Converts a quantity entered in any defined unit of a product to its BASE unit - the only unit stock is stored in (UC-051). "Selling 2 Bags reduces stock by 100 Kg"
 * (1 Bag = 50 Kg). Refuses a quantity more precise than its unit allows, and a result more precise than the base unit allows (D2901 rule 3). Exact decimal arithmetic.
 */
/** A quantity typed in the product's own base unit must fit that unit's decimals (2.5 packets is not possible when packets have 0 decimals). */
export async function assertBaseQuantityFits(tx: Tx, p: { skuId: string; qty: string; field?: string }): Promise<void> {
  const sku = await loadSku(tx, p.skuId);
  const u = (await tx.query<{ code: string; precision: number }>(`SELECT code, "precision" FROM catalogue.uom WHERE id = $1`, [sku.base_uom_id])).rows[0];
  if (u && !quantityFitsPrecision(p.qty.replace(/0+$/, '').replace(/\.$/, ''), u.precision))
    throw new DomainError('QUANTITY_PRECISION', `${u.code} allows at most ${u.precision} decimal places`, { field: p.field ?? 'qty' });
}

export async function toBaseQuantity(
  tx: Tx,
  p: { skuId: string; uomId: string; qty: string },
): Promise<{ baseQty: string; factor: string; baseUomId: string }> {
  if (!/^\d{1,12}(\.\d{1,9})?$/.test(p.qty) || dec(p.qty) <= 0n) throw fieldError('qty', 'must be a positive number');
  const sku = await loadSku(tx, p.skuId);
  const uoms = (
    await tx.query<{ id: string; code: string; precision: number }>(`SELECT id, code, "precision" FROM catalogue.uom WHERE id = ANY($1::uuid[])`, [
      [p.uomId, sku.base_uom_id],
    ])
  ).rows;
  const entered = uoms.find((u) => u.id === p.uomId);
  const base = uoms.find((u) => u.id === sku.base_uom_id)!;
  if (!entered) throw fieldError('uomId', 'unit not found');
  let factor = '1';
  if (p.uomId !== sku.base_uom_id) {
    const f = await tx.query<{ factor: string }>(`SELECT factor::text FROM catalogue.sku_uom WHERE sku_id = $1 AND uom_id = $2 AND valid_to IS NULL`, [
      p.skuId,
      p.uomId,
    ]);
    if (!f.rows[0]) throw fieldError('uomId', `${entered.code} is not a defined unit of this product`);
    factor = f.rows[0].factor;
  }
  if (!quantityFitsPrecision(p.qty, entered.precision))
    throw new DomainError('QUANTITY_PRECISION', `${entered.code} allows at most ${entered.precision} decimal places`, { field: 'qty' });
  const baseQty = toFixed(mul(dec(p.qty), dec(factor)), 6);
  if (decimalPlaces(baseQty.replace(/0+$/, '').replace(/\.$/, '')) > base.precision)
    throw new DomainError(
      'QUANTITY_PRECISION',
      `the quantity is ${baseQty.replace(/0+$/, '').replace(/\.$/, '')} ${base.code}, which is more precise than ${base.code} allows (${base.precision} decimal places)`,
      { field: 'qty' },
    );
  return { baseQty, factor, baseUomId: sku.base_uom_id };
}

// ---- composition (UC-054) --------------------------------------------------------------------------------------------------------------------
export interface CompositionView {
  ingredientId: string;
  ingredientName: string;
  banned: boolean;
  percentage: string;
  formulation: string | null;
}
export async function getComposition(tx: Tx, skuId: string): Promise<CompositionView[]> {
  await loadSku(tx, skuId);
  const r = await tx.query(
    `SELECT c.ingredient_id, i.name, i.banned, c.percentage::text, c.formulation FROM catalogue.sku_composition c
       JOIN catalogue.ingredient i ON i.tenant_id = c.tenant_id AND i.id = c.ingredient_id WHERE c.sku_id = $1 ORDER BY c.percentage DESC, lower(i.name)`,
    [skuId],
  );
  return r.rows.map((x) => ({ ingredientId: x.ingredient_id, ingredientName: x.name, banned: x.banned, percentage: x.percentage, formulation: x.formulation }));
}
/** A banned ingredient blocks a product from being ACTIVE (UC-054 / UC-211): the answer lists the ingredients so the user knows what to remove. */
export async function assertNoBannedIngredient(tx: Tx, skuId: string): Promise<void> {
  const r = await tx.query<{ name: string }>(
    `SELECT i.name FROM catalogue.sku_composition c JOIN catalogue.ingredient i ON i.tenant_id = c.tenant_id AND i.id = c.ingredient_id WHERE c.sku_id = $1 AND i.banned ORDER BY i.name`,
    [skuId],
  );
  if (r.rows.length)
    throw new DomainError('BANNED_INGREDIENT', `contains a banned ingredient: ${r.rows.map((x) => x.name).join(', ')}`, {
      ingredients: r.rows.map((x) => x.name),
    });
}
export async function writeComposition(tx: Tx, sku: SkuRow, rows: CompositionRow[]): Promise<boolean> {
  const ids = rows.map((r) => r.ingredientId);
  const ing = ids.length
    ? (await tx.query<{ id: string; name: string; banned: boolean }>(`SELECT id, name, banned FROM catalogue.ingredient WHERE id = ANY($1::uuid[])`, [ids]))
        .rows
    : [];
  rows.forEach((r, i) => {
    if (!ing.find((x) => x.id === r.ingredientId)) throw fieldError(`rows[${i}].ingredientId`, 'ingredient not found');
  });
  const banned = ing.filter((x) => x.banned);
  if (banned.length && sku.status === 'ACTIVE')
    throw new DomainError('BANNED_INGREDIENT', `contains a banned ingredient: ${banned.map((b) => b.name).join(', ')}`, {
      ingredients: banned.map((b) => b.name),
    });
  const fmt = (list: { name: string; pct: string; f: string | null }[]): string | null =>
    list.length === 0
      ? null
      : list
          .map((x) => `${x.name} ${x.pct}%${x.f ? ` ${x.f}` : ''}`)
          .sort()
          .join('; ');
  const before = fmt((await getComposition(tx, sku.id)).map((c) => ({ name: c.ingredientName, pct: toFixed(dec(c.percentage), 4), f: c.formulation })));
  const after = fmt(rows.map((r) => ({ name: ing.find((x) => x.id === r.ingredientId)!.name, pct: r.percentage, f: r.formulation })));
  if (before === after) return false;
  await tx.query(`DELETE FROM catalogue.sku_composition WHERE sku_id = $1`, [sku.id]);
  for (const r of rows)
    await tx.query(
      `INSERT INTO catalogue.sku_composition (tenant_id, sku_id, ingredient_id, percentage, formulation) VALUES (shared.current_tenant(), $1, $2, $3, $4)`,
      [sku.id, r.ingredientId, r.percentage, r.formulation],
    );
  await writeHistory(tx, sku.id, 'COMPOSITION', [{ field: 'composition', oldValue: before, newValue: after }]);
  return true;
}
export async function setComposition(tx: Tx, skuId: string, body: unknown): Promise<CompositionView[]> {
  const { rows } = parseComposition(body);
  const sku = await loadSku(tx, skuId, true);
  if (sku.status === 'ARCHIVED') throw new DomainError('PRODUCT_INACTIVE', 'an archived product cannot be changed');
  if (await writeComposition(tx, sku, rows)) {
    await tx.query(`UPDATE catalogue.sku SET version = version + 1, updated_at = now() WHERE id = $1`, [skuId]);
    await audit(tx, 'catalogue.product.composition', 'catalogue.sku', skuId, { rows: rows.length });
    await emit(tx, 'catalogue.sku', skuId, 'ProductChanged', { skuId, code: sku.code, fields: ['composition'] });
  }
  return getComposition(tx, skuId);
}

// ---- barcodes (UC-059) --------------------------------------------------------------------------------------------------------------------
export interface BarcodeView {
  id: string;
  barcode: string;
  kind: string;
  isPrimary: boolean;
}
export async function listBarcodes(tx: Tx, skuId: string): Promise<BarcodeView[]> {
  await loadSku(tx, skuId);
  const r = await tx.query(`SELECT id, barcode, kind, is_primary FROM catalogue.sku_barcode WHERE sku_id = $1 ORDER BY is_primary DESC, created_at`, [skuId]);
  return r.rows.map((x) => ({ id: x.id, barcode: x.barcode, kind: x.kind, isPrimary: x.is_primary }));
}
export function inferBarcodeKind(code: string): 'EAN13' | 'UPC' | 'OTHER' {
  if (/^[0-9]{13}$/.test(code)) return 'EAN13';
  if (/^[0-9]{12}$/.test(code)) return 'UPC';
  return 'OTHER';
}
export async function writeBarcode(tx: Tx, sku: SkuRow, input: BarcodeInput): Promise<BarcodeView> {
  let code: string;
  let kind: 'EAN13' | 'UPC' | 'INTERNAL' | 'OTHER';
  if (input.generate) {
    // The allocator skips any value somebody typed in by hand so a generated code can never clash.
    for (;;) {
      code = internalEan13(await nextCounter(tx, 'BARCODE'));
      if (!(await tx.query(`SELECT 1 FROM catalogue.sku_barcode WHERE barcode = $1`, [code])).rowCount) break;
    }
    kind = 'INTERNAL';
  } else {
    code = input.barcode!;
    kind = input.kind ?? inferBarcodeKind(code);
    if (kind === 'EAN13' && !isValidEan13(code)) throw fieldError('barcode', 'is not a valid EAN-13 (13 digits with a correct check digit)');
    if (kind === 'EAN13' && isInternalEan13(code)) throw fieldError('barcode', 'starts with 2, the range reserved for in-store codes; use generate instead');
    if (kind === 'INTERNAL' && !isInternalEan13(code)) throw fieldError('barcode', 'an internal barcode must be generated');
  }
  const clash = await tx.query<{ code: string; name: string }>(
    `SELECT s.code, s.name FROM catalogue.sku_barcode b JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id WHERE b.barcode = $1`,
    [code],
  );
  if (clash.rows[0]) throw fieldError('barcode', `already belongs to product ${clash.rows[0].code} (${clash.rows[0].name})`, 'DUPLICATE');
  const hasPrimary = (await tx.query(`SELECT 1 FROM catalogue.sku_barcode WHERE sku_id = $1 AND is_primary`, [sku.id])).rowCount! > 0;
  const primary = input.primary === true || !hasPrimary;
  if (primary && hasPrimary) await tx.query(`UPDATE catalogue.sku_barcode SET is_primary = false WHERE sku_id = $1`, [sku.id]);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.sku_barcode (tenant_id, id, sku_id, barcode, kind, is_primary, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [id, sku.id, code, kind, primary, tx.ctx.actorId],
  );
  await writeHistory(tx, sku.id, 'BARCODE', [{ field: 'barcode', oldValue: null, newValue: code }]);
  return { id, barcode: code, kind, isPrimary: primary };
}
export async function addBarcode(tx: Tx, skuId: string, body: unknown): Promise<BarcodeView> {
  const input = parseBarcode(body);
  const sku = await loadSku(tx, skuId, true);
  if (sku.status === 'ARCHIVED') throw new DomainError('PRODUCT_INACTIVE', 'an archived product cannot be changed');
  const view = await writeBarcode(tx, sku, input);
  await audit(tx, 'catalogue.product.barcode_add', 'catalogue.sku', skuId, { kind: view.kind });
  await emit(tx, 'catalogue.sku', skuId, 'ProductChanged', { skuId, code: sku.code, fields: ['barcode'] });
  return view;
}
export async function removeBarcode(tx: Tx, skuId: string, barcodeId: string): Promise<void> {
  const sku = await loadSku(tx, skuId, true);
  const r = await tx.query<{ barcode: string; is_primary: boolean }>(
    `DELETE FROM catalogue.sku_barcode WHERE id = $1 AND sku_id = $2 RETURNING barcode, is_primary`,
    [barcodeId, skuId],
  );
  if (!r.rows[0]) throw notFound('barcode');
  if (r.rows[0].is_primary)
    await tx.query(
      `UPDATE catalogue.sku_barcode SET is_primary = true WHERE id = (SELECT id FROM catalogue.sku_barcode WHERE sku_id = $1 ORDER BY created_at LIMIT 1)`,
      [skuId],
    );
  await writeHistory(tx, skuId, 'BARCODE', [{ field: 'barcode', oldValue: r.rows[0].barcode, newValue: null }]);
  await audit(tx, 'catalogue.product.barcode_remove', 'catalogue.sku', skuId, {});
  await emit(tx, 'catalogue.sku', skuId, 'ProductChanged', { skuId, code: sku.code, fields: ['barcode'] });
}
/** "Scanning a generated barcode finds the product" - the lookup the POS will call. */
export async function findByBarcode(tx: Tx, barcode: string): Promise<{ id: string; code: string; name: string; status: string } | null> {
  const r = await tx.query(
    `SELECT s.id, s.code, s.name, s.status FROM catalogue.sku_barcode b JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id WHERE b.barcode = $1`,
    [barcode],
  );
  return r.rows[0] ? { id: r.rows[0].id, code: r.rows[0].code, name: r.rows[0].name, status: r.rows[0].status } : null;
}
