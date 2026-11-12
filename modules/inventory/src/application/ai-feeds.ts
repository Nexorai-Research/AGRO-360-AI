import { UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { invalid } from '../domain/inventory.ts';
import { assertInScope, businessToday } from './common.ts';
import type { StockAccess } from './common.ts';

// Read-only feed for M15 (ADR 0018): the batches that carry expiry risk, with the product's recent daily sales at the same branch. Quarantined, closed and already-marked-expired
// batches are listed too (expired stock still needs a decision) but with `status` so the caller can tell. Cost is shown only to callers who may see values.
export interface ExpiryExposure {
  skuId: string;
  skuName: string;
  batchId: string;
  batchNo: string;
  branchId: string;
  expiryDate: string;
  daysLeft: number;
  status: string;
  qty: number;
  /** Average cost per base unit; null without inventory.value.view. */
  unitCost: number | null;
  /** Units sold per day at this branch over the last 90 days (all batches of the product). */
  dailyDemand: number;
}
export async function expiryExposure(
  tx: Tx,
  a: StockAccess,
  q: { branchId?: string | undefined; withinDays?: number | undefined; limit?: number | undefined },
): Promise<{ asOf: string; items: ExpiryExposure[] }> {
  if (q.branchId !== undefined) {
    if (!UUID_RE.test(q.branchId)) throw invalid([{ field: 'branchId', message: 'must be an id' }]);
    assertInScope(a.scope, q.branchId);
  }
  const within = q.withinDays ?? 180;
  if (!Number.isInteger(within) || within < 1 || within > 730) throw invalid([{ field: 'withinDays', message: 'must be 1 to 730' }]);
  const today = await businessToday(tx);
  const scope = q.branchId ? [q.branchId] : a.scope.length ? [...a.scope] : null;
  const r = await tx.query<Record<string, any>>(
    `WITH stock AS (
       SELECT sb.sku_id, sb.batch_id, w.branch_id, sum(sb.on_hand - sb.reserved) AS qty, max(sb.avg_cost) AS cost
         FROM inventory.stock_balance sb JOIN org.warehouse w ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id
        WHERE sb.on_hand - sb.reserved > 0 AND ($2::uuid[] IS NULL OR w.branch_id = ANY($2::uuid[])) GROUP BY 1, 2, 3),
     dem AS (
       SELECT m.sku_id, w.branch_id, sum(-m.qty_base) / 90.0 AS per_day
         FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
        WHERE m.movement_type = 'SALE_ISSUE' AND m.business_date > $1::date - 90 AND m.business_date <= $1::date GROUP BY 1, 2)
     SELECT st.sku_id, k.name AS sku_name, b.id AS batch_id, b.batch_no, st.branch_id, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry, (b.expiry_date - $1::date) AS days_left,
            b.status, st.qty::float8 AS qty, st.cost::float8 AS cost, coalesce(d.per_day, 0)::float8 AS per_day
       FROM stock st JOIN inventory.batch b ON b.tenant_id = shared.current_tenant() AND b.id = st.batch_id
       JOIN catalogue.sku k ON k.tenant_id = b.tenant_id AND k.id = st.sku_id
       LEFT JOIN dem d ON d.sku_id = st.sku_id AND d.branch_id = st.branch_id
      WHERE b.expiry_date IS NOT NULL AND b.expiry_date <= $1::date + $3::int
      ORDER BY b.expiry_date, b.id LIMIT $4`,
    [today, scope, within, Math.min(Math.max(q.limit ?? 500, 1), 2000)],
  );
  return {
    asOf: today,
    items: r.rows.map((x) => ({
      skuId: x.sku_id,
      skuName: x.sku_name,
      batchId: x.batch_id,
      batchNo: x.batch_no,
      branchId: x.branch_id,
      expiryDate: x.expiry,
      daysLeft: Number(x.days_left),
      status: x.status,
      qty: x.qty,
      unitCost: a.canSeeValue ? x.cost : null,
      dailyDemand: x.per_day,
    })),
  };
}
