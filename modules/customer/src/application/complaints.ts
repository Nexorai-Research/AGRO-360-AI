import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import { scopeFilter } from './scope.ts';
import type { ScopeWho } from './scope.ts';
import type { Tx } from '#kernel';
import { getUser } from '#identity';
import {
  DEFAULT_SLA_HOURS,
  REOPEN_WINDOW_DAYS,
  SEVERITIES,
  complaintCanMove,
  isOpenComplaint,
  parseAssign,
  parseClaim,
  parseComplaint,
  parseComplaintText,
  parseComplaintTransition,
  parseRating,
  parseSlaPolicy,
} from '../domain/crm.ts';
import type { ComplaintStatus } from '../domain/crm.ts';
import { assertId, audit, emit, fieldError, ilike, nextCounter, notFound, staleVersion } from './common.ts';
import { getCustomer } from './customers.ts';
import { getAttachment, listAttachments, saveAttachments } from './interactions.ts';
import type { AttachmentView } from './interactions.ts';

// UC-150 complaints and feedback (ticket number, SLA date, batch link), UC-151 resolution workflow (Open -> In Progress -> Escalated to Supplier -> Resolved -> Closed, assignment,
// comments, resolution text mandatory, supplier claim, SLA breach escalation to the owner), UC-344 grievance SLA by severity, reopen rules and trend reporting.
// Purchase facts (does this batch belong to the customer's purchases?) are checked by the caller against M07 and passed in as `facts`: M08 never reads sales tables.

export interface PurchaseFacts {
  invoiceId: string | null;
  invoiceNumber: string | null;
  skuId: string | null;
  batchId: string | null;
  batchNo: string | null;
}
export interface ComplaintView {
  id: string;
  ticketNo: string;
  customerId: string;
  customerName: string | null;
  category: string;
  severity: string;
  description: string;
  skuId: string | null;
  batchId: string | null;
  batchNo: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  status: ComplaintStatus;
  assigneeUserId: string | null;
  slaDueAt: string;
  slaBreachedAt: string | null;
  overdue: boolean;
  escalatedToOwner: boolean;
  resolutionType: string | null;
  resolutionText: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  rating: number | null;
  reopenedCount: number;
  supplierClaimRef: string | null;
  createdAt: string;
  version: number;
}
const COLS = `c.id, c.ticket_no, c.customer_id, k.name AS customer_name, c.category, c.severity, c.description, c.sku_id, c.batch_id, c.batch_no, c.invoice_id, c.invoice_number, c.status,
  c.assignee_user_id, c.sla_due_at, c.sla_breached_at, c.escalated_to_owner, c.resolution_type, c.resolution_text, c.resolved_at, c.closed_at, c.rating, c.reopened_count, c.supplier_claim_ref,
  c.created_at, c.version, (c.status IN ('OPEN','IN_PROGRESS','ESCALATED_SUPPLIER') AND c.sla_due_at < now()) AS overdue`;
const FROM = `customer.complaint c JOIN customer.customer k ON k.tenant_id = c.tenant_id AND k.id = c.customer_id`;
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const view = (r: Record<string, unknown>): ComplaintView => ({
  id: r.id as string,
  ticketNo: r.ticket_no as string,
  customerId: r.customer_id as string,
  customerName: r.customer_name as string | null,
  category: r.category as string,
  severity: r.severity as string,
  description: r.description as string,
  skuId: r.sku_id as string | null,
  batchId: r.batch_id as string | null,
  batchNo: r.batch_no as string | null,
  invoiceId: r.invoice_id as string | null,
  invoiceNumber: r.invoice_number as string | null,
  status: r.status as ComplaintStatus,
  assigneeUserId: r.assignee_user_id as string | null,
  slaDueAt: iso(r.sla_due_at)!,
  slaBreachedAt: iso(r.sla_breached_at),
  overdue: r.overdue as boolean,
  escalatedToOwner: r.escalated_to_owner as boolean,
  resolutionType: r.resolution_type as string | null,
  resolutionText: r.resolution_text as string | null,
  resolvedAt: iso(r.resolved_at),
  closedAt: iso(r.closed_at),
  rating: r.rating as number | null,
  reopenedCount: r.reopened_count as number,
  supplierClaimRef: r.supplier_claim_ref as string | null,
  createdAt: iso(r.created_at)!,
  version: r.version as number,
});

