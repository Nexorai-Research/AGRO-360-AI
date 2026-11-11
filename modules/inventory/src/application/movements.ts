import { DomainError, ZERO_UUID, add, cmp, dec, isZero, min, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { getTracking } from '#catalogue';
import { emit } from './common.ts';
import { assertCapacity } from './capacity.ts';
import type { MovementType } from '../domain/inventory.ts';

// The movement engine (D2705 section 3): every stock change is one append-only movement plus the balance projection updated in the SAME transaction.
// No API edits a balance directly; the database also refuses on_hand < 0 (stock_non_negative) and reserved > on_hand, so a bug here cannot oversell.

export interface PostMovement {
  warehouseId: string;
  skuId: string;
  batchId: string;
  type: MovementType;
  /** Unsigned quantity in the base unit. */
  qty: string;
  direction: 'IN' | 'OUT';
  /** Required for IN. For OUT the average cost at issue is used and returned. */
  unitCost?: string;
  sourceType: string;
  sourceId: string;
  sourceLineId: string;
  businessDate: string;
  reasonCode?: string;
  memo?: string;
}
export interface PostedMovement {
  movementId: string;
  unitCost: string;
}

/** UC-088: a movement into or out of a warehouse that is being counted (freeze on) is refused. Called by postMovement. */
export async function assertWarehouseNotFrozen(tx: Tx, warehouseId: string): Promise<void> {
  const r = await tx.query<{ number: string }>(`SELECT number FROM inventory.stock_count WHERE warehouse_id = $1 AND status = 'COUNTING' AND frozen LIMIT 1`, [
    warehouseId,
  ]);
  if (r.rows[0])
    throw new DomainError('STOCK_FROZEN', `the warehouse is frozen for stock count ${r.rows[0].number}; finish or cancel the count first`, {
      count: r.rows[0].number,
    });
}

/** Posts one movement. Outward movements check available (on_hand - reserved) under the row lock and fail with STOCK_INSUFFICIENT showing what is available (UC-081). */
export async function postMovement(tx: Tx, m: PostMovement): Promise<PostedMovement> {
  await assertWarehouseNotFrozen(tx, m.warehouseId);
  const qty = toFixed(dec(m.qty), 6);
  if (dec(qty) <= 0n) throw new DomainError('VALIDATION_FAILED', 'movement quantity must be > 0');
  let unitCost: string;
  if (m.direction === 'OUT') {
    const upd = await tx.query<{ avg_cost: string }>(
      `UPDATE inventory.stock_balance SET on_hand = on_hand - $4::numeric, updated_at = now()
        WHERE tenant_id = shared.current_tenant() AND warehouse_id = $1 AND sku_id = $2 AND batch_id = $3 AND on_hand - reserved >= $4::numeric
       RETURNING avg_cost::text`,
      [m.warehouseId, m.skuId, m.batchId, qty],
    );
    if (!upd.rows[0]) {
      const have = await tx.query<{ available: string }>(
        `SELECT (on_hand - reserved)::text AS available FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3`,
        [m.warehouseId, m.skuId, m.batchId],
      );
      const available = have.rows[0]?.available ?? '0.000000';
      throw new DomainError('STOCK_INSUFFICIENT', `requested ${qty}, available ${available}`, {
        skuId: m.skuId,
        batchId: m.batchId,
        requested: qty,
        available,
      });
    }
    unitCost = upd.rows[0].avg_cost;
  } else {
    if (m.type === 'GRN_RECEIPT' || m.type === 'TRANSFER_IN') await assertCapacity(tx, m.warehouseId, qty); // UC-314
    if (m.unitCost === undefined) throw new DomainError('VALIDATION_FAILED', 'an inward movement needs a unit cost');
    unitCost = toFixed(dec(m.unitCost), 6);
    await tx.query(
      `INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, batch_id, on_hand, avg_cost)
       VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::numeric)
       ON CONFLICT (tenant_id, warehouse_id, sku_id, batch_id) DO UPDATE SET
         avg_cost = CASE WHEN inventory.stock_balance.on_hand + EXCLUDED.on_hand = 0 THEN EXCLUDED.avg_cost
                    ELSE (inventory.stock_balance.on_hand * inventory.stock_balance.avg_cost + EXCLUDED.on_hand * EXCLUDED.avg_cost)
                         / (inventory.stock_balance.on_hand + EXCLUDED.on_hand) END,
         on_hand = inventory.stock_balance.on_hand + EXCLUDED.on_hand,
         updated_at = now()`,
      [m.warehouseId, m.skuId, m.batchId, qty, unitCost],
    );
  }
  const movementId = uuidv7();
  await tx.query(
    `INSERT INTO inventory.stock_movement
       (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, source_line_id, posted_by, business_date, reason_code, memo)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, ($6::numeric * $7), $8::numeric, $9, $10, $11, $12, $13::date, $14, $15)`,
    [
      movementId,
      m.warehouseId,
      m.skuId,
      m.batchId,
      m.type,
      qty,
      m.direction === 'OUT' ? -1 : 1,
      unitCost,
      m.sourceType,
      m.sourceId,
      m.sourceLineId,
      tx.ctx.actorId,
      m.businessDate,
      m.reasonCode ?? null,
      m.memo ?? null,
    ],
  );
  await emit(tx, 'StockMovement', movementId, 'StockMovementPosted', {
    movementId,
    warehouseId: m.warehouseId,
    skuId: m.skuId,
    batchId: m.batchId,
    movementType: m.type,
    qtyBase: m.direction === 'OUT' ? `-${qty}` : qty,
    sourceType: m.sourceType,
    sourceId: m.sourceId,
  });
  return { movementId, unitCost };
}

// ---- batches ---------------------------------------------------------------------------------------------------------------------------
export interface BatchSpec {
  skuId: string;
  batchNo?: string | undefined;
  mfgDate?: string | undefined;
  expiryDate?: string | undefined;
  receivedDate?: string | undefined;
  unitCost?: string | undefined;
}
/**
 * Finds or creates the batch a receipt goes into (UC-055/056 rules from M04): a batch-tracked product needs a batch number, an expiring one an expiry date. Reusing a batch
 * number with a different expiry is refused (D2704 section 5 "conflicting expiry"), never silently overwritten. Untracked products use the zero batch.
 */
export async function ensureBatch(tx: Tx, s: BatchSpec): Promise<string> {
  const trk = await getTracking(tx, s.skuId);
  if (!s.batchNo) {
    if (trk.batchTracked) throw new DomainError('BATCH_REQUIRED', `product ${trk.code} is batch tracked; a batch number is required`);
    return ZERO_UUID;
  }
  if (trk.expiryTracked && !s.expiryDate) throw new DomainError('EXPIRY_REQUIRED', `product ${trk.code} expires; the batch needs an expiry date`);
  const existing = await tx.query<{ id: string; expiry_date: string | null; status: string }>(
    `SELECT id::text, to_char(expiry_date, 'YYYY-MM-DD') AS expiry_date, status FROM inventory.batch WHERE sku_id = $1 AND batch_no = $2`,
    [s.skuId, s.batchNo],
  );
  const row = existing.rows[0];
  if (row) {
    if (s.expiryDate && row.expiry_date && row.expiry_date !== s.expiryDate)
      throw new DomainError('BATCH_EXPIRY_CONFLICT', `batch ${s.batchNo} already exists with expiry ${row.expiry_date}`, { batchId: row.id });
    return row.id;
  }
  const id = uuidv7();
  await tx.query(
    `INSERT INTO inventory.batch (tenant_id, id, sku_id, batch_no, mfg_date, expiry_date, received_date, unit_cost)
     VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5::date, $6::date, $7::numeric)`,
    [id, s.skuId, s.batchNo, s.mfgDate ?? null, s.expiryDate ?? null, s.receivedDate ?? null, s.unitCost ?? null],
  );
  return id;
}

// ---- FEFO (UC-069) ---------------------------------------------------------------------------------------------------------------------
export interface FefoBatch {
  batchId: string;
  batchNo: string | null;
  expiryDate: string | null;
  available: string;
}
/**
 * Candidate batches for an outward movement, earliest expiry first (nulls last), then batch id. Only ACTIVE, unexpired batches qualify - expired, quarantined and
 * closed batches are never allocated (unless `includeBlocked`, used when problem stock itself is being moved to quarantine / damaged); the zero (untracked) batch always qualifies. With `lock` the balance rows are locked in that same order (no deadlocks).
 */
export async function fefoCandidates(
  tx: Tx,
  p: { warehouseId: string; skuId: string; asOf: string; lock: boolean; includeBlocked?: boolean },
): Promise<FefoBatch[]> {
  const r = await tx.query<{ batch_id: string; batch_no: string | null; expiry_date: string | null; available: string }>(
    `SELECT bal.batch_id::text AS batch_id, b.batch_no, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date, (bal.on_hand - bal.reserved)::text AS available
       FROM inventory.stock_balance bal
       LEFT JOIN inventory.batch b ON b.tenant_id = bal.tenant_id AND b.id = bal.batch_id
      WHERE bal.tenant_id = shared.current_tenant() AND bal.warehouse_id = $1 AND bal.sku_id = $2
        AND bal.on_hand - bal.reserved > 0
        AND ($5::boolean OR bal.batch_id = $3 OR (b.status = 'ACTIVE' AND (b.expiry_date IS NULL OR b.expiry_date >= $4::date)))
      ORDER BY b.expiry_date ASC NULLS LAST, bal.batch_id
      ${p.lock ? 'FOR UPDATE OF bal' : ''}`,
    [p.warehouseId, p.skuId, ZERO_UUID, p.asOf, p.includeBlocked ?? false],
  );
  return r.rows.map((x) => ({ batchId: x.batch_id, batchNo: x.batch_no, expiryDate: x.expiry_date, available: x.available }));
}

export interface FefoSlice {
  batchId: string;
  qty: string;
}
/** Splits `qty` across the candidate batches in FEFO order. Throws STOCK_INSUFFICIENT (with the available total) when the batches cannot cover it. */
export function splitFefo(cands: readonly FefoBatch[], qty: string, skuId: string): FefoSlice[] {
  let remaining = dec(qty);
  let available = 0n;
  const out: FefoSlice[] = [];
  for (const c of cands) {
    available = add(available, dec(c.available));
    if (remaining === 0n) continue;
    const take = min(remaining, dec(c.available));
    if (isZero(take)) continue;
    out.push({ batchId: c.batchId, qty: toFixed(take, 6) });
    remaining = sub(remaining, take);
  }
  if (cmp(remaining, 0n) > 0)
    throw new DomainError('STOCK_INSUFFICIENT', `requested ${qty}, available ${toFixed(available, 6)}`, {
      skuId,
      requested: qty,
      available: toFixed(available, 6),
    });
  return out;
}

/** Serialises work on one (product, batch) across warehouses: lock order (sku, batch) of D2705, so opposite transfers of the same stock cannot deadlock. */
export async function lockStockKeys(tx: Tx, keys: readonly { skuId: string; batchId: string }[]): Promise<void> {
  const unique = [...new Set(keys.map((k) => `${k.skuId}|${k.batchId}`))].sort();
  for (const k of unique) await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended(shared.current_tenant()::text || '|' || $1, 0))`, [k]);
}
