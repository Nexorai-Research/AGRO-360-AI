import { DomainError, UUID_RE, uuidv7, withPlatform } from '#kernel';
import type { PlatformContext, PlatformTx, Pool } from '#kernel';
import { kindOfKey, parseEntitlementValue } from '../domain/entitlements.ts';
import type { EntitlementValue, ResolvedEntitlement } from '../domain/entitlements.ts';
import { validationError } from '../domain/franchise.ts';
import type { FieldError } from '../domain/franchise.ts';
import { loadEntitlements } from './entitlement-check.ts';
import { emitTenantEvent, platformIdempotent, writePlatformAudit } from './infra.ts';

// Plan assignment + per-franchise overrides (UC-011 / UC-422). Every assignment is an append-only row with a COPY of the plan version's entitlements, so
// plan edits/retirement never change an existing franchise and "downgrade never deletes data" holds by construction (only the entitlements change).

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/; // explicit offset required: no ambiguous local times

export interface OverrideInput {
  key: string;
  value: EntitlementValue;
  effectiveFrom: Date | null;
  effectiveUntil: Date | null;
  reason: string;
}
export interface AssignInput {
  planVersionId: string;
  effectiveFrom: Date | null;
  reason: string;
  overrides: OverrideInput[];
}

function parseDate(field: string, raw: unknown, errs: FieldError[]): Date | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || !ISO_RE.test(raw) || Number.isNaN(Date.parse(raw))) {
    errs.push({ field, message: 'must be an ISO-8601 timestamp with an explicit UTC offset' });
    return null;
  }
  return new Date(raw);
}

export function parseAssignSubscription(body: unknown): AssignInput {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  for (const k of Object.keys(body))
    if (!['planVersionId', 'effectiveFrom', 'reason', 'overrides'].includes(k)) errs.push({ field: k, message: 'is not an accepted field' });
  const planVersionId = typeof body.planVersionId === 'string' ? body.planVersionId : '';
  if (!UUID_RE.test(planVersionId)) errs.push({ field: 'planVersionId', message: 'must be a plan version id (uuid)' });
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 10 || reason.length > 500) errs.push({ field: 'reason', message: 'must be 10-500 characters' });
  const effectiveFrom = parseDate('effectiveFrom', body.effectiveFrom, errs);
  const overrides: OverrideInput[] = [];
  if (body.overrides !== undefined) {
    if (!Array.isArray(body.overrides)) errs.push({ field: 'overrides', message: 'must be a list' });
    else if (body.overrides.length > 50) errs.push({ field: 'overrides', message: 'at most 50 overrides per request' });
    else {
      body.overrides.forEach((o: unknown, i: number) => {
        const f = `overrides[${i}]`;
        if (!isObj(o)) return void errs.push({ field: f, message: 'must be an object' });
        for (const k of Object.keys(o))
          if (!['key', 'value', 'effectiveFrom', 'effectiveUntil', 'reason'].includes(k))
            errs.push({ field: `${f}.${k}`, message: 'is not an accepted field' });
        const key = typeof o.key === 'string' ? o.key : '';
        const r = typeof o.reason === 'string' ? o.reason.trim() : '';
        if (r.length < 10 || r.length > 500) errs.push({ field: `${f}.reason`, message: 'must be 10-500 characters' });
        const from = parseDate(`${f}.effectiveFrom`, o.effectiveFrom, errs);
        const until = parseDate(`${f}.effectiveUntil`, o.effectiveUntil, errs);
        if (until && from && until <= from) errs.push({ field: `${f}.effectiveUntil`, message: 'must be after effectiveFrom' });
        try {
          kindOfKey(key);
          overrides.push({ key, value: parseEntitlementValue(key, o.value), effectiveFrom: from, effectiveUntil: until, reason: r });
        } catch (e) {
          if (e instanceof DomainError) errs.push({ field: `${f}.${key || 'key'}`, message: e.message.replace(/^[A-Z_]+: /, '') });
          else throw e;
        }
      });
    }
  }
  if (errs.length) throw validationError(errs);
  return { planVersionId, effectiveFrom, reason, overrides };
}

export interface SubscriptionRef {
  subscriptionId: string;
  planCode: string;
  versionNo: number;
  effectiveFrom: string;
}

/**
 * Appends a subscription row + entitlement snapshot inside the caller's platform transaction. The plan version must be PUBLISHED and its plan ACTIVE
 * (UC-010 "retired plan not assignable"). A past effectiveFrom is refused (back-dating changes history; policy is open: M01-OD-06).
 */
