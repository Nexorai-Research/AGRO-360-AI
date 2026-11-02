import { DomainError, withPlatform, withTenant } from '#kernel';
import type { PlatformContext, PlatformTx, Pool, Tx } from '#kernel';
import { emitTenantEvent, writePlatformAudit } from './infra.ts';

// Franchise provisioning (UC-003). M01 sits at the bottom of the module DAG and may not call other modules or touch their tables (INV-08).
// Day-one defaults (branch, warehouse, roles, chart of accounts, number series, ...) are therefore created by PROVISIONERS that the owning modules
// (M02/M03/M10/...) register at composition time. M01 only orchestrates:
//   - every step runs in its OWN tenant transaction (agro_app role, RLS = the new franchise), so a module can only write its own tables;
//   - a step MUST be idempotent: running it again fills what is missing and never overwrites tenant customisation (UC-003 §3, §7);
//   - the franchise stays DRAFT - and is therefore unusable (the request gate only admits ACTIVE) - until EVERY registered step is DONE;
//   - a failed step leaves the franchise DRAFT with the failure recorded; re-running resumes from the failed step (no partial ACTIVE tenant, no duplicate tenant).

export interface ProvisioningContext {
  tenantId: string;
  franchiseId: string;
  code: string;
}
export interface Provisioner {
  /** Stable step key, e.g. "org.defaults". */
  key: string;
  /** Version of the template the step applies (recorded per step, UC-003 §7 "record template version"). */
  templateVersion: string;
  run(tx: Tx, ctx: ProvisioningContext): Promise<void>;
}

const STEP_KEY_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
export class ProvisionerRegistry {
  private readonly items = new Map<string, Provisioner>();
  register(p: Provisioner): this {
    if (!STEP_KEY_RE.test(p.key) || p.key.length > 64) throw new Error(`invalid provisioner key "${p.key}"`);
    if (!p.templateVersion) throw new Error(`provisioner ${p.key} needs a templateVersion`);
    if (this.items.has(p.key)) throw new Error(`provisioner ${p.key} is already registered`);
    this.items.set(p.key, p);
    return this;
  }
  /** Registration order = execution order. */
  list(): Provisioner[] {
    return [...this.items.values()];
  }
}

export interface Pools {
  /** Connected as agro_platform. */
  platform: Pool;
  /** Connected as agro_app (used only to run module provisioners inside the NEW franchise's tenant context). */
  app: Pool;
}

export interface StepStatus {
  key: string;
  templateVersion: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  attempts: number;
  lastError: string | null;
  completedAt: string | null;
}
export interface ProvisioningStatus {
  status: 'READY' | 'IN_PROGRESS' | 'FAILED';
  steps: StepStatus[];
}

/** Provisioning state of a franchise: registered steps not yet attempted are reported as PENDING. */
export async function loadProvisioning(tx: PlatformTx, tenantId: string, registry: ProvisionerRegistry): Promise<ProvisioningStatus> {
  const rows = await tx.query<{
    step_key: string;
    template_version: string;
    status: StepStatus['status'];
    attempts: number;
    last_error: string | null;
    completed_at: Date | null;
  }>(`SELECT step_key, template_version, status, attempts, last_error, completed_at FROM platform.provisioning_step WHERE tenant_id = $1 ORDER BY step_key`, [
    tenantId,
  ]);
  const byKey = new Map(rows.rows.map((r) => [r.step_key, r]));
  const steps: StepStatus[] = registry.list().map((p) => {
    const r = byKey.get(p.key);
    return r
      ? {
          key: r.step_key,
          templateVersion: r.template_version,
          status: r.status,
          attempts: r.attempts,
          lastError: r.last_error,
          completedAt: r.completed_at?.toISOString() ?? null,
        }
      : { key: p.key, templateVersion: p.templateVersion, status: 'PENDING', attempts: 0, lastError: null, completedAt: null };
  });
  const status = steps.some((s) => s.status === 'FAILED') ? 'FAILED' : steps.every((s) => s.status === 'DONE') ? 'READY' : 'IN_PROGRESS';
  return { status, steps };
}

