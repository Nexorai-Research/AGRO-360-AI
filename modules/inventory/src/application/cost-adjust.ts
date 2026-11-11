import { DomainError, ZERO_UUID, dec, mul, ratio, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';

// Landed-cost capitalisation (M06 UC-107 / UC-305). Weighted-average costing only: an extra charge on goods already received raises the cost of the quantity STILL IN STOCK; the part that has
// already been sold can no longer be re-costed, so it is returned as `expensed` for the caller to post to cost of goods sold.
// The stock ledger stays the valuation source: the rise is written as a pair of movements on the same batch that nets to zero quantity (ADJUST_MINUS at the old average, ADJUST_PLUS at the new
// cost), so `sum(qty x cost)` - and with it the reconciliation to the books - moves by exactly the capitalised amount. No quantity changes.

export interface CostAdjustResult {
  /** Quantity re-costed: the received quantity still on hand, never more than was received. */
  qty: string;
  /** Value added to inventory (4 decimals): what the caller debits to the inventory control account. */
  capitalised: string;
  /** Value that could not be capitalised because the stock was already sold (4 decimals): what the caller debits to cost of goods sold. */
  expensed: string;
}

export async function adjustLandedCost(
  tx: Tx,
  p: {
    warehouseId: string;
    skuId: string;
    batchId: string | null;
    /** Quantity the charge belongs to (accepted + free quantity of the receipt line). */
    lineQty: string;
    /** The charge allocated to this line, 4 decimals, above zero. */
    amount: string;
    sourceType: string;
    sourceId: string;
    sourceLineId: string;
    businessDate: string;
  },
): Promise<CostAdjustResult> {
  const amount = dec(p.amount);
  const lineQty = dec(p.lineQty);
  if (amount <= 0n || lineQty <= 0n) throw new DomainError('VALIDATION_FAILED', 'a landed cost needs an amount and a quantity above zero');
  const batchId = p.batchId ?? ZERO_UUID;
  const bal = await tx.query<{ on_hand: string; avg_cost: string }>(
    `SELECT on_hand::text, avg_cost::text FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3 FOR UPDATE`,
    [p.warehouseId, p.skuId, batchId],
  );
  const onHand = bal.rows[0] ? dec(bal.rows[0].on_hand) : 0n;
  const qty = onHand < lineQty ? onHand : lineQty;
  if (qty <= 0n) return { qty: '0.000000', capitalised: '0.0000', expensed: toFixed(amount, 4) };
  const share = ratio(amount, qty, lineQty); // the part of the charge that belongs to the quantity still here
  const oldCost = dec(bal.rows[0]!.avg_cost);
  const newCost = dec(toFixed(oldCost + ratio(share, dec('1'), qty), 6)); // per-unit rise, to the 6 decimals the ledger stores
  const delta = mul(qty, sub(newCost, oldCost)); // what the ledger value really rises by
  const capitalised = dec(toFixed(delta, 4));
  const expensed = sub(amount, capitalised);
  if (capitalised > 0n) {
    const q = toFixed(qty, 6);
    const ins = (type: 'ADJUST_MINUS' | 'ADJUST_PLUS', signed: string, cost: bigint): Promise<unknown> =>
      tx.query(
        `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, source_line_id, posted_by, business_date)
         VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, $9, $10, $11, $12::date)`,
        [uuidv7(), p.warehouseId, p.skuId, batchId, type, signed, toFixed(cost, 6), p.sourceType, p.sourceId, p.sourceLineId, tx.ctx.actorId, p.businessDate],
      );
    await ins('ADJUST_MINUS', `-${q}`, oldCost);
    await ins('ADJUST_PLUS', q, newCost);
    // value rises by `delta` over the whole on-hand quantity of the batch
    await tx.query(
      `UPDATE inventory.stock_balance SET avg_cost = avg_cost + $4::numeric / on_hand, updated_at = now() WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3`,
      [p.warehouseId, p.skuId, batchId, toFixed(delta, 6)],
    );
  }
  return { qty: toFixed(qty, 6), capitalised: toFixed(capitalised, 4), expensed: toFixed(expensed, 4) };
}
