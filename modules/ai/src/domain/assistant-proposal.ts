// WP-T3b-B1: the pure domain of server-side approval for assistant-originated business writes. No database, no clock, no secret: everything is passed in.
// Design: docs/assistant/WP-T3B_SERVER_SIDE_APPROVAL_DESIGN.md (sections 5.3, 6, 11). Decisions used (docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md):
//   D-T3b-01 the tool permission plus `ai.assistant.use`; D-T3b-03 one 10-minute lifetime; D-T3b-04 a receipt above an owner-set limit is refused in chat and the branch must be named
//   (the limit is an INPUT: its amount is not decided and no number is kept here); D-T3b-06 approve and execute are two separate steps.
// Not decided, so not here: step-up (D-T3b-05), the customer rules beyond the four fields (D-T3b-07), retention, who may read, the new error codes (D-T3b-11).
// Error codes are EXISTING ones only (apps/api/src/http.ts status map).
import { DomainError, UUID_RE } from '#kernel';
import { MAX_TTL_MS, payloadHash } from './approval.ts';
import type { RiskTier } from './risk.ts';

export type ProposalState = 'PENDING' | 'APPROVED' | 'EXECUTED' | 'FAILED' | 'REJECTED' | 'SUPERSEDED' | 'EXPIRED';
export const PROPOSAL_STATES: readonly ProposalState[] = ['PENDING', 'APPROVED', 'EXECUTED', 'FAILED', 'REJECTED', 'SUPERSEDED', 'EXPIRED'];
export const TERMINAL_STATES: ReadonlySet<ProposalState> = new Set<ProposalState>(['EXECUTED', 'FAILED', 'REJECTED', 'SUPERSEDED', 'EXPIRED']);
export const isTerminal = (s: ProposalState): boolean => TERMINAL_STATES.has(s);

export type ProposalAction = 'receipt.create' | 'customer.create';
export type ProposalOrigin = 'model' | 'typed';

/** D-T3b-03: one lifetime from the creation of the proposal, covering approve and execute. Never above the approval token's own cap. */
export const PROPOSAL_TTL_MS = 10 * 60_000;
if (PROPOSAL_TTL_MS > MAX_TTL_MS) throw new Error('proposal lifetime may not exceed the approval cap');

/** D-T3b-01: the permission that lets a person use the assistant, in addition to the permission of the tool itself. */
export const CHAT_PERMISSION = 'ai.assistant.use';
export const TOOL_PERMISSION: Readonly<Record<ProposalAction, string>> = { 'receipt.create': 'receipt.create', 'customer.create': 'customer.create' };
/** The risk tier of each write (`apps/api/src/assistant-catalogue.ts`: record_payment T3; add_customer has no tier decided, so null). */
export const TIER_OF: Readonly<Record<ProposalAction, RiskTier | null>> = { 'receipt.create': 'T3', 'customer.create': null };
export const RECEIPT_MAX = '100000000.00'; // the same bound the browser tool uses today (`assistant-tools.js`, record_payment)

const bad = (m: string): DomainError => new DomainError('AI_ARGS_INVALID', m);
const denied = (m: string): DomainError => new DomainError('AI_TOOL_DENIED', m);

// ---------------------------------------------------------------- payloads

type Obj = Record<string, unknown>;
function closed(raw: unknown, allowed: readonly string[]): Obj {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw bad('the arguments must be an object');
  const o = raw as Obj;
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw bad(`${k}: is not an allowed field`);
  return o;
}
function text(o: Obj, k: string, min: number, max: number, required: boolean): string | undefined {
  const v = o[k];
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${k}: is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw bad(`${k}: must be text`);
  const t = v.trim();
  if (t.length < min || t.length > max) throw bad(`${k}: must be ${min} to ${max} characters`);
  return t;
}
function uuid(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw bad(`${k}: must be an id`);
  return v.toLowerCase();
}
/** Money as an exact two-decimal string, so 500, 500.0 and "500.00" give one payload and one hash. More than two decimals, zero, negative or above the bound is refused. */
export function normaliseAmount(v: unknown): string {
  let s: string;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw bad('amount: must be a number');
    s = String(v);
  } else if (typeof v === 'string') s = v.trim();
  else throw bad('amount: must be a number');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) throw bad('amount: must be a positive amount with at most two decimals');
  const [w = '0', f = ''] = s.split('.');
  const cents = BigInt(w) * 100n + BigInt(f.padEnd(2, '0'));
  if (cents <= 0n) throw bad('amount: must be more than 0');
  if (cents > 10_000_000_000n) throw bad(`amount: must not be more than ${RECEIPT_MAX}`);
  return `${w.replace(/^0+(?=\d)/, '')}.${f.padEnd(2, '0')}`;
}
const centsOf = (amount: string): bigint => BigInt(amount.replace('.', ''));

