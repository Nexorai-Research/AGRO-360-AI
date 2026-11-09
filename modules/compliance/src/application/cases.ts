import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, fieldError, nextNo, notFound, staleVersion } from './common.ts';

// UC-325 product complaint and incident cases: log, triage, escalate, decide, close. High severity escalates by itself; the third open case on one batch raises an ALERT event on the new case.
// Every step is an immutable case event (who, when, what), including customer and supplier contact.

export const CASE_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const REPEAT_THRESHOLD = 3;
export interface CaseView {
  id: string;
  caseNo: string;
  kind: 'COMPLAINT' | 'INCIDENT';
  skuId: string | null;
  batchId: string | null;
  customerId: string | null;
  supplierId: string | null;
  description: string;
  severity: (typeof CASE_SEVERITIES)[number];
  status: 'OPEN' | 'TRIAGED' | 'ESCALATED' | 'CLOSED';
  decision: string | null;
  outcome: string | null;
  recallId: string | null;
  evidenceRef: string | null;
  openedAt: string;
  closedAt: string | null;
  version: number;
  events?: { kind: string; note: string | null; at: string; actorId: string | null }[];
}
const COLS = `id::text, case_no, kind, sku_id::text, batch_id::text, customer_id::text, supplier_id::text, description, severity, status, decision, outcome, recall_id::text, evidence_ref, opened_at, closed_at, version`;
const view = (x: Record<string, unknown>): CaseView => ({
  id: x.id as string,
  caseNo: x.case_no as string,
  kind: x.kind as CaseView['kind'],
  skuId: (x.sku_id as string | null) ?? null,
  batchId: (x.batch_id as string | null) ?? null,
  customerId: (x.customer_id as string | null) ?? null,
  supplierId: (x.supplier_id as string | null) ?? null,
  description: x.description as string,
  severity: x.severity as CaseView['severity'],
  status: x.status as CaseView['status'],
  decision: (x.decision as string | null) ?? null,
  outcome: (x.outcome as string | null) ?? null,
  recallId: (x.recall_id as string | null) ?? null,
  evidenceRef: (x.evidence_ref as string | null) ?? null,
  openedAt: (x.opened_at as Date).toISOString(),
  closedAt: x.closed_at ? (x.closed_at as Date).toISOString() : null,
  version: x.version as number,
});
async function event(tx: Tx, caseId: string, kind: string, note: string | null): Promise<void> {
  await tx.query(`INSERT INTO compliance.case_event (tenant_id, id, case_id, kind, note, actor_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    uuidv7(),
    caseId,
    kind,
    note,
    tx.ctx.actorId,
  ]);
}
export async function listCases(
  tx: Tx,
  f: { status?: string; batchId?: string; skuId?: string; supplierId?: string; kind?: string } = {},
): Promise<CaseView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.product_case WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR batch_id = $2) AND ($3::uuid IS NULL OR sku_id = $3)
        AND ($4::uuid IS NULL OR supplier_id = $4) AND ($5::text IS NULL OR kind = $5) ORDER BY opened_at DESC LIMIT 300`,
    [f.status ?? null, f.batchId ?? null, f.skuId ?? null, f.supplierId ?? null, f.kind ?? null],
  );
  return r.rows.map(view);
}
export async function getCase(tx: Tx, id: string): Promise<CaseView> {
  assertId(id, 'case');
  const r = await tx.query(`SELECT ${COLS} FROM compliance.product_case WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('case');
  const ev = await tx.query(`SELECT kind, note, at, actor_id::text FROM compliance.case_event WHERE case_id = $1 ORDER BY at, id`, [id]);
  return {
    ...view(r.rows[0]),
    events: ev.rows.map((e) => ({ kind: e.kind, note: e.note ?? null, at: (e.at as Date).toISOString(), actorId: e.actor_id ?? null })),
  };
}
export async function openCase(tx: Tx, body: unknown, userId?: string): Promise<CaseView> {
  const r = new Reader(body, ['kind', 'skuId', 'batchId', 'customerId', 'supplierId', 'description', 'severity', 'evidenceRef']);
  const kind = r.oneOf('kind', ['COMPLAINT', 'INCIDENT'] as const, true);
  const skuId = r.uuid('skuId', { nullable: true });
  const batchId = r.uuid('batchId', { nullable: true });
  const customerId = r.uuid('customerId', { nullable: true });
  const supplierId = r.uuid('supplierId', { nullable: true });
  const description = r.str('description', { min: 3, max: 2000, required: true });
  const severity = r.oneOf('severity', CASE_SEVERITIES) ?? 'LOW';
  const evidenceRef = r.str('evidenceRef', { min: 1, max: 300, nullable: true });
  if (!skuId && !batchId) r.fail('skuId', 'name the product or the batch');
  r.done();
  let sku = skuId ?? null;
  if (batchId) {
    const b = await tx.query<{ sku_id: string }>(`SELECT sku_id::text FROM inventory.batch WHERE id = $1`, [batchId]);
    if (!b.rows[0]) throw fieldError('batchId', 'batch not found');
    if (sku && b.rows[0].sku_id !== sku) throw fieldError('batchId', 'the batch belongs to another product');
    sku = b.rows[0].sku_id;
  }
  const id = uuidv7();
  const no = await nextNo(tx, 'CASE', 'PC');
  const status = severity === 'HIGH' || severity === 'CRITICAL' ? 'ESCALATED' : 'OPEN';
  await tx.query(
    `INSERT INTO compliance.product_case (tenant_id, id, case_no, kind, sku_id, batch_id, customer_id, supplier_id, description, severity, status, evidence_ref, opened_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [id, no, kind, sku, batchId ?? null, customerId ?? null, supplierId ?? null, description, severity, status, evidenceRef ?? null, userId ?? null],
  );
  await event(tx, id, 'OPENED', `${kind} logged, severity ${severity}`);
  if (status === 'ESCALATED') {
    await event(tx, id, 'ESCALATE', `escalated automatically: severity ${severity}`);
    await emit(tx, 'compliance.product_case', id, 'ProductCaseEscalated', { caseId: id, severity });
  }
  if (batchId) {
    const n = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM compliance.product_case WHERE batch_id = $1 AND status <> 'CLOSED'`, [batchId]))
      .rows[0]!.n;
    if (n >= REPEAT_THRESHOLD) {
      await event(tx, id, 'ALERT', `${n} open cases on this batch: consider quarantine or a recall`);
      await emit(tx, 'compliance.product_case', id, 'RepeatedBatchIncident', { batchId, openCases: n });
    }
  }
  await audit(tx, 'compliance.case.open', 'compliance.product_case', id, { caseNo: no, kind, severity });
  return getCase(tx, id);
}
async function lock(tx: Tx, id: string, version: number): Promise<void> {
  assertId(id, 'case');
  const r = await tx.query(`SELECT status, version FROM compliance.product_case WHERE id = $1 FOR UPDATE`, [id]);
  if (!r.rows[0]) throw notFound('case');
  if (r.rows[0].version !== version) throw staleVersion(r.rows[0].version);
  if (r.rows[0].status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the case is closed');
}
export async function triageCase(tx: Tx, id: string, body: unknown, version: number): Promise<CaseView> {
  const r = new Reader(body, ['severity', 'note']);
  const severity = r.oneOf('severity', CASE_SEVERITIES, true);
  const note = r.str('note', { min: 2, max: 1000, nullable: true });
  r.done();
  await lock(tx, id, version);
  const status = severity === 'HIGH' || severity === 'CRITICAL' ? 'ESCALATED' : 'TRIAGED';
  await tx.query(`UPDATE compliance.product_case SET severity = $2, status = $3, version = version + 1 WHERE id = $1`, [id, severity, status]);
  await event(tx, id, 'TRIAGE', `severity ${severity}${note ? `: ${note}` : ''}`);
  if (status === 'ESCALATED') await emit(tx, 'compliance.product_case', id, 'ProductCaseEscalated', { caseId: id, severity });
  return getCase(tx, id);
}
export async function escalateCase(tx: Tx, id: string, body: unknown, version: number): Promise<CaseView> {
  const r = new Reader(body, ['note']);
  const note = r.str('note', { min: 2, max: 1000, required: true });
  r.done();
  await lock(tx, id, version);
  await tx.query(`UPDATE compliance.product_case SET status = 'ESCALATED', version = version + 1 WHERE id = $1`, [id]);
  await event(tx, id, 'ESCALATE', note!);
  await emit(tx, 'compliance.product_case', id, 'ProductCaseEscalated', { caseId: id });
  return getCase(tx, id);
}
/** Log a contact or a note (supplier / customer communication is kept as an event). */
export async function addCaseNote(tx: Tx, id: string, body: unknown): Promise<CaseView> {
  const r = new Reader(body, ['kind', 'note']);
  const kind = r.oneOf('kind', ['SUPPLIER_CONTACT', 'CUSTOMER_CONTACT', 'NOTE'] as const, true);
  const note = r.str('note', { min: 2, max: 1000, required: true });
  r.done();
  assertId(id, 'case');
  if (!(await tx.query(`SELECT 1 FROM compliance.product_case WHERE id = $1`, [id])).rows[0]) throw notFound('case');
  await event(tx, id, kind!, note!);
  return getCase(tx, id);
}
export async function decideCase(tx: Tx, id: string, body: unknown, version: number): Promise<CaseView> {
  const r = new Reader(body, ['decision', 'note', 'recallId']);
  const decision = r.oneOf('decision', ['REPLACE', 'REFUND', 'RECALL', 'NO_ACTION'] as const, true);
  const note = r.str('note', { min: 2, max: 1000, nullable: true });
  const recallId = r.uuid('recallId', { nullable: true });
  if (decision === 'RECALL' && !recallId) r.fail('recallId', 'name the recall the case is linked to');
  r.done();
  await lock(tx, id, version);
  if (recallId && !(await tx.query(`SELECT 1 FROM compliance.recall_case WHERE id = $1`, [recallId])).rows[0]) throw fieldError('recallId', 'recall not found');
  await tx.query(`UPDATE compliance.product_case SET decision = $2, recall_id = coalesce($3, recall_id), version = version + 1 WHERE id = $1`, [
    id,
    decision,
    recallId ?? null,
  ]);
  await event(tx, id, 'DECISION', `${decision}${note ? `: ${note}` : ''}`);
  return getCase(tx, id);
}
export async function closeCase(tx: Tx, id: string, body: unknown, version: number): Promise<CaseView> {
  const r = new Reader(body, ['outcome']);
  const outcome = r.str('outcome', { min: 3, max: 1000, required: true });
  r.done();
  await lock(tx, id, version);
  await tx.query(`UPDATE compliance.product_case SET status = 'CLOSED', outcome = $2, closed_at = now(), version = version + 1 WHERE id = $1`, [id, outcome]);
  await event(tx, id, 'CLOSED', outcome!);
  await audit(tx, 'compliance.case.close', 'compliance.product_case', id);
  return getCase(tx, id);
}
/** Statistics by supplier, product and batch (the most frequent first). */
export async function caseStats(tx: Tx): Promise<{ bySupplier: unknown[]; bySku: unknown[]; byBatch: unknown[] }> {
  const q = async (col: string, join: string, label: string): Promise<unknown[]> =>
    (
      await tx.query(
        `SELECT c.${col}::text AS id, ${label} AS label, count(*)::int AS total, count(*) FILTER (WHERE c.status <> 'CLOSED')::int AS open FROM compliance.product_case c ${join} WHERE c.${col} IS NOT NULL GROUP BY c.${col}, ${label} ORDER BY total DESC LIMIT 20`,
      )
    ).rows;
  return {
    bySupplier: await q('supplier_id', `LEFT JOIN procurement.supplier s ON s.tenant_id = c.tenant_id AND s.id = c.supplier_id`, `coalesce(s.name, '')`),
    bySku: await q('sku_id', `LEFT JOIN catalogue.sku k ON k.tenant_id = c.tenant_id AND k.id = c.sku_id`, `coalesce(k.code || ' ' || k.name, '')`),
    byBatch: await q('batch_id', `LEFT JOIN inventory.batch b ON b.tenant_id = c.tenant_id AND b.id = c.batch_id`, `coalesce(b.batch_no, '')`),
  };
}
