import { DomainError, UUID_RE, add, dec, mul, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { isIsoDate } from '../domain/procurement.ts';
import { assertId, audit, businessToday, emit, fieldError, notFound } from './common.ts';

// UC-106 company (supplier) schemes and claims. A scheme: for one product from one supplier over a period, buying at least a slab's minimum quantity earns that slab's free quantity.
//   Entitlement = the highest slab reached by the accepted quantity of posted (not reversed) receipts in the period; `repeating` gives the free quantity for every full multiple of that slab.
//   Received free = the free quantity on the same receipts. Claimable = entitlement - received free - open claims - settled claims. Claims are raised for the claimable shortfall and followed to
//   SETTLED (the supplier gave the goods or a credit) or REJECTED (with a reason). No money is posted by a claim: the value is a tracking figure at the latest purchase cost.

export interface SchemeSlab {
  minQty: string;
  freeQty: string;
}
export interface SchemeStanding {
  purchasedQty: string;
  entitledQty: string;
  receivedFreeQty: string;
  claimedQty: string;
  claimableQty: string;
  slabMinQty: string | null;
}
export interface SchemeView {
  id: string;
  code: string;
  name: string;
  supplierId: string;
  skuId: string;
  validFrom: string;
  validTo: string;
  repeating: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  slabs: SchemeSlab[];
  standing?: SchemeStanding;
}
export interface SchemeClaimView {
  id: string;
  number: string;
  schemeId: string;
  supplierId: string;
  skuId: string;
  claimQty: string;
  unitValue: string;
  value: string;
  status: 'OPEN' | 'SETTLED' | 'REJECTED';
  note: string | null;
  settledQty: string | null;
  decisionNote: string | null;
  raisedAt: string;
  ageDays: number;
  ageBand: '0-30' | '31-60' | '61-90' | '90+';
}

const HEAD = `id, code, name, supplier_id, sku_id, to_char(valid_from,'YYYY-MM-DD') AS valid_from, to_char(valid_to,'YYYY-MM-DD') AS valid_to, repeating, status`;
const view = (x: Record<string, any>, slabs: SchemeSlab[]): SchemeView => ({
  id: x.id,
  code: x.code,
  name: x.name,
  supplierId: x.supplier_id,
  skuId: x.sku_id,
  validFrom: x.valid_from,
  validTo: x.valid_to,
  repeating: x.repeating,
  status: x.status,
  slabs,
});
const qtyOk = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}(\.\d{1,6})?$/.test(v) && Number(v) > 0;

async function slabsOf(tx: Tx, id: string): Promise<SchemeSlab[]> {
  const r = await tx.query(`SELECT min_qty::text, free_qty::text FROM procurement.scheme_slab WHERE scheme_id = $1 ORDER BY min_qty`, [id]);
  return r.rows.map((s) => ({ minQty: s.min_qty, freeQty: s.free_qty }));
}

/** Entitled free quantity for a purchased quantity (pure, so it is testable on its own). */
export function entitlement(slabs: readonly SchemeSlab[], purchased: string, repeating: boolean): { entitled: string; slabMinQty: string | null } {
  const p = dec(purchased);
  const reached = [...slabs].filter((s) => dec(s.minQty) <= p).sort((a, b) => (dec(a.minQty) < dec(b.minQty) ? 1 : -1))[0];
  if (!reached) return { entitled: '0.000000', slabMinQty: null };
  if (!repeating) return { entitled: toFixed(dec(reached.freeQty), 6), slabMinQty: reached.minQty };
  const times = p / dec(reached.minQty); // whole multiples (both in the same scale)
  return { entitled: toFixed(dec(reached.freeQty) * times, 6), slabMinQty: reached.minQty };
}