// ---- SLA policy --------------------------------------------------------------------------------------------------------------------------------------------------------------
export async function getSlaPolicy(tx: Tx): Promise<Record<string, number>> {
  const r = await tx.query<{ severity: string; hours: number }>(`SELECT severity, hours FROM customer.sla_policy`);
  const out: Record<string, number> = { ...DEFAULT_SLA_HOURS };
  for (const x of r.rows) out[x.severity] = x.hours;
  return out;
}
export async function setSlaPolicy(tx: Tx, body: unknown): Promise<Record<string, number>> {
  const p = parseSlaPolicy(body);
  for (const s of SEVERITIES)
    await tx.query(
      `INSERT INTO customer.sla_policy (tenant_id, severity, hours) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT (tenant_id, severity) DO UPDATE SET hours = $2`,
      [s, p[s]],
    );
  await audit(tx, 'customer.sla.update', 'customer.sla_policy', undefined, p);
  return getSlaPolicy(tx);
}

async function event(tx: Tx, complaintId: string, kind: string, o: { from?: string | null; to?: string | null; text?: string | null } = {}): Promise<void> {
  await tx.query(
    `INSERT INTO customer.complaint_event (tenant_id, id, complaint_id, kind, from_status, to_status, text, actor_id) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7)`,
    [uuidv7(), complaintId, kind, o.from ?? null, o.to ?? null, o.text ?? null, tx.ctx.actorId],
  );
}
async function assertUser(tx: Tx, id: string | null, field: string): Promise<void> {
  if (!id) return;
  try {
    const u = await getUser(tx, id);
    if (u.status === 'DEACTIVATED') throw new Error('x');
  } catch {
    throw fieldError(field, 'is not an active user of this franchise');
  }
}

