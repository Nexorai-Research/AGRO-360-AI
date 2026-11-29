// Recommendation lifecycle (D09) for UC-253 (reorder), UC-269 (approval bound to the payload), UC-382 (feedback), UC-388 (outcome), UC-390 (decision log) and UC-270 (switch, quota).
// Persists in schema `ai` only. M15 imports no module: the domain action (a requisition draft) is passed in as a function by the API layer (ADR 0018 decision 1).
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { issueApproval, payloadHash, verifyApproval } from '../domain/approval.ts';
import { ACTION_REQUISITION, actionOfKind, needsSecondApprover } from '../domain/actions.ts';
import type { ReorderResult } from '../domain/reorder.ts';
import { tierRule } from '../domain/risk.ts';
import { getPolicy } from './governance.ts';
import { assertEligibleApprover, cosigners, recordCosign } from './approval-rules.ts';
import { emitAi } from './events.ts';

export const POLICY_VERSION = 'ai-policy-1';
export const MODEL_VERSION = 'baseline-forecast-1';
export const TOOL_VERSION = 1;
export { ACTION_REQUISITION };
export const DEFAULT_MONTHLY_QUOTA = 2000;
const RECOMMENDATION_TTL_MS = 24 * 3600_000;

const fail = (code: string, message: string, details?: Record<string, unknown>): DomainError => new DomainError(code, message, details);
const notFound = (what: string): DomainError => fail('NOT_FOUND', `${what} not found`);
const id = (v: string, what: string): string => {
  if (!UUID_RE.test(v)) throw notFound(what);
  return v;
};
const inScope = (scope: readonly string[] | undefined, branchId: string | null): boolean =>
  !scope || scope.length === 0 || (branchId !== null && scope.includes(branchId));

