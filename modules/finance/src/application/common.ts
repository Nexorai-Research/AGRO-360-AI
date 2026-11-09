import { DomainError, UUID_RE, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { VOUCHER_PREFIX } from '../domain/finance.ts';
import type { VoucherKind } from '../domain/finance.ts';

// Small helpers shared by the M10 files: audit, events, ids, the business date, branch scope, document numbers.

/** What the caller may do and see. `scope` empty = every branch; `perms` are the permission codes the API resolved for the user (the API authorises each route itself). */
export interface FinanceAccess {
  scope: readonly string[];
  perms: readonly string[];
}
export const FULL_ACCESS: FinanceAccess = { scope: [], perms: [] };

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });
/** Event payloads carry ids and codes only - never bank details or names. */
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
/** The business date a posting carries: the one asked for (never later than today), else today. */
export async function businessDate(tx: Tx, asked: string | null | undefined, field = 'voucherDate'): Promise<string> {
  const t = await today(tx);
  if (!asked) return t;
  if (asked > t) throw fieldError(field, 'cannot be in the future');
  return asked;
}

export const inScope = (scope: readonly string[], branchId: string | null | undefined): boolean =>
  scope.length === 0 || (!!branchId && scope.includes(branchId));
/** A restricted user may name only their own branches; a voucher without any branch is for unrestricted users. */
export function assertBranchInScope(access: FinanceAccess, branchId: string | null | undefined): void {
  if (access.scope.length === 0) return;
  if (!branchId || !access.scope.includes(branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
}
/** SQL fragment + parameter for a branch filter: `col` is the journal_line branch column. A restricted user never sees lines of other branches (or without a branch). */
export function branchFilter(col: string, start: number, branchId: string | null | undefined, scope: readonly string[]): { sql: string; params: unknown[] } {
  return {
    sql: `($${start}::uuid IS NULL OR ${col} = $${start}::uuid) AND ($${start + 1}::uuid[] IS NULL OR ${col} = ANY($${start + 1}::uuid[]))`,
    params: [branchId ?? null, scope.length > 0 ? [...scope] : null],
  };
}

/** Next number of a slice-B document (EX-000001 expenses, IC- inter-branch, XC- exceptions); the counter row serialises concurrent callers. */
export async function nextNo(tx: Tx, kind: 'EXPENSE' | 'INTERCOMPANY' | 'EXCEPTION', prefix: string): Promise<string> {
  const r = await tx.query<{ n: string }>(
    `INSERT INTO finance.counter (tenant_id, kind, last_no) VALUES (shared.current_tenant(), $1, 1)
     ON CONFLICT (tenant_id, kind) DO UPDATE SET last_no = finance.counter.last_no + 1 RETURNING last_no::text AS n`,
    [kind],
  );
  return `${prefix}-${r.rows[0]!.n.padStart(6, '0')}`;
}

/** Next voucher number: JV-000001. The row lock of the counter serialises concurrent callers. */
export async function nextVoucherNo(tx: Tx, kind: VoucherKind): Promise<string> {
  const r = await tx.query<{ n: string }>(
    `INSERT INTO finance.counter (tenant_id, kind, last_no) VALUES (shared.current_tenant(), $1, 1)
     ON CONFLICT (tenant_id, kind) DO UPDATE SET last_no = finance.counter.last_no + 1 RETURNING last_no::text AS n`,
    [kind],
  );
  return `${VOUCHER_PREFIX[kind]}-${r.rows[0]!.n.padStart(6, '0')}`;
}
