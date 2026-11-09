import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { blockBatch, unblockBatch } from '#inventory';
import { assertId, audit, emit, nextNo, notFound } from './common.ts';

// UC-327 contamination and quarantine handling. M05 owns the batch status (UC-078): a quarantined batch is never issued, so no quarantined unit can be sold. M11 keeps the CASE: the reason code,
// who asked, the investigation, and how it ended. Release needs a DIFFERENT person (compliance approval); a return or a destruction records the method, the witness and the evidence, and a
// destruction asks the caller's write-off callback to post the stock write-off (the API layer owns that composition).

export const REASON_CODES = ['CONTAMINATION', 'SUSPECT', 'RECALL', 'AUTHENTICITY', 'SAMPLE_FAIL', 'RESTRICTED_INGREDIENT', 'OTHER'] as const;
export type ReasonCode = (typeof REASON_CODES)[number];
export interface QuarantineView {
  id: string;
  caseNo: string;
  skuId: string;
  batchId: string;
  batchNo: string;
  reasonCode: ReasonCode;
  reason: string;
  status: 'QUARANTINED' | 'RELEASED' | 'RETURNED' | 'DESTROYED';
  requestedBy: string | null;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  disposalMethod: string | null;
  witness: string | null;
  evidenceRef: string | null;
  writeoffId: string | null;
  version: number;
}
const Q = `SELECT q.id::text, q.case_no, q.sku_id::text, q.batch_id::text, b.batch_no, q.reason_code, q.reason, q.status, q.requested_by::text, q.requested_at, q.decided_by::text, q.decided_at,
       q.decision_note, q.disposal_method, q.witness, q.evidence_ref, q.writeoff_id::text, q.version FROM compliance.quarantine_case q JOIN inventory.batch b ON b.tenant_id = q.tenant_id AND b.id = q.batch_id`;