// ---- UC-270 switch and quota ------------------------------------------------------------------------------------------------------------------------------------
export interface AiSetting {
  enabled: boolean;
  monthlyQuota: number;
  disabledTools: string[];
  /** Floor margin on the selling price in percent; null = not set. */
  minMarginPct: number | null;
  /** Cash the owner wants to keep, for cash-flow alerts; null = not set. */
  minCashBuffer: number | null;
  /** Shop hours (hour of the day) for the after-hours rule; null = not set. */
  openHour: number | null;
  closeHour: number | null;
  version: number;
}
export async function getSetting(tx: Tx): Promise<AiSetting> {
  const r = await tx.query<{
    enabled: boolean;
    monthly_quota: number | null;
    disabled_tools: string[];
    min_margin_pct: string | null;
    min_cash_buffer: string | null;
    open_hour: number | null;
    close_hour: number | null;
    version: number;
  }>(`SELECT enabled, monthly_quota, disabled_tools, min_margin_pct::text, min_cash_buffer::text, open_hour, close_hour, version FROM ai.setting`);
  const x = r.rows[0];
  return {
    enabled: x?.enabled ?? true,
    monthlyQuota: x?.monthly_quota ?? DEFAULT_MONTHLY_QUOTA,
    disabledTools: x?.disabled_tools ?? [],
    minMarginPct: x?.min_margin_pct == null ? null : Number(x.min_margin_pct),
    minCashBuffer: x?.min_cash_buffer == null ? null : Number(x.min_cash_buffer),
    openHour: x?.open_hour ?? null,
    closeHour: x?.close_hour ?? null,
    version: x?.version ?? 1,
  };
}
export async function updateSetting(
  tx: Tx,
  body: {
    enabled?: unknown;
    monthlyQuota?: unknown;
    disabledTools?: unknown;
    minMarginPct?: unknown;
    minCashBuffer?: unknown;
    openHour?: unknown;
    closeHour?: unknown;
  },
  expectedVersion: number,
): Promise<AiSetting> {
  const cur = await getSetting(tx);
  if (cur.version !== expectedVersion) throw fail('VERSION_CONFLICT', 'the AI settings were changed by someone else; reload and try again');
  const enabled = body.enabled === undefined ? cur.enabled : body.enabled;
  const quota = body.monthlyQuota === undefined ? cur.monthlyQuota : body.monthlyQuota;
  const tools = body.disabledTools === undefined ? cur.disabledTools : body.disabledTools;
  const buffer = body.minCashBuffer === undefined ? cur.minCashBuffer : body.minCashBuffer;
  if (buffer !== null && (typeof buffer !== 'number' || !Number.isFinite(buffer) || buffer < 0 || buffer > 1e12))
    throw fail('VALIDATION_FAILED', 'minCashBuffer: a number from 0, or null');
  const openH = body.openHour === undefined ? cur.openHour : body.openHour;
  const closeH = body.closeHour === undefined ? cur.closeHour : body.closeHour;
  if (openH !== null && (typeof openH !== 'number' || !Number.isInteger(openH) || openH < 0 || openH > 23))
    throw fail('VALIDATION_FAILED', 'openHour: a whole hour 0 to 23, or null');
  if (closeH !== null && (typeof closeH !== 'number' || !Number.isInteger(closeH) || closeH < 1 || closeH > 24))
    throw fail('VALIDATION_FAILED', 'closeHour: a whole hour 1 to 24, or null');
  if (openH !== null && closeH !== null && closeH <= openH) throw fail('VALIDATION_FAILED', 'closeHour: must be after openHour');
  const margin = body.minMarginPct === undefined ? cur.minMarginPct : body.minMarginPct;
  if (margin !== null && (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0 || margin >= 90))
    throw fail('VALIDATION_FAILED', 'minMarginPct: a number from 0 up to 90, or null');
  if (typeof enabled !== 'boolean') throw fail('VALIDATION_FAILED', 'enabled: must be true or false');
  if (typeof quota !== 'number' || !Number.isInteger(quota) || quota < 0 || quota > 1_000_000)
    throw fail('VALIDATION_FAILED', 'monthlyQuota: whole number from 0 to 1000000');
  if (!Array.isArray(tools) || tools.length > 100 || tools.some((t) => typeof t !== 'string' || !/^[a-z][a-z0-9_.]{2,63}$/.test(t)))
    throw fail('VALIDATION_FAILED', 'disabledTools: a list of tool names');
  await tx.query(
    `INSERT INTO ai.setting (tenant_id, enabled, monthly_quota, disabled_tools, min_margin_pct, min_cash_buffer, open_hour, close_hour, version) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, 2)
     ON CONFLICT (tenant_id) DO UPDATE SET enabled = $1, monthly_quota = $2, disabled_tools = $3, min_margin_pct = $4, min_cash_buffer = $5, open_hour = $6, close_hour = $7, version = ai.setting.version + 1, updated_at = now()`,
    [enabled, quota, tools, margin, buffer, openH, closeH],
  );
  await writeAudit(tx, {
    action: 'ai.setting.update',
    targetType: 'ai.setting',
    detail: { enabled, monthlyQuota: quota, disabledTools: tools, minMarginPct: margin },
  });
  return getSetting(tx);
}
export async function usageThisMonth(tx: Tx): Promise<{
  used: number;
  quota: number;
  franchiseQuota: number;
  planQuota: number | null;
  limitedBy: 'FRANCHISE_SETTING' | 'PLAN';
  byTool: { tool: string; calls: number }[];
}> {
  const s = await getSetting(tx);
  const pq = await tx.query<{ quota: number | null }>(`SELECT quota FROM ai.plan_quota`);
  // the plan's AI limit (M01 entitlement, synced by the API layer) and the franchise's own setting: the lower one applies; no plan row or a plan without a limit means the franchise setting alone
  const planQuota = pq.rows[0]?.quota ?? null;
  const quota = planQuota === null ? s.monthlyQuota : Math.min(planQuota, s.monthlyQuota);
  const r = await tx.query<{ tool: string; calls: string }>(
    `SELECT tool, count(*)::text AS calls FROM ai.tool_invocation WHERE created_at >= date_trunc('month', now()) GROUP BY tool ORDER BY 2 DESC`,
  );
  return {
    used: r.rows.reduce((n, x) => n + Number(x.calls), 0),
    quota,
    franchiseQuota: s.monthlyQuota,
    planQuota,
    limitedBy: planQuota !== null && planQuota < s.monthlyQuota ? 'PLAN' : 'FRANCHISE_SETTING',
    byTool: r.rows.map((x) => ({ tool: x.tool, calls: Number(x.calls) })),
  };
}
/** The franchise kill switch and the per-tool switch, without the quota: for a step that finishes something the person already asked for and confirmed (WP-T3b C5). */
export async function assertAiSwitchedOn(tx: Tx, tool: string): Promise<void> {
  const s = await getSetting(tx);
  if (!s.enabled) throw fail('AI_DISABLED', 'AI is switched off for this franchise');
  if (s.disabledTools.includes(tool)) throw fail('AI_TOOL_UNKNOWN', 'unknown tool');
}
/** The monthly quota alone: for the start of something new. */
export async function assertAiQuota(tx: Tx): Promise<void> {
  const u = await usageThisMonth(tx);
  if (u.used >= u.quota) throw fail('AI_QUOTA_EXCEEDED', 'the monthly AI quota is used up', { quota: u.quota });
}
/** Kill switch, per-tool switch and quota: every AI call passes here first. Fails safe and visibly (D19): the core ERP is not affected. */
export async function assertAiAllowed(tx: Tx, tool: string): Promise<void> {
  await assertAiSwitchedOn(tx, tool);
  await assertAiQuota(tx);
}
/** UC-390: one row per call; inputs and outputs are kept as hashes plus a short summary, never the raw prompt. */
export async function logInvocation(
  tx: Tx,
  i: {
    tool: string;
    toolVersion?: number;
    outcome: 'OK' | 'DENIED' | 'INVALID' | 'ERROR' | 'TIMEOUT';
    input: unknown;
    output?: unknown;
    summary?: string;
    durationMs?: number;
    /** The model that produced the answer; the baseline version when the answer is rules and statistics. */
    modelVersion?: string;
    /** Hash of the system prompt in force (assistant only). */
    promptVersion?: string;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO ai.tool_invocation (tenant_id, id, actor_id, tool, tool_version, outcome, input_hash, output_hash, summary, duration_ms, correlation_id, model_version, prompt_version)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      uuidv7(),
      tx.ctx.actorId,
      i.tool,
      i.toolVersion ?? TOOL_VERSION,
      i.outcome,
      payloadHash(i.input),
      i.output === undefined ? null : payloadHash(i.output),
      i.summary?.slice(0, 300) ?? null,
      i.durationMs === undefined ? null : Math.max(0, Math.round(i.durationMs)),
      tx.ctx.correlationId,
      i.modelVersion ?? MODEL_VERSION,
      i.promptVersion ?? null,
    ],
  );
}