/** UC-150: ticket number + SLA date. `facts` are what the caller found in M07 for the invoice / batch the complaint names (null when it named none). */
export async function createComplaint(tx: Tx, body: unknown, facts: PurchaseFacts | null): Promise<ComplaintView> {
  const i = parseComplaint(body);
  await getCustomer(tx, i.customerId);
  await assertUser(tx, i.assigneeUserId, 'assigneeUserId');
  const named = i.batchId || i.batchNo || i.invoiceId || i.skuId;
  if (named && !facts)
    throw new DomainError('BATCH_NOT_PURCHASED', "the invoice, product or batch named is not among this customer's purchases", {
      errors: [{ field: 'batchNo', message: "is not among this customer's purchases" }],
    });
  const id = uuidv7();
  const ticketNo = `CMP-${String(await nextCounter(tx, 'COMPLAINT')).padStart(5, '0')}`;
  const sla = await getSlaPolicy(tx);
  await tx.query(
    `INSERT INTO customer.complaint (tenant_id, id, ticket_no, customer_id, category, severity, description, sku_id, batch_id, batch_no, invoice_id, invoice_number, assignee_user_id, sla_due_at, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now() + ($13::int * interval '1 hour'), $14)`,
    [
      id,
      ticketNo,
      i.customerId,
      i.category,
      i.severity,
      i.description,
      facts?.skuId ?? null,
      facts?.batchId ?? null,
      facts?.batchNo ?? i.batchNo,
      facts?.invoiceId ?? null,
      facts?.invoiceNumber ?? null,
      i.assigneeUserId,
      sla[i.severity],
      tx.ctx.actorId,
    ],
  );
  await saveAttachments(tx, 'COMPLAINT', id, i.photos);
  await event(tx, id, 'CREATED', { to: 'OPEN', text: i.description.slice(0, 200) });
  await audit(tx, 'customer.complaint.create', 'customer.complaint', id, { ticketNo, category: i.category, severity: i.severity });
  await emit(tx, 'Complaint', id, 'ComplaintRaised', {
    complaintId: id,
    customerId: i.customerId,
    ticketNo,
    severity: i.severity,
    batchId: facts?.batchId ?? null,
  });
  return getComplaint(tx, id);
}
export async function getComplaint(tx: Tx, id: string): Promise<ComplaintView & { events: ComplaintEventView[]; photos: AttachmentView[] }> {
  assertId(id, 'complaint');
  const r = (await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE c.id = $1`, [id])).rows[0];
  if (!r) throw notFound('complaint');
  const photos = (await listAttachments(tx, 'COMPLAINT', [id])).get(id) ?? [];
  return { ...view(r), events: await complaintEvents(tx, id), photos };
}
export interface ComplaintEventView {
  id: string;
  kind: string;
  fromStatus: string | null;
  toStatus: string | null;
  text: string | null;
  actorId: string | null;
  at: string;
}
async function complaintEvents(tx: Tx, id: string): Promise<ComplaintEventView[]> {
  const r = await tx.query(
    `SELECT id, kind, from_status, to_status, text, actor_id, at FROM customer.complaint_event WHERE complaint_id = $1 ORDER BY at, id`,
    [id],
  );
  return r.rows.map((x) => ({ id: x.id, kind: x.kind, fromStatus: x.from_status, toStatus: x.to_status, text: x.text, actorId: x.actor_id, at: iso(x.at)! }));
}
export async function complaintPhoto(tx: Tx, complaintId: string, photoId: string) {
  assertId(complaintId, 'complaint');
  if (!(await tx.query(`SELECT 1 FROM customer.complaint WHERE id = $1`, [complaintId])).rowCount) throw notFound('complaint');
  return getAttachment(tx, 'COMPLAINT', complaintId, photoId);
}

export interface ComplaintFilter {
  customerId?: string;
  status?: string;
  severity?: string;
  category?: string;
  assigneeUserId?: string;
  batch?: string;
  q?: string;
  overdue?: boolean;
  open?: boolean;
  limit?: number;
  /** UC-158: a territory-scoped user only sees complaints of customers in scope */
  scope?: ScopeWho;
}
/** Complaints are searchable by batch (UC-150 acceptance): `batch` matches the batch number text or the batch id. */
export async function listComplaints(tx: Tx, f: ComplaintFilter = {}): Promise<ComplaintView[]> {
  const p: unknown[] = [];
  const w: string[] = [];
  const add = (sql: string, v: unknown): void => {
    p.push(v);
    w.push(sql.replace(/\$\?/g, `$${p.length}`));
  };
  if (f.customerId) add('c.customer_id::text = $?', f.customerId);
  if (f.status) add('c.status = $?', f.status);
  if (f.severity) add('c.severity = $?', f.severity);
  if (f.category) add('c.category = $?', f.category);
  if (f.assigneeUserId) add('c.assignee_user_id::text = $?', f.assigneeUserId);
  if (f.batch) {
    if (UUID_RE.test(f.batch.trim())) add('c.batch_id::text = $?', f.batch.trim().toLowerCase());
    else add('c.batch_no ILIKE $?', ilike(f.batch.trim()));
  }
  if (f.q?.trim()) add('(c.ticket_no ILIKE $? OR c.description ILIKE $? OR k.name ILIKE $?)', ilike(f.q.trim()));
  if (f.scope) w.push(scopeFilter(f.scope, p, 'c.customer_id'));
  if (f.open) w.push(`c.status IN ('OPEN','IN_PROGRESS','ESCALATED_SUPPLIER')`);
  if (f.overdue) w.push(`c.status IN ('OPEN','IN_PROGRESS','ESCALATED_SUPPLIER') AND c.sla_due_at < now()`);
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const r = await tx.query(
    `SELECT ${COLS} FROM ${FROM} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.created_at DESC, c.id DESC LIMIT $${p.length}`,
    p,
  );
  return r.rows.map(view);
}
async function load(tx: Tx, id: string): Promise<Record<string, unknown>> {
  assertId(id, 'complaint');
  const r = (await tx.query(`SELECT * FROM customer.complaint WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!r) throw notFound('complaint');
  return r;
}
/** UC-151: one status move. Resolve / close need resolution text; a resolved or closed complaint reopens only within 7 days (and the SLA clock restarts). */
export async function transitionComplaint(tx: Tx, id: string, body: unknown, expectedVersion?: number): Promise<ComplaintView> {
  const i = parseComplaintTransition(body);
  const cur = await load(tx, id);
  if (expectedVersion !== undefined && cur.version !== expectedVersion) throw staleVersion(cur.version as number);
  const from = cur.status as ComplaintStatus;
  if (!complaintCanMove(from, i.to))
    throw new DomainError(
      'INVALID_TRANSITION',
      `a complaint that is ${from.replace('_', ' ').toLowerCase()} cannot become ${i.to.replace('_', ' ').toLowerCase()}`,
    );
  const reopen = (from === 'RESOLVED' || from === 'CLOSED') && i.to === 'IN_PROGRESS';
  if (reopen) {
    const since = (
      await tx.query<{ ok: boolean }>(`SELECT (coalesce($1::timestamptz, now()) > now() - ($2::int * interval '1 day')) AS ok`, [
        cur.closed_at ?? cur.resolved_at,
        REOPEN_WINDOW_DAYS,
      ])
    ).rows[0]!.ok;
    if (!since)
      throw new DomainError(
        'REOPEN_WINDOW_PASSED',
        `a complaint can be reopened only within ${REOPEN_WINDOW_DAYS} days of its resolution; raise a new complaint`,
      );
    if (!i.text) throw fieldError('text', 'say why the complaint is reopened');
  }
  if (i.to === 'RESOLVED' && !i.text) throw fieldError('text', 'the resolution text is required');
  if (i.to === 'CLOSED' && !(cur.resolution_text as string | null)) throw fieldError('text', 'the resolution text is required to close');
  const sla = await getSlaPolicy(tx);
  await tx.query(
    `UPDATE customer.complaint SET status = $2,
        resolution_text = CASE WHEN $2 IN ('RESOLVED','CLOSED') AND $3::text IS NOT NULL THEN $3 ELSE resolution_text END,
        resolution_type = COALESCE($4, resolution_type),
        resolved_at = CASE WHEN $2 = 'RESOLVED' THEN now() WHEN $5 THEN NULL ELSE resolved_at END,
        closed_at = CASE WHEN $2 = 'CLOSED' THEN now() WHEN $5 THEN NULL ELSE closed_at END,
        reopened_count = reopened_count + CASE WHEN $5 THEN 1 ELSE 0 END,
        sla_due_at = CASE WHEN $5 THEN now() + ($6::int * interval '1 hour') ELSE sla_due_at END,
        sla_breached_at = CASE WHEN $5 THEN NULL ELSE sla_breached_at END,
        escalated_to_owner = CASE WHEN $5 THEN false ELSE escalated_to_owner END,
        version = version + 1, updated_at = now() WHERE id = $1`,
    [id, i.to, i.text ?? null, i.resolutionType ?? null, reopen, sla[cur.severity as string]],
  );
  await event(tx, id, reopen ? 'REOPEN' : 'STATUS', { from, to: i.to, text: i.text ?? null });
  await audit(tx, 'customer.complaint.transition', 'customer.complaint', id, { from, to: i.to });
  if (i.to === 'RESOLVED')
    // M14 sends the message to the customer (acceptance: "Customer notified on resolution") when it consumes this event; consent and preferences are applied there.
    await emit(tx, 'Complaint', id, 'ComplaintResolved', {
      complaintId: id,
      customerId: cur.customer_id as string,
      ticketNo: cur.ticket_no as string,
      resolutionType: i.resolutionType ?? null,
    });
  return (await getComplaint(tx, id)) as ComplaintView;
}
export async function commentComplaint(tx: Tx, id: string, body: unknown): Promise<ComplaintView> {
  const text = parseComplaintText(body);
  await load(tx, id);
  await event(tx, id, 'COMMENT', { text });
  return (await getComplaint(tx, id)) as ComplaintView;
}
export async function assignComplaint(tx: Tx, id: string, body: unknown): Promise<ComplaintView> {
  const a = parseAssign(body);
  const cur = await load(tx, id);
  await assertUser(tx, a.assigneeUserId, 'assigneeUserId');
  if (!isOpenComplaint(cur.status as ComplaintStatus)) throw new DomainError('INVALID_TRANSITION', 'only an open complaint can be assigned');
  await tx.query(
    `UPDATE customer.complaint SET assignee_user_id = $2, status = CASE WHEN status = 'OPEN' AND $2::uuid IS NOT NULL THEN 'IN_PROGRESS' ELSE status END, version = version + 1, updated_at = now() WHERE id = $1`,
    [id, a.assigneeUserId],
  );
  await event(tx, id, 'ASSIGN', { text: a.text ?? (a.assigneeUserId ? 'assigned' : 'unassigned'), to: a.assigneeUserId ? 'IN_PROGRESS' : null });
  await audit(tx, 'customer.complaint.assign', 'customer.complaint', id, { assigneeUserId: a.assigneeUserId });
  return (await getComplaint(tx, id)) as ComplaintView;
}
/** UC-151: raise a claim on the supplier. The complaint moves to Escalated to Supplier and keeps the supplier's claim reference. */
export async function raiseSupplierClaim(tx: Tx, id: string, body: unknown): Promise<ComplaintView> {
  const c = parseClaim(body);
  const cur = await load(tx, id);
  const from = cur.status as ComplaintStatus;
  if (!isOpenComplaint(from)) throw new DomainError('INVALID_TRANSITION', 'a claim can only be raised on an open complaint');
  await tx.query(
    `UPDATE customer.complaint SET supplier_claim_ref = $2, status = 'ESCALATED_SUPPLIER', version = version + 1, updated_at = now() WHERE id = $1`,
    [id, c.reference],
  );
  await event(tx, id, 'CLAIM', { from, to: 'ESCALATED_SUPPLIER', text: `${c.reference}${c.text ? ': ' + c.text : ''}` });
  await audit(tx, 'customer.complaint.claim', 'customer.complaint', id, { reference: c.reference });
  await emit(tx, 'Complaint', id, 'SupplierClaimRaised', { complaintId: id, batchId: (cur.batch_id as string | null) ?? null, reference: c.reference });
  return (await getComplaint(tx, id)) as ComplaintView;
}
/** Satisfaction rating of the customer (1-5), captured once the complaint is resolved. */
export async function rateComplaint(tx: Tx, id: string, body: unknown): Promise<ComplaintView> {
  const r = parseRating(body);
  const cur = await load(tx, id);
  if (cur.status !== 'RESOLVED' && cur.status !== 'CLOSED') throw new DomainError('INVALID_TRANSITION', 'a complaint is rated after it is resolved');
  if (cur.rating !== null) throw new DomainError('INVALID_TRANSITION', 'the complaint is already rated');
  await tx.query(`UPDATE customer.complaint SET rating = $2, version = version + 1 WHERE id = $1`, [id, r.rating]);
  await event(tx, id, 'RATING', { text: `${r.rating}/5${r.text ? ': ' + r.text : ''}` });
  return (await getComplaint(tx, id)) as ComplaintView;
}

