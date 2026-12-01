import { DomainError, uuidv7, withPlatform } from '#kernel';
import type { PlatformContext, PlatformTx } from '#kernel';
import { codeBase, firstFreeCode } from '../domain/franchise.ts';
import type { CreateFranchiseInput } from '../domain/franchise.ts';
import { platformIdempotent, writePlatformAudit } from './infra.ts';
import { insertSubscription } from './subscription.ts';
import { runProvisioning } from './provisioning.ts';
import type { Pools, ProvisionerRegistry, ProvisioningOutcome } from './provisioning.ts';

// UC-001 Create Franchise (+ UC-002 id/code). Two phases so that nothing half-built is ever reachable:
//   phase 1 (ONE platform transaction, idempotent): franchise registry row in status DRAFT + contact + plan assignment + audit. DRAFT franchises are rejected by
//            the request gate, so they are invisible to tenant users.
//   phase 2 (resumable): provisioning steps (UC-003); the franchise flips to ACTIVE in its own transaction only when every step is DONE (see provisioning.ts).
// A retry with the same Idempotency-Key and body returns the same franchise and just resumes phase 2: it can never create a second tenant (UC-001 §3).

export interface Idem {
  key: string;
  requestHash: string;
}
export interface CreatedFranchise {
  tenantId: string;
  franchiseId: string;
  code: string;
}

const CODE_CONSTRAINTS = new Set(['tenant_code_key', 'tenant_code_ci_key']);

interface PgError {
  code?: string;
  constraint?: string;
}
const asPg = (e: unknown): PgError => (e && typeof e === 'object' ? (e as PgError) : {});

/** Field-specific conflict (UC-001 §3 "Duplicate code/GSTIN: field-specific conflict, no duplicate tenant"). */
function conflict(constraint: string | undefined): DomainError {
  if (constraint && CODE_CONSTRAINTS.has(constraint)) return new DomainError('DUPLICATE', 'franchise code is already in use', { field: 'code', constraint });
  if (constraint === 'tenant_gstin_key') return new DomainError('DUPLICATE', 'a franchise with this GSTIN already exists', { field: 'gstin', constraint });
  return new DomainError('DUPLICATE', 'duplicate value', { constraint });
}

async function insertTenant(tx: PlatformTx, id: string, code: string, input: CreateFranchiseInput): Promise<{ franchiseId: string }> {
  const r = await tx.query<{ franchise_id: string }>(
    `INSERT INTO platform.tenant (id, code, name, status, legal_name, business_type, address, city, state_code, gstin, created_by)
     VALUES ($1, $2, $3, 'DRAFT', $4, $5, $6, $7, $8, $9, $10) RETURNING franchise_id`,
    [id, code, input.displayName, input.legalName, input.businessType, input.address, input.city, input.stateCode, input.gstin, tx.ctx.actorId],
  );
  return { franchiseId: r.rows[0]!.franchise_id };
}