export async function insertSubscription(
  tx: PlatformTx,
  p: { tenantId: string; planVersionId: string; effectiveFrom: Date | null; reason: string | null },
): Promise<SubscriptionRef> {
  const v = await tx.query<{ plan_id: string; version_no: number; vstatus: string; code: string; pstatus: string; db_now: Date }>(
    `SELECT pv.plan_id, pv.version_no, pv.status AS vstatus, p.code, p.status AS pstatus, now() AS db_now
       FROM platform.plan_version pv JOIN platform.plan p ON p.id = pv.plan_id WHERE pv.id = $1 FOR SHARE OF pv, p`,
    [p.planVersionId],
  );
  const row = v.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'plan version not found');
  if (row.vstatus !== 'PUBLISHED' || row.pstatus !== 'ACTIVE')
    throw new DomainError('PLAN_NOT_ASSIGNABLE', 'only a published version of an active plan can be assigned');
  if (p.effectiveFrom && p.effectiveFrom <= row.db_now)
    throw validationError([{ field: 'effectiveFrom', message: 'must be in the future; omit it to apply immediately' }]);
  const id = uuidv7();
  const ins = await tx.query<{ effective_from: Date }>(
    `INSERT INTO platform.subscription (tenant_id, id, plan_id, plan_version_id, plan_code, version_no, effective_from, reason, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8, $9) RETURNING effective_from`,
    [p.tenantId, id, row.plan_id, p.planVersionId, row.code, row.version_no, p.effectiveFrom, p.reason, tx.ctx.actorId],
  );
  await tx.query(
    `INSERT INTO platform.subscription_entitlement (tenant_id, subscription_id, key, kind, bool_value, limit_value)
     SELECT $1, $2, key, kind, bool_value, limit_value FROM platform.plan_version_entitlement WHERE plan_version_id = $3`,
    [p.tenantId, id, p.planVersionId],
  );
  return { subscriptionId: id, planCode: row.code, versionNo: row.version_no, effectiveFrom: ins.rows[0]!.effective_from.toISOString() };
}

async function insertOverrides(tx: PlatformTx, tenantId: string, overrides: readonly OverrideInput[]): Promise<void> {
  for (const o of overrides) {
    await tx.query(
      `INSERT INTO platform.entitlement_override (tenant_id, id, key, kind, bool_value, limit_value, effective_from, effective_until, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8, $9, $10)`,
      [
        tenantId,
        uuidv7(),
        o.key,
        o.value.kind,
        o.value.kind === 'BOOLEAN' ? o.value.bool : null,
        o.value.kind === 'LIMIT' ? o.value.limit : null,
        o.effectiveFrom,
        o.effectiveUntil,
        o.reason,
        tx.ctx.actorId,
      ],
    );
  }
}

export const serializeEntitlements = (m: Map<string, ResolvedEntitlement>): ResolvedEntitlement[] => [...m.values()].sort((a, b) => (a.key < b.key ? -1 : 1));

export interface Idem {
  key: string;
  requestHash: string;
}
export interface AssignResult {
  subscription: SubscriptionRef & { overridesAdded: number };
  effective: ResolvedEntitlement[];
}

/** PUT /platform/franchises/{id}/subscription. Effective for the next tenant request once in effect (the gate reads snapshots, no cache beyond the TTL). */
export async function assignSubscription(
  pool: Pool,
  ctx: PlatformContext,
  idem: Idem,
  tenantId: string,
  input: AssignInput,
): Promise<{ replayed: boolean; result: AssignResult }> {
  if (!UUID_RE.test(tenantId)) throw new DomainError('NOT_FOUND', 'franchise not found');
  return withPlatform(pool, ctx, async (tx) => {
    const r = await platformIdempotent(tx, 'platform.subscription.assign', idem.key, idem.requestHash, async () => {
      const t = await tx.query<{ status: string }>(`SELECT status FROM platform.tenant WHERE id = $1 FOR UPDATE`, [tenantId]);
      if (!t.rows[0]) throw new DomainError('NOT_FOUND', 'franchise not found');
      if (t.rows[0].status === 'TERMINATED') throw new DomainError('INVALID_TRANSITION', 'a terminated franchise cannot be changed');
      const before = (await loadEntitlements(tx, tenantId)).subscription;
      const sub = await insertSubscription(tx, { tenantId, planVersionId: input.planVersionId, effectiveFrom: input.effectiveFrom, reason: input.reason });
      await insertOverrides(tx, tenantId, input.overrides);
      await writePlatformAudit(tx, {
        action: 'platform.subscription.assign',
        tenantId,
        targetType: 'platform.tenant',
        targetId: tenantId,
        detail: {
          subscriptionId: sub.subscriptionId,
          from: before ? { planCode: before.planCode, versionNo: before.versionNo } : null,
          to: { planCode: sub.planCode, versionNo: sub.versionNo },
          effectiveFrom: sub.effectiveFrom,
          overrideKeys: input.overrides.map((o) => o.key),
          reason: input.reason,
        },
      });
      await emitTenantEvent(tx, tenantId, {
        aggregateType: 'Franchise',
        aggregateId: tenantId,
        eventType: 'EntitlementChanged',
        payload: { tenantId, subscriptionId: sub.subscriptionId, planCode: sub.planCode, versionNo: sub.versionNo, effectiveFrom: sub.effectiveFrom },
      });
      return { ...sub, overridesAdded: input.overrides.length };
    });
    const effective = serializeEntitlements((await loadEntitlements(tx, tenantId)).entitlements);
    return { replayed: r.replayed, result: { subscription: r.result, effective } };
  });
}
