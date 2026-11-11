import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { allocateReceipt, createReceipt, getReceipt } from '#credit';
import { priceFor } from '#catalogue';

// UC-124 advance receipt against a booking, UC-115 promotional schemes, UC-130 subsidized sale record, UC-140 rule-based cross-sell.

const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
const audit = (tx: Tx, action: string, type: string, id: string, detail: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType: type, targetId: id, detail });
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cents = (s: string): bigint => {
  const [i, f = ''] = s.split('.');
  return BigInt(i!) * 100n + BigInt((f + '00').slice(0, 2));
};
const money = (c: bigint): string => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;

// ---- UC-124 ----------------------------------------------------------------------------------------------------------------------------------
export interface AdvanceView {
  id: string;
  orderId: string;
  receiptId: string;
  receiptNumber: string;
  amount: string;
  onAccount: string;
}
async function openOrder(tx: Tx, orderId: string, scope: readonly string[] | undefined, lock: boolean): Promise<Record<string, any>> {
  if (!UUID_RE.test(orderId)) throw notFound('sales order');
  const o = (
    await tx.query(
      `SELECT id, number, branch_id, customer_id, status, total::numeric(19,2)::text AS total FROM sales.sales_document WHERE id = $1 AND kind = 'ORDER' ${lock ? 'FOR UPDATE' : ''}`,
      [orderId],
    )
  ).rows[0];
  if (!o || (scope && scope.length > 0 && !scope.includes(o.branch_id))) throw notFound('sales order');
  return o;
}
export async function advancesOf(tx: Tx, orderId: string, scope?: readonly string[]): Promise<{ items: AdvanceView[]; total: string; balanceDue: string }> {
  const o = await openOrder(tx, orderId, scope, false);
  const r = await tx.query(`SELECT id, receipt_id, amount::text FROM sales.order_advance WHERE order_id = $1 ORDER BY created_at, id`, [orderId]);
  const items: AdvanceView[] = [];
  let sum = 0n;
  for (const x of r.rows) {
    const rc = await getReceipt(tx, x.receipt_id, scope);
    items.push({ id: x.id, orderId, receiptId: x.receipt_id, receiptNumber: rc.number, amount: x.amount, onAccount: rc.onAccount });
    sum += cents(x.amount);
  }
  const due = cents(o.total) - sum;
  return { items, total: money(sum), balanceDue: money(due > 0n ? due : 0n) };
}
/** Takes an advance from the customer against an OPEN order: an on-account M09 receipt (money in, nothing allocated) linked to the order. The total of advances cannot pass the order total. */
export async function takeAdvance(tx: Tx, orderId: string, body: unknown, scope?: readonly string[], shiftId?: string | null): Promise<AdvanceView> {
  const o = await openOrder(tx, orderId, scope, true);
  if (o.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', `order is ${o.status}; an advance is taken on an open order`);
  if (!o.customer_id) throw bad('order', 'an advance needs a registered customer on the order');
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['amount', 'modeCode', 'reference', 'receiptDate', 'chequeNo', 'chequeBank', 'chequeDate'].includes(k)) throw bad(k, 'is not a known field');
  if (typeof b.amount !== 'string' || !/^\d{1,12}(\.\d{1,2})?$/.test(b.amount) || cents(b.amount) <= 0n)
    throw bad('amount', 'must be an amount above zero, as text');
  const already = (await advancesOf(tx, orderId, scope)).total;
  if (cents(already) + cents(b.amount) > cents(o.total))
    throw new DomainError('ADVANCE_EXCEEDS_ORDER', `advances would pass the order total ${o.total}`, { orderTotal: o.total, alreadyTaken: already });
  const today = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  const rc = await createReceipt(
    tx,
    {
      ...b,
      customerId: o.customer_id,
      branchId: o.branch_id,
      receiptDate: b.receiptDate ?? today,
      reference: b.reference ?? `Advance ${o.number}`,
      allocations: [],
    },
    scope,
    shiftId,
  );
  const id = uuidv7();
  await tx.query(
    `INSERT INTO sales.order_advance (tenant_id, id, order_id, receipt_id, amount, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5)`,
    [id, orderId, rc.id, b.amount, tx.ctx.actorId],
  );
  await audit(tx, 'sales.order.advance', 'sales.sales_document', orderId, { receiptId: rc.id, amount: b.amount });
  return { id, orderId, receiptId: rc.id, receiptNumber: rc.number, amount: b.amount, onAccount: rc.onAccount };
}
/** After an order becomes an invoice with a receivable, the order's advances settle it (oldest first, never more than is due). Returns what was allocated. */
export async function settleAdvancesAgainst(tx: Tx, orderId: string, invoiceId: string): Promise<string> {
  const rv = (
    await tx.query(
      `SELECT v.id, (v.amount - coalesce((SELECT sum(e.amount) FROM credit.receivable_entry e WHERE e.receivable_id = v.id), 0))::numeric(19,2)::text AS due
         FROM credit.receivable v WHERE v.doc_type = 'INVOICE' AND v.doc_id = $1`,
      [invoiceId],
    )
  ).rows[0];
  if (!rv) return '0.00';
  let due = cents(rv.due);
  let done = 0n;
  const adv = await tx.query(`SELECT receipt_id FROM sales.order_advance WHERE order_id = $1 ORDER BY created_at, id`, [orderId]);
  for (const a of adv.rows) {
    if (due <= 0n) break;
    const rc = await getReceipt(tx, a.receipt_id);
    const free = cents(rc.onAccount.replace(/(\.\d{2})\d*$/, '$1'));
    const use = free < due ? free : due;
    if (use <= 0n) continue;
    await allocateReceipt(tx, a.receipt_id, { allocations: [{ receivableId: rv.id, amount: money(use) }] });
    due -= use;
    done += use;
  }
  if (done > 0n) await audit(tx, 'sales.order.advance_settled', 'sales.sales_document', orderId, { invoiceId, amount: money(done) });
  return money(done);
}

