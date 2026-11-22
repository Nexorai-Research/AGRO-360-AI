// Application observability storage and reports (platform.app_event). Written by the API on behalf of the signed-in user (never from a client-supplied identity), read by the
// franchise's own administrators (RLS pins every query to their franchise) and by the platform operator (all franchises, through the platform connection).
import { DomainError, uuidv7 } from '#kernel';
import type { PlatformTx, Tx } from '#kernel';

/** Reports only read: they run on a franchise connection (own rows) or on the platform connection (all rows). */
type Q = Tx | PlatformTx;
import { RETENTION_DAYS, SLOW_MS, splitVisits } from '../domain/observability.ts';
import type { AppEventInput, UserUsage } from '../domain/observability.ts';

const clampDays = (d: number): number => (Number.isInteger(d) ? Math.min(RETENTION_DAYS, Math.max(1, d)) : 30);
export { clampDays as observabilityDays };

/** Appends events for ONE franchise (the transaction's). Returns how many rows were written. */
export async function recordAppEvents(tx: Tx, events: readonly AppEventInput[]): Promise<number> {
  if (events.length === 0) return 0;
  const cols = 14;
  const values: unknown[] = [];
  const rows: string[] = [];
  for (const e of events) {
    const o = values.length;
    rows.push(`(${Array.from({ length: cols }, (_, i) => `$${o + i + 1}`).join(',')}, COALESCE($${o + cols + 1}::timestamptz, now()))`);
    values.push(
      tx.ctx.tenantId,
      uuidv7(),
      e.surface,
      e.eventType,
      e.severity,
      e.userId,
      e.userName,
      e.sessionKey,
      e.route,
      e.method,
      e.statusCode,
      e.durationMs,
      e.message,
      e.correlationId,
      e.occurredAt,
    );
  }
  const r = await tx.query(
    `INSERT INTO platform.app_event (tenant_id, id, surface, event_type, severity, user_id, user_name, session_key, route, method, status_code, duration_ms, message, correlation_id, occurred_at)
     VALUES ${rows.join(',')}`,
    values,
  );
  return r.rowCount ?? events.length;
}

/** Platform scope only: removes events older than the retention window. */
export async function purgeAppEvents(tx: Tx, days: number = RETENTION_DAYS): Promise<number> {
  const r = await tx.query(`DELETE FROM platform.app_event WHERE occurred_at < now() - make_interval(days => $1)`, [days]);
  return r.rowCount ?? 0;
}

export interface Scope {
  /** null = every franchise (platform connection only). A tenant connection is limited to its own franchise by row-level security whatever is passed. */
  tenantId: string | null;
  days: number;
  /** A chosen range instead of "the last N days": both are inclusive calendar days (UTC), already checked by the caller (see parseRange in the controller). */
  from?: string | null;
  until?: string | null;
}

export interface Totals {
  events: number;
  activeUsers: number;
  errors: number;
  warnings: number;
  slow: number;
  avgMs: number | null;
  p95Ms: number | null;
}
export interface UserRow extends UserUsage {
  userId: string;
  userName: string | null;
  topRoute: string | null;
}
export interface IssueRow {
  route: string;
  surface: string;
  errors: number;
  warnings: number;
  slow: number;
  users: number;
  lastAt: string;
  sample: string | null;
  status: number | null;
}

const n = (v: unknown): number => Number(v ?? 0);
const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v)));
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Only a checked calendar day is ever put into SQL text (the value cannot carry anything else). */
const day = (v: string): string => {
  if (!DAY.test(v) || Number.isNaN(Date.parse(v))) throw new Error('a range date must be a calendar day like 2026-11-20');
  return v;
};
/** The rows of the window: the last `days` days, or the chosen range. `$2` (the day count) is always referenced so the parameter list stays valid. */
const win = (s: Scope): string =>
  s.from && s.until
    ? `($1::uuid IS NULL OR tenant_id = $1) AND occurred_at >= DATE '${day(s.from)}' AND occurred_at < DATE '${day(s.until)}' + 1 AND $2::int >= 0`
    : `($1::uuid IS NULL OR tenant_id = $1) AND occurred_at >= now() - make_interval(days => $2)`;

