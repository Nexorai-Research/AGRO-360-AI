import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertInScope, audit, inScope, notFound } from './common.ts';
import type { StockAccess } from './common.ts';
import { invalid } from '../domain/inventory.ts';

// UC-G06 loading and unloading record (a draft use case, built on request). It documents the physical work - vehicle, driver, workers, goods, times - and may point at the receipt, dispatch or
// transfer it belongs to. It moves no stock: the stock effect stays with the receipt or dispatch itself.

export interface LoadingView {
  id: string;
  number: string;
  branchId: string;
  warehouseId: string;
  direction: 'LOADING' | 'UNLOADING';
  vehicleNo: string;
  driverName: string | null;
  workers: string[];
  sourceType: string | null;
  sourceId: string | null;
  note: string | null;
  status: 'OPEN' | 'COMPLETED' | 'CANCELLED';
  startedAt: string;
  finishedAt: string | null;
  lines?: { lineNo: number; skuId: string; skuCode: string; qty: string; packages: number | null }[];
}
const HEAD = `id, number, branch_id, warehouse_id, direction, vehicle_no, driver_name, workers, source_type, source_id, note, status, started_at, finished_at`;
const head = (x: Record<string, any>): LoadingView => ({
  id: x.id,
  number: x.number,
  branchId: x.branch_id,
  warehouseId: x.warehouse_id,
  direction: x.direction,
  vehicleNo: x.vehicle_no,
  driverName: x.driver_name ?? null,
  workers: x.workers ?? [],
  sourceType: x.source_type ?? null,
  sourceId: x.source_id ?? null,
  note: x.note ?? null,
  status: x.status,
  startedAt: (x.started_at as Date).toISOString(),
  finishedAt: x.finished_at ? (x.finished_at as Date).toISOString() : null,
});
const bad = (field: string, message: string) => invalid([{ field, message }]);

