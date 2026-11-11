import { DomainError, UUID_RE, ZERO_UUID, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertInScope, audit, emit, inScope, notFound } from './common.ts';
import type { StockAccess } from './common.ts';
import { approveAdjustment, createAdjustment } from './adjustments.ts';
import { invalid } from '../domain/inventory.ts';

// UC-073 physical count, UC-074 variance approval and posting, UC-088 stock freeze.
// COUNTING (system quantities frozen into the lines; with freeze on, postMovement refuses the warehouse) -> SUBMITTED (every line counted) -> APPROVED by a DIFFERENT person
// (variances posted through the stock-adjustment path: movements + journal) | REJECTED (no stock effect) | CANCELLED.

export interface CountLineView {
  skuId: string;
  skuCode: string;
  skuName: string;
  batchId: string | null;
  batchNo: string | null;
  systemQty: string;
  countedQty: string | null;
  varianceQty: string | null;
}
export interface CountView {
  id: string;
  number: string;
  branchId: string;
  warehouseId: string;
  status: 'COUNTING' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  freeze: boolean;
  remarks: string | null;
  adjustmentId: string | null;
  createdBy: string;
  decidedBy: string | null;
  decisionNote: string | null;
  lines?: CountLineView[];
}

const HEAD = `id, number, branch_id, warehouse_id, status, frozen, remarks, adjustment_id, created_by, decided_by, decision_note`;
const head = (x: Record<string, any>): CountView => ({
  id: x.id,
  number: x.number,
  branchId: x.branch_id,
  warehouseId: x.warehouse_id,
  status: x.status,
  freeze: x.frozen,
  remarks: x.remarks ?? null,
  adjustmentId: x.adjustment_id ?? null,
  createdBy: x.created_by,
  decidedBy: x.decided_by ?? null,
  decisionNote: x.decision_note ?? null,
});

