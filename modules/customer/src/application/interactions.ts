import { createHash } from 'node:crypto';
import { scopeFilter } from './scope.ts';
import type { ScopeWho } from './scope.ts';
import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { getUser } from '#identity';
import { MAX_PHOTOS, parseInteraction } from '../domain/crm.ts';
import type { PhotoInput } from '../domain/crm.ts';
import { assertId, audit, emit, fieldError, notFound, staleVersion, today } from './common.ts';
import { getCustomer } from './customers.ts';
import { customerAliases } from './merge.ts';

// UC-149 interactions and field visits (with up to 5 photos and a follow-up that becomes a task), and the follow-up tasks themselves. An interaction is a record of something that
// happened, so it is append-only; the follow-up task is what moves (open -> done / cancelled).

export type AttachmentOwner = 'INTERACTION' | 'COMPLAINT' | 'SERVICE_CASE';
export interface AttachmentView {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}
export async function saveAttachments(tx: Tx, owner: AttachmentOwner, ownerId: string, photos: PhotoInput[]): Promise<void> {
  if (!photos.length) return;
  const have = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM customer.attachment WHERE owner_type = $1 AND owner_id = $2`, [owner, ownerId]);
  if (Number(have.rows[0]!.n) + photos.length > MAX_PHOTOS) throw fieldError('photos', `at most ${MAX_PHOTOS} photos`);
  for (const p of photos)
    await tx.query(
      `INSERT INTO customer.attachment (tenant_id, id, owner_type, owner_id, filename, content_type, size_bytes, sha256, content, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        uuidv7(),
        owner,
        ownerId,
        p.filename,
        p.contentType,
        p.bytes.length,
        createHash('sha256').update(p.bytes).digest('hex'),
        Buffer.from(p.bytes),
        tx.ctx.actorId,
      ],
    );
}
export async function listAttachments(tx: Tx, owner: AttachmentOwner, ownerIds: string[]): Promise<Map<string, AttachmentView[]>> {
  const m = new Map<string, AttachmentView[]>();
  if (!ownerIds.length) return m;
  const r = await tx.query(
    `SELECT id, owner_id, filename, content_type, size_bytes FROM customer.attachment WHERE owner_type = $1 AND owner_id = ANY($2::uuid[]) ORDER BY created_at, id`,
    [owner, ownerIds],
  );
  for (const x of r.rows) {
    const k = x.owner_id as string;
    m.set(k, [
      ...(m.get(k) ?? []),
      { id: x.id as string, filename: x.filename as string, contentType: x.content_type as string, sizeBytes: x.size_bytes as number },
    ]);
  }
  return m;
}
/** One photo as base64 (photos are protected: only people who can see the owner record get here). */
export async function getAttachment(
  tx: Tx,
  owner: AttachmentOwner,
  ownerId: string,
  id: string,
): Promise<{ filename: string; contentType: string; contentBase64: string }> {
  assertId(id, 'photo');
  const r = (
    await tx.query(`SELECT filename, content_type, content FROM customer.attachment WHERE id = $1 AND owner_type = $2 AND owner_id = $3`, [id, owner, ownerId])
  ).rows[0];
  if (!r) throw notFound('photo');
  return { filename: r.filename, contentType: r.content_type, contentBase64: (r.content as Buffer).toString('base64') };
}

