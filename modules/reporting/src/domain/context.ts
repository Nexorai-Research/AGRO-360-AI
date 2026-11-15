import { createHash } from 'node:crypto';

// The Business Context Engine, pure part (Prompt 12). It owns no business data: every figure comes from the module that owns it (through that module's public port, under the caller's own access)
// and is wrapped in an envelope that says where it came from, how fresh it is and whether it is complete. Nothing here reads a database, caches a value or calls another module.

export type ContextKind =
  | 'organisation.branches'
  | 'product.catalogue'
  | 'inventory.stock'
  | 'inventory.expiry'
  | 'sales.performance'
  | 'business.dashboard'
  | 'customer.directory'
  | 'finance.position'
  | 'finance.payables'
  | 'finance.reconciliation'
  | 'tax.summary'
  | 'compliance.alerts'
  | 'payroll.outlook'
  | 'comms.delivery';

/** How a value was obtained: ACTUAL = read as recorded; DERIVED = computed from records by an owning module's rule; ESTIMATED = a model or assumption (never produced by this engine). */
export type ValueKind = 'ACTUAL' | 'DERIVED' | 'ESTIMATED';
export type Classification = 'OPERATIONAL' | 'COMMERCIAL' | 'FINANCIAL' | 'PERSONAL';
export type FreshnessClass = 'REAL_TIME' | 'NEAR_REAL_TIME' | 'PERIODIC' | 'HISTORICAL' | 'STALE' | 'UNKNOWN';
/** AVAILABLE = returned; DENIED = the caller lacks the permission (named, never silently dropped); MISSING = the source has nothing; ERROR = the source failed (the reason is not exposed). */
export type ElementStatus = 'AVAILABLE' | 'DENIED' | 'MISSING' | 'ERROR';

export interface Provenance {
  sourceModule: string;
  /** The owning module's public port or report the value came from. */
  sourceRef: string;
  /** When the source says the data is as of (the source's own clock); null when the source does not say. */
  sourceAsOf: string | null;
  /** When this engine read it (kept apart from sourceAsOf: the two are never merged). */
  processedAt: string;
  projectionVersion: number;
  /** LIVE = read from the owner for this request; PROJECTION = read from the stored read model, so `projectedAt` and the lag fields say how old it is. */
  mode: 'LIVE' | 'PROJECTION';
  projectedAt: string | null;
  /** Seconds the data is behind the newest known change (age of the oldest change not yet reflected); 0 when nothing is pending; null for LIVE. */
  lagSeconds: number | null;
  /** How many changes happened after the projection was read; null for LIVE. */
  pendingEvents: number | null;
}
export interface ContextElement<T = unknown> {
  id: ContextKind;
  status: ElementStatus;
  valueKind: ValueKind;
  classification: Classification;
  freshness: FreshnessClass;
  /** Seconds between the source time and processing time; null when unknown. */
  ageSeconds: number | null;
  provenance: Provenance;
  /** True when the source returned fewer rows than exist (a limit was reached). */
  truncated: boolean;
  data: T | null;
  notes: string[];
}

/** The version of the envelope and of the rules in this file; part of every cache key and every provenance record. */
export const PROJECTION_VERSION = 1;

