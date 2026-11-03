import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { Reader, invalid } from '../domain/inventory.ts';
import { audit, businessToday, emit, notFound } from './common.ts';

// UC-078 Expired stock quarantine: block / unblock / extend. A blocked or expired batch is never allocated for sale (FEFO candidates require ACTIVE and unexpired).
// Releasing a blocked batch needs the unblock permission (Franchise Admin); an expiry extension (re-validation after re-testing) is a request approved by a DIFFERENT user,
// with a reference to the supporting document (file upload itself waits for the storage decision M02-OD-14).

interface BatchRow {
  id: string;
  sku_id: string;
  batch_no: string;
  status: 'ACTIVE' | 'QUARANTINED' | 'EXPIRED' | 'CLOSED';
  expiry_date: string | null;
}
async function lockBatch(tx: Tx, id: string): Promise<BatchRow> {
  if (!UUID_RE.test(id)) throw notFound('batch');
  const r = await tx.query<BatchRow>(
    `SELECT id::text, sku_id::text, batch_no, status, to_char(expiry_date, 'YYYY-MM-DD') AS expiry_date FROM inventory.batch WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!r.rows[0]) throw notFound('batch');
  return r.rows[0];
}
const reasonOf = (body: unknown): string => {
  const r = new Reader(body, ['reason']);
  const reason = r.text('reason', 3, 500);
  r.done();
  return reason!;
};
async function record(tx: Tx, b: BatchRow, event: 'BLOCKED' | 'UNBLOCKED' | 'EXTENDED', to: string, reason: string, newExpiry?: string): Promise<void> {
  await tx.query(
    `INSERT INTO inventory.batch_event (tenant_id, id, batch_id, event_type, from_status, to_status, old_expiry, new_expiry, reason, actor_id)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7::date, $8, $9)`,
    [uuidv7(), b.id, event, b.status, to, b.expiry_date, newExpiry ?? null, reason, tx.ctx.actorId],
  );
  await tx.query(
    `UPDATE inventory.batch SET status = $2, status_reason = $3, status_changed_at = now(), status_changed_by = $4, version = version + 1 ${newExpiry ? ', expiry_date = $5::date' : ''} WHERE id = $1`,
    newExpiry ? [b.id, to, reason, tx.ctx.actorId, newExpiry] : [b.id, to, reason, tx.ctx.actorId],
  );
}

export async function blockBatch(tx: Tx, id: string, body: unknown): Promise<{ id: string; status: string }> {
  const reason = reasonOf(body);
  const b = await lockBatch(tx, id);
  if (b.status === 'QUARANTINED') return { id, status: 'QUARANTINED' }; // repeating a block is harmless
  if (b.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', `batch ${b.batch_no} is ${b.status}; only an active batch can be blocked`);
  await record(tx, b, 'BLOCKED', 'QUARANTINED', reason);
  await audit(tx, 'inventory.batch.block', 'inventory.batch', id, { batchNo: b.batch_no, reason });
  await emit(tx, 'Batch', id, 'BatchQuarantined', { batchId: id, skuId: b.sku_id });
  return { id, status: 'QUARANTINED' };
}

export async function unblockBatch(tx: Tx, id: string, body: unknown): Promise<{ id: string; status: string }> {
  const reason = reasonOf(body);
  const b = await lockBatch(tx, id);
  if (b.status === 'ACTIVE') return { id, status: 'ACTIVE' };
  if (b.status !== 'QUARANTINED')
    throw new DomainError('INVALID_TRANSITION', `batch ${b.batch_no} is ${b.status}; an expired batch needs an approved expiry extension`);
  const today = await businessToday(tx);
  if (b.expiry_date !== null && b.expiry_date < today)
    throw new DomainError('BATCH_EXPIRED', `batch ${b.batch_no} is past its expiry date; request an expiry extension instead`, { expiryDate: b.expiry_date });
  await record(tx, b, 'UNBLOCKED', 'ACTIVE', reason);
  await audit(tx, 'inventory.batch.unblock', 'inventory.batch', id, { batchNo: b.batch_no, reason });
  return { id, status: 'ACTIVE' };
}

export interface ExtensionView {
  id: string;
  batchId: string;
  batchNo: string;
  skuCode: string;
  oldExpiry: string | null;
  newExpiry: string;
  reason: string;
  documentRef: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}
const XCOLS = `x.id, x.batch_id, b.batch_no, s.code AS sku_code, to_char(x.old_expiry, 'YYYY-MM-DD') AS old_expiry, to_char(x.new_expiry, 'YYYY-MM-DD') AS new_expiry, x.reason, x.document_ref,
               x.status, x.requested_by, x.requested_at, x.decided_by, x.decided_at, x.decision_note`;
const XFROM = `inventory.batch_extension x JOIN inventory.batch b ON b.tenant_id = x.tenant_id AND b.id = x.batch_id JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id`;
const xview = (r: Record<string, any>): ExtensionView => ({
  id: r.id,
  batchId: r.batch_id,
  batchNo: r.batch_no,
  skuCode: r.sku_code,
  oldExpiry: r.old_expiry ?? null,
  newExpiry: r.new_expiry,
  reason: r.reason,
  documentRef: r.document_ref,
  status: r.status,
  requestedBy: r.requested_by,
  requestedAt: (r.requested_at as Date).toISOString(),
  decidedBy: r.decided_by ?? null,
  decidedAt: r.decided_at ? (r.decided_at as Date).toISOString() : null,
  decisionNote: r.decision_note ?? null,
});

export async function requestExtension(tx: Tx, id: string, body: unknown): Promise<ExtensionView> {
  const r = new Reader(body, ['newExpiry', 'reason', 'documentRef']);
  const newExpiry = r.date('newExpiry');
  const reason = r.text('reason', 3, 500);
  const documentRef = r.text('documentRef', 1, 200);
  r.done();
  const b = await lockBatch(tx, id);
  if (b.status === 'CLOSED') throw new DomainError('INVALID_TRANSITION', `batch ${b.batch_no} is closed`);
  const today = await businessToday(tx);
  if (newExpiry! <= today) throw invalid([{ field: 'newExpiry', message: 'must be after today' }]);
  if (b.expiry_date !== null && newExpiry! <= b.expiry_date)
    throw invalid([{ field: 'newExpiry', message: `must be later than the current expiry ${b.expiry_date}` }]);
  const xid = uuidv7();
  await tx.query('SAVEPOINT ext');
  try {
    await tx.query(
      `INSERT INTO inventory.batch_extension (tenant_id, id, batch_id, old_expiry, new_expiry, reason, document_ref, requested_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4::date, $5, $6, $7)`,
      [xid, id, b.expiry_date, newExpiry, reason, documentRef, tx.ctx.actorId],
    );
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT ext');
    if ((e as { code?: string }).code === '23505')
      throw new DomainError('EXTENSION_ALREADY_PENDING', 'an expiry extension for this batch is already waiting for approval');
    throw e;
  }
  await audit(tx, 'inventory.batch.extend.request', 'inventory.batch', id, { batchNo: b.batch_no, newExpiry, documentRef });
  return getExtension(tx, xid);
}

export async function getExtension(tx: Tx, id: string): Promise<ExtensionView> {
  if (!UUID_RE.test(id)) throw notFound('extension request');
  const r = await tx.query(`SELECT ${XCOLS} FROM ${XFROM} WHERE x.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('extension request');
  return xview(r.rows[0]);
}
export async function listExtensions(tx: Tx, status?: string): Promise<ExtensionView[]> {
  if (status !== undefined && !['PENDING', 'APPROVED', 'REJECTED'].includes(status))
    throw invalid([{ field: 'status', message: 'must be PENDING, APPROVED or REJECTED' }]);
  const r = await tx.query(`SELECT ${XCOLS} FROM ${XFROM} WHERE ($1::text IS NULL OR x.status = $1) ORDER BY x.requested_at DESC, x.id DESC LIMIT 200`, [
    status ?? null,
  ]);
  return r.rows.map(xview);
}