export interface InteractionView {
  id: string;
  customerId: string;
  kind: string;
  occurredAt: string;
  notes: string;
  cropIssue: string | null;
  advice: string | null;
  geoLat: string | null;
  geoLng: string | null;
  followUpOn: string | null;
  officerUserId: string | null;
  photos: AttachmentView[];
  /** a correction changed the text shown (the original stays on record) */
  corrected: boolean;
  /** the entry was made in error; shown struck out */
  voided: boolean;
  correctionReason: string | null;
}
const ICOLS = `id, customer_id, kind, occurred_at, notes, crop_issue, advice, geo_lat, geo_lng, to_char(follow_up_on,'YYYY-MM-DD') AS follow_up_on, officer_user_id`;
async function iviews(tx: Tx, rows: Record<string, unknown>[], showGeo: boolean): Promise<InteractionView[]> {
  const photos = await listAttachments(
    tx,
    'INTERACTION',
    rows.map((r) => r.id as string),
  );
  // the latest correction of each entry sits over the original text
  const fixes = new Map<string, Record<string, any>>();
  if (rows.length) {
    const c = await tx.query<Record<string, any>>(
      `SELECT DISTINCT ON (interaction_id) interaction_id::text AS interaction_id, action, notes, crop_issue, advice, reason
         FROM customer.interaction_correction WHERE interaction_id = ANY($1::uuid[]) ORDER BY interaction_id, created_at DESC, id DESC`,
      [rows.map((r) => r.id as string)],
    );
    for (const x of c.rows) fixes.set(x.interaction_id, x);
  }
  return rows.map((r) => {
    const fix = fixes.get(r.id as string);
    const edit = fix?.action === 'EDIT' ? fix : null;
    return {
      id: r.id as string,
      customerId: r.customer_id as string,
      kind: r.kind as string,
      occurredAt: new Date(r.occurred_at as string).toISOString(),
      notes: (edit ? edit.notes : r.notes) as string,
      cropIssue: (edit ? edit.crop_issue : r.crop_issue) as string | null,
      advice: (edit ? edit.advice : r.advice) as string | null,
      corrected: Boolean(edit),
      voided: fix?.action === 'VOID',
      correctionReason: (fix?.reason as string | undefined) ?? null,
      geoLat: showGeo && r.geo_lat !== null ? String(r.geo_lat) : null,
      geoLng: showGeo && r.geo_lng !== null ? String(r.geo_lng) : null,
      followUpOn: r.follow_up_on as string | null,
      officerUserId: r.officer_user_id as string | null,
      photos: photos.get(r.id as string) ?? [],
    };
  });
}
export async function listInteractions(tx: Tx, customerId: string, o: { limit?: number; showGeo?: boolean } = {}): Promise<InteractionView[]> {
  await getCustomer(tx, customerId);
  const r = await tx.query(`SELECT ${ICOLS} FROM customer.interaction WHERE customer_id = ANY($1::uuid[]) ORDER BY occurred_at DESC, id DESC LIMIT $2`, [
    await customerAliases(tx, customerId),
    Math.min(Math.max(o.limit ?? 100, 1), 500),
  ]);
  return iviews(tx, r.rows, o.showGeo ?? false);
}
async function ownInteraction(tx: Tx, customerId: string, interactionId: string): Promise<void> {
  assertId(interactionId, 'interaction');
  const r = await tx.query(`SELECT 1 FROM customer.interaction WHERE id = $1 AND customer_id = ANY($2::uuid[])`, [
    interactionId,
    await customerAliases(tx, customerId),
  ]);
  if (!r.rowCount) throw notFound('interaction');
}
/** An entry made in error stays struck out: a later correction would silently bring it back, so neither a second void nor an edit is accepted. */
async function assertNotVoided(tx: Tx, interactionId: string): Promise<void> {
  const r = await tx.query(`SELECT 1 FROM customer.interaction_correction WHERE interaction_id = $1 AND action = 'VOID' LIMIT 1`, [interactionId]);
  if (r.rowCount) throw new DomainError('INVALID_TRANSITION', 'this entry was marked as made in error and can no longer be changed');
}
function reasonOf(body: Record<string, unknown>): string {
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 300) throw fieldError('reason', 'say why in 3 to 300 characters');
  return reason;
}
/** Corrects the text of a logged call or visit. The original row is untouched; a correction row (with the reason) is added and shown over it. */
export async function correctInteraction(
  tx: Tx,
  customerId: string,
  interactionId: string,
  body: unknown,
  who: { userId: string | null },
): Promise<InteractionView> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  await getCustomer(tx, customerId);
  await ownInteraction(tx, customerId, interactionId);
  await assertNotVoided(tx, interactionId);
  const notes = typeof b.notes === 'string' ? b.notes.trim() : '';
  if (!notes || notes.length > 2000) throw fieldError('notes', 'is required (up to 2000 characters)');
  const cropIssue = typeof b.cropIssue === 'string' && b.cropIssue.trim() ? b.cropIssue.trim().slice(0, 500) : null;
  const advice = typeof b.advice === 'string' && b.advice.trim() ? b.advice.trim().slice(0, 1000) : null;
  const reason = reasonOf(b);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.interaction_correction (tenant_id, id, customer_id, interaction_id, action, notes, crop_issue, advice, reason, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,'EDIT',$4,$5,$6,$7,$8)`,
    [id, customerId, interactionId, notes, cropIssue, advice, reason, who.userId],
  );
  await audit(tx, 'customer.interaction.correct', 'customer.interaction', interactionId, { customerId, reason });
  return (await listInteractions(tx, customerId, { limit: 500 })).find((x) => x.id === interactionId)!;
}
/** Marks a logged call or visit as made in error (it stays on record, struck out, with the reason). */
export async function voidInteraction(
  tx: Tx,
  customerId: string,
  interactionId: string,
  body: unknown,
  who: { userId: string | null },
): Promise<InteractionView> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  await getCustomer(tx, customerId);
  await ownInteraction(tx, customerId, interactionId);
  await assertNotVoided(tx, interactionId);
  const reason = reasonOf(b);
  await tx.query(
    `INSERT INTO customer.interaction_correction (tenant_id, id, customer_id, interaction_id, action, reason, created_by) VALUES (shared.current_tenant(), $1,$2,$3,'VOID',$4,$5)`,
    [uuidv7(), customerId, interactionId, reason, who.userId],
  );
  await audit(tx, 'customer.interaction.void', 'customer.interaction', interactionId, { customerId, reason });
  return (await listInteractions(tx, customerId, { limit: 500 })).find((x) => x.id === interactionId)!;
}
/** Logs a call, visit or shop visit. A follow-up date creates a task for the person who logged it (UC-149: "Follow-up creates a task"). */
export async function createInteraction(tx: Tx, customerId: string, body: unknown, who: { userId: string | null }): Promise<InteractionView> {
  const i = parseInteraction(body);
  await getCustomer(tx, customerId);
  const t = await today(tx);
  if (i.occurredOn && i.occurredOn > t) throw fieldError('occurredOn', 'cannot be in the future');
  if (i.followUpOn && i.followUpOn < (i.occurredOn ?? t)) throw fieldError('followUpOn', 'cannot be before the interaction');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.interaction (tenant_id, id, customer_id, kind, occurred_at, notes, crop_issue, advice, geo_lat, geo_lng, follow_up_on, officer_user_id, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3, COALESCE($4::date::timestamptz, now()), $5,$6,$7,$8,$9,$10::date,$11,$12)`,
    [
      id,
      customerId,
      i.kind,
      i.occurredOn ?? null,
      i.notes,
      i.cropIssue,
      i.advice,
      i.geo?.lat ?? null,
      i.geo?.lng ?? null,
      i.followUpOn,
      who.userId,
      tx.ctx.actorId,
    ],
  );
  await saveAttachments(tx, 'INTERACTION', id, i.photos);
  if (i.followUpOn)
    await createTask(tx, {
      customerId,
      sourceType: 'INTERACTION',
      sourceId: id,
      title: `Follow up (${i.kind.toLowerCase().replace('_', ' ')}): ${i.notes.slice(0, 80)}`,
      dueOn: i.followUpOn,
      assigneeUserId: who.userId,
    });
  await audit(tx, 'customer.interaction.create', 'customer.interaction', id, { customerId, kind: i.kind });
  return (await iviews(tx, (await tx.query(`SELECT ${ICOLS} FROM customer.interaction WHERE id = $1`, [id])).rows, true))[0]!;
}
export async function interactionPhoto(tx: Tx, customerId: string, interactionId: string, photoId: string) {
  assertId(interactionId, 'interaction');
  if (
    !(
      await tx.query(`SELECT 1 FROM customer.interaction WHERE id = $1 AND customer_id = ANY($2::uuid[])`, [
        interactionId,
        await customerAliases(tx, customerId),
      ])
    ).rowCount
  )
    throw notFound('interaction');
  return getAttachment(tx, 'INTERACTION', interactionId, photoId);
}

