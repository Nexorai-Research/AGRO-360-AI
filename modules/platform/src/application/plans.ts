import { DomainError, UUID_RE, uuidv7, withPlatform } from '#kernel';
import type { PlatformContext, PlatformTx, Pool } from '#kernel';
import { missingKeysForPublish, parseEntitlementValue } from '../domain/entitlements.ts';
import type { EntitlementValue } from '../domain/entitlements.ts';
import { validationError } from '../domain/franchise.ts';
import type { FieldError } from '../domain/franchise.ts';
import { platformIdempotent, writePlatformAudit } from './infra.ts';

// Subscription plans (UC-010). A Plan is the catalogue entry; a PlanVersion carries the limits/modules/prices and is IMMUTABLE once published (Doc 21 §1).
// Retiring a plan/version keeps existing subscriptions intact (their entitlement snapshot is a copy) but removes it from new assignments.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const PLAN_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const MONEY_RE = /^\d{1,15}(\.\d{1,4})?$/;

export interface PlanSummary {
  id: string;
  code: string;
  name: string;
  status: 'ACTIVE' | 'RETIRED';
  versions: PlanVersionSummary[];
}
export interface PlanVersionSummary {
  id: string;
  versionNo: number;
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  currency: string | null;
  priceMonthly: string | null;
  priceYearly: string | null;
  entitlements: Record<string, boolean | number | null>;
  publishedAt: string | null;
}

export function parseCreatePlan(body: unknown): { code: string; name: string } {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!PLAN_CODE_RE.test(code)) errs.push({ field: 'code', message: 'must be 2-32 characters: uppercase letters, digits, "_" or "-"' });
  if (name.length < 2 || name.length > 120) errs.push({ field: 'name', message: 'must be 2-120 characters' });
  for (const k of Object.keys(body)) if (!['code', 'name'].includes(k)) errs.push({ field: k, message: 'is not an accepted field' });
  if (errs.length) throw validationError(errs);
  return { code, name };
}

export interface VersionInput {
  currency: string | null;
  priceMonthly: string | null;
  priceYearly: string | null;
  entitlements: Map<string, EntitlementValue>;
}

/** Validates a plan-version body. Draft versions may be partial; completeness is enforced at publish. Negative/non-integer limits are rejected (UC-010). */
export function parseVersionInput(body: unknown): VersionInput {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  for (const k of Object.keys(body))
    if (!['currency', 'priceMonthly', 'priceYearly', 'entitlements'].includes(k)) errs.push({ field: k, message: 'is not an accepted field' });
  const currency = body.currency === undefined || body.currency === null ? null : String(body.currency).trim().toUpperCase();
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) errs.push({ field: 'currency', message: 'must be a 3-letter ISO 4217 code' });
  const money = (field: 'priceMonthly' | 'priceYearly'): string | null => {
    const raw = body[field];
    if (raw === undefined || raw === null) return null;
    const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
    if (!MONEY_RE.test(s)) {
      errs.push({ field, message: 'must be a non-negative decimal with at most 4 fraction digits' });
      return null;
    }
    return s;
  };
  const priceMonthly = money('priceMonthly');
  const priceYearly = money('priceYearly');
  if ((priceMonthly !== null || priceYearly !== null) && currency === null) errs.push({ field: 'currency', message: 'is required when a price is set' });
  const entitlements = new Map<string, EntitlementValue>();
  if (body.entitlements !== undefined) {
    if (!isObj(body.entitlements)) errs.push({ field: 'entitlements', message: 'must be an object of key -> value' });
    else {
      for (const [k, v] of Object.entries(body.entitlements)) {
        try {
          entitlements.set(k, parseEntitlementValue(k, v));
        } catch (e) {
          if (e instanceof DomainError) errs.push(...((e.details?.errors as FieldError[] | undefined) ?? [{ field: k, message: e.message }]));
          else throw e;
        }
      }
    }
  }
  if (errs.length) throw validationError(errs);
  return { currency, priceMonthly, priceYearly, entitlements };
}