async function standingOf(tx: Tx, s: Record<string, any>, slabs: SchemeSlab[], throughDate?: string): Promise<SchemeStanding> {
  const r = await tx.query<{ bought: string; free: string }>(
    `SELECT coalesce(sum(l.accepted_qty), 0)::text AS bought, coalesce(sum(l.free_qty), 0)::text AS free
       FROM procurement.grn g JOIN procurement.grn_line l ON l.tenant_id = g.tenant_id AND l.grn_id = g.id
      WHERE g.status = 'RECEIVED' AND g.supplier_id = $1 AND l.sku_id = $2 AND g.receipt_date BETWEEN $3::date AND LEAST($4::date, $5::date)`,
    [s.supplier_id, s.sku_id, s.valid_from, s.valid_to, throughDate ?? s.valid_to],
  );
  const c = await tx.query<{ q: string }>(
    `SELECT coalesce(sum(CASE WHEN status = 'SETTLED' THEN settled_qty WHEN status = 'OPEN' THEN claim_qty ELSE 0 END), 0)::text AS q FROM procurement.scheme_claim WHERE scheme_id = $1`,
    [s.id],
  );
  const e = entitlement(slabs, r.rows[0]!.bought, s.repeating);
  const claimable = sub(sub(dec(e.entitled), dec(r.rows[0]!.free)), dec(c.rows[0]!.q));
  return {
    purchasedQty: toFixed(dec(r.rows[0]!.bought), 6),
    entitledQty: e.entitled,
    receivedFreeQty: toFixed(dec(r.rows[0]!.free), 6),
    claimedQty: toFixed(dec(c.rows[0]!.q), 6),
    claimableQty: toFixed(claimable > 0n ? claimable : 0n, 6),
    slabMinQty: e.slabMinQty,
  };
}

async function loadRow(tx: Tx, id: string, lock = false): Promise<Record<string, any>> {
  assertId(id, 'scheme');
  const r = await tx.query(`SELECT ${HEAD} FROM procurement.supplier_scheme WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw notFound('scheme');
  return r.rows[0];
}

export async function getScheme(tx: Tx, id: string): Promise<SchemeView> {
  const x = await loadRow(tx, id);
  const slabs = await slabsOf(tx, id);
  return { ...view(x, slabs), standing: await standingOf(tx, x, slabs, await businessToday(tx)) };
}

export async function listSchemes(
  tx: Tx,
  f: { supplierId?: string | undefined; skuId?: string | undefined; status?: string | undefined; activeOn?: string | undefined },
): Promise<SchemeView[]> {
  for (const [k, v] of [
    ['supplierId', f.supplierId],
    ['skuId', f.skuId],
  ] as const)
    if (v !== undefined && !UUID_RE.test(v)) throw fieldError(k, 'must be an id');
  if (f.status !== undefined && !['ACTIVE', 'INACTIVE'].includes(f.status)) throw fieldError('status', 'must be ACTIVE or INACTIVE');
  if (f.activeOn !== undefined && !isIsoDate(f.activeOn)) throw fieldError('activeOn', 'must be a date (YYYY-MM-DD)');
  const r = await tx.query(
    `SELECT ${HEAD} FROM procurement.supplier_scheme WHERE ($1::uuid IS NULL OR supplier_id = $1) AND ($2::uuid IS NULL OR sku_id = $2) AND ($3::text IS NULL OR status = $3)
        AND ($4::date IS NULL OR (valid_from <= $4::date AND valid_to >= $4::date)) ORDER BY valid_from DESC, code LIMIT 200`,
    [f.supplierId ?? null, f.skuId ?? null, f.status ?? null, f.activeOn ?? null],
  );
  const out: SchemeView[] = [];
  for (const x of r.rows) out.push(view(x, await slabsOf(tx, x.id)));
  return out;
}

export async function createScheme(tx: Tx, body: unknown): Promise<SchemeView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['code', 'name', 'supplierId', 'skuId', 'validFrom', 'validTo', 'repeating', 'slabs'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.code !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(b.code)) throw fieldError('code', 'is required: letters, digits . _ - up to 40');
  if (typeof b.name !== 'string' || b.name.trim().length < 2 || b.name.trim().length > 120) throw fieldError('name', 'is required (2-120 characters)');
  for (const k of ['supplierId', 'skuId'] as const) if (typeof b[k] !== 'string' || !UUID_RE.test(b[k] as string)) throw fieldError(k, 'is required');
  if (typeof b.validFrom !== 'string' || !isIsoDate(b.validFrom)) throw fieldError('validFrom', 'must be a date (YYYY-MM-DD)');
  if (typeof b.validTo !== 'string' || !isIsoDate(b.validTo)) throw fieldError('validTo', 'must be a date (YYYY-MM-DD)');
  if (b.validTo < b.validFrom) throw fieldError('validTo', 'cannot be before the start date');
  if (b.repeating != null && typeof b.repeating !== 'boolean') throw fieldError('repeating', 'must be true or false');
  if (!Array.isArray(b.slabs) || b.slabs.length === 0 || b.slabs.length > 20) throw fieldError('slabs', 'give 1 to 20 slabs');
  const seen = new Set<string>();
  const slabs = b.slabs.map((x, i) => {
    const s = (x ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(s)) if (!['minQty', 'freeQty'].includes(k)) throw fieldError(`slabs[${i}].${k}`, 'is not a known field');
    if (!qtyOk(s.minQty)) throw fieldError(`slabs[${i}].minQty`, 'must be a quantity above zero, as text');
    if (!qtyOk(s.freeQty)) throw fieldError(`slabs[${i}].freeQty`, 'must be a quantity above zero, as text');
    const k = toFixed(dec(s.minQty), 6);
    if (seen.has(k)) throw fieldError(`slabs[${i}].minQty`, 'appears twice');
    seen.add(k);
    return { minQty: s.minQty, freeQty: s.freeQty };
  });
  // a bigger purchase must not earn less free quantity than a smaller one
  const sorted = [...slabs].sort((a, c) => (dec(a.minQty) < dec(c.minQty) ? -1 : 1));
  for (let i = 1; i < sorted.length; i++)
    if (dec(sorted[i]!.freeQty) < dec(sorted[i - 1]!.freeQty))
      throw fieldError('slabs', 'a larger minimum quantity cannot give less free quantity than a smaller one');
  if (!(await tx.query(`SELECT 1 FROM procurement.supplier WHERE id = $1`, [b.supplierId])).rows[0]) throw notFound('supplier');
  if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [b.skuId])).rows[0]) throw notFound('product');
  if ((await tx.query(`SELECT 1 FROM procurement.supplier_scheme WHERE lower(code) = lower($1)`, [b.code])).rows[0])
    throw new DomainError('DUPLICATE', 'a scheme with this code already exists');
  const clash = await tx.query(
    `SELECT code FROM procurement.supplier_scheme WHERE supplier_id = $1 AND sku_id = $2 AND status = 'ACTIVE' AND valid_from <= $4::date AND valid_to >= $3::date LIMIT 1`,
    [b.supplierId, b.skuId, b.validFrom, b.validTo],
  );
  if (clash.rows[0]) throw new DomainError('SCHEME_OVERLAP', `scheme ${clash.rows[0].code} already covers this supplier and product in these dates`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO procurement.supplier_scheme (tenant_id, id, code, name, supplier_id, sku_id, valid_from, valid_to, repeating, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7::date, $8, $9)`,
    [id, b.code, b.name.trim(), b.supplierId, b.skuId, b.validFrom, b.validTo, b.repeating ?? false, tx.ctx.actorId],
  );
  for (const s of slabs)
    await tx.query(
      `INSERT INTO procurement.scheme_slab (tenant_id, id, scheme_id, min_qty, free_qty) VALUES (shared.current_tenant(), $1, $2, $3::numeric, $4::numeric)`,
      [uuidv7(), id, s.minQty, s.freeQty],
    );
  await audit(tx, 'procurement.scheme.create', 'procurement.supplier_scheme', id, { code: b.code, slabs: slabs.length });
  return getScheme(tx, id);
}

