import { DomainError, UUID_RE, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';

// Small helpers shared by the M11 files: audit, events, ids, the business date, counters.

/** What the caller may do and see. `scope` empty = every branch; `perms` are the permission codes the API resolved for the user (the API authorises each route itself). */
export interface ComplianceAccess {
  scope: readonly string[];
  perms: readonly string[];
  userId?: string | undefined;
}
export const FULL_ACCESS: ComplianceAccess = { scope: [], perms: [] };

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });
/** Event payloads carry ids and codes only - never names, licence numbers or health details. */
export const emit = (tx: Tx, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown>): Promise<string> =>
  writeOutbox(tx, { aggregateType, aggregateId, eventType, payload, aggregateVersion: 1 });
export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
export const assertId = (v: string, what: string): void => {
  if (!UUID_RE.test(v)) throw notFound(what);
};
export const staleVersion = (current: number): DomainError =>
  new DomainError('STALE_VERSION', 'the record was changed by someone else; reload and try again', { currentVersion: current });
export const fieldError = (field: string, message: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

/** Today's business date in India. */
export const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

/** Next number of a kind (SI-000001); the row lock of the counter serialises concurrent callers. */
export async function nextNo(tx: Tx, kind: string, prefix: string): Promise<string> {
  const r = await tx.query<{ n: string }>(
    `INSERT INTO compliance.counter (tenant_id, kind, last_no) VALUES (shared.current_tenant(), $1, 1)
     ON CONFLICT (tenant_id, kind) DO UPDATE SET last_no = compliance.counter.last_no + 1 RETURNING last_no::text AS n`,
    [kind],
  );
  return `${prefix}-${r.rows[0]!.n.padStart(6, '0')}`;
}
export const parseIsoDate = (v: unknown): boolean => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
