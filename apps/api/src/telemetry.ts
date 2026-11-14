// Application observability recorder: every API call a signed-in franchise user makes (and the background jobs that run for a franchise) becomes one row in platform.app_event,
// written in batches AFTER the response has gone out, so recording can never slow a request down or make it fail. The identity (franchise, user) comes from the verified token and the
// directory, never from the request body. Nothing about the request body, headers or query string is kept; the route has its ids and query removed.
import { UUID_RE, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { log } from '#observability';
import { OBSERVABILITY_RETENTION_DAYS, classifyRequest, normaliseRoute, purgeAppEvents, recordAppEvents } from '#platform';
import type { AppEventInput } from '#platform';
import { getUser } from '#identity';

const MAX_BUFFER = 5000;
const FLUSH_MS = 3000;
const PURGE_MS = 60 * 60 * 1000;
/** Paths that are the recorder's own traffic or pure liveness probes: counting them would drown the real usage. */
const SKIP = /^\/(health|observability\/events)(\/|$)/;

interface Pending extends AppEventInput {
  tenantId: string;
}
interface Req {
  method: string;
  originalUrl?: string;
  url: string;
  correlationId?: string;
  headers: Record<string, string | string[] | undefined>;
  subject?: { tenantId: string | null; userId: string; directoryUserId?: string };
}

export interface Telemetry {
  /** Called when a response finishes. */
  request(req: Req, status: number, durationMs: number): void;
  /** A background job ran for one franchise. */
  job(tenantId: string, name: string, ok: boolean, durationMs: number, message?: string): void;
  /** Events a browser or phone reported about itself, already cleaned; `user` is the verified one. */
  client(tenantId: string, userId: string | null, events: Omit<AppEventInput, 'userId' | 'userName'>[]): void;
  flush(): Promise<void>;
  stop(): Promise<void>;
}

let active: Telemetry | null = null;
/** A background job finished for a franchise: recorded on the WORKER surface when the recorder is running (a no-op otherwise, e.g. in unit tests). */
export function recordJob(tenantId: string, name: string, ok: boolean, durationMs: number, message?: string): void {
  active?.job(tenantId, name, ok, durationMs, message);
}

export function startTelemetry(pool: Pool, platformPool: Pool, opts: { flushMs?: number; purge?: boolean } = {}): Telemetry {
  let buffer: Pending[] = [];
  const names = new Map<string, string | null>();
  let flushing: Promise<void> | null = null;
  let stopped = false;

  const push = (e: Pending): void => {
    if (stopped) return;
    if (buffer.length >= MAX_BUFFER) buffer = buffer.slice(Math.floor(MAX_BUFFER / 5)); // the database is unreachable or slow: shed the oldest rather than grow without bound
    buffer.push(e);
  };

  async function nameOf(tenantId: string, userId: string | null): Promise<string | null> {
    if (!userId || !UUID_RE.test(userId)) return null;
    const key = `${tenantId}:${userId}`;
    if (names.has(key)) return names.get(key) ?? null;
    // no directory entry (transitional token-role user) or an invisible user: the row simply has no name
    const name: string | null = await withTenant(pool, { tenantId, actorId: null, correlationId: 'telemetry' }, async (tx) => {
      const u = await getUser(tx, userId);
      return u.fullName || u.username;
    }).catch(() => null);
    if (names.size > 5000) names.clear();
    names.set(key, name);
    return name;
  }

  async function doFlush(): Promise<void> {
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    const byTenant = new Map<string, Pending[]>();
    for (const e of batch) (byTenant.get(e.tenantId) ?? byTenant.set(e.tenantId, []).get(e.tenantId)!).push(e);
    for (const [tenantId, rows] of byTenant) {
      try {
        for (const r of rows) if (r.userId && r.userName === null) r.userName = await nameOf(tenantId, r.userId);
        await withTenant(pool, { tenantId, actorId: null, correlationId: 'telemetry' }, (tx) => recordAppEvents(tx, rows));
      } catch (e) {
        // recording is best effort: a failed batch is dropped (and said once), the application carries on
        log('warn', 'telemetry flush failed', { tenantId, rows: rows.length, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  const flush = (): Promise<void> => {
    flushing = (flushing ?? Promise.resolve()).then(doFlush, doFlush);
    return flushing;
  };

  const timer = setInterval(() => void flush(), opts.flushMs ?? FLUSH_MS);
  timer.unref();
  let purgeTimer: NodeJS.Timeout | null = null;
  if (opts.purge !== false) {
    const purge = (): void => {
      const tx = {
        ctx: { tenantId: '00000000-0000-0000-0000-000000000000', actorId: null, correlationId: 'telemetry-purge' },
        query: (t: string, v?: unknown[]) => platformPool.query(t, v),
      } as Tx;
      purgeAppEvents(tx, OBSERVABILITY_RETENTION_DAYS).catch((e) =>
        log('warn', 'telemetry purge failed', { error: e instanceof Error ? e.message : String(e) }),
      );
    };
    purgeTimer = setInterval(purge, PURGE_MS);
    purgeTimer.unref();
  }

  const handle: Telemetry = {
    request(req, status, durationMs) {
      const s = req.subject;
      if (!s || !s.tenantId || req.method === 'OPTIONS') return;
      const route = normaliseRoute(req.originalUrl ?? req.url);
      if (SKIP.test(route)) return;
      const cls = classifyRequest(status, durationMs);
      const device = req.headers['x-device-id'];
      push({
        tenantId: s.tenantId,
        surface: device ? 'MOBILE' : 'API',
        eventType: cls.eventType,
        severity: cls.severity,
        userId: s.directoryUserId ?? (UUID_RE.test(s.userId) ? s.userId : null),
        userName: null,
        sessionKey: null,
        route,
        method: req.method.slice(0, 10),
        statusCode: status,
        durationMs: Math.max(0, Math.round(durationMs)),
        message: status >= 400 ? `HTTP ${status}` : null,
        correlationId: typeof req.correlationId === 'string' ? req.correlationId.slice(0, 64) : null,
        occurredAt: null,
      });
    },
    job(tenantId, name, ok, durationMs, message) {
      push({
        tenantId,
        surface: 'WORKER',
        eventType: ok ? 'REQUEST' : 'ERROR',
        severity: ok ? 'INFO' : 'ERROR',
        userId: null,
        userName: 'background job',
        sessionKey: null,
        route: `job:${name}`.slice(0, 200),
        method: 'JOB',
        statusCode: ok ? 200 : 500,
        durationMs: Math.max(0, Math.round(durationMs)),
        message: ok ? null : (message ?? 'job failed').slice(0, 300),
        correlationId: null,
        occurredAt: null,
      });
    },
    client(tenantId, userId, events) {
      for (const e of events) push({ ...e, tenantId, userId, userName: null });
    },
    flush,
    async stop() {
      clearInterval(timer);
      if (purgeTimer) clearInterval(purgeTimer);
      await flush().catch(() => undefined);
      stopped = true;
      if (active === handle) active = null;
    },
  };
  active = handle;
  return handle;
}
