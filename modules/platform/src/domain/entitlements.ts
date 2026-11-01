import { DomainError } from '#kernel';

// Entitlement model (Doc 21 §4, UC-010/011/422). Stable entitlement ids ("keys") map to values in each plan version.
//  - `module.<code>`  BOOLEAN : is a module licensed for the franchise?
//  - `limit.<name>`   LIMIT   : numeric quota; NULL means UNLIMITED (UC-010 §7). A non-negative safe integer otherwise.
// Units that are not decided yet are NOT guessed: storage is in bytes (unambiguous); the AI quota unit is open (ADR 0003 / M01-OD-16).

/** Modules that can be licensed on/off. `identity` (M02) and `org` (M03) are the core and are always enabled. */
export const TOGGLEABLE_MODULES = [
  'catalogue',
  'inventory',
  'procurement',
  'sales',
  'customer',
  'credit',
  'finance',
  'compliance',
  'hr',
  'reporting',
  'comms',
  'ai',
  'integration',
] as const;
export const ALWAYS_ON_MODULES = ['identity', 'org'] as const;
export type ModuleCode = (typeof TOGGLEABLE_MODULES)[number];

export const LIMIT_KEYS = [
  'limit.branches',
  'limit.users',
  'limit.devices',
  'limit.skus',
  'limit.invoices_per_month',
  'limit.storage_bytes',
  'limit.ai_quota_units',
  'limit.messages_per_month',
] as const;

export const MODULE_KEYS: readonly string[] = TOGGLEABLE_MODULES.map((m) => `module.${m}`);
export const ALL_KEYS: readonly string[] = [...MODULE_KEYS, ...LIMIT_KEYS];

export type EntitlementKind = 'BOOLEAN' | 'LIMIT';
export function kindOfKey(key: string): EntitlementKind {
  if (MODULE_KEYS.includes(key)) return 'BOOLEAN';
  if ((LIMIT_KEYS as readonly string[]).includes(key)) return 'LIMIT';
  throw new DomainError('VALIDATION_FAILED', `unknown entitlement key "${key}"`, { errors: [{ field: key, message: 'unknown entitlement key' }] });
}

/** A value as stored: BOOLEAN keys use `bool`, LIMIT keys use `limit` (null = unlimited). */
export type EntitlementValue = { kind: 'BOOLEAN'; bool: boolean } | { kind: 'LIMIT'; limit: number | null };

/** Validates and normalises one input value for a key. Booleans for module keys; for limit keys a non-negative safe integer or null (= unlimited). */
export function parseEntitlementValue(key: string, raw: unknown): EntitlementValue {
  const kind = kindOfKey(key);
  if (kind === 'BOOLEAN') {
    if (typeof raw !== 'boolean') throw invalid(key, 'must be true or false');
    return { kind, bool: raw };
  }
  if (raw === null) return { kind, limit: null };
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) throw invalid(key, 'must be a non-negative integer, or null for unlimited');
  return { kind, limit: raw };
}
function invalid(field: string, message: string): DomainError {
  return new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
}

export interface StoredEntitlement {
  key: string;
  kind: EntitlementKind;
  boolValue: boolean | null;
  /** bigint column, delivered as text by the driver. */
  limitValue: string | null;
}
export interface StoredOverride extends StoredEntitlement {
  id: string;
  effectiveFrom: Date;
  effectiveUntil: Date | null;
  createdAt: Date;
  /**
   * Whether the override's window contains "now", decided BY THE DATABASE (microsecond precision, same clock that stamped effective_from).
   * When present it takes precedence over comparing the (millisecond-precision) JS dates; pure callers/tests may omit it.
   */
  active?: boolean;
}

export type EntitlementSource = 'PLAN' | 'OVERRIDE' | 'ALWAYS_ON' | 'DEFAULT_DENY';
export interface ResolvedEntitlement {
  key: string;
  kind: EntitlementKind;
  /** BOOLEAN keys. */
  enabled?: boolean;
  /** LIMIT keys: null = unlimited. */
  limit?: number | null;
  source: EntitlementSource;
  overrideId?: string;
}

const toValue = (s: StoredEntitlement): EntitlementValue =>
  s.kind === 'BOOLEAN' ? { kind: 'BOOLEAN', bool: s.boolValue === true } : { kind: 'LIMIT', limit: s.limitValue === null ? null : Number(s.limitValue) };

function build(key: string, v: EntitlementValue, source: EntitlementSource, overrideId?: string): ResolvedEntitlement {
  const base = v.kind === 'BOOLEAN' ? { key, kind: v.kind, enabled: v.bool, source } : { key, kind: v.kind, limit: v.limit, source };
  return overrideId ? { ...base, overrideId } : base;
}

/**
 * Deterministic entitlement evaluation (UC-011 "deterministic/auditable"). Pure function of (plan snapshot, overrides, time):
 *   1. an override whose window contains `asOf` wins over the plan; among several, the one created LAST wins (createdAt, then id - ids are time-ordered UUIDv7);
 *   2. otherwise the value from the plan version snapshot;
 *   3. otherwise DENY: modules disabled (core modules `identity`/`org` always on), limits 0. A published plan version defines every key, so this only applies to
 *      keys introduced after the version was sold - never silently "unlimited".
 * Proposed precedence (M01-OD-06) - see ADR 0003.
 */
export function evaluateEntitlements(plan: readonly StoredEntitlement[], overrides: readonly StoredOverride[], asOf: Date): Map<string, ResolvedEntitlement> {
  const out = new Map<string, ResolvedEntitlement>();
  const planByKey = new Map(plan.map((p) => [p.key, p]));
  const active = overrides.filter((o) => o.active ?? (o.effectiveFrom <= asOf && (o.effectiveUntil === null || asOf < o.effectiveUntil)));
  const overrideByKey = new Map<string, StoredOverride>();
  for (const o of active) {
    const cur = overrideByKey.get(o.key);
    if (!cur || o.createdAt > cur.createdAt || (o.createdAt.getTime() === cur.createdAt.getTime() && o.id > cur.id)) overrideByKey.set(o.key, o);
  }
  for (const key of ALL_KEYS) {
    const o = overrideByKey.get(key);
    const p = planByKey.get(key);
    if (o) out.set(key, build(key, toValue(o), 'OVERRIDE', o.id));
    else if (p) out.set(key, build(key, toValue(p), 'PLAN'));
    else if (key.startsWith('module.')) out.set(key, build(key, { kind: 'BOOLEAN', bool: false }, 'DEFAULT_DENY'));
    else out.set(key, build(key, { kind: 'LIMIT', limit: 0 }, 'DEFAULT_DENY'));
  }
  for (const m of ALWAYS_ON_MODULES) out.set(`module.${m}`, { key: `module.${m}`, kind: 'BOOLEAN', enabled: true, source: 'ALWAYS_ON' });
  return out;
}

/** A plan version may be published only if it defines EVERY known key explicitly (no silent defaults, no accidental "unlimited"). */
export function missingKeysForPublish(defined: readonly string[]): string[] {
  const have = new Set(defined);
  return ALL_KEYS.filter((k) => !have.has(k));
}
