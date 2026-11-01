import { createHash } from 'node:crypto';

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, stable(x)]),
    );
  }
  return v;
}

/** Deterministic request hash used by the idempotency guard (same key + different body must be rejected). */
export function requestHash(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stable(payload)))
    .digest('hex');
}
