// Application observability rules that need no database: what a client may report, how a route is normalised so it can be grouped, and how a user's
// usage is turned into a plain-words performance profile (adoption level, signals, what to ask, whether training is needed).
// Everything here is pure so it can be tested without a franchise, a clock or a connection.

export const SURFACES = ['WEB', 'API', 'WORKER', 'MOBILE'] as const;
export type Surface = (typeof SURFACES)[number];
export const EVENT_TYPES = ['PAGE_VIEW', 'REQUEST', 'ACTION', 'ERROR', 'WARNING', 'SLOW'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export type Severity = 'INFO' | 'WARN' | 'ERROR';

/** A request slower than this is "slow" for the user (the API's own answer time; the screen adds its own render time for page views). */
export const SLOW_MS = 2000;
/** Rows are kept this many days; the purge removes older ones and the screens never ask for more. */
export const RETENTION_DAYS = 90;
/** A pause longer than this ends a visit and the next event starts a new one. */
export const SESSION_GAP_MS = 30 * 60 * 1000;

export interface AppEventInput {
  surface: Surface;
  eventType: EventType;
  severity: Severity;
  userId: string | null;
  userName: string | null;
  sessionKey: string | null;
  route: string | null;
  method: string | null;
  statusCode: number | null;
  durationMs: number | null;
  message: string | null;
  correlationId: string | null;
  occurredAt: string | null;
}

const UUID_ANY = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** `/api/v1/customers/0190...?x=1` -> `/customers/:id`. The query string is dropped (it can hold names or numbers) and ids become `:id` so one screen is one route. */
export function normaliseRoute(raw: string): string {
  const path = (raw.split('?')[0] ?? '').split('#')[0] ?? '';
  const cleaned = path
    .replace(/^\/api\/v\d+/, '')
    .replace(UUID_ANY, ':id')
    .replace(/\/\d{3,}(?=\/|$)/g, '/:id');
  return (cleaned.length > 1 ? cleaned.replace(/\/+$/, '') : cleaned || '/').slice(0, 200);
}

const trim = (v: unknown, n: number): string | null => {
  if (typeof v !== 'string') return null;
  // control characters out (log injection), then the length limit
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, n) : null;
};
const int = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : null;

/** What the request status and answer time say about the call. */
export function classifyRequest(status: number, durationMs: number): { eventType: EventType; severity: Severity } {
  if (status >= 500) return { eventType: 'ERROR', severity: 'ERROR' };
  if (status >= 400) return { eventType: 'WARNING', severity: 'WARN' };
  if (durationMs >= SLOW_MS) return { eventType: 'SLOW', severity: 'WARN' };
  return { eventType: 'REQUEST', severity: 'INFO' };
}

const CLIENT_TYPES: readonly EventType[] = ['PAGE_VIEW', 'ACTION', 'ERROR', 'WARNING', 'SLOW'];
/**
 * The events a browser or mobile app reports about itself. Only the fields below are read, the identity (user, franchise) always comes from the verified token
 * on the server and never from the body, text is cut and cleaned, and at most `max` events are taken. Unknown or malformed events are skipped, not fatal.
 */
export function parseClientEvents(body: unknown, max = 50): { events: Omit<AppEventInput, 'userId' | 'userName'>[]; skipped: number } {
  const list =
    typeof body === 'object' && body !== null && Array.isArray((body as { events?: unknown }).events)
      ? ((body as { events: unknown[] }).events as unknown[])
      : [];
  const events: Omit<AppEventInput, 'userId' | 'userName'>[] = [];
  let skipped = Math.max(0, list.length - max);
  for (const e of list.slice(0, max)) {
    if (typeof e !== 'object' || e === null) {
      skipped++;
      continue;
    }
    const r = e as Record<string, unknown>;
    const type = CLIENT_TYPES.find((x) => x === r.type);
    if (!type) {
      skipped++;
      continue;
    }
    const surface: Surface = r.surface === 'MOBILE' ? 'MOBILE' : 'WEB';
    const at = typeof r.at === 'string' ? Date.parse(r.at) : NaN;
    const now = Date.now();
    // a client clock can be wrong: an event from the future or older than the retention window is stamped "now" instead of rejected
    const occurredAt = Number.isFinite(at) && at <= now + 60_000 && at >= now - RETENTION_DAYS * 86_400_000 ? new Date(at).toISOString() : null;
    const route = trim(r.route, 200);
    events.push({
      surface,
      eventType: type,
      severity: type === 'ERROR' ? 'ERROR' : type === 'WARNING' || type === 'SLOW' ? 'WARN' : 'INFO',
      sessionKey: trim(r.session, 64),
      route: route ? normaliseRoute(route) : null,
      method: null,
      statusCode: int(r.status, 100, 599),
      durationMs: int(r.durationMs, 0, 3_600_000),
      message: trim(r.message, 300),
      correlationId: null,
      occurredAt,
    });
  }
  return { events, skipped };
}

