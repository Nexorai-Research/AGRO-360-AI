import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { MAX_TTL_MS, payloadHash } from '../../modules/ai/src/domain/approval.ts';
import {
  CHAT_PERMISSION,
  PROPOSAL_STATES,
  PROPOSAL_TTL_MS,
  TERMINAL_STATES,
  assertWithinChatLimit,
  buildProposal,
  checkApprove,
  checkCancel,
  checkExecute,
  effectiveState,
  nextState,
  normaliseAmount,
  normalisePayload,
  type Caller,
  type ProposalEvent,
  type ProposalInput,
  type ProposalRecord,
  type ProposalState,
} from '../../modules/ai/src/domain/assistant-proposal.ts';

// WP-T3b-B1: the pure domain of server-side approval (no database). Decisions: docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md.

const T = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const CUST = '44444444-4444-4444-8444-444444444444';
const BR1 = '55555555-5555-4555-8555-555555555555';
const BR2 = '66666666-6666-4666-8666-666666666666';
const NOW = 1_800_000_000_000;

const receiptArgs = { customerId: CUST, branchId: BR1, modeCode: 'CASH', amount: 500, receiptDate: '2026-11-20' };
const input = (o: Partial<ProposalInput> = {}): ProposalInput => ({
  tenantId: T,
  actorId: A,
  origin: 'model',
  action: 'receipt.create',
  payload: receiptArgs,
  toolVersion: 1,
  policyVersion: 'p1',
  permissions: [CHAT_PERMISSION, 'receipt.create', 'customer.create'],
  branchScope: [],
  chatReceiptLimit: 100000,
  now: NOW,
  ...o,
});
const record = (o: Partial<ProposalRecord> = {}, i: Partial<ProposalInput> = {}): ProposalRecord => ({
  ...buildProposal(input(i)),
  id: '77777777-7777-4777-8777-777777777777',
  state: 'PENDING',
  approvedAt: null,
  executedAt: null,
  domainRef: null,
  failureCode: null,
  version: 1,
  ...o,
});
const caller = (o: Partial<Caller> = {}): Caller => ({
  tenantId: T,
  actorId: A,
  permissions: [CHAT_PERMISSION, 'receipt.create', 'customer.create'],
  branchScope: [],
  now: NOW + 1000,
  ...o,
});
const refuses = (fn: () => unknown, code: string, state?: ProposalState): void => {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof DomainError, 'a DomainError');
    assert.equal(e.code, code);
    if (state) assert.equal(e.details?.state, state);
    return true;
  });
};

test('the lifetime is 10 minutes (D-T3b-03) and never above the approval cap', () => {
  assert.equal(PROPOSAL_TTL_MS, 10 * 60_000);
  assert.ok(PROPOSAL_TTL_MS <= MAX_TTL_MS);
  assert.equal(buildProposal(input()).expiresAt, NOW + PROPOSAL_TTL_MS);
});

test('amounts are exact two-decimal strings: 500, 500.0 and "500.00" are one payload, one hash', () => {
  assert.equal(normaliseAmount(500), '500.00');
  assert.equal(normaliseAmount('500.0'), '500.00');
  assert.equal(normaliseAmount('0500.5'), '500.50');
  assert.equal(normaliseAmount(0.1), '0.10');
  const h = (amount: unknown): string => buildProposal(input({ payload: { ...receiptArgs, amount } })).payloadHash;
  assert.equal(h(500), h('500.00'));
  assert.equal(h(500), h(500.0));
  assert.notEqual(h(500), h(500.01));
});

test('bad amounts are refused: zero, negative, three decimals, huge, not a number, exponent', () => {
  for (const bad of [0, '0.00', -5, '-5', 1.005, '1.005', 100000000.01, '1e3', 'abc', null, undefined, NaN, Infinity, {}, [], ''])
    refuses(() => normaliseAmount(bad), 'AI_ARGS_INVALID');
  assert.equal(normaliseAmount('100000000.00'), '100000000.00');
});

