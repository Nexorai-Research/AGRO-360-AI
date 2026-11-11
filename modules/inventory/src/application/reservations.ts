import { DomainError, UUID_RE, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertWarehousesUsable } from '#org';
import { assertInScope, audit, businessToday, emit, inScope, notFound } from './common.ts';
import type { StockAccess } from './common.ts';
import { assertWarehouseNotFrozen, fefoCandidates, splitFefo } from './movements.ts';
import { refreshLowStock } from './alerts.ts';
import { invalid } from '../domain/inventory.ts';

// UC-082 / UC-299 stock reservation, UC-312 reservation expiry.
// A reservation takes quantity out of AVAILABLE stock (on_hand - reserved) without moving it: it is allocated FEFO by batch, stock_balance.reserved is raised in the same transaction
// (the database also refuses reserved > on_hand), and every sale, transfer, write-off or adjustment already works on available, so a reservation is respected everywhere.
// It ends FULFILLED (consumed by the sale that names it), RELEASED (a person gives it back) or EXPIRED (the job, or an overdue reservation is found when somebody touches it).

export type ReservationStatus = 'ACTIVE' | 'FULFILLED' | 'RELEASED' | 'EXPIRED';
export interface ReservationLineView {
  batchId: string | null;
  batchNo: string | null;
  qty: string;
}
export interface ReservationView {
  id: string;
  number: string;
  branchId: string;
  warehouseId: string;
  skuId: string;
  skuCode?: string;
  qty: string;
  purpose: 'SALES_ORDER' | 'CUSTOMER_HOLD' | 'OTHER';
  refType: string | null;
  refId: string | null;
  note: string | null;
  status: ReservationStatus;
  expiresAt: string;
  createdBy: string;
  closedAt: string | null;
  closeNote: string | null;
  fulfilledSourceId: string | null;
  lines?: ReservationLineView[];
}

const PURPOSES = ['SALES_ORDER', 'CUSTOMER_HOLD', 'OTHER'];
const QTY_RE = /^\d{1,12}(\.\d{1,6})?$/;
export const MAX_HOLD_HOURS = 720;
const DEFAULT_HOLD_HOURS = 24;

const COLS = `r.id::text, r.number, r.branch_id::text, r.warehouse_id::text, r.sku_id::text, s.code AS sku_code, r.qty::text, r.purpose, r.ref_type, r.ref_id::text, r.note, r.status,
  r.expires_at, r.created_by::text, r.closed_at, r.close_note, r.fulfilled_source_id::text`;
const FROM = `inventory.stock_reservation r JOIN catalogue.sku s ON s.tenant_id = r.tenant_id AND s.id = r.sku_id`;
const view = (x: Record<string, any>): ReservationView => ({
  id: x.id,
  number: x.number,
  branchId: x.branch_id,
  warehouseId: x.warehouse_id,
  skuId: x.sku_id,
  skuCode: x.sku_code,
  qty: x.qty,
  purpose: x.purpose,
  refType: x.ref_type ?? null,
  refId: x.ref_id ?? null,
  note: x.note ?? null,
  status: x.status,
  expiresAt: (x.expires_at as Date).toISOString(),
  createdBy: x.created_by,
  closedAt: x.closed_at ? (x.closed_at as Date).toISOString() : null,
  closeNote: x.close_note ?? null,
  fulfilledSourceId: x.fulfilled_source_id ?? null,
});