export interface FreshnessPolicy {
  /** What the source delivers when it is healthy. */
  nominal: Exclude<FreshnessClass, 'STALE' | 'UNKNOWN'>;
  /** Older than this = STALE, whatever the nominal class says. null = no limit (historical). */
  maxStalenessSeconds: number | null;
  classification: Classification;
  valueKind: ValueKind;
  sourceModule: string;
  sourceRef: string;
}
/** One row per context kind: the owner, how it is updated and how stale it may be. Stock and sales are read live from the owner's records; nothing here is a copy. */
export const POLICIES: Readonly<Record<ContextKind, FreshnessPolicy>> = {
  'organisation.branches': {
    nominal: 'PERIODIC',
    maxStalenessSeconds: 86_400,
    classification: 'OPERATIONAL',
    valueKind: 'ACTUAL',
    sourceModule: 'M03',
    sourceRef: 'org.listBranches',
  },
  'product.catalogue': {
    nominal: 'PERIODIC',
    maxStalenessSeconds: 86_400,
    classification: 'COMMERCIAL',
    valueKind: 'ACTUAL',
    sourceModule: 'M04',
    sourceRef: 'catalogue.listProducts',
  },
  'inventory.stock': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 300,
    classification: 'COMMERCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M13/M05',
    sourceRef: 'reporting.inventoryReport(stock)',
  },
  'inventory.expiry': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 300,
    classification: 'COMMERCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M13/M05',
    sourceRef: 'reporting.inventoryReport(expiry)',
  },
  'sales.performance': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 900,
    classification: 'FINANCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M13/M07',
    sourceRef: 'reporting.salesAnalysis',
  },
  'business.dashboard': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 900,
    classification: 'FINANCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M13',
    sourceRef: 'reporting.ownerDashboard',
  },
  'customer.directory': {
    nominal: 'PERIODIC',
    maxStalenessSeconds: 86_400,
    classification: 'PERSONAL',
    valueKind: 'ACTUAL',
    sourceModule: 'M08',
    sourceRef: 'customer.searchCustomers',
  },
  'finance.position': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 300,
    classification: 'FINANCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M13/M09/M10',
    sourceRef: 'reporting.cashPosition',
  },
  'finance.payables': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 300,
    classification: 'FINANCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M06',
    sourceRef: 'procurement.payablesDue',
  },
  'finance.reconciliation': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 600,
    classification: 'FINANCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M09/M10',
    sourceRef: 'credit.receivablesReconciliation',
  },
  'tax.summary': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 900,
    classification: 'FINANCIAL',
    valueKind: 'DERIVED',
    sourceModule: 'M13/M11',
    sourceRef: 'reporting.taxSummary',
  },
  'compliance.alerts': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 900,
    classification: 'OPERATIONAL',
    valueKind: 'ACTUAL',
    sourceModule: 'M11',
    sourceRef: 'compliance.openComplianceAlerts',
  },
  'payroll.outlook': {
    nominal: 'PERIODIC',
    maxStalenessSeconds: 3600,
    classification: 'PERSONAL',
    valueKind: 'DERIVED',
    sourceModule: 'M12',
    sourceRef: 'hr.payrollOutlook',
  },
  'comms.delivery': {
    nominal: 'NEAR_REAL_TIME',
    maxStalenessSeconds: 300,
    classification: 'OPERATIONAL',
    valueKind: 'ACTUAL',
    sourceModule: 'M14',
    sourceRef: 'comms.deliverySummary',
  },
};

/**
 * Names the freshness of a value. Stale data is never called real-time: a value older than the policy allows is STALE, one with no source time is UNKNOWN, and a source time in the future of the
 * processing time is also UNKNOWN (the two clocks disagree, so no age is claimed). `historical` marks data about a closed past period, which does not go stale.
 */
export function classifyFreshness(
  policy: FreshnessPolicy,
  sourceAsOf: string | null,
  processedAt: string,
  historical = false,
): { freshness: FreshnessClass; ageSeconds: number | null } {
  if (sourceAsOf === null) return { freshness: 'UNKNOWN', ageSeconds: null };
  const a = Date.parse(sourceAsOf);
  const b = Date.parse(processedAt);
  if (Number.isNaN(a) || Number.isNaN(b)) return { freshness: 'UNKNOWN', ageSeconds: null };
  const age = Math.round((b - a) / 1000);
  if (age < 0) return { freshness: 'UNKNOWN', ageSeconds: null };
  if (historical) return { freshness: 'HISTORICAL', ageSeconds: age };
  if (policy.maxStalenessSeconds !== null && age > policy.maxStalenessSeconds) return { freshness: 'STALE', ageSeconds: age };
  return { freshness: policy.nominal, ageSeconds: age };
}

