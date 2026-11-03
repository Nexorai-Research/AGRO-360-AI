import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseHsnMap, parseTaxRate, parseTaxSetting } from '../domain/org.ts';
import { audit, businessToday, emit, staleVersion } from './common.ts';

// UC-041 Tax configuration. GST rates are DATA, never code: rates are append-only and effective-dated, so a notification that changes a rate adds a row with a
// new effective date and every earlier document date keeps resolving to the old rate. This module seeds NO percentage (see provisioner): which slabs exist and
// when they changed is a tax-advisor decision (M03-OD-12), entered by the franchise or, later, copied from the platform's global master data (M01 UC-015).

export interface TaxRateView {
  id: string;
  code: string;
  name: string;
  kind: string;
  ratePct: string;
  effectiveFrom: string;
  reason: string | null;
}
const RCOLS = `id, code, name, kind, rate_pct::text AS rate_pct, to_char(effective_from, 'YYYY-MM-DD') AS effective_from, reason`;
const rview = (r: Record<string, unknown>): TaxRateView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  kind: r.kind as string,
  ratePct: r.rate_pct as string,
  effectiveFrom: r.effective_from as string,
  reason: r.reason as string | null,
});

/** Every rate row (history included), newest first within a code. */
export async function listTaxRates(tx: Tx): Promise<{ current: TaxRateView[]; history: TaxRateView[] }> {
  const today = await businessToday(tx);
  const all = (await tx.query(`SELECT ${RCOLS} FROM org.tax_rate ORDER BY code, effective_from DESC`)).rows.map(rview);
  const seen = new Set<string>();
  const current: TaxRateView[] = [];
  for (const r of all) {
    if (r.effectiveFrom <= today && !seen.has(r.code)) {
      seen.add(r.code);
      current.push(r);
    }
  }
  return { current, history: all };
}

export async function createTaxRate(tx: Tx, body: unknown): Promise<TaxRateView> {
  const input = parseTaxRate(body);
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('org.tax:' || shared.current_tenant()::text, 0))`);
  const last = await tx.query<{ d: string; kind: string }>(
    `SELECT to_char(max(effective_from), 'YYYY-MM-DD') AS d, max(kind) AS kind FROM org.tax_rate WHERE code = $1`,
    [input.code],
  );
  if (last.rows[0]?.d && input.effectiveFrom <= last.rows[0].d)
    throw new DomainError('VALIDATION_FAILED', `effectiveFrom: must be after ${last.rows[0].d}, the latest change already recorded for ${input.code}`, {
      errors: [{ field: 'effectiveFrom', message: `must be after ${last.rows[0].d}, the latest change already recorded for ${input.code}` }],
    });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from, reason, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, input.code, input.name, input.kind, input.ratePct, input.effectiveFrom, input.reason, tx.ctx.actorId],
  );
  await audit(tx, 'org.tax_rate.create', 'org.tax_rate', id, { code: input.code, ratePct: input.ratePct, effectiveFrom: input.effectiveFrom });
  await emit(tx, 'org.tax_rate', id, 'TaxConfigChanged', { code: input.code, effectiveFrom: input.effectiveFrom });
  const r = await tx.query(`SELECT ${RCOLS} FROM org.tax_rate WHERE id = $1`, [id]);
  return rview(r.rows[0]!);
}

/** The rate for a tax code on a DOCUMENT date (not today). Throws TAX_RATE_NOT_FOUND when the code has no rate yet on that date. */
export async function taxRateOn(tx: Tx, code: string, onDate: string): Promise<TaxRateView> {
  const r = await tx.query(`SELECT ${RCOLS} FROM org.tax_rate WHERE code = $1 AND effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1`, [
    code,
    onDate,
  ]);
  if (!r.rows[0]) throw new DomainError('TAX_RATE_NOT_FOUND', `no ${code} rate is effective on ${onDate}`);
  return rview(r.rows[0]);
}

export interface HsnMapView {
  hsnCode: string;
  taxCode: string;
  effectiveFrom: string;
}
export async function listHsnMap(tx: Tx): Promise<{ current: HsnMapView[]; history: HsnMapView[] }> {
  const today = await businessToday(tx);
  const all = (
    await tx.query(
      `SELECT hsn_code, tax_code, to_char(effective_from, 'YYYY-MM-DD') AS effective_from FROM org.hsn_tax_map ORDER BY hsn_code, effective_from DESC`,
    )
  ).rows.map((x) => ({ hsnCode: x.hsn_code as string, taxCode: x.tax_code as string, effectiveFrom: x.effective_from as string }));
  const seen = new Set<string>();
  const current: HsnMapView[] = [];
  for (const m of all)
    if (m.effectiveFrom <= today && !seen.has(m.hsnCode)) {
      seen.add(m.hsnCode);
      current.push(m);
    }
  return { current, history: all };
}
export async function mapHsn(tx: Tx, body: unknown): Promise<HsnMapView> {
  const input = parseHsnMap(body);
  const known = await tx.query(`SELECT 1 FROM org.tax_rate WHERE code = $1`, [input.taxCode]);
  if (!known.rowCount)
    throw new DomainError('VALIDATION_FAILED', 'taxCode: is not a configured tax rate', {
      errors: [{ field: 'taxCode', message: 'is not a configured tax rate' }],
    });
  const last = await tx.query<{ d: string }>(`SELECT to_char(max(effective_from), 'YYYY-MM-DD') AS d FROM org.hsn_tax_map WHERE hsn_code = $1`, [
    input.hsnCode,
  ]);
  if (last.rows[0]?.d && input.effectiveFrom <= last.rows[0].d)
    throw new DomainError('VALIDATION_FAILED', `effectiveFrom: must be after ${last.rows[0].d}, the latest mapping of HSN ${input.hsnCode}`, {
      errors: [{ field: 'effectiveFrom', message: `must be after ${last.rows[0].d}, the latest mapping of HSN ${input.hsnCode}` }],
    });
  await tx.query(`INSERT INTO org.hsn_tax_map (tenant_id, hsn_code, tax_code, effective_from, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    input.hsnCode,
    input.taxCode,
    input.effectiveFrom,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'org.hsn_map.create', 'org.hsn_tax_map', undefined, { hsnCode: input.hsnCode, taxCode: input.taxCode, effectiveFrom: input.effectiveFrom });
  await emit(tx, 'org.hsn_tax_map', tx.ctx.tenantId, 'TaxConfigChanged', { hsnCode: input.hsnCode, effectiveFrom: input.effectiveFrom });
  return input;
}

