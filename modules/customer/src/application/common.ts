import { DomainError, UUID_RE, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });

/** Event payloads carry ids and codes - never names or mobile numbers (privacy: events travel to other systems). */
export const emit = (tx: Tx, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown>): Promise<string> =>
  writeOutbox(tx, { aggregateType, aggregateId, eventType, payload });

export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
export function staleVersion(current: number): DomainError {
  return new DomainError('STALE_VERSION', 'the record was changed by someone else; reload and try again', { currentVersion: current });
}
export function fieldError(field: string, message: string, code = 'VALIDATION_FAILED'): DomainError {
  return new DomainError(code, `${field}: ${message}`, { errors: [{ field, message }] });
}
export function assertId(v: string, what: string): void {
  if (!UUID_RE.test(v)) throw notFound(what);
}
export const ilike = (s: string): string => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Per-franchise counter (customer code). The UPDATE takes the row lock, so concurrent callers get distinct numbers. */
export async function nextCounter(tx: Tx, name: string): Promise<number> {
  await tx.query(`INSERT INTO customer.counter (tenant_id, name) VALUES (shared.current_tenant(), $1) ON CONFLICT DO NOTHING`, [name]);
  const r = await tx.query<{ n: string }>(`UPDATE customer.counter SET next_no = next_no + 1 WHERE name = $1 RETURNING (next_no - 1)::text AS n`, [name]);
  return Number(r.rows[0]!.n);
}
export const lock = (tx: Tx, what: string): Promise<unknown> =>
  tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('customer.${what}:' || shared.current_tenant()::text, 0))`);

/** Today's business date in India (the product's only jurisdiction today), computed by the database so the app and the data agree on "now". */
export async function today(tx: Tx): Promise<string> {
  return (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
}

export const nameKeyOf = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');