// ---- recommendation ----------------------------------------------------------------------------------------------------------------------------------------------
export interface Recommendation {
  id: string;
  branchId: string | null;
  kind: string;
  tier: string;
  status: string;
  subjectRef: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  evidence: unknown[];
  confidence: number | null;
  modelVersion: string;
  policyVersion: string;
  expiresAt: string;
  domainRef: string | null;
  rejectReason: string | null;
  createdAt: string;
  version: number;
}
const COLS = `id, branch_id, kind, tier, status, subject_ref, payload, payload_hash, evidence, confidence::float8 AS confidence, model_version, policy_version, expires_at, domain_ref, reject_reason, created_by, created_at, version`;
const view = (x: Record<string, any>): Recommendation => ({
  id: x.id,
  branchId: x.branch_id,
  kind: x.kind,
  tier: x.tier,
  status: x.status,
  subjectRef: x.subject_ref,
  payload: x.payload,
  payloadHash: x.payload_hash,
  evidence: x.evidence,
  confidence: x.confidence,
  modelVersion: x.model_version,
  policyVersion: x.policy_version,
  expiresAt: new Date(x.expires_at).toISOString(),
  domainRef: x.domain_ref,
  rejectReason: x.reject_reason,
  createdAt: new Date(x.created_at).toISOString(),
  version: x.version,
});

