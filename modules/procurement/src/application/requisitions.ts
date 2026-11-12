import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, assertInScope, audit, emit, fieldError, notFound, scopeClause } from './common.ts';

// UC-093 purchase requisition and UC-094 its approval. DRAFT -> SUBMITTED -> APPROVED | REJECTED by a DIFFERENT person (also a database CHECK) | CANCELLED.
// An approved requisition is turned into a purchase order afterwards (`markRequisitionConverted`). A low-stock alert can raise one (source LOW_STOCK).

export interface RequisitionLine {
  lineNo: number;
  skuId: string;
  skuCode: string;
  skuName: string;
  qty: string;
  preferredSupplierId: string | null;
  note: string | null;
}
export interface RequisitionView {
  id: string;
  number: string;
  branchId: string;
  neededBy: string | null;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'CONVERTED';
  source: 'MANUAL' | 'LOW_STOCK';
  reason: string | null;
  createdBy: string;
  decidedBy: string | null;
  decisionNote: string | null;
  poId: string | null;
  version: number;
  lines?: RequisitionLine[];
}
const HEAD = `id, number, branch_id, to_char(needed_by,'YYYY-MM-DD') AS needed_by, status, source, reason, created_by, decided_by, decision_note, po_id, version`;
const head = (x: Record<string, any>): RequisitionView => ({
  id: x.id,
  number: x.number,
  branchId: x.branch_id,
  neededBy: x.needed_by ?? null,
  status: x.status,
  source: x.source,
  reason: x.reason ?? null,
  createdBy: x.created_by,
  decidedBy: x.decided_by ?? null,
  decisionNote: x.decision_note ?? null,
  poId: x.po_id ?? null,
  version: x.version,
});

async function load(tx: Tx, id: string, scope: readonly string[] | undefined, lock = false): Promise<Record<string, any>> {
  assertId(id, 'requisition');
  const r = await tx.query(`SELECT ${HEAD} FROM procurement.requisition WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  const x = r.rows[0];
  if (!x) throw notFound('requisition');
  assertInScope(scope, x.branch_id, 'requisition');
  return x;
}

export async function getRequisition(tx: Tx, id: string, scope?: readonly string[]): Promise<RequisitionView> {
  const x = await load(tx, id, scope);
  const l = await tx.query(
    `SELECT l.line_no, l.sku_id, s.code AS sku_code, s.name AS sku_name, l.qty::text, l.preferred_supplier_id, l.note
       FROM procurement.requisition_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.requisition_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return {
    ...head(x),
    lines: l.rows.map((r) => ({
      lineNo: r.line_no,
      skuId: r.sku_id,
      skuCode: r.sku_code,
      skuName: r.sku_name,
      qty: r.qty,
      preferredSupplierId: r.preferred_supplier_id ?? null,
      note: r.note ?? null,
    })),
  };
}

export async function listRequisitions(tx: Tx, f: { status?: string | undefined; scope?: readonly string[] | undefined }): Promise<RequisitionView[]> {
  if (f.status !== undefined && !['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'CONVERTED'].includes(f.status))
    throw fieldError('status', 'is not a valid status');
  const p: unknown[] = [f.status ?? null];
  const sc = scopeClause(f.scope, 'branch_id', p);
  const r = await tx.query(
    `SELECT ${HEAD} FROM procurement.requisition WHERE ($1::text IS NULL OR status = $1)${sc} ORDER BY created_at DESC, id DESC LIMIT 200`,
    p,
  );
  return r.rows.map(head);
}

function parseLines(raw: unknown): { skuId: string; qty: string; preferredSupplierId: string | null; note: string | null }[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) throw fieldError('lines', 'give 1 to 200 lines');
  const seen = new Set<string>();
  return raw.map((x, i) => {
    const l = (x ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(l))
      if (!['skuId', 'qty', 'preferredSupplierId', 'note'].includes(k)) throw fieldError(`lines[${i}].${k}`, 'is not a known field');
    if (typeof l.skuId !== 'string' || !UUID_RE.test(l.skuId)) throw fieldError(`lines[${i}].skuId`, 'is required');
    if (seen.has(l.skuId)) throw fieldError(`lines[${i}].skuId`, 'appears twice; add the quantities together');
    seen.add(l.skuId);
    if (typeof l.qty !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(l.qty) || Number(l.qty) <= 0)
      throw fieldError(`lines[${i}].qty`, 'must be a quantity above zero, as text');
    if (l.preferredSupplierId != null && (typeof l.preferredSupplierId !== 'string' || !UUID_RE.test(l.preferredSupplierId)))
      throw fieldError(`lines[${i}].preferredSupplierId`, 'must be an id');
    if (l.note != null && (typeof l.note !== 'string' || l.note.length > 300)) throw fieldError(`lines[${i}].note`, 'must be text up to 300 characters');
    return {
      skuId: l.skuId,
      qty: l.qty,
      preferredSupplierId: (l.preferredSupplierId as string | null | undefined) ?? null,
      note: (l.note as string | null | undefined) ?? null,
    };
  });
}

export async function createRequisition(tx: Tx, body: unknown, scope?: readonly string[]): Promise<RequisitionView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['branchId', 'neededBy', 'reason', 'source', 'lines'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.branchId !== 'string' || !UUID_RE.test(b.branchId)) throw fieldError('branchId', 'is required');
  assertInScope(scope, b.branchId, 'branch');
  if (b.neededBy != null && (typeof b.neededBy !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.neededBy)))
    throw fieldError('neededBy', 'must be a date (YYYY-MM-DD)');
  if (b.reason != null && (typeof b.reason !== 'string' || b.reason.length > 500)) throw fieldError('reason', 'must be text up to 500 characters');
  if (b.source != null && !['MANUAL', 'LOW_STOCK'].includes(b.source as string)) throw fieldError('source', 'must be MANUAL or LOW_STOCK');
  const lines = parseLines(b.lines);
  const br = await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [b.branchId]);
  if (!br.rows[0]) throw notFound('branch');
  for (const [i, l] of lines.entries()) {
    if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [l.skuId])).rows[0])
      throw fieldError(`lines[${i}].skuId`, 'is not a product of this franchise', 'NOT_FOUND');
    if (l.preferredSupplierId && !(await tx.query(`SELECT 1 FROM procurement.supplier WHERE id = $1`, [l.preferredSupplierId])).rows[0])
      throw fieldError(`lines[${i}].preferredSupplierId`, 'is not a supplier of this franchise', 'NOT_FOUND');
  }
  const id = uuidv7();
  const number = `REQ-${id.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO procurement.requisition (tenant_id, id, number, branch_id, needed_by, reason, source, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5, $6, $7)`,
    [id, number, b.branchId, b.neededBy ?? null, b.reason ?? null, b.source ?? 'MANUAL', tx.ctx.actorId],
  );
  for (const [i, l] of lines.entries())
    await tx.query(
      `INSERT INTO procurement.requisition_line (tenant_id, id, requisition_id, line_no, sku_id, qty, preferred_supplier_id, note) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6, $7)`,
      [uuidv7(), id, i + 1, l.skuId, l.qty, l.preferredSupplierId, l.note],
    );
  await audit(tx, 'procurement.requisition.create', 'procurement.requisition', id, { number, lines: lines.length });
  return getRequisition(tx, id, scope);
}