async function insertEntitlements(tx: PlatformTx, versionId: string, ents: Map<string, EntitlementValue>): Promise<void> {
  for (const [key, v] of ents) {
    await tx.query(`INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, bool_value, limit_value) VALUES ($1, $2, $3, $4, $5)`, [
      versionId,
      key,
      v.kind,
      v.kind === 'BOOLEAN' ? v.bool : null,
      v.kind === 'LIMIT' ? v.limit : null,
    ]);
  }
}

export async function loadPlans(tx: PlatformTx, planId?: string): Promise<PlanSummary[]> {
  const plans = await tx.query<{ id: string; code: string; name: string; status: 'ACTIVE' | 'RETIRED' }>(
    `SELECT id, code, name, status FROM platform.plan ${planId ? 'WHERE id = $1' : ''} ORDER BY code`,
    planId ? [planId] : [],
  );
  if (plans.rows.length === 0) return [];
  const ids = plans.rows.map((p) => p.id);
  const versions = await tx.query<{
    id: string;
    plan_id: string;
    version_no: number;
    status: PlanVersionSummary['status'];
    currency: string | null;
    price_monthly: string | null;
    price_yearly: string | null;
    published_at: Date | null;
  }>(
    `SELECT id, plan_id, version_no, status, currency, price_monthly::text AS price_monthly, price_yearly::text AS price_yearly, published_at
       FROM platform.plan_version WHERE plan_id = ANY($1::uuid[]) ORDER BY plan_id, version_no`,
    [ids],
  );
  const ents = await tx.query<{ plan_version_id: string; key: string; kind: string; bool_value: boolean | null; limit_value: string | null }>(
    `SELECT plan_version_id, key, kind, bool_value, limit_value FROM platform.plan_version_entitlement
      WHERE plan_version_id IN (SELECT id FROM platform.plan_version WHERE plan_id = ANY($1::uuid[]))`,
    [ids],
  );
  const entByVersion = new Map<string, Record<string, boolean | number | null>>();
  for (const e of ents.rows) {
    const m = entByVersion.get(e.plan_version_id) ?? {};
    m[e.key] = e.kind === 'BOOLEAN' ? e.bool_value === true : e.limit_value === null ? null : Number(e.limit_value);
    entByVersion.set(e.plan_version_id, m);
  }
  return plans.rows.map((p) => ({
    ...p,
    versions: versions.rows
      .filter((v) => v.plan_id === p.id)
      .map((v) => ({
        id: v.id,
        versionNo: v.version_no,
        status: v.status,
        currency: v.currency,
        priceMonthly: v.price_monthly,
        priceYearly: v.price_yearly,
        entitlements: entByVersion.get(v.id) ?? {},
        publishedAt: v.published_at ? v.published_at.toISOString() : null,
      })),
  }));
}

export async function listPlans(pool: Pool, ctx: PlatformContext): Promise<PlanSummary[]> {
  return withPlatform(pool, ctx, (tx) => loadPlans(tx));
}
export async function getPlan(pool: Pool, ctx: PlatformContext, planId: string): Promise<PlanSummary> {
  if (!UUID_RE.test(planId)) throw new DomainError('NOT_FOUND', 'plan not found');
  const p = (await withPlatform(pool, ctx, (tx) => loadPlans(tx, planId)))[0];
  if (!p) throw new DomainError('NOT_FOUND', 'plan not found');
  return p;
}

export interface Idem {
  key: string;
  requestHash: string;
}

export async function createPlan(pool: Pool, ctx: PlatformContext, idem: Idem, body: unknown): Promise<{ replayed: boolean; result: PlanSummary }> {
  const input = parseCreatePlan(body);
  return withPlatform(pool, ctx, async (tx) => {
    const r = await platformIdempotent(tx, 'platform.plan.create', idem.key, idem.requestHash, async () => {
      const id = uuidv7();
      await tx.query(`INSERT INTO platform.plan (id, code, name, created_by) VALUES ($1, $2, $3, $4)`, [id, input.code, input.name, ctx.actorId]);
      await writePlatformAudit(tx, { action: 'platform.plan.create', targetType: 'platform.plan', targetId: id, detail: { code: input.code } });
      return { id };
    });
    return { replayed: r.replayed, result: (await loadPlans(tx, r.result.id))[0]! };
  });
}