/**
 * UC-151 / UC-344 SLA breach job. Every open complaint past its deadline is marked breached and escalated to the owner, once, with an event and an outbox message.
 * Idempotent: running it again changes nothing. Returns what it escalated.
 */
export async function escalateBreachedComplaints(tx: Tx): Promise<{ escalated: number; tickets: string[] }> {
  const r = await tx.query<{ id: string; ticket_no: string; customer_id: string; severity: string }>(
    `UPDATE customer.complaint SET sla_breached_at = now(), escalated_to_owner = true, version = version + 1
      WHERE status IN ('OPEN','IN_PROGRESS','ESCALATED_SUPPLIER') AND sla_due_at < now() AND sla_breached_at IS NULL RETURNING id, ticket_no, customer_id, severity`,
  );
  for (const c of r.rows) {
    await event(tx, c.id, 'SLA_BREACH', { text: 'the resolution deadline passed; escalated to the owner' });
    await emit(tx, 'Complaint', c.id, 'ComplaintSlaBreached', { complaintId: c.id, customerId: c.customer_id, ticketNo: c.ticket_no, severity: c.severity });
  }
  if (r.rows.length) await audit(tx, 'customer.complaint.sla_sweep', 'customer.complaint', undefined, { escalated: r.rows.length });
  return { escalated: r.rows.length, tickets: r.rows.map((x) => x.ticket_no) };
}

