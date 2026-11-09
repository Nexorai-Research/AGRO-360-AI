import { Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, fieldError, nextNo, notFound, staleVersion, today } from './common.ts';

// UC-333 agricultural safety incidents. Health data is minimised on purpose: a COUNT of people affected and a short summary, never names or medical details. Reading is restricted to a separate
// permission (compliance.incident.view, checked by the API) and every read is audited. Severity HIGH or CRITICAL sets "recall considered" and tells the internal owners; whether a statutory report
// is due is decided by a person from the register of legal duties (D3101) and recorded here, not assumed.

export const INCIDENT_TYPES = ['EXPOSURE', 'POISONING', 'SPILL', 'FIRE', 'CROP_DAMAGE', 'ANIMAL_HARM', 'STORAGE', 'OTHER'] as const;
export const INCIDENT_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export interface IncidentView {
  id: string;
  incidentNo: string;
  type: (typeof INCIDENT_TYPES)[number];
  severity: (typeof INCIDENT_SEVERITIES)[number];
  skuId: string | null;
  batchId: string | null;
  location: string | null;
  occurredOn: string;
  peopleAffected: number;
  summary: string;
  firstResponse: string | null;
  status: 'OPEN' | 'REPORTED' | 'FOLLOW_UP' | 'CLOSED';
  externalReportRequired: boolean;
  externalReportRef: string | null;
  recallConsidered: boolean;
  reportedAt: string;
  closedAt: string | null;
  version: number;
  followUps?: { id: string; note: string; ownerId: string | null; dueDate: string | null; done: boolean }[];
}
const COLS = `id::text, incident_no, incident_type, severity, sku_id::text, batch_id::text, location, to_char(occurred_on,'YYYY-MM-DD') AS d, people_affected, summary, first_response, status,
  external_report_required, external_report_ref, recall_considered, reported_at, closed_at, version`;