/** Creates the next DRAFT version of a plan (version_no = max + 1). A plan may have one open draft at a time is NOT enforced: several drafts are allowed. */
export async function createVersion(
  pool: Pool,
  ctx: PlatformContext,
  idem: Idem,
  planId: string,
  body: unknown,
): Promise<{ replayed: boolean; result: PlanSummary }> {
  const input = parseVersionInput(body);
  return withPlatform(pool, ctx, async (tx) => {
    const r = await platformIdempotent(tx, 'platform.plan.version.create', idem.key, idem.requestHash, async () => {
      if (!UUID_RE.test(planId)) throw new DomainError('NOT_FOUND', 'plan not found');
      const plan = await tx.query<{ id: string; status: string }>(`SELECT id, status FROM platform.plan WHERE id = $1 FOR UPDATE`, [planId]);
      if (!plan.rows[0]) throw new DomainError('NOT_FOUND', 'plan not found');
      if (plan.rows[0].status !== 'ACTIVE') throw new DomainError('PLAN_NOT_ASSIGNABLE', 'a retired plan cannot get new versions');
      const next = await tx.query<{ n: number }>(`SELECT coalesce(max(version_no), 0) + 1 AS n FROM platform.plan_version WHERE plan_id = $1`, [planId]);
      const versionId = uuidv7();
      await tx.query(
        `INSERT INTO platform.plan_version (id, plan_id, version_no, currency, price_monthly, price_yearly, created_by) VALUES ($1, $2, $3, $4, $5::numeric, $6::numeric, $7)`,
        [versionId, planId, next.rows[0]!.n, input.currency, input.priceMonthly, input.priceYearly, ctx.actorId],
      );
      await insertEntitlements(tx, versionId, input.entitlements);
      await writePlatformAudit(tx, {
        action: 'platform.plan.version.create',
        targetType: 'platform.plan_version',
        targetId: versionId,
        detail: { planId, versionNo: next.rows[0]!.n },
      });
      return { id: planId };
    });
    return { replayed: r.replayed, result: (await loadPlans(tx, r.result.id))[0]! };
  });
}

/** Replaces the content of a DRAFT version (prices + entitlements). Published versions are immutable (database trigger as well). */
export async function updateDraftVersion(
  pool: Pool,
  ctx: PlatformContext,
  idem: Idem,
  planId: string,
  versionId: string,
  body: unknown,
): Promise<{ replayed: boolean; result: PlanSummary }> {
  const input = parseVersionInput(body);
  return withPlatform(pool, ctx, async (tx) => {
    const r = await platformIdempotent(tx, 'platform.plan.version.update', idem.key, idem.requestHash, async () => {
      const v = await lockVersion(tx, planId, versionId);
      if (v.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'only a draft plan version can be edited');
      await tx.query(`UPDATE platform.plan_version SET currency = $2, price_monthly = $3::numeric, price_yearly = $4::numeric WHERE id = $1`, [
        versionId,
        input.currency,
        input.priceMonthly,
        input.priceYearly,
      ]);
      await tx.query(`DELETE FROM platform.plan_version_entitlement WHERE plan_version_id = $1`, [versionId]);
      await insertEntitlements(tx, versionId, input.entitlements);
      await writePlatformAudit(tx, { action: 'platform.plan.version.update', targetType: 'platform.plan_version', targetId: versionId, detail: { planId } });
      return { id: planId };
    });
    return { replayed: r.replayed, result: (await loadPlans(tx, r.result.id))[0]! };
  });
}

async function lockVersion(tx: PlatformTx, planId: string, versionId: string): Promise<{ status: string; planStatus: string; versionNo: number }> {
  if (!UUID_RE.test(planId) || !UUID_RE.test(versionId)) throw new DomainError('NOT_FOUND', 'plan version not found');
  const r = await tx.query<{ status: string; plan_status: string; version_no: number }>(
    `SELECT pv.status, p.status AS plan_status, pv.version_no FROM platform.plan_version pv JOIN platform.plan p ON p.id = pv.plan_id
      WHERE pv.id = $1 AND pv.plan_id = $2 FOR UPDATE OF pv`,
    [versionId, planId],
  );
  const row = r.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'plan version not found');
  return { status: row.status, planStatus: row.plan_status, versionNo: row.version_no };
}

