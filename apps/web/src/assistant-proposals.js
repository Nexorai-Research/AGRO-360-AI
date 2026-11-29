// WP-T3b C2: the browser's client for the server's proposal, approval and execution of assistant business writes (apps/api/src/ai-assistant-writes.controller.ts).
// NOT WIRED: nothing in the web app imports this file yet; the assistant's current write paths are unchanged (wiring is C3 and C4).
//
// What it does and does not do:
//  - It calls the five endpoints through api() (api.js), so sign-in, token refresh and the "sign in again" prompt are the app's usual ones. It never sees, keeps or stores a token.
//  - It holds NO state. A proposal is approved or executed only when the server says so; nothing here can mark it.
//  - Every answer is checked before it is believed. HTTP 200 alone is never success: execute succeeds only with `verification.verified === true` for the record named in `result.ref`.
//  - It sends only the fields the server accepts. Who the person is, their franchise, permissions and the receipt date are the server's, and are refused here too.
//  - It logs nothing and puts no request data into its errors.
//  - It never retries by itself. Each mutating call takes the caller's Idempotency-Key, so a retry of the same step repeats the same request with the same key.
//  - approve() takes the hash of what the person saw and nothing else. Words such as "yes", "haan" or "ok" are not a hash; only the confirm control may lead the caller to call it.
import { api, ApiError } from './api.js';

/**
 * @typedef {'customer.create'|'receipt.create'} ProposalAction
 * @typedef {'model'|'typed'} ProposalOrigin
 * @typedef {'PENDING'|'APPROVED'|'EXECUTED'|'FAILED'|'REJECTED'|'SUPERSEDED'|'EXPIRED'} ProposalState
 * @typedef {{name: string, mobile: string, village?: string, gstin?: string}} CustomerArguments
 * @typedef {{customerId: string, branchId: string, modeCode: string, amount: number|string, reference?: string}} ReceiptArguments
 * @typedef {ReadonlyArray<readonly [string, string]>} DisplayRows  rows built by the server; render them as text only
 * @typedef {{proposalId: string, display: DisplayRows, payloadHash: string, expiresAt: string, tier: string|null, stepUp: {required: boolean, satisfied: boolean}, correlationId: string}} Proposed
 * @typedef {{id: string, action: ProposalAction, state: ProposalState, display: DisplayRows, payloadHash: string, tier: string|null, branchId: string|null, createdAt: string, expiresAt: string,
 *   approvedAt: string|null, executedAt: string|null, domainRef: string|null, failureCode: string|null, redacted: boolean, correlationId: string}} ProposalView
 * @typedef {{approvalId: string, expiresAt: string, correlationId: string}} Approved   approval only: nothing has been written yet
 * @typedef {{ref: string, record: Readonly<Record<string, unknown>>, correlationId: string}} Executed   the record holds personal data: do not log it
 * @typedef {{state: 'REJECTED', correlationId: string}} Cancelled
 */