export async function totals(tx: Q, s: Scope): Promise<Totals> {
  const r = await tx.query(
    `SELECT count(*) AS events, count(DISTINCT user_id) AS users,
            count(*) FILTER (WHERE severity = 'ERROR') AS errors,
            count(*) FILTER (WHERE severity = 'WARN' AND event_type <> 'SLOW') AS warnings,
            count(*) FILTER (WHERE event_type = 'SLOW' OR duration_ms >= ${SLOW_MS}) AS slow,
            avg(duration_ms) FILTER (WHERE event_type IN ('REQUEST','SLOW') ) AS avg_ms,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE event_type IN ('REQUEST','SLOW')) AS p95
       FROM platform.app_event WHERE ${win(s)}`,
    [s.tenantId, s.days],
  );
  const x = r.rows[0] as Record<string, unknown>;
  return { events: n(x.events), activeUsers: n(x.users), errors: n(x.errors), warnings: n(x.warnings), slow: n(x.slow), avgMs: nn(x.avg_ms), p95Ms: nn(x.p95) };
}

export async function bySurface(tx: Q, s: Scope) {
  const r = await tx.query(
    `SELECT surface, count(*) AS events, count(DISTINCT user_id) AS users, count(*) FILTER (WHERE severity = 'ERROR') AS errors, count(*) FILTER (WHERE severity = 'WARN') AS warnings
       FROM platform.app_event WHERE ${win(s)} GROUP BY surface ORDER BY surface`,
    [s.tenantId, s.days],
  );
  return r.rows.map((x: Record<string, unknown>) => ({
    surface: String(x.surface),
    events: n(x.events),
    users: n(x.users),
    errors: n(x.errors),
    warnings: n(x.warnings),
  }));
}

export async function daily(tx: Q, s: Scope) {
  const r = await tx.query(
    `SELECT d::date::text AS day, COALESCE(e.events, 0) AS events, COALESCE(e.users, 0) AS users, COALESCE(e.errors, 0) AS errors, COALESCE(e.warnings, 0) AS warnings
       FROM generate_series(${s.from && s.until ? `DATE '${day(s.from)}'` : `(now() AT TIME ZONE 'UTC')::date - ($2::int - 1)`}, ${s.from && s.until ? `DATE '${day(s.until)}'` : `(now() AT TIME ZONE 'UTC')::date`}, interval '1 day') d
       LEFT JOIN (
         SELECT (occurred_at AT TIME ZONE 'UTC')::date AS day, count(*) AS events, count(DISTINCT user_id) AS users,
                count(*) FILTER (WHERE severity = 'ERROR') AS errors, count(*) FILTER (WHERE severity = 'WARN') AS warnings
           FROM platform.app_event WHERE ${win(s)} GROUP BY 1
       ) e ON e.day = d::date
      ORDER BY d`,
    [s.tenantId, s.days],
  );
  return r.rows.map((x: Record<string, unknown>) => ({
    day: String(x.day),
    events: n(x.events),
    users: n(x.users),
    errors: n(x.errors),
    warnings: n(x.warnings),
  }));
}

const USER_SELECT = `
  SELECT user_id,
         (array_agg(user_name ORDER BY occurred_at DESC) FILTER (WHERE user_name IS NOT NULL))[1] AS user_name,
         count(*) AS events,
         count(*) FILTER (WHERE method IS NOT NULL) AS requests,
         count(*) FILTER (WHERE event_type = 'PAGE_VIEW') AS page_views,
         count(*) FILTER (WHERE severity = 'ERROR') AS errors,
         count(*) FILTER (WHERE severity = 'WARN' AND event_type <> 'SLOW') AS warnings,
         count(*) FILTER (WHERE event_type = 'SLOW' OR duration_ms >= ${SLOW_MS}) AS slow,
         count(*) FILTER (WHERE status_code = 403) AS denied,
         count(*) FILTER (WHERE status_code IN (400, 409, 422)) AS validation,
         avg(duration_ms) FILTER (WHERE event_type IN ('REQUEST','SLOW')) AS avg_ms,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE event_type IN ('REQUEST','SLOW')) AS p95,
         count(DISTINCT (occurred_at AT TIME ZONE 'UTC')::date) AS active_days,
         count(DISTINCT session_key) AS sessions,
         count(DISTINCT split_part(route, '/', 2)) FILTER (WHERE route IS NOT NULL AND route <> '/' AND event_type IN ('PAGE_VIEW','REQUEST','SLOW','WARNING','ERROR','ACTION')) AS areas,
         max(occurred_at) AS last_seen,
         array_agg(DISTINCT surface) AS surfaces,
         (array_agg(route ORDER BY occurred_at DESC) FILTER (WHERE event_type = 'PAGE_VIEW' AND route IS NOT NULL))[1] AS top_route
    FROM platform.app_event`;