const view = (x: Record<string, unknown>): QuarantineView => ({
  id: x.id as string,
  caseNo: x.case_no as string,
  skuId: x.sku_id as string,
  batchId: x.batch_id as string,
  batchNo: x.batch_no as string,
  reasonCode: x.reason_code as ReasonCode,
  reason: x.reason as string,
  status: x.status as QuarantineView['status'],
  requestedBy: (x.requested_by as string | null) ?? null,
  requestedAt: (x.requested_at as Date).toISOString(),
  decidedBy: (x.decided_by as string | null) ?? null,
  decidedAt: x.decided_at ? (x.decided_at as Date).toISOString() : null,
  decisionNote: (x.decision_note as string | null) ?? null,
  disposalMethod: (x.disposal_method as string | null) ?? null,
  witness: (x.witness as string | null) ?? null,
  evidenceRef: (x.evidence_ref as string | null) ?? null,
  writeoffId: (x.writeoff_id as string | null) ?? null,
  version: x.version as number,
});
export async function listQuarantine(tx: Tx, f: { status?: string; batchId?: string } = {}): Promise<QuarantineView[]> {
  const r = await tx.query(`${Q} WHERE ($1::text IS NULL OR q.status = $1) AND ($2::uuid IS NULL OR q.batch_id = $2) ORDER BY q.requested_at DESC LIMIT 300`, [
    f.status ?? null,
    f.batchId ?? null,
  ]);
  return r.rows.map(view);
}
export async function getQuarantine(tx: Tx, id: string): Promise<QuarantineView> {
  assertId(id, 'quarantine case');
  const r = await tx.query(`${Q} WHERE q.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('quarantine case');
  return view(r.rows[0]);
}

/** Flag a batch as contaminated or suspect: the batch is blocked in M05 at once and a case is opened. Repeating it for a batch already in quarantine returns the open case. */
export async function openQuarantine(tx: Tx, body: unknown, link?: { sourceType?: string; sourceId?: string }, userId?: string): Promise<QuarantineView> {
  const r = new Reader(body, ['batchId', 'reasonCode', 'reason']);
  const batchId = r.uuid('batchId', { required: true });
  const reasonCode = r.oneOf('reasonCode', REASON_CODES, true);
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  r.done();
  const b = await tx.query<{ sku_id: string }>(`SELECT sku_id::text FROM inventory.batch WHERE id = $1`, [batchId]);
  if (!b.rows[0]) throw notFound('batch');
  const open = await tx.query(`SELECT id::text FROM compliance.quarantine_case WHERE batch_id = $1 AND status = 'QUARANTINED'`, [batchId]);
  if (open.rows[0]) return getQuarantine(tx, open.rows[0].id);
  await blockBatch(tx, batchId!, { reason: `${reasonCode}: ${reason}`.slice(0, 500) });
  const id = uuidv7();
  const no = await nextNo(tx, 'QUARANTINE', 'QC');
  await tx.query(
    `INSERT INTO compliance.quarantine_case (tenant_id, id, case_no, sku_id, batch_id, reason_code, reason, source_type, source_id, requested_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, no, b.rows[0].sku_id, batchId, reasonCode, reason, link?.sourceType ?? null, link?.sourceId ?? null, userId ?? null],
  );
  await audit(tx, 'compliance.quarantine.open', 'compliance.quarantine_case', id, { caseNo: no, reasonCode });
  await emit(tx, 'compliance.quarantine_case', id, 'BatchQuarantinedForCompliance', { caseId: id, batchId, reasonCode });
  return getQuarantine(tx, id);
}
async function lock(tx: Tx, id: string): Promise<{ batch_id: string; sku_id: string; status: string; requested_by: string | null; version: number }> {
  assertId(id, 'quarantine case');
  const r = await tx.query(
    `SELECT batch_id::text, sku_id::text, status, requested_by::text, version FROM compliance.quarantine_case WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!r.rows[0]) throw notFound('quarantine case');
  return r.rows[0] as { batch_id: string; sku_id: string; status: string; requested_by: string | null; version: number };
}
/** Release needs compliance approval from someone other than the person who requested the quarantine (service and database). */
export async function releaseQuarantine(tx: Tx, id: string, body: unknown, userId?: string): Promise<QuarantineView> {
  const r = new Reader(body, ['note']);
  const note = r.str('note', { min: 3, max: 500, required: true });
  r.done();
  const c = await lock(tx, id);
  if (c.status !== 'QUARANTINED') throw new DomainError('INVALID_STATE', `the case is already ${c.status.toLowerCase()}`);
  if (userId && c.requested_by === userId)
    throw new DomainError('MAKER_CHECKER', 'release must be approved by someone other than the person who quarantined the batch');
  await unblockBatch(tx, c.batch_id, { reason: `released: ${note}` });
  await tx.query(
    `UPDATE compliance.quarantine_case SET status = 'RELEASED', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`,
    [id, userId ?? null, note],
  );
  await audit(tx, 'compliance.quarantine.release', 'compliance.quarantine_case', id);
  return getQuarantine(tx, id);
}
export type WriteOffFn = (a: { batchId: string; skuId: string; caseNo: string; method: string }) => Promise<string | null>;
/** Return to the supplier or destroy. A destruction records the method and the witness and calls the write-off (it posts the stock write-off); the batch stays blocked. */
export async function disposeQuarantine(tx: Tx, id: string, body: unknown, writeOff?: WriteOffFn, userId?: string): Promise<QuarantineView> {
  const r = new Reader(body, ['action', 'method', 'witness', 'evidenceRef', 'note']);
  const action = r.oneOf('action', ['RETURN', 'DESTROY'] as const, true);
  const method = r.str('method', { min: 2, max: 200, required: true });
  const witness = r.str('witness', { min: 2, max: 120, required: action === 'DESTROY' });
  const evidenceRef = r.str('evidenceRef', { min: 1, max: 300, nullable: true });
  const note = r.str('note', { min: 3, max: 500, nullable: true });
  r.done();
  const c = await lock(tx, id);
  if (c.status !== 'QUARANTINED') throw new DomainError('INVALID_STATE', `the case is already ${c.status.toLowerCase()}`);
  const no = (await tx.query<{ case_no: string }>(`SELECT case_no FROM compliance.quarantine_case WHERE id = $1`, [id])).rows[0]!.case_no;
  let writeoffId: string | null = null;
  if (action === 'DESTROY' && writeOff) writeoffId = await writeOff({ batchId: c.batch_id, skuId: c.sku_id, caseNo: no, method: method! });
  await tx.query(
    `UPDATE compliance.quarantine_case SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, disposal_method = $5, witness = $6, evidence_ref = $7, writeoff_id = $8, version = version + 1 WHERE id = $1`,
    [id, action === 'RETURN' ? 'RETURNED' : 'DESTROYED', userId ?? null, note ?? null, method, witness ?? null, evidenceRef ?? null, writeoffId],
  );
  await audit(tx, `compliance.quarantine.${action!.toLowerCase()}`, 'compliance.quarantine_case', id, { method, writeoffId });
  return getQuarantine(tx, id);
}
