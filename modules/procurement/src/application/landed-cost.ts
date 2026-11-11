import { DomainError, ZERO_UUID, add, dec, mul, ratio, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertPostingDateOpen } from '#org';
import { adjustLandedCost } from '#inventory';
import { postJournal } from '#finance';
import { assertId, assertInScope, audit, businessToday, emit, fieldError, notFound, scopeClause } from './common.ts';

// UC-107 / UC-305 landed cost allocation. Extra charges (freight, loading, ...) on a RECEIVED goods receipt are spread over its lines and added to the cost of the goods.
//   method VALUE  = by accepted-quantity x unit cost (free quantity carries no value, so it gets none);  QTY = by accepted + free quantity;  WEIGHT = by a weight supplied per line (the catalogue holds none).
//   The last line takes the rounding remainder so the lines always add up to the charges exactly.
// DRAFT -> APPLIED by a DIFFERENT person (also a database CHECK) | CANCELLED. Applying is one transaction: stock ledger pair per line (weighted-average costing only - FIFO layers are not built, CR-35),
// then one balanced journal: Dr 1200 Inventory (the part still in stock), Dr 5010 Cost of goods sold (the part already sold), Cr 2100 GRNI / charges accrual.
// The credit sits on 2100 until the carrier's invoice is booked; clearing it is an M10 journal (no carrier-bill flow exists in M06).

export const LANDED_KINDS = ['FREIGHT', 'LOADING', 'UNLOADING', 'INSURANCE', 'CUSTOMS', 'OTHER'] as const;
export const LANDED_METHODS = ['VALUE', 'QTY', 'WEIGHT'] as const;

export interface LandedCostLine {
  grnLineId: string;
  lineNo: number;
  skuId: string;
  skuCode: string;
  weight: string | null;
  allocated: string;
  capitalised: string | null;
  expensed: string | null;
}
export interface LandedCostView {
  id: string;
  number: string;
  grnId: string;
  branchId: string;
  method: 'VALUE' | 'QTY' | 'WEIGHT';
  status: 'DRAFT' | 'APPLIED' | 'CANCELLED';
  total: string;
  capitalised: string | null;
  expensed: string | null;
  note: string | null;
  createdBy: string;
  appliedBy: string | null;
  charges?: { kind: string; amount: string; note: string | null }[];
  lines?: LandedCostLine[];
}
const HEAD = `id, number, grn_id, branch_id, method, status, total::text, capitalised::text, expensed::text, note, created_by, applied_by`;
const head = (x: Record<string, any>): LandedCostView => ({
  id: x.id,
  number: x.number,
  grnId: x.grn_id,
  branchId: x.branch_id,
  method: x.method,
  status: x.status,
  total: x.total,
  capitalised: x.capitalised ?? null,
  expensed: x.expensed ?? null,
  note: x.note ?? null,
  createdBy: x.created_by,
  appliedBy: x.applied_by ?? null,
});

