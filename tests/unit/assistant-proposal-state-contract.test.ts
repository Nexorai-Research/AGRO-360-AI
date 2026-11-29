import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { checkApprove, checkCancel, checkExecute, nextState } from '../../modules/ai/src/domain/assistant-proposal.ts';
import type { Caller, ProposalRecord, ProposalState } from '../../modules/ai/src/domain/assistant-proposal.ts';
// the API's error filter is loaded by a path the type checker does not follow: apps/api is checked by its own tsconfig (decorators)
const load = (path: string): Promise<any> => import(path);
const { ProblemFilter } = await load('../../apps/api/src/http.ts');

// WP-T3b C5 (ACR-011): a refused move of a proposal answers INVALID_TRANSITION 409 WITH the state the proposal is in, so a client can tell "already executed" from "expired".
// No database: the pure domain makes the error and the API's own error filter turns it into the body. Over real HTTP this is checked only where a database is available (C6).
const answer = (err: unknown) => {
  let status = 0;
  let body: Record<string, unknown> = {};
  const res = {
    status: (n: number) => {
      status = n;
      return { json: (b: Record<string, unknown>) => void (body = b) };
    },
  };
  const host = { switchToHttp: () => ({ getRequest: () => ({ correlationId: 'corr-1', method: 'POST', url: '/x', headers: {} }), getResponse: () => res }) };
  new ProblemFilter().catch(err, host as never);
  return { status, body };
};
const thrown = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('nothing was thrown');
};

const NOW = Date.parse('2026-11-29T10:00:00Z');
const record = (state: ProposalState, expiresAt = NOW + 60_000) =>
  ({
    tenantId: 't',
    actorId: 'a',
    action: 'customer.create',
    payload: { name: 'x', mobile: '9876543210' },
    payloadHash: 'h',
    branchId: null,
    state,
    expiresAt,
  }) as unknown as ProposalRecord;
const caller: Caller = { tenantId: 't', actorId: 'a', permissions: ['ai.assistant.use', 'customer.create'], branchScope: [], now: NOW };

const CASES: [string, () => unknown, ProposalState][] = [
  ['execute an already executed proposal', () => checkExecute(record('EXECUTED'), caller), 'EXECUTED'],
  ['execute before approval', () => checkExecute(record('PENDING'), caller), 'PENDING'],
  ['execute after expiry, approved in time', () => checkExecute(record('APPROVED', NOW - 1), caller), 'EXPIRED'],
  ['approve after expiry', () => checkApprove(record('PENDING', NOW - 1), caller, 'h'), 'EXPIRED'],
  ['approve a cancelled proposal', () => checkApprove(record('REJECTED'), caller, 'h'), 'REJECTED'],
  ['approve a superseded proposal', () => checkApprove(record('SUPERSEDED'), caller, 'h'), 'SUPERSEDED'],
  ['cancel after execution', () => checkCancel(record('EXECUTED'), caller), 'EXECUTED'],
  ['cancel after expiry', () => checkCancel(record('APPROVED', NOW - 1), caller), 'EXPIRED'],
  ['the state machine itself', () => nextState('FAILED', 'approve'), 'FAILED'],
];
for (const [how, move, state] of CASES)
  test(`${how}: 409 INVALID_TRANSITION with state ${state}`, () => {
    const { status, body } = answer(thrown(move));
    assert.deepEqual([status, body.title, body.state], [409, 'INVALID_TRANSITION', state]);
  });

test('only a proposal error carries its state: other modules keep their body unchanged, and nothing else of the details leaves the server', () => {
  const other = answer(new DomainError('INVALID_TRANSITION', 'an order cannot move', { state: 'SHIPPED', secret: 'x' }));
  assert.equal('state' in other.body, false);
  assert.equal('secret' in other.body, false);
  const mine = answer(thrown(() => checkCancel(record('EXECUTED'), caller)));
  assert.deepEqual(Object.keys(mine.body).sort(), ['correlationId', 'detail', 'state', 'status', 'title', 'type']);
});
