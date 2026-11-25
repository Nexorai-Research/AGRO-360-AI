// WP-T3b first application slice: create (propose), read (get) and cancel assistant business-write proposals. Persists in schema `ai` only (migration 0099).
// This file NEVER approves or executes anything and calls no business module: M15 imports no module (ADR 0018 decision 1). The tenant comes from the transaction
// (shared.current_tenant, set from the verified token) and the actor from `tx.ctx.actorId`; neither is a parameter, so neither can be supplied by a browser.
// Rules held here: the domain validates and freezes the proposal (`buildProposal`), one open proposal per person (the database index is the last line, a per-person lock makes
// the normal path never reach it), an expired open proposal is closed as EXPIRED instead of blocking (E7), a newer proposal supersedes an unexpired one, and every read and every
// change is limited to the person's OWN proposal in the query itself, not only by the tenant-level RLS (E3).
// Not here, by decision: retention (E12: no job, SI-04 open), the expiry sweep, step-up (D-T3b-05), the permission for approving (ACR-017 direction, not yet named), HTTP endpoints.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { buildProposal, checkCancel, effectiveState, nextState } from '../domain/assistant-proposal.ts';
import type { ProposalAction, ProposalOrigin, ProposalRecord, ProposalState } from '../domain/assistant-proposal.ts';
import type { RiskTier } from '../domain/risk.ts';

/** What the API layer knows about the caller from the verified token, resolved by the server. The tenant and the person are NOT in it. */
export interface ProposalCaller {
  permissions: readonly string[];
  branchScope: readonly string[];
}

/**
 * The rows the person sees. **UNTRUSTED here**: this module cannot read the system of record (M15 imports no module), so it only checks shape and size and stores what the
 * caller sends. The API layer MUST build the rows itself from the system of record (design 5.3), never from browser or model text. Until it does, the stored rows prove nothing
 * about the arguments; the hash binds the payload, not the display.
 */
export type DisplayRows = ReadonlyArray<readonly [string, string]>;
export const MAX_DISPLAY_ROWS = 12;
export const MAX_DISPLAY_TEXT = 200;

export interface ProposeInput {
  origin: ProposalOrigin;
  action: ProposalAction;
  /** The arguments exactly as the tool or the typed command produced them; the domain normalises them and fixes the hash. */
  payload: unknown;
  /** Untrusted input at this layer (see DisplayRows); only shape and size are checked. */
  display: unknown;
  toolVersion: number;
  policyVersion: string;
  /** The owner's limit for a chat receipt (D-T3b-04). Null or absent refuses every receipt. */
  chatReceiptLimit: string | number | null | undefined;
}

/** What a person may read about their own proposal. No payload, no tenant, no actor. */
export interface ProposalView {
  id: string;
  action: ProposalAction;
  state: ProposalState;
  display: DisplayRows;
  payloadHash: string;
  tier: RiskTier | null;
  branchId: string | null;
  createdAt: string;
  expiresAt: string;
  approvedAt: string | null;
  executedAt: string | null;
  domainRef: string | null;
  failureCode: string | null;
  /** True after the retention strip: the personal fields and the display are gone. */
  redacted: boolean;
}

const fail = (code: string, message: string, details?: Record<string, unknown>): DomainError => new DomainError(code, message, details);
const OPEN = `('PENDING','APPROVED')`;

const actorOf = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
const tenantOf = async (tx: Tx): Promise<string> => (await tx.query<{ t: string }>(`SELECT shared.current_tenant()::text AS t`)).rows[0]!.t;
/** A proposal that is not the person's own is reported exactly like one that does not exist: no way to probe for other people's ids. */
const notFound = (): DomainError => fail('NOT_FOUND', 'proposal not found');

function checkDisplay(raw: unknown): DisplayRows {
  const rows = (raw as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_DISPLAY_ROWS)
    throw fail('AI_ARGS_INVALID', `display: needs 1 to ${MAX_DISPLAY_ROWS} rows`);
  return rows.map((r, i) => {
    if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'string' || typeof r[1] !== 'string')
      throw fail('AI_ARGS_INVALID', `display: row ${i + 1} must be a label and a value, both text`);
    if (r[0].length === 0 || r[0].length > MAX_DISPLAY_TEXT || r[1].length > MAX_DISPLAY_TEXT)
      throw fail('AI_ARGS_INVALID', `display: row ${i + 1} is empty or longer than ${MAX_DISPLAY_TEXT} characters`);
    return [r[0], r[1]] as const;
  });
}

