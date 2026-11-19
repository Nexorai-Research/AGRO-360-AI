import { DomainError, uuidv7 } from '#kernel';
import { scopeFilter } from './scope.ts';
import type { ScopeWho } from './scope.ts';
import type { Tx } from '#kernel';
import { getUser } from '#identity';
import { LATE_CANCEL_HOURS, hoursBetween, parseApplication, parseBooking, parseCase, parseServiceType, parseSlots } from '../domain/crm.ts';
import { assertId, audit, emit, fieldError, nameKeyOf, nextCounter, notFound, staleVersion, today } from './common.ts';
import { getCustomer } from './customers.ts';
import { customerAliases } from './merge.ts';
import { createTask, listAttachments, saveAttachments } from './interactions.ts';
import type { AttachmentView } from './interactions.ts';

// UC-340 crop input application history, UC-342 agronomist and service case history, UC-343 expert consultation booking. Purchase facts (which invoice and batch a product came from, whether it is
// a regulated input) are looked up by the caller in M07 / M04 and passed in: M08 does not read those tables.

export interface ApplicationFacts {
  skuId: string | null;
  productName: string | null;
  batchNo: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  regulated: boolean;
}
export interface ApplicationView {
  id: string;
  customerId: string;
  plotId: string | null;
  cropPlanId: string | null;
  skuId: string | null;
  productName: string;
  batchNo: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  qty: string;
  unit: string;
  areaAcres: string | null;
  appliedOn: string;
  method: string | null;
  applicator: string | null;
  source: string;
  regulated: boolean;
  regulatedCheck: string | null;
  verified: boolean;
  verifiedAt: string | null;
}
const ACOLS = `id, customer_id, plot_id, crop_plan_id, sku_id, product_name, batch_no, invoice_id, invoice_number, qty, unit, area_acres, to_char(applied_on,'YYYY-MM-DD') AS applied_on, method, applicator, source, regulated, regulated_check, verified_at`;
const aview = (r: Record<string, unknown>): ApplicationView => ({
  id: r.id as string,
  customerId: r.customer_id as string,
  plotId: r.plot_id as string | null,
  cropPlanId: r.crop_plan_id as string | null,
  skuId: r.sku_id as string | null,
  productName: r.product_name as string,
  batchNo: r.batch_no as string | null,
  invoiceId: r.invoice_id as string | null,
  invoiceNumber: r.invoice_number as string | null,
  qty: String(r.qty),
  unit: r.unit as string,
  areaAcres: r.area_acres === null ? null : String(r.area_acres),
  appliedOn: r.applied_on as string,
  method: r.method as string | null,
  applicator: r.applicator as string | null,
  source: r.source as string,
  regulated: r.regulated as boolean,
  regulatedCheck: r.regulated_check as string | null,
  verified: r.verified_at !== null,
  verifiedAt: r.verified_at ? new Date(r.verified_at as string).toISOString() : null,
});
export async function listApplications(tx: Tx, customerId: string, f: { batchNo?: string; limit?: number } = {}): Promise<ApplicationView[]> {
  await getCustomer(tx, customerId);
  const r = await tx.query(
    `SELECT ${ACOLS} FROM customer.application_record WHERE customer_id = ANY($1::uuid[]) AND ($2::text IS NULL OR lower(batch_no) = lower($2)) ORDER BY applied_on DESC, created_at DESC LIMIT $3`,
    [await customerAliases(tx, customerId), f.batchNo ?? null, Math.min(Math.max(f.limit ?? 100, 1), 500)],
  );
  return r.rows.map(aview);
}
export async function getApplication(tx: Tx, customerId: string, id: string): Promise<ApplicationView> {
  assertId(id, 'application');
  const r = (
    await tx.query(`SELECT ${ACOLS} FROM customer.application_record WHERE id = $1 AND customer_id = ANY($2::uuid[])`, [
      id,
      await customerAliases(tx, customerId),
    ])
  ).rows[0];
  if (!r) throw notFound('application');
  return aview(r);
}
/** `facts` is what M07 / M04 know about the product named; it is null when the entry names no catalogue product, invoice or batch. A regulated input needs its check recorded. */
export async function createApplication(tx: Tx, customerId: string, body: unknown, facts: ApplicationFacts | null): Promise<ApplicationView> {
  const i = parseApplication(body);
  await getCustomer(tx, customerId);
  const named = i.invoiceId || i.skuId;
  if (named && !facts)
    throw new DomainError('BATCH_NOT_PURCHASED', "the invoice or product named is not among this customer's purchases", {
      errors: [{ field: 'invoiceId', message: "is not among this customer's purchases" }],
    });
  if (i.appliedOn > (await today(tx))) throw fieldError('appliedOn', 'cannot be in the future');
  if (i.plotId && !(await tx.query(`SELECT 1 FROM customer.plot WHERE id = $1 AND customer_id = $2`, [i.plotId, customerId])).rowCount)
    throw fieldError('plotId', 'is not a plot of this customer');
  if (i.cropPlanId && !(await tx.query(`SELECT 1 FROM customer.crop_plan WHERE id = $1 AND customer_id = $2`, [i.cropPlanId, customerId])).rowCount)
    throw fieldError('cropPlanId', 'is not a crop plan of this customer');
  const regulated = facts?.regulated ?? false;
  if (regulated && !i.regulatedCheck)
    throw fieldError('regulatedCheck', 'a regulated input needs its check recorded (licence, label dose, pre-harvest interval)');
  const name = facts?.productName ?? i.productName;
  if (!name) throw fieldError('productName', 'name the product');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.application_record (tenant_id, id, customer_id, plot_id, crop_plan_id, sku_id, product_name, batch_no, invoice_id, invoice_number, qty, unit, area_acres, applied_on, method, applicator, source, regulated, regulated_check, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$14,$15,$16,$17,$18,$19)`,
    [
      id,
      customerId,
      i.plotId,
      i.cropPlanId,
      facts?.skuId ?? null,
      name,
      facts?.batchNo ?? i.batchNo,
      facts?.invoiceId ?? null,
      facts?.invoiceNumber ?? null,
      i.qty,
      i.unit,
      i.areaAcres,
      i.appliedOn,
      i.method,
      i.applicator,
      i.source,
      regulated,
      i.regulatedCheck,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'customer.application.create', 'customer.application_record', id, { customerId, source: i.source });
  await emit(tx, 'Application', id, 'CropInputApplied', { applicationId: id, customerId, batchNo: facts?.batchNo ?? i.batchNo });
  return getApplication(tx, customerId, id);
}
/** Verification locks the record: the database refuses any later change (UC-340 "immutable after verification"). */
export async function verifyApplication(tx: Tx, customerId: string, id: string): Promise<ApplicationView> {
  const cur = await getApplication(tx, customerId, id);
  if (cur.verified) throw new DomainError('INVALID_TRANSITION', 'the record is already verified');
  await tx.query(`UPDATE customer.application_record SET verified_at = now(), verified_by = $2 WHERE id = $1`, [id, tx.ctx.actorId]);
  await audit(tx, 'customer.application.verify', 'customer.application_record', id, { customerId });
  return getApplication(tx, customerId, id);
}
/** Applications by batch across customers - the trace from a batch to the fields it went to (UC-340 acceptance: traceable from sale to field). */
export async function applicationsByBatch(tx: Tx, batchNo: string, scope?: ScopeWho): Promise<(ApplicationView & { customerName: string })[]> {
  const p: unknown[] = [batchNo];
  const extra = scope ? ` AND ${scopeFilter(scope, p, 'a.customer_id')}` : '';
  const r = await tx.query(
    `SELECT a.*, to_char(a.applied_on,'YYYY-MM-DD') AS applied_on, c.name AS customer_name FROM customer.application_record a JOIN customer.customer c ON c.tenant_id = a.tenant_id AND c.id = a.customer_id WHERE lower(a.batch_no) = lower($1)${extra} ORDER BY a.applied_on DESC LIMIT 500`,
    p,
  );
  return r.rows.map((x) => ({ ...aview(x), customerName: x.customer_name as string }));
}

// ---- UC-342 service cases ----------------------------------------------------------------------------------------------------------------------------------------------------
export interface CaseView {
  id: string;
  caseNo: string;
  customerId: string;
  kind: string;
  queryText: string;
  adviceText: string | null;
  adviceSource: string | null;
  adviceReference: string | null;
  outcome: string | null;
  cropPlanId: string | null;
  status: string;
  followUpOn: string | null;
  agronomistUserId: string | null;
  createdAt: string;
  version: number;
  voided: boolean;
  voidReason: string | null;
  photos: AttachmentView[];
}
const SCOLS = `id, case_no, customer_id, kind, query_text, advice_text, advice_source, advice_reference, outcome, crop_plan_id, status, to_char(follow_up_on,'YYYY-MM-DD') AS follow_up_on, agronomist_user_id, created_at, version, voided_at IS NOT NULL AS voided, void_reason`;
async function sviews(tx: Tx, rows: Record<string, unknown>[]): Promise<CaseView[]> {
  const photos = await listAttachments(
    tx,
    'SERVICE_CASE',
    rows.map((r) => r.id as string),
  );
  return rows.map((r) => ({
    id: r.id as string,
    caseNo: r.case_no as string,
    customerId: r.customer_id as string,
    kind: r.kind as string,
    queryText: r.query_text as string,
    adviceText: r.advice_text as string | null,
    adviceSource: r.advice_source as string | null,
    adviceReference: r.advice_reference as string | null,
    outcome: r.outcome as string | null,
    cropPlanId: r.crop_plan_id as string | null,
    status: r.status as string,
    followUpOn: r.follow_up_on as string | null,
    agronomistUserId: r.agronomist_user_id as string | null,
    createdAt: new Date(r.created_at as string).toISOString(),
    version: r.version as number,
    voided: Boolean(r.voided),
    voidReason: (r.void_reason as string | null) ?? null,
    photos: photos.get(r.id as string) ?? [],
  }));
}
export async function listCases(tx: Tx, customerId: string, limit = 100): Promise<CaseView[]> {
  await getCustomer(tx, customerId);
  return sviews(
    tx,
    (
      await tx.query(`SELECT ${SCOLS} FROM customer.service_case WHERE customer_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`, [
        customerId,
        Math.min(Math.max(limit, 1), 500),
      ])
    ).rows,
  );
}
export async function getCase(tx: Tx, customerId: string, id: string): Promise<CaseView> {
  assertId(id, 'service case');
  const r = await tx.query(`SELECT ${SCOLS} FROM customer.service_case WHERE id = $1 AND customer_id = $2`, [id, customerId]);
  if (!r.rows[0]) throw notFound('service case');
  return (await sviews(tx, r.rows))[0]!;
}
/** Logs a case. The answer carries `priorAdvice` - what this farmer was told before - so the person giving new advice has seen it (UC-342 acceptance). */
export async function createCase(
  tx: Tx,
  customerId: string,
  body: unknown,
  who: { userId: string | null },
): Promise<{ case: CaseView; priorAdvice: CaseView[] }> {
  const i = parseCase(body);
  await getCustomer(tx, customerId);
  const prior = (await listCases(tx, customerId, 20)).filter((c) => c.adviceText).slice(0, 5);
  if (i.cropPlanId && !(await tx.query(`SELECT 1 FROM customer.crop_plan WHERE id = $1 AND customer_id = $2`, [i.cropPlanId, customerId])).rowCount)
    throw fieldError('cropPlanId', 'is not a crop plan of this customer');
  if (i.followUpOn && i.followUpOn < (await today(tx))) throw fieldError('followUpOn', 'cannot be in the past');
  const id = uuidv7();
  const caseNo = `SVC-${String(await nextCounter(tx, 'SERVICE_CASE')).padStart(5, '0')}`;
  await tx.query(
    `INSERT INTO customer.service_case (tenant_id, id, case_no, customer_id, kind, query_text, advice_text, advice_source, advice_reference, outcome, crop_plan_id, status, follow_up_on, agronomist_user_id, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13,$14)`,
    [
      id,
      caseNo,
      customerId,
      i.kind,
      i.queryText,
      i.adviceText,
      i.adviceSource,
      i.adviceReference,
      i.outcome,
      i.cropPlanId,
      i.followUpOn ? 'FOLLOW_UP' : 'OPEN',
      i.followUpOn,
      who.userId,
      tx.ctx.actorId,
    ],
  );
  await saveAttachments(tx, 'SERVICE_CASE', id, i.photos);
  if (i.followUpOn)
    await createTask(tx, {
      customerId,
      sourceType: 'SERVICE_CASE',
      sourceId: id,
      title: `Follow up service case ${caseNo}`,
      dueOn: i.followUpOn,
      assigneeUserId: who.userId,
    });
  await audit(tx, 'customer.service_case.create', 'customer.service_case', id, { caseNo, kind: i.kind, adviceSource: i.adviceSource });
  return { case: await getCase(tx, customerId, id), priorAdvice: prior };
}
export async function updateCase(tx: Tx, customerId: string, id: string, body: unknown, expectedVersion: number): Promise<CaseView> {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const cur = await getCase(tx, customerId, id);
  await tx.query(`SELECT 1 FROM customer.service_case WHERE id = $1 FOR UPDATE`, [id]);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.voided) throw new DomainError('INVALID_TRANSITION', 'this case was deleted (made in error) and can no longer be changed');
  for (const k of Object.keys(b)) if (!['outcome', 'status'].includes(k)) throw fieldError(k, 'is not an accepted field');
  const status = b.status === undefined ? cur.status : String(b.status);
  if (!['OPEN', 'FOLLOW_UP', 'CLOSED'].includes(status)) throw fieldError('status', 'must be OPEN, FOLLOW_UP or CLOSED');
  if (cur.status === 'CLOSED' && status !== 'CLOSED') throw new DomainError('INVALID_TRANSITION', 'a closed case stays closed; log a new one');
  const outcome = b.outcome === undefined ? cur.outcome : typeof b.outcome === 'string' && b.outcome.trim() ? b.outcome.trim().slice(0, 500) : null;
  if (status === 'CLOSED' && !outcome) throw fieldError('outcome', 'record the outcome to close the case');
  await tx.query(`UPDATE customer.service_case SET status = $2, outcome = $3, version = version + 1, updated_at = now() WHERE id = $1`, [id, status, outcome]);
  await audit(tx, 'customer.service_case.update', 'customer.service_case', id, { status });
  return getCase(tx, customerId, id);
}

/** "Delete" a case: marks it as made in error with a reason. The case stays on record (advice given to a farmer is never erased); its open follow-up task is cancelled. */
export async function voidCase(tx: Tx, customerId: string, id: string, body: unknown, expectedVersion: number): Promise<CaseView> {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const cur = await getCase(tx, customerId, id);
  await tx.query(`SELECT 1 FROM customer.service_case WHERE id = $1 FOR UPDATE`, [id]);
  if (cur.voided) throw new DomainError('INVALID_TRANSITION', 'this case is already deleted');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < 3 || reason.length > 300) throw fieldError('reason', 'give a reason of 3 to 300 characters');
  await tx.query(`UPDATE customer.service_case SET voided_at = now(), void_reason = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, reason]);
  await tx.query(
    `UPDATE customer.follow_up_task SET status = 'CANCELLED', version = version + 1 WHERE source_type = 'SERVICE_CASE' AND source_id = $1 AND status = 'OPEN'`,
    [id],
  );
  await audit(tx, 'customer.service_case.void', 'customer.service_case', id, { customerId, reason });
  return getCase(tx, customerId, id);
}

