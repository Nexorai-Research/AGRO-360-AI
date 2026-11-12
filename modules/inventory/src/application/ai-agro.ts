import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-255): the quantity of each product that can be sold today at one branch: sellable warehouses of the branch, batches that are active and not past their expiry date
// (untracked stock counts), on hand minus reserved.
export async function sellableStockAtBranch(tx: Tx, skuIds: readonly string[], branchId: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (skuIds.length === 0) return out;
  const r = await tx.query<{ sku_id: string; qty: string }>(
    `SELECT b.sku_id::text, sum(b.on_hand - b.reserved)::text AS qty
       FROM inventory.stock_balance b JOIN org.warehouse w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id AND w.kind = 'SELLABLE' AND w.branch_id = $2
       LEFT JOIN inventory.batch ba ON ba.tenant_id = b.tenant_id AND ba.id = b.batch_id
      WHERE b.sku_id = ANY($1::uuid[]) AND (ba.id IS NULL OR (ba.status = 'ACTIVE' AND (ba.expiry_date IS NULL OR ba.expiry_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date)))
      GROUP BY b.sku_id`,
    [[...skuIds], branchId],
  );
  for (const x of r.rows) out.set(x.sku_id, Number(x.qty));
  return out;
}
