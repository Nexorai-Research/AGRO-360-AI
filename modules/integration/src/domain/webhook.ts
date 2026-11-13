// Outbound webhooks (UC-273, D3401 s4). Pure: signing, event matching, the retry schedule and the address check. Delivery is at least once, so the receiver dedupes on the event id.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

/** Signing secret of a subscription: derived, never stored. Rotating raises the version, which gives a new secret and ends the old one. */
export function deriveSecret(serverSecret: string, subscriptionId: string, version: number): string {
  return `whsec_${createHmac('sha256', serverSecret).update(`webhook:${subscriptionId}:${version}`).digest('base64url')}`;
}

/** Signature over `<unix seconds>.<raw body>`; the receiver checks it and refuses a timestamp older than five minutes (replay protection). */
export function sign(secret: string, timestamp: number, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}
export function verifySignature(secret: string, timestamp: number, body: string, header: string, nowSeconds: number, toleranceSeconds = 300): boolean {
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;
  const a = Buffer.from(sign(secret, timestamp, body));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * A pattern is an event name (InvoiceCommitted, or a dotted name such as sales.invoice.finalized), a prefix ending in a star (Invoice*, sales.*) or a lone star for everything. A prefix
 * matches by its text before the star, so "sales.*" does not match "salesforce.x".
 */
export function matchesEvent(patterns: readonly string[], eventType: string): boolean {
  return patterns.some((p) => p === '*' || p === eventType || PUBLIC_EVENTS[p] === eventType || (p.endsWith('*') && eventType.startsWith(p.slice(0, -1))));
}
/**
 * The names the use case spec promises (invoice.finalized, receipt.created, stock.low) next to the names the system really emits. A subscription may use either; the delivery always carries
 * the real name in `type` and the friendly one in `alias`, so a receiver can use whichever it wrote its code against.
 */
export const PUBLIC_EVENTS: Record<string, string> = {
  'invoice.finalized': 'InvoiceCommitted',
  'invoice.cancelled': 'InvoiceCancelled',
  'receipt.created': 'CustomerPaymentReceived',
  'stock.low': 'LowStockRaised',
  'stock.near_expiry': 'BatchNearExpiry',
  'sales.returned': 'SalesReturned',
};
export const aliasOf = (eventType: string): string | null => Object.entries(PUBLIC_EVENTS).find(([, v]) => v === eventType)?.[0] ?? null;
/** A failing receiver is switched off after this long without a single success (UC-273), or after 20 failures in a row, whichever comes first. */
export const DISABLE_AFTER_HOURS = 24;
export const validPattern = (p: string): boolean => p === '*' || /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*(\.\*|\*)?$/.test(p);

/** Seconds to wait before attempt n+1 after n failures: 30 s, 2 min, 10 min, 1 h, 6 h, then give up (DEAD). Jitter of up to 10 percent keeps retries from arriving together. */
export const BACKOFF_SECONDS = [30, 120, 600, 3600, 21600] as const;
export const MAX_ATTEMPTS = BACKOFF_SECONDS.length + 1;
export function nextDelaySeconds(failedAttempts: number, jitter01 = 0): number | null {
  const base = BACKOFF_SECONDS[failedAttempts - 1];
  if (base === undefined) return null;
  return Math.round(base * (1 + 0.1 * Math.min(1, Math.max(0, jitter01))));
}
/** After this many failed deliveries in a row the subscription is switched off with a reason, so a dead receiver stops costing work. */
export const DISABLE_AFTER_STREAK = 20;

const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal']);
function privateIpv4(h: string): boolean {
  const p = h.split('.').map(Number);
  const [a, b] = p as [number, number];
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}
/**
 * The receiver address. https only in production (`allowHttp` for development and tests). Addresses that point inside the network are refused (SSRF): loopback, private ranges, link-local
 * (cloud metadata), `localhost`. A host NAME that resolves to a private address cannot be seen here; the sender resolves it again and checks (see webhooks.ts `HttpSender`).
 */
export function checkUrl(raw: string, allowHttp: boolean): { ok: true; url: URL } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a valid address' };
  }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return { ok: false, reason: 'must start with https://' };
  if (u.username || u.password) return { ok: false, reason: 'must not contain a user name or password' };
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!allowHttp) {
    if (BLOCKED_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.internal')) return { ok: false, reason: 'points to a private address' };
    const v = isIP(host);
    if (v === 4 && privateIpv4(host)) return { ok: false, reason: 'points to a private address' };
    if (v === 6 && (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80') || host.startsWith('::ffff:')))
      return { ok: false, reason: 'points to a private address' };
  }
  return { ok: true, url: u };
}

const SENSITIVE = /phone|mobile|email|aadhaar|aadhar|pan_|_pan$|^pan$|password|secret|token|bank|account_?no|ifsc|dob|birth|address|gstin_?pwd|otp/i;
/**
 * What leaves the building (D3401 s4: field allow-lists, personal-data minimisation). Keys that look like personal or secret data are removed at every depth; the event keeps its type, the
 * aggregate it is about and the business figures. The receiver fetches anything more through the public API with its own key.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!SENSITIVE.test(k)) out[k] = redact(v, depth + 1);
    return out;
  }
  return value;
}
