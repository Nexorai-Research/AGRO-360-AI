import { DomainError, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';

/** Today's business date in India (the only jurisdiction today, M03-OD-02), computed by the database so app and data agree on "now". */
export async function businessToday(tx: Tx): Promise<string> {
  const r = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`);
  return r.rows[0]!.d;
}

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });

/** Event payloads carry ids, codes and quantities only - never names or free-text remarks (D2705 section 10). */
export const emit = (tx: Tx, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown>): Promise<string> =>
  writeOutbox(tx, { aggregateType, aggregateId, eventType, payload });

export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);

/** Branch scope (UC-030): an empty scope means every branch. A target outside the scope is reported as not found so its existence is not leaked. */
export const inScope = (scope: readonly string[] | undefined, branchId: string): boolean => !scope || scope.length === 0 || scope.includes(branchId);
export function assertInScope(scope: readonly string[] | undefined, branchId: string, what = 'branch'): void {
  if (!inScope(scope, branchId)) throw new DomainError('FORBIDDEN', `${what} is outside your scope`);
}

/** What the caller may see beyond the route permission: cost and value need inventory.value.view (UC-068). */
export interface StockAccess {
  canSeeValue: boolean;
  scope: readonly string[];
}

/** Hides a money/cost figure from callers without inventory.value.view. */
export const maskValue = <T>(a: StockAccess, v: T): T | null => (a.canSeeValue ? v : null);

export { warehouseFacts } from '#org';
export type { WarehouseFacts } from '#org';

export const FEFO_SETTING = 'inventory.fefo_enforced';
export const NEAR_EXPIRY_SETTING = 'inventory.near_expiry_days';