export async function setSchemeStatus(tx: Tx, id: string, status: unknown): Promise<SchemeView> {
  if (status !== 'ACTIVE' && status !== 'INACTIVE') throw fieldError('status', 'must be ACTIVE or INACTIVE');
  const x = await loadRow(tx, id, true);
  if (status === 'ACTIVE' && x.status !== 'ACTIVE') {
    const clash = await tx.query(
      `SELECT code FROM procurement.supplier_scheme WHERE id <> $1 AND supplier_id = $2 AND sku_id = $3 AND status = 'ACTIVE' AND valid_from <= $5::date AND valid_to >= $4::date LIMIT 1`,
      [id, x.supplier_id, x.sku_id, x.valid_from, x.valid_to],
    );
    if (clash.rows[0]) throw new DomainError('SCHEME_OVERLAP', `scheme ${clash.rows[0].code} already covers this supplier and product in these dates`);
  }
  await tx.query(`UPDATE procurement.supplier_scheme SET status = $2, version = version + 1 WHERE id = $1`, [id, status]);
  await audit(tx, 'procurement.scheme.status', 'procurement.supplier_scheme', id, { status });
  return getScheme(tx, id);
}

/** For a receipt being made: the free quantity the active scheme adds if `qty` more is bought now (suggestion for the receipt screen; nothing is saved). */
export async function schemeFreeQtyFor(
  tx: Tx,
  q: { supplierId: string; skuId: string; qty: string; onDate?: string | undefined },
): Promise<{ schemeId: string | null; code: string | null; additionalFreeQty: string }> {
  if (!UUID_RE.test(q.supplierId) || !UUID_RE.test(q.skuId)) throw fieldError('supplierId', 'supplierId and skuId must be ids');
  if (!qtyOk(q.qty)) throw fieldError('qty', 'must be a quantity above zero, as text');
  const day = q.onDate ?? (await businessToday(tx));
  if (!isIsoDate(day)) throw fieldError('onDate', 'must be a date (YYYY-MM-DD)');
  const s = (
    await tx.query(
      `SELECT ${HEAD} FROM procurement.supplier_scheme WHERE supplier_id = $1 AND sku_id = $2 AND status = 'ACTIVE' AND valid_from <= $3::date AND valid_to >= $3::date LIMIT 1`,
      [q.supplierId, q.skuId, day],
    )
  ).rows[0];
  if (!s) return { schemeId: null, code: null, additionalFreeQty: '0.000000' };
  const slabs = await slabsOf(tx, s.id);
  const st = await standingOf(tx, s, slabs, day);
  const after = entitlement(slabs, toFixed(add(dec(st.purchasedQty), dec(q.qty)), 6), s.repeating).entitled;
  const before = entitlement(slabs, st.purchasedQty, s.repeating).entitled;
  return { schemeId: s.id, code: s.code, additionalFreeQty: toFixed(sub(dec(after), dec(before)), 6) };
}