/** Wraps a value an owning module returned. */
export function elementOf<T>(
  kind: ContextKind,
  args: { data: T; sourceAsOf: string | null; processedAt: string; truncated?: boolean; historical?: boolean; notes?: string[] },
): ContextElement<T> {
  const p = POLICIES[kind];
  const f = classifyFreshness(p, args.sourceAsOf, args.processedAt, args.historical ?? false);
  const notes = [...(args.notes ?? [])];
  if (f.freshness === 'STALE') notes.push(`older than the ${p.maxStalenessSeconds} s this context allows`);
  if (f.freshness === 'UNKNOWN') notes.push('the source did not give a usable time; freshness is not claimed');
  return {
    id: kind,
    status: 'AVAILABLE',
    valueKind: p.valueKind,
    classification: p.classification,
    freshness: f.freshness,
    ageSeconds: f.ageSeconds,
    provenance: {
      sourceModule: p.sourceModule,
      sourceRef: p.sourceRef,
      sourceAsOf: args.sourceAsOf,
      processedAt: args.processedAt,
      projectionVersion: PROJECTION_VERSION,
      mode: 'LIVE',
      projectedAt: null,
      lagSeconds: null,
      pendingEvents: null,
    },
    truncated: args.truncated ?? false,
    data: args.data,
    notes,
  };
}
/** An element that carries no data, with the reason made visible. */
export function absentElement(kind: ContextKind, status: Exclude<ElementStatus, 'AVAILABLE'>, processedAt: string, note: string): ContextElement<never> {
  const p = POLICIES[kind];
  return {
    id: kind,
    status,
    valueKind: p.valueKind,
    classification: p.classification,
    freshness: 'UNKNOWN',
    ageSeconds: null,
    provenance: {
      sourceModule: p.sourceModule,
      sourceRef: p.sourceRef,
      sourceAsOf: null,
      processedAt,
      projectionVersion: PROJECTION_VERSION,
      mode: 'LIVE',
      projectedAt: null,
      lagSeconds: null,
      pendingEvents: null,
    },
    truncated: false,
    data: null,
    notes: [note],
  };
}

export interface Completeness {
  status: 'COMPLETE' | 'PARTIAL' | 'EMPTY';
  available: ContextKind[];
  denied: ContextKind[];
  missing: ContextKind[];
  failed: ContextKind[];
  stale: ContextKind[];
  truncated: ContextKind[];
}
/** A set of elements is COMPLETE only when every one is AVAILABLE, none is STALE or UNKNOWN-old and none was cut short; otherwise PARTIAL (or EMPTY when nothing is available). */
export function completenessOf(elements: readonly ContextElement[]): Completeness {
  const ids = (f: (e: ContextElement) => boolean): ContextKind[] => elements.filter(f).map((e) => e.id);
  const available = ids((e) => e.status === 'AVAILABLE');
  const c: Completeness = {
    status: 'COMPLETE',
    available,
    denied: ids((e) => e.status === 'DENIED'),
    missing: ids((e) => e.status === 'MISSING'),
    failed: ids((e) => e.status === 'ERROR'),
    stale: ids((e) => e.status === 'AVAILABLE' && e.freshness === 'STALE'),
    truncated: ids((e) => e.truncated),
  };
  if (available.length === 0) c.status = 'EMPTY';
  else if (c.denied.length || c.missing.length || c.failed.length || c.stale.length || c.truncated.length || elements.length === 0) c.status = 'PARTIAL';
  return c;
}

// ---- resolving "which one do you mean" ------------------------------------------------------------------------------------------------------------------------------------
export interface Candidate {
  id: string;
  code?: string | null;
  name: string;
}
export type Resolution<C extends Candidate> =
  { outcome: 'RESOLVED'; match: C; by: 'ID' | 'CODE' } | { outcome: 'AMBIGUOUS'; candidates: C[] } | { outcome: 'NOT_FOUND' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string): boolean => UUID.test(s);

/**
 * Deterministic entity resolution over the candidates the caller is already allowed to see. An id or an exact code (one match only) resolves. Anything else that matches more than one candidate is AMBIGUOUS:
 * the candidates are returned in a stable order and none is chosen. A name match is never promoted to RESOLVED, because a name is not an identifier.
 */
export function resolveEntity<C extends Candidate>(query: string, visible: readonly C[]): Resolution<C> {
  const q = query.trim();
  if (q === '') return { outcome: 'NOT_FOUND' };
  if (isUuid(q)) {
    const hit = visible.find((c) => c.id.toLowerCase() === q.toLowerCase());
    return hit ? { outcome: 'RESOLVED', match: hit, by: 'ID' } : { outcome: 'NOT_FOUND' }; // an id outside the visible set is "not found", never "forbidden": existence is not revealed
  }
  const lower = q.toLowerCase();
  const byCode = visible.filter((c) => c.code != null && c.code.toLowerCase() === lower);
  if (byCode.length === 1) return { outcome: 'RESOLVED', match: byCode[0]!, by: 'CODE' };
  const loose =
    byCode.length > 1 ? byCode : visible.filter((c) => c.name.toLowerCase().includes(lower) || (c.code != null && c.code.toLowerCase().includes(lower)));
  if (loose.length === 0) return { outcome: 'NOT_FOUND' };
  return { outcome: 'AMBIGUOUS', candidates: [...loose].sort((x, y) => x.name.localeCompare(y.name) || x.id.localeCompare(y.id)) };
}

