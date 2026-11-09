import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, notFound, staleVersion, today } from './common.ts';
import { getSettings } from './settings.ts';

// UC-212 / 328 the single register of regulatory documents (licence, registration, authorisation, SDS, certificate ...). File storage is an open decision, so a document holds a REFERENCE to the
// scan. Every read from the vault is logged. A daily job (`runExpiryAlerts`) raises one alert per source and lead time; a renewal task has an owner and a due date.

export const DOC_TYPES = ['LICENCE', 'REGISTRATION', 'AUTHORISATION', 'SDS', 'CERTIFICATE', 'REGISTER', 'RETURN', 'INSPECTION', 'OTHER'] as const;

export interface DocumentView {
  id: string;
  docType: string;
  title: string;
  docNumber: string | null;
  branchId: string | null;
  issuingAuthority: string | null;
  validFrom: string | null;
  validTo: string | null;
  fileRef: string | null;
  notes: string | null;
  legalHold: boolean;
  status: 'ACTIVE' | 'ARCHIVED';
  expiry: 'NO_EXPIRY' | 'VALID' | 'EXPIRING' | 'EXPIRED';
  version: number;
}
const COLS = `id::text, doc_type, title, doc_number, branch_id::text, issuing_authority, to_char(valid_from,'YYYY-MM-DD') AS vf, to_char(valid_to,'YYYY-MM-DD') AS vt, file_ref, notes, legal_hold, status, version`;
export function expiryOf(validTo: string | null, onDate: string, lead: number): DocumentView['expiry'] {
  if (!validTo) return 'NO_EXPIRY';
  if (validTo < onDate) return 'EXPIRED';
  const days = Math.round((Date.parse(`${validTo}T00:00:00Z`) - Date.parse(`${onDate}T00:00:00Z`)) / 86_400_000);
  return days <= lead ? 'EXPIRING' : 'VALID';
}
const view = (x: Record<string, unknown>, onDate: string, lead: number): DocumentView => ({
  id: x.id as string,
  docType: x.doc_type as string,
  title: x.title as string,
  docNumber: (x.doc_number as string | null) ?? null,
  branchId: (x.branch_id as string | null) ?? null,
  issuingAuthority: (x.issuing_authority as string | null) ?? null,
  validFrom: (x.vf as string | null) ?? null,
  validTo: (x.vt as string | null) ?? null,
  fileRef: (x.file_ref as string | null) ?? null,
  notes: (x.notes as string | null) ?? null,
  legalHold: x.legal_hold as boolean,
  status: x.status as 'ACTIVE' | 'ARCHIVED',
  expiry: expiryOf((x.vt as string | null) ?? null, onDate, lead),
  version: x.version as number,
});
const leadOf = async (tx: Tx): Promise<number> => Math.max(...(await getSettings(tx)).docAlertDays, 0);

export async function listDocuments(tx: Tx, f: { status?: string; docType?: string; q?: string } = {}): Promise<DocumentView[]> {
  const d = await today(tx);
  const l = await leadOf(tx);
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.document WHERE status = 'ACTIVE' AND ($1::text IS NULL OR doc_type = $1) AND ($2::text IS NULL OR title ILIKE '%' || $2 || '%' OR doc_number ILIKE '%' || $2 || '%')
      ORDER BY valid_to NULLS LAST, title LIMIT 500`,
    [f.docType ?? null, f.q ?? null],
  );
  const all = r.rows.map((x) => view(x, d, l));
  return f.status ? all.filter((x) => x.expiry === f.status!.toUpperCase()) : all;
}
export async function getDocument(tx: Tx, id: string, userId?: string): Promise<DocumentView> {
  assertId(id, 'document');
  const r = await tx.query(`SELECT ${COLS} FROM compliance.document WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('document');
  await tx.query(`INSERT INTO compliance.document_access (tenant_id, id, document_id, user_id, action) VALUES (shared.current_tenant(), $1, $2, $3, 'VIEW')`, [
    uuidv7(),
    id,
    userId ?? null,
  ]);
  return view(r.rows[0], await today(tx), await leadOf(tx));
}
export async function documentAccessLog(tx: Tx, id: string): Promise<{ userId: string | null; action: string; at: string }[]> {
  assertId(id, 'document');
  const r = await tx.query(`SELECT user_id::text, action, at FROM compliance.document_access WHERE document_id = $1 ORDER BY at DESC LIMIT 200`, [id]);
  return r.rows.map((x) => ({ userId: x.user_id ?? null, action: x.action, at: (x.at as Date).toISOString() }));
}

