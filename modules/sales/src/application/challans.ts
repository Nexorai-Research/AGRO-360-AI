import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, financialYearLabelFor } from '#org';

// UC-126 delivery challan and delivery tracking. A challan is raised for ONE source document (an invoice, or an open sales order that is delivered before it is invoiced) and records the
// vehicle, transporter and driver. DISPATCHED -> DELIVERED (receiver's name required) | RETURNED (reason) | CANCELLED (only before delivery). One live challan per source: dispatching the
// same document again needs the first to be returned or cancelled (a database index). The lines shown are the source document's own, so a challan can never disagree with it.

export interface ChallanView {
  id: string;
  number: string;
  branchId: string;
  sourceType: 'INVOICE' | 'ORDER';
  sourceId: string;
  sourceNumber: string;
  vehicleNo: string | null;
  transporter: string | null;
  driverName: string | null;
  status: 'DISPATCHED' | 'DELIVERED' | 'RETURNED' | 'CANCELLED';
  dispatchedAt: string;
  deliveredAt: string | null;
  receivedByName: string | null;
  note: string | null;
  version: number;
  lines?: { skuId: string; skuCode: string; skuName: string; qty: string }[];
}
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
const inScope = (scope: readonly string[] | undefined, branchId: string): void => {
  if (scope && scope.length > 0 && !scope.includes(branchId)) throw notFound('challan');
};
const audit = (tx: Tx, action: string, id: string, detail: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType: 'sales.delivery_challan', targetId: id, detail });
const HEAD = `id, number, branch_id, source_type, source_id, vehicle_no, transporter, driver_name, status, dispatched_at, delivered_at, received_by_name, note, version`;
const text = (b: Record<string, unknown>, k: string, max: number): string | null => {
  if (b[k] == null) return null;
  if (typeof b[k] !== 'string' || (b[k] as string).trim().length === 0 || (b[k] as string).length > max) throw bad(k, `must be text up to ${max} characters`);
  return (b[k] as string).trim();
};