export const PROPOSAL_ACTIONS = Object.freeze(['customer.create', 'receipt.create']);
export const PROPOSAL_ORIGINS = Object.freeze(['model', 'typed']);
export const PROPOSAL_STATES = Object.freeze(['PENDING', 'APPROVED', 'EXECUTED', 'FAILED', 'REJECTED', 'SUPERSEDED', 'EXPIRED']);
const ARGUMENTS = Object.freeze({
  'customer.create': ['name', 'mobile', 'village', 'gstin'],
  'receipt.create': ['customerId', 'branchId', 'modeCode', 'amount', 'reference'],
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{16,128}$/; // apps/api/src/idempotency.ts
const CORRELATION_ID = /^[A-Za-z0-9._-]{8,64}$/; // packages/observability: any other value is replaced by the server

/**
 * Every failure of this client.
 * - `kind`: 'input' (refused here, nothing sent), 'signed-out' (401), 'forbidden' (403), 'not-found' (404), 'conflict' (409), 'invalid' (400 or 422), 'rate-limit' (429),
 *   'server' (5xx), 'network' (no answer), 'malformed' (an answer that cannot be believed), 'refused' (any other status).
 * - `outcome`: 'not-done' means this call changed nothing. 'unknown' means it may have: read the proposal with get() before saying anything about it or trying something new.
 * `code`, `detail`, `fields` and `correlationId` are the server's public problem fields.
 * `state` is present only when the server sent one of the known states with an INVALID_TRANSITION; get() stays the way to settle what happened.
 */
export class ProposalError extends Error {
  constructor({ operation, kind, code, status = 0, detail = '', fields = [], correlationId = null, outcome, state }) {
    super(detail || code);
    this.name = 'ProposalError';
    Object.assign(this, { operation, kind, code, status, detail, fields, correlationId, outcome });
    if (state) this.state = state;
  }
}

const KIND_OF_STATUS = { 400: 'invalid', 401: 'signed-out', 403: 'forbidden', 404: 'not-found', 409: 'conflict', 422: 'invalid', 429: 'rate-limit' };

/**
 * May this failed call have changed something? For execute: ALWAYS possibly, whatever the code, because a proposal executed earlier can answer a later call with an error
 * (the switch turned off since, or the record changed since). For the others a plain refusal changed nothing, except where the answer itself says the state is not what the caller thinks.
 */
function outcomeOf(operation, status, code) {
  if (operation === 'get') return 'not-done';
  if (operation === 'execute') return 'unknown';
  if (!status || status >= 500) return 'unknown';
  if (code === 'IDEMPOTENCY_IN_PROGRESS' || code === 'IDEMPOTENCY_CONFLICT' || code === 'INVALID_TRANSITION') return 'unknown';
  return 'not-done';
}

function failure(operation, e, correlationId) {
  if (e instanceof ApiError) {
    const b = e.body ?? {};
    const code = typeof b.title === 'string' && /^[A-Z][A-Z0-9_]*$/.test(b.title) ? b.title : `HTTP_${e.status}`;
    return new ProposalError({
      operation,
      kind: e.status >= 500 ? 'server' : (KIND_OF_STATUS[e.status] ?? 'refused'),
      code,
      status: e.status,
      detail: typeof b.detail === 'string' ? b.detail : '',
      fields: e.fields.filter((f) => typeof f?.field === 'string' && typeof f?.message === 'string').map((f) => ({ field: f.field, message: f.message })),
      correlationId: typeof b.correlationId === 'string' ? b.correlationId : correlationId,
      outcome: outcomeOf(operation, e.status, code),
      // never invented: kept only when the server names a known state with a refused transition
      state: code === 'INVALID_TRANSITION' && PROPOSAL_STATES.includes(b.state) ? b.state : undefined,
    });
  }
  // fetch itself failed (offline, refused, CORS): the request may or may not have arrived. The original message is not carried over.
  return new ProposalError({
    operation,
    kind: 'network',
    code: 'NETWORK',
    detail: 'The server could not be reached.',
    correlationId,
    outcome: outcomeOf(operation, 0, 'NETWORK'),
  });
}

const badInput = (operation, detail) => new ProposalError({ operation, kind: 'input', code: 'CLIENT_INPUT', detail, outcome: 'not-done' });

// ---- checking what the server answered
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.length > 0;
const isTime = (v) => isText(v) && !Number.isNaN(Date.parse(v));
const orNull = (check) => (v) => v === null || check(v);
const isTier = orNull((v) => ['T0', 'T1', 'T2', 'T3'].includes(v));
const isRows = (v) => Array.isArray(v) && v.every((r) => Array.isArray(r) && r.length === 2 && typeof r[0] === 'string' && typeof r[1] === 'string');
const copyRows = (rows) => Object.freeze(rows.map((r) => Object.freeze([r[0], r[1]])));

/** Throws 'malformed' unless `ok`. For a call that may change something, an unreadable answer leaves the outcome unknown. */
function expect(operation, ok, what, correlationId) {
  if (ok) return;
  throw new ProposalError({
    operation,
    kind: 'malformed',
    code: 'MALFORMED_RESPONSE',
    detail: `The server's answer could not be read (${what}).`,
    correlationId,
    outcome: operation === 'get' ? 'not-done' : 'unknown',
  });
}

function checkId(operation, id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw badInput(operation, 'proposalId must be an id');
}
function checkKey(operation, key) {
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY.test(key)) throw badInput(operation, 'an Idempotency-Key of 16 to 128 safe characters is required');
}

/** One key per mutating step of one proposal. Make them once and reuse them for every retry of that step. */
export function newProposalKeys() {
  return Object.freeze({ propose: crypto.randomUUID(), approve: crypto.randomUUID(), execute: crypto.randomUUID() });
}

/**
 * @param {{request?: typeof api}} [deps]  `request` has the signature of api(); the default is the app's own.
 */
export function createProposalClient({ request = api } = {}) {
  /** One HTTP call with a correlation id (the caller's, or a new one); every failure becomes a ProposalError. */
  async function call(operation, method, path, { body, idempotencyKey, correlationId }) {
    const id = correlationId ?? crypto.randomUUID();
    if (!CORRELATION_ID.test(id)) throw badInput(operation, 'correlationId must be 8 to 64 safe characters');
    const headers = { 'X-Correlation-Id': id };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let data;
    try {
      data = await request(method, path, { body, headers });
    } catch (e) {
      throw failure(operation, e, id);
    }
    expect(operation, isObject(data), 'no object', id);
    return { data, correlationId: id };
  }

  return Object.freeze({
    /**
     * POST /assistant/proposals. Creates a PENDING proposal; writes no business record.
     * @param {{action: ProposalAction, origin: ProposalOrigin, args: CustomerArguments|ReceiptArguments, idempotencyKey: string, correlationId?: string}} input
     * @returns {Promise<Proposed>}
     */
    async propose({ action, origin, args, idempotencyKey, correlationId } = {}) {
      const op = 'propose';
      if (!PROPOSAL_ACTIONS.includes(action)) throw badInput(op, 'action is not an assistant write');
      if (!PROPOSAL_ORIGINS.includes(origin)) throw badInput(op, 'origin must be model or typed');
      if (!isObject(args)) throw badInput(op, 'args must be an object');
      const extra = Object.keys(args).filter((k) => !ARGUMENTS[action].includes(k));
      if (extra.length) throw badInput(op, `not an accepted argument: ${extra.join(', ')}`);
      checkKey(op, idempotencyKey);
      const sent = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== null && v !== ''));
      const r = await call(op, 'POST', '/assistant/proposals', { body: { action, origin, arguments: sent }, idempotencyKey, correlationId });
      const d = r.data;
      const c = r.correlationId;
      expect(op, typeof d.proposalId === 'string' && UUID.test(d.proposalId), 'proposalId', c);
      expect(op, isRows(d.display) && d.display.length > 0, 'display', c);
      expect(op, typeof d.payloadHash === 'string' && HASH.test(d.payloadHash), 'payloadHash', c);
      expect(op, isTime(d.expiresAt), 'expiresAt', c);
      expect(op, isTier(d.tier), 'tier', c);
      expect(op, isObject(d.stepUp) && typeof d.stepUp.required === 'boolean' && typeof d.stepUp.satisfied === 'boolean', 'stepUp', c);
      return Object.freeze({
        proposalId: d.proposalId,
        display: copyRows(d.display),
        payloadHash: d.payloadHash,
        expiresAt: d.expiresAt,
        tier: d.tier,
        stepUp: Object.freeze({ required: d.stepUp.required, satisfied: d.stepUp.satisfied }),
        correlationId: c,
      });
    },

    /**
     * GET /assistant/proposals/:id. The server's state of the person's own proposal; the way to settle an unknown outcome.
     * @returns {Promise<ProposalView>}
     */
    async get(proposalId, { correlationId } = {}) {
      const op = 'get';
      checkId(op, proposalId);
      const { data: d, correlationId: c } = await call(op, 'GET', `/assistant/proposals/${proposalId}`, { correlationId });
      expect(op, d.id === proposalId, 'id', c);
      expect(op, PROPOSAL_ACTIONS.includes(d.action), 'action', c);
      expect(op, PROPOSAL_STATES.includes(d.state), 'state', c);
      expect(op, isRows(d.display), 'display', c);
      expect(op, typeof d.payloadHash === 'string' && HASH.test(d.payloadHash), 'payloadHash', c);
      expect(op, isTier(d.tier), 'tier', c);
      expect(op, orNull(isText)(d.branchId), 'branchId', c);
      expect(op, isTime(d.createdAt) && isTime(d.expiresAt), 'times', c);
      expect(op, orNull(isTime)(d.approvedAt) && orNull(isTime)(d.executedAt), 'approval or execution time', c);
      expect(op, orNull(isText)(d.domainRef) && orNull(isText)(d.failureCode), 'outcome fields', c);
      expect(op, typeof d.redacted === 'boolean', 'redacted', c);
      // an EXECUTED answer without its record and time is not believed
      expect(op, d.state !== 'EXECUTED' || (isText(d.domainRef) && isTime(d.executedAt)), 'EXECUTED without a record', c);
      return Object.freeze({
        id: d.id,
        action: d.action,
        state: d.state,
        display: copyRows(d.display),
        payloadHash: d.payloadHash,
        tier: d.tier,
        branchId: d.branchId,
        createdAt: d.createdAt,
        expiresAt: d.expiresAt,
        approvedAt: d.approvedAt,
        executedAt: d.executedAt,
        domainRef: d.domainRef,
        failureCode: d.failureCode,
        redacted: d.redacted,
        correlationId: c,
      });
    },

    /**
     * POST /assistant/proposals/:id/approval. Call only from the confirm control's own activation, with the hash of the proposal whose rows were shown. Writes no business record.
     * @param {string} proposalId
     * @param {{payloadHash: string, idempotencyKey: string, correlationId?: string}} input
     * @returns {Promise<Approved>}
     */
    async approve(proposalId, { payloadHash, idempotencyKey, correlationId } = {}) {
      const op = 'approve';
      checkId(op, proposalId);
      if (typeof payloadHash !== 'string' || !HASH.test(payloadHash)) throw badInput(op, 'payloadHash must be the hash of the proposal that was shown');
      checkKey(op, idempotencyKey);
      const { data: d, correlationId: c } = await call(op, 'POST', `/assistant/proposals/${proposalId}/approval`, {
        body: { confirmation: { payloadHash } },
        idempotencyKey,
        correlationId,
      });
      expect(op, d.approvalId === proposalId, 'approvalId', c);
      expect(op, isTime(d.expiresAt), 'expiresAt', c);
      return Object.freeze({ approvalId: d.approvalId, expiresAt: d.expiresAt, correlationId: c });
    },

    /**
     * POST /assistant/proposals/:id/execute. Resolves ONLY for a write the server performed and read back. Any rejection has outcome 'unknown': read get() before reporting.
     * @param {string} proposalId
     * @param {{idempotencyKey: string, correlationId?: string}} input
     * @returns {Promise<Executed>}
     */
    async execute(proposalId, { idempotencyKey, correlationId } = {}) {
      const op = 'execute';
      checkId(op, proposalId);
      checkKey(op, idempotencyKey);
      const { data: d, correlationId: c } = await call(op, 'POST', `/assistant/proposals/${proposalId}/execute`, { body: {}, idempotencyKey, correlationId });
      expect(op, isObject(d.result) && isText(d.result.ref), 'result', c);
      expect(op, isObject(d.verification) && d.verification.verified === true, 'not verified', c);
      expect(op, isObject(d.verification.record) && d.verification.record.id === d.result.ref, 'the verified record is not the one written', c);
      return Object.freeze({ ref: d.result.ref, record: Object.freeze({ ...d.verification.record }), correlationId: c });
    },

    /**
     * POST /assistant/proposals/:id/cancel. Resolves only when the server says the proposal is REJECTED (repeating it is harmless).
     * @returns {Promise<Cancelled>}
     */
    async cancel(proposalId, { correlationId } = {}) {
      const op = 'cancel';
      checkId(op, proposalId);
      const { data: d, correlationId: c } = await call(op, 'POST', `/assistant/proposals/${proposalId}/cancel`, { body: {}, correlationId });
      expect(op, d.state === 'REJECTED', 'state', c);
      return Object.freeze({ state: 'REJECTED', correlationId: c });
    },
  });
}