/** DRAFT -> PUBLISHED. Every known entitlement key must be defined explicitly (no silent defaults). After this the version is immutable. */
export async function publishVersion(
  pool: Pool,
  ctx: PlatformContext,
  idem: Idem,
  planId: string,
  versionId: string,
): Promise<{ replayed: boolean; result: PlanSummary }> {
  return withPlatform(pool, ctx, async (tx) => {
    const r = await platformIdempotent(tx, 'platform.plan.version.publish', idem.key, idem.requestHash, async () => {
      const v = await lockVersion(tx, planId, versionId);
      if (v.planStatus !== 'ACTIVE') throw new DomainError('PLAN_NOT_ASSIGNABLE', 'a retired plan cannot publish versions');
      if (v.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `plan version is ${v.status}, only a draft can be published`);
      const defined = await tx.query<{ key: string }>(`SELECT key FROM platform.plan_version_entitlement WHERE plan_version_id = $1`, [versionId]);
      const missing = missingKeysForPublish(defined.rows.map((x) => x.key));
      if (missing.length) {
        throw validationError(missing.map((k) => ({ field: `entitlements.${k}`, message: 'must be defined before publishing (use null for unlimited)' })));
      }
      await tx.query(`UPDATE platform.plan_version SET status = 'PUBLISHED', published_at = now() WHERE id = $1`, [versionId]);
      await writePlatformAudit(tx, {
        action: 'platform.plan.version.publish',
        targetType: 'platform.plan_version',
        targetId: versionId,
        detail: { planId, versionNo: v.versionNo },
      });
      return { id: planId };
    });
    return { replayed: r.replayed, result: (await loadPlans(tx, r.result.id))[0]! };
  });
}

/** PUBLISHED -> RETIRED: hidden from new assignments; existing subscriptions keep working (UC-010 §3). */
export async function retireVersion(
  pool: Pool,
  ctx: PlatformContext,
  idem: Idem,
  planId: string,
  versionId: string,
): Promise<{ replayed: boolean; result: PlanSummary }> {
  return withPlatform(pool, ctx, async (tx) => {
    const r = await platformIdempotent(tx, 'platform.plan.version.retire', idem.key, idem.requestHash, async () => {
      const v = await lockVersion(tx, planId, versionId);
      if (v.status !== 'PUBLISHED') throw new DomainError('INVALID_TRANSITION', `plan version is ${v.status}, only a published version can be retired`);
      await tx.query(`UPDATE platform.plan_version SET status = 'RETIRED', retired_at = now() WHERE id = $1`, [versionId]);
      await writePlatformAudit(tx, {
        action: 'platform.plan.version.retire',
        targetType: 'platform.plan_version',
        targetId: versionId,
        detail: { planId, versionNo: v.versionNo },
      });
      return { id: planId };
    });
    return { replayed: r.replayed, result: (await loadPlans(tx, r.result.id))[0]! };
  });
}

/** Retires a whole plan: no new assignments and no new versions; existing subscriptions are untouched. */
export async function retirePlan(pool: Pool, ctx: PlatformContext, idem: Idem, planId: string): Promise<{ replayed: boolean; result: PlanSummary }> {
  return withPlatform(pool, ctx, async (tx) => {
    const r = await platformIdempotent(tx, 'platform.plan.retire', idem.key, idem.requestHash, async () => {
      if (!UUID_RE.test(planId)) throw new DomainError('NOT_FOUND', 'plan not found');
      const p = await tx.query<{ status: string }>(`SELECT status FROM platform.plan WHERE id = $1 FOR UPDATE`, [planId]);
      if (!p.rows[0]) throw new DomainError('NOT_FOUND', 'plan not found');
      if (p.rows[0].status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', 'plan is already retired');
      await tx.query(`UPDATE platform.plan SET status = 'RETIRED', updated_at = now() WHERE id = $1`, [planId]);
      await writePlatformAudit(tx, { action: 'platform.plan.retire', targetType: 'platform.plan', targetId: planId });
      return { id: planId };
    });
    return { replayed: r.replayed, result: (await loadPlans(tx, r.result.id))[0]! };
  });
}