function userRow(x: Record<string, unknown>): UserRow {
  return {
    userId: String(x.user_id),
    userName: (x.user_name as string | null) ?? null,
    events: n(x.events),
    requests: n(x.requests),
    pageViews: n(x.page_views),
    errors: n(x.errors),
    warnings: n(x.warnings),
    slow: n(x.slow),
    denied: n(x.denied),
    validation: n(x.validation),
    avgMs: nn(x.avg_ms),
    p95Ms: nn(x.p95),
    activeDays: n(x.active_days),
    sessions: n(x.sessions),
    distinctAreas: n(x.areas),
    lastSeen: x.last_seen ? new Date(x.last_seen as string | Date).toISOString() : null,
    surfaces: (x.surfaces as string[]) ?? [],
    topRoute: (x.top_route as string | null) ?? null,
  };
}

/** Usage per user in one franchise (or one given user when `userId` is set). Users with no events are NOT in the answer: the caller adds the people who have an account but did not appear. */
export async function userUsage(tx: Q, s: Scope, userId?: string): Promise<UserRow[]> {
  const r = await tx.query(
    `${USER_SELECT} WHERE ${win(s)} AND user_id IS NOT NULL ${userId ? 'AND user_id = $3' : ''} GROUP BY user_id ORDER BY count(*) DESC`,
    userId ? [s.tenantId, s.days, userId] : [s.tenantId, s.days],
  );
  return r.rows.map(userRow);
}

export async function topIssues(tx: Q, s: Scope, userId?: string, limit = 25): Promise<IssueRow[]> {
  const r = await tx.query(
    `SELECT route, surface,
            count(*) FILTER (WHERE severity = 'ERROR') AS errors,
            count(*) FILTER (WHERE severity = 'WARN' AND event_type <> 'SLOW') AS warnings,
            count(*) FILTER (WHERE event_type = 'SLOW') AS slow,
            count(DISTINCT user_id) AS users, max(occurred_at) AS last_at,
            (array_agg(message ORDER BY occurred_at DESC) FILTER (WHERE message IS NOT NULL))[1] AS sample,
            (array_agg(status_code ORDER BY occurred_at DESC) FILTER (WHERE status_code IS NOT NULL))[1] AS status
       FROM platform.app_event
      WHERE ${win(s)} AND (severity <> 'INFO' OR event_type = 'SLOW') ${userId ? 'AND user_id = $3' : ''}
      GROUP BY route, surface ORDER BY count(*) FILTER (WHERE severity = 'ERROR') DESC, count(*) DESC LIMIT ${Math.min(100, Math.max(1, limit))}`,
    userId ? [s.tenantId, s.days, userId] : [s.tenantId, s.days],
  );
  return r.rows.map((x: Record<string, unknown>) => ({
    route: String(x.route ?? '(unknown)'),
    surface: String(x.surface),
    errors: n(x.errors),
    warnings: n(x.warnings),
    slow: n(x.slow),
    users: n(x.users),
    lastAt: new Date(x.last_at as string | Date).toISOString(),
    sample: (x.sample as string | null) ?? null,
    status: nn(x.status),
  }));
}

export async function topPages(tx: Q, s: Scope, userId?: string, limit = 12) {
  const r = await tx.query(
    `SELECT route, count(*) AS views, count(DISTINCT user_id) AS users FROM platform.app_event
      WHERE ${win(s)} AND event_type = 'PAGE_VIEW' AND route IS NOT NULL ${userId ? 'AND user_id = $3' : ''}
      GROUP BY route ORDER BY count(*) DESC LIMIT ${Math.min(50, Math.max(1, limit))}`,
    userId ? [s.tenantId, s.days, userId] : [s.tenantId, s.days],
  );
  return r.rows.map((x: Record<string, unknown>) => ({ route: String(x.route), views: n(x.views), users: n(x.users) }));
}

