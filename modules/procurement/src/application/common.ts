import { DomainError, UUID_RE, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { getBranch, getCompanyProfile } from '#org';

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });

/** Event payloads carry ids, numbers and totals - never bank details (D2703 section 10). */
export const emit = (tx: Tx, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown>, version = 1): Promise<string> =>
  writeOutbox(tx, { aggregateType, aggregateId, eventType, payload, aggregateVersion: version });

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

/** Branch-scoped users (M02) may only touch their branches; an empty scope means all. Cross-branch access answers like a missing record (404), never "forbidden". */
export function assertInScope(scope: readonly string[] | undefined, branchId: string, what = 'record'): void {
  if (scope && scope.length > 0 && !scope.includes(branchId)) throw notFound(what);
}
export function scopeClause(scope: readonly string[] | undefined, column: string, params: unknown[]): string {
  if (!scope || scope.length === 0) return '';
  params.push([...scope]);
  return ` AND ${column} = ANY($${params.length}::uuid[])`;
}

/** What the caller may see and do beyond the route permission. */
export interface Access {
  canSeeBank: boolean;
  /** May approve a purchase order above their own value limit. */
  canApproveUnlimited: boolean;
}
export const NO_ACCESS: Access = { canSeeBank: false, canApproveUnlimited: false };

/**
 * Ports M06 needs from modules it may not import (SAD 6.3: M06 -> M03, M04, M05, M10 only). The composition root wires the real implementations (M02 role limits).
 */
export interface ProcurementDeps {
  /** The `po_value_without_approval` limit of a user (highest among their roles), or null when none of their roles defines one. */
  approvalLimit(tx: Tx, userId: string): Promise<string | null>;
  /** UC-104 / UC-206: the TDS (M11) computed for each of these purchase bills in total. Absent or empty = no TDS is withheld. */
  tdsDue?(tx: Tx, billIds: readonly string[]): Promise<{ billId: string; amount: string }[]>;
}
export const NO_LIMITS: ProcurementDeps = { approvalLimit: async () => null };

/** Today's business date in India (M03-OD-02), computed by the database so the app and the data agree on "now". */
export async function businessToday(tx: Tx): Promise<string> {
  const r = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`);
  return r.rows[0]!.d;
}

/** A document date cannot be later than today (business date): supplier invoices, manufacturing dates and payments record what has already happened. */
export async function assertNotFuture(tx: Tx, date: string | null | undefined, field: string, what: string): Promise<void> {
  if (!date) return;
  if (date > (await businessToday(tx))) throw fieldError(field, `${what} cannot be in the future`);
}

/** Per-franchise counter (supplier code). The UPDATE takes the row lock, so concurrent callers get distinct numbers. */
export async function nextCounter(tx: Tx, name: string): Promise<number> {
  await tx.query(`INSERT INTO procurement.counter (tenant_id, name) VALUES (shared.current_tenant(), $1) ON CONFLICT DO NOTHING`, [name]);
  const r = await tx.query<{ n: string }>(`UPDATE procurement.counter SET next_no = next_no + 1 WHERE name = $1 RETURNING (next_no - 1)::text AS n`, [name]);
  return Number(r.rows[0]!.n);
}
export const lock = (tx: Tx, what: string): Promise<unknown> =>
  tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('procurement.${what}:' || shared.current_tenant()::text, 0))`);

/** Is a supplier-to-branch trade intra-state (CGST + SGST) or inter-state (IGST)? Branch state first, then the company's registered state; never guessed. */
export async function isIntraState(tx: Tx, branchId: string, supplierState: string): Promise<boolean> {
  const b = await getBranch(tx, branchId);
  const state = b.stateCode ?? (await getCompanyProfile(tx)).stateCode;
  if (!state)
    throw new DomainError(
      'BRANCH_STATE_MISSING',
      'the branch (or the company profile) has no GST state; set the state under Settings > Company (or Settings > Branches) before buying',
      {
        branchId,
      },
    );
  return state === supplierState;
}

export interface PostingSettings {
  allowDirectPurchase: boolean;
  receiptTolerancePct: string;
  priceTolerancePct: string;
  version: number;
}
export async function loadSettings(tx: Tx): Promise<PostingSettings> {
  await tx.query(`INSERT INTO procurement.setting (tenant_id) VALUES (shared.current_tenant()) ON CONFLICT DO NOTHING`);
  const r = await tx.query(
    `SELECT allow_direct_purchase, receipt_tolerance_pct::text AS rt, price_tolerance_pct::text AS pt, version FROM procurement.setting`,
  );
  const x = r.rows[0]!;
  return {
    allowDirectPurchase: x.allow_direct_purchase as boolean,
    receiptTolerancePct: x.rt as string,
    priceTolerancePct: x.pt as string,
    version: x.version as number,
  };
}

export const newId = uuidv7;
export const ilike = (s: string): string => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