async function sourceOf(
  tx: Tx,
  type: string,
  id: string,
): Promise<{ number: string; branchId: string; lines: { skuId: string; skuCode: string; skuName: string; qty: string }[] }> {
  if (type === 'INVOICE') {
    const h = await tx.query(`SELECT number, branch_id::text, status FROM sales.invoice WHERE id = $1`, [id]);
    if (!h.rows[0]) throw notFound('invoice');
    if (h.rows[0].status !== 'FINALIZED')
      throw new DomainError('INVALID_TRANSITION', `invoice ${h.rows[0].number} is ${h.rows[0].status}; only a finalised invoice is delivered`);
    const l = await tx.query(
      `SELECT l.sku_id::text, s.code, s.name, sum(l.qty_base)::text AS qty FROM sales.invoice_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.invoice_id = $1 GROUP BY l.sku_id, s.code, s.name ORDER BY s.code`,
      [id],
    );
    return {
      number: h.rows[0].number,
      branchId: h.rows[0].branch_id,
      lines: l.rows.map((r) => ({ skuId: r.sku_id, skuCode: r.code, skuName: r.name, qty: r.qty })),
    };
  }
  const h = await tx.query(`SELECT number, branch_id::text, status FROM sales.sales_document WHERE id = $1 AND kind = 'ORDER'`, [id]);
  if (!h.rows[0]) throw notFound('sales order');
  if (h.rows[0].status !== 'OPEN')
    throw new DomainError('INVALID_TRANSITION', `order ${h.rows[0].number} is ${h.rows[0].status}; only an open order is delivered before invoicing`);
  const l = await tx.query(
    `SELECT l.sku_id::text, s.code, s.name, l.qty::text FROM sales.sales_document_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.document_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return {
    number: h.rows[0].number,
    branchId: h.rows[0].branch_id,
    lines: l.rows.map((r) => ({ skuId: r.sku_id, skuCode: r.code, skuName: r.name, qty: r.qty })),
  };
}
const view = (x: Record<string, any>, sourceNumber: string): ChallanView => ({
  id: x.id,
  number: x.number,
  branchId: x.branch_id,
  sourceType: x.source_type,
  sourceId: x.source_id,
  sourceNumber,
  vehicleNo: x.vehicle_no ?? null,
  transporter: x.transporter ?? null,
  driverName: x.driver_name ?? null,
  status: x.status,
  dispatchedAt: (x.dispatched_at as Date).toISOString(),
  deliveredAt: x.delivered_at ? (x.delivered_at as Date).toISOString() : null,
  receivedByName: x.received_by_name ?? null,
  note: x.note ?? null,
  version: x.version,
});

async function load(tx: Tx, id: string, scope: readonly string[] | undefined, lock = false): Promise<Record<string, any>> {
  if (!UUID_RE.test(id)) throw notFound('challan');
  const r = await tx.query(`SELECT ${HEAD} FROM sales.delivery_challan WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw notFound('challan');
  inScope(scope, r.rows[0].branch_id);
  return r.rows[0];
}
export async function getChallan(tx: Tx, id: string, scope?: readonly string[]): Promise<ChallanView> {
  const x = await load(tx, id, scope);
  const type = x.source_type as string;
  const num =
    type === 'INVOICE'
      ? (await tx.query(`SELECT number FROM sales.invoice WHERE id = $1`, [x.source_id])).rows[0]?.number
      : (await tx.query(`SELECT number FROM sales.sales_document WHERE id = $1`, [x.source_id])).rows[0]?.number;
  const lines =
    type === 'INVOICE'
      ? (
          await tx.query(
            `SELECT l.sku_id::text, s.code, s.name, sum(l.qty_base)::text AS qty FROM sales.invoice_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.invoice_id = $1 GROUP BY l.sku_id, s.code, s.name ORDER BY s.code`,
            [x.source_id],
          )
        ).rows
      : (
          await tx.query(
            `SELECT l.sku_id::text, s.code, s.name, l.qty::text FROM sales.sales_document_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.document_id = $1 ORDER BY l.line_no`,
            [x.source_id],
          )
        ).rows;
  return { ...view(x, num ?? ''), lines: lines.map((r) => ({ skuId: r.sku_id, skuCode: r.code, skuName: r.name, qty: r.qty })) };
}
export async function listChallans(
  tx: Tx,
  f: { status?: string | undefined; sourceId?: string | undefined; scope?: readonly string[] | undefined },
): Promise<ChallanView[]> {
  if (f.status !== undefined && !['DISPATCHED', 'DELIVERED', 'RETURNED', 'CANCELLED'].includes(f.status)) throw bad('status', 'is not a valid status');
  if (f.sourceId !== undefined && !UUID_RE.test(f.sourceId)) throw bad('sourceId', 'must be an id');
  const r = await tx.query(
    `SELECT ${HEAD} FROM sales.delivery_challan WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR source_id = $2) AND ($3::uuid[] IS NULL OR branch_id = ANY($3)) ORDER BY dispatched_at DESC, id DESC LIMIT 200`,
    [f.status ?? null, f.sourceId ?? null, f.scope && f.scope.length > 0 ? [...f.scope] : null],
  );
  return r.rows.map((x) => view(x, ''));
}

export async function createChallan(tx: Tx, body: unknown, scope?: readonly string[]): Promise<ChallanView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['sourceType', 'sourceId', 'vehicleNo', 'transporter', 'driverName', 'note'].includes(k)) throw bad(k, 'is not an accepted field');
  if (b.sourceType !== 'INVOICE' && b.sourceType !== 'ORDER') throw bad('sourceType', 'must be INVOICE or ORDER');
  if (typeof b.sourceId !== 'string' || !UUID_RE.test(b.sourceId)) throw bad('sourceId', 'is required');
  const vehicleNo = text(b, 'vehicleNo', 20);
  if (!vehicleNo) throw bad('vehicleNo', 'is required for a delivery');
  const transporter = text(b, 'transporter', 100);
  const driverName = text(b, 'driverName', 100);
  const note = text(b, 'note', 500);
  const src = await sourceOf(tx, b.sourceType, b.sourceId);
  inScope(scope, src.branchId);
  const live = await tx.query(`SELECT number FROM sales.delivery_challan WHERE source_type = $1 AND source_id = $2 AND status IN ('DISPATCHED','DELIVERED')`, [
    b.sourceType,
    b.sourceId,
  ]);
  if (live.rows[0])
    throw new DomainError('CHALLAN_EXISTS', `challan ${live.rows[0].number} is already live for ${src.number}`, { challan: live.rows[0].number });
  const t = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  const fy = await financialYearLabelFor(tx, t);
  if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${t}`);
  const number = await allocateNumber(tx, { branchId: src.branchId, docType: 'CHALLAN', fy });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO sales.delivery_challan (tenant_id, id, number, branch_id, source_type, source_id, vehicle_no, transporter, driver_name, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [id, number, src.branchId, b.sourceType, b.sourceId, vehicleNo, transporter, driverName, note, tx.ctx.actorId],
  );
  await audit(tx, 'sales.challan.create', id, { number, sourceType: b.sourceType, source: src.number });
  return getChallan(tx, id, scope);
}

export async function markDelivered(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ChallanView> {
  const x = await load(tx, id, scope, true);
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['receivedByName', 'note'].includes(k)) throw bad(k, 'is not an accepted field');
  const who = text(b, 'receivedByName', 100);
  if (!who) throw bad('receivedByName', 'who received the goods is required');
  if (x.status === 'DELIVERED') return getChallan(tx, id, scope);
  if (x.status !== 'DISPATCHED') throw new DomainError('INVALID_TRANSITION', `challan is ${x.status}; only a dispatched challan can be marked delivered`);
  await tx.query(
    `UPDATE sales.delivery_challan SET status = 'DELIVERED', delivered_at = now(), received_by_name = $2, note = coalesce($3, note), version = version + 1 WHERE id = $1`,
    [id, who, text(b, 'note', 500)],
  );
  await audit(tx, 'sales.challan.delivered', id, { number: x.number });
  return getChallan(tx, id, scope);
}
export async function markReturned(tx: Tx, id: string, reason: unknown, scope?: readonly string[]): Promise<ChallanView> {
  const x = await load(tx, id, scope, true);
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500) throw bad('reason', 'a reason of 3-500 characters is required');
  if (!['DISPATCHED', 'DELIVERED'].includes(x.status))
    throw new DomainError('INVALID_TRANSITION', `challan is ${x.status}; only a dispatched or delivered challan can be returned`);
  await tx.query(`UPDATE sales.delivery_challan SET status = 'RETURNED', note = $2, version = version + 1 WHERE id = $1`, [id, reason.trim()]);
  await audit(tx, 'sales.challan.returned', id, { number: x.number });
  return getChallan(tx, id, scope);
}
export async function cancelChallan(tx: Tx, id: string, scope?: readonly string[]): Promise<ChallanView> {
  const x = await load(tx, id, scope, true);
  if (x.status === 'CANCELLED') return getChallan(tx, id, scope);
  if (x.status !== 'DISPATCHED')
    throw new DomainError('INVALID_TRANSITION', `challan is ${x.status}; only a dispatched challan can be cancelled (use a return after delivery)`);
  await tx.query(`UPDATE sales.delivery_challan SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'sales.challan.cancel', id, { number: x.number });
  return getChallan(tx, id, scope);
}
