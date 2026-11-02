import type { Tx } from '#kernel';

/** Port for M03 (UC-039 "a warehouse with stock cannot be deactivated"): does the warehouse hold any stock? Counts on-hand quantity only. */
export async function warehouseHasStock(tx: Tx, warehouseId: string): Promise<boolean> {
  const r = await tx.query<{ x: boolean }>(`SELECT EXISTS (SELECT 1 FROM inventory.stock_balance WHERE warehouse_id = $1 AND on_hand > 0) AS x`, [warehouseId]);
  return r.rows[0]!.x;
}
