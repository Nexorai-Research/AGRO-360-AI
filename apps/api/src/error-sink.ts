// Error tracking (UC-278): an unhandled server error (5xx) is also posted, as a small JSON document, to the address in ERROR_WEBHOOK_URL (Sentry-style tools, a chat webhook, a log
// collector). What is sent is deliberately small and free of personal data: the time, the request id, the status and code, the method and the path WITHOUT its query string, and the franchise
// id (an internal identifier). No body, no headers, no message text (messages can quote user input). At most one document every 10 seconds, so an outage cannot flood the sink.
export interface ErrorReport {
  at: string;
  correlationId: string | undefined;
  status: number;
  code: string;
  method: string;
  path: string;
  franchiseId: string | null;
}
export type ErrorPoster = (url: string, body: string) => Promise<unknown>;

let sinkUrl: string | null = null;
let poster: ErrorPoster = (url, body) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(3000) });
let lastSent = 0;
let dropped = 0;

export function configureErrorSink(url: string | null, post?: ErrorPoster): void {
  sinkUrl = url && /^https?:\/\//.test(url) ? url : null;
  if (post) poster = post;
  lastSent = 0;
  dropped = 0;
}
/** Builds the report from a request. The query string and every user-supplied value are left out. */
export function reportOf(
  r: { status: number; code: string; method: string; url: string; correlationId?: string | undefined; franchiseId?: string | null | undefined },
  now: Date = new Date(),
): ErrorReport {
  return {
    at: now.toISOString(),
    correlationId: r.correlationId,
    status: r.status,
    code: r.code,
    method: r.method.toUpperCase(),
    path: (r.url.split('?')[0] ?? '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id'),
    franchiseId: r.franchiseId ?? null,
  };
}
/** Fire and forget: a sink that is down never makes a request slower or worse. Returns whether a document was sent. */
export function reportError(r: Parameters<typeof reportOf>[0], nowMs: number = Date.now()): boolean {
  if (!sinkUrl || r.status < 500) return false;
  if (nowMs - lastSent < 10_000) {
    dropped++;
    return false;
  }
  lastSent = nowMs;
  const body = JSON.stringify({ ...reportOf(r, new Date(nowMs)), droppedSinceLast: dropped });
  dropped = 0;
  void Promise.resolve(poster(sinkUrl, body)).catch(() => undefined);
  return true;
}
