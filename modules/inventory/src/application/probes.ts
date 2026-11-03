import type { Tx } from '#kernel';

/** Port for M03 (UC-039 "a warehouse with stock cannot be deactivated"): does the warehouse hold any stock? Counts on-hand quantity only. */
export async function warehouseHasStock(tx: Tx, warehouseId: string): Promise<boolean> {
  const r = await tx.query<{ x: boolean }>(`SELECT EXISTS (SELECT 1 FROM inventory.stock_balance WHERE warehouse_id = $1 AND on_hand > 0) AS x`, [warehouseId]);
  return r.rows[0]!.x;
}

/** Port for M04 (UC-049/055, D2901 rule 6): stock facts about a SKU, answered here because the catalogue never reads inventory tables. */
export const skuActivityProbe = {
  /** Any movement ever: the base unit and tracking flags are frozen from then on. */
  async hasMovements(tx: Tx, skuId: string): Promise<boolean> {
    const r = await tx.query<{ x: boolean }>(`SELECT EXISTS (SELECT 1 FROM inventory.stock_movement WHERE sku_id = $1) AS x`, [skuId]);
    return r.rows[0]!.x;
  },
  /** On-hand quantity per branch (only branches holding stock), for the deactivate warning. */
  async stockByBranch(tx: Tx, skuId: string): Promise<{ branchId: string; branchCode: string; branchName: string; qty: string }[]> {
    const r = await tx.query<{ branch_id: string; code: string; name: string; qty: string }>(
      `SELECT b.id AS branch_id, b.code, b.name, sum(sb.on_hand)::text AS qty
         FROM inventory.stock_balance sb
         JOIN org.warehouse w ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id
         JOIN org.branch b ON b.tenant_id = w.tenant_id AND b.id = w.branch_id
        WHERE sb.sku_id = $1 AND sb.on_hand > 0 GROUP BY b.id, b.code, b.name ORDER BY b.code`,
      [skuId],
    );
    return r.rows.map((x) => ({ branchId: x.branch_id, branchCode: x.code, branchName: x.name, qty: x.qty }));
  },
};