// ---- UC-343 expert consultation booking ----------------------------------------------------------------------------------------------------------------------------
export interface ServiceTypeView {
  id: string;
  name: string;
  kind: string;
  durationMinutes: number;
  fee: string;
  status: string;
  version: number;
}
const TCOLS = `id, name, kind, duration_minutes, fee, status, version`;
const tview = (r: Record<string, unknown>): ServiceTypeView => ({
  id: r.id as string,
  name: r.name as string,
  kind: r.kind as string,
  durationMinutes: r.duration_minutes as number,
  fee: String(r.fee),
  status: r.status as string,
  version: r.version as number,
});
export async function listServiceTypes(tx: Tx): Promise<ServiceTypeView[]> {
  return (await tx.query(`SELECT ${TCOLS} FROM customer.service_type ORDER BY lower(name)`)).rows.map(tview);
}
export async function createServiceType(tx: Tx, body: unknown): Promise<ServiceTypeView> {
  const i = parseServiceType(body, 'create');
  if ((await tx.query(`SELECT 1 FROM customer.service_type WHERE name_key = $1`, [nameKeyOf(i.name!)])).rowCount)
    throw fieldError('name', 'a service type with this name exists', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.service_type (tenant_id, id, name, name_key, kind, duration_minutes, fee) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6)`,
    [id, i.name, nameKeyOf(i.name!), i.kind, i.durationMinutes, i.fee ?? '0'],
  );
  await audit(tx, 'customer.service_type.create', 'customer.service_type', id, { name: i.name });
  return tview((await tx.query(`SELECT ${TCOLS} FROM customer.service_type WHERE id = $1`, [id])).rows[0]!);
}
export async function updateServiceType(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<ServiceTypeView> {
  assertId(id, 'service type');
  const i = parseServiceType(body, 'update');
  const cur = (await tx.query(`SELECT ${TCOLS} FROM customer.service_type WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('service type');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (i.name && (await tx.query(`SELECT 1 FROM customer.service_type WHERE name_key = $1 AND id <> $2`, [nameKeyOf(i.name), id])).rowCount)
    throw fieldError('name', 'a service type with this name exists', 'DUPLICATE');
  await tx.query(
    `UPDATE customer.service_type SET name = $2, name_key = $3, kind = $4, duration_minutes = $5, fee = $6, status = $7, version = version + 1 WHERE id = $1`,
    [
      id,
      i.name ?? cur.name,
      nameKeyOf(i.name ?? cur.name),
      i.kind ?? cur.kind,
      i.durationMinutes ?? cur.duration_minutes,
      i.fee ?? cur.fee,
      i.status ?? cur.status,
    ],
  );
  return tview((await tx.query(`SELECT ${TCOLS} FROM customer.service_type WHERE id = $1`, [id])).rows[0]!);
}

