import { DomainError, UUID_RE, requestHash, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { validationError } from '../domain/identity.ts';

// UC-034 approval requests with maker-checker (INV-07, AB-04). An over-limit action is stored PENDING and must not be treated as done. The approval binds to the
// exact payload (hash): if the business object changes, the approval no longer matches and must be requested again. The database also forbids requester == decider.

export interface ApprovalView {
  id: string;
  kind: string;
  referenceType: string;
  referenceId: string;
  requestedValue: string;
  limitValue: string;
  reason: string;
  requesterId: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  payloadHash: string;
  createdAt: string;
}
const view = (r: Record<string, unknown>): ApprovalView => ({
  id: r.id as string,
  kind: r.kind as string,
  referenceType: r.reference_type as string,
  referenceId: r.reference_id as string,
  requestedValue: r.requested_value as string,
  limitValue: r.limit_value as string,
  reason: r.reason as string,
  requesterId: r.requester_id as string,
  status: r.status as ApprovalView['status'],
  decidedBy: (r.decided_by as string | null) ?? null,
  decidedAt: r.decided_at ? (r.decided_at as Date).toISOString() : null,
  decisionNote: (r.decision_note as string | null) ?? null,
  payloadHash: r.payload_hash as string,
  createdAt: (r.created_at as Date).toISOString(),
});
const COLS = `id, kind, reference_type, reference_id, requested_value::text, limit_value::text, reason, requester_id, status, decided_by, decided_at, decision_note, payload_hash, created_at`;
const DEC_RE = /^\d{1,15}(\.\d{1,4})?$/;

export interface ApprovalRequestInput {
  kind: string;
  referenceType: string;
  referenceId: string;
  /** The exact business payload being approved; only its hash is stored. */
  payload: unknown;
  requestedValue: string;
  limitValue: string;
  reason: string;
}

/** Called by a domain service (sales, purchase, inventory, credit) when an action exceeds the actor's limit. */
export async function requestApproval(tx: Tx, input: ApprovalRequestInput): Promise<ApprovalView> {
  const actor = tx.ctx.actorId;
  if (!actor) throw new DomainError('FORBIDDEN', 'an approval request needs an identified requester');
  if (!UUID_RE.test(input.referenceId) || !DEC_RE.test(input.requestedValue) || !DEC_RE.test(input.limitValue))
    throw validationError([{ field: 'approval', message: 'invalid reference or amounts' }]);
  const id = uuidv7();
  await tx.query('SAVEPOINT appr');
  try {
    await tx.query(
      `INSERT INTO identity.approval_request (tenant_id, id, kind, reference_type, reference_id, payload_hash, requested_value, limit_value, reason, requester_id)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8, $9)`,
      [id, input.kind, input.referenceType, input.referenceId, requestHash(input.payload), input.requestedValue, input.limitValue, input.reason, actor],
    );
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT appr');
    if ((e as { code?: string }).code === '23505') throw new DomainError('APPROVAL_ALREADY_PENDING', 'an approval for this item is already pending');
    throw e;
  }
  await writeAudit(tx, {
    action: 'identity.approval.request',
    targetType: 'identity.approval',
    targetId: id,
    detail: { kind: input.kind, referenceId: input.referenceId },
  });
  await writeOutbox(tx, { aggregateType: 'Approval', aggregateId: id, eventType: 'ApprovalRequested', payload: { approvalId: id, kind: input.kind } });
  return getApproval(tx, id);
}

export async function getApproval(tx: Tx, id: string): Promise<ApprovalView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'approval not found');
  const r = await tx.query(`SELECT ${COLS} FROM identity.approval_request WHERE id = $1`, [id]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'approval not found');
  return view(r.rows[0]);
}

export async function listApprovals(tx: Tx, status?: string): Promise<ApprovalView[]> {
  if (status !== undefined && !['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(status))
    throw validationError([{ field: 'status', message: 'is not a valid status' }]);
  const r = await tx.query(
    `SELECT ${COLS} FROM identity.approval_request ${status ? 'WHERE status = $1' : ''} ORDER BY created_at DESC, id DESC LIMIT 200`,
    status ? [status] : [],
  );
  return r.rows.map(view);
}

/**
 * Decides a pending request. The decider must hold identity.approval.review (checked by the caller via `actor`), can never be the requester, and must
 * present the payload hash it reviewed (so a changed transaction cannot ride on an old approval). Repeating the same decision is an idempotent no-op;
 * a different decision on a closed request is an INVALID_TRANSITION.
 */
export async function decideApproval(
  tx: Tx,
  actor: ReadonlySet<string>,
  id: string,
  decision: 'APPROVED' | 'REJECTED',
  p: { expectedPayloadHash: string; note?: string },
): Promise<{ approval: ApprovalView; replayed: boolean }> {
  if (!actor.has('identity.approval.review')) throw new DomainError('FORBIDDEN', 'not permitted');
  const decider = tx.ctx.actorId;
  if (!decider) throw new DomainError('FORBIDDEN', 'a decision needs an identified approver');
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'approval not found');
  const locked = await tx.query(`SELECT ${COLS} FROM identity.approval_request WHERE id = $1 FOR UPDATE`, [id]);
  if (!locked.rows[0]) throw new DomainError('NOT_FOUND', 'approval not found');
  const cur = view(locked.rows[0]);
  if (cur.requesterId === decider) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the requester cannot decide their own request');
  if (cur.status !== 'PENDING') {
    if (cur.status === decision && cur.decidedBy === decider) return { approval: cur, replayed: true };
    throw new DomainError('INVALID_TRANSITION', `approval is already ${cur.status}`);
  }
  if (cur.payloadHash !== p.expectedPayloadHash) throw new DomainError('APPROVAL_STALE', 'the request no longer matches what you reviewed');
  const note = p.note?.trim() ?? null;
  if (note !== null && note.length > 500) throw validationError([{ field: 'note', message: 'at most 500 characters' }]);
  await tx.query(`UPDATE identity.approval_request SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`, [
    id,
    decision,
    decider,
    note,
  ]);
  await writeAudit(tx, {
    action: `identity.approval.${decision === 'APPROVED' ? 'approve' : 'reject'}`,
    targetType: 'identity.approval',
    targetId: id,
    detail: { kind: cur.kind, referenceId: cur.referenceId },
  });
  await writeOutbox(tx, {
    aggregateType: 'Approval',
    aggregateId: id,
    eventType: 'ApprovalDecided',
    payload: { approvalId: id, kind: cur.kind, referenceId: cur.referenceId, status: decision },
  });
  return { approval: await getApproval(tx, id), replayed: false };
}