export async function getLoading(tx: Tx, a: StockAccess, id: string): Promise<LoadingView> {
  if (!UUID_RE.test(id)) throw notFound('loading record');
  const x = (await tx.query(`SELECT ${HEAD} FROM inventory.loading_record WHERE id = $1`, [id])).rows[0];
  if (!x || !inScope(a.scope, x.branch_id)) throw notFound('loading record');
  const l = await tx.query(
    `SELECT l.line_no, l.sku_id, s.code AS sku_code, l.qty::text, l.packages FROM inventory.loading_record_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.record_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return { ...head(x), lines: l.rows.map((r) => ({ lineNo: r.line_no, skuId: r.sku_id, skuCode: r.sku_code, qty: r.qty, packages: r.packages ?? null })) };
}

export async function listLoading(tx: Tx, a: StockAccess, f: { status?: string | undefined; sourceId?: string | undefined }): Promise<LoadingView[]> {
  if (f.status !== undefined && !['OPEN', 'COMPLETED', 'CANCELLED'].includes(f.status)) throw bad('status', 'is not a valid status');
  if (f.sourceId !== undefined && !UUID_RE.test(f.sourceId)) throw bad('sourceId', 'must be an id');
  const r = await tx.query(
    `SELECT ${HEAD} FROM inventory.loading_record WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR source_id = $2) ORDER BY started_at DESC, id DESC LIMIT 200`,
    [f.status ?? null, f.sourceId ?? null],
  );
  return r.rows.filter((x) => inScope(a.scope, x.branch_id)).map(head);
}

export async function createLoading(tx: Tx, a: StockAccess, body: unknown): Promise<LoadingView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['warehouseId', 'direction', 'vehicleNo', 'driverName', 'workers', 'sourceType', 'sourceId', 'note', 'lines'].includes(k))
      throw bad(k, 'is not a known field');
  if (typeof b.warehouseId !== 'string' || !UUID_RE.test(b.warehouseId)) throw bad('warehouseId', 'is required');
  if (b.direction !== 'LOADING' && b.direction !== 'UNLOADING') throw bad('direction', 'must be LOADING or UNLOADING');
  const vehicle = typeof b.vehicleNo === 'string' ? b.vehicleNo.trim().toUpperCase().replace(/\s+/g, '') : '';
  if (vehicle.length < 3 || vehicle.length > 20) throw bad('vehicleNo', 'the vehicle number is required');
  if (b.driverName != null && (typeof b.driverName !== 'string' || b.driverName.length > 100)) throw bad('driverName', 'must be text up to 100 characters');
  const workers = b.workers ?? [];
  if (!Array.isArray(workers) || workers.length > 30 || workers.some((w) => typeof w !== 'string' || w.trim().length < 2 || w.length > 80))
    throw bad('workers', 'give up to 30 names');
  if ((b.sourceType == null) !== (b.sourceId == null)) throw bad('sourceId', 'give both the source type and the source id, or neither');
  if (b.sourceType != null && !['GRN', 'DISPATCH', 'TRANSFER', 'OTHER'].includes(b.sourceType as string))
    throw bad('sourceType', 'must be GRN, DISPATCH, TRANSFER or OTHER');
  if (b.sourceId != null && (typeof b.sourceId !== 'string' || !UUID_RE.test(b.sourceId))) throw bad('sourceId', 'must be an id');
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 500)) throw bad('note', 'must be text up to 500 characters');
  const raw = b.lines;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) throw bad('lines', 'give 1 to 100 lines');
  const lines = raw.map((x, i) => {
    const l = (x ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(l)) if (!['skuId', 'qty', 'packages'].includes(k)) throw bad(`lines[${i}].${k}`, 'is not a known field');
    if (typeof l.skuId !== 'string' || !UUID_RE.test(l.skuId)) throw bad(`lines[${i}].skuId`, 'is required');
    if (typeof l.qty !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(l.qty) || Number(l.qty) <= 0)
      throw bad(`lines[${i}].qty`, 'must be a quantity above zero, as text');
    if (l.packages != null && (!Number.isInteger(l.packages) || (l.packages as number) <= 0))
      throw bad(`lines[${i}].packages`, 'must be a whole number above zero');
    return { skuId: l.skuId, qty: l.qty, packages: (l.packages as number | undefined) ?? null };
  });
  const wh = (await tx.query<{ branch_id: string }>(`SELECT branch_id FROM org.warehouse WHERE id = $1`, [b.warehouseId])).rows[0];
  if (!wh) throw notFound('warehouse');
  assertInScope(a.scope, wh.branch_id);
  for (const [i, l] of lines.entries())
    if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [l.skuId])).rows[0]) throw bad(`lines[${i}].skuId`, 'is not a product of this franchise');
  const id = uuidv7();
  const number = `LDG-${id.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO inventory.loading_record (tenant_id, id, number, branch_id, warehouse_id, direction, vehicle_no, driver_name, workers, source_type, source_id, note, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11, $12)`,
    [
      id,
      number,
      wh.branch_id,
      b.warehouseId,
      b.direction,
      vehicle,
      b.driverName ?? null,
      (workers as string[]).map((w) => w.trim()),
      b.sourceType ?? null,
      b.sourceId ?? null,
      b.note ?? null,
      tx.ctx.actorId,
    ],
  );
  for (const [i, l] of lines.entries())
    await tx.query(
      `INSERT INTO inventory.loading_record_line (tenant_id, id, record_id, line_no, sku_id, qty, packages) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6)`,
      [uuidv7(), id, i + 1, l.skuId, l.qty, l.packages],
    );
  await audit(tx, 'inventory.loading.create', 'inventory.loading_record', id, { number, direction: b.direction, lines: lines.length });
  return getLoading(tx, a, id);
}

async function close(tx: Tx, a: StockAccess, id: string, to: 'COMPLETED' | 'CANCELLED'): Promise<LoadingView> {
  const cur = await getLoading(tx, a, id);
  if (cur.status === to) return cur;
  if (cur.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', `the record is ${cur.status}; only an open record can be ${to.toLowerCase()}`);
  await tx.query(
    `UPDATE inventory.loading_record SET status = $2, finished_at = CASE WHEN $2 = 'COMPLETED' THEN now() ELSE NULL END, version = version + 1 WHERE id = $1`,
    [id, to],
  );
  await audit(tx, `inventory.loading.${to === 'COMPLETED' ? 'complete' : 'cancel'}`, 'inventory.loading_record', id, { number: cur.number });
  return getLoading(tx, a, id);
}
export const completeLoading = (tx: Tx, a: StockAccess, id: string): Promise<LoadingView> => close(tx, a, id, 'COMPLETED');
export const cancelLoading = (tx: Tx, a: StockAccess, id: string): Promise<LoadingView> => close(tx, a, id, 'CANCELLED');
