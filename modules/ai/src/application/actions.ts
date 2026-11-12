// Storing the recommendations of the other AI actions (UC-262 price, UC-263 expiry discount, UC-386 transfer, and the reorder baskets of UC-253) and the franchise settings they use.
// Persists in schema `ai` only. A stored recommendation is a PROPOSAL: it is approved and executed through the same lifecycle as the reorder one (recommendations.ts), and executing it
// creates a draft in the owning module through a port the API layer passes in. M15 imports no other module.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { payloadHash } from '../domain/approval.ts';
import { actionOfKind } from '../domain/actions.ts';
import { emitAi } from './events.ts';
import { MODEL_VERSION, POLICY_VERSION, assertAiAllowed, getRecommendation, logInvocation } from './recommendations.ts';
import type { Recommendation } from './recommendations.ts';

const fail = (code: string, message: string, details?: Record<string, unknown>): DomainError => new DomainError(code, message, details);
const RECOMMENDATION_TTL_MS = 24 * 3600_000;

// ---- settings ---------------------------------------------------------------------------------------------------------------------------------------------
export interface ActionSetting {
  /** The most a basket of reorder recommendations may cost; null = no budget (nothing is trimmed). */
  reorderBudget: number | null;
  /** Cost of moving one unit between branches while there is no distance data; null = not set. */
  transferCostPerUnit: number | null;
  version: number;
}
export async function getActionSetting(tx: Tx): Promise<ActionSetting> {
  const r = await tx.query<{ reorder_budget: string | null; transfer_cost_per_unit: string | null; version: number }>(
    `SELECT reorder_budget::text, transfer_cost_per_unit::text, version FROM ai.action_setting`,
  );
  const x = r.rows[0];
  return {
    reorderBudget: x?.reorder_budget == null ? null : Number(x.reorder_budget),
    transferCostPerUnit: x?.transfer_cost_per_unit == null ? null : Number(x.transfer_cost_per_unit),
    version: x?.version ?? 1,
  };
}
export async function updateActionSetting(tx: Tx, body: Record<string, unknown>, expectedVersion: number): Promise<ActionSetting> {
  for (const k of Object.keys(body)) if (!['reorderBudget', 'transferCostPerUnit'].includes(k)) throw fail('VALIDATION_FAILED', `${k}: is not a known field`);
  const cur = await getActionSetting(tx);
  if (cur.version !== expectedVersion) throw fail('VERSION_CONFLICT', 'the settings were changed by someone else; reload and try again');
  const budget = body.reorderBudget === undefined ? cur.reorderBudget : body.reorderBudget;
  const perUnit = body.transferCostPerUnit === undefined ? cur.transferCostPerUnit : body.transferCostPerUnit;
  if (budget !== null && (typeof budget !== 'number' || !Number.isFinite(budget) || budget <= 0 || budget > 1e12))
    throw fail('VALIDATION_FAILED', 'reorderBudget: a number above 0, or null');
  if (perUnit !== null && (typeof perUnit !== 'number' || !Number.isFinite(perUnit) || perUnit < 0 || perUnit > 1e9))
    throw fail('VALIDATION_FAILED', 'transferCostPerUnit: a number from 0, or null');
  await tx.query(
    `INSERT INTO ai.action_setting (tenant_id, reorder_budget, transfer_cost_per_unit, version, updated_by) VALUES (shared.current_tenant(), $1, $2, 2, $3)
     ON CONFLICT (tenant_id) DO UPDATE SET reorder_budget = $1, transfer_cost_per_unit = $2, version = ai.action_setting.version + 1, updated_by = $3, updated_at = now()`,
    [budget, perUnit, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'ai.action_setting.update',
    targetType: 'ai.action_setting',
    detail: { reorderBudget: budget, transferCostPerUnit: perUnit },
  });
  return getActionSetting(tx);
}

// ---- storing a recommendation -----------------------------------------------------------------------------------------------------------------------------
export interface StoreInput {
  kind: string;
  branchId: string;
  /** What the recommendation is about; one open recommendation per kind, subject and branch. */
  subjectRef: string;
  payload: Record<string, unknown>;
  evidence: unknown[];
  confidence?: number | null;
  /** The tool name under which the call is metered and logged. */
  tool: string;
  /** Hours the recommendation stays open; defaults to 24. */
  ttlHours?: number;
}
/**
 * Stores a recommendation of any registered kind. The payload is checked by the action registry, the tier comes from the action (T3 for a large price change), and a second open
 * recommendation for the same subject and branch is refused: the person should act on the first one. Nothing is executed.
 */