const FIELDS = ['docType', 'title', 'docNumber', 'branchId', 'issuingAuthority', 'validFrom', 'validTo', 'fileRef', 'notes', 'legalHold'] as const;
export async function createDocument(tx: Tx, body: unknown, userId?: string): Promise<DocumentView> {
  const r = new Reader(body, FIELDS);
  const docType = r.oneOf('docType', DOC_TYPES, true);
  const title = r.str('title', { min: 2, max: 200, required: true });
  const num = r.str('docNumber', { max: 80, nullable: true });
  const branch = r.uuid('branchId', { nullable: true });
  const auth = r.str('issuingAuthority', { max: 200, nullable: true });
  const vf = r.date('validFrom', { nullable: true });
  const vt = r.date('validTo', { nullable: true });
  const file = r.str('fileRef', { max: 300, nullable: true });
  const notes = r.str('notes', { max: 1000, nullable: true });
  const hold = r.bool('legalHold');
  if (vf && vt && vt < vf) r.fail('validTo', 'cannot be before the start date');
  r.done();
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.document (tenant_id, id, doc_type, title, doc_number, branch_id, issuing_authority, valid_from, valid_to, file_ref, notes, legal_hold, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, $10, $11, $12)`,
    [id, docType, title, num ?? null, branch ?? null, auth ?? null, vf ?? null, vt ?? null, file ?? null, notes ?? null, hold ?? false, userId ?? null],
  );
  await audit(tx, 'compliance.document.create', 'compliance.document', id, { docType });
  return view((await tx.query(`SELECT ${COLS} FROM compliance.document WHERE id = $1`, [id])).rows[0]!, await today(tx), await leadOf(tx));
}
/** A renewal is a change of validity and file reference; the old values stay in the audit entry (renewal history). */
export async function renewDocument(tx: Tx, id: string, body: unknown, version: number, userId?: string): Promise<DocumentView> {
  assertId(id, 'document');
  const r = new Reader(body, ['validFrom', 'validTo', 'fileRef', 'docNumber']);
  const vf = r.date('validFrom', { nullable: true });
  const vt = r.date('validTo', { required: true });
  const file = r.str('fileRef', { max: 300, nullable: true });
  const num = r.str('docNumber', { max: 80, nullable: true });
  r.done();
  const old = await tx.query(`SELECT to_char(valid_to,'YYYY-MM-DD') AS vt, file_ref, doc_number FROM compliance.document WHERE id = $1`, [id]);
  if (!old.rows[0]) throw notFound('document');
  const u = await tx.query(
    `UPDATE compliance.document SET valid_from = coalesce($3::date, valid_from), valid_to = $4::date, file_ref = coalesce($5, file_ref), doc_number = coalesce($6, doc_number), version = version + 1, updated_at = now()
      WHERE id = $1 AND version = $2 RETURNING id`,
    [id, version, vf ?? null, vt, file ?? null, num ?? null],
  );
  if (!u.rows[0]) throw staleVersion((await tx.query<{ version: number }>(`SELECT version FROM compliance.document WHERE id = $1`, [id])).rows[0]!.version);
  await audit(tx, 'compliance.document.renew', 'compliance.document', id, { before: old.rows[0], validTo: vt, by: userId });
  return view((await tx.query(`SELECT ${COLS} FROM compliance.document WHERE id = $1`, [id])).rows[0]!, await today(tx), await leadOf(tx));
}
export async function archiveDocument(tx: Tx, id: string): Promise<DocumentView> {
  assertId(id, 'document');
  const cur = await tx.query(`SELECT legal_hold FROM compliance.document WHERE id = $1`, [id]);
  if (!cur.rows[0]) throw notFound('document');
  if (cur.rows[0].legal_hold) throw new DomainError('LEGAL_HOLD', 'the document is under legal hold and cannot be archived');
  await tx.query(`UPDATE compliance.document SET status = 'ARCHIVED', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await audit(tx, 'compliance.document.archive', 'compliance.document', id);
  return view((await tx.query(`SELECT ${COLS} FROM compliance.document WHERE id = $1`, [id])).rows[0]!, await today(tx), await leadOf(tx));
}

