import { DomainError, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';

/** Today's business date in India (the product's only jurisdiction today, M03-OD-02), computed by the database so the app and the data agree on "now". */
export async function businessToday(tx: Tx): Promise<string> {
  const r = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`);
  return r.rows[0]!.d;
}

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });

/** Event payloads carry ids and codes only - never statutory identifiers, bank details or names. */
export const emit = (tx: Tx, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown>, version = 1): Promise<string> =>
  writeOutbox(tx, { aggregateType, aggregateId, eventType, payload, aggregateVersion: version });

export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);

export function staleVersion(current: number): DomainError {
  return new DomainError('STALE_VERSION', 'the record was changed by someone else; reload and try again', { currentVersion: current });
}

/** Branch scope check for a list/target (UC-030): empty scope = every branch. */
export function inScope(scope: readonly string[] | undefined, branchId: string): boolean {
  return !scope || scope.length === 0 || scope.includes(branchId);
}
export function assertInScope(scope: readonly string[] | undefined, branchId: string): void {
  if (!inScope(scope, branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
}

/** Ports implemented above M03 and injected at composition (INV-08): M03 never reads another module's tables. */
export interface StockProbe {
  /** True when the warehouse holds any stock (on-hand > 0). Implemented by M05. */
  warehouseHasStock(tx: Tx, warehouseId: string): Promise<boolean>;
}
export interface LedgerDirectory {
  /** True when every id is an active ledger account of the current franchise. Implemented by M10. */
  allActiveAccounts(tx: Tx, ids: readonly string[]): Promise<boolean>;
}
export interface UserDirectory {
  /** True when the user exists in this franchise and is not deactivated. Implemented with M02. */
  isActiveUser(tx: Tx, userId: string): Promise<boolean>;
}
