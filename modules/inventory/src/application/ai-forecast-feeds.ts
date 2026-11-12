import { UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { invalid } from '../domain/inventory.ts';
import { assertInScope, businessToday } from './common.ts';
import type { StockAccess } from './common.ts';

// Read-only feed for M15 package C1 (UC-387 shadow forecasts): units of one product sold at one branch between two dates, from the stock ledger. Used to score a forecast once its week is over.
export async function soldBetween(
  tx: Tx,
  a: StockAccess,
  q: { skuId: string; branchId: string; from: string; to: string },
): Promise<{ asOf: string; units: number; complete: boolean }> {
  if (!UUID_RE.test(q.skuId) || !UUID_RE.test(q.branchId)) throw invalid([{ field: 'product/branch', message: 'must be ids' }]);
  assertInScope(a.scope, q.branchId);
  const today = await businessToday(tx);
  const r = await tx.query<{ sold: string }>(
    `SELECT coalesce(sum(-m.qty_base), 0)::text AS sold FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.movement_type = 'SALE_ISSUE' AND w.branch_id = $1 AND m.sku_id = $2 AND m.business_date >= $3::date AND m.business_date <= $4::date`,
    [q.branchId, q.skuId, q.from, q.to],
  );
  // the period is complete only when it lies wholly in the past
  return { asOf: today, units: Number(r.rows[0]!.sold), complete: q.to < today };
}
