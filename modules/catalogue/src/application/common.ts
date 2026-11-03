import { DomainError, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';

/** Today's business date in India (the product's only jurisdiction today, M03-OD-02), computed by the database so the app and the data agree on "now". */
export async function businessToday(tx: Tx): Promise<string> {
  const r = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`);
  return r.rows[0]!.d;
}

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });

/** Event payloads carry ids, codes and the NAMES of changed fields only - never prices or cost (D2901 §5). */
export const emit = (tx: Tx, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown>, version = 1): Promise<string> =>
  writeOutbox(tx, { aggregateType, aggregateId, eventType, payload, aggregateVersion: version });

export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
export function staleVersion(current: number): DomainError {
  return new DomainError('STALE_VERSION', 'the record was changed by someone else; reload and try again', { currentVersion: current });
}
export function fieldError(field: string, message: string, code = 'VALIDATION_FAILED'): DomainError {
  return new DomainError(code, `${field}: ${message}`, { errors: [{ field, message }] });
}

/** What the caller may see and do beyond the route permission. Cost fields need inventory.value.view; regulated flags need product.regulated. */
export interface Access {
  canSeeCost: boolean;
  canRegulate: boolean;
}
export const NO_EXTRA_ACCESS: Access = { canSeeCost: false, canRegulate: false };

/** Facts about stock live in M05; the catalogue asks through this port (INV-08) and never reads inventory tables. Wired at the composition root. */
export interface SkuActivityProbe {
  /** True once the SKU has any stock movement: base unit and tracking flags are then frozen (D2901 rule 6). */
  hasMovements(tx: Tx, skuId: string): Promise<boolean>;
  /** On-hand stock per branch (only branches with stock > 0), for the deactivate warning (UC-049). */
  stockByBranch(tx: Tx, skuId: string): Promise<{ branchId: string; branchCode: string; branchName: string; qty: string }[]>;
}
/** The plan's SKU allowance (M01 `limit.skus`); M04 may not import M01, so the composition root supplies it. */
export interface SkuLimitGate {
  assertCanAdd(tx: Tx, currentCount: number): Promise<void>;
}
export interface CatalogueDeps {
  probe: SkuActivityProbe;
  limit: SkuLimitGate;
}

/** One writer at a time per franchise for operations whose result depends on a count or on the tree (SKU limit, category moves, code allocation). */
export async function lockCatalogue(tx: Tx, what: string): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('catalogue.${what}:' || shared.current_tenant()::text, 0))`);
}

/** Allocates the next value of a per-franchise counter (the UPDATE takes the row lock, so concurrent callers get distinct numbers). */
export async function nextCounter(tx: Tx, name: 'SKU_CODE' | 'BARCODE'): Promise<number> {
  await tx.query(`INSERT INTO catalogue.counter (tenant_id, name) VALUES (shared.current_tenant(), $1) ON CONFLICT DO NOTHING`, [name]);
  const r = await tx.query<{ n: string }>(`UPDATE catalogue.counter SET next_no = next_no + 1 WHERE name = $1 RETURNING (next_no - 1)::text AS n`, [name]);
  return Number(r.rows[0]!.n);
}

export const ilike = (s: string): string => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
