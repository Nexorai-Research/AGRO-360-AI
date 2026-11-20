import { DomainError, UUID_RE, withPlatform } from '#kernel';
import type { PlatformContext, Pool } from '#kernel';
import { maskEmail, maskMobile, maskName, validationError } from '../domain/franchise.ts';
import type { FieldError, FranchiseStatus } from '../domain/franchise.ts';
import type { ResolvedEntitlement } from '../domain/entitlements.ts';
import { loadEntitlements } from './entitlement-check.ts';
import { loadProvisioning } from './provisioning.ts';
import type { ProvisionerRegistry, ProvisioningStatus } from './provisioning.ts';
import { serializeEntitlements } from './subscription.ts';

// UC-005 list/search and UC-006 detail. Every figure comes from persisted rows; anything the platform cannot measure yet is reported as UNAVAILABLE
// (never 0, never invented): branch/user counts and last activity belong to other modules and arrive through usage metering (UC-423).

export const UNAVAILABLE_METRICS = ['branchCount', 'userCount', 'lastActivityAt', 'storageBytes'] as const;
const UNAVAILABLE_REASON = 'the franchise-side snapshot job has not recorded it yet, or no service owns the figure (storage)';

export interface ContactView {
  fullName: string | null;
  mobile: string | null;
  email: string | null;
  /** True when the values above are masked because the caller lacks platform.franchise.pii. */
  masked: boolean;
}
export interface FranchiseListItem {
  id: string;
  franchiseId: string;
  code: string;
  displayName: string;
  city: string | null;
  stateCode: string | null;
  status: FranchiseStatus;
  plan: { code: string; versionNo: number } | null;
  version: number;
  createdAt: string;
  contact: ContactView | null;
}
export interface FranchiseList {
  items: FranchiseListItem[];
  next_cursor: string | null;
  unavailableMetrics: readonly string[];
}

const SORTS = {
  created_at: { col: 't.created_at', type: 'timestamptz' },
  name: { col: 't.name', type: 'text' },
  code: { col: 't.code', type: 'text' },
  franchise_id: { col: 't.franchise_id', type: 'text' },
  status: { col: 't.status', type: 'text' },
} as const;
type SortKey = keyof typeof SORTS;
const STATUSES: readonly string[] = ['DRAFT', 'ACTIVE', 'SUSPENDED', 'TERMINATED'];
const MAX_LIMIT = 200; // D2709 pagination: max 200
const DEFAULT_LIMIT = 50;

export interface ListQuery {
  status?: string;
  plan?: string;
  state?: string;
  q?: string;
  sort?: string;
  limit?: string;
  cursor?: string;
}

function contactView(fullName: string | null, mobile: string | null, email: string | null, pii: boolean): ContactView {
  return pii ? { fullName, mobile, email, masked: false } : { fullName: maskName(fullName), mobile: maskMobile(mobile), email: maskEmail(email), masked: true };
}

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

interface Cursor {
  s: string;
  v: string;
  id: string;
}
function decodeCursor(raw: string, sortKey: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (typeof c.v !== 'string' || typeof c.id !== 'string' || !UUID_RE.test(c.id) || c.s !== sortKey) throw new Error('bad cursor');
    return c;
  } catch {
    throw validationError([{ field: 'cursor', message: 'is not a valid cursor for this sort order' }]);
  }
}

/**
 * Directory of franchises. Filters/sort are allow-listed (invalid ones are rejected, never ignored), all values are bound parameters, the page is bounded,
 * and ordering is a stable keyset on (sort column, id). Without platform.franchise.pii the contact is masked AND mobile numbers are not searchable
 * (otherwise a masked screen could still be used to look numbers up).
 */
