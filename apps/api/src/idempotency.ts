// HTTP side of idempotency (INV-06). The DB side (`idempotent` in #kernel) stores the key in the business transaction;
// this file validates the header and derives the request hash. Every state-changing endpoint (POST/PUT/PATCH/DELETE or `:action`)
// MUST call runIdempotent(); controllers never touch the idempotency table directly.
import { createHash } from 'node:crypto';
import { DomainError, idempotent, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import type { Pool } from '#db';

const KEY_RE = /^[A-Za-z0-9._:-]{16,128}$/; // client-generated unique token (e.g. UUID), bounded so it cannot be abused as storage

export function readIdempotencyKey(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers['idempotency-key'];
  const key = Array.isArray(raw) ? raw[0] : raw;
  if (!key) throw new DomainError('VALIDATION', 'Idempotency-Key header is required for this operation');
  if (!KEY_RE.test(key)) throw new DomainError('VALIDATION', 'Idempotency-Key must be 16-128 characters of [A-Za-z0-9._:-]');
  return key;
}

/** Stable hash of what the client asked for. A reused key with a different request is rejected, never silently replayed. */
export function requestHash(method: string, path: string, body: unknown): string {
  return createHash('sha256')
    .update(`${method.toUpperCase()}\n${path}\n${canonicalJson(body ?? null)}`)
    .digest('hex');
}

function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

export interface IdempotentRequest {
  headers: Record<string, string | string[] | undefined>;
  method: string;
  path: string;
  body: unknown;
}

/**
 * Runs `work` once per (tenant, scope, key) inside one tenant transaction. A retry with the same key and request returns the stored
 * result (`replayed: true`) without running `work` again.
 */
export async function runIdempotent<T>(
  pool: Pool,
  ctx: RequestContext,
  req: IdempotentRequest,
  scope: string,
  work: (tx: Tx) => Promise<T>,
): Promise<{ replayed: boolean; result: T }> {
  const key = readIdempotencyKey(req.headers);
  const hash = requestHash(req.method, req.path, req.body);
  return withTenant(pool, ctx, (tx) => idempotent(tx, scope, key, hash, () => work(tx)));
}
