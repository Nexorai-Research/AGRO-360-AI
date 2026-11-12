// Scheduled work and its delivery (UC-371, UC-374, UC-385, UC-389): once-a-day job claims, the in-app inbox and the snooze of a digest item. Persists in schema `ai` only.
// The inbox is the delivery channel that exists today: the franchise has no staff-messaging provider (M14 sends to customers, and no provider is configured), so a notice waits in the app for
// the people who may see it. Who sees a notice is decided when it is READ (permission and branch), never when it is made.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { asViewer } from './governance.ts';
import type { Viewer } from './governance.ts';

const fail = (code: string, message: string): DomainError => new DomainError(code, message);

// ---- once-a-day job claims --------------------------------------------------------------------------------------------------------------------------------------
export const JOBS = [
  'DAILY_SCAN',
  'DRIFT_SCAN',
  'ACCURACY_SNAPSHOT',
  'CASE_REMINDERS',
  'CREDIT_SNAPSHOT',
  'PRICE_SCAN',
  'QUALITY_SNAPSHOT',
  'SHADOW_FORECAST',
  'WEEKLY_INSIGHTS',
  'WEATHER_SCAN',
] as const;
export type JobName = (typeof JOBS)[number];
/** Claims `job` for this branch and day. Returns the run id, or null when it already ran today (the scheduler passes every few minutes; the daily work happens once). */
export async function claimJob(tx: Tx, job: JobName, branchId: string | null, day: string, forced = false): Promise<string | null> {
  const id = uuidv7();
  const r = await tx.query(
    `INSERT INTO ai.job_run (tenant_id, id, job, branch_id, run_on, outcome, forced) VALUES (shared.current_tenant(), $1, $2, $3, $4::date, 'OK', $5)
     ON CONFLICT DO NOTHING RETURNING id`,
    [id, job, branchId, day, forced],
  );
  return r.rows[0] ? id : null;
}
/** Records how the job ended. A failed job releases its claim (outcome ERROR is outside the once-a-day index), so the next pass tries again. */
export async function finishJob(tx: Tx, id: string, outcome: 'OK' | 'ERROR', detail: Record<string, unknown>): Promise<void> {
  await tx.query(`UPDATE ai.job_run SET outcome = $2, detail = $3::jsonb, finished_at = now() WHERE id = $1`, [id, outcome, JSON.stringify(detail)]);
}
export interface JobRun {
  id: string;
  job: string;
  branchId: string | null;
  runOn: string;
  outcome: string;
  forced: boolean;
  detail: Record<string, unknown>;
  startedAt: string;
  finishedAt: string | null;
}
export async function listJobRuns(tx: Tx, limit = 50): Promise<JobRun[]> {
  const r = await tx.query<Record<string, any>>(
    `SELECT id, job, branch_id, to_char(run_on,'YYYY-MM-DD') AS run_on, outcome, forced, detail, started_at, finished_at FROM ai.job_run ORDER BY started_at DESC, id LIMIT $1`,
    [Math.min(Math.max(limit, 1), 200)],
  );
  return r.rows.map((x) => ({
    id: x.id,
    job: x.job,
    branchId: x.branch_id,
    runOn: x.run_on,
    outcome: x.outcome,
    forced: x.forced,
    detail: x.detail,
    startedAt: new Date(x.started_at).toISOString(),
    finishedAt: x.finished_at ? new Date(x.finished_at).toISOString() : null,
  }));
}