/** Usage and health of every franchise (platform scope): who is using the product, who is struggling, who has gone quiet. */
export async function franchiseUsage(tx: Q, days: number, range?: { from: string; until: string } | null) {
  const r = await tx.query(
    `SELECT t.id, t.code, t.name, t.status,
            count(e.id) AS events, count(DISTINCT e.user_id) AS users,
            count(e.id) FILTER (WHERE e.severity = 'ERROR') AS errors,
            count(e.id) FILTER (WHERE e.severity = 'WARN' AND e.event_type <> 'SLOW') AS warnings,
            count(e.id) FILTER (WHERE e.event_type = 'SLOW') AS slow,
            count(e.id) FILTER (WHERE e.surface = 'WEB') AS web, count(e.id) FILTER (WHERE e.surface = 'API') AS api,
            count(e.id) FILTER (WHERE e.surface = 'WORKER') AS worker, count(e.id) FILTER (WHERE e.surface = 'MOBILE') AS mobile,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration_ms) FILTER (WHERE e.event_type IN ('REQUEST','SLOW')) AS p95,
            max(e.occurred_at) AS last_seen
       FROM platform.tenant t
       LEFT JOIN platform.app_event e ON e.tenant_id = t.id AND ${
         range
           ? `e.occurred_at >= DATE '${day(range.from)}' AND e.occurred_at < DATE '${day(range.until)}' + 1 AND $1::int >= 0`
           : 'e.occurred_at >= now() - make_interval(days => $1)'
       }
      WHERE t.status <> 'DRAFT'
      GROUP BY t.id, t.code, t.name, t.status ORDER BY count(e.id) DESC, t.code`,
    [days],
  );
  return r.rows.map((x: Record<string, unknown>) => ({
    tenantId: String(x.id),
    code: String(x.code),
    name: String(x.name),
    status: String(x.status),
    events: n(x.events),
    activeUsers: n(x.users),
    errors: n(x.errors),
    warnings: n(x.warnings),
    slow: n(x.slow),
    surfaces: { WEB: n(x.web), API: n(x.api), WORKER: n(x.worker), MOBILE: n(x.mobile) },
    p95Ms: nn(x.p95),
    lastSeen: x.last_seen ? new Date(x.last_seen as string | Date).toISOString() : null,
  }));
}

export interface JourneyStep {
  at: string;
  type: string;
  surface: string;
  route: string | null;
  status: number | null;
  durationMs: number | null;
  message: string | null;
  /** how many ordinary API calls were made after this step and before the next one */
  calls: number;
}
export interface Visit {
  start: string;
  end: string;
  minutes: number;
  events: number;
  errors: number;
  warnings: number;
  slow: number;
  surfaces: string[];
  steps: JourneyStep[];
}