// ---- follow-up tasks -----------------------------------------------------------------------------------------------------------------------------------------------------
export interface TaskView {
  id: string;
  customerId: string;
  customerName: string | null;
  sourceType: string;
  sourceId: string;
  title: string;
  dueOn: string;
  assigneeUserId: string | null;
  status: string;
  overdue: boolean;
  doneAt: string | null;
  version: number;
}
export async function createTask(
  tx: Tx,
  t: {
    customerId: string;
    sourceType: 'INTERACTION' | 'SERVICE_CASE' | 'COMPLAINT' | 'BOOKING';
    sourceId: string;
    title: string;
    dueOn: string;
    assigneeUserId: string | null;
  },
): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.follow_up_task (tenant_id, id, customer_id, source_type, source_id, title, due_on, assignee_user_id, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6::date,$7,$8)`,
    [id, t.customerId, t.sourceType, t.sourceId, t.title.slice(0, 200), t.dueOn, t.assigneeUserId, tx.ctx.actorId],
  );
  await emit(tx, 'FollowUpTask', id, 'FollowUpTaskCreated', { taskId: id, customerId: t.customerId, dueOn: t.dueOn });
  return id;
}
export async function listTasks(
  tx: Tx,
  f: { assigneeUserId?: string; status?: string; customerId?: string; dueBefore?: string; limit?: number; scope?: ScopeWho } = {},
): Promise<TaskView[]> {
  const p: unknown[] = [await today(tx)];
  const w: string[] = [];
  const add = (sql: string, v: unknown): void => {
    p.push(v);
    w.push(sql.replace('$?', `$${p.length}`));
  };
  if (f.assigneeUserId) add('t.assignee_user_id::text = $?', f.assigneeUserId);
  if (f.status) add('t.status = $?', f.status);
  if (f.customerId) add('t.customer_id::text = $?', f.customerId);
  if (f.dueBefore) add('t.due_on <= $?::date', f.dueBefore);
  if (f.scope) w.push(scopeFilter(f.scope, p, 't.customer_id'));
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(
    `SELECT t.id, t.customer_id, c.name AS customer_name, t.source_type, t.source_id, t.title, to_char(t.due_on,'YYYY-MM-DD') AS due_on, t.assignee_user_id, t.status, t.done_at, t.version,
            (t.status = 'OPEN' AND t.due_on < $1::date) AS overdue
       FROM customer.follow_up_task t JOIN customer.customer c ON c.tenant_id = t.tenant_id AND c.id = t.customer_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
      ORDER BY (t.status = 'OPEN') DESC, t.due_on, t.id LIMIT $${p.length}`,
    p,
  );
  return r.rows.map((x) => ({
    id: x.id as string,
    customerId: x.customer_id as string,
    customerName: x.customer_name as string | null,
    sourceType: x.source_type as string,
    sourceId: x.source_id as string,
    title: x.title as string,
    dueOn: x.due_on as string,
    assigneeUserId: x.assignee_user_id as string | null,
    status: x.status as string,
    overdue: x.overdue as boolean,
    doneAt: x.done_at ? new Date(x.done_at as string).toISOString() : null,
    version: x.version as number,
  }));
}
export async function completeTask(tx: Tx, id: string, body: unknown, status: 'DONE' | 'CANCELLED' = 'DONE'): Promise<TaskView> {
  assertId(id, 'task');
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) : null;
  const cur = (await tx.query(`SELECT status, version FROM customer.follow_up_task WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('task');
  if (cur.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', `the task is already ${String(cur.status).toLowerCase()}`);
  await tx.query(`UPDATE customer.follow_up_task SET status = $2, done_at = now(), done_note = $3, version = version + 1 WHERE id = $1`, [id, status, note]);
  await audit(tx, 'customer.task.done', 'customer.follow_up_task', id, { status });
  const out = (await listTasks(tx, {})).find((x) => x.id === id);
  if (!out) throw notFound('task');
  return out;
}
export async function reassignTask(tx: Tx, id: string, assigneeUserId: string, expectedVersion: number): Promise<TaskView> {
  assertId(id, 'task');
  if (!UUID_RE.test(assigneeUserId)) throw fieldError('assigneeUserId', 'must be an id (uuid)');
  try {
    await getUser(tx, assigneeUserId);
  } catch {
    throw fieldError('assigneeUserId', 'is not a user of this franchise');
  }
  const cur = (await tx.query(`SELECT status, version FROM customer.follow_up_task WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('task');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', 'only an open task can be reassigned');
  await tx.query(`UPDATE customer.follow_up_task SET assignee_user_id = $2, version = version + 1 WHERE id = $1`, [id, assigneeUserId]);
  await audit(tx, 'customer.task.assign', 'customer.follow_up_task', id, { assigneeUserId });
  return (await listTasks(tx, {})).find((x) => x.id === id)!;
}