// ---- performance profile of one user ----------------------------------------------------------------------------------------------------------------------

export interface UserUsage {
  events: number;
  requests: number;
  pageViews: number;
  errors: number;
  warnings: number;
  slow: number;
  denied: number;
  validation: number;
  avgMs: number | null;
  p95Ms: number | null;
  activeDays: number;
  sessions: number;
  distinctAreas: number;
  lastSeen: string | null;
  surfaces: string[];
}
export type Adoption = 'ACTIVE' | 'LIGHT' | 'AT_RISK' | 'DORMANT' | 'NEVER' | 'NEW';
export interface Signal {
  code: string;
  severity: 'info' | 'warn' | 'bad';
  text: string;
}
export interface Profile {
  adoption: Adoption;
  /** 0-100: how fully the person is using the system over the window (days they came, areas they use, how smoothly it goes). */
  score: number;
  signals: Signal[];
  trainingNeeded: boolean;
  talkingPoints: string[];
}

const pct = (a: number, b: number): number => (b > 0 ? (a / b) * 100 : 0);

/**
 * Turns a user's usage in the last `days` days into an adoption level, signals and conversation starters.
 * `createdDaysAgo` is how long ago the account was made (a brand new account is NEW, not "never used"). The rules are deliberately simple and explainable:
 * every signal says which number it came from, so the person who talks to the user can check it.
 */