// ---- alerts ----------------------------------------------------------------------------------------------------------------------------------------
export interface AlertView {
  id: string;
  sourceType: string;
  sourceId: string;
  leadDays: number;
  dueDate: string;
  title: string;
  raisedAt: string;
  acknowledgedAt: string | null;
}
const aview = (x: Record<string, unknown>): AlertView => ({
  id: x.id as string,
  sourceType: x.source_type as string,
  sourceId: x.source_id as string,
  leadDays: x.lead_days as number,
  dueDate: x.d as string,
  title: x.title as string,
  raisedAt: (x.raised_at as Date).toISOString(),
  acknowledgedAt: x.acknowledged_at ? (x.acknowledged_at as Date).toISOString() : null,
});
const ACOLS = `id::text, source_type, source_id::text, lead_days, to_char(due_date,'YYYY-MM-DD') AS d, title, raised_at, acknowledged_at`;
export async function listAlerts(tx: Tx, f: { open?: boolean } = {}): Promise<AlertView[]> {
  const r = await tx.query(
    `SELECT ${ACOLS} FROM compliance.alert WHERE ($1::boolean IS NOT TRUE OR acknowledged_at IS NULL) ORDER BY due_date, raised_at DESC LIMIT 300`,
    [f.open ?? null],
  );
  return r.rows.map(aview);
}
export async function acknowledgeAlert(tx: Tx, id: string, userId?: string): Promise<AlertView> {
  assertId(id, 'alert');
  const u = await tx.query(
    `UPDATE compliance.alert SET acknowledged_at = coalesce(acknowledged_at, now()), acknowledged_by = coalesce(acknowledged_by, $2) WHERE id = $1 RETURNING ${ACOLS}`,
    [id, userId ?? null],
  );
  if (!u.rows[0]) throw notFound('alert');
  return aview(u.rows[0]);
}

/**
 * The daily job: for every source that expires within the longest lead time, raise ONE alert per (source, lead time reached, due date). Re-running the same day adds nothing. A source already past
 * its date gets a lead-0 alert. Sources: documents, product registrations, dealer authorisations and branch licences (M03).
 */
