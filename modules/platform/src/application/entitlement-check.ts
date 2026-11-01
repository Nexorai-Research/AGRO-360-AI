import { DomainError } from '#kernel';
import { ALWAYS_ON_MODULES, TOGGLEABLE_MODULES, evaluateEntitlements } from '../domain/entitlements.ts';
import type { ResolvedEntitlement, StoredEntitlement, StoredOverride } from '../domain/entitlements.ts';
import type { Db } from './infra.ts';

// EntitlementCheck port (D2701 M01: "TenantDirectory, EntitlementCheck"). Business modules call these from their own unit of work to enforce licensing
// SERVER-SIDE (UC-011/422): UI/menu hiding is never the control. Reads only tenant-scoped snapshot rows, so it works for the tenant role (RLS) and for
// platform tooling alike.

export interface SubscriptionInfo {
  subscriptionId: string;
  planCode: string;
  versionNo: number;
  effectiveFrom: Date;
}
export interface EffectiveEntitlements {
  /** Null when the franchise has no assignment in effect: everything is then denied except the always-on core modules. */
  subscription: SubscriptionInfo | null;
  asOf: Date;
  entitlements: Map<string, ResolvedEntitlement>;
}

interface EntRow {
  key: string;
  kind: 'BOOLEAN' | 'LIMIT';
  bool_value: boolean | null;
  limit_value: string | null;
}
const toStored = (r: EntRow): StoredEntitlement => ({ key: r.key, kind: r.kind, boolValue: r.bool_value, limitValue: r.limit_value });

/** Effective entitlements of one franchise at `asOf` (default: now). Deterministic: see evaluateEntitlements. */
export async function loadEntitlements(db: Db, tenantId: string, at?: Date): Promise<EffectiveEntitlements> {
  // "Now" is the DATABASE clock (the same clock that stamps effective_from), never the app server's, and every time comparison is done IN SQL: JS dates have
  // millisecond precision, PostgreSQL timestamptz has microseconds, so comparing in JS could hide an assignment made earlier in the very same transaction.
  const atParam = at ?? null;
  const asOf = at ?? (await db.query<{ t: Date }>('SELECT now() AS t')).rows[0]!.t; // for display/pure evaluation only
  // The current assignment = the latest one whose effective_from has passed (future-dated assignments do not apply yet).
  const sub = await db.query<{ id: string; plan_code: string; version_no: number; effective_from: Date }>(
    `SELECT id, plan_code, version_no, effective_from FROM platform.subscription
      WHERE tenant_id = $1 AND effective_from <= COALESCE($2::timestamptz, now()) ORDER BY effective_from DESC, id DESC LIMIT 1`,
    [tenantId, atParam],
  );
  const current = sub.rows[0];
  const planRows = current
    ? (
        await db.query<EntRow>(
          `SELECT key, kind, bool_value, limit_value FROM platform.subscription_entitlement WHERE tenant_id = $1 AND subscription_id = $2`,
          [tenantId, current.id],
        )
      ).rows
    : [];
  const ov = await db.query<EntRow & { id: string; effective_from: Date; effective_until: Date | null; created_at: Date; active: boolean }>(
    `SELECT id, key, kind, bool_value, limit_value, effective_from, effective_until, created_at,
            (effective_from <= COALESCE($2::timestamptz, now()) AND (effective_until IS NULL OR COALESCE($2::timestamptz, now()) < effective_until)) AS active
       FROM platform.entitlement_override WHERE tenant_id = $1`,
    [tenantId, atParam],
  );
  const overrides: StoredOverride[] = ov.rows.map((r) => ({
    ...toStored(r),
    id: r.id,
    effectiveFrom: r.effective_from,
    effectiveUntil: r.effective_until,
    createdAt: r.created_at,
    active: r.active,
  }));
  return {
    subscription: current
      ? { subscriptionId: current.id, planCode: current.plan_code, versionNo: current.version_no, effectiveFrom: current.effective_from }
      : null,
    asOf,
    entitlements: evaluateEntitlements(planRows.map(toStored), overrides, asOf),
  };
}

/** Throws MODULE_NOT_ENABLED (HTTP 403) unless the module is licensed for the franchise (UC-011 §3). Core modules (identity, org) are always enabled. */
export async function assertModuleEnabled(db: Db, tenantId: string, module: string, asOf?: Date): Promise<void> {
  const known = (TOGGLEABLE_MODULES as readonly string[]).includes(module) || (ALWAYS_ON_MODULES as readonly string[]).includes(module);
  if (!known) throw new DomainError('MODULE_NOT_ENABLED', `module "${module}" is not a licensable module`); // unknown => deny (fail closed)
  const { entitlements } = await loadEntitlements(db, tenantId, asOf);
  if (entitlements.get(`module.${module}`)?.enabled !== true)
    throw new DomainError('MODULE_NOT_ENABLED', `module "${module}" is not enabled for this franchise`, { module });
}

/** Current quota for a limit key: a number, or null when unlimited. Unknown key => 0 (deny). Counting/enforcement (UC-012) arrives with the metering slice. */
export async function getLimit(db: Db, tenantId: string, key: string, asOf?: Date): Promise<number | null> {
  const e = (await loadEntitlements(db, tenantId, asOf)).entitlements.get(key);
  return e && e.kind === 'LIMIT' ? (e.limit ?? null) : 0;
}