const view = (x: Record<string, unknown>): IncidentView => ({
  id: x.id as string,
  incidentNo: x.incident_no as string,
  type: x.incident_type as IncidentView['type'],
  severity: x.severity as IncidentView['severity'],
  skuId: (x.sku_id as string | null) ?? null,
  batchId: (x.batch_id as string | null) ?? null,
  location: (x.location as string | null) ?? null,
  occurredOn: x.d as string,
  peopleAffected: x.people_affected as number,
  summary: x.summary as string,
  firstResponse: (x.first_response as string | null) ?? null,
  status: x.status as IncidentView['status'],
  externalReportRequired: x.external_report_required as boolean,
  externalReportRef: (x.external_report_ref as string | null) ?? null,
  recallConsidered: x.recall_considered as boolean,
  reportedAt: (x.reported_at as Date).toISOString(),
  closedAt: x.closed_at ? (x.closed_at as Date).toISOString() : null,
  version: x.version as number,
});
export async function reportIncident(tx: Tx, body: unknown, userId?: string): Promise<IncidentView> {
  const r = new Reader(body, [
    'type',
    'severity',
    'skuId',
    'batchId',
    'location',
    'occurredOn',
    'peopleAffected',
    'summary',
    'firstResponse',
    'externalReportRequired',
  ]);
  const type = r.oneOf('type', INCIDENT_TYPES, true);
  const severity = r.oneOf('severity', INCIDENT_SEVERITIES, true);
  const skuId = r.uuid('skuId', { nullable: true });
  const batchId = r.uuid('batchId', { nullable: true });
  const location = r.str('location', { min: 1, max: 200, nullable: true });
  const occurredOn = r.date('occurredOn') ?? (await today(tx));
  const people = r.int('peopleAffected', 0, 100000) ?? 0;
  const summary = r.str('summary', { min: 3, max: 1000, required: true });
  const firstResponse = r.str('firstResponse', { min: 1, max: 1000, nullable: true });
  const ext = r.bool('externalReportRequired') ?? false;
  r.done();
  if (occurredOn > (await today(tx))) throw fieldError('occurredOn', 'cannot be in the future');
  if (skuId && !(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [skuId])).rows[0]) throw fieldError('skuId', 'product not found');
  if (batchId && !(await tx.query(`SELECT 1 FROM inventory.batch WHERE id = $1`, [batchId])).rows[0]) throw fieldError('batchId', 'batch not found');
  const serious = severity === 'HIGH' || severity === 'CRITICAL';
  const id = uuidv7();
  const no = await nextNo(tx, 'INCIDENT', 'INC');
  await tx.query(
    `INSERT INTO compliance.safety_incident (tenant_id, id, incident_no, incident_type, severity, sku_id, batch_id, location, occurred_on, people_affected, summary, first_response, external_report_required, recall_considered, reported_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13, $14)`,
    [
      id,
      no,
      type,
      severity,
      skuId ?? null,
      batchId ?? null,
      location ?? null,
      occurredOn,
      people,
      summary,
      firstResponse ?? null,
      ext,
      serious,
      userId ?? null,
    ],
  );
  await audit(tx, 'compliance.incident.report', 'compliance.safety_incident', id, { incidentNo: no, severity });
  await emit(tx, 'compliance.safety_incident', id, 'SafetyIncidentReported', { incidentId: id, severity, recallConsidered: serious });
  return getIncident(tx, id, false);
}
export async function listIncidents(tx: Tx, f: { status?: string; severity?: string } = {}): Promise<IncidentView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.safety_incident WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR severity = $2) ORDER BY reported_at DESC LIMIT 300`,
    [f.status ?? null, f.severity ?? null],
  );
  await audit(tx, 'compliance.incident.list', 'compliance.safety_incident', undefined, { count: r.rows.length });
  return r.rows.map(view);
}
export async function getIncident(tx: Tx, id: string, logRead = true): Promise<IncidentView> {
  assertId(id, 'incident');
  const r = await tx.query(`SELECT ${COLS} FROM compliance.safety_incident WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('incident');
  const fu = await tx.query(
    `SELECT id::text, note, owner_id::text, to_char(due_date,'YYYY-MM-DD') AS d, done FROM compliance.incident_followup WHERE incident_id = $1 ORDER BY created_at`,
    [id],
  );
  if (logRead) await audit(tx, 'compliance.incident.read', 'compliance.safety_incident', id);
  return { ...view(r.rows[0]), followUps: fu.rows.map((x) => ({ id: x.id, note: x.note, ownerId: x.owner_id ?? null, dueDate: x.d ?? null, done: x.done })) };
}
export async function addFollowUp(tx: Tx, id: string, body: unknown, userId?: string): Promise<IncidentView> {
  const r = new Reader(body, ['note', 'ownerId', 'dueDate']);
  const note = r.str('note', { min: 2, max: 500, required: true });
  const ownerId = r.uuid('ownerId', { nullable: true });
  const dueDate = r.date('dueDate', { nullable: true });
  r.done();
  assertId(id, 'incident');
  const u = await tx.query(
    `UPDATE compliance.safety_incident SET status = CASE WHEN status IN ('OPEN','REPORTED') THEN 'FOLLOW_UP' ELSE status END WHERE id = $1 AND status <> 'CLOSED' RETURNING id`,
    [id],
  );
  if (!u.rows[0]) throw notFound('open incident');
  await tx.query(
    `INSERT INTO compliance.incident_followup (tenant_id, id, incident_id, note, owner_id, due_date, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6)`,
    [uuidv7(), id, note, ownerId ?? null, dueDate ?? null, userId ?? null],
  );
  return getIncident(tx, id, false);
}
export async function completeFollowUp(tx: Tx, followUpId: string): Promise<{ id: string; done: true }> {
  assertId(followUpId, 'follow-up');
  const u = await tx.query(`UPDATE compliance.incident_followup SET done = true, done_at = now() WHERE id = $1 RETURNING id`, [followUpId]);
  if (!u.rows[0]) throw notFound('follow-up');
  return { id: followUpId, done: true };
}
async function stale(tx: Tx, id: string): Promise<never> {
  const cur = await tx.query(`SELECT version FROM compliance.safety_incident WHERE id = $1`, [id]);
  if (!cur.rows[0]) throw notFound('incident');
  throw staleVersion(cur.rows[0].version);
}
/** Record that an external (statutory) report was filed outside the system, with its reference. */
export async function recordExternalReport(tx: Tx, id: string, body: unknown, version: number): Promise<IncidentView> {
  const r = new Reader(body, ['reference']);
  const ref = r.str('reference', { min: 1, max: 200, required: true });
  r.done();
  assertId(id, 'incident');
  const u = await tx.query(
    `UPDATE compliance.safety_incident SET external_report_ref = $2, external_report_required = true, status = 'REPORTED', version = version + 1 WHERE id = $1 AND version = $3 AND status <> 'CLOSED' RETURNING id`,
    [id, ref, version],
  );
  if (!u.rows[0]) return stale(tx, id);
  await audit(tx, 'compliance.incident.external_report', 'compliance.safety_incident', id, { reference: ref });
  return getIncident(tx, id, false);
}
export async function closeIncident(tx: Tx, id: string, version: number): Promise<IncidentView> {
  assertId(id, 'incident');
  const open = await tx.query(`SELECT count(*)::int AS n FROM compliance.incident_followup WHERE incident_id = $1 AND NOT done`, [id]);
  if (open.rows[0]!.n > 0) throw fieldError('followUps', `${open.rows[0]!.n} follow-up(s) are still open`);
  const u = await tx.query(
    `UPDATE compliance.safety_incident SET status = 'CLOSED', closed_at = now(), version = version + 1 WHERE id = $1 AND version = $2 AND status <> 'CLOSED' RETURNING id`,
    [id, version],
  );
  if (!u.rows[0]) return stale(tx, id);
  await audit(tx, 'compliance.incident.close', 'compliance.safety_incident', id);
  return getIncident(tx, id, false);
}