function isoDate(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad(`${k}: must be a date (YYYY-MM-DD)`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad(`${k}: is not a real date`);
  return v;
}

/** The canonical, validated arguments the owning function will receive. Unknown fields are refused (the contract says closed schema). Optional fields that are empty are left out. */
export function normalisePayload(action: ProposalAction, raw: unknown): Obj {
  if (action === 'receipt.create') {
    const o = closed(raw, ['customerId', 'branchId', 'modeCode', 'amount', 'receiptDate', 'reference']);
    const mode = text(o, 'modeCode', 2, 20, true) as string;
    if (!/^[A-Z][A-Z0-9_]*$/.test(mode)) throw bad('modeCode: must be a payment mode code such as CASH');
    const reference = text(o, 'reference', 1, 60, false);
    return {
      customerId: uuid(o, 'customerId'),
      branchId: uuid(o, 'branchId'), // D-T3b-04: the branch is always named; there is no automatic first branch
      modeCode: mode,
      amount: normaliseAmount(o.amount),
      receiptDate: isoDate(o, 'receiptDate'),
      ...(reference ? { reference } : {}),
    };
  }
  if (action === 'customer.create') {
    // D-T3b-07 is not decided; these are the four fields the assistant tool sends today. Consents, category, credit term and duplicate overrides are not accepted.
    const o = closed(raw, ['name', 'mobile', 'village', 'gstin']);
    const mobile = text(o, 'mobile', 10, 10, true) as string;
    if (!/^[6-9]\d{9}$/.test(mobile)) throw bad('mobile: must be 10 digits starting 6 to 9');
    const gstin = text(o, 'gstin', 15, 15, false)?.toUpperCase();
    if (gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) throw bad('gstin: is not a valid GSTIN');
    const village = text(o, 'village', 1, 80, false);
    return { name: text(o, 'name', 1, 120, true) as string, mobile, ...(village ? { village } : {}), ...(gstin ? { gstin } : {}) };
  }
  throw bad(`${String(action)}: is not an assistant write`);
}

/** D-T3b-04: a receipt above the owner-set limit is refused in chat. An unset limit refuses every receipt (fail closed). `limit` is an amount string or number; its value is the owner's. */
export function assertWithinChatLimit(action: ProposalAction, payload: Obj, limit: string | number | null | undefined): void {
  if (action !== 'receipt.create') return;
  if (limit === null || limit === undefined) throw denied('the limit for payments by chat is not set; record this payment on the Receipts screen');
  if (centsOf(payload.amount as string) > centsOf(normaliseAmount(limit)))
    throw denied('this payment is above the limit for chat; record it on the Receipts screen');
}

/** The person's branch scope as the server resolves it: an empty scope means every branch (as `packages/authz`), otherwise the branch must be in it. */
export function assertBranchInScope(branchId: string | null, scope: readonly string[]): void {
  if (branchId && scope.length > 0 && !scope.includes(branchId)) throw new DomainError('FORBIDDEN', 'the branch is outside your scope');
}
export function assertMayUse(action: ProposalAction, held: readonly string[]): void {
  for (const p of [CHAT_PERMISSION, TOOL_PERMISSION[action]]) if (!held.includes(p)) throw denied(`needs the permission ${p}`);
}

// ---------------------------------------------------------------- creating a proposal

export interface ProposalInput {
  tenantId: string;
  actorId: string;
  origin: ProposalOrigin;
  action: ProposalAction;
  payload: unknown;
  toolVersion: number;
  policyVersion: string;
  /** What the server resolved for this person now. */
  permissions: readonly string[];
  branchScope: readonly string[];
  /** The owner's limit for a chat receipt; its amount is not decided (D-T3b-04). */
  chatReceiptLimit: string | number | null | undefined;
  now: number;
}
/** What is stored at creation and never changes afterwards (design 5.3). */
export interface ProposalSnapshot {
  tenantId: string;
  actorId: string;
  origin: ProposalOrigin;
  action: ProposalAction;
  targetRef: string | null;
  branchId: string | null;
  payload: Obj;
  payloadHash: string;
  tier: RiskTier | null;
  toolVersion: number;
  policyVersion: string;
  createdAt: number;
  expiresAt: number;
}

/** Validates and freezes a proposal. The origin is stored for audit and never used in a decision: a typed command and a model request with the same arguments give the same payload and hash. */
export function buildProposal(i: ProposalInput): ProposalSnapshot {
  assertMayUse(i.action, i.permissions);
  const payload = normalisePayload(i.action, i.payload);
  const branchId = typeof payload.branchId === 'string' ? payload.branchId : null;
  assertBranchInScope(branchId, i.branchScope);
  assertWithinChatLimit(i.action, payload, i.chatReceiptLimit);
  return {
    tenantId: i.tenantId,
    actorId: i.actorId,
    origin: i.origin,
    action: i.action,
    targetRef: i.action === 'receipt.create' ? (payload.customerId as string) : null,
    branchId,
    payload,
    payloadHash: payloadHash(payload),
    tier: TIER_OF[i.action],
    toolVersion: i.toolVersion,
    policyVersion: i.policyVersion,
    createdAt: i.now,
    expiresAt: i.now + PROPOSAL_TTL_MS,
  };
}

// ---------------------------------------------------------------- the state machine

export type ProposalEvent = 'approve' | 'cancel' | 'supersede' | 'expire' | 'execute_ok' | 'execute_fail';
const TRANSITIONS: Readonly<Record<ProposalState, Readonly<Partial<Record<ProposalEvent, ProposalState>>>>> = {
  PENDING: { approve: 'APPROVED', cancel: 'REJECTED', supersede: 'SUPERSEDED', expire: 'EXPIRED' },
  APPROVED: { cancel: 'REJECTED', supersede: 'SUPERSEDED', expire: 'EXPIRED', execute_ok: 'EXECUTED', execute_fail: 'FAILED' },
  EXECUTED: {},
  FAILED: {},
  REJECTED: {},
  SUPERSEDED: {},
  EXPIRED: {},
};
/** The only way a state changes. A terminal state never changes; the error carries the state so a client can tell "already executed" from "expired". */
export function nextState(state: ProposalState, event: ProposalEvent): ProposalState {
  const to = TRANSITIONS[state][event];
  if (!to) throw new DomainError('INVALID_TRANSITION', `a ${state.toLowerCase()} proposal cannot ${event.replace('_', ' ')}`, { state, proposalState: state });
  return to;
}

export interface ProposalRecord extends ProposalSnapshot {
  id: string;
  state: ProposalState;
  approvedAt: number | null;
  executedAt: number | null;
  domainRef: string | null;
  failureCode: string | null;
  version: number;
}
/** A proposal left open past its time is EXPIRED whatever its stored state says (checked on every read; a job also writes it). */
export function effectiveState(r: Pick<ProposalRecord, 'state' | 'expiresAt'>, now: number): ProposalState {
  return !isTerminal(r.state) && now >= r.expiresAt ? 'EXPIRED' : r.state;
}

export interface Caller {
  tenantId: string;
  actorId: string;
  permissions: readonly string[];
  branchScope: readonly string[];
  now: number;
}
const sameActor = (r: ProposalRecord, c: Caller): void => {
  if (r.tenantId !== c.tenantId) throw new DomainError('AI_APPROVAL_INVALID', 'the proposal belongs to another tenant');
  if (r.actorId !== c.actorId) throw new DomainError('AI_APPROVAL_INVALID', 'only the person who made the proposal may use it');
};
/** The stored snapshot must still hash to the stored hash (a changed row is refused). */
export function assertIntegrity(r: ProposalRecord): void {
  if (payloadHash(r.payload) !== r.payloadHash) throw new DomainError('PAYLOAD_CHANGED', 'the proposal was changed after it was made');
}
/** Authorization now, not as it was at proposal time (design 4.2 item 5). */
const authorizedNow = (r: ProposalRecord, c: Caller): void => {
  assertMayUse(r.action, c.permissions);
  assertBranchInScope(r.branchId, c.branchScope);
};

/**
 * Approve (design 6). Checks, in order: tenant and actor, state and time, the hash the person saw, integrity, authorization now. Approving an already APPROVED proposal with the
 * same hash changes nothing (`changed: false`). Step-up (D-T3b-05) is decided outside this function and is not yet decided.
 */
export function checkApprove(r: ProposalRecord, c: Caller, seenHash: unknown): { next: ProposalState; changed: boolean } {
  sameActor(r, c);
  const state = effectiveState(r, c.now);
  if (state !== 'PENDING' && state !== 'APPROVED')
    throw new DomainError('INVALID_TRANSITION', `a ${state.toLowerCase()} proposal cannot be approved`, { state, proposalState: state });
  if (typeof seenHash !== 'string' || seenHash !== r.payloadHash) throw new DomainError('PAYLOAD_CHANGED', 'what you approved is not what was proposed');
  assertIntegrity(r);
  authorizedNow(r, c);
  return state === 'APPROVED' ? { next: 'APPROVED', changed: false } : { next: nextState('PENDING', 'approve'), changed: true };
}
/** Execute (design 4.2): only an APPROVED, unexpired proposal of this person, whole, with the permissions still held. The single enforcement point before any write. */
export function checkExecute(r: ProposalRecord, c: Caller): void {
  sameActor(r, c);
  const state = effectiveState(r, c.now);
  if (state !== 'APPROVED')
    throw new DomainError('INVALID_TRANSITION', `a ${state.toLowerCase()} proposal cannot be executed`, { state, proposalState: state });
  assertIntegrity(r);
  authorizedNow(r, c);
}
/** Reading the stored result of a proposal again (E4): being the same person is not enough; the permissions and the branch scope must still be held now. */
export function checkResultAccess(r: ProposalRecord, c: Caller): void {
  sameActor(r, c);
  authorizedNow(r, c);
}
/** Cancel: only the person's own, only while open. */
export function checkCancel(r: ProposalRecord, c: Caller): ProposalState {
  sameActor(r, c);
  return nextState(effectiveState(r, c.now), 'cancel');
}