test('receipt arguments: closed schema, ids, the branch is always named, the date is real', () => {
  const ok = normalisePayload('receipt.create', { ...receiptArgs, reference: '  UTR 123  ' });
  assert.deepEqual(ok, { customerId: CUST, branchId: BR1, modeCode: 'CASH', amount: '500.00', receiptDate: '2026-11-20', reference: 'UTR 123' });
  refuses(() => normalisePayload('receipt.create', { ...receiptArgs, extra: 1 }), 'AI_ARGS_INVALID');
  const { branchId: _b, ...noBranch } = receiptArgs;
  refuses(() => normalisePayload('receipt.create', noBranch), 'AI_ARGS_INVALID'); // D-T3b-04: no automatic first branch
  refuses(() => normalisePayload('receipt.create', { ...receiptArgs, customerId: 'x' }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('receipt.create', { ...receiptArgs, modeCode: 'cash' }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('receipt.create', { ...receiptArgs, receiptDate: '2026-02-31' }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('receipt.create', { ...receiptArgs, receiptDate: '20/11/2026' }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('receipt.create', null), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('receipt.create', [receiptArgs]), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('nope' as never, {}), 'AI_ARGS_INVALID');
});

test('customer arguments: only name, mobile, village, GSTIN; consents and overrides are refused (D-T3b-07)', () => {
  assert.deepEqual(normalisePayload('customer.create', { name: ' Ramesh Patil ', mobile: '9876543210', village: 'Wadgaon', gstin: '27abcde1234f1z5' }), {
    name: 'Ramesh Patil',
    mobile: '9876543210',
    village: 'Wadgaon',
    gstin: '27ABCDE1234F1Z5',
  });
  assert.deepEqual(normalisePayload('customer.create', { name: 'A', mobile: '6000000000', village: '' }), { name: 'A', mobile: '6000000000' });
  for (const extra of [{ consents: {} }, { sharedMobile: true }, { confirmDuplicate: true }, { creditTermId: CUST }, { categoryId: CUST }])
    refuses(() => normalisePayload('customer.create', { name: 'A', mobile: '9876543210', ...extra }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('customer.create', { name: 'A', mobile: '1234567890' }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('customer.create', { name: 'A', mobile: '98765' }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('customer.create', { name: '', mobile: '9876543210' }), 'AI_ARGS_INVALID');
  refuses(() => normalisePayload('customer.create', { name: 'A', mobile: '9876543210', gstin: 'BAD' }), 'AI_ARGS_INVALID');
});

test('the chat receipt limit is the owner’s and an input: unset refuses every receipt (fail closed), above refuses, at the limit passes', () => {
  const p = normalisePayload('receipt.create', receiptArgs);
  refuses(() => assertWithinChatLimit('receipt.create', p, null), 'AI_TOOL_DENIED');
  refuses(() => assertWithinChatLimit('receipt.create', p, undefined), 'AI_TOOL_DENIED');
  refuses(() => assertWithinChatLimit('receipt.create', p, 499.99), 'AI_TOOL_DENIED');
  assertWithinChatLimit('receipt.create', p, 500);
  assertWithinChatLimit('receipt.create', p, '500.00');
  assertWithinChatLimit('customer.create', {}, null); // the limit concerns receipts only
  refuses(() => buildProposal(input({ chatReceiptLimit: null })), 'AI_TOOL_DENIED');
});

test('permissions: the tool permission and ai.assistant.use are both needed (D-T3b-01)', () => {
  refuses(() => buildProposal(input({ permissions: ['receipt.create'] })), 'AI_TOOL_DENIED');
  refuses(() => buildProposal(input({ permissions: [CHAT_PERMISSION] })), 'AI_TOOL_DENIED');
  refuses(() => buildProposal(input({ permissions: [CHAT_PERMISSION, 'customer.create'] })), 'AI_TOOL_DENIED'); // wrong tool permission
  assert.doesNotThrow(() =>
    buildProposal(input({ action: 'customer.create', payload: { name: 'A', mobile: '9876543210' }, permissions: [CHAT_PERMISSION, 'customer.create'] })),
  );
});

test('branch scope: empty means all branches, otherwise the branch must be inside it', () => {
  assert.doesNotThrow(() => buildProposal(input({ branchScope: [] })));
  assert.doesNotThrow(() => buildProposal(input({ branchScope: [BR1, BR2] })));
  refuses(() => buildProposal(input({ branchScope: [BR2] })), 'FORBIDDEN');
});

test('the origin never changes the proposal: a typed command and a model request give the same payload and hash (gate W4)', () => {
  const m = buildProposal(input({ origin: 'model' }));
  const t = buildProposal(
    input({ origin: 'typed', payload: { amount: '500.00', receiptDate: '2026-11-20', modeCode: 'CASH', branchId: BR1, customerId: CUST } }),
  );
  assert.equal(m.payloadHash, t.payloadHash);
  assert.deepEqual(m.payload, t.payload);
  assert.notEqual(m.origin, t.origin);
  assert.equal(m.payloadHash, payloadHash(m.payload));
});

test('the snapshot carries target, branch and tier; a customer proposal has no target and no tier decided', () => {
  const r = buildProposal(input());
  assert.equal(r.targetRef, CUST);
  assert.equal(r.branchId, BR1);
  assert.equal(r.tier, 'T3');
  const c = buildProposal(input({ action: 'customer.create', payload: { name: 'A', mobile: '9876543210' } }));
  assert.equal(c.targetRef, null);
  assert.equal(c.branchId, null);
  assert.equal(c.tier, null);
});

test('state machine: every legal transition and no other; a terminal state never changes', () => {
  const legal: Array<[ProposalState, ProposalEvent, ProposalState]> = [
    ['PENDING', 'approve', 'APPROVED'],
    ['PENDING', 'cancel', 'REJECTED'],
    ['PENDING', 'supersede', 'SUPERSEDED'],
    ['PENDING', 'expire', 'EXPIRED'],
    ['APPROVED', 'cancel', 'REJECTED'],
    ['APPROVED', 'supersede', 'SUPERSEDED'],
    ['APPROVED', 'expire', 'EXPIRED'],
    ['APPROVED', 'execute_ok', 'EXECUTED'],
    ['APPROVED', 'execute_fail', 'FAILED'],
  ];
  const events: ProposalEvent[] = ['approve', 'cancel', 'supersede', 'expire', 'execute_ok', 'execute_fail'];
  for (const s of PROPOSAL_STATES)
    for (const e of events) {
      const hit = legal.find(([a, b]) => a === s && b === e);
      if (hit) assert.equal(nextState(s, e), hit[2]);
      else refuses(() => nextState(s, e), 'INVALID_TRANSITION', s);
    }
  for (const s of TERMINAL_STATES) for (const e of events) refuses(() => nextState(s, e), 'INVALID_TRANSITION', s);
  refuses(() => nextState('PENDING', 'execute_ok'), 'INVALID_TRANSITION', 'PENDING'); // execute needs an approval first
});

test('time: an open proposal past its expiry is EXPIRED whatever its stored state says; terminal states stay', () => {
  const r = record();
  assert.equal(effectiveState(r, NOW), 'PENDING');
  assert.equal(effectiveState(r, r.expiresAt - 1), 'PENDING');
  assert.equal(effectiveState(r, r.expiresAt), 'EXPIRED');
  assert.equal(effectiveState({ state: 'APPROVED', expiresAt: r.expiresAt }, r.expiresAt + 1), 'EXPIRED');
  assert.equal(effectiveState({ state: 'EXECUTED', expiresAt: r.expiresAt }, r.expiresAt + 1), 'EXECUTED');
});

test('approve: binds to the hash the person saw, once, by the same person', () => {
  const r = record();
  assert.deepEqual(checkApprove(r, caller(), r.payloadHash), { next: 'APPROVED', changed: true });
  refuses(() => checkApprove(r, caller(), 'f'.repeat(64)), 'PAYLOAD_CHANGED');
  refuses(() => checkApprove(r, caller(), undefined), 'PAYLOAD_CHANGED');
  refuses(() => checkApprove(r, caller({ actorId: OTHER }), r.payloadHash), 'AI_APPROVAL_INVALID');
  refuses(() => checkApprove(r, caller({ tenantId: OTHER }), r.payloadHash), 'AI_APPROVAL_INVALID');
  refuses(() => checkApprove(r, caller({ now: r.expiresAt }), r.payloadHash), 'INVALID_TRANSITION', 'EXPIRED');
  for (const s of ['EXECUTED', 'FAILED', 'REJECTED', 'SUPERSEDED', 'EXPIRED'] as const)
    refuses(() => checkApprove(record({ state: s }), caller(), r.payloadHash), 'INVALID_TRANSITION', s);
  // approving an approved proposal again with the same hash changes nothing
  assert.deepEqual(checkApprove(record({ state: 'APPROVED' }), caller(), r.payloadHash), { next: 'APPROVED', changed: false });
});

test('approve: authorization is checked now, not as it was when the proposal was made', () => {
  const r = record();
  refuses(() => checkApprove(r, caller({ permissions: [CHAT_PERMISSION] }), r.payloadHash), 'AI_TOOL_DENIED');
  refuses(() => checkApprove(r, caller({ permissions: ['receipt.create'] }), r.payloadHash), 'AI_TOOL_DENIED');
  refuses(() => checkApprove(r, caller({ branchScope: [BR2] }), r.payloadHash), 'FORBIDDEN');
});

test('a snapshot altered after creation is refused at approve and execute (the stored hash no longer matches)', () => {
  const r = record();
  const tampered: ProposalRecord = { ...r, payload: { ...r.payload, amount: '999999.00' } };
  refuses(() => checkApprove(tampered, caller(), r.payloadHash), 'PAYLOAD_CHANGED');
  refuses(() => checkExecute({ ...tampered, state: 'APPROVED' }, caller()), 'PAYLOAD_CHANGED');
});

test('execute: only an APPROVED, unexpired proposal of this person whose permissions still hold (gate W5)', () => {
  const ok = record({ state: 'APPROVED' });
  assert.doesNotThrow(() => checkExecute(ok, caller()));
  refuses(() => checkExecute(record({ state: 'PENDING' }), caller()), 'INVALID_TRANSITION', 'PENDING');
  for (const s of ['EXECUTED', 'FAILED', 'REJECTED', 'SUPERSEDED', 'EXPIRED'] as const)
    refuses(() => checkExecute(record({ state: s }), caller()), 'INVALID_TRANSITION', s);
  refuses(() => checkExecute(ok, caller({ now: ok.expiresAt })), 'INVALID_TRANSITION', 'EXPIRED');
  refuses(() => checkExecute(ok, caller({ actorId: OTHER })), 'AI_APPROVAL_INVALID');
  refuses(() => checkExecute(ok, caller({ tenantId: OTHER })), 'AI_APPROVAL_INVALID');
  refuses(() => checkExecute(ok, caller({ permissions: [CHAT_PERMISSION] })), 'AI_TOOL_DENIED'); // tool permission removed
  refuses(() => checkExecute(ok, caller({ permissions: ['receipt.create'] })), 'AI_TOOL_DENIED'); // assistant permission removed
  refuses(() => checkExecute(ok, caller({ branchScope: [BR2] })), 'FORBIDDEN'); // branch scope removed
});

test('cancel: only the person, only while open', () => {
  assert.equal(checkCancel(record(), caller()), 'REJECTED');
  assert.equal(checkCancel(record({ state: 'APPROVED' }), caller()), 'REJECTED');
  refuses(() => checkCancel(record(), caller({ actorId: OTHER })), 'AI_APPROVAL_INVALID');
  refuses(() => checkCancel(record({ state: 'EXECUTED' }), caller()), 'INVALID_TRANSITION', 'EXECUTED');
  refuses(() => checkCancel(record(), caller({ now: NOW + PROPOSAL_TTL_MS })), 'INVALID_TRANSITION', 'EXPIRED');
});

test('only existing error codes are used (no new status mapping is needed by this slice)', async () => {
  const { readFileSync } = await import('node:fs');
  const http = readFileSync(new URL('../../apps/api/src/http.ts', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../../modules/ai/src/domain/assistant-proposal.ts', import.meta.url), 'utf8');
  const used = new Set([...src.matchAll(/'((?:AI|PAYLOAD|INVALID|FORBIDDEN)[A-Z_]*)'/g)].map((m) => m[1] as string));
  assert.ok(used.size > 0);
  for (const code of used) assert.match(http, new RegExp(`\\b${code}:\\s*\\d{3}`), `${code} has a status in http.ts`);
});