export async function submitRequisition(tx: Tx, id: string, scope?: readonly string[]): Promise<RequisitionView> {
  const x = await load(tx, id, scope, true);
  if (x.created_by !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the person who raised the requisition can submit it');
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `requisition is ${x.status}; only a draft can be submitted`);
  await tx.query(`UPDATE procurement.requisition SET status = 'SUBMITTED', submitted_at = now(), version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.requisition.submit', 'procurement.requisition', id, { number: x.number });
  await emit(tx, 'Requisition', id, 'RequisitionSubmitted', { requisitionId: id, branchId: x.branch_id });
  return getRequisition(tx, id, scope);
}

export async function approveRequisition(tx: Tx, id: string, scope?: readonly string[]): Promise<RequisitionView> {
  const x = await load(tx, id, scope, true);
  if (x.status === 'APPROVED' && x.decided_by === tx.ctx.actorId) return getRequisition(tx, id, scope);
  if (x.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', `requisition is ${x.status}; only a submitted requisition can be approved`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who raised the requisition cannot approve it');
  await tx.query(`UPDATE procurement.requisition SET status = 'APPROVED', decided_by = $2, decided_at = now(), version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'procurement.requisition.approve', 'procurement.requisition', id, { number: x.number });
  await emit(tx, 'Requisition', id, 'RequisitionApproved', { requisitionId: id, branchId: x.branch_id });
  return getRequisition(tx, id, scope);
}

