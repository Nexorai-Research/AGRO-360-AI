import type { Tx } from '#kernel';
import { isIsoDate } from '../domain/procurement.ts';
import { assertId, fieldError, notFound, scopeClause } from './common.ts';

// UC-109 supplier performance rating and UC-301 supplier lead-time history. Both are computed from posted goods receipts against their purchase orders, so they cannot disagree with the
// documents. Reversed and cancelled receipts, and direct purchases (no purchase order), are not counted.
//   lead days   = receipt date - order date, per receipt (the first receipt of an order is the order's lead time)
//   on time     = receipt date <= the order's expected date (orders without an expected date are left out of this figure)
//   quality     = 100 - (rejected + damaged) / received x 100
//   fill rate   = accepted / ordered x 100 (capped at 100; receipts without an ordered quantity are left out)
//   score       = 40% on time + 30% quality + 30% fill rate, over the figures that exist; band A >= 85, B >= 70, C >= 50, otherwise D. Weights are stated here, not tuned per franchise.

export const RATING_WEIGHTS = { onTime: 0.4, quality: 0.3, fill: 0.3 } as const;
export const ratingBand = (score: number): 'A' | 'B' | 'C' | 'D' => (score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D');

export interface SupplierPerformance {
  supplierId: string;
  code: string;
  name: string;
  receipts: number;
  orders: number;
  avgLeadDays: string | null;
  statedLeadDays: number | null;
  onTimePct: string | null;
  qualityPct: string | null;
  fillPct: string | null;
  score: string | null;
  band: 'A' | 'B' | 'C' | 'D' | null;
}
const pct = (n: unknown): number | null => (n === null || n === undefined ? null : Number(n));

export async function supplierPerformance(
  tx: Tx,
  f: { from: string; to: string; supplierId?: string; scope?: readonly string[] },
): Promise<{ from: string; to: string; weights: typeof RATING_WEIGHTS; rows: SupplierPerformance[] }> {
  for (const k of ['from', 'to'] as const) if (!isIsoDate(f[k])) throw fieldError(k, 'must be a date (YYYY-MM-DD)');
  if (f.from > f.to) throw fieldError('from', 'is after the end date');
  if (f.supplierId) assertId(f.supplierId, 'supplier');
  const p: unknown[] = [f.from, f.to, f.supplierId ?? null];
  const sc = scopeClause(f.scope, 'g.branch_id', p);
  const r = await tx.query(
    `WITH g AS (
       SELECT g.id, g.supplier_id, g.po_id, g.receipt_date, po.order_date, po.expected_date,
              (SELECT coalesce(sum(received_qty),0) FROM procurement.grn_line WHERE grn_id = g.id) AS received,
              (SELECT coalesce(sum(accepted_qty),0) FROM procurement.grn_line WHERE grn_id = g.id) AS accepted,
              (SELECT coalesce(sum(rejected_qty + damaged_qty),0) FROM procurement.grn_line WHERE grn_id = g.id) AS bad,
              (SELECT coalesce(sum(ordered_qty),0) FROM procurement.grn_line WHERE grn_id = g.id AND ordered_qty IS NOT NULL) AS ordered,
              (SELECT coalesce(sum(accepted_qty),0) FROM procurement.grn_line WHERE grn_id = g.id AND ordered_qty IS NOT NULL) AS accepted_ordered
         FROM procurement.grn g JOIN procurement.purchase_order po ON po.tenant_id = g.tenant_id AND po.id = g.po_id
        WHERE g.status = 'RECEIVED' AND g.receipt_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR g.supplier_id = $3)${sc})
     SELECT s.id::text AS supplier_id, s.code, s.name, s.lead_time_days, count(g.id)::int AS receipts, count(DISTINCT g.po_id)::int AS orders,
            avg(g.receipt_date - g.order_date)::text AS avg_lead,
            (100.0 * count(*) FILTER (WHERE g.expected_date IS NOT NULL AND g.receipt_date <= g.expected_date) / NULLIF(count(*) FILTER (WHERE g.expected_date IS NOT NULL), 0))::text AS on_time,
            (100.0 - 100.0 * sum(g.bad) / NULLIF(sum(g.received), 0))::text AS quality,
            (LEAST(100.0, 100.0 * sum(g.accepted_ordered) / NULLIF(sum(g.ordered), 0)))::text AS fill
       FROM g JOIN procurement.supplier s ON s.tenant_id = shared.current_tenant() AND s.id = g.supplier_id
      GROUP BY s.id, s.code, s.name, s.lead_time_days ORDER BY s.code`,
    p,
  );
  const rows = r.rows.map((x): SupplierPerformance => {
    const parts: [number, number | null][] = [
      [RATING_WEIGHTS.onTime, pct(x.on_time)],
      [RATING_WEIGHTS.quality, pct(x.quality)],
      [RATING_WEIGHTS.fill, pct(x.fill)],
    ];
    const have = parts.filter((q): q is [number, number] => q[1] !== null);
    const weight = have.reduce((s, q) => s + q[0], 0);
    const score = weight > 0 ? have.reduce((s, q) => s + q[0] * q[1], 0) / weight : null;
    const fix = (n: number | null): string | null => (n === null ? null : n.toFixed(2));
    return {
      supplierId: x.supplier_id,
      code: x.code,
      name: x.name,
      receipts: x.receipts,
      orders: x.orders,
      avgLeadDays: x.avg_lead === null ? null : toFixed2(x.avg_lead),
      statedLeadDays: x.lead_time_days ?? null,
      onTimePct: fix(pct(x.on_time)),
      qualityPct: fix(pct(x.quality)),
      fillPct: fix(pct(x.fill)),
      score: fix(score),
      band: score === null ? null : ratingBand(score),
    };
  });
  return { from: f.from, to: f.to, weights: RATING_WEIGHTS, rows };
}
const toFixed2 = (s: string): string => Number(s).toFixed(2);

export interface LeadTimeRow {
  poId: string;
  poNumber: string | null;
  orderDate: string;
  expectedDate: string | null;
  firstReceiptDate: string;
  leadDays: number;
  lateDays: number | null;
}
/** UC-301: the observed lead time of every order of one supplier (order date to first posted receipt), against the expected date and the lead time stated on the supplier. */
export async function leadTimeHistory(
  tx: Tx,
  supplierId: string,
  f: { from?: string; to?: string; scope?: readonly string[] } = {},
): Promise<{ supplierId: string; statedLeadDays: number | null; observedAvgDays: string | null; orders: LeadTimeRow[] }> {
  assertId(supplierId, 'supplier');
  for (const k of ['from', 'to'] as const) if (f[k] !== undefined && !isIsoDate(f[k]!)) throw fieldError(k, 'must be a date (YYYY-MM-DD)');
  const s = await tx.query<{ lead_time_days: number | null }>(`SELECT lead_time_days FROM procurement.supplier WHERE id = $1`, [supplierId]);
  if (!s.rows[0]) throw notFound('supplier');
  const p: unknown[] = [supplierId, f.from ?? null, f.to ?? null];
  const sc = scopeClause(f.scope, 'po.branch_id', p);
  const r = await tx.query(
    `SELECT po.id::text, po.number, to_char(po.order_date,'YYYY-MM-DD') AS order_date, to_char(po.expected_date,'YYYY-MM-DD') AS expected_date,
            to_char(min(g.receipt_date),'YYYY-MM-DD') AS first_receipt, (min(g.receipt_date) - po.order_date) AS lead_days,
            CASE WHEN po.expected_date IS NULL THEN NULL ELSE (min(g.receipt_date) - po.expected_date) END AS late_days
       FROM procurement.purchase_order po JOIN procurement.grn g ON g.tenant_id = po.tenant_id AND g.po_id = po.id AND g.status = 'RECEIVED'
      WHERE po.supplier_id = $1 AND ($2::date IS NULL OR po.order_date >= $2) AND ($3::date IS NULL OR po.order_date <= $3)${sc}
      GROUP BY po.id, po.number, po.order_date, po.expected_date ORDER BY po.order_date DESC, po.id LIMIT 500`,
    p,
  );
  const orders = r.rows.map((x): LeadTimeRow => ({
    poId: x.id,
    poNumber: x.number ?? null,
    orderDate: x.order_date,
    expectedDate: x.expected_date ?? null,
    firstReceiptDate: x.first_receipt,
    leadDays: x.lead_days,
    lateDays: x.late_days ?? null,
  }));
  const avg = orders.length ? (orders.reduce((a, o) => a + o.leadDays, 0) / orders.length).toFixed(2) : null;
  return { supplierId, statedLeadDays: s.rows[0].lead_time_days ?? null, observedAvgDays: avg, orders };
}

/**
 * UC-302 input for M05: how many days a product takes to arrive. The observed average over its received orders (first receipt less order date, last 10 orders), else the stated lead time of the
 * supplier it was last ordered from. Null when it has never been ordered.
 */
export async function leadDaysForProduct(tx: Tx, skuId: string): Promise<{ days: number; source: 'OBSERVED' | 'SUPPLIER_STATED'; orders: number } | null> {
  assertId(skuId, 'product');
  const obs = await tx.query<{ d: string | null; n: string }>(
    `SELECT avg(x.lead)::numeric(10,2)::text AS d, count(*)::text AS n FROM (
       SELECT (min(g.receipt_date) - po.order_date) AS lead
         FROM procurement.purchase_order po
         JOIN procurement.purchase_order_line pl ON pl.tenant_id = po.tenant_id AND pl.po_id = po.id AND pl.sku_id = $1
         JOIN procurement.grn g ON g.tenant_id = po.tenant_id AND g.po_id = po.id AND g.status = 'RECEIVED'
        GROUP BY po.id, po.order_date ORDER BY po.order_date DESC LIMIT 10) x`,
    [skuId],
  );
  if (obs.rows[0] && Number(obs.rows[0].n) > 0 && obs.rows[0].d !== null)
    return { days: Math.ceil(Number(obs.rows[0].d)), source: 'OBSERVED', orders: Number(obs.rows[0].n) };
  const st = await tx.query<{ lead_time_days: number | null }>(
    `SELECT s.lead_time_days FROM procurement.purchase_order po JOIN procurement.purchase_order_line pl ON pl.tenant_id = po.tenant_id AND pl.po_id = po.id AND pl.sku_id = $1
       JOIN procurement.supplier s ON s.tenant_id = po.tenant_id AND s.id = po.supplier_id ORDER BY po.order_date DESC LIMIT 1`,
    [skuId],
  );
  const d = st.rows[0]?.lead_time_days;
  return d == null ? null : { days: d, source: 'SUPPLIER_STATED', orders: 0 };
}