export interface SlotView {
  id: string;
  expertUserId: string;
  startsAt: string;
  endsAt: string;
  status: string;
  bookingId: string | null;
  bookingStatus: string | null;
  available: boolean;
}
const lockExpert = (tx: Tx, expert: string): Promise<unknown> =>
  tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('customer.expert:' || $1::text || shared.current_tenant()::text, 0))`, [expert]);
export async function createSlots(tx: Tx, body: unknown): Promise<SlotView[]> {
  const i = parseSlots(body);
  try {
    const u = await getUser(tx, i.expertUserId);
    if (u.status === 'DEACTIVATED') throw new Error('x');
  } catch {
    throw fieldError('expertUserId', 'is not an active user of this franchise');
  }
  await lockExpert(tx, i.expertUserId);
  const ids: string[] = [];
  for (const [n, s] of i.slots.entries()) {
    if (Date.parse(s.startsAt) <= Date.now()) throw fieldError(`slots[${n}].startsAt`, 'must be in the future');
    // an expert cannot have two slots that overlap, even if neither is booked
    const clash = await tx.query(
      `SELECT 1 FROM customer.expert_slot WHERE expert_user_id = $1 AND status = 'OPEN' AND tstzrange(starts_at, ends_at) && tstzrange($2::timestamptz, $3::timestamptz)`,
      [i.expertUserId, s.startsAt, s.endsAt],
    );
    if (clash.rowCount)
      throw new DomainError('SLOT_OVERLAP', `slots[${n}]: overlaps another slot of this expert`, {
        errors: [{ field: `slots[${n}]`, message: 'overlaps another slot of this expert' }],
      });
    for (const [m, o] of i.slots.entries())
      if (m < n && Date.parse(o.startsAt) < Date.parse(s.endsAt) && Date.parse(s.startsAt) < Date.parse(o.endsAt))
        throw new DomainError('SLOT_OVERLAP', `slots[${n}]: overlaps slots[${m}]`, { errors: [{ field: `slots[${n}]`, message: `overlaps slots[${m}]` }] });
    const id = uuidv7();
    await tx.query(
      `INSERT INTO customer.expert_slot (tenant_id, id, expert_user_id, starts_at, ends_at, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5)`,
      [id, i.expertUserId, s.startsAt, s.endsAt, tx.ctx.actorId],
    );
    ids.push(id);
  }
  await audit(tx, 'customer.slot.create', 'customer.expert_slot', undefined, { expert: i.expertUserId, slots: ids.length });
  return (await listSlots(tx, {})).filter((s) => ids.includes(s.id));
}
export async function listSlots(tx: Tx, f: { expertUserId?: string; from?: string; to?: string; onlyAvailable?: boolean } = {}): Promise<SlotView[]> {
  const p: unknown[] = [];
  const w = [`s.status = 'OPEN'`];
  if (f.expertUserId) {
    p.push(f.expertUserId);
    w.push(`s.expert_user_id::text = $${p.length}`);
  }
  if (f.from) {
    p.push(f.from);
    w.push(`s.starts_at >= $${p.length}::timestamptz`);
  }
  if (f.to) {
    p.push(f.to);
    w.push(`s.starts_at < $${p.length}::timestamptz`);
  }
  const r = await tx.query(
    `SELECT s.id, s.expert_user_id, s.starts_at, s.ends_at, s.status, b.id AS booking_id, b.status AS booking_status FROM customer.expert_slot s
       LEFT JOIN customer.booking b ON b.tenant_id = s.tenant_id AND b.slot_id = s.id AND b.status IN ('REQUESTED','CONFIRMED','COMPLETED','NO_SHOW') WHERE ${w.join(' AND ')} ORDER BY s.starts_at LIMIT 500`,
    p,
  );
  const all = r.rows.map((x) => ({
    id: x.id as string,
    expertUserId: x.expert_user_id as string,
    startsAt: new Date(x.starts_at as string).toISOString(),
    endsAt: new Date(x.ends_at as string).toISOString(),
    status: x.status as string,
    bookingId: x.booking_id as string | null,
    bookingStatus: x.booking_status as string | null,
    available: x.booking_id === null && Date.parse(x.starts_at as string) > Date.now(),
  }));
  return f.onlyAvailable ? all.filter((s) => s.available) : all;
}
export async function cancelSlot(tx: Tx, id: string): Promise<void> {
  assertId(id, 'slot');
  const s = (await tx.query(`SELECT status FROM customer.expert_slot WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!s) throw notFound('slot');
  if (await tx.query(`SELECT 1 FROM customer.booking WHERE slot_id = $1 AND status IN ('REQUESTED','CONFIRMED')`, [id]).then((r) => r.rowCount))
    throw new DomainError('SLOT_BOOKED', 'the slot has a booking; cancel the booking first');
  await tx.query(`UPDATE customer.expert_slot SET status = 'CANCELLED' WHERE id = $1`, [id]);
  await audit(tx, 'customer.slot.cancel', 'customer.expert_slot', id, {});
}