async function load(tx: Tx, id: string, scope: readonly string[] | undefined, lock = false): Promise<Record<string, any>> {
  assertId(id, 'landed cost');
  const r = await tx.query(`SELECT ${HEAD} FROM procurement.landed_cost WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  const x = r.rows[0];
  if (!x) throw notFound('landed cost');
  assertInScope(scope, x.branch_id, 'landed cost');
  return x;
}

export async function getLandedCost(tx: Tx, id: string, scope?: readonly string[]): Promise<LandedCostView> {
  const x = await load(tx, id, scope);
  const c = await tx.query(`SELECT kind, amount::text, note FROM procurement.landed_cost_charge WHERE landed_cost_id = $1 ORDER BY kind, id`, [id]);
  const l = await tx.query(
    `SELECT g.id AS grn_line_id, g.line_no, g.sku_id, s.code AS sku_code, l.weight::text, l.allocated::text, l.capitalised::text, l.expensed::text
       FROM procurement.landed_cost_line l JOIN procurement.grn_line g ON g.tenant_id = l.tenant_id AND g.id = l.grn_line_id
       JOIN catalogue.sku s ON s.tenant_id = g.tenant_id AND s.id = g.sku_id WHERE l.landed_cost_id = $1 ORDER BY g.line_no`,
    [id],
  );
  return {
    ...head(x),
    charges: c.rows.map((r) => ({ kind: r.kind, amount: r.amount, note: r.note ?? null })),
    lines: l.rows.map((r) => ({
      grnLineId: r.grn_line_id,
      lineNo: r.line_no,
      skuId: r.sku_id,
      skuCode: r.sku_code,
      weight: r.weight ?? null,
      allocated: r.allocated,
      capitalised: r.capitalised ?? null,
      expensed: r.expensed ?? null,
    })),
  };
}

export async function listLandedCosts(
  tx: Tx,
  f: { grnId?: string | undefined; status?: string | undefined; scope?: readonly string[] | undefined },
): Promise<LandedCostView[]> {
  if (f.grnId !== undefined) assertId(f.grnId, 'goods receipt');
  if (f.status !== undefined && !['DRAFT', 'APPLIED', 'CANCELLED'].includes(f.status)) throw fieldError('status', 'is not a valid status');
  const p: unknown[] = [f.grnId ?? null, f.status ?? null];
  const sc = scopeClause(f.scope, 'branch_id', p);
  const r = await tx.query(
    `SELECT ${HEAD} FROM procurement.landed_cost WHERE ($1::uuid IS NULL OR grn_id = $1) AND ($2::text IS NULL OR status = $2)${sc} ORDER BY created_at DESC, id DESC LIMIT 200`,
    p,
  );
  return r.rows.map(head);
}

/** Spreads `total` over the weights (all in the 6-decimal scale); the last line takes the remainder. A zero-weight line gets nothing. */
export function allocate(total: bigint, basis: readonly bigint[]): bigint[] {
  const sum = basis.reduce((s, b) => s + b, 0n);
  if (sum <= 0n) throw new DomainError('VALIDATION_FAILED', 'there is nothing to spread the charges over');
  let left = total;
  const out: bigint[] = [];
  const lastIdx = basis
    .map((b, i) => (b > 0n ? i : -1))
    .filter((i) => i >= 0)
    .pop()!;
  basis.forEach((b, i) => {
    if (i === lastIdx) {
      out.push(left);
      return;
    }
    const part = b > 0n ? dec(toFixed(ratio(total, b, sum), 4)) : 0n;
    out.push(part);
    left = sub(left, part);
  });
  return out;
}

export async function createLandedCost(tx: Tx, body: unknown, scope?: readonly string[]): Promise<LandedCostView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['grnId', 'method', 'charges', 'weights', 'note'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.grnId !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.grnId)) throw fieldError('grnId', 'is required');
  if (typeof b.method !== 'string' || !(LANDED_METHODS as readonly string[]).includes(b.method)) throw fieldError('method', 'must be VALUE, QTY or WEIGHT');
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 500)) throw fieldError('note', 'must be text up to 500 characters');
  if (!Array.isArray(b.charges) || b.charges.length === 0 || b.charges.length > 20) throw fieldError('charges', 'give 1 to 20 charges');
  let total = 0n;
  const charges = b.charges.map((x, i) => {
    const c = (x ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(c)) if (!['kind', 'amount', 'note'].includes(k)) throw fieldError(`charges[${i}].${k}`, 'is not a known field');
    if (typeof c.kind !== 'string' || !(LANDED_KINDS as readonly string[]).includes(c.kind))
      throw fieldError(`charges[${i}].kind`, `must be one of ${LANDED_KINDS.join(', ')}`);
    if (typeof c.amount !== 'string' || !/^\d{1,13}(\.\d{1,2})?$/.test(c.amount) || Number(c.amount) <= 0)
      throw fieldError(`charges[${i}].amount`, 'must be an amount above zero, up to 2 decimals, as text');
    if (c.note != null && (typeof c.note !== 'string' || c.note.length > 200)) throw fieldError(`charges[${i}].note`, 'must be text up to 200 characters');
    total = add(total, dec(c.amount));
    return { kind: c.kind, amount: c.amount, note: (c.note as string | null | undefined) ?? null };
  });
  const g = (await tx.query(`SELECT id, branch_id, status, warehouse_id FROM procurement.grn WHERE id = $1`, [b.grnId.toLowerCase()])).rows[0];
  if (!g) throw notFound('goods receipt');
  assertInScope(scope, g.branch_id, 'goods receipt');
  if (g.status !== 'RECEIVED') throw new DomainError('INVALID_STATE', `goods receipt is ${g.status}; a landed cost is added to a received receipt`);
  const lines = (
    await tx.query(
      `SELECT id, line_no, accepted_qty::text, free_qty::text, unit_cost::text FROM procurement.grn_line WHERE grn_id = $1 AND accepted_qty + free_qty > 0 ORDER BY line_no`,
      [g.id],
    )
  ).rows;
  if (lines.length === 0) throw new DomainError('INVALID_STATE', 'the receipt has no accepted goods to add the charges to');
  const weights = (b.weights ?? {}) as Record<string, unknown>;
  if (typeof weights !== 'object' || Array.isArray(weights)) throw fieldError('weights', 'must map a receipt line number to a weight');
  for (const k of Object.keys(weights)) if (!lines.some((l) => String(l.line_no) === k)) throw fieldError(`weights.${k}`, 'is not a line of this receipt');
  let basis: bigint[];
  if (b.method === 'VALUE') basis = lines.map((l) => mul(dec(l.accepted_qty), dec(l.unit_cost)));
  else if (b.method === 'QTY') basis = lines.map((l) => add(dec(l.accepted_qty), dec(l.free_qty)));
  else {
    basis = lines.map((l) => {
      const w = weights[String(l.line_no)];
      if (typeof w !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(w) || Number(w) <= 0)
        throw fieldError(`weights.${l.line_no}`, 'a weight above zero is needed for every line, as text');
      return dec(w);
    });
  }
  if (basis.every((x) => x <= 0n)) throw new DomainError('VALIDATION_FAILED', 'the lines carry no value to spread the charges over; use QTY or WEIGHT');
  const shares = allocate(total, basis);
  const id = uuidv7();
  const number = `LC-${id.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO procurement.landed_cost (tenant_id, id, number, grn_id, branch_id, method, total, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7, $8)`,
    [id, number, g.id, g.branch_id, b.method, toFixed(total, 4), b.note ?? null, tx.ctx.actorId],
  );
  for (const c of charges)
    await tx.query(
      `INSERT INTO procurement.landed_cost_charge (tenant_id, id, landed_cost_id, kind, amount, note) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5)`,
      [uuidv7(), id, c.kind, c.amount, c.note],
    );
  for (const [i, l] of lines.entries())
    await tx.query(
      `INSERT INTO procurement.landed_cost_line (tenant_id, id, landed_cost_id, grn_line_id, weight, allocated) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::numeric)`,
      [uuidv7(), id, l.id, b.method === 'WEIGHT' ? toFixed(basis[i]!, 6) : null, toFixed(shares[i]!, 4)],
    );
  await audit(tx, 'procurement.landed_cost.create', 'procurement.landed_cost', id, { number, total: toFixed(total, 4), method: b.method });
  return getLandedCost(tx, id, scope);
}

export async function applyLandedCost(tx: Tx, id: string, scope?: readonly string[]): Promise<LandedCostView> {
  const x = await load(tx, id, scope, true);
  if (x.status === 'APPLIED' && x.applied_by === tx.ctx.actorId) return getLandedCost(tx, id, scope);
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `landed cost is ${x.status}; only a draft can be applied`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who prepared the landed cost cannot apply it');
  const g = (await tx.query(`SELECT id, status, warehouse_id, branch_id FROM procurement.grn WHERE id = $1 FOR UPDATE`, [x.grn_id])).rows[0]!;
  if (g.status !== 'RECEIVED') throw new DomainError('INVALID_STATE', `goods receipt is ${g.status}; the charges can no longer be added to it`);
  const day = await businessToday(tx);
  await assertPostingDateOpen(tx, day);
  const lines = (
    await tx.query(
      `SELECT l.id, l.allocated::text, g.sku_id, g.batch_id, (g.accepted_qty + g.free_qty)::text AS qty
         FROM procurement.landed_cost_line l JOIN procurement.grn_line g ON g.tenant_id = l.tenant_id AND g.id = l.grn_line_id WHERE l.landed_cost_id = $1 ORDER BY g.line_no`,
      [id],
    )
  ).rows;
  let cap = 0n;
  let exp = 0n;
  for (const l of lines) {
    if (dec(l.allocated) <= 0n) {
      await tx.query(`UPDATE procurement.landed_cost_line SET capitalised = 0, expensed = 0 WHERE id = $1`, [l.id]);
      continue;
    }
    const r = await adjustLandedCost(tx, {
      warehouseId: g.warehouse_id,
      skuId: l.sku_id,
      batchId: l.batch_id && l.batch_id !== ZERO_UUID ? l.batch_id : null,
      lineQty: l.qty,
      amount: l.allocated,
      sourceType: 'procurement.landed_cost',
      sourceId: id,
      sourceLineId: l.id,
      businessDate: day,
    });
    await tx.query(`UPDATE procurement.landed_cost_line SET capitalised = $2::numeric, expensed = $3::numeric WHERE id = $1`, [
      l.id,
      r.capitalised,
      r.expensed,
    ]);
    cap = add(cap, dec(r.capitalised));
    exp = add(exp, dec(r.expensed));
  }
  const journal = await postJournal(tx, {
    journalDate: day,
    sourceType: 'procurement.landed_cost',
    sourceId: id,
    purpose: 'LANDED_COST',
    narration: `Landed cost ${x.number}`,
    lines: [
      ...(cap > 0n ? [{ accountCode: '1200', debit: toFixed(cap, 4), branchId: g.branch_id }] : []),
      ...(exp > 0n ? [{ accountCode: '5010', debit: toFixed(exp, 4), branchId: g.branch_id }] : []),
      { accountCode: '2100', credit: x.total, branchId: g.branch_id },
    ],
  });
  await tx.query(
    `UPDATE procurement.landed_cost SET status = 'APPLIED', applied_by = $2, applied_at = now(), capitalised = $3::numeric, expensed = $4::numeric, journal_id = $5, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, toFixed(cap, 4), toFixed(exp, 4), journal.journalId],
  );
  await audit(tx, 'procurement.landed_cost.apply', 'procurement.landed_cost', id, {
    number: x.number,
    capitalised: toFixed(cap, 4),
    expensed: toFixed(exp, 4),
  });
  await emit(tx, 'LandedCost', id, 'LandedCostApplied', { landedCostId: id, goodsReceiptId: x.grn_id, total: x.total });
  return getLandedCost(tx, id, scope);
}

export async function cancelLandedCost(tx: Tx, id: string, scope?: readonly string[]): Promise<LandedCostView> {
  const x = await load(tx, id, scope, true);
  if (x.status === 'CANCELLED') return getLandedCost(tx, id, scope);
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `landed cost is ${x.status}; only a draft can be cancelled`);
  await tx.query(`UPDATE procurement.landed_cost SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.landed_cost.cancel', 'procurement.landed_cost', id, { number: x.number });
  return getLandedCost(tx, id, scope);
}
