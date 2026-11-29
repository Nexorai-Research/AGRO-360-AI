import { DomainError, ZERO_UUID, add, cmp, dec, isZero, min, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertWarehousesUsable, getSetting } from '#org';
import { getTracking } from '#catalogue';
import { assertWarehouseNotFrozen, fefoCandidates } from './movements.ts';
import { assertCapacity } from './capacity.ts';
import { refreshLowStock } from './alerts.ts';
import { FEFO_SETTING, audit, warehouseFacts } from './common.ts';
import { consumeReservation } from './reservations.ts';
import { shortStockMessage } from '../domain/inventory.ts';

export interface IssueRequest {
  lineId: string;
  warehouseId: string;
  skuId: string;
  qty: string;
  /** UC-069: the cashier names the batch. Taken from this batch only; with FEFO enforced a later batch than the earliest-expiring one needs a reason and the override right. */
  batchId?: string | undefined;
  fefoOverrideReason?: string | undefined;
}
export interface Allocation {
  allocationId: string; // becomes the invoice_line id and the movement source_line_id
  lineId: string; // the requested line this allocation fulfils
  warehouseId: string;
  skuId: string;
  batchId: string;
  qty: string;
  unitCost: string;
}

/**
 * StockPoster.issue (M05) — FEFO allocation + atomic posting in the caller's transaction (D2705 §3, ADR-A5).
 *  - lines are processed in a fixed order (warehouse, sku) and balance rows are locked in FEFO order => no deadlocks;
 *  - the conditional UPDATE is the authoritative guard (on_hand - reserved >= qty) even if a caller bypassed FEFO;
 *  - every issue appends a SALE_ISSUE movement stamped with the average cost at issue.
 */
export async function issueForSale(
  tx: Tx,
  p: { lines: IssueRequest[]; sourceType: string; sourceId: string; asOf: string; reservationId?: string | undefined; canOverrideFefo?: boolean | undefined },
): Promise<Allocation[]> {
  // UC-039: quarantine / damaged / in-transit stock is never sold, and an inactive warehouse holds nothing sellable.
  await assertWarehousesUsable(
    tx,
    p.lines.map((l) => l.warehouseId),
    { sellable: true },
  );
  for (const wh of new Set(p.lines.map((l) => l.warehouseId))) await assertWarehouseNotFrozen(tx, wh); // UC-088
  // UC-082: a sale that names its reservation takes the reserved stock back into availability first (same transaction); other reservations keep holding theirs.
  if (p.reservationId)
    await consumeReservation(tx, p.reservationId, {
      warehouseIds: p.lines.map((l) => l.warehouseId),
      skuIds: p.lines.map((l) => l.skuId),
      sourceId: p.sourceId,
    });
  const lines = [...p.lines].sort((a, b) => (a.warehouseId + a.skuId).localeCompare(b.warehouseId + b.skuId) || a.lineId.localeCompare(b.lineId));
  const out: Allocation[] = [];
  for (const line of lines) {
    let remaining = dec(line.qty);
    if (remaining <= 0n) throw new DomainError('VALIDATION_FAILED', `quantity must be > 0 for line ${line.lineId}`);
    let cand = await fefoCandidates(tx, { warehouseId: line.warehouseId, skuId: line.skuId, asOf: p.asOf, lock: true });
    if (line.batchId) {
      // UC-069: a chosen batch. Only sellable, in-stock batches are candidates, so a blocked/expired/empty one is refused here.
      const chosen = cand.find((c) => c.batchId === line.batchId);
      if (!chosen)
        throw new DomainError('BATCH_NOT_SELLABLE', 'the chosen batch is not in stock, is expired or is blocked', {
          lineId: line.lineId,
          batchId: line.batchId,
        });
      if (await getSetting<boolean>(tx, FEFO_SETTING)) {
        const earlier = cand.find(
          (c) => c.batchId !== line.batchId && c.expiryDate !== null && (chosen.expiryDate === null || c.expiryDate < chosen.expiryDate),
        );
        if (earlier) {
          if (!line.fefoOverrideReason?.trim())
            throw new DomainError('FEFO_OVERRIDE_REASON_REQUIRED', 'an earlier-expiring batch exists; give a reason to choose this batch', {
              lineId: line.lineId,
              earlierBatchId: earlier.batchId,
            });
          if (!p.canOverrideFefo)
            throw new DomainError('FORBIDDEN', 'choosing a later batch than FEFO needs the batch-override permission (inventory.fefo.override)');
          await audit(tx, 'inventory.fefo.override', 'inventory.batch', line.batchId, { reason: line.fefoOverrideReason.trim(), skuId: line.skuId });
        }
      }
      cand = [chosen];
    }
    let available = 0n;
    for (const c of cand) {
      if (remaining === 0n) break;
      const take = min(remaining, dec(c.available));
      available = add(available, dec(c.available));
      if (isZero(take)) continue;
      const qty = toFixed(take, 6);
      const upd = await tx.query<{ avg_cost: string }>(
        `UPDATE inventory.stock_balance SET on_hand = on_hand - $4::numeric, updated_at = now()
          WHERE tenant_id = shared.current_tenant() AND warehouse_id = $1 AND sku_id = $2 AND batch_id = $3
            AND on_hand - reserved >= $4::numeric
        RETURNING avg_cost::text`,
        [line.warehouseId, line.skuId, c.batchId, qty],
      );
      const row = upd.rows[0];
      if (!row) throw new DomainError('STOCK_INSUFFICIENT', `insufficient stock for sku ${line.skuId}`, { skuId: line.skuId });
      const allocationId = uuidv7();
      await tx.query(
        `INSERT INTO inventory.stock_movement
           (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, source_line_id, posted_by, business_date)
         VALUES (shared.current_tenant(), $1, $2, $3, $4, 'SALE_ISSUE', ($5::numeric * -1), $6::numeric, $7, $8, $9, $10, $11::date)`,
        [uuidv7(), line.warehouseId, line.skuId, c.batchId, qty, row.avg_cost, p.sourceType, p.sourceId, allocationId, tx.ctx.actorId, p.asOf],
      );
      out.push({ allocationId, lineId: line.lineId, warehouseId: line.warehouseId, skuId: line.skuId, batchId: c.batchId, qty, unitCost: row.avg_cost });
      remaining = sub(remaining, take);
    }
    if (cmp(remaining, 0n) > 0) {
      const product = await getTracking(tx, line.skuId);
      const warehouse = (await warehouseFacts(tx, [line.warehouseId])).get(line.warehouseId)!;
      const have = toFixed(available, 6);
      const message = shortStockMessage({ code: product.code, name: product.name, warehouse: warehouse.name, requested: line.qty, available: have });
      throw new DomainError('STOCK_INSUFFICIENT', message, {
        skuId: line.skuId,
        requested: line.qty,
        available: toFixed(available, 6),
      });
    }
  }
  // UC-076: a sale can take a product below its reorder level; the alert opens in the same transaction (once per product and branch).
  const facts = await warehouseFacts(
    tx,
    out.map((a) => a.warehouseId),
  );
  await refreshLowStock(tx, { skuIds: out.map((a) => a.skuId), branchIds: [...facts.values()].map((f) => f.branchId) });
  return out;
}