export async function runExpiryAlerts(tx: Tx): Promise<{ raised: number }> {
  const s = await getSettings(tx);
  const d = await today(tx);
  const leads = [...new Set([0, ...s.docAlertDays])].sort((a, b) => a - b);
  const sources = await tx.query(
    `SELECT 'DOCUMENT' AS t, id::text, title, to_char(valid_to,'YYYY-MM-DD') AS due FROM compliance.document WHERE status = 'ACTIVE' AND valid_to IS NOT NULL
     UNION ALL SELECT 'REGISTRATION', r.id::text, 'Registration ' || r.reg_number || ' of ' || k.code, to_char(r.valid_to,'YYYY-MM-DD') FROM compliance.product_registration r JOIN catalogue.sku k ON k.tenant_id = r.tenant_id AND k.id = r.sku_id WHERE NOT r.suspended
     UNION ALL SELECT 'AUTHORISATION', id::text, 'Dealer authorisation ' || document_ref, to_char(valid_to,'YYYY-MM-DD') FROM compliance.dealer_authorisation WHERE status = 'ACTIVE'
     UNION ALL SELECT 'LICENCE', id::text, 'Licence ' || licence_type || ' ' || number, to_char(valid_to,'YYYY-MM-DD') FROM org.licence WHERE status = 'ACTIVE'`,
  );
  let raised = 0;
  for (const x of sources.rows) {
    const days = Math.round((Date.parse(`${x.due}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000);
    // the tightest lead already reached: the smallest lead that is >= days remaining; past due uses 0
    const reached = days < 0 ? 0 : leads.find((l) => l >= days);
    if (reached === undefined) continue;
    const ins = await tx.query(
      `INSERT INTO compliance.alert (tenant_id, id, source_type, source_id, lead_days, due_date, title) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6) ON CONFLICT DO NOTHING RETURNING id`,
      [uuidv7(), x.t, x.id, reached, x.due, days < 0 ? `${x.title} expired on ${x.due}` : `${x.title} expires on ${x.due}`],
    );
    if (ins.rows[0]) {
      raised++;
      await emit(tx, 'compliance.alert', ins.rows[0].id as string, 'LicenceExpiring', { sourceType: x.t, sourceId: x.id, dueDate: x.due, leadDays: reached });
    }
  }
  if (raised) await audit(tx, 'compliance.alerts.run', 'compliance.alert', undefined, { raised });
  return { raised };
}

// ---- renewal tasks ---------------------------------------------------------------------------------------------------------------------------------
export interface TaskView {
  id: string;
  sourceType: string;
  sourceId: string;
  title: string;
  ownerId: string | null;
  dueDate: string;
  status: string;
  doneNote: string | null;
}
const TCOLS = `id::text, source_type, source_id::text, title, owner_id::text, to_char(due_date,'YYYY-MM-DD') AS d, status, done_note`;
const tview = (x: Record<string, unknown>): TaskView => ({
  id: x.id as string,
  sourceType: x.source_type as string,
  sourceId: x.source_id as string,
  title: x.title as string,
  ownerId: (x.owner_id as string | null) ?? null,
  dueDate: x.d as string,
  status: x.status as string,
  doneNote: (x.done_note as string | null) ?? null,
});
export async function listTasks(tx: Tx, status?: string): Promise<TaskView[]> {
  return (
    await tx.query(`SELECT ${TCOLS} FROM compliance.renewal_task WHERE ($1::text IS NULL OR status = $1) ORDER BY due_date LIMIT 300`, [status ?? null])
  ).rows.map(tview);
}
export async function createTask(tx: Tx, body: unknown, userId?: string): Promise<TaskView> {
  const r = new Reader(body, ['sourceType', 'sourceId', 'title', 'ownerId', 'dueDate']);
  const st = r.oneOf('sourceType', ['LICENCE', 'REGISTRATION', 'AUTHORISATION', 'DOCUMENT'] as const, true);
  const sid = r.uuid('sourceId', { required: true });
  const title = r.str('title', { min: 2, max: 200, required: true });
  const owner = r.uuid('ownerId', { nullable: true });
  const due = r.date('dueDate', { required: true });
  r.done();
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.renewal_task (tenant_id, id, source_type, source_id, title, owner_id, due_date, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7)`,
    [id, st, sid, title, owner ?? null, due, userId ?? null],
  );
  await audit(tx, 'compliance.task.create', 'compliance.renewal_task', id, { sourceType: st });
  return tview((await tx.query(`SELECT ${TCOLS} FROM compliance.renewal_task WHERE id = $1`, [id])).rows[0]!);
}
export async function completeTask(tx: Tx, id: string, body: unknown): Promise<TaskView> {
  assertId(id, 'task');
  const r = new Reader(body, ['note']);
  const note = r.str('note', { max: 300, nullable: true });
  r.done();
  const u = await tx.query(
    `UPDATE compliance.renewal_task SET status = 'DONE', done_at = now(), done_note = $2 WHERE id = $1 AND status = 'OPEN' RETURNING ${TCOLS}`,
    [id, note ?? null],
  );
  if (!u.rows[0]) throw new DomainError('INVALID_STATE', 'only an open task can be completed');
  await audit(tx, 'compliance.task.done', 'compliance.renewal_task', id);
  return tview(u.rows[0]);
}