async function load(tx: Tx, a: StockAccess, id: string, lock = false): Promise<Record<string, any>> {
  if (!UUID_RE.test(id)) throw notFound('stock count');
  const r = await tx.query(`SELECT ${HEAD} FROM inventory.stock_count WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  const x = r.rows[0];
  if (!x || !inScope(a.scope, x.branch_id)) throw notFound('stock count');
  return x;
}

export async function startCount(tx: Tx, a: StockAccess, body: unknown): Promise<CountView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['warehouseId', 'freeze', 'remarks', 'skuIds'].includes(k)) throw invalid([{ field: k, message: 'is not a known field' }]);
  const warehouseId = b.warehouseId;
  if (typeof warehouseId !== 'string' || !UUID_RE.test(warehouseId)) throw invalid([{ field: 'warehouseId', message: 'is required' }]);
  if (b.freeze !== undefined && typeof b.freeze !== 'boolean') throw invalid([{ field: 'freeze', message: 'must be true or false' }]);
  if (b.remarks !== undefined && (typeof b.remarks !== 'string' || b.remarks.length > 500))
    throw invalid([{ field: 'remarks', message: 'must be text up to 500 characters' }]);
  if (
    b.skuIds !== undefined &&
    (!Array.isArray(b.skuIds) || b.skuIds.length === 0 || b.skuIds.length > 5000 || !b.skuIds.every((x) => typeof x === 'string' && UUID_RE.test(x)))
  )
    throw invalid([{ field: 'skuIds', message: 'must be a list of product ids' }]);
  const wh = await tx.query<{ branch_id: string }>(`SELECT branch_id::text FROM org.warehouse WHERE id = $1`, [warehouseId]);
  if (!wh.rows[0]) throw notFound('warehouse');
  const branchId = wh.rows[0].branch_id;
  assertInScope(a.scope, branchId);
  const open = await tx.query<{ number: string }>(`SELECT number FROM inventory.stock_count WHERE warehouse_id = $1 AND status IN ('COUNTING','SUBMITTED')`, [
    warehouseId,
  ]);
  if (open.rows[0])
    throw new DomainError('COUNT_ALREADY_OPEN', `stock count ${open.rows[0].number} is still open for this warehouse`, { count: open.rows[0].number });
  const id = uuidv7();
  const number = `CNT-${id.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO inventory.stock_count (tenant_id, id, number, branch_id, warehouse_id, frozen, remarks, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [id, number, branchId, warehouseId, b.freeze ?? true, (b.remarks as string | undefined) ?? null, tx.ctx.actorId],
  );
  const lines = await tx.query(
    `INSERT INTO inventory.stock_count_line (tenant_id, id, count_id, sku_id, batch_id, system_qty)
     SELECT shared.current_tenant(), gen_random_uuid(), $1, sku_id, batch_id, on_hand FROM inventory.stock_balance WHERE warehouse_id = $2 AND on_hand > 0 AND ($3::uuid[] IS NULL OR sku_id = ANY($3)) RETURNING id`,
    [id, warehouseId, (b.skuIds as string[] | undefined) ?? null],
  );
  if (lines.rowCount === 0) throw new DomainError('NOTHING_TO_COUNT', 'this warehouse holds no stock; post opening stock or a receipt first');
  await audit(tx, 'inventory.count.start', 'inventory.stock_count', id, { number, lines: lines.rowCount });
  await emit(tx, 'StockCount', id, 'StockCountStarted', { countId: id, warehouseId, branchId });
  return getCount(tx, a, id);
}

export async function getCount(tx: Tx, a: StockAccess, id: string): Promise<CountView> {
  const x = await load(tx, a, id);
  const l = await tx.query(
    `SELECT l.sku_id, s.code AS sku_code, s.name AS sku_name, l.batch_id, b.batch_no, l.system_qty::text, l.counted_qty::text
       FROM inventory.stock_count_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
       LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id WHERE l.count_id = $1 ORDER BY s.code, b.batch_no NULLS FIRST`,
    [id],
  );
  return {
    ...head(x),
    lines: l.rows.map((r) => ({
      skuId: r.sku_id,
      skuCode: r.sku_code,
      skuName: r.sku_name,
      batchId: r.batch_no ? r.batch_id : null,
      batchNo: r.batch_no ?? null,
      systemQty: r.system_qty,
      countedQty: r.counted_qty ?? null,
      varianceQty: r.counted_qty === null ? null : toFixed(sub(dec(r.counted_qty), dec(r.system_qty)), 6),
    })),
  };
}

export async function listCounts(tx: Tx, a: StockAccess, f: { status?: string | undefined }): Promise<CountView[]> {
  if (f.status !== undefined && !['COUNTING', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(f.status))
    throw invalid([{ field: 'status', message: 'is not a valid status' }]);
  const r = await tx.query(
    `SELECT ${HEAD} FROM inventory.stock_count WHERE ($1::uuid[] IS NULL OR branch_id = ANY($1)) AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC, id DESC LIMIT 200`,
    [a.scope.length > 0 ? [...a.scope] : null, f.status ?? null],
  );
  return r.rows.map(head);
}

/** Records counted quantities. A line can be recounted until the count is submitted; the latest figure wins. */
export async function recordCounts(tx: Tx, a: StockAccess, id: string, body: unknown): Promise<CountView> {
  const x = await load(tx, a, id, true);
  if (x.status !== 'COUNTING') throw new DomainError('INVALID_TRANSITION', `stock count is ${x.status}; counts can only be recorded while COUNTING`);
  const lines = (body as { lines?: unknown } | null)?.lines;
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 500) throw invalid([{ field: 'lines', message: 'give 1 to 500 counted lines' }]);
  for (const [i, raw] of lines.entries()) {
    const l = (raw ?? {}) as Record<string, unknown>;
    if (typeof l.skuId !== 'string' || !UUID_RE.test(l.skuId)) throw invalid([{ field: `lines[${i}].skuId`, message: 'is required' }]);
    if (l.batchId !== undefined && l.batchId !== null && (typeof l.batchId !== 'string' || !UUID_RE.test(l.batchId)))
      throw invalid([{ field: `lines[${i}].batchId`, message: 'must be an id' }]);
    if (typeof l.countedQty !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(l.countedQty))
      throw invalid([{ field: `lines[${i}].countedQty`, message: 'must be a quantity of zero or more, as text' }]);
    const r = await tx.query(
      `UPDATE inventory.stock_count_line SET counted_qty = $4::numeric, counted_by = $5, counted_at = now() WHERE count_id = $1 AND sku_id = $2 AND batch_id = $3`,
      [id, l.skuId, (l.batchId as string | null | undefined) ?? ZERO_UUID, l.countedQty, tx.ctx.actorId],
    );
    if (r.rowCount === 0) throw new DomainError('NOT_FOUND', `line ${i} is not part of this count`, { line: i });
  }
  await audit(tx, 'inventory.count.record', 'inventory.stock_count', id, { lines: lines.length });
  return getCount(tx, a, id);
}

export async function submitCount(tx: Tx, a: StockAccess, id: string): Promise<CountView> {
  const x = await load(tx, a, id, true);
  if (x.created_by !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the person who started the count can submit it');
  if (x.status !== 'COUNTING') throw new DomainError('INVALID_TRANSITION', `stock count is ${x.status}; only a COUNTING count can be submitted`);
  const missing = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM inventory.stock_count_line WHERE count_id = $1 AND counted_qty IS NULL`, [id]);
  if (missing.rows[0]!.n !== '0')
    throw new DomainError('COUNT_INCOMPLETE', `${missing.rows[0]!.n} line(s) are not counted yet`, { uncounted: Number(missing.rows[0]!.n) });
  await tx.query(`UPDATE inventory.stock_count SET status = 'SUBMITTED', submitted_at = now(), version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'inventory.count.submit', 'inventory.stock_count', id, { number: x.number });
  return getCount(tx, a, id);
}

/** UC-074: approval by someone else posts the variances (shortage = ADJUST_MINUS at average cost, surplus = ADJUST_PLUS) with a balanced journal, in this same transaction. */
export async function approveCount(tx: Tx, a: StockAccess & { approverLimit: string | null }, id: string): Promise<CountView> {
  const x = await load(tx, a, id, true);
  if (x.status === 'APPROVED' && x.decided_by === tx.ctx.actorId) return getCount(tx, a, id);
  if (x.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', `stock count is ${x.status}; only a SUBMITTED count can be approved`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who counted cannot approve their own count');
  const v = await tx.query(
    `SELECT l.sku_id::text, l.batch_id::text, (l.counted_qty - l.system_qty)::text AS delta, coalesce(sb.avg_cost, 0)::text AS avg_cost
       FROM inventory.stock_count_line l LEFT JOIN inventory.stock_balance sb ON sb.tenant_id = l.tenant_id AND sb.warehouse_id = $2 AND sb.sku_id = l.sku_id AND sb.batch_id = l.batch_id
      WHERE l.count_id = $1 AND l.counted_qty <> l.system_qty ORDER BY l.sku_id, l.batch_id`,
    [id, x.warehouse_id],
  );
  let adjustmentId: string | null = null;
  if (v.rows.length > 0) {
    const adj = await createAdjustment(tx, a, {
      branchId: x.branch_id,
      reasonCode: 'OTHER',
      remarks: `Stock count ${x.number}`,
      lines: v.rows.map((r) => ({
        warehouseId: x.warehouse_id,
        skuId: r.sku_id,
        ...(r.batch_id !== ZERO_UUID ? { batchId: r.batch_id } : {}),
        qtyDelta: r.delta,
        ...(r.delta.startsWith('-') ? {} : { unitCost: r.avg_cost }),
      })),
    });
    adjustmentId = adj.id;
    // the count's author is the adjustment's maker; the approver of the count is its checker (the table CHECK forbids the same person)
    await tx.query(`UPDATE inventory.stock_adjustment SET created_by = $2, status = 'SUBMITTED', submitted_at = now() WHERE id = $1`, [
      adjustmentId,
      x.created_by,
    ]);
    await approveAdjustment(tx, a, adjustmentId);
  }
  await tx.query(
    `UPDATE inventory.stock_count SET status = 'APPROVED', decided_by = $2, decided_at = now(), adjustment_id = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, adjustmentId],
  );
  await audit(tx, 'inventory.count.approve', 'inventory.stock_count', id, { number: x.number, variances: v.rows.length });
  await emit(tx, 'StockCount', id, 'StockCountApproved', { countId: id, warehouseId: x.warehouse_id, variances: v.rows.length });
  return getCount(tx, a, id);
}

export async function rejectCount(tx: Tx, a: StockAccess, id: string, note: unknown): Promise<CountView> {
  const x = await load(tx, a, id, true);
  if (typeof note !== 'string' || note.trim().length < 3 || note.trim().length > 500)
    throw invalid([{ field: 'note', message: 'a reason of 3-500 characters is required' }]);
  if (x.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', `stock count is ${x.status}; only a SUBMITTED count can be rejected`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who counted cannot decide their own count');
  await tx.query(
    `UPDATE inventory.stock_count SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, note.trim()],
  );
  await audit(tx, 'inventory.count.reject', 'inventory.stock_count', id, { number: x.number });
  return getCount(tx, a, id);
}

export async function cancelCount(tx: Tx, a: StockAccess, id: string): Promise<CountView> {
  const x = await load(tx, a, id, true);
  if (x.status === 'CANCELLED') return getCount(tx, a, id);
  if (!['COUNTING', 'SUBMITTED'].includes(x.status)) throw new DomainError('INVALID_TRANSITION', `stock count is ${x.status}; it can no longer be cancelled`);
  await tx.query(`UPDATE inventory.stock_count SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'inventory.count.cancel', 'inventory.stock_count', id, { number: x.number });
  return getCount(tx, a, id);
}
