// WP-T3b first application slice: create (propose), read (get) and cancel assistant business-write proposals. Persists in schema `ai` only (migration 0100).
// This file NEVER approves or executes anything and calls no business module: M15 imports no module (ADR 0018 decision 1). The tenant comes from the transaction
// (shared.current_tenant, set from the verified token) and the actor from `tx.ctx.actorId`; neither is a parameter, so neither can be supplied by a browser.
// Rules held here: the domain validates and freezes the proposal (`buildProposal`), one open proposal per person (the database index is the last line, a per-person lock makes
// the normal path never reach it), an expired open proposal is closed as EXPIRED instead of blocking (E7), a newer proposal supersedes an unexpired one, and every read and every
// change is limited to the person's OWN proposal in the query itself, not only by the tenant-level RLS (E3).
// Approve and execute (D-T3b-06, design sections 4.2, 6, 10) live here too: approve moves PENDING to APPROVED for the exact hash the person saw; execute is the single enforcement point
// before any write and calls the owning module only through ports injected by the API layer (M15 imports no module). Authorization is the pair `ai.assistant.use` plus the tool
// permission (the permission policy of 2026-11-25 supersedes the earlier narrow-permission direction); no permission is created here.
// The person filter is backed by the database (migration 0100, decision R-A): `bindActor` tells it who is asking, from the verified token, at the start of every function here, and an unbound call
// sees nothing. Not here, by decision: the retention job (E12: SI-04 open), scheduling of the expiry sweep, the HTTP endpoints (apps/api/src/ai-assistant-writes.controller.ts), the browser.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import {
  assertWithinChatLimit,
  buildProposal,
  checkApprove,
  checkCancel,
  checkExecute,
  checkResultAccess,
  effectiveState,
  nextState,
} from '../domain/assistant-proposal.ts';
import { assertAiQuota, assertAiSwitchedOn } from './recommendations.ts';
import type { ProposalAction, ProposalOrigin, ProposalRecord, ProposalState } from '../domain/assistant-proposal.ts';
import type { RiskTier } from '../domain/risk.ts';

/** What the API layer knows about the caller from the verified token, resolved by the server. The tenant and the person are NOT in it. */
export { normalisePayload } from '../domain/assistant-proposal.ts';
export type { ProposalAction, ProposalOrigin, ProposalState } from '../domain/assistant-proposal.ts';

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
  /** The server's chat-write switch as the API layer read it. Anything other than exactly `true` refuses (fail closed, D-T3b-10). */
  writesEnabled: boolean;
}

