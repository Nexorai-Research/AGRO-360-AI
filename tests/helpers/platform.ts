import { uuidv7 } from '#kernel';
import type { PlatformContext } from '#kernel';
import { ALL_KEYS, ProvisionerRegistry, createPlan, createVersion, publishVersion } from '#platform';
import type { TestDb } from './db.ts';

/** A platform operator context for module-level tests (the API derives the same shape from a verified platform token). */
export const operator = (label = 'op'): PlatformContext => ({ actorId: uuidv7(), correlationId: `test-${label}` });
export const idem = (): { key: string; requestHash: string } => ({ key: `key-${uuidv7()}`, requestHash: `hash-${uuidv7()}` });
export const pools = (db: TestDb) => ({ platform: db.platform, app: db.app });

/** Every known entitlement, explicit (a plan version cannot be published otherwise). Overridable per key. */
export function fullEntitlements(over: Record<string, boolean | number | null> = {}): Record<string, boolean | number | null> {
  const base: Record<string, boolean | number | null> = {};
  for (const k of ALL_KEYS) base[k] = k.startsWith('module.') ? true : null;
  base['limit.branches'] = 3;
  base['limit.users'] = 10;
  return { ...base, ...over };
}

/** Creates a plan and publishes version 1. Returns ids; `code` must be unique per database. */
export async function publishedPlan(
  db: TestDb,
  code = 'STD',
  entitlements: Record<string, boolean | number | null> = fullEntitlements(),
): Promise<{ planId: string; versionId: string }> {
  const ctx = operator('plan');
  const plan = (await createPlan(db.platform, ctx, idem(), { code, name: `Plan ${code}` })).result;
  const withVersion = (await createVersion(db.platform, ctx, idem(), plan.id, { entitlements })).result;
  const versionId = withVersion.versions[0]!.id;
  await publishVersion(db.platform, ctx, idem(), plan.id, versionId);
  return { planId: plan.id, versionId };
}

let n = 0;
/** A valid create-franchise body. Mobile/GSTIN are synthetic test values. */
export function franchiseBody(planVersionId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  n++;
  return {
    legalName: `Test Agro Traders ${n} Pvt Ltd`,
    displayName: `Test Agro ${n}`,
    businessType: 'Agro input retailer',
    stateCode: '27',
    planVersionId,
    contact: { fullName: 'Asha Owner', mobile: '9876543210', email: `owner${n}@example.test` },
    ...over,
  };
}

/** Synthetic GSTIN for state 27 (structure only; not a real registration). */
export const GSTIN_27 = '27ABCDE1234F1Z5';

/** A registry whose single provisioner records the tenants it ran for; `failWith` makes it throw (once per call while set). */
export function recordingRegistry(): { registry: ProvisionerRegistry; ran: string[]; failWith: { error: Error | null } } {
  const ran: string[] = [];
  const failWith: { error: Error | null } = { error: null };
  const registry = new ProvisionerRegistry().register({
    key: 'test.defaults',
    templateVersion: '1',
    async run(tx, ctx) {
      if (failWith.error) throw failWith.error;
      // Runs as the tenant role inside the new franchise's RLS context: it can only see/write this franchise.
      const t = await tx.query<{ id: string }>('SELECT id FROM platform.tenant WHERE id = shared.current_tenant()');
      if (t.rows[0]?.id !== ctx.tenantId) throw new Error('provisioner ran outside the franchise context');
      ran.push(ctx.tenantId);
    },
  });
  return { registry, ran, failWith };
}