/** StockPoster.receive — adds stock, recomputes weighted-average cost (ADR-A8 pending confirmation), appends a movement. */
export async function receiveStock(
  tx: Tx,
  p: {
    warehouseId: string;
    skuId: string;
    batchId?: string;
    qty: string;
    unitCost: string;
    movementType: 'OPENING' | 'GRN_RECEIPT' | 'SALE_RETURN_IN' | 'ADJUST_PLUS';
    sourceType?: string;
    sourceId?: string;
    sourceLineId?: string;
  },
): Promise<void> {
  await assertWarehouseNotFrozen(tx, p.warehouseId); // UC-088
  if (p.movementType === 'GRN_RECEIPT') await assertCapacity(tx, p.warehouseId, p.qty); // UC-314
  const batchId = p.batchId ?? ZERO_UUID;
  // M04 UC-055/056: a batch-tracked product is received into a batch, an expiring one with an expiry date; only a purchasable ACTIVE product may be bought (GRN).
  const trk = await getTracking(tx, p.skuId);
  if (p.movementType === 'GRN_RECEIPT' && (trk.status !== 'ACTIVE' || !trk.purchasable))
    throw new DomainError(
      'PRODUCT_INACTIVE',
      `product ${trk.code} cannot be purchased (${trk.status.toLowerCase()}${trk.purchasable ? '' : ', not purchasable'})`,
    );
  if ((p.movementType === 'GRN_RECEIPT' || p.movementType === 'OPENING') && trk.batchTracked && !p.batchId)
    throw new DomainError('BATCH_REQUIRED', `product ${trk.code} is batch tracked; a batch is required`);
  if (trk.expiryTracked && p.batchId) {
    const b = await tx.query<{ expiry_date: string | null }>(`SELECT expiry_date FROM inventory.batch WHERE id = $1`, [p.batchId]);
    if (!b.rows[0]?.expiry_date) throw new DomainError('EXPIRY_REQUIRED', `product ${trk.code} expires; the batch needs an expiry date`);
  }
  if (dec(p.qty) <= 0n) throw new DomainError('VALIDATION_FAILED', 'receipt quantity must be > 0');
  await assertWarehousesUsable(tx, [p.warehouseId], { sellable: false }); // stock may be received into any ACTIVE warehouse (quarantine included), never an inactive one
  await tx.query(
    `INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, batch_id, on_hand, avg_cost)
     VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::numeric)
     ON CONFLICT (tenant_id, warehouse_id, sku_id, batch_id) DO UPDATE SET
       avg_cost = CASE WHEN inventory.stock_balance.on_hand + EXCLUDED.on_hand = 0 THEN EXCLUDED.avg_cost
                  ELSE (inventory.stock_balance.on_hand * inventory.stock_balance.avg_cost + EXCLUDED.on_hand * EXCLUDED.avg_cost)
                       / (inventory.stock_balance.on_hand + EXCLUDED.on_hand) END,
       on_hand = inventory.stock_balance.on_hand + EXCLUDED.on_hand,
       updated_at = now()`,
    [p.warehouseId, p.skuId, batchId, p.qty, p.unitCost],
  );
  await tx.query(
    `INSERT INTO inventory.stock_movement
       (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, source_line_id, posted_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, $9, $10, $11)`,
    [
      uuidv7(),
      p.warehouseId,
      p.skuId,
      batchId,
      p.movementType,
      p.qty,
      p.unitCost,
      p.sourceType ?? null,
      p.sourceId ?? null,
      p.sourceLineId ?? null,
      tx.ctx.actorId,
    ],
  );
  const wf = (await warehouseFacts(tx, [p.warehouseId])).get(p.warehouseId)!;
  await refreshLowStock(tx, { skuIds: [p.skuId], branchIds: [wf.branchId] }); // UC-076: a receipt can close an open low-stock alert
}