export async function decideExtension(tx: Tx, id: string, decision: 'APPROVED' | 'REJECTED', body: unknown): Promise<ExtensionView> {
  const r = new Reader(body, ['note']);
  const note = r.text('note', 3, 500, decision === 'APPROVED');
  r.done();
  if (!UUID_RE.test(id)) throw notFound('extension request');
  const q = await tx.query(`SELECT ${XCOLS} FROM ${XFROM} WHERE x.id = $1 FOR UPDATE OF x`, [id]);
  if (!q.rows[0]) throw notFound('extension request');
  const x = xview(q.rows[0]);
  if (x.status !== 'PENDING') {
    if (x.status === decision && x.decidedBy === tx.ctx.actorId) return x;
    throw new DomainError('INVALID_TRANSITION', `the request is already ${x.status}`);
  }
  if (x.requestedBy === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the requester cannot decide their own expiry extension');
  await tx.query(`UPDATE inventory.batch_extension SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`, [
    id,
    decision,
    tx.ctx.actorId,
    note ?? null,
  ]);
  if (decision === 'APPROVED') {
    const b = await lockBatch(tx, x.batchId);
    // A re-validated batch is sellable again: an expired or blocked batch returns to ACTIVE with the new date.
    await record(tx, b, 'EXTENDED', 'ACTIVE', `expiry extended to ${x.newExpiry}: ${x.reason}`, x.newExpiry);
    await emit(tx, 'Batch', b.id, 'BatchExpiryExtended', { batchId: b.id, skuId: b.sku_id, newExpiry: x.newExpiry });
  }
  await audit(tx, `inventory.batch.extend.${decision === 'APPROVED' ? 'approve' : 'reject'}`, 'inventory.batch', x.batchId, {
    extensionId: id,
    newExpiry: x.newExpiry,
  });
  return getExtension(tx, id);
}

export async function batchHistory(
  tx: Tx,
  id: string,
): Promise<
  {
    eventType: string;
    fromStatus: string;
    toStatus: string;
    oldExpiry: string | null;
    newExpiry: string | null;
    reason: string | null;
    actorId: string | null;
    at: string;
  }[]
> {
  if (!UUID_RE.test(id)) throw notFound('batch');
  const r = await tx.query(
    `SELECT event_type, from_status, to_status, to_char(old_expiry, 'YYYY-MM-DD') AS old_expiry, to_char(new_expiry, 'YYYY-MM-DD') AS new_expiry, reason, actor_id, at
       FROM inventory.batch_event WHERE batch_id = $1 ORDER BY at, id`,
    [id],
  );
  return r.rows.map((e) => ({
    eventType: e.event_type,
    fromStatus: e.from_status,
    toStatus: e.to_status,
    oldExpiry: e.old_expiry ?? null,
    newExpiry: e.new_expiry ?? null,
    reason: e.reason ?? null,
    actorId: e.actor_id ?? null,
    at: (e.at as Date).toISOString(),
  }));
}