/** How one user travelled through the system: visits (a pause over 30 minutes starts a new one), each a list of screens, actions and problems in order. Ordinary API calls are counted, not listed. */
export async function userJourney(tx: Q, s: Scope, userId: string, maxVisits = 20): Promise<{ visits: Visit[]; truncated: boolean }> {
  const r = await tx.query(
    `SELECT occurred_at, event_type, surface, route, status_code, duration_ms, message, severity FROM platform.app_event
      WHERE ${win(s)} AND user_id = $3 ORDER BY occurred_at DESC, id DESC LIMIT 3000`,
    [s.tenantId, s.days, userId],
  );
  const rows = (r.rows as Record<string, unknown>[]).reverse().map((x) => ({
    at: new Date(x.occurred_at as string | Date).toISOString(),
    type: String(x.event_type),
    surface: String(x.surface),
    route: (x.route as string | null) ?? null,
    status: nn(x.status_code),
    durationMs: nn(x.duration_ms),
    message: (x.message as string | null) ?? null,
    severity: String(x.severity),
  }));
  const all = splitVisits(rows);
  const visits: Visit[] = all.slice(-maxVisits).map((evs) => {
    const steps: JourneyStep[] = [];
    for (const e of evs) {
      if (e.type === 'REQUEST') {
        const last = steps[steps.length - 1];
        if (last) last.calls++;
        else steps.push({ at: e.at, type: 'REQUEST', surface: e.surface, route: e.route, status: e.status, durationMs: e.durationMs, message: null, calls: 1 });
        continue;
      }
      steps.push({ at: e.at, type: e.type, surface: e.surface, route: e.route, status: e.status, durationMs: e.durationMs, message: e.message, calls: 0 });
    }
    const start = evs[0]!.at;
    const end = evs[evs.length - 1]!.at;
    return {
      start,
      end,
      minutes: Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 60_000)),
      events: evs.length,
      errors: evs.filter((e) => e.severity === 'ERROR').length,
      warnings: evs.filter((e) => e.severity === 'WARN' && e.type !== 'SLOW').length,
      slow: evs.filter((e) => e.type === 'SLOW').length,
      surfaces: [...new Set(evs.map((e) => e.surface))],
      steps: steps.slice(0, 120),
    };
  });
  return { visits: visits.reverse(), truncated: all.length > maxVisits };
}

// ---- what an administrator decided about a trouble spot ---------------------------------------------------------------------------------------------------------
export const ISSUE_STATUSES = ['ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export interface IssueState {
  surface: string;
  route: string;
  status: IssueStatus;
  note: string | null;
  updatedAt: string;
}
const SURFACES = ['WEB', 'API', 'WORKER', 'MOBILE'];
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

/** The administrator's decisions for this franchise (RLS pins the rows to it). */
export async function listIssueStates(tx: Tx): Promise<IssueState[]> {
  const r = await tx.query(`SELECT surface, route, status, note, updated_at FROM platform.issue_state`);
  return r.rows.map((x: Record<string, unknown>) => ({
    surface: String(x.surface),
    route: String(x.route),
    status: x.status as IssueStatus,
    note: (x.note as string | null) ?? null,
    updatedAt: new Date(x.updated_at as string | Date).toISOString(),
  }));
}

/** Records a decision about one trouble spot (replaces an earlier one). */
export async function saveIssueState(tx: Tx, input: unknown): Promise<IssueState> {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['surface', 'route', 'status', 'note'].includes(k)) throw bad(k, 'is not a known field');
  if (typeof b.surface !== 'string' || !SURFACES.includes(b.surface)) throw bad('surface', 'must be WEB, API, WORKER or MOBILE');
  if (typeof b.route !== 'string' || b.route.length < 1 || b.route.length > 200) throw bad('route', 'must be 1 to 200 characters');
  if (typeof b.status !== 'string' || !(ISSUE_STATUSES as readonly string[]).includes(b.status)) throw bad('status', 'must be ACKNOWLEDGED, RESOLVED or DISMISSED');
  const note = b.note === undefined || b.note === null || b.note === '' ? null : b.note;
  if (note !== null && (typeof note !== 'string' || note.length > 500)) throw bad('note', 'must be at most 500 characters');
  await tx.query(
    `INSERT INTO platform.issue_state (tenant_id, surface, route, status, note, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, surface, route) DO UPDATE SET status = EXCLUDED.status, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [b.surface, b.route, b.status, note, tx.ctx.actorId],
  );
  const r = (await listIssueStates(tx)).find((x) => x.surface === b.surface && x.route === b.route);
  return r!;
}

/** Forgets the decision: the spot is open again (and listed again if it was dismissed). */
export async function clearIssueState(tx: Tx, surface: unknown, route: unknown): Promise<{ cleared: boolean }> {
  if (typeof surface !== 'string' || !SURFACES.includes(surface)) throw bad('surface', 'must be WEB, API, WORKER or MOBILE');
  if (typeof route !== 'string' || route.length < 1 || route.length > 200) throw bad('route', 'must be 1 to 200 characters');
  const r = await tx.query(`DELETE FROM platform.issue_state WHERE surface = $1 AND route = $2`, [surface, route]);
  return { cleared: (r.rowCount ?? 0) > 0 };
}