async function load(tx: Tx, a: StockAccess, id: string, lock = false): Promise<ReservationView> {
  if (!UUID_RE.test(id)) throw notFound('reservation');
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE r.id = $1 ${lock ? 'FOR UPDATE OF r' : ''}`, [id]);
  if (!r.rows[0] || !inScope(a.scope, r.rows[0].branch_id)) throw notFound('reservation');
  return view(r.rows[0]);
}
async function linesOf(tx: Tx, id: string): Promise<ReservationLineView[]> {
  const l = await tx.query(
    `SELECT l.batch_id::text, b.batch_no, l.qty::text FROM inventory.stock_reservation_line l LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id
      WHERE l.reservation_id = $1 ORDER BY b.expiry_date NULLS LAST, l.batch_id`,
    [id],
  );
  return l.rows.map((x) => ({ batchId: x.batch_no ? x.batch_id : null, batchNo: x.batch_no ?? null, qty: x.qty }));
}

/** Gives the reserved quantity of a reservation back to available stock and closes it. Rows are locked in batch order. */
async function giveBack(
  tx: Tx,
  r: ReservationView,
  status: Exclude<ReservationStatus, 'ACTIVE'>,
  note: string | null,
  fulfilledSourceId: string | null,
): Promise<void> {
  const lines = await tx.query<{ batch_id: string; qty: string }>(
    `SELECT batch_id::text, qty::text FROM inventory.stock_reservation_line WHERE reservation_id = $1 ORDER BY batch_id`,
    [r.id],
  );
  for (const l of lines.rows) {
    const u = await tx.query(
      `UPDATE inventory.stock_balance SET reserved = reserved - $4::numeric, updated_at = now()
        WHERE tenant_id = shared.current_tenant() AND warehouse_id = $1 AND sku_id = $2 AND batch_id = $3 AND reserved >= $4::numeric`,
      [r.warehouseId, r.skuId, l.batch_id, l.qty],
    );
    if (!u.rowCount)
      throw new DomainError('RESERVATION_OUT_OF_SYNC', 'the reserved quantity no longer matches the stock balance; run the integrity check', {
        reservation: r.number,
      });
  }
  await tx.query(
    `UPDATE inventory.stock_reservation SET status = $2, closed_at = now(), closed_by = $3, close_note = $4, fulfilled_source_id = $5 WHERE id = $1 AND status = 'ACTIVE'`,
    [r.id, status, tx.ctx.actorId, note, fulfilledSourceId],
  );
}
async function branchRefresh(tx: Tx, r: ReservationView): Promise<void> {
  await refreshLowStock(tx, { skuIds: [r.skuId], branchIds: [r.branchId] });
}

export async function reserveStock(tx: Tx, a: StockAccess, body: unknown): Promise<ReservationView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['warehouseId', 'skuId', 'qty', 'purpose', 'refType', 'refId', 'note', 'expiresInHours'].includes(k))
      throw invalid([{ field: k, message: 'is not a known field' }]);
  const errs: { field: string; message: string }[] = [];
  const id = (k: string): string => {
    const v = b[k];
    if (typeof v !== 'string' || !UUID_RE.test(v)) errs.push({ field: k, message: 'is required and must be an id' });
    return String(v).toLowerCase();
  };
  const warehouseId = id('warehouseId');
  const skuId = id('skuId');
  if (typeof b.qty !== 'string' || !QTY_RE.test(b.qty) || dec(b.qty) <= 0n)
    errs.push({ field: 'qty', message: 'must be a quantity above zero with up to 6 decimals' });
  const purpose = b.purpose === undefined ? 'CUSTOMER_HOLD' : b.purpose;
  if (typeof purpose !== 'string' || !PURPOSES.includes(purpose)) errs.push({ field: 'purpose', message: `must be one of ${PURPOSES.join(', ')}` });
  if (b.refType !== undefined && (typeof b.refType !== 'string' || b.refType.length < 1 || b.refType.length > 60))
    errs.push({ field: 'refType', message: 'must be text up to 60 characters' });
  if (b.refId !== undefined && (typeof b.refId !== 'string' || !UUID_RE.test(b.refId))) errs.push({ field: 'refId', message: 'must be an id' });
  if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 300)) errs.push({ field: 'note', message: 'must be text up to 300 characters' });
  const hours = b.expiresInHours === undefined ? DEFAULT_HOLD_HOURS : b.expiresInHours;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > MAX_HOLD_HOURS)
    errs.push({ field: 'expiresInHours', message: `must be a whole number of hours from 1 to ${MAX_HOLD_HOURS}` });
  if (errs.length) throw invalid(errs);
  const wh = await tx.query<{ branch_id: string }>(`SELECT branch_id::text FROM org.warehouse WHERE id = $1`, [warehouseId]);
  if (!wh.rows[0]) throw notFound('warehouse');
  assertInScope(a.scope, wh.rows[0].branch_id);
  const sku = await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [skuId]);
  if (!sku.rows[0]) throw notFound('product');
  await assertWarehousesUsable(tx, [warehouseId], { sellable: true });
  await assertWarehouseNotFrozen(tx, warehouseId); // UC-088: nothing is reserved while the warehouse is being counted
  const qty = toFixed(dec(b.qty as string), 6);
  const cands = await fefoCandidates(tx, { warehouseId, skuId, asOf: await businessToday(tx), lock: true });
  const slices = splitFefo(cands, qty, skuId); // STOCK_INSUFFICIENT with the available quantity
  const rid = uuidv7();
  const number = `RSV-${rid.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO inventory.stock_reservation (tenant_id, id, number, branch_id, warehouse_id, sku_id, qty, purpose, ref_type, ref_id, note, expires_at, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10, now() + make_interval(hours => $11::int), $12)`,
    [rid, number, wh.rows[0].branch_id, warehouseId, skuId, qty, purpose, b.refType ?? null, b.refId ?? null, b.note ?? null, hours, tx.ctx.actorId],
  );
  for (const s of slices) {
    const u = await tx.query(
      `UPDATE inventory.stock_balance SET reserved = reserved + $4::numeric, updated_at = now()
        WHERE tenant_id = shared.current_tenant() AND warehouse_id = $1 AND sku_id = $2 AND batch_id = $3 AND on_hand - reserved >= $4::numeric`,
      [warehouseId, skuId, s.batchId, s.qty],
    );
    if (!u.rowCount) throw new DomainError('STOCK_INSUFFICIENT', `requested ${qty} is no longer available`, { skuId });
    await tx.query(
      `INSERT INTO inventory.stock_reservation_line (tenant_id, id, reservation_id, batch_id, qty) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric)`,
      [uuidv7(), rid, s.batchId, s.qty],
    );
  }
  await audit(tx, 'inventory.reservation.create', 'inventory.stock_reservation', rid, { number, skuId, warehouseId, qty, purpose });
  await emit(tx, 'StockReservation', rid, 'StockReserved', { reservationId: rid, warehouseId, skuId, qty });
  const out = await getReservation(tx, a, rid);
  await branchRefresh(tx, out);
  return out;
}

export async function getReservation(tx: Tx, a: StockAccess, id: string): Promise<ReservationView> {
  const r = await load(tx, a, id);
  return { ...r, lines: await linesOf(tx, id) };
}

export async function listReservations(
  tx: Tx,
  a: StockAccess,
  f: { status?: string | undefined; skuId?: string | undefined; warehouseId?: string | undefined; refId?: string | undefined; limit?: number | undefined },
): Promise<ReservationView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  if (f.status !== undefined) {
    if (!['ACTIVE', 'FULFILLED', 'RELEASED', 'EXPIRED'].includes(f.status)) throw invalid([{ field: 'status', message: 'is not a valid status' }]);
    where.push(`r.status = ${bind(f.status)}`);
  }
  for (const [k, col] of [
    ['skuId', 'r.sku_id'],
    ['warehouseId', 'r.warehouse_id'],
    ['refId', 'r.ref_id'],
  ] as const) {
    const v = f[k];
    if (v === undefined) continue;
    if (!UUID_RE.test(v)) throw invalid([{ field: k, message: 'must be an id' }]);
    where.push(`${col} = ${bind(v.toLowerCase())}`);
  }
  if (a.scope.length > 0) where.push(`r.branch_id = ANY(${bind([...a.scope])}::uuid[])`);
  const r = await tx.query(
    `SELECT ${COLS} FROM ${FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.created_at DESC, r.id LIMIT ${Math.min(Math.max(f.limit ?? 100, 1), 500)}`,
    p,
  );
  return r.rows.map(view);
}

/** A person gives the reservation back. Only an ACTIVE reservation can be released; a repeated release is refused, not repeated. */
export async function releaseReservation(tx: Tx, a: StockAccess, id: string, note?: unknown): Promise<ReservationView> {
  if (note !== undefined && (typeof note !== 'string' || note.length > 300)) throw invalid([{ field: 'note', message: 'must be text up to 300 characters' }]);
  const r = await load(tx, a, id, true);
  if (r.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', `reservation ${r.number} is already ${r.status.toLowerCase()}`);
  await giveBack(tx, r, 'RELEASED', (note as string | undefined) ?? null, null);
  await audit(tx, 'inventory.reservation.release', 'inventory.stock_reservation', id, { number: r.number });
  await emit(tx, 'StockReservation', id, 'StockReservationReleased', { reservationId: id, warehouseId: r.warehouseId, skuId: r.skuId, qty: r.qty });
  await branchRefresh(tx, r);
  return getReservation(tx, a, id);
}

/** UC-312: the expiry job. Every ACTIVE reservation past its time gives its quantity back. Safe to run twice. */
export async function expireReservations(tx: Tx): Promise<{ expired: number }> {
  const due = await tx.query(
    `SELECT ${COLS} FROM ${FROM} WHERE r.status = 'ACTIVE' AND r.expires_at <= now() ORDER BY r.expires_at, r.id FOR UPDATE OF r SKIP LOCKED`,
  );
  for (const x of due.rows) {
    const r = view(x);
    await giveBack(tx, r, 'EXPIRED', 'expired', null);
    await emit(tx, 'StockReservation', r.id, 'StockReservationExpired', { reservationId: r.id, warehouseId: r.warehouseId, skuId: r.skuId, qty: r.qty });
  }
  if (due.rows.length > 0) {
    await audit(tx, 'inventory.reservation.expire', 'inventory.stock_reservation', undefined, { count: due.rows.length });
    await refreshLowStock(tx, { skuIds: due.rows.map((x) => x.sku_id) });
  }
  return { expired: due.rows.length };
}

/** UC-312: extends an ACTIVE reservation (never beyond the maximum hold from now). */
export async function extendReservation(tx: Tx, a: StockAccess, id: string, body: unknown): Promise<ReservationView> {
  const hours = (body as { hours?: unknown } | null)?.hours;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > MAX_HOLD_HOURS)
    throw invalid([{ field: 'hours', message: `must be a whole number of hours from 1 to ${MAX_HOLD_HOURS}` }]);
  const r = await load(tx, a, id, true);
  if (r.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', `reservation ${r.number} is already ${r.status.toLowerCase()}`);
  if (new Date(r.expiresAt).getTime() <= Date.now())
    throw new DomainError('RESERVATION_EXPIRED', `reservation ${r.number} is past its time; the job will release it`);
  await tx.query(`UPDATE inventory.stock_reservation SET expires_at = now() + make_interval(hours => $2::int) WHERE id = $1`, [id, hours]);
  await audit(tx, 'inventory.reservation.extend', 'inventory.stock_reservation', id, { hours });
  return getReservation(tx, a, id);
}

/**
 * Called by issueForSale when a sale names its reservation: the reserved quantity is given back to available stock inside the SAME transaction, so the sale that follows
 * can take it (FEFO) while every other reservation still holds. The reservation must be ACTIVE, not past its time, and for the product and warehouse being sold.
 */
export async function consumeReservation(
  tx: Tx,
  reservationId: string,
  p: { warehouseIds: readonly string[]; skuIds: readonly string[]; sourceId: string },
): Promise<void> {
  if (!UUID_RE.test(reservationId)) throw notFound('reservation');
  const x = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE r.id = $1 FOR UPDATE OF r`, [reservationId]);
  if (!x.rows[0]) throw notFound('reservation');
  const r = view(x.rows[0]);
  if (r.status !== 'ACTIVE') throw new DomainError('RESERVATION_NOT_ACTIVE', `reservation ${r.number} is ${r.status.toLowerCase()}`, { reservation: r.number });
  if (new Date(r.expiresAt).getTime() <= Date.now())
    throw new DomainError('RESERVATION_EXPIRED', `reservation ${r.number} has expired`, { reservation: r.number });
  if (!p.warehouseIds.includes(r.warehouseId) || !p.skuIds.includes(r.skuId))
    throw new DomainError('RESERVATION_MISMATCH', `reservation ${r.number} is for a different product or warehouse than the sale`, { reservation: r.number });
  await giveBack(tx, r, 'FULFILLED', null, p.sourceId);
  await audit(tx, 'inventory.reservation.fulfil', 'inventory.stock_reservation', r.id, { number: r.number, sourceId: p.sourceId });
}