// ---- claims ---------------------------------------------------------------------------------------------------------------------------------
const band = (d: number): SchemeClaimView['ageBand'] => (d <= 30 ? '0-30' : d <= 60 ? '31-60' : d <= 90 ? '61-90' : '90+');
const CLAIM = `c.id, c.number, c.scheme_id, c.supplier_id, c.sku_id, c.claim_qty::text, c.unit_value::text, c.status, c.note, c.settled_qty::text, c.decision_note, c.raised_at,
  GREATEST(0, ((now() AT TIME ZONE 'Asia/Kolkata')::date - (c.raised_at AT TIME ZONE 'Asia/Kolkata')::date))::int AS age`;
const claim = (x: Record<string, any>): SchemeClaimView => ({
  id: x.id,
  number: x.number,
  schemeId: x.scheme_id,
  supplierId: x.supplier_id,
  skuId: x.sku_id,
  claimQty: x.claim_qty,
  unitValue: x.unit_value,
  value: toFixed(mul(dec(x.claim_qty), dec(x.unit_value)), 2),
  status: x.status,
  note: x.note ?? null,
  settledQty: x.settled_qty ?? null,
  decisionNote: x.decision_note ?? null,
  raisedAt: (x.raised_at as Date).toISOString(),
  ageDays: x.status === 'OPEN' ? x.age : 0,
  ageBand: band(x.status === 'OPEN' ? x.age : 0),
});

export async function listSchemeClaims(
  tx: Tx,
  f: { status?: string | undefined; supplierId?: string | undefined; schemeId?: string | undefined },
): Promise<SchemeClaimView[]> {
  if (f.status !== undefined && !['OPEN', 'SETTLED', 'REJECTED'].includes(f.status)) throw fieldError('status', 'is not a valid status');
  for (const [k, v] of [
    ['supplierId', f.supplierId],
    ['schemeId', f.schemeId],
  ] as const)
    if (v !== undefined && !UUID_RE.test(v)) throw fieldError(k, 'must be an id');
  const r = await tx.query(
    `SELECT ${CLAIM} FROM procurement.scheme_claim c WHERE ($1::text IS NULL OR c.status = $1) AND ($2::uuid IS NULL OR c.supplier_id = $2) AND ($3::uuid IS NULL OR c.scheme_id = $3)
      ORDER BY c.raised_at DESC, c.id DESC LIMIT 200`,
    [f.status ?? null, f.supplierId ?? null, f.schemeId ?? null],
  );
  return r.rows.map(claim);
}

async function loadSchemeClaim(tx: Tx, id: string, lock = false): Promise<Record<string, any>> {
  assertId(id, 'claim');
  const r = await tx.query(`SELECT ${CLAIM} FROM procurement.scheme_claim c WHERE c.id = $1 ${lock ? 'FOR UPDATE OF c' : ''}`, [id]);
  if (!r.rows[0]) throw notFound('claim');
  return r.rows[0];
}
export const getSchemeClaim = async (tx: Tx, id: string): Promise<SchemeClaimView> => claim(await loadSchemeClaim(tx, id));