/**
 * Tax code and rate for an HSN code on a document date. The most specific mapping wins (8 digits, then 6, then 4), so a franchise can map a whole chapter heading
 * and override single products. Throws HSN_NOT_MAPPED when nothing matches - the caller must not guess a rate.
 */
export async function resolveHsnTax(tx: Tx, hsnCode: string, onDate: string): Promise<{ hsnMatched: string; rate: TaxRateView }> {
  const candidates = [hsnCode, hsnCode.slice(0, 6), hsnCode.slice(0, 4)].filter((c, i, a) => c.length >= 4 && a.indexOf(c) === i);
  for (const c of candidates) {
    const m = await tx.query<{ tax_code: string }>(
      `SELECT tax_code FROM org.hsn_tax_map WHERE hsn_code = $1 AND effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1`,
      [c, onDate],
    );
    if (m.rows[0]) return { hsnMatched: c, rate: await taxRateOn(tx, m.rows[0].tax_code, onDate) };
  }
  throw new DomainError('HSN_NOT_MAPPED', `HSN ${hsnCode} has no tax mapping on ${onDate}`);
}

export interface TaxSettingView {
  compositionScheme: boolean;
  rounding: 'PAISA' | 'RUPEE';
  version: number;
}
export async function getTaxSetting(tx: Tx): Promise<TaxSettingView> {
  const r = await tx.query(`SELECT composition_scheme, rounding, version FROM org.tax_setting`);
  const x = r.rows[0];
  return x
    ? { compositionScheme: x.composition_scheme, rounding: x.rounding, version: x.version }
    : { compositionScheme: false, rounding: 'PAISA', version: 0 };
}
export async function updateTaxSetting(tx: Tx, body: unknown, expectedVersion: number): Promise<TaxSettingView> {
  const patch = parseTaxSetting(body);
  const cur = await getTaxSetting(tx);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const next = { ...cur, ...patch };
  await tx.query(
    `INSERT INTO org.tax_setting (tenant_id, composition_scheme, rounding, updated_by) VALUES (shared.current_tenant(), $1, $2, $3)
       ON CONFLICT (tenant_id) DO UPDATE SET composition_scheme = EXCLUDED.composition_scheme, rounding = EXCLUDED.rounding, version = org.tax_setting.version + 1,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [next.compositionScheme, next.rounding, tx.ctx.actorId],
  );
  await audit(tx, 'org.tax_setting.update', 'org.tax_setting', tx.ctx.tenantId, { compositionScheme: next.compositionScheme, rounding: next.rounding });
  await emit(tx, 'org.tax_setting', tx.ctx.tenantId, 'TaxConfigChanged', { compositionScheme: next.compositionScheme, rounding: next.rounding });
  return getTaxSetting(tx);
}

/** UC-041: a composition dealer issues a bill of supply, everyone else a tax invoice. */
export async function salesDocumentType(tx: Tx): Promise<'TAX_INVOICE' | 'BILL_OF_SUPPLY'> {
  return (await getTaxSetting(tx)).compositionScheme ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
}