/** UC-344 trends: counts by category, severity and month, average hours to resolve, SLA breaches and the average rating, for complaints raised in [from, to]. */
export async function complaintTrends(
  tx: Tx,
  f: { from?: string; to?: string },
): Promise<{
  total: number;
  open: number;
  breached: number;
  avgResolutionHours: number | null;
  avgRating: number | null;
  byCategory: Record<string, number>;
  bySeverity: Record<string, number>;
  byMonth: Record<string, number>;
  byBatch: { batchNo: string; complaints: number }[];
}> {
  const p: unknown[] = [];
  const w: string[] = [];
  if (f.from) {
    p.push(f.from);
    w.push(`c.created_at >= $${p.length}::date`);
  }
  if (f.to) {
    p.push(f.to);
    w.push(`c.created_at < ($${p.length}::date + 1)`);
  }
  const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
  const rows = (
    await tx.query(
      `SELECT category, severity, status, (sla_breached_at IS NOT NULL OR (status IN ('OPEN','IN_PROGRESS','ESCALATED_SUPPLIER') AND sla_due_at < now())) AS breached, -- the same late rule as the list and the dashboard to_char(created_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM') AS month, rating, batch_no,
              CASE WHEN resolved_at IS NOT NULL THEN extract(epoch FROM (resolved_at - created_at)) / 3600 END AS hours
         FROM customer.complaint c ${where}`,
      p,
    )
  ).rows;
  const count = (key: (r: Record<string, unknown>) => string): Record<string, number> =>
    rows.reduce<Record<string, number>>((m, r) => ((m[key(r)] = (m[key(r)] ?? 0) + 1), m), {});
  const hours = rows.map((r) => (r.hours === null ? null : Number(r.hours))).filter((x): x is number => x !== null);
  const ratings = rows.map((r) => r.rating as number | null).filter((x): x is number => x !== null);
  const byBatch = Object.entries(count((r) => (r.batch_no as string | null) ?? ''))
    .filter(([k]) => k !== '')
    .map(([batchNo, complaints]) => ({ batchNo, complaints }))
    .sort((a, b) => b.complaints - a.complaints)
    .slice(0, 20);
  return {
    total: rows.length,
    open: rows.filter((r) => isOpenComplaint(r.status as ComplaintStatus)).length,
    breached: rows.filter((r) => r.breached).length,
    avgResolutionHours: hours.length ? Math.round((hours.reduce((a, b) => a + b, 0) / hours.length) * 10) / 10 : null,
    avgRating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100 : null,
    byCategory: count((r) => r.category as string),
    bySeverity: count((r) => r.severity as string),
    byMonth: count((r) => r.month as string),
    byBatch,
  };
}
/** Open complaints of a customer, for the 360 view. */
export async function customerComplaintSummary(tx: Tx, customerId: string): Promise<{ open: number; total: number; latest: ComplaintView[] }> {
  const all = await listComplaints(tx, { customerId, limit: 100 });
  return { open: all.filter((c) => isOpenComplaint(c.status)).length, total: all.length, latest: all.slice(0, 5) };
}