interface Row {
  id: string;
  tenant_id: string;
  actor_id: string;
  origin: ProposalOrigin;
  action: ProposalAction;
  target_ref: string | null;
  branch_id: string | null;
  payload: Record<string, unknown>;
  payload_hash: string;
  display: { rows?: DisplayRows };
  tier: RiskTier | null;
  tool_version: number;
  policy_version: string;
  state: ProposalState;
  domain_ref: string | null;
  failure_code: string | null;
  created_at: Date | string;
  expires_at: Date | string;
  approved_at: Date | string | null;
  executed_at: Date | string | null;
  redacted_at: Date | string | null;
  version: number;
}
const COLS = `id, tenant_id, actor_id, origin, action, target_ref, branch_id, payload, payload_hash, display, tier, tool_version, policy_version, state, domain_ref, failure_code,
  created_at, expires_at, approved_at, executed_at, redacted_at, version`;
const ms = (v: Date | string): number => new Date(v).getTime();
const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

function toRecord(r: Row): ProposalRecord {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    actorId: r.actor_id,
    origin: r.origin,
    action: r.action,
    targetRef: r.target_ref,
    branchId: r.branch_id,
    payload: r.payload,
    payloadHash: r.payload_hash,
    tier: r.tier,
    toolVersion: r.tool_version,
    policyVersion: r.policy_version,
    createdAt: ms(r.created_at),
    expiresAt: ms(r.expires_at),
    state: r.state,
    approvedAt: r.approved_at === null ? null : ms(r.approved_at),
    executedAt: r.executed_at === null ? null : ms(r.executed_at),
    domainRef: r.domain_ref,
    failureCode: r.failure_code,
    version: r.version,
  };
}
function toView(r: Row, now: number): ProposalView {
  return {
    id: r.id,
    action: r.action,
    state: effectiveState({ state: r.state, expiresAt: ms(r.expires_at) }, now),
    display: r.redacted_at === null ? (r.display.rows ?? []) : [],
    payloadHash: r.payload_hash,
    tier: r.tier,
    branchId: r.branch_id,
    createdAt: iso(r.created_at)!,
    expiresAt: iso(r.expires_at)!,
    approvedAt: iso(r.approved_at),
    executedAt: iso(r.executed_at),
    domainRef: r.domain_ref,
    failureCode: r.failure_code,
    redacted: r.redacted_at !== null,
  };
}

/** One row of the transition log: ids and state names only, never personal data. */
async function logEvent(
  tx: Tx,
  p: { proposalId: string; event: string; from: ProposalState | null; to: ProposalState | null; failureCode?: string },
): Promise<void> {
  await tx.query(
    `INSERT INTO ai.assistant_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [p.proposalId, p.event, p.from, p.to, tx.ctx.actorId, p.failureCode ?? null, tx.ctx.correlationId],
  );
}

/**
 * The person's own proposal, or NOT_FOUND. The person is part of the WHERE clause: another person's proposal and a missing one look the same.
 * `forUpdate` takes the row lock that serialises a change with any other change to the same proposal.
 */
async function loadOwned(tx: Tx, id: string, forUpdate = false): Promise<{ record: ProposalRecord; row: Row }> {
  if (!UUID_RE.test(id)) throw notFound();
  const r = (
    await tx.query<Row>(
      `SELECT ${COLS} FROM ai.assistant_proposal WHERE tenant_id = shared.current_tenant() AND id = $1 AND actor_id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
      [id, actorOf(tx)],
    )
  ).rows[0];
  if (!r) throw notFound();
  return { record: toRecord(r), row: r };
}

/** The person's own proposal as the domain record (what the later approve and execute steps will check). The person is in the WHERE clause; another person's id is NOT_FOUND. */
export async function loadOwnedProposalRecord(tx: Tx, id: string, forUpdate = false): Promise<ProposalRecord> {
  return (await loadOwned(tx, id, forUpdate)).record;
}

// ---------------------------------------------------------------- propose

/**
 * Creates a proposal for the authenticated person. Nothing is executed. An open proposal of the same person is closed first: EXPIRED if its time has passed (E7), otherwise
 * SUPERSEDED by the new one. The per-person lock makes two simultaneous proposals queue instead of colliding on the unique index.
 */
