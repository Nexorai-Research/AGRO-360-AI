// Who may approve and how many people must (UC-269, UC-383). Persists in schema `ai` only. Used by approveRecommendation (recommendations.ts); kept apart so that file stays about the lifecycle.
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { mayApprove } from '../domain/actions.ts';

/** The people designated to approve `tier` at a branch; empty = nobody designated (the permission rule applies). */
export async function designatedFor(tx: Tx, branchId: string | null, tier: string): Promise<string[]> {
  if (branchId === null || (tier !== 'T2' && tier !== 'T3')) return [];
  const r = await tx.query<{ user_id: string }>(`SELECT user_id::text FROM ai.designated_approver WHERE branch_id = $1 AND tier = $2 ORDER BY user_id`, [
    branchId,
    tier,
  ]);
  return r.rows.map((x) => x.user_id);
}

/** Refuses with AI_APPROVER_NOT_ALLOWED when this person is not an eligible approver of this tier at this branch. */
export async function assertEligibleApprover(
  tx: Tx,
  a: { branchId: string | null; tier: string; actorId: string; perms: readonly string[] | undefined },
): Promise<void> {
  const d = await designatedFor(tx, a.branchId, a.tier);
  // the request carries the identity-provider subject; the designation names the directory user, so look the person up by either
  const dir = d.length
    ? await tx.query<{ id: string }>(`SELECT id::text FROM identity.user_account WHERE id::text = $1 OR keycloak_sub::text = $1 LIMIT 1`, [a.actorId])
    : null;
  const m = mayApprove({ tier: a.tier, designated: d, actorId: dir?.rows[0]?.id ?? a.actorId, perms: a.perms });
  if (!m.ok) throw new DomainError('AI_APPROVER_NOT_ALLOWED', m.why ?? 'you may not approve this', { tier: a.tier, designated: d.length > 0 });
}

/** People who already approved THIS payload (the hash changes when the payload is edited, so an edit starts again with nobody). */
export async function cosigners(tx: Tx, rid: string, hash: string): Promise<string[]> {
  const r = await tx.query<{ actor_id: string }>(
    `SELECT actor_id::text FROM ai.approval_cosign WHERE recommendation_id = $1 AND payload_hash = $2 ORDER BY approved_at, actor_id`,
    [rid, hash],
  );
  return r.rows.map((x) => x.actor_id);
}
export async function recordCosign(tx: Tx, rid: string, hash: string, actorId: string): Promise<void> {
  await tx.query(
    `INSERT INTO ai.approval_cosign (tenant_id, recommendation_id, payload_hash, actor_id) VALUES (shared.current_tenant(), $1, $2, $3) ON CONFLICT DO NOTHING`,
    [rid, hash, actorId],
  );
  await writeAudit(tx, { action: 'ai.recommendation.cosign', targetType: 'ai.recommendation', targetId: rid, detail: { hash } });
}

// ---- designated approvers (managed by the owner) ----------------------------------------------------------------------------------------------------------
export interface DesignatedApprovers {
  branchId: string;
  T2: string[];
  T3: string[];
}
export async function listDesignatedApprovers(tx: Tx, branchId?: string): Promise<DesignatedApprovers[]> {
  const r = await tx.query<{ branch_id: string; tier: string; user_id: string }>(
    `SELECT branch_id::text, tier, user_id::text FROM ai.designated_approver WHERE ($1::uuid IS NULL OR branch_id = $1) ORDER BY branch_id, tier, user_id`,
    [branchId ?? null],
  );
  const by = new Map<string, DesignatedApprovers>();
  for (const x of r.rows) {
    const e = by.get(x.branch_id) ?? { branchId: x.branch_id, T2: [], T3: [] };
    e[x.tier as 'T2' | 'T3'].push(x.user_id);
    by.set(x.branch_id, e);
  }
  return [...by.values()];
}
/**
 * Replaces the people designated for a tier at one branch. An empty list removes the designation (the permission rule applies again). Everyone must be an active user of this franchise who
 * holds the permission the tier needs, so the owner cannot designate someone who could not approve anyway.
 */
export async function setDesignatedApprovers(tx: Tx, branchId: unknown, tier: unknown, userIds: unknown): Promise<DesignatedApprovers> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof branchId !== 'string' || !uuid.test(branchId)) throw new DomainError('VALIDATION_FAILED', 'branch: must be an id');
  if (tier !== 'T2' && tier !== 'T3') throw new DomainError('VALIDATION_FAILED', 'tier: T2 or T3');
  if (!Array.isArray(userIds) || userIds.length > 20 || userIds.some((u) => typeof u !== 'string' || !uuid.test(u)))
    throw new DomainError('VALIDATION_FAILED', 'users: a list of up to 20 user ids');
  const ids = [...new Set(userIds as string[])];
  if (!(await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [branchId])).rows[0]) throw new DomainError('NOT_FOUND', 'branch not found');
  const need = tier === 'T3' ? 'ai.governance.manage' : 'ai.recommendation.decide';
  for (const u of ids) {
    const ok = await tx.query(
      `SELECT 1 FROM identity.user_account ua WHERE ua.id = $1 AND ua.status = 'ACTIVE'
         AND EXISTS (SELECT 1 FROM identity.user_role ur JOIN identity.role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id WHERE ur.user_id = ua.id AND rp.permission_code = $2)`,
      [u, need],
    );
    if (!ok.rows[0]) throw new DomainError('VALIDATION_FAILED', `users: ${u} is not an active user who holds ${need}`);
  }
  await tx.query(`DELETE FROM ai.designated_approver WHERE branch_id = $1 AND tier = $2`, [branchId, tier]);
  for (const u of ids)
    await tx.query(`INSERT INTO ai.designated_approver (tenant_id, branch_id, tier, user_id, set_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
      branchId,
      tier,
      u,
      tx.ctx.actorId,
    ]);
  await writeAudit(tx, { action: 'ai.approvers.set', targetType: 'ai.designated_approver', targetId: branchId, detail: { tier, users: ids.length } });
  return (await listDesignatedApprovers(tx, branchId))[0] ?? { branchId, T2: [], T3: [] };
}