async function createDraft(tx: PlatformTx, input: CreateFranchiseInput): Promise<CreatedFranchise> {
  const tenantId = uuidv7();
  let code: string;
  let franchiseId: string;
  if (input.code) {
    code = input.code;
    try {
      ({ franchiseId } = await insertTenant(tx, tenantId, code, input));
    } catch (e) {
      const pg = asPg(e);
      if (pg.code === '23505') throw conflict(pg.constraint);
      throw e;
    }
  } else {
    // Derived code: display name + numeric suffix. A concurrent create may take the candidate between our look-up and our insert; that insert fails on the
    // unique index, we roll back to the savepoint and pick the next free suffix (UC-002 "derived code collision retries").
    const base = codeBase(input.displayName);
    let created: string | null = null;
    let found: string | null = null;
    for (let attempt = 0; attempt < 8 && created === null; attempt++) {
      const taken = await tx.query<{ c: string }>(`SELECT lower(code) AS c FROM platform.tenant WHERE lower(code) LIKE $1`, [`${base.toLowerCase()}%`]);
      const cand = firstFreeCode(base, new Set(taken.rows.map((r) => r.c)));
      await tx.query('SAVEPOINT code_try');
      try {
        ({ franchiseId: created } = await insertTenant(tx, tenantId, cand, input));
        found = cand;
        await tx.query('RELEASE SAVEPOINT code_try');
      } catch (e) {
        const pg = asPg(e);
        await tx.query('ROLLBACK TO SAVEPOINT code_try');
        if (pg.code === '23505' && pg.constraint && CODE_CONSTRAINTS.has(pg.constraint)) continue;
        if (pg.code === '23505') throw conflict(pg.constraint);
        throw e;
      }
    }
    if (created === null || found === null)
      throw new DomainError('DUPLICATE', 'could not derive a unique franchise code; supply one explicitly', { field: 'code' });
    code = found;
    franchiseId = created;
  }
  await tx.query(`INSERT INTO platform.franchise_contact (tenant_id, id, kind, full_name, mobile, email) VALUES ($1, $2, 'PRIMARY_ADMIN', $3, $4, $5)`, [
    tenantId,
    uuidv7(),
    input.contact.fullName,
    input.contact.mobile,
    input.contact.email,
  ]);
  // no plan is chosen any more: the default plan has every module, and what the franchise may use is set on the Access control screen
  let planVersionId = input.planVersionId;
  if (planVersionId === null) {
    const d = await tx.query<{ id: string }>(
      `SELECT v.id FROM platform.plan_version v JOIN platform.plan p ON p.id = v.plan_id
        WHERE v.status = 'PUBLISHED' AND p.code = 'ENTERPRISE' ORDER BY v.version_no DESC LIMIT 1`,
    );
    if (!d.rows[0]) throw new DomainError('DEFAULT_PLAN_MISSING', 'the default plan (ENTERPRISE) is not published; publish it first');
    planVersionId = d.rows[0].id;
  }
  const sub = await insertSubscription(tx, { tenantId, planVersionId, effectiveFrom: null, reason: 'default plan at onboarding' });
  await writePlatformAudit(tx, {
    action: 'platform.franchise.create',
    tenantId,
    targetType: 'platform.tenant',
    targetId: tenantId,
    detail: { franchiseId, code, plan: { code: sub.planCode, versionNo: sub.versionNo }, stateCode: input.stateCode, hasGstin: input.gstin !== null },
  });
  return { tenantId, franchiseId, code };
}

/**
 * One admin e-mail, one franchise. The lock (held to the end of the transaction) makes a second creation with the same e-mail wait for the first to commit,
 * so its look-up below sees that franchise. The identity provider alone cannot catch this: the first account is only made after the franchise is committed.
 */
async function claimAdminEmail(tx: PlatformTx, email: string): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`franchise-admin-email:${email.toLowerCase()}`]);
  const used = await tx.query(`SELECT 1 FROM platform.franchise_contact WHERE kind = 'PRIMARY_ADMIN' AND lower(email) = lower($1) LIMIT 1`, [email]);
  if (used.rows.length > 0) throw new DomainError('DUPLICATE', 'Email already exists', { field: 'contact.email' });
}

export interface CreateResult {
  replayed: boolean;
  created: CreatedFranchise;
  provisioning: ProvisioningOutcome;
}

export async function createFranchise(
  pools: Pools,
  ctx: PlatformContext,
  idem: Idem,
  input: CreateFranchiseInput,
  registry: ProvisionerRegistry,
  /** Checks that need something outside this module (e.g. the identity provider). Throwing creates nothing. Not run on a replay: the franchise already exists. */
  precheck?: (input: CreateFranchiseInput) => Promise<void>,
): Promise<CreateResult> {
  const phase1 = await withPlatform(pools.platform, ctx, (tx) =>
    platformIdempotent<CreatedFranchise>(tx, 'platform.franchise.create', idem.key, idem.requestHash, async () => {
      await claimAdminEmail(tx, input.contact.email);
      await precheck?.(input);
      return createDraft(tx, input);
    }),
  );
  // Phase 2 is outside the idempotent transaction on purpose: it needs the tenant role/context and is itself resumable and idempotent.
  const provisioning = await runProvisioning(pools, ctx, phase1.result.tenantId, registry);
  return { replayed: phase1.replayed, created: phase1.result, provisioning };
}