export interface BookingView {
  id: string;
  bookingNo: string;
  slotId: string;
  expertUserId: string;
  startsAt: string;
  endsAt: string;
  customerId: string;
  customerName: string | null;
  serviceTypeId: string;
  serviceTypeName: string;
  status: string;
  notes: string | null;
  outcome: string | null;
  fee: string;
  lateCancel: boolean;
  cancelReason: string | null;
  version: number;
}
const BSEL = `SELECT b.id, b.booking_no, b.slot_id, s.expert_user_id, s.starts_at, s.ends_at, b.customer_id, c.name AS customer_name, b.service_type_id, t.name AS service_type_name, b.status, b.notes, b.outcome, b.fee, b.late_cancel, b.cancel_reason, b.version
  FROM customer.booking b JOIN customer.expert_slot s ON s.tenant_id = b.tenant_id AND s.id = b.slot_id JOIN customer.customer c ON c.tenant_id = b.tenant_id AND c.id = b.customer_id JOIN customer.service_type t ON t.tenant_id = b.tenant_id AND t.id = b.service_type_id`;
const bview = (x: Record<string, unknown>): BookingView => ({
  id: x.id as string,
  bookingNo: x.booking_no as string,
  slotId: x.slot_id as string,
  expertUserId: x.expert_user_id as string,
  startsAt: new Date(x.starts_at as string).toISOString(),
  endsAt: new Date(x.ends_at as string).toISOString(),
  customerId: x.customer_id as string,
  customerName: x.customer_name as string | null,
  serviceTypeId: x.service_type_id as string,
  serviceTypeName: x.service_type_name as string,
  status: x.status as string,
  notes: x.notes as string | null,
  outcome: x.outcome as string | null,
  fee: String(x.fee),
  lateCancel: x.late_cancel as boolean,
  cancelReason: x.cancel_reason as string | null,
  version: x.version as number,
});
export async function getBooking(tx: Tx, id: string): Promise<BookingView> {
  assertId(id, 'booking');
  const r = await tx.query(`${BSEL} WHERE b.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('booking');
  return bview(r.rows[0]);
}
export async function listBookings(
  tx: Tx,
  f: { customerId?: string; expertUserId?: string; status?: string; from?: string; limit?: number; scope?: ScopeWho } = {},
): Promise<BookingView[]> {
  const p: unknown[] = [];
  const w: string[] = [];
  const add = (sql: string, v: unknown): void => {
    p.push(v);
    w.push(sql.replace('$?', `$${p.length}`));
  };
  if (f.customerId) add('b.customer_id::text = $?', f.customerId);
  if (f.expertUserId) add('s.expert_user_id::text = $?', f.expertUserId);
  if (f.status) add('b.status = $?', f.status);
  if (f.from) add('s.starts_at >= $?::timestamptz', f.from);
  if (f.scope) w.push(scopeFilter(f.scope, p, 'b.customer_id'));
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  return (await tx.query(`${BSEL} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY s.starts_at DESC LIMIT $${p.length}`, p)).rows.map(bview);
}
async function newBooking(
  tx: Tx,
  i: { slotId: string; customerId: string; serviceTypeId: string; notes: string | null },
  status: 'REQUESTED' | 'CONFIRMED',
): Promise<string> {
  await getCustomer(tx, i.customerId);
  const type = (await tx.query(`SELECT duration_minutes, fee, status FROM customer.service_type WHERE id = $1`, [i.serviceTypeId])).rows[0];
  if (!type) throw fieldError('serviceTypeId', 'is not a service type of this franchise');
  if (type.status !== 'ACTIVE') throw fieldError('serviceTypeId', 'the service type is inactive');
  const slot = (await tx.query(`SELECT starts_at, ends_at, status, expert_user_id FROM customer.expert_slot WHERE id = $1 FOR UPDATE`, [i.slotId])).rows[0];
  if (!slot || slot.status !== 'OPEN') throw fieldError('slotId', 'is not an open slot');
  if (Date.parse(slot.starts_at) <= Date.now()) throw fieldError('slotId', 'the slot has already started');
  if ((Date.parse(slot.ends_at) - Date.parse(slot.starts_at)) / 60_000 < type.duration_minutes)
    throw fieldError('serviceTypeId', `needs ${type.duration_minutes} minutes; the slot is shorter`);
  // one live booking per slot: checked here for a clear message, and by a unique index for the race
  if ((await tx.query(`SELECT 1 FROM customer.booking WHERE slot_id = $1 AND status IN ('REQUESTED','CONFIRMED')`, [i.slotId])).rowCount)
    throw new DomainError('SLOT_BOOKED', 'the slot is already booked', { errors: [{ field: 'slotId', message: 'the slot is already booked' }] });
  const id = uuidv7();
  const no = `BKG-${String(await nextCounter(tx, 'BOOKING')).padStart(5, '0')}`;
  await tx.query(
    `INSERT INTO customer.booking (tenant_id, id, booking_no, slot_id, customer_id, service_type_id, status, notes, fee, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, no, i.slotId, i.customerId, i.serviceTypeId, status, i.notes, type.fee, tx.ctx.actorId],
  );
  return id;
}
export async function createBooking(tx: Tx, body: unknown): Promise<BookingView> {
  const i = parseBooking(body);
  const id = await newBooking(tx, i, 'REQUESTED');
  await audit(tx, 'customer.booking.create', 'customer.booking', id, { customerId: i.customerId });
  await emit(tx, 'Booking', id, 'BookingRequested', { bookingId: id, customerId: i.customerId });
  return getBooking(tx, id);
}
export async function confirmBooking(tx: Tx, id: string): Promise<BookingView> {
  const b = await getBooking(tx, id);
  if (b.status !== 'REQUESTED') throw new DomainError('INVALID_TRANSITION', `a ${b.status.toLowerCase()} booking cannot be confirmed`);
  await tx.query(`UPDATE customer.booking SET status = 'CONFIRMED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'customer.booking.confirm', 'customer.booking', id, {});
  await emit(tx, 'Booking', id, 'BookingConfirmed', { bookingId: id, customerId: b.customerId, startsAt: b.startsAt });
  return getBooking(tx, id);
}
/** Cancellation is free until 4 hours before the start; later it is flagged as a late cancellation (UC-343). A reason is required. */
export async function cancelBooking(tx: Tx, id: string, body: unknown): Promise<BookingView> {
  const reason = typeof (body as Record<string, unknown> | null)?.reason === 'string' ? ((body as Record<string, string>).reason ?? '').trim() : '';
  if (reason.length < 3) throw fieldError('reason', 'is required');
  const b = await getBooking(tx, id);
  if (b.status !== 'REQUESTED' && b.status !== 'CONFIRMED')
    throw new DomainError('INVALID_TRANSITION', `a ${b.status.toLowerCase()} booking cannot be cancelled`);
  const late = hoursBetween(new Date().toISOString(), b.startsAt) < LATE_CANCEL_HOURS;
  await tx.query(`UPDATE customer.booking SET status = 'CANCELLED', late_cancel = $2, cancel_reason = $3, version = version + 1 WHERE id = $1`, [
    id,
    late,
    reason.slice(0, 300),
  ]);
  await audit(tx, 'customer.booking.cancel', 'customer.booking', id, { late });
  await emit(tx, 'Booking', id, 'BookingCancelled', { bookingId: id, customerId: b.customerId, late });
  return getBooking(tx, id);
}
export async function rescheduleBooking(tx: Tx, id: string, body: unknown): Promise<BookingView> {
  const slotId = (body as Record<string, unknown> | null)?.slotId;
  if (typeof slotId !== 'string') throw fieldError('slotId', 'is required');
  const b = await getBooking(tx, id);
  if (b.status !== 'REQUESTED' && b.status !== 'CONFIRMED')
    throw new DomainError('INVALID_TRANSITION', `a ${b.status.toLowerCase()} booking cannot be rescheduled`);
  const late = hoursBetween(new Date().toISOString(), b.startsAt) < LATE_CANCEL_HOURS;
  await tx.query(`UPDATE customer.booking SET status = 'CANCELLED', late_cancel = $2, cancel_reason = 'rescheduled', version = version + 1 WHERE id = $1`, [
    id,
    late,
  ]);
  const nid = await newBooking(tx, { slotId, customerId: b.customerId, serviceTypeId: b.serviceTypeId, notes: b.notes }, b.status as 'REQUESTED' | 'CONFIRMED');
  await audit(tx, 'customer.booking.reschedule', 'customer.booking', nid, { from: id });
  return getBooking(tx, nid);
}
export async function completeBooking(tx: Tx, id: string, body: unknown, status: 'COMPLETED' | 'NO_SHOW' = 'COMPLETED'): Promise<BookingView> {
  const outcome = typeof (body as Record<string, unknown> | null)?.outcome === 'string' ? ((body as Record<string, string>).outcome ?? '').trim() : '';
  if (status === 'COMPLETED' && !outcome) throw fieldError('outcome', 'record the outcome');
  const b = await getBooking(tx, id);
  if (b.status !== 'CONFIRMED')
    throw new DomainError('INVALID_TRANSITION', `only a confirmed booking can be ${status === 'COMPLETED' ? 'completed' : 'marked as no-show'}`);
  if (Date.parse(b.startsAt) > Date.now()) throw new DomainError('INVALID_TRANSITION', 'the booking has not started yet');
  await tx.query(`UPDATE customer.booking SET status = $2, outcome = $3, version = version + 1 WHERE id = $1`, [
    id,
    status,
    outcome ? outcome.slice(0, 1000) : null,
  ]);
  await audit(tx, `customer.booking.${status.toLowerCase()}`, 'customer.booking', id, {});
  return getBooking(tx, id);
}
/** Confirmed bookings starting within `hours` that have not been reminded yet - the feed for reminders (M14 sends them; `markBookingsReminded` stops a repeat). */
export async function bookingsNeedingReminder(tx: Tx, hours: number): Promise<BookingView[]> {
  const r = await tx.query(
    `${BSEL} WHERE b.status = 'CONFIRMED' AND b.reminder_at IS NULL AND s.starts_at > now() AND s.starts_at <= now() + ($1::int * interval '1 hour') ORDER BY s.starts_at`,
    [hours],
  );
  return r.rows.map(bview);
}
export async function markBookingsReminded(tx: Tx, ids: string[]): Promise<void> {
  if (ids.length) await tx.query(`UPDATE customer.booking SET reminder_at = now() WHERE id = ANY($1::uuid[])`, [ids]);
}