async function load(tx: Tx, rid: string, scope: readonly string[] | undefined, lock = false): Promise<Record<string, any>> {
  const r = await tx.query(`SELECT ${COLS} FROM ai.recommendation WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id(rid, 'recommendation')]);
  const x = r.rows[0];
  if (!x || !inScope(scope, x.branch_id)) throw notFound('recommendation');
  return x;
}
export async function getRecommendation(tx: Tx, rid: string, scope?: readonly string[]): Promise<Recommendation> {
  const x = await load(tx, rid, scope);
  return view(x.status !== 'PRESENTED' || new Date(x.expires_at) > new Date() ? x : await expire(tx, x));
}
async function expire(tx: Tx, x: Record<string, any>): Promise<Record<string, any>> {
  await tx.query(`UPDATE ai.recommendation SET status = 'EXPIRED', updated_at = now(), version = version + 1 WHERE id = $1 AND status = 'PRESENTED'`, [x.id]);
  return { ...x, status: 'EXPIRED' };
}
export async function listRecommendations(
  tx: Tx,
  f: { status?: string | undefined; kind?: string | undefined; limit?: number | undefined },
  scope?: readonly string[],
): Promise<Recommendation[]> {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const r = await tx.query(
    `SELECT ${COLS} FROM ai.recommendation WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR kind = $2)
        AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) ORDER BY created_at DESC LIMIT $4`,
    [f.status ?? null, f.kind ?? null, scope && scope.length ? scope : null, limit],
  );
  return r.rows.map(view);
}

export interface ReorderPayload {
  skuId: string;
  branchId: string;
  quantity: string;
  leadTimeDays: number;
  safetyDays: number;
  dailyDemand: number | null;
  stockoutDate: string | null;
  method: string | null;
  neededBy: string | null;
}
/**
 * Stores a reorder recommendation (UC-253). Only a RECOMMEND result is stored; NO_ACTION and INSUFFICIENT_DATA are returned to the caller and never become an executable record (D03).
 * A second open recommendation for the same product and branch is refused: the person should act on the first one.
 */
export async function createReorderRecommendation(
  tx: Tx,
  a: { skuId: string; branchId: string; leadTimeDays: number; safetyDays: number; neededBy: string | null; evidence: unknown[] },
  r: ReorderResult,
): Promise<Recommendation> {
  if (r.state !== 'RECOMMEND') throw fail('NO_RECOMMENDATION', r.reason ?? 'nothing to recommend', { state: r.state });
  await assertAiAllowed(tx, 'ai.reorder_recommend');
  const open = await tx.query(
    `SELECT id FROM ai.recommendation WHERE kind = 'inventory.reorder' AND subject_ref = $1 AND branch_id = $2 AND status IN ('PRESENTED','ACCEPTED','APPROVED') AND expires_at > now()`,
    [a.skuId, a.branchId],
  );
  if (open.rows[0]) throw fail('ALREADY_OPEN', 'there is already an open recommendation for this product and branch', { recommendationId: open.rows[0].id });
  const payload: ReorderPayload = {
    skuId: a.skuId,
    branchId: a.branchId,
    quantity: String(r.quantity),
    leadTimeDays: a.leadTimeDays,
    safetyDays: a.safetyDays,
    dailyDemand: r.dailyDemand,
    stockoutDate: r.stockoutDate,
    method: r.method,
    neededBy: a.neededBy,
  };
  const rid = uuidv7();
  await tx.query(
    `INSERT INTO ai.recommendation (tenant_id, id, branch_id, kind, tier, subject_ref, payload, payload_hash, evidence, confidence, model_version, policy_version, expires_at, created_by)
     VALUES (shared.current_tenant(), $1, $2, 'inventory.reorder', 'T2', $3, $4::jsonb, $5, $6::jsonb, $7, $8, $9, now() + ($10::int * interval '1 millisecond'), $11)`,
    [
      rid,
      a.branchId,
      a.skuId,
      JSON.stringify(payload),
      payloadHash(payload),
      JSON.stringify([...a.evidence, { assumptions: r.assumptions, daysOfCover: r.daysOfCover, uncappedQuantity: r.uncappedQuantity }]),
      r.confidence,
      MODEL_VERSION,
      POLICY_VERSION,
      RECOMMENDATION_TTL_MS,
      tx.ctx.actorId,
    ],
  );
  await logInvocation(tx, { tool: 'ai.reorder_recommend', outcome: 'OK', input: a, output: payload, summary: `reorder ${payload.quantity} for ${a.skuId}` });
  await emitAi(tx, 'recommendation', rid, 'RecommendationCreated', {
    recommendationId: rid,
    kind: 'inventory.reorder',
    tier: 'T2',
    branchId: a.branchId,
    skuId: a.skuId,
    payloadHash: payloadHash(payload),
  });
  await writeAudit(tx, {
    action: 'ai.recommendation.create',
    targetType: 'ai.recommendation',
    targetId: rid,
    detail: { kind: 'inventory.reorder', hash: payloadHash(payload) },
  });
  return getRecommendation(tx, rid);
}

export async function rejectRecommendation(tx: Tx, rid: string, reason: unknown, scope?: readonly string[]): Promise<Recommendation> {
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 500) throw fail('VALIDATION_FAILED', 'reason: 3 to 500 characters is required');
  const x = await load(tx, rid, scope, true);
  if (!['PRESENTED', 'ACCEPTED', 'APPROVED'].includes(x.status)) throw fail('INVALID_TRANSITION', `recommendation is ${x.status}`);
  await tx.query(`UPDATE ai.recommendation SET status = 'REJECTED', reject_reason = $2, updated_at = now(), version = version + 1 WHERE id = $1`, [
    rid,
    reason.trim(),
  ]);
  await writeAudit(tx, { action: 'ai.recommendation.reject', targetType: 'ai.recommendation', targetId: rid, detail: { reason: reason.trim() } });
  return getRecommendation(tx, rid, scope);
}

/** Editing the quantity changes the payload and so its hash: an approval given before the edit can no longer authorize it (UC-269). The recommendation goes back to PRESENTED. */
export async function editReorderQuantity(tx: Tx, rid: string, quantity: unknown, scope?: readonly string[]): Promise<Recommendation> {
  const q = typeof quantity === 'string' || typeof quantity === 'number' ? Number(quantity) : NaN;
  if (!Number.isFinite(q) || q <= 0 || q > 1_000_000) throw fail('VALIDATION_FAILED', 'quantity: must be a number above 0');
  const x = await load(tx, rid, scope, true);
  if (x.kind !== 'inventory.reorder') throw fail('INVALID_TRANSITION', 'only a reorder recommendation has a quantity');
  if (!['PRESENTED', 'ACCEPTED', 'APPROVED'].includes(x.status)) throw fail('INVALID_TRANSITION', `recommendation is ${x.status}; it can no longer be edited`);
  const payload = { ...(x.payload as ReorderPayload), quantity: String(q) };
  await tx.query(
    `UPDATE ai.recommendation SET payload = $2::jsonb, payload_hash = $3, status = 'PRESENTED', updated_at = now(), version = version + 1 WHERE id = $1`,
    [rid, JSON.stringify(payload), payloadHash(payload)],
  );
  await writeAudit(tx, {
    action: 'ai.recommendation.edit',
    targetType: 'ai.recommendation',
    targetId: rid,
    detail: { from: x.payload.quantity, to: String(q) },
  });
  return getRecommendation(tx, rid, scope);
}

export interface Approval {
  /** The single-use approval token; an EMPTY string while a second person still has to approve (UC-383): no token exists until then. */
  token: string;
  expiresAt: string;
  payloadHash: string;
  recommendationId: string;
  /** True when this approval was only the first of two: no token is issued until a DIFFERENT eligible person approves the same payload. */
  awaitingSecondApprover?: boolean;
  /** The people who approved this exact payload so far. */
  approvers?: string[];
}
/**
 * UC-269: a person with ai.recommendation.decide approves the exact payload they were shown. The token is bound to tenant, person, action, target, payload hash and versions, lives
 * 10 minutes and works once. The person who asked for the recommendation may approve it (maker-checker of the requisition itself still applies inside M06).
 */
export async function approveRecommendation(
  tx: Tx,
  secret: string,
  rid: string,
  seen: { payloadHash: string },
  scope: readonly string[] | undefined,
  now: number,
  perms?: readonly string[],
): Promise<Approval> {
  await assertAiAllowed(tx, 'ai.approve');
  const x = await load(tx, rid, scope, true);
  if (x.status === 'PRESENTED' && new Date(x.expires_at).getTime() <= now) {
    await expire(tx, x);
    throw fail('RECOMMENDATION_EXPIRED', 'the recommendation expired; ask for a fresh one');
  }
  if (!['PRESENTED', 'ACCEPTED'].includes(x.status)) throw fail('INVALID_TRANSITION', `recommendation is ${x.status}`);
  if (!tierRule(x.tier).needsApproval) throw fail('INVALID_TRANSITION', 'this recommendation needs no approval');
  if (seen.payloadHash !== x.payload_hash)
    throw fail('PAYLOAD_CHANGED', 'the recommendation changed after you opened it; review it again', { current: x.payload_hash });
  // The franchise's approval policy can only make this stricter (UC-383): a different person, an owner for large sizes, a shorter life, a second person.
  const def = actionOfKind(x.kind);
  const policy = await getPolicy(tx, def.action);
  const size = def.size(x.payload);
  if (policy.requireDistinctActor && x.created_by === actor(tx))
    throw fail('APPROVAL_SAME_PERSON', 'the person who asked for this recommendation cannot approve it; policy requires a different person');
  if (policy.ownerAboveQty !== null && size > policy.ownerAboveQty && !perms?.includes('ai.governance.manage'))
    throw fail('AI_APPROVER_NOT_ALLOWED', `a size above ${policy.ownerAboveQty} ${def.sizeUnit} needs the owner's approval`, {
      ownerAboveQty: policy.ownerAboveQty,
    });
  // Designated approver by tier (UC-269): the people designated for this tier at this branch, else the permission the tier needs.
  await assertEligibleApprover(tx, { branchId: x.branch_id, tier: x.tier, actorId: actor(tx), perms });
  if (needsSecondApprover(x.tier, policy, size)) {
    const prior = await cosigners(tx, rid, x.payload_hash);
    if (prior.includes(actor(tx)))
      throw fail('APPROVAL_SAME_PERSON', 'this action needs two people: you already approved it, a different person has to approve it too', {
        approvers: prior,
      });
    if (prior.length === 0) {
      await recordCosign(tx, rid, x.payload_hash, actor(tx));
      return { token: '', expiresAt: '', payloadHash: x.payload_hash, recommendationId: rid, awaitingSecondApprover: true, approvers: [actor(tx)] };
    }
    await recordCosign(tx, rid, x.payload_hash, actor(tx));
  }
  const approvers = await cosigners(tx, rid, x.payload_hash);
  const expiresAt = now + policy.ttlMinutes * 60_000;
  const nonce = uuidv7();
  const token = issueApproval(
    secret,
    {
      tenantId: await tenantId(tx),
      actorId: actor(tx),
      action: def.action,
      targetId: rid,
      payloadHash: x.payload_hash,
      toolVersion: TOOL_VERSION,
      policyVersion: x.policy_version,
      expiresAt,
      nonce,
    },
    now,
  );
  await tx.query(`UPDATE ai.recommendation SET status = 'ACCEPTED', updated_at = now(), version = version + 1 WHERE id = $1`, [rid]);
  await writeAudit(tx, { action: 'ai.recommendation.approve', targetType: 'ai.recommendation', targetId: rid, detail: { hash: x.payload_hash, nonce } });
  await emitAi(tx, 'recommendation', rid, 'ApprovalGranted', {
    recommendationId: rid,
    approvedBy: actor(tx),
    payloadHash: x.payload_hash,
    expiresAt: new Date(expiresAt).toISOString(),
  });
  return {
    token,
    expiresAt: new Date(expiresAt).toISOString(),
    payloadHash: x.payload_hash,
    recommendationId: rid,
    ...(approvers.length ? { approvers } : {}),
  };
}
/** Every AI action is attributable: no anonymous actor. */
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
const tenantId = async (tx: Tx): Promise<string> => (await tx.query<{ t: string }>(`SELECT shared.current_tenant()::text AS t`)).rows[0]!.t;