export async function rejectRequisition(tx: Tx, id: string, note: unknown, scope?: readonly string[]): Promise<RequisitionView> {
  const x = await load(tx, id, scope, true);
  if (typeof note !== 'string' || note.trim().length < 3 || note.trim().length > 500) throw fieldError('note', 'a reason of 3-500 characters is required');
  if (x.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', `requisition is ${x.status}; only a submitted requisition can be rejected`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who raised the requisition cannot decide it');
  await tx.query(
    `UPDATE procurement.requisition SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, note.trim()],
  );
  await audit(tx, 'procurement.requisition.reject', 'procurement.requisition', id, { number: x.number });
  return getRequisition(tx, id, scope);
}

export async function cancelRequisition(tx: Tx, id: string, scope?: readonly string[]): Promise<RequisitionView> {
  const x = await load(tx, id, scope, true);
  if (x.status === 'CANCELLED') return getRequisition(tx, id, scope);
  if (x.created_by !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the person who raised the requisition can cancel it');
  if (!['DRAFT', 'SUBMITTED'].includes(x.status)) throw new DomainError('INVALID_TRANSITION', `requisition is ${x.status}; it can no longer be cancelled`);
  await tx.query(`UPDATE procurement.requisition SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.requisition.cancel', 'procurement.requisition', id, { number: x.number });
  return getRequisition(tx, id, scope);
}

/** Links an approved requisition to the purchase order made from it; the requisition then closes as CONVERTED. */
export async function markRequisitionConverted(tx: Tx, id: string, poId: string, scope?: readonly string[]): Promise<RequisitionView> {
  const x = await load(tx, id, scope, true);
  assertId(poId, 'purchase order');
  if (x.status !== 'APPROVED') throw new DomainError('INVALID_TRANSITION', `requisition is ${x.status}; only an approved requisition becomes a purchase order`);
  if (!(await tx.query(`SELECT 1 FROM procurement.purchase_order WHERE id = $1`, [poId])).rows[0]) throw notFound('purchase order');
  await tx.query(`UPDATE procurement.requisition SET status = 'CONVERTED', po_id = $2, version = version + 1 WHERE id = $1`, [id, poId]);
  await audit(tx, 'procurement.requisition.convert', 'procurement.requisition', id, { number: x.number, poId });
  return getRequisition(tx, id, scope);
}

/** UC-076: the requisition still in play (draft, submitted or approved, not yet converted) that was raised from a low-stock alert for this product and branch, if any. */
export async function openLowStockRequisition(tx: Tx, skuId: string, branchId: string): Promise<{ id: string; number: string } | null> {
  const r = await tx.query<{ id: string; number: string }>(
    `SELECT q.id, q.number FROM procurement.requisition q JOIN procurement.requisition_line l ON l.tenant_id = q.tenant_id AND l.requisition_id = q.id
      WHERE q.source = 'LOW_STOCK' AND q.branch_id = $2 AND l.sku_id = $1 AND q.status IN ('DRAFT','SUBMITTED','APPROVED') ORDER BY q.created_at DESC LIMIT 1`,
    [skuId, branchId],
  );
  return r.rows[0] ?? null;
}

/**
 * M15 read port (ADR 0018): quantity of a product already on its way at a branch, so the AI never recommends buying twice. Counts the pending quantity of purchase orders
 * that are submitted, approved, sent or part received, plus lines of requisitions that are submitted or approved and not yet converted. Read-only.
 */
export async function onOrderQty(tx: Tx, skuId: string, branchId: string): Promise<{ purchaseOrders: string; requisitions: string }> {
  assertId(skuId, 'product');
  assertId(branchId, 'branch');
  const po = await tx.query<{ q: string }>(
    `SELECT coalesce(sum(greatest(l.qty - l.received_qty - l.closed_qty, 0)), 0)::text AS q
       FROM procurement.purchase_order_line l JOIN procurement.purchase_order p ON p.tenant_id = l.tenant_id AND p.id = l.po_id
      WHERE l.sku_id = $1 AND p.branch_id = $2 AND p.status IN ('SUBMITTED','APPROVED','SENT','PART_RECEIVED')`,
    [skuId, branchId],
  );
  const rq = await tx.query<{ q: string }>(
    `SELECT coalesce(sum(l.qty), 0)::text AS q
       FROM procurement.requisition_line l JOIN procurement.requisition r ON r.tenant_id = l.tenant_id AND r.id = l.requisition_id
      WHERE l.sku_id = $1 AND r.branch_id = $2 AND r.status IN ('SUBMITTED','APPROVED')`,
    [skuId, branchId],
  );
  return { purchaseOrders: po.rows[0]!.q, requisitions: rq.rows[0]!.q };
}

/** M15 read port: purchase rates of a product on orders that were really placed (not draft or cancelled), newest first. Used to spot a price far from the usual. */
export async function purchaseRateHistory(
  tx: Tx,
  skuId: string,
  limit = 200,
  scope?: readonly string[],
): Promise<{ ref: string; at: string; supplierId: string; rate: number }[]> {
  assertId(skuId, 'product');
  const r = await tx.query<{ ref: string; at: string; supplier_id: string; rate: string }>(
    `SELECT p.id AS ref, to_char(p.order_date,'YYYY-MM-DD') AS at, p.supplier_id, l.net_unit_cost::text AS rate
       FROM procurement.purchase_order_line l JOIN procurement.purchase_order p ON p.tenant_id = l.tenant_id AND p.id = l.po_id
      WHERE l.sku_id = $1 AND p.status IN ('APPROVED','SENT','PART_RECEIVED','RECEIVED','CLOSED') AND ($3::uuid[] IS NULL OR p.branch_id = ANY($3::uuid[]))
      ORDER BY p.order_date DESC, p.id LIMIT $2`,
    [skuId, Math.min(Math.max(limit, 1), 500), scope && scope.length ? scope : null],
  );
  return r.rows.map((x) => ({ ref: x.ref, at: x.at, supplierId: x.supplier_id, rate: Number(x.rate) }));
}
