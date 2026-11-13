// Metrics (UC-278): request counts and latency, job outcomes, webhook deliveries. In-process and in the Prometheus text format; the endpoint is protected by a token and absent without one.
// Labels are kept to a few fixed values (method, status class, job key, status): a label that can take any value (a path with an id, a franchise id) would grow the series without limit.
import { timingSafeEqual } from 'node:crypto';

const BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const counters = new Map<string, number>();
const hist = { counts: new Array<number>(BUCKETS.length + 1).fill(0), sum: 0, n: 0 };
const startedAt = Date.now();

const esc = (v: string): string => v.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
const series = (name: string, labels: Record<string, string>): string =>
  `${name}{${Object.entries(labels)
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(',')}}`;

export function inc(name: string, labels: Record<string, string> = {}, by = 1): void {
  const k = series(name, labels);
  counters.set(k, (counters.get(k) ?? 0) + by);
}
export function observeRequest(method: string, status: number, seconds: number): void {
  inc('agro360_http_requests_total', { method: method.toUpperCase(), status: `${Math.floor(status / 100)}xx` });
  let i = BUCKETS.findIndex((b) => seconds <= b);
  if (i < 0) i = BUCKETS.length;
  hist.counts[i] = (hist.counts[i] ?? 0) + 1;
  hist.sum += seconds;
  hist.n++;
}
export function render(): string {
  const out: string[] = [];
  out.push(
    '# TYPE agro360_up gauge',
    'agro360_up 1',
    '# TYPE agro360_uptime_seconds gauge',
    `agro360_uptime_seconds ${Math.round((Date.now() - startedAt) / 1000)}`,
  );
  out.push('# TYPE agro360_http_requests_total counter', '# TYPE agro360_job_runs_total counter', '# TYPE agro360_webhook_deliveries_total counter');
  for (const [k, v] of [...counters.entries()].sort()) out.push(`${k} ${v}`);
  out.push('# TYPE agro360_http_request_duration_seconds histogram');
  let cum = 0;
  BUCKETS.forEach((b, i) => {
    cum += hist.counts[i] ?? 0;
    out.push(`agro360_http_request_duration_seconds_bucket{le="${b}"} ${cum}`);
  });
  out.push(
    `agro360_http_request_duration_seconds_bucket{le="+Inf"} ${hist.n}`,
    `agro360_http_request_duration_seconds_sum ${hist.sum.toFixed(4)}`,
    `agro360_http_request_duration_seconds_count ${hist.n}`,
  );
  return `${out.join('\n')}\n`;
}
export function tokenOk(presented: string | undefined, expected: string | null): boolean {
  if (!expected || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