export async function proposeAssistantWrite(tx: Tx, caller: ProposalCaller, input: ProposeInput, now: number = Date.now()): Promise<ProposalView> {
  const actorId = actorOf(tx);
  const tenantId = await tenantOf(tx);
  const display = checkDisplay(input.display);
  const snap = buildProposal({
    tenantId,
    actorId,
    origin: input.origin,
    action: input.action,
    payload: input.payload,
    toolVersion: input.toolVersion,
    policyVersion: input.policyVersion,
    permissions: caller.permissions,
    branchScope: caller.branchScope,
    chatReceiptLimit: input.chatReceiptLimit,
    now,
  });
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('ai.assistant_proposal:' || shared.current_tenant()::text || ':' || $1::text, 0))`, [actorId]);
  const id = uuidv7();
  const open = (
    await tx.query<Row>(
      `SELECT ${COLS} FROM ai.assistant_proposal WHERE tenant_id = shared.current_tenant() AND actor_id = $1 AND state IN ${OPEN} FOR UPDATE`,
      [actorId],
    )
  ).rows;
  for (const o of open) {
    const event = now >= ms(o.expires_at) ? 'expire' : 'supersede';
    const to = nextState(o.state, event);
    await tx.query(
      `UPDATE ai.assistant_proposal SET state = $2, superseded_by = $3, version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1 AND state IN ${OPEN}`,
      [o.id, to, event === 'supersede' ? id : null],
    );
    await logEvent(tx, { proposalId: o.id, event, from: o.state, to });
  }
  await tx.query(
    `INSERT INTO ai.assistant_proposal (tenant_id, id, actor_id, origin, action, target_ref, branch_id, payload, payload_hash, display, tier, tool_version, policy_version, state, created_at, expires_at)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, $12, 'PENDING', to_timestamp($13::float8 / 1000), to_timestamp($14::float8 / 1000))`,
    [
      id,
      actorId,
      snap.origin,
      snap.action,
      snap.targetRef,
      snap.branchId,
      JSON.stringify(snap.payload),
      snap.payloadHash,
      JSON.stringify({ rows: display }),
      snap.tier,
      snap.toolVersion,
      snap.policyVersion,
      snap.createdAt,
      snap.expiresAt,
    ],
  );
  await logEvent(tx, { proposalId: id, event: 'propose', from: null, to: 'PENDING' });
  // the audit row names the proposal and the hash only: the arguments hold personal data and stay in the proposal row
  await writeAudit(tx, {
    action: 'ai.assistant.propose',
    targetType: 'ai.assistant_proposal',
    targetId: id,
    detail: { action: snap.action, hash: snap.payloadHash, origin: snap.origin },
  });
  return toView((await loadOwned(tx, id)).row, now);
}

// ---------------------------------------------------------------- get

/** Reads the person's own proposal. A time-expired open proposal is reported EXPIRED without writing (the write happens at the next propose or by a job). */
export async function getAssistantProposal(tx: Tx, id: string, now: number = Date.now()): Promise<ProposalView> {
  return toView((await loadOwned(tx, id)).row, now);
}

// ---------------------------------------------------------------- cancel

/**
 * Cancels the person's own open proposal. Repeating it changes nothing and says so (`changed: false`). A proposal that is closed another way (executed, failed, superseded, expired)
 * is not "cancelled": it answers INVALID_TRANSITION with its state. A cancelled proposal is REJECTED, a terminal state: the database trigger and the domain both refuse every later
 * move, so it can never be approved or executed.
 */
export async function cancelAssistantProposal(
  tx: Tx,
  caller: ProposalCaller,
  id: string,
  now: number = Date.now(),
): Promise<{ proposal: ProposalView; changed: boolean }> {
  const { record, row } = await loadOwned(tx, id, true);
  if (record.state === 'REJECTED') return { proposal: toView(row, now), changed: false };
  const to = checkCancel(record, { tenantId: await tenantOf(tx), actorId: actorOf(tx), permissions: caller.permissions, branchScope: caller.branchScope, now });
  await tx.query(`UPDATE ai.assistant_proposal SET state = $2, version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1`, [id, to]);
  await logEvent(tx, { proposalId: id, event: 'cancel', from: record.state, to });
  await writeAudit(tx, { action: 'ai.assistant.cancel', targetType: 'ai.assistant_proposal', targetId: id, detail: { hash: record.payloadHash } });
  return { proposal: toView((await loadOwned(tx, id)).row, now), changed: true };
}