export function userProfile(u: UserUsage | null, days: number, createdDaysAgo: number | null, nowMs: number = Date.now()): Profile {
  const signals: Signal[] = [];
  const talk: string[] = [];
  if (!u || u.events === 0) {
    const isNew = createdDaysAgo !== null && createdDaysAgo <= 3;
    signals.push({
      code: isNew ? 'NEW_ACCOUNT' : 'NO_ACTIVITY',
      severity: isNew ? 'info' : 'bad',
      text: isNew ? 'The account is new and has not been used yet.' : `No activity at all in the last ${days} days.`,
    });
    if (!isNew)
      talk.push(
        'Ask: is the person still working here, and do they have the login, the device and the network they need?',
        'Ask what they use instead (paper, another tool, someone else logging in for them).',
      );
    return { adoption: isNew ? 'NEW' : 'NEVER', score: 0, signals, trainingNeeded: !isNew, talkingPoints: talk };
  }
  const lastMs = u.lastSeen ? Date.parse(u.lastSeen) : NaN;
  const idleDays = Number.isFinite(lastMs) ? Math.max(0, Math.floor((nowMs - lastMs) / 86_400_000)) : days;
  const reqs = Math.max(u.requests, 1);
  const errRate = pct(u.errors, reqs);
  const warnRate = pct(u.warnings, reqs);
  const slowRate = pct(u.slow, reqs);
  let training = false;

  if (idleDays >= 14) {
    signals.push({ code: 'IDLE', severity: 'bad', text: `Last seen ${idleDays} days ago.` });
    talk.push('Ask what changed two weeks ago: a new role, a problem that was never fixed, or a reason to stop using the screens.');
  } else if (idleDays >= 7) signals.push({ code: 'IDLE', severity: 'warn', text: `Last seen ${idleDays} days ago.` });
  if (u.activeDays <= 1 && days >= 14) {
    signals.push({ code: 'RARE', severity: 'warn', text: `Came on only ${u.activeDays} day in the last ${days}.` });
    training = true;
    talk.push('Find out whether the work is really done in the system every day, or only entered later in a batch.');
  }
  if (u.errors >= 3 && errRate >= 2) {
    signals.push({
      code: 'ERRORS',
      severity: errRate >= 5 ? 'bad' : 'warn',
      text: `${u.errors} server errors in ${u.requests} requests (${errRate.toFixed(1)}%).`,
    });
    talk.push('Share the error times with the support team before the call; these are system faults, not the person’s mistakes.');
  }
  if (u.validation >= 5 && pct(u.validation, reqs) >= 3) {
    signals.push({
      code: 'FORM_MISTAKES',
      severity: 'warn',
      text: `${u.validation} requests were refused for wrong or missing data (${pct(u.validation, reqs).toFixed(1)}%).`,
    });
    training = true;
    talk.push('Sit with the person on the screens they fill most and watch where entries get rejected; usually one or two fields are misunderstood.');
  }
  if (u.denied >= 3) {
    signals.push({ code: 'NO_ACCESS', severity: 'warn', text: `Tried ${u.denied} times to open something their role does not allow.` });
    training = true;
    talk.push('Check whether the role matches the job: either they need the permission or they need to be shown where their work lives.');
  }
  if (u.slow >= 5 && slowRate >= 8) {
    signals.push({
      code: 'SLOW',
      severity: slowRate >= 20 ? 'bad' : 'warn',
      text: `${u.slow} slow answers (${slowRate.toFixed(0)}% of requests)${u.p95Ms ? `, 95% of calls finish within ${u.p95Ms} ms` : ''}.`,
    });
    talk.push('Ask about the device and the network where they work; slowness at one place usually points to the connection, not the application.');
  }
  if (u.distinctAreas <= 2 && u.activeDays >= 3 && u.pageViews >= 10) {
    signals.push({ code: 'NARROW', severity: 'info', text: `Uses only ${u.distinctAreas} area${u.distinctAreas === 1 ? '' : 's'} of the application.` });
    training = true;
    talk.push('Show them the screens next to the ones they already use (for example stock checks next to billing) so more of the work moves into the system.');
  }
  if (warnRate >= 15 && !signals.some((s) => s.code === 'FORM_MISTAKES' || s.code === 'NO_ACCESS')) {
    signals.push({ code: 'WARNINGS', severity: 'warn', text: `${warnRate.toFixed(0)}% of requests ended in a warning.` });
  }

  // score: how often they come (50), how many areas they use (20), how smoothly it goes (30)
  const freq = Math.min(1, u.activeDays / Math.max(1, Math.min(days, 30) * 0.6));
  const breadth = Math.min(1, u.distinctAreas / 5);
  const smooth = Math.max(0, 1 - (errRate * 3 + warnRate + slowRate) / 100);
  const recency = idleDays >= 14 ? 0.2 : idleDays >= 7 ? 0.6 : 1;
  const score = Math.round((freq * 50 + breadth * 20 + smooth * 30) * recency);
  // busy but struggling is not "active and well": a serious signal (many errors, constant slowness) keeps the level at light use until it is dealt with
  const struggling = signals.some((s) => s.severity === 'bad');
  const adoption: Adoption = idleDays >= 14 ? 'DORMANT' : score >= 65 && !struggling ? 'ACTIVE' : score >= 35 ? 'LIGHT' : 'AT_RISK';
  if (adoption === 'ACTIVE' && signals.length === 0)
    signals.push({ code: 'HEALTHY', severity: 'info', text: 'Uses the application regularly and without trouble.' });
  if (talk.length === 0 && adoption !== 'ACTIVE')
    talk.push('Ask what gets in the way of using the system day to day, and what one thing would make it easier.');
  return { adoption, score, signals, trainingNeeded: training || adoption === 'AT_RISK' || adoption === 'DORMANT', talkingPoints: talk };
}

/** The level a franchise or a user is shown at, for a plain-words label. */
export const ADOPTION_LABEL: Record<Adoption, string> = {
  ACTIVE: 'Active',
  LIGHT: 'Light use',
  AT_RISK: 'At risk',
  DORMANT: 'Dormant',
  NEVER: 'Never used',
  NEW: 'New account',
};

/** Cuts a user's events into visits: a gap of more than 30 minutes starts a new one. Events must be in time order. */
export function splitVisits<T extends { at: string }>(events: readonly T[], gapMs: number = SESSION_GAP_MS): T[][] {
  const out: T[][] = [];
  let last = -Infinity;
  for (const e of events) {
    const t = Date.parse(e.at);
    if (out.length === 0 || t - last > gapMs) out.push([]);
    out[out.length - 1]!.push(e);
    last = t;
  }
  return out;
}