export async function listFranchises(pool: Pool, ctx: PlatformContext, query: ListQuery, opts: { pii: boolean }): Promise<FranchiseList> {
  const errs: FieldError[] = [];
  const where: string[] = [];
  const params: unknown[] = [];
  const bind = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };

  if (query.status !== undefined) {
    if (!STATUSES.includes(query.status)) errs.push({ field: 'status', message: `must be one of ${STATUSES.join(', ')}` });
    else where.push(`t.status = ${bind(query.status)}`);
  }
  if (query.state !== undefined) {
    if (!/^[0-9]{2}$/.test(query.state)) errs.push({ field: 'state', message: 'must be a 2-digit state code' });
    else where.push(`t.state_code = ${bind(query.state)}`);
  }
  if (query.plan !== undefined) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(query.plan)) errs.push({ field: 'plan', message: 'is not a valid plan code' });
    else
      where.push(
        `lower((SELECT s.plan_code FROM platform.subscription s WHERE s.tenant_id = t.id AND s.effective_from <= now() ORDER BY s.effective_from DESC, s.id DESC LIMIT 1)) = lower(${bind(query.plan)})`,
      );
  }
  if (query.q !== undefined) {
    const q = query.q.trim();
    if (q.length < 1 || q.length > 100) errs.push({ field: 'q', message: 'must be 1-100 characters' });
    else {
      const p = bind(`%${escapeLike(q)}%`);
      const cols = ['t.name', 't.legal_name', 't.franchise_id', 't.code', 't.gstin', ...(opts.pii ? ['c.mobile'] : [])];
      where.push(`(${cols.map((c) => `${c} ILIKE ${p} ESCAPE '\\'`).join(' OR ')})`);
    }
  }

  let sortKey: SortKey = 'created_at';
  let desc = true;
  if (query.sort !== undefined) {
    const neg = query.sort.startsWith('-');
    const k = neg ? query.sort.slice(1) : query.sort;
    if (!(k in SORTS)) errs.push({ field: 'sort', message: `must be one of ${Object.keys(SORTS).join(', ')} (prefix "-" for descending)` });
    else {
      sortKey = k as SortKey;
      desc = neg;
    }
  }
  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    const n = Number(query.limit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) errs.push({ field: 'limit', message: `must be an integer between 1 and ${MAX_LIMIT}` });
    else limit = n;
  }
  const sort = SORTS[sortKey];
  if (query.cursor !== undefined) {
    try {
      const c = decodeCursor(query.cursor, query.sort ?? 'default');
      where.push(`(${sort.col}, t.id) ${desc ? '<' : '>'} (${bind(c.v)}::${sort.type}, ${bind(c.id)}::uuid)`);
    } catch (e) {
      if (e instanceof DomainError) errs.push(...((e.details?.errors as FieldError[]) ?? []));
      else throw e;
    }
  }
  if (errs.length) throw validationError(errs);

  const sql = `
    SELECT t.id, t.franchise_id, t.code, t.name, t.city, t.state_code, t.status, t.version, t.created_at, ${sort.col}::text AS sort_val,
           s.plan_code, s.version_no, c.full_name, c.mobile, c.email
      FROM platform.tenant t
      LEFT JOIN LATERAL (SELECT plan_code, version_no FROM platform.subscription WHERE tenant_id = t.id AND effective_from <= now()
                          ORDER BY effective_from DESC, id DESC LIMIT 1) s ON true
      LEFT JOIN platform.franchise_contact c ON c.tenant_id = t.id AND c.kind = 'PRIMARY_ADMIN'
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY ${sort.col} ${desc ? 'DESC' : 'ASC'}, t.id ${desc ? 'DESC' : 'ASC'}
     LIMIT ${bind(limit + 1)}`;
  const rows = await withPlatform(pool, ctx, (tx) =>
    tx.query<{
      id: string;
      franchise_id: string;
      code: string;
      name: string;
      city: string | null;
      state_code: string | null;
      status: FranchiseStatus;
      version: number;
      created_at: Date;
      sort_val: string;
      plan_code: string | null;
      version_no: number | null;
      full_name: string | null;
      mobile: string | null;
      email: string | null;
    }>(sql, params),
  );
  const page = rows.rows.slice(0, limit);
  const last = page[page.length - 1];
  const more = rows.rows.length > limit && last !== undefined;
  return {
    items: page.map((r) => ({
      id: r.id,
      franchiseId: r.franchise_id,
      code: r.code,
      displayName: r.name,
      city: r.city,
      stateCode: r.state_code,
      status: r.status,
      plan: r.plan_code && r.version_no !== null ? { code: r.plan_code, versionNo: r.version_no } : null,
      version: r.version,
      createdAt: r.created_at.toISOString(),
      contact: r.full_name === null ? null : contactView(r.full_name, r.mobile, r.email, opts.pii),
    })),
    next_cursor: more
      ? Buffer.from(JSON.stringify({ s: query.sort ?? 'default', v: last.sort_val, id: last.id } satisfies Cursor)).toString('base64url')
      : null,
    unavailableMetrics: UNAVAILABLE_METRICS,
  };
}

export interface FranchiseDetail {
  id: string;
  franchiseId: string;
  code: string;
  displayName: string;
  legalName: string | null;
  businessType: string | null;
  address: string | null;
  city: string | null;
  stateCode: string | null;
  gstin: string | null;
  status: FranchiseStatus;
  statusReason: string | null;
  statusChangedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  contact: ContactView | null;
  subscription: { planCode: string; versionNo: number; effectiveFrom: string } | null;
  entitlements: ResolvedEntitlement[];
  provisioning: ProvisioningStatus;
  adminInvite: { status: 'NOT_AVAILABLE'; reason: string };
  usage: {
    /** True once the franchise-side job has recorded the branch and user counts. Storage stays unavailable until a storage service exists. */
    available: boolean;
    reason: string;
    unavailableMetrics: readonly string[];
    metered: { metric: string; period: string; used: number }[];
    /** The franchise's own health snapshot (UC-006); a null figure was not measured. */
    gauges: { branchCount: number | null; userCount: number | null; lastActivityAt: string | null; storageBytes: number | null; measuredAt: string | null };
  };
  recentAudit: { id: string; action: string; outcome: string; actorId: string | null; at: string }[];
}