export interface ProvisioningOutcome {
  /** IN_PROGRESS: another runner currently holds a step (a concurrent retry); nothing was started here and nothing is wrong. */
  status: 'READY' | 'FAILED' | 'IN_PROGRESS';
  /** Status of the franchise after this run: ACTIVE only when every step is DONE. */
  franchiseStatus: string;
  failedStep?: string;
}

const LEASE_SECONDS = 60;

const safeError = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 500);

/**
 * Runs (or resumes) provisioning. Safe to call repeatedly and concurrently: steps are idempotent by contract and activation happens under a row lock
 * exactly once. For an ACTIVE franchise this is "reprovision": only steps not yet DONE run, nothing is overwritten.
 */
export async function runProvisioning(pools: Pools, ctx: PlatformContext, tenantId: string, registry: ProvisionerRegistry): Promise<ProvisioningOutcome> {
  const info = await withPlatform(pools.platform, ctx, async (tx) => {
    const t = await tx.query<{ status: string; code: string; franchise_id: string }>(`SELECT status, code, franchise_id FROM platform.tenant WHERE id = $1`, [
      tenantId,
    ]);
    const row = t.rows[0];
    if (!row) throw new DomainError('NOT_FOUND', 'franchise not found');
    if (row.status !== 'DRAFT' && row.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', `a ${row.status} franchise cannot be provisioned`);
    for (const p of registry.list()) {
      await tx.query(
        `INSERT INTO platform.provisioning_step (tenant_id, step_key, template_version) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, step_key) DO NOTHING`,
        [tenantId, p.key, p.templateVersion],
      );
    }
    const done = await tx.query<{ step_key: string }>(`SELECT step_key FROM platform.provisioning_step WHERE tenant_id = $1 AND status = 'DONE'`, [tenantId]);
    return { code: row.code, franchiseId: row.franchise_id, done: new Set(done.rows.map((d) => d.step_key)) };
  });

  const pctx: ProvisioningContext = { tenantId, franchiseId: info.franchiseId, code: info.code };
  const statusNow = (): Promise<string> =>
    withPlatform(
      pools.platform,
      ctx,
      async (tx) => (await tx.query<{ status: string }>(`SELECT status FROM platform.tenant WHERE id = $1`, [tenantId])).rows[0]!.status,
    );
  let ran = 0;
  for (const p of registry.list()) {
    if (info.done.has(p.key)) continue;
    // Claim the step (lease). Steps run strictly in registration order, so if another runner holds this one we stop here instead of racing ahead.
    const claim = await withPlatform(pools.platform, ctx, async (tx) => {
      const c = await tx.query(
        `UPDATE platform.provisioning_step SET claimed_until = now() + ($3 * interval '1 second')
          WHERE tenant_id = $1 AND step_key = $2 AND status <> 'DONE' AND (claimed_until IS NULL OR claimed_until < now()) RETURNING step_key`,
        [tenantId, p.key, LEASE_SECONDS],
      );
      if (c.rowCount === 1) return 'CLAIMED' as const;
      const s = await tx.query<{ status: string }>(`SELECT status FROM platform.provisioning_step WHERE tenant_id = $1 AND step_key = $2`, [tenantId, p.key]);
      return s.rows[0]?.status === 'DONE' ? ('DONE' as const) : ('BUSY' as const);
    });
    if (claim === 'DONE') continue;
    if (claim === 'BUSY') return { status: 'IN_PROGRESS', franchiseStatus: await statusNow() };
    try {
      // The module's code runs as the tenant role inside the NEW franchise's context (RLS enforced); the actor is the platform operator.
      await withTenant(pools.app, { tenantId, actorId: ctx.actorId, correlationId: ctx.correlationId }, (tx) => p.run(tx, pctx));
    } catch (e) {
      const msg = safeError(e);
      await withPlatform(pools.platform, ctx, async (tx) => {
        await tx.query(
          `UPDATE platform.provisioning_step SET status = 'FAILED', attempts = attempts + 1, last_error = $3, template_version = $4, claimed_until = NULL WHERE tenant_id = $1 AND step_key = $2`,
          [tenantId, p.key, msg, p.templateVersion],
        );
        await writePlatformAudit(tx, {
          action: 'platform.franchise.provision.step',
          tenantId,
          targetType: 'platform.tenant',
          targetId: tenantId,
          outcome: 'FAILED',
          detail: { step: p.key, error: msg },
        });
      });
      return { status: 'FAILED', franchiseStatus: await statusNow(), failedStep: p.key };
    }
    ran++;
    await withPlatform(pools.platform, ctx, (tx) =>
      tx.query(
        `UPDATE platform.provisioning_step SET status = 'DONE', attempts = attempts + 1, last_error = NULL, template_version = $3, completed_at = now(), claimed_until = NULL
          WHERE tenant_id = $1 AND step_key = $2`,
        [tenantId, p.key, p.templateVersion],
      ),
    );
  }

  return withPlatform(pools.platform, ctx, async (tx) => {
    const t = await tx.query<{ status: string }>(`SELECT status FROM platform.tenant WHERE id = $1 FOR UPDATE`, [tenantId]);
    const status = t.rows[0]!.status;
    // Re-check under the lock: nothing may be activated unless every registered step is DONE right now.
    const prov = await loadProvisioning(tx, tenantId, registry);
    if (prov.status !== 'READY') {
      const open = prov.steps.find((s) => s.status !== 'DONE');
      return {
        status: prov.status === 'FAILED' ? 'FAILED' : 'IN_PROGRESS',
        franchiseStatus: status,
        ...(open ? { failedStep: open.key } : {}),
      } as ProvisioningOutcome;
    }
    if (status === 'DRAFT') {
      await activate(tx, tenantId);
    } else if (ran > 0) {
      await writePlatformAudit(tx, {
        action: 'platform.franchise.reprovision',
        tenantId,
        targetType: 'platform.tenant',
        targetId: tenantId,
        detail: { stepsRun: ran },
      });
    }
    return { status: 'READY', franchiseStatus: status === 'DRAFT' ? 'ACTIVE' : status } as ProvisioningOutcome;
  });
}

/** DRAFT -> ACTIVE (readiness gate passed). Emits FranchiseCreated once; the payload holds ids only (D2709), the admin contact is referenced by id for M02. */
async function activate(tx: PlatformTx, tenantId: string): Promise<void> {
  const u = await tx.query<{ code: string; franchise_id: string; version: number }>(
    `UPDATE platform.tenant SET status = 'ACTIVE', version = version + 1, status_changed_at = now(), status_changed_by = $2
      WHERE id = $1 AND status = 'DRAFT' RETURNING code, franchise_id, version`,
    [tenantId, tx.ctx.actorId],
  );
  const row = u.rows[0];
  if (!row) return; // activated concurrently
  const sub = await tx.query<{ plan_code: string; version_no: number }>(
    `SELECT plan_code, version_no FROM platform.subscription WHERE tenant_id = $1 ORDER BY effective_from, id LIMIT 1`,
    [tenantId],
  );
  const contact = await tx.query<{ id: string }>(`SELECT id FROM platform.franchise_contact WHERE tenant_id = $1 AND kind = 'PRIMARY_ADMIN'`, [tenantId]);
  await writePlatformAudit(tx, {
    action: 'platform.franchise.activate',
    tenantId,
    targetType: 'platform.tenant',
    targetId: tenantId,
    detail: { franchiseId: row.franchise_id, code: row.code },
  });
  await emitTenantEvent(tx, tenantId, {
    aggregateType: 'Franchise',
    aggregateId: tenantId,
    aggregateVersion: row.version,
    eventType: 'FranchiseCreated',
    payload: {
      tenantId,
      franchiseId: row.franchise_id,
      code: row.code,
      planCode: sub.rows[0]?.plan_code ?? null,
      planVersionNo: sub.rows[0]?.version_no ?? null,
      adminContactId: contact.rows[0]?.id ?? null,
    },
  });
}