// ---- UC-115 ----------------------------------------------------------------------------------------------------------------------------------
export interface PromotionView {
  id: string;
  code: string;
  name: string;
  skuId: string;
  kind: 'PERCENT_OFF' | 'AMOUNT_OFF';
  value: string;
  minQty: string;
  validFrom: string;
  validTo: string;
  status: 'DRAFT' | 'ACTIVE' | 'ENDED';
  createdBy: string;
  approvedBy: string | null;
}
const PCOLS = `id, code, name, sku_id, kind, value::text, min_qty::text, to_char(valid_from,'YYYY-MM-DD') AS valid_from, to_char(valid_to,'YYYY-MM-DD') AS valid_to, status, created_by, approved_by`;
const promo = (x: Record<string, any>): PromotionView => ({
  id: x.id,
  code: x.code,
  name: x.name,
  skuId: x.sku_id,
  kind: x.kind,
  value: x.value,
  minQty: x.min_qty,
  validFrom: x.valid_from,
  validTo: x.valid_to,
  status: x.status,
  createdBy: x.created_by,
  approvedBy: x.approved_by ?? null,
});
export async function createPromotion(tx: Tx, body: unknown): Promise<PromotionView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['code', 'name', 'skuId', 'kind', 'value', 'minQty', 'validFrom', 'validTo'].includes(k)) throw bad(k, 'is not a known field');
  if (typeof b.code !== 'string' || !/^[A-Z0-9_-]{2,30}$/.test(b.code)) throw bad('code', 'must be 2-30 capital letters, digits, - or _');
  if (typeof b.name !== 'string' || b.name.trim().length < 2 || b.name.length > 120) throw bad('name', 'must be 2-120 characters');
  if (typeof b.skuId !== 'string' || !UUID_RE.test(b.skuId)) throw bad('skuId', 'is required');
  if (!['PERCENT_OFF', 'AMOUNT_OFF'].includes(b.kind as string)) throw bad('kind', 'must be PERCENT_OFF or AMOUNT_OFF');
  if (typeof b.value !== 'string' || !/^\d{1,12}(\.\d{1,4})?$/.test(b.value) || Number(b.value) <= 0) throw bad('value', 'must be above zero, as text');
  if (b.kind === 'PERCENT_OFF' && Number(b.value) > 100) throw bad('value', 'a percent cannot pass 100');
  const minQty = b.minQty ?? '1';
  if (typeof minQty !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(minQty) || Number(minQty) <= 0) throw bad('minQty', 'must be above zero, as text');
  for (const k of ['validFrom', 'validTo']) if (typeof b[k] !== 'string' || !DATE.test(b[k] as string)) throw bad(k, 'must be a date (YYYY-MM-DD)');
  if ((b.validTo as string) < (b.validFrom as string)) throw bad('validTo', 'cannot be before validFrom');
  if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [b.skuId])).rows[0]) throw notFound('product');
  if ((await tx.query(`SELECT 1 FROM sales.promotion WHERE code = $1`, [b.code])).rows[0])
    throw new DomainError('DUPLICATE', `scheme ${b.code} already exists`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO sales.promotion (tenant_id, id, code, name, sku_id, kind, value, min_qty, valid_from, valid_to, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6::numeric,$7::numeric,$8::date,$9::date,$10)`,
    [id, b.code, b.name.trim(), b.skuId, b.kind, b.value, minQty, b.validFrom, b.validTo, tx.ctx.actorId],
  );
  await audit(tx, 'sales.promotion.create', 'sales.promotion', id, { code: b.code });
  return getPromotion(tx, id);
}
export async function getPromotion(tx: Tx, id: string): Promise<PromotionView> {
  if (!UUID_RE.test(id)) throw notFound('scheme');
  const r = (await tx.query(`SELECT ${PCOLS} FROM sales.promotion WHERE id = $1`, [id])).rows[0];
  if (!r) throw notFound('scheme');
  return promo(r);
}
export async function listPromotions(tx: Tx, status?: string): Promise<PromotionView[]> {
  if (status !== undefined && !['DRAFT', 'ACTIVE', 'ENDED'].includes(status)) throw bad('status', 'is not a valid status');
  return (
    await tx.query(`SELECT ${PCOLS} FROM sales.promotion WHERE ($1::text IS NULL OR status = $1) ORDER BY valid_from DESC, code LIMIT 200`, [status ?? null])
  ).rows.map(promo);
}
export async function activatePromotion(tx: Tx, id: string): Promise<PromotionView> {
  const x = await getPromotion(tx, id);
  if (x.status === 'ACTIVE' && x.approvedBy === tx.ctx.actorId) return x;
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `scheme is ${x.status}; only a draft is activated`);
  if (x.createdBy === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who made the scheme cannot activate it');
  await tx.query(`UPDATE sales.promotion SET status = 'ACTIVE', approved_by = $2 WHERE id = $1`, [id, tx.ctx.actorId]);
  await audit(tx, 'sales.promotion.activate', 'sales.promotion', id, { code: x.code });
  return getPromotion(tx, id);
}
export async function endPromotion(tx: Tx, id: string): Promise<PromotionView> {
  const x = await getPromotion(tx, id);
  if (x.status === 'ENDED') return x;
  if (x.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', `scheme is ${x.status}; only an active scheme is ended`);
  await tx.query(`UPDATE sales.promotion SET status = 'ENDED' WHERE id = $1`, [id]);
  await audit(tx, 'sales.promotion.end', 'sales.promotion', id, { code: x.code });
  return getPromotion(tx, id);
}
export interface PromotionOffer {
  promotionId: string;
  code: string;
  name: string;
  skuId: string;
  kind: 'PERCENT_OFF' | 'AMOUNT_OFF';
  discountPct: string | null;
  discountPerUnit: string | null;
  nextOffer: { minQty: string; needMoreQty: string } | null;
}
/**
 * Which active schemes apply to a cart on a date: per product the best one (the largest saving at the quantity). A scheme whose minimum is not reached yet is shown as the next offer
 * ("add 2 more to get ..."). It is an evaluation: the cashier / POS applies it as a line discount, still checked against the discount limits (M07-OD-05).
 */
export async function evaluatePromotions(tx: Tx, body: unknown): Promise<{ applied: PromotionOffer[]; upcoming: PromotionOffer[] }> {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.date !== 'string' || !DATE.test(b.date)) throw bad('date', 'must be a date (YYYY-MM-DD)');
  const lines = b.lines;
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 200) throw bad('lines', 'give 1 to 200 lines');
  const applied: PromotionOffer[] = [];
  const upcoming: PromotionOffer[] = [];
  for (const [i, l] of (lines as Record<string, unknown>[]).entries()) {
    if (typeof l?.skuId !== 'string' || !UUID_RE.test(l.skuId)) throw bad(`lines[${i}].skuId`, 'is required');
    if (typeof l.qty !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(l.qty) || Number(l.qty) <= 0) throw bad(`lines[${i}].qty`, 'must be above zero, as text');
    const price = (await priceFor(tx, { skuId: l.skuId, onDate: b.date, qty: l.qty }).catch(() => ({ price: '0' }))).price;
    const rows = (
      await tx.query(
        `SELECT ${PCOLS} FROM sales.promotion WHERE sku_id = $1 AND status = 'ACTIVE' AND valid_from <= $2::date AND valid_to >= $2::date ORDER BY min_qty`,
        [l.skuId, b.date],
      )
    ).rows.map(promo);
    const unit = (p: PromotionView): number => (p.kind === 'PERCENT_OFF' ? (Number(price) * Number(p.value)) / 100 : Math.min(Number(p.value), Number(price)));
    const ok = rows.filter((p) => Number(l.qty) >= Number(p.minQty)).sort((a, c) => unit(c) - unit(a) || a.code.localeCompare(c.code));
    const offer = (p: PromotionView, next: boolean): PromotionOffer => ({
      promotionId: p.id,
      code: p.code,
      name: p.name,
      skuId: p.skuId,
      kind: p.kind,
      discountPct: p.kind === 'PERCENT_OFF' ? p.value : null,
      discountPerUnit: p.kind === 'AMOUNT_OFF' ? p.value : null,
      nextOffer: next ? { minQty: p.minQty, needMoreQty: String(Math.round((Number(p.minQty) - Number(l.qty)) * 1e6) / 1e6) } : null,
    });
    if (ok[0]) applied.push(offer(ok[0], false));
    const nxt = rows.find((p) => Number(l.qty) < Number(p.minQty) && (!ok[0] || unit(p) > unit(ok[0])));
    if (nxt) upcoming.push(offer(nxt, true));
  }
  return { applied, upcoming };
}

// ---- UC-130 ----------------------------------------------------------------------------------------------------------------------------------
export interface SubsidizedRow {
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  branchId: string;
  farmerRef: string | null;
  skuId: string;
  skuCode: string;
  qty: string;
  unitPrice: string;
  lineTotal: string;
}
/** The subsidized-fertilizer sale record: every finalized sale line of a subsidized product in the period, with the farmer reference, plus quantity per farmer. */
export async function subsidizedSales(
  tx: Tx,
  f: { from: string; to: string; branchId?: string | undefined; scope?: readonly string[] | undefined },
): Promise<{ rows: SubsidizedRow[]; perFarmer: { farmerRef: string | null; qty: string; total: string }[] }> {
  if (!DATE.test(f.from)) throw bad('from', 'must be a date (YYYY-MM-DD)');
  if (!DATE.test(f.to)) throw bad('to', 'must be a date (YYYY-MM-DD)');
  if (f.to < f.from) throw bad('to', 'cannot be before from');
  if (f.branchId !== undefined && !UUID_RE.test(f.branchId)) throw bad('branchId', 'must be an id');
  const p: unknown[] = [f.from, f.to, f.branchId ?? null, f.scope && f.scope.length > 0 ? [...f.scope] : null];
  const r = await tx.query(
    `SELECT i.id AS invoice_id, i.number, to_char(i.invoice_date,'YYYY-MM-DD') AS d, i.branch_id, i.farmer_ref, l.sku_id, s.code, l.qty_base::text AS qty, l.unit_price::text AS price, l.line_total::numeric(19,2)::text AS total
       FROM sales.invoice i JOIN sales.invoice_line l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
      WHERE s.is_subsidized AND i.status = 'FINALIZED' AND i.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR i.branch_id = $3) AND ($4::uuid[] IS NULL OR i.branch_id = ANY($4))
      ORDER BY i.invoice_date, i.number, l.sku_id LIMIT 5000`,
    p,
  );
  const rows: SubsidizedRow[] = r.rows.map((x) => ({
    invoiceId: x.invoice_id,
    invoiceNumber: x.number,
    invoiceDate: x.d,
    branchId: x.branch_id,
    farmerRef: x.farmer_ref ?? null,
    skuId: x.sku_id,
    skuCode: x.code,
    qty: x.qty,
    unitPrice: x.price,
    lineTotal: x.total,
  }));
  const by = new Map<string, { qty: number; total: bigint }>();
  for (const x of rows) {
    const k = x.farmerRef ?? '';
    const c = by.get(k) ?? { qty: 0, total: 0n };
    c.qty += Number(x.qty);
    c.total += cents(x.lineTotal);
    by.set(k, c);
  }
  return { rows, perFarmer: [...by].map(([k, v]) => ({ farmerRef: k || null, qty: String(Math.round(v.qty * 1e6) / 1e6), total: money(v.total) })) };
}

// ---- UC-140 ----------------------------------------------------------------------------------------------------------------------------------
export interface CrossSell {
  skuId: string;
  skuCode: string;
  skuName: string;
  crops: string[];
  score: number;
  reason: string;
  available: string | null;
}
/**
 * Rule: products in the cart are mapped to crops (M04 crop-product map); other sellable, in-stock products mapped to the same crop are suggested, ranked by the number of crops shared.
 * With a branch, products with nothing available there are left out. A suggestion only - nothing is added to the cart.
 */
export async function crossSell(tx: Tx, f: { skuIds: string[]; branchId?: string | undefined; limit?: number | undefined }): Promise<CrossSell[]> {
  if (!Array.isArray(f.skuIds) || f.skuIds.length === 0 || f.skuIds.length > 100 || f.skuIds.some((s) => !UUID_RE.test(s)))
    throw bad('skuIds', 'give 1 to 100 product ids');
  if (f.branchId !== undefined && !UUID_RE.test(f.branchId)) throw bad('branchId', 'must be an id');
  const limit = Math.min(Math.max(f.limit ?? 5, 1), 20);
  const r = await tx.query(
    `WITH crops AS (SELECT DISTINCT lower(crop) AS crop FROM catalogue.sku_crop_map WHERE sku_id = ANY($1::uuid[])),
          stock AS (SELECT b.sku_id, sum(b.on_hand - b.reserved) AS avail FROM inventory.stock_balance b JOIN org.warehouse w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id
                     WHERE $2::uuid IS NULL OR w.branch_id = $2 GROUP BY b.sku_id)
     SELECT s.id, s.code, s.name, array_agg(DISTINCT m.crop ORDER BY m.crop) AS crops, count(DISTINCT lower(m.crop))::int AS score, coalesce(st.avail, 0)::text AS avail
       FROM catalogue.sku_crop_map m JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id LEFT JOIN stock st ON st.sku_id = s.id
      WHERE lower(m.crop) IN (SELECT crop FROM crops) AND NOT (s.id = ANY($1::uuid[])) AND s.status = 'ACTIVE' AND s.sellable AND NOT s.banned AND NOT s.sale_blocked
        AND ($2::uuid IS NULL OR coalesce(st.avail, 0) > 0)
      GROUP BY s.id, s.code, s.name, st.avail ORDER BY score DESC, s.code LIMIT ${limit}`,
    [f.skuIds, f.branchId ?? null],
  );
  return r.rows.map((x) => ({
    skuId: x.id,
    skuCode: x.code,
    skuName: x.name,
    crops: x.crops,
    score: x.score,
    reason: `Used on ${(x.crops as string[]).join(', ')}, like a product in the cart`,
    available: f.branchId ? x.avail : null,
  }));
}