export type DraftPort<P = ReorderPayload> = (payload: P, idempotencyKey: string) => Promise<{ ref: string }>;
/** The draft ports by action name (the action registry, domain/actions.ts): each one creates a DRAFT in the module that owns the record, in the same transaction. */
export type DraftPorts = Readonly<Record<string, DraftPort<any>>>;
/**
 * Runs an approved recommendation: re-verifies the token against the STORED payload, spends the nonce in the same transaction, then calls the domain port for its action (a requisition
 * DRAFT in M06, a price-list DRAFT in M04, a branch transfer DRAFT in M05). The domain module stays the system of record; M15 keeps only its id. A second call with the same token is
 * refused as already used. A single port function is the reorder port (back compatible); a table of ports is looked up by action name.
 */
export async function executeRecommendation(
  tx: Tx,
  secret: string,
  rid: string,
  token: unknown,
  ports: DraftPort | DraftPorts,
  scope: readonly string[] | undefined,
  now: number,
): Promise<Recommendation> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 2000) throw fail('AI_APPROVAL_INVALID', 'approval token is missing');
  await assertAiAllowed(tx, 'ai.execute');
  const x = await load(tx, rid, scope, true);
  if (x.status !== 'ACCEPTED') throw fail('INVALID_TRANSITION', `recommendation is ${x.status}; it must be approved first`);
  const def = actionOfKind(x.kind);
  const port: DraftPort<any> | undefined = typeof ports === 'function' ? (def.action === ACTION_REQUISITION ? ports : undefined) : ports[def.action];
  if (!port) throw fail('AI_ACTION_UNKNOWN', `this is a "${def.label}" recommendation; execute it through /ai/actions/${rid}/execute`);
  def.validate(x.payload);
  const used = new Set<string>(
    (await tx.query<{ nonce: string }>(`SELECT nonce FROM ai.approval WHERE recommendation_id = $1`, [rid])).rows.map((r) => r.nonce),
  );
  const c = verifyApproval(
    secret,
    token,
    {
      tenantId: await tenantId(tx),
      actorId: actor(tx),
      action: def.action,
      targetId: rid,
      payload: x.payload,
      toolVersion: TOOL_VERSION,
      policyVersion: x.policy_version,
    },
    now,
    (n) => used.has(n),
  );
  await tx.query(
    `INSERT INTO ai.approval (tenant_id, nonce, recommendation_id, actor_id, action, payload_hash, tool_version, policy_version) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [c.nonce, rid, actor(tx), c.action, c.payloadHash, c.toolVersion, c.policyVersion],
  );
  const started = Date.now();
  const out = await port(x.payload, c.nonce);
  await tx.query(`UPDATE ai.recommendation SET status = 'OUTCOME_PENDING', domain_ref = $2, updated_at = now(), version = version + 1 WHERE id = $1`, [
    rid,
    out.ref,
  ]);
  await logInvocation(tx, {
    tool: def.action,
    outcome: 'OK',
    input: x.payload,
    output: out,
    summary: `${def.draftIn} ${out.ref}`,
    durationMs: Date.now() - started,
  });
  await writeAudit(tx, {
    action: 'ai.recommendation.execute',
    targetType: 'ai.recommendation',
    targetId: rid,
    detail: { action: def.action, draft: out.ref, ...(def.action === ACTION_REQUISITION ? { requisition: out.ref } : {}), nonce: c.nonce, hash: c.payloadHash },
  });
  return getRecommendation(tx, rid, scope);
}

// ---- UC-382 feedback, UC-388 outcome, UC-390 decision log ------------------------------------------------------------------------------------------------------------
export const VERDICTS = ['HELPFUL', 'NOT_HELPFUL', 'WRONG', 'ALREADY_KNEW'] as const;
export async function recordFeedback(
  tx: Tx,
  rid: string,
  body: { verdict?: unknown; note?: unknown },
  scope?: readonly string[],
): Promise<{ recommendationId: string; verdict: string }> {
  if (typeof body.verdict !== 'string' || !(VERDICTS as readonly string[]).includes(body.verdict))
    throw fail('VALIDATION_FAILED', `verdict: one of ${VERDICTS.join(', ')}`);
  if (body.note != null && (typeof body.note !== 'string' || body.note.length > 500)) throw fail('VALIDATION_FAILED', 'note: text up to 500 characters');
  await load(tx, rid, scope);
  await tx.query(
    `INSERT INTO ai.feedback (tenant_id, id, recommendation_id, actor_id, verdict, note) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, recommendation_id, actor_id) DO UPDATE SET verdict = $4, note = $5, created_at = now()`,
    [uuidv7(), rid, tx.ctx.actorId, body.verdict, body.note ?? null],
  );
  return { recommendationId: rid, verdict: body.verdict };
}

export interface OutcomeInput {
  windowFrom: string;
  windowTo: string;
  expectedQty: number;
  actualQty: number;
  stockedOut: boolean;
  receivedQty: number;
}
/** Pure rule for the result label. Attribution is stated honestly: a stock-out can have other causes (late supplier, a price change, weather). */
export function judgeOutcome(i: { stockedOut: boolean; executed: boolean; predictedStockout: boolean; receivedQty: number }): { result: string; note: string } {
  if (!i.executed) return { result: 'INCONCLUSIVE', note: 'The recommendation was not carried out, so no effect can be attributed to it.' };
  if (i.receivedQty <= 0) return { result: 'INCONCLUSIVE', note: 'Nothing has been received yet; the outcome cannot be judged.' };
  if (!i.stockedOut)
    return {
      result: i.predictedStockout ? 'AVOIDED_STOCKOUT' : 'NO_STOCKOUT_EXPECTED',
      note: 'No stock-out in the window. Other things (demand, other orders, transfers) may also have helped; this is not proof the advice alone caused it.',
    };
  return { result: 'STOCKOUT_DESPITE_ACTION', note: 'A stock-out happened although the action was taken; check supplier delay or a demand jump.' };
}
export async function recordOutcome(tx: Tx, rid: string, o: OutcomeInput, scope?: readonly string[]): Promise<{ result: string; note: string }> {
  const x = await load(tx, rid, scope, true);
  if (!['OUTCOME_PENDING', 'EXPIRED', 'MEASURED'].includes(x.status) && x.status !== 'REJECTED')
    throw fail('INVALID_TRANSITION', `recommendation is ${x.status}; carry it out before measuring`);
  if (o.windowFrom > o.windowTo) throw fail('VALIDATION_FAILED', 'windowFrom: cannot be after windowTo');
  const j = judgeOutcome({
    stockedOut: o.stockedOut,
    executed: x.domain_ref !== null,
    predictedStockout: Boolean((x.payload as ReorderPayload).stockoutDate),
    receivedQty: o.receivedQty,
  });
  await tx.query(
    `INSERT INTO ai.outcome (tenant_id, recommendation_id, window_from, window_to, expected_qty, actual_qty, stocked_out, result, attribution_note, measured_by)
     VALUES (shared.current_tenant(), $1, $2::date, $3::date, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, recommendation_id) DO NOTHING`,
    [rid, o.windowFrom, o.windowTo, o.expectedQty, o.actualQty, o.stockedOut, j.result, j.note, tx.ctx.actorId],
  );
  await tx.query(`UPDATE ai.recommendation SET status = 'MEASURED', updated_at = now(), version = version + 1 WHERE id = $1 AND status = 'OUTCOME_PENDING'`, [
    rid,
  ]);
  return j;
}

export interface DecisionFilter {
  limit?: number | undefined;
  tool?: string | undefined;
  outcome?: string | undefined;
  actor?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  model?: string | undefined;
}
/** The decision explorer (UC-390): every AI call, filterable by tool, outcome, person, day range and model. Hashes and summaries only, never the conversation. */
export async function decisionLog(tx: Tx, f: DecisionFilter): Promise<Record<string, unknown>[]> {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (f.from !== undefined && !day.test(f.from)) throw fail('VALIDATION_FAILED', 'from: must be a date (YYYY-MM-DD)');
  if (f.to !== undefined && !day.test(f.to)) throw fail('VALIDATION_FAILED', 'to: must be a date (YYYY-MM-DD)');
  if (f.actor !== undefined && !UUID_RE.test(f.actor)) throw fail('VALIDATION_FAILED', 'actor: must be a user id');
  if (f.outcome !== undefined && !['OK', 'DENIED', 'INVALID', 'ERROR', 'TIMEOUT'].includes(f.outcome))
    throw fail('VALIDATION_FAILED', 'outcome: OK, DENIED, INVALID, ERROR or TIMEOUT');
  const r = await tx.query(
    `SELECT id, actor_id, tool, tool_version, outcome, input_hash, output_hash, summary, duration_ms, correlation_id, model_version, prompt_version, created_at FROM ai.tool_invocation
      WHERE ($1::text IS NULL OR tool = $1) AND ($3::text IS NULL OR outcome = $3) AND ($4::uuid IS NULL OR actor_id = $4)
        AND ($5::date IS NULL OR (created_at AT TIME ZONE 'Asia/Kolkata')::date >= $5::date) AND ($6::date IS NULL OR (created_at AT TIME ZONE 'Asia/Kolkata')::date <= $6::date)
        AND ($7::text IS NULL OR model_version = $7)
      ORDER BY created_at DESC LIMIT $2`,
    [f.tool ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200), f.outcome ?? null, f.actor ?? null, f.from ?? null, f.to ?? null, f.model ?? null],
  );
  return r.rows;
}
/** Calls per tool, model and outcome over a period: the one-page view of what the AI did. */
export async function decisionSummary(
  tx: Tx,
  f: { from?: string | undefined; to?: string | undefined },
): Promise<{ tool: string; model: string | null; outcome: string; calls: number }[]> {
  const r = await tx.query<{ tool: string; model_version: string | null; outcome: string; n: string }>(
    `SELECT tool, model_version, outcome, count(*)::text AS n FROM ai.tool_invocation
      WHERE ($1::date IS NULL OR (created_at AT TIME ZONE 'Asia/Kolkata')::date >= $1::date) AND ($2::date IS NULL OR (created_at AT TIME ZONE 'Asia/Kolkata')::date <= $2::date)
      GROUP BY 1, 2, 3 ORDER BY count(*) DESC, tool LIMIT 500`,
    [f.from ?? null, f.to ?? null],
  );
  return r.rows.map((x) => ({ tool: x.tool, model: x.model_version, outcome: x.outcome, calls: Number(x.n) }));
}