/** Raises a claim for the claimable shortfall of a scheme (the whole shortfall unless `qty` is given). */
export async function raiseSchemeClaim(tx: Tx, schemeId: string, body: unknown): Promise<SchemeClaimView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['qty', 'note'].includes(k)) throw fieldError(k, 'is not a known field');
  if (b.qty != null && !qtyOk(b.qty)) throw fieldError('qty', 'must be a quantity above zero, as text');
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 500)) throw fieldError('note', 'must be text up to 500 characters');
  const s = await loadRow(tx, schemeId, true);
  const standing = await standingOf(tx, s, await slabsOf(tx, schemeId), await businessToday(tx));
  if (dec(standing.claimableQty) <= 0n)
    throw new DomainError('NOTHING_TO_CLAIM', 'the scheme has no unclaimed shortfall: the free quantity received covers what the slab earns');
  const qty = (b.qty as string | undefined) ?? standing.claimableQty;
  if (dec(qty) > dec(standing.claimableQty))
    throw new DomainError('CLAIM_EXCEEDS_SHORTFALL', `only ${standing.claimableQty} can be claimed`, { claimable: standing.claimableQty });
  const cost = await tx.query<{ c: string }>(
    `SELECT l.unit_cost::text AS c FROM procurement.grn g JOIN procurement.grn_line l ON l.tenant_id = g.tenant_id AND l.grn_id = g.id
      WHERE g.status = 'RECEIVED' AND g.supplier_id = $1 AND l.sku_id = $2 AND l.unit_cost > 0 ORDER BY g.receipt_date DESC, g.received_at DESC LIMIT 1`,
    [s.supplier_id, s.sku_id],
  );
  const id = uuidv7();
  const number = `SCL-${id.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO procurement.scheme_claim (tenant_id, id, number, scheme_id, supplier_id, sku_id, claim_qty, unit_value, note, raised_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, $9)`,
    [id, number, schemeId, s.supplier_id, s.sku_id, qty, cost.rows[0]?.c ?? '0', (b.note as string | undefined)?.trim() || null, tx.ctx.actorId],
  );
  await audit(tx, 'procurement.scheme.claim', 'procurement.scheme_claim', id, { number, schemeId, qty });
  await emit(tx, 'SchemeClaim', id, 'SchemeClaimRaised', { claimId: id, schemeId, supplierId: s.supplier_id, qty });
  return getSchemeClaim(tx, id);
}

export async function settleSchemeClaim(tx: Tx, id: string, body: unknown): Promise<SchemeClaimView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['settledQty', 'note'].includes(k)) throw fieldError(k, 'is not a known field');
  const x = await loadSchemeClaim(tx, id, true);
  if (x.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', `claim is ${x.status}; only an open claim can be settled`);
  const q = (b.settledQty as string | undefined) ?? x.claim_qty;
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(q)) throw fieldError('settledQty', 'must be a quantity as text');
  if (dec(q) > dec(x.claim_qty)) throw fieldError('settledQty', 'cannot be more than the claim');
  if (typeof b.note !== 'string' || b.note.trim().length < 3 || b.note.trim().length > 500)
    throw fieldError('note', 'say how it was settled (3-500 characters)');
  await tx.query(
    `UPDATE procurement.scheme_claim SET status = 'SETTLED', settled_qty = $2::numeric, decided_by = $3, decided_at = now(), decision_note = $4, version = version + 1 WHERE id = $1`,
    [id, q, tx.ctx.actorId, b.note.trim()],
  );
  await audit(tx, 'procurement.scheme.claim.settle', 'procurement.scheme_claim', id, { number: x.number, settledQty: q });
  return getSchemeClaim(tx, id);
}

export async function rejectSchemeClaim(tx: Tx, id: string, note: unknown): Promise<SchemeClaimView> {
  const x = await loadSchemeClaim(tx, id, true);
  if (typeof note !== 'string' || note.trim().length < 3 || note.trim().length > 500) throw fieldError('note', 'a reason of 3-500 characters is required');
  if (x.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', `claim is ${x.status}; only an open claim can be rejected`);
  await tx.query(
    `UPDATE procurement.scheme_claim SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, note.trim()],
  );
  await audit(tx, 'procurement.scheme.claim.reject', 'procurement.scheme_claim', id, { number: x.number });
  return getSchemeClaim(tx, id);
}