// ---- inbox ---------------------------------------------------------------------------------------------------------------------------------------------------------
export interface NewNotice {
  kind: 'DIGEST' | 'CASE_OVERDUE' | 'CASH_FLOW' | 'DRIFT' | 'WEEKLY' | 'WEATHER';
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  title: string;
  body: string;
  link: string | null;
  branchId: string | null;
  needsPermission: string | null;
  dedupeKey: string;
}
/** Makes a notice once per dedupe key (a job run twice makes it once). Returns true when it was new. */
export async function notify(tx: Tx, n: NewNotice): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO ai.notification (tenant_id, id, kind, severity, title, body, link, branch_id, needs_permission, dedupe_key)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING RETURNING id`,
    [uuidv7(), n.kind, n.severity, n.title.slice(0, 200), n.body.slice(0, 2000), n.link, n.branchId, n.needsPermission, n.dedupeKey],
  );
  return r.rows.length > 0;
}
export interface Notice {
  id: string;
  kind: string;
  severity: string;
  title: string;
  body: string;
  link: string | null;
  branchId: string | null;
  createdAt: string;
  read: boolean;
}
const NCOLS = `n.id, n.kind, n.severity, n.title, n.body, n.link, n.branch_id, n.created_at, (r.user_id IS NOT NULL) AS read`;
const VISIBLE = `($1::uuid[] IS NULL OR n.branch_id IS NULL OR n.branch_id = ANY($1::uuid[])) AND ($2::text[] IS NULL OR n.needs_permission IS NULL OR n.needs_permission = ANY($2::text[]))`;
const nview = (x: Record<string, any>): Notice => ({
  id: x.id,
  kind: x.kind,
  severity: x.severity,
  title: x.title,
  body: x.body,
  link: x.link,
  branchId: x.branch_id,
  createdAt: new Date(x.created_at).toISOString(),
  read: x.read,
});
const userOf = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
/** The notices this person may see (their branches and permissions), unread first, newest first, with how many are unread. */
export async function inbox(tx: Tx, who: Viewer, f: { unreadOnly?: boolean; limit?: number } = {}): Promise<{ unread: number; items: Notice[] }> {
  const v = asViewer(who);
  const args = [v.scope && v.scope.length ? v.scope : null, v.perms ? [...v.perms] : null, userOf(tx)];
  const rows = await tx.query<Record<string, any>>(
    `SELECT ${NCOLS} FROM ai.notification n LEFT JOIN ai.notification_read r ON r.tenant_id = n.tenant_id AND r.notification_id = n.id AND r.user_id = $3
      WHERE ${VISIBLE} AND ($4::boolean IS NOT TRUE OR r.user_id IS NULL) ORDER BY (r.user_id IS NULL) DESC, n.created_at DESC, n.id LIMIT $5`,
    [...args, f.unreadOnly ?? false, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  const c = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM ai.notification n LEFT JOIN ai.notification_read r ON r.tenant_id = n.tenant_id AND r.notification_id = n.id AND r.user_id = $3 WHERE ${VISIBLE} AND r.user_id IS NULL`,
    args,
  );
  return { unread: Number(c.rows[0]!.n), items: rows.rows.map(nview) };
}
export async function markRead(tx: Tx, who: Viewer, id: string): Promise<void> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'notice not found');
  const v = asViewer(who);
  const r = await tx.query(`SELECT 1 FROM ai.notification n WHERE n.id = $3 AND ${VISIBLE}`, [
    v.scope && v.scope.length ? v.scope : null,
    v.perms ? [...v.perms] : null,
    id,
  ]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'notice not found'); // a notice the person may not see is the same as one that does not exist
  await tx.query(`INSERT INTO ai.notification_read (tenant_id, notification_id, user_id) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT DO NOTHING`, [
    id,
    userOf(tx),
  ]);
}
export async function markAllRead(tx: Tx, who: Viewer): Promise<number> {
  const v = asViewer(who);
  const r = await tx.query(
    `INSERT INTO ai.notification_read (tenant_id, notification_id, user_id)
     SELECT shared.current_tenant(), n.id, $3 FROM ai.notification n WHERE ${VISIBLE} ON CONFLICT DO NOTHING RETURNING notification_id`,
    [v.scope && v.scope.length ? v.scope : null, v.perms ? [...v.perms] : null, userOf(tx)],
  );
  return r.rows.length;
}

// ---- snooze --------------------------------------------------------------------------------------------------------------------------------------------------------
export interface Snooze {
  dedupeKey: string;
  untilDate: string;
  reason: string;
  snoozedBy: string;
}
/** Hides one digest item for 1 to 30 days with a reason. Snoozing again moves the date. The item comes back by itself. */
export async function snoozeItem(tx: Tx, body: { dedupeKey?: unknown; days?: unknown; reason?: unknown }): Promise<Snooze> {
  if (typeof body.dedupeKey !== 'string' || !/^[A-Z_]+:[\w:.-]{1,150}$/.test(body.dedupeKey))
    throw fail('VALIDATION_FAILED', 'dedupeKey: the key of a digest item');
  if (typeof body.days !== 'number' || !Number.isInteger(body.days) || body.days < 1 || body.days > 30)
    throw fail('VALIDATION_FAILED', 'days: a whole number from 1 to 30');
  if (typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 300)
    throw fail('VALIDATION_FAILED', 'reason: 3 to 300 characters');
  const r = await tx.query<{ until: string }>(
    `INSERT INTO ai.digest_snooze (tenant_id, dedupe_key, until_date, reason, snoozed_by) VALUES (shared.current_tenant(), $1, (now() AT TIME ZONE 'Asia/Kolkata')::date + $2::int, $3, $4)
     ON CONFLICT (tenant_id, dedupe_key) DO UPDATE SET until_date = excluded.until_date, reason = excluded.reason, snoozed_by = excluded.snoozed_by, created_at = now()
     RETURNING to_char(until_date,'YYYY-MM-DD') AS until`,
    [body.dedupeKey, body.days, body.reason.trim(), userOf(tx)],
  );
  await writeAudit(tx, { action: 'ai.digest.snooze', targetType: 'ai.digest_snooze', detail: { key: body.dedupeKey, days: body.days } });
  return { dedupeKey: body.dedupeKey, untilDate: r.rows[0]!.until, reason: body.reason.trim(), snoozedBy: userOf(tx) };
}
export async function unsnoozeItem(tx: Tx, dedupeKey: unknown): Promise<void> {
  if (typeof dedupeKey !== 'string') throw fail('VALIDATION_FAILED', 'dedupeKey: required');
  const r = await tx.query(`DELETE FROM ai.digest_snooze WHERE dedupe_key = $1 RETURNING dedupe_key`, [dedupeKey]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'that item is not snoozed');
  await writeAudit(tx, { action: 'ai.digest.unsnooze', targetType: 'ai.digest_snooze', detail: { key: dedupeKey } });
}
export async function listSnoozes(tx: Tx): Promise<Snooze[]> {
  const r = await tx.query<Record<string, any>>(
    `SELECT dedupe_key, to_char(until_date,'YYYY-MM-DD') AS until, reason, snoozed_by FROM ai.digest_snooze WHERE until_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY until_date, dedupe_key`,
  );
  return r.rows.map((x) => ({ dedupeKey: x.dedupe_key, untilDate: x.until, reason: x.reason, snoozedBy: x.snoozed_by }));
}
/** Keys hidden today (a snooze lasts through its end date). */
export async function activeSnoozeKeys(tx: Tx): Promise<Set<string>> {
  return new Set((await listSnoozes(tx)).map((s) => s.dedupeKey));
}