// ---- bounds ---------------------------------------------------------------------------------------------------------------------------------------------------------------
export const MAX_LIST = 200;
/** A request limit, bounded: a missing value gives the default, a bad one is refused by the caller (this only clamps a valid number). */
export const boundedLimit = (n: number | undefined, dflt: number, max = MAX_LIST): number => Math.min(Math.max(Math.trunc(n ?? dflt), 1), max);
export function limitRows<R>(rows: readonly R[], max: number): { rows: R[]; truncated: boolean } {
  return { rows: rows.slice(0, max), truncated: rows.length > max };
}

/**
 * A cache key that carries every dimension that decides who may see the value: the franchise, the branch scope, the permissions (hashed, so a change of role gives a new key and the old value is simply never
 * found again), the kind, the parameters and the engine version. Nothing in it is a secret. A cache is NOT built on it yet; the function exists so the isolation rules are fixed and tested first.
 */
export function cacheKey(p: {
  tenantId: string;
  scope: readonly string[];
  perms: readonly string[];
  kind: ContextKind;
  params?: Record<string, string | number | boolean | null | undefined>;
}): string {
  if (!isUuid(p.tenantId)) throw new Error('cacheKey: a tenant id is required');
  const access = createHash('sha256')
    .update(JSON.stringify([[...p.scope].sort(), [...p.perms].sort()]))
    .digest('hex')
    .slice(0, 16);
  const params = Object.entries(p.params ?? {})
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${String(v)}`)
    .join('&');
  return `ctx:v${PROJECTION_VERSION}:${p.tenantId}:${access}:${p.kind}:${createHash('sha256').update(params).digest('hex').slice(0, 16)}`;
}

// ---- the view given to AI (M15), tier T0: read-only information -----------------------------------------------------------------------------------------------------------
export interface AiView {
  tier: 'T0';
  /** Everything below is source fact except `claims`, which is empty here: this engine never writes an opinion into a fact. */
  facts: { kind: ContextKind; valueKind: ValueKind; freshness: FreshnessClass; provenance: Provenance; data: unknown }[];
  claims: never[];
  withheld: { kind: ContextKind; reason: string }[];
  limits: { maxRecordsPerKind: number };
}
const PERSONAL_KEYS = new Set(['mobile', 'phone', 'email', 'address', 'aadhaar', 'pan', 'gstin', 'dob', 'birthDate', 'whatsapp']);
/** Removes personal fields at every depth and caps lists. Personal-classified elements are withheld whole: the model gets no customer records. */
export function toAiView(elements: readonly ContextElement[], maxRecords = 25): AiView {
  const strip = (v: unknown, depth = 0): unknown => {
    if (depth > 6) return null;
    if (Array.isArray(v)) return v.slice(0, maxRecords).map((x) => strip(x, depth + 1));
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => !PERSONAL_KEYS.has(k))
          .map(([k, x]) => [k, strip(x, depth + 1)]),
      );
    return v;
  };
  const out: AiView = { tier: 'T0', facts: [], claims: [], withheld: [], limits: { maxRecordsPerKind: maxRecords } };
  for (const e of elements) {
    if (e.status !== 'AVAILABLE')
      out.withheld.push({
        kind: e.id,
        reason: e.status === 'DENIED' ? 'the user may not see it' : e.status === 'MISSING' ? 'no source data' : 'the source failed',
      });
    else if (e.classification === 'PERSONAL') out.withheld.push({ kind: e.id, reason: 'personal data is not given to AI' });
    else out.facts.push({ kind: e.id, valueKind: e.valueKind, freshness: e.freshness, provenance: e.provenance, data: strip(e.data) });
  }
  return out;
}

// ---- projections: the stored read model, its age and its lag ---------------------------------------------------------------------------------------------------------------
/** The kinds that have a stored projection: tenant-wide aggregates whose owner has a cheap read port. They are listed here and in the migration check, nowhere else. */
export const PROJECTED_KINDS: readonly ContextKind[] = [
  'finance.position',
  'finance.payables',
  'finance.reconciliation',
  'tax.summary',
  'compliance.alerts',
  'payroll.outlook',
  'comms.delivery',
];
export const isProjected = (k: ContextKind): boolean => PROJECTED_KINDS.includes(k);
export type ProjectionStatus = 'OK' | 'FAILED' | 'QUARANTINED';
/** After this many failures in a row a projection is QUARANTINED: it stops retrying by itself (a poison source cannot loop forever) and waits for an explicit rebuild. */
export const MAX_PROJECTION_FAILURES = 5;
/** Even with new changes, a projection is not read again sooner than this (a busy franchise does not recompute on every tick). */
export const MIN_REFRESH_SECONDS = 30;

export interface ProjectionRow {
  status: ProjectionStatus;
  projectedAt: string | null;
  sourceEventId: string | null;
  failureCount: number;
}
/** Half the staleness limit, so a projection is refreshed well before it would be called STALE. */
export const refreshAfterSeconds = (kind: ContextKind): number => Math.floor((POLICIES[kind].maxStalenessSeconds ?? 86_400) / 2);

/**
 * Whether the projection of `kind` should be read again now. A missing or FAILED row is retried; a QUARANTINED one is not; an OK one is refreshed when it is older than half its staleness limit, or when
 * the franchise has a newer change than the projection has seen and the projection is at least MIN_REFRESH_SECONDS old. The projection is recomputed from the owner's records each time, so a duplicate or
 * out-of-order change can only cause an extra refresh, never a wrong figure.
 */
export function refreshDecision(kind: ContextKind, row: ProjectionRow | null, latestEventId: string | null, now: string): 'REFRESH' | 'SKIP' | 'QUARANTINED' {
  if (!row) return 'REFRESH';
  if (row.status === 'QUARANTINED') return 'QUARANTINED';
  if (row.status === 'FAILED' || !row.projectedAt) return 'REFRESH';
  const age = (Date.parse(now) - Date.parse(row.projectedAt)) / 1000;
  if (Number.isNaN(age) || age < 0) return 'REFRESH';
  if (age >= refreshAfterSeconds(kind)) return 'REFRESH';
  const newer = latestEventId !== null && (row.sourceEventId === null || latestEventId > row.sourceEventId);
  return newer && age >= MIN_REFRESH_SECONDS ? 'REFRESH' : 'SKIP';
}
/** The state after one more failed read: FAILED until the limit, then QUARANTINED. */
export const afterFailure = (failureCount: number): { status: 'FAILED' | 'QUARANTINED'; failureCount: number } => ({
  failureCount: failureCount + 1,
  status: failureCount + 1 >= MAX_PROJECTION_FAILURES ? 'QUARANTINED' : 'FAILED',
});

/**
 * An element made from a stored projection. The age is measured from when the owner was read (`projectedAt`), and the lag is how long the oldest change the projection has not seen has existed.
 * A projection with changes pending for longer than the staleness limit is STALE even if it was read a moment ago, and the note says how many changes are not reflected.
 */
export function elementFromProjection<T>(
  kind: ContextKind,
  a: { data: T; projectedAt: string; processedAt: string; pendingEvents: number; lagSeconds: number; truncated?: boolean },
): ContextElement<T> {
  const p = POLICIES[kind];
  const base = elementOf(kind, { data: a.data, sourceAsOf: a.projectedAt, processedAt: a.processedAt, ...(a.truncated ? { truncated: true } : {}) });
  const notes = [...base.notes, 'read from the stored projection, not from the owner'];
  let freshness = base.freshness;
  if (a.pendingEvents > 0) {
    notes.push(`${a.pendingEvents} newer change${a.pendingEvents === 1 ? '' : 's'} not yet reflected`);
    if (p.maxStalenessSeconds !== null && a.lagSeconds > p.maxStalenessSeconds) freshness = 'STALE';
  }
  return {
    ...base,
    freshness,
    notes,
    provenance: { ...base.provenance, mode: 'PROJECTION', projectedAt: a.projectedAt, lagSeconds: a.lagSeconds, pendingEvents: a.pendingEvents },
  };
}