export async function storeRecommendation(tx: Tx, a: StoreInput): Promise<Recommendation> {
  const def = actionOfKind(a.kind);
  def.validate(a.payload);
  if (!UUID_RE.test(a.branchId)) throw fail('VALIDATION_FAILED', 'branch: must be an id');
  await assertAiAllowed(tx, a.tool);
  const open = await tx.query(
    `SELECT id FROM ai.recommendation WHERE kind = $1 AND subject_ref = $2 AND branch_id = $3 AND status IN ('PRESENTED','ACCEPTED','APPROVED') AND expires_at > now()`,
    [a.kind, a.subjectRef, a.branchId],
  );
  if (open.rows[0]) throw fail('ALREADY_OPEN', 'there is already an open recommendation for this', { recommendationId: open.rows[0].id });
  const tier = def.tierOf(a.payload);
  const hash = payloadHash(a.payload);
  const rid = uuidv7();
  await tx.query(
    `INSERT INTO ai.recommendation (tenant_id, id, branch_id, kind, tier, subject_ref, payload, payload_hash, evidence, confidence, model_version, policy_version, expires_at, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, now() + ($12::bigint * interval '1 millisecond'), $13)`,
    [
      rid,
      a.branchId,
      a.kind,
      tier,
      a.subjectRef,
      JSON.stringify(a.payload),
      hash,
      JSON.stringify(a.evidence),
      a.confidence ?? null,
      MODEL_VERSION,
      POLICY_VERSION,
      Math.round((a.ttlHours ?? 24) * 3600_000) || RECOMMENDATION_TTL_MS,
      tx.ctx.actorId,
    ],
  );
  await logInvocation(tx, {
    tool: a.tool,
    outcome: 'OK',
    input: { kind: a.kind, subject: a.subjectRef, branch: a.branchId },
    output: a.payload,
    summary: `${def.label} proposed for ${a.subjectRef}`,
  });
  await emitAi(tx, 'recommendation', rid, 'RecommendationCreated', {
    recommendationId: rid,
    kind: a.kind,
    tier,
    branchId: a.branchId,
    subjectRef: a.subjectRef,
    payloadHash: hash,
  });
  await writeAudit(tx, { action: 'ai.recommendation.create', targetType: 'ai.recommendation', targetId: rid, detail: { kind: a.kind, tier, hash } });
  return getRecommendation(tx, rid);
}

/** UC-262: every price or discount proposal for a product, newest first, with what became of it (a draft was made, rejected, expired). */
export async function priceHistory(
  tx: Tx,
  f: { skuId: string; branchId?: string | undefined; limit?: number | undefined },
  scope?: readonly string[],
): Promise<
  {
    id: string;
    kind: string;
    tier: string;
    status: string;
    branchId: string | null;
    newPrice: string;
    currentPrice: string;
    changePct: number | null;
    draft: string | null;
    rejectReason: string | null;
    createdAt: string;
  }[]
> {
  if (!UUID_RE.test(f.skuId)) throw fail('VALIDATION_FAILED', 'product: must be an id');
  const r = await tx.query(
    `SELECT id, kind, tier, status, branch_id, payload, domain_ref, reject_reason, created_at FROM ai.recommendation
      WHERE kind IN ('pricing.revision','expiry.discount') AND payload->>'skuId' = $1 AND ($2::uuid IS NULL OR branch_id = $2)
        AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ORDER BY created_at DESC, id LIMIT $4`,
    [f.skuId, f.branchId ?? null, scope && scope.length ? scope : null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map((x: Record<string, any>) => ({
    id: x.id,
    kind: x.kind,
    tier: x.tier,
    status: x.status,
    branchId: x.branch_id,
    newPrice: x.kind === 'pricing.revision' ? x.payload.newPrice : x.payload.discountedPrice,
    currentPrice: x.payload.currentPrice,
    changePct: x.kind === 'pricing.revision' ? x.payload.changePct : x.payload.discountPct == null ? null : -Number(x.payload.discountPct),
    draft: x.domain_ref,
    rejectReason: x.reject_reason,
    createdAt: new Date(x.created_at).toISOString(),
  }));
}

// ---- the daily proposal pass (UC-253 scheduled runs) ----------------------------------------------------------------------------------------------------------
/** Claims the day's proposal run for a branch. False = already done today (a pass every few minutes proposes once). */
export async function claimProposalRun(tx: Tx, branchId: string, day: string): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO ai.proposal_run (tenant_id, branch_id, run_on) VALUES (shared.current_tenant(), $1, $2::date) ON CONFLICT DO NOTHING RETURNING branch_id`,
    [branchId, day],
  );
  return r.rows.length > 0;
}
export async function finishProposalRun(tx: Tx, branchId: string, day: string, detail: Record<string, unknown>): Promise<void> {
  await tx.query(`UPDATE ai.proposal_run SET detail = $3::jsonb WHERE branch_id = $1 AND run_on = $2::date`, [branchId, day, JSON.stringify(detail)]);
}
export async function releaseProposalRun(tx: Tx, branchId: string, day: string): Promise<void> {
  await tx.query(`DELETE FROM ai.proposal_run WHERE branch_id = $1 AND run_on = $2::date`, [branchId, day]);
}