export const WRITES_DISABLED = 'AI_WRITES_DISABLED';
// WP-T3b C5, franchise controls (design 4.2 item 1): the franchise switch and the tool switch are checked at propose, approve and execute; the monthly quota only at propose,
// so a write the person already confirmed is not lost to a used-up quota. get and cancel are never blocked by either.
/** The tool code the franchise's AI switches know the assistant by (the same one the chat endpoint is guarded with). */
export const ASSISTANT_SWITCH_TOOL = 'ai.assistant_chat';
function assertWritesEnabled(on: unknown): void {
  if (on !== true) throw fail(WRITES_DISABLED, 'business writes through the assistant are switched off on this server');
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
/** The correlation id the database requires on the expiry event written by a service (an existing convention: `job:<key>`). */
export const SERVICE_EXPIRE_CORRELATION = 'job:assistant.proposal.expire';
/** D-T3b-08: the payload keys that are personal data and leave the payload at redaction. Must equal `ai.assistant_write_proposal_redacted_payload` (tested). */
export const PERSONAL_PAYLOAD_KEYS: readonly string[] = ['name', 'mobile', 'village', 'gstin', 'reference'];
const CLOSED = `('EXECUTED','FAILED','REJECTED','SUPERSEDED','EXPIRED')`;

const actorOf = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
const tenantOf = async (tx: Tx): Promise<string> => (await tx.query<{ t: string }>(`SELECT shared.current_tenant()::text AS t`)).rows[0]!.t;
/**
 * Tells the database who is asking, for the person policies of migration 0100. The actor comes from the verified token (`tx.ctx.actorId`), never from a request. `set_config(..., true)`
 * is local to this transaction, so it cannot reach the next user of a pooled connection; the service setting is cleared so a person's call is never also a service call. Every exported
 * function that touches the tables calls this before its first query; a call that forgot would see no rows and write none (the policies fail closed).
 */
async function bindActor(tx: Tx): Promise<void> {
  await tx.query(`SELECT set_config('app.actor_id', $1, true), set_config('app.assistant_service', '', true)`, [actorOf(tx)]);
}
/** The explicit service mode of the background jobs (design R-A): no person, one named job. The database lets it expire open proposals or redact closed ones, and nothing else. */
async function bindService(tx: Tx, job: 'sweep' | 'retention'): Promise<void> {
  await tx.query(`SELECT set_config('app.actor_id', '', true), set_config('app.assistant_service', $1, true)`, [job]);
}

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
  p: { proposalId: string; event: string; from: ProposalState | null; to: ProposalState | null; failureCode?: string; service?: boolean },
): Promise<void> {
  await tx.query(
    `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [
      p.proposalId,
      p.event,
      p.from,
      p.to,
      p.service ? null : tx.ctx.actorId,
      p.failureCode ?? null,
      p.service ? SERVICE_EXPIRE_CORRELATION : tx.ctx.correlationId,
    ],
  );
}

/**
 * The person's own proposal, or NOT_FOUND. The person is part of the WHERE clause: another person's proposal and a missing one look the same.
 * `forUpdate` takes the row lock that serialises a change with any other change to the same proposal.
 */
async function loadOwned(tx: Tx, id: string, forUpdate = false): Promise<{ record: ProposalRecord; row: Row }> {
  await bindActor(tx);
  if (!UUID_RE.test(id)) throw notFound();
  const r = (
    await tx.query<Row>(
      `SELECT ${COLS} FROM ai.assistant_write_proposal WHERE tenant_id = shared.current_tenant() AND id = $1 AND actor_id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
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
  assertWritesEnabled(input.writesEnabled);
  const actorId = actorOf(tx);
  await bindActor(tx);
  await assertAiSwitchedOn(tx, ASSISTANT_SWITCH_TOOL);
  await assertAiQuota(tx);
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
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('ai.assistant_write_proposal:' || shared.current_tenant()::text || ':' || $1::text, 0))`, [
    actorId,
  ]);
  const id = uuidv7();
  const open = (
    await tx.query<Row>(
      `SELECT ${COLS} FROM ai.assistant_write_proposal WHERE tenant_id = shared.current_tenant() AND actor_id = $1 AND state IN ${OPEN} FOR UPDATE`,
      [actorId],
    )
  ).rows;
  for (const o of open) {
    const event = now >= ms(o.expires_at) ? 'expire' : 'supersede';
    const to = nextState(o.state, event);
    await tx.query(
      `UPDATE ai.assistant_write_proposal SET state = $2, superseded_by = $3, version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1 AND state IN ${OPEN}`,
      [o.id, to, event === 'supersede' ? id : null],
    );
    await logEvent(tx, { proposalId: o.id, event, from: o.state, to });
  }
  await tx.query(
    `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, target_ref, branch_id, payload, payload_hash, display, tier, tool_version, policy_version, state, expires_at)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, $12, 'PENDING', now() + $13::float8 * interval '1 millisecond')`,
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
      snap.expiresAt - snap.createdAt,
    ],
  );
  await logEvent(tx, { proposalId: id, event: 'propose', from: null, to: 'PENDING' });
  // the audit row names the proposal and the hash only: the arguments hold personal data and stay in the proposal row
  await writeAudit(tx, {
    action: 'ai.assistant.propose',
    targetType: 'ai.assistant_write_proposal',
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
  await tx.query(`UPDATE ai.assistant_write_proposal SET state = $2, version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1`, [id, to]);
  await logEvent(tx, { proposalId: id, event: 'cancel', from: record.state, to });
  await writeAudit(tx, { action: 'ai.assistant.cancel', targetType: 'ai.assistant_write_proposal', targetId: id, detail: { hash: record.payloadHash } });
  return { proposal: toView((await loadOwned(tx, id)).row, now), changed: true };
}

// ---------------------------------------------------------------- approve

/** D-T3b-05: the actions whose approval needs a recent interactive login. The check itself (strict, `auth_time` required) is made by the API layer and passed in as `stepUpSatisfied`. */
export const STEP_UP_ACTIONS: ReadonlySet<ProposalAction> = new Set<ProposalAction>(['receipt.create']);

export interface ApproveInput {
  /** The hash the person saw. Compared with the stored hash; never a way to choose what is executed. */
  payloadHash: unknown;
  /** True only when the API layer verified a recent login with a present, numeric `auth_time` (strict). Required for the actions in STEP_UP_ACTIONS; anything but `true` refuses. */
  stepUpSatisfied: boolean;
  writesEnabled: boolean;
}
export type ApproveOutcome =
  | { status: 'approved' | 'already_approved'; proposal: ProposalView }
  /** The hash the person saw is not the stored one (or the stored row no longer matches its hash). Recorded as a security event; the proposal stays as it was. The caller answers PAYLOAD_CHANGED after commit. */
  | { status: 'refused'; code: 'PAYLOAD_CHANGED'; message: string; proposal: ProposalView };

/**
 * Approves the person's own proposal for the exact hash they saw (design 6). Re-checks identity, state, expiry, integrity and authorization now. Approving again with the same hash
 * changes nothing. Approval never extends the lifetime (D-T3b-03). A wrong hash is persisted as an `approve_refused` event and an audit row (OWASP 2.6) and returned, not thrown, so the
 * record survives the transaction; a counter that ends the proposal after N wrong hashes is NOT built (the number is an owner decision).
 */
export async function approveAssistantProposal(
  tx: Tx,
  caller: ProposalCaller,
  id: string,
  input: ApproveInput,
  now: number = Date.now(),
): Promise<ApproveOutcome> {
  assertWritesEnabled(input.writesEnabled);
  const { record, row } = await loadOwned(tx, id, true);
  const c = { tenantId: await tenantOf(tx), actorId: actorOf(tx), permissions: caller.permissions, branchScope: caller.branchScope, now };
  let verdict: { next: ProposalState; changed: boolean };
  try {
    verdict = checkApprove(record, c, input.payloadHash);
  } catch (e) {
    if (e instanceof DomainError && e.code === 'PAYLOAD_CHANGED') {
      await logEvent(tx, { proposalId: id, event: 'approve_refused', from: record.state, to: record.state, failureCode: 'PAYLOAD_CHANGED' });
      await writeAudit(tx, {
        action: 'ai.assistant.approve',
        targetType: 'ai.assistant_write_proposal',
        targetId: id,
        outcome: 'DENIED',
        detail: { reason: 'PAYLOAD_CHANGED' },
      });
      return { status: 'refused', code: 'PAYLOAD_CHANGED', message: e.message.replace(/^PAYLOAD_CHANGED: /, ''), proposal: toView(row, now) };
    }
    throw e;
  }
  if (!verdict.changed) return { status: 'already_approved', proposal: toView(row, now) };
  await assertAiSwitchedOn(tx, ASSISTANT_SWITCH_TOOL);
  if (STEP_UP_ACTIONS.has(record.action) && input.stepUpSatisfied !== true)
    throw fail('FRESH_AUTH_REQUIRED', 'please confirm it is you: sign in again to continue');
  await tx.query(
    `UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = to_timestamp($2::float8 / 1000), version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1 AND state = 'PENDING'`,
    [id, now],
  );
  await logEvent(tx, { proposalId: id, event: 'approve', from: 'PENDING', to: 'APPROVED' });
  await writeAudit(tx, {
    action: 'ai.assistant.approve',
    targetType: 'ai.assistant_write_proposal',
    targetId: id,
    detail: { hash: record.payloadHash, action: record.action },
  });
  return { status: 'approved', proposal: toView((await loadOwned(tx, id)).row, now) };
}

// ---------------------------------------------------------------- execute

export interface WritePort {
  /** Calls the owning module's own application function inside `tx` (the same transaction). `idempotencyKey` is derived from the proposal and never changes for it. */
  run(tx: Tx, payload: Record<string, unknown>, ctx: { proposalId: string; idempotencyKey: string }): Promise<{ ref: string }>;
  /** Reads the created record back inside `tx` and compares its key fields with the approved payload. */
  verify(tx: Tx, ref: string, payload: Record<string, unknown>): Promise<{ verified: true; record: unknown } | { verified: false; reason: string }>;
}
export type WritePorts = Readonly<Record<ProposalAction, WritePort>>;

export interface ExecuteInput {
  ports: WritePorts;
  writesEnabled: boolean;
  /** The chat receipt limit in force NOW (D-T3b-04). Absent or null refuses every receipt (fail closed). */
  chatReceiptLimit?: string | number | null;
}
export type ExecuteOutcome =
  | { status: 'executed'; replayed: boolean; proposal: ProposalView; result: { ref: string }; verification: { verified: true; record: unknown } }
  /** The owning function refused (or the read-back did not match). Recorded as FAILED with the code; nothing was written. The API layer answers with `code` after commit. */
  | { status: 'failed'; code: string; message: string; proposal: ProposalView };

/**
 * Executes an APPROVED proposal once (design 4.2 and 10). One transaction: lock the row, re-check everything with the permissions held NOW (`checkExecute`), run the owning function
 * in a savepoint, read the record back, and only then move to EXECUTED. A refusal by the owning function or a failed read-back rolls the savepoint back and records FAILED; any
 * other error propagates and rolls the whole transaction back, so the proposal stays APPROVED and the person may retry until it expires. A repeated call on an EXECUTED proposal
 * writes nothing and returns the stored result (verified again).
 */
export async function executeAssistantProposal(
  tx: Tx,
  caller: ProposalCaller,
  id: string,
  input: ExecuteInput,
  now: number = Date.now(),
): Promise<ExecuteOutcome> {
  assertWritesEnabled(input.writesEnabled);
  const { record, row } = await loadOwned(tx, id, true);
  const port = input.ports[record.action];
  if (!port) throw fail('AI_TOOL_UNKNOWN', `no port for ${String(record.action)}`);
  if (record.state === 'EXECUTED' && record.domainRef) {
    checkResultAccess(record, { tenantId: await tenantOf(tx), actorId: actorOf(tx), permissions: caller.permissions, branchScope: caller.branchScope, now });
    const v = await port.verify(tx, record.domainRef, record.payload);
    if (!v.verified) throw fail('PAYLOAD_CHANGED', 'the record no longer matches the approved proposal');
    return {
      status: 'executed',
      replayed: true,
      proposal: toView(row, now),
      result: { ref: record.domainRef },
      verification: { verified: true, record: v.record },
    };
  }
  checkExecute(record, { tenantId: await tenantOf(tx), actorId: actorOf(tx), permissions: caller.permissions, branchScope: caller.branchScope, now });
  // checked here, in the write's own transaction and before it: what is in force now, not when the proposal was made. A refusal leaves the proposal APPROVED and writes nothing.
  await assertAiSwitchedOn(tx, ASSISTANT_SWITCH_TOOL);
  assertWithinChatLimit(record.action, record.payload, input.chatReceiptLimit);
  await tx.query(`SAVEPOINT assistant_execute`);
  let ref: string;
  let created: unknown;
  try {
    ref = (await port.run(tx, record.payload, { proposalId: id, idempotencyKey: `assistant-proposal:${id}` })).ref;
    const v = await port.verify(tx, ref, record.payload);
    if (!v.verified) throw fail('PAYLOAD_CHANGED', `the record created does not match the approved proposal: ${v.reason}`);
    created = v.record;
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    await tx.query(`ROLLBACK TO SAVEPOINT assistant_execute`);
    await tx.query(
      `UPDATE ai.assistant_write_proposal SET state = 'FAILED', failure_code = $2, version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1 AND state = 'APPROVED'`,
      [id, e.code],
    );
    await logEvent(tx, { proposalId: id, event: 'execute_fail', from: 'APPROVED', to: 'FAILED', failureCode: e.code });
    await writeAudit(tx, {
      action: 'ai.assistant.execute',
      targetType: 'ai.assistant_write_proposal',
      targetId: id,
      outcome: 'FAILED',
      detail: { code: e.code, action: record.action, hash: record.payloadHash },
    });
    return { status: 'failed', code: e.code, message: e.message.replace(/^[A-Z_]+: /, ''), proposal: toView((await loadOwned(tx, id)).row, now) };
  }
  await tx.query(`RELEASE SAVEPOINT assistant_execute`);
  await tx.query(
    `UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = to_timestamp($3::float8 / 1000), domain_ref = $2, version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1 AND state = 'APPROVED'`,
    [id, ref, now],
  );
  await logEvent(tx, { proposalId: id, event: 'execute_ok', from: 'APPROVED', to: 'EXECUTED' });
  await writeAudit(tx, {
    action: 'ai.assistant.execute',
    targetType: 'ai.assistant_write_proposal',
    targetId: id,
    detail: { action: record.action, ref, hash: record.payloadHash },
  });
  return {
    status: 'executed',
    replayed: false,
    proposal: toView((await loadOwned(tx, id)).row, now),
    result: { ref },
    verification: { verified: true, record: created },
  };
}

/**
 * E4: a stored answer (the same Idempotency-Key) is returned without running executeAssistantProposal, so the API asks this first, every time: the proposal is the person's own AND they
 * still hold what it needs.
 */
export async function assertMayReadProposalResult(tx: Tx, caller: ProposalCaller, id: string, now: number = Date.now()): Promise<void> {
  const { record } = await loadOwned(tx, id);
  checkResultAccess(record, { tenantId: await tenantOf(tx), actorId: actorOf(tx), permissions: caller.permissions, branchScope: caller.branchScope, now });
}

// ---------------------------------------------------------------- expiry sweep

/** What one sweep did: how many proposals it closed, and which ones it could not (never hidden: the caller must treat a non-empty `failed` as a failed run). */
export interface SweepResult {
  expired: number;
  failed: Array<{ id: string; code: string }>;
}

/**
 * Closes open proposals whose time has passed, one transaction per tenant (RLS limits it to the tenant of `tx`). Rows another transaction is using are skipped (`SKIP LOCKED`) and are
 * picked up by the next run. It only moves PENDING or APPROVED to EXPIRED (the state machine allows it), writes one event per row, and deletes nothing. It is NOT scheduled anywhere yet:
 * wiring it into the job runner is a separate step. Safety does not depend on it, because approve, execute, get and the next propose all treat a time-expired proposal as EXPIRED.
 *
 * Each proposal runs in its own savepoint (N5): if the database refuses one (a constraint, a trigger, a duplicate), that proposal's update and event are rolled back TOGETHER, the refusal is
 * returned in `failed` with its code (never swallowed, never turned into success), and the other proposals still expire. A broken connection is not a per-row failure: it throws.
 */
export async function expireStaleAssistantProposals(tx: Tx, now: number = Date.now(), limit = 500): Promise<SweepResult> {
  await bindService(tx, 'sweep');
  const want = Math.max(1, Math.min(limit, 5000));
  const result: SweepResult = { expired: 0, failed: [] };
  // M4: `limit` counts proposals EXPIRED, not rows looked at. A proposal the database refuses (a poisoned row) is reported in `failed` and the scan moves past it (keyset cursor on
  // expires_at, id), so a few bad rows can never use up the whole run and starve the valid ones behind them. The scan is bounded: at most `want + MAX_SKIPPED` rows are examined per run.
  const MAX_SKIPPED = 500;
  let cursorAt: string | null = null;
  let cursorId: string | null = null;
  for (;;) {
    const room = want - result.expired;
    if (room <= 0 || result.failed.length >= MAX_SKIPPED) break;
    const rows: Array<Row & { expires_at_text: string }> = (
      await tx.query<Row & { expires_at_text: string }>(
        `SELECT ${COLS}, expires_at::text AS expires_at_text FROM ai.assistant_write_proposal
          WHERE tenant_id = shared.current_tenant() AND state IN ${OPEN} AND expires_at <= to_timestamp($1::float8 / 1000) AND expires_at <= now()
            AND ($3::timestamptz IS NULL OR (expires_at, id) > ($3::timestamptz, $4::uuid))
          ORDER BY expires_at, id LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [now, room, cursorAt, cursorId],
      )
    ).rows;
    if (rows.length === 0) break;
    for (const o of rows) {
      cursorAt = o.expires_at_text;
      cursorId = o.id;
      const to = nextState(o.state, 'expire');
      await tx.query(`SAVEPOINT assistant_sweep_row`);
      try {
        const u = await tx.query(
          `UPDATE ai.assistant_write_proposal SET state = $2, version = version + 1 WHERE tenant_id = shared.current_tenant() AND id = $1 AND state IN ${OPEN}`,
          [o.id, to],
        );
        if ((u.rowCount ?? 0) !== 1) throw fail('INVALID_TRANSITION', 'the proposal is no longer open');
        await logEvent(tx, { proposalId: o.id, event: 'expire', from: o.state, to, service: true });
        await tx.query(`RELEASE SAVEPOINT assistant_sweep_row`);
        result.expired += 1;
      } catch (e) {
        await tx.query(`ROLLBACK TO SAVEPOINT assistant_sweep_row`);
        await tx.query(`RELEASE SAVEPOINT assistant_sweep_row`);
        result.failed.push({ id: o.id, code: (e as { code?: string }).code ?? 'UNKNOWN' });
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------- redaction (D-T3b-08)

/**
 * Redacts ONE closed proposal in the one way the database allows: the personal keys leave the payload (nothing replaces them), the display is emptied, `redacted_at` is the database time,
 * the version steps by one. It writes no log row and copies nothing. It returns false when there is nothing to do (not closed, or already redacted); doing it twice is safe. WHICH proposals
 * to redact and WHEN (the retention period) is NOT decided here: that is SI-04 and the retention job, which does not exist yet; this function is only the safe way to do it once it does.
 */
export async function redactClosedAssistantProposal(tx: Tx, id: string): Promise<boolean> {
  if (!UUID_RE.test(id)) throw notFound();
  await bindService(tx, 'retention');
  const r = await tx.query(
    `UPDATE ai.assistant_write_proposal
        SET payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}'::jsonb, redacted_at = now(), version = version + 1
      WHERE tenant_id = shared.current_tenant() AND id = $1 AND redacted_at IS NULL AND state IN ${CLOSED}`,
    [id],
  );
  return (r.rowCount ?? 0) === 1;
}