/** UC-006. An unknown id and an id of a non-existent franchise are indistinguishable (404); there is no cross-franchise drill-down. */
export async function getFranchise(
  pool: Pool,
  ctx: PlatformContext,
  id: string,
  registry: ProvisionerRegistry,
  opts: { pii: boolean },
): Promise<FranchiseDetail> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'franchise not found');
  return withPlatform(pool, ctx, async (tx) => {
    const t = await tx.query<{
      id: string;
      franchise_id: string;
      code: string;
      name: string;
      legal_name: string | null;
      business_type: string | null;
      address: string | null;
      city: string | null;
      state_code: string | null;
      gstin: string | null;
      status: FranchiseStatus;
      status_reason: string | null;
      status_changed_at: Date | null;
      version: number;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, franchise_id, code, name, legal_name, business_type, address, city, state_code, gstin, status, status_reason, status_changed_at, version, created_at, updated_at
         FROM platform.tenant WHERE id = $1`,
      [id],
    );
    const r = t.rows[0];
    if (!r) throw new DomainError('NOT_FOUND', 'franchise not found');
    const c = await tx.query<{ full_name: string; mobile: string | null; email: string | null }>(
      `SELECT full_name, mobile, email FROM platform.franchise_contact WHERE tenant_id = $1 AND kind = 'PRIMARY_ADMIN'`,
      [id],
    );
    const eff = await loadEntitlements(tx, id);
    const audit = await tx.query<{ id: string; action: string; outcome: string; actor_id: string | null; at: Date }>(
      `SELECT id, action, outcome, actor_id, at FROM platform.audit_event WHERE tenant_id = $1 ORDER BY at DESC, id DESC LIMIT 10`,
      [id],
    );
    const metered = await tx.query<{ metric: string; period: string; quantity: string }>(
      `SELECT metric, period::text, quantity::text FROM platform.usage_counter WHERE tenant_id = $1 AND period = (date_trunc('month', now() AT TIME ZONE 'UTC'))::date ORDER BY metric`,
      [id],
    );
    const gq = await tx.query<{ metric: string; value_num: string | null; value_ts: Date | null; measured_at: Date }>(
      `SELECT metric, value_num::text, value_ts, measured_at FROM platform.usage_gauge WHERE tenant_id = $1`,
      [id],
    );
    const gv = new Map(gq.rows.map((x) => [x.metric, x]));
    const num = (m: string): number | null => (gv.get(m)?.value_num != null ? Number(gv.get(m)!.value_num) : null);
    const gauges = {
      branchCount: num('branch_count'),
      userCount: num('user_count'),
      lastActivityAt: gv.get('last_activity_at')?.value_ts?.toISOString() ?? null,
      storageBytes: num('storage_bytes'),
      measuredAt: gq.rows.length ? new Date(Math.max(...gq.rows.map((x) => x.measured_at.getTime()))).toISOString() : null,
    };
    const unavailable = UNAVAILABLE_METRICS.filter(
      (m) =>
        (m === 'branchCount'
          ? gauges.branchCount
          : m === 'userCount'
            ? gauges.userCount
            : m === 'lastActivityAt'
              ? gauges.lastActivityAt
              : gauges.storageBytes) === null,
    );
    return {
      id: r.id,
      franchiseId: r.franchise_id,
      code: r.code,
      displayName: r.name,
      legalName: r.legal_name,
      businessType: r.business_type,
      address: r.address,
      city: r.city,
      stateCode: r.state_code,
      gstin: r.gstin,
      status: r.status,
      statusReason: r.status_reason,
      statusChangedAt: r.status_changed_at?.toISOString() ?? null,
      version: r.version,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      contact: c.rows[0] ? contactView(c.rows[0].full_name, c.rows[0].mobile, c.rows[0].email, opts.pii) : null,
      subscription: eff.subscription
        ? { planCode: eff.subscription.planCode, versionNo: eff.subscription.versionNo, effectiveFrom: eff.subscription.effectiveFrom.toISOString() }
        : null,
      entitlements: serializeEntitlements(eff.entitlements),
      provisioning: await loadProvisioning(tx, id, registry),
      adminInvite: { status: 'NOT_AVAILABLE', reason: 'identity module (M02) is not implemented; FranchiseCreated carries the admin contact id for it' },
      usage: {
        available: gauges.branchCount !== null && gauges.userCount !== null,
        reason: unavailable.length ? `not measured: ${unavailable.join(', ')} (${UNAVAILABLE_REASON})` : 'all figures measured',
        unavailableMetrics: unavailable,
        gauges,
        metered: metered.rows.map((m) => ({ metric: m.metric, period: m.period, used: Number(m.quantity) })),
      },
      recentAudit: audit.rows.map((a) => ({ id: a.id, action: a.action, outcome: a.outcome, actorId: a.actor_id, at: a.at.toISOString() })),
    };
  });
}
