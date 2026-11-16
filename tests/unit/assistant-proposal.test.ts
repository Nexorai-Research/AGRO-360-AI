import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  argNames,
  argsProblem,
  decide,
  effectiveStatus,
  hashArgs,
  recordResult,
  refProblem,
  MAX_ARGS_BYTES,
} from '../../modules/ai/src/domain/assistant-proposal.ts';
import type { ProposalState, ProposalStatus } from '../../modules/ai/src/domain/assistant-proposal.ts';

const T0 = 1_000_000;
const args = { name: 'Asha', mobile: '9876543210' };
const H = hashArgs(args);
const st = (status: ProposalStatus, extra: Partial<ProposalState> = {}): ProposalState => ({ status, expiresAt: T0 + 600_000, paramsHash: H, ...extra });

test('approve and reject from PROPOSED with the same arguments', () => {
  assert.deepEqual(decide(st('PROPOSED'), 'APPROVE', H, T0), { next: 'APPROVED', changed: true });
  assert.deepEqual(decide(st('PROPOSED'), 'REJECT', H, T0), { next: 'REJECTED', changed: true });
});

test('the hash ignores key order but not values', () => {
  assert.equal(hashArgs({ mobile: '9876543210', name: 'Asha' }), H);
  assert.notEqual(hashArgs({ name: 'Asha', mobile: '9876543211' }), H);
});

test('changed arguments invalidate the proposal, and it stays invalid', () => {
  const r = decide(st('PROPOSED'), 'APPROVE', hashArgs({ ...args, name: 'Other' }), T0);
  assert.deepEqual(r, { next: 'INVALIDATED', changed: true, conflict: 'PROPOSAL_CHANGED' });
  assert.deepEqual(decide(st('INVALIDATED'), 'APPROVE', H, T0), { next: 'INVALIDATED', changed: false, conflict: 'PROPOSAL_CHANGED' });
  assert.equal(decide(st('PROPOSED'), 'REJECT', 'x', T0).next, 'INVALIDATED');
});

test('expiry boundary: one ms before is open, the exact expiry instant is expired', () => {
  const p = st('PROPOSED');
  assert.equal(decide(p, 'APPROVE', H, p.expiresAt - 1).next, 'APPROVED');
  assert.deepEqual(decide(p, 'APPROVE', H, p.expiresAt), { next: 'EXPIRED', changed: true, conflict: 'PROPOSAL_EXPIRED' });
  assert.equal(decide(p, 'APPROVE', H, p.expiresAt + 5000).conflict, 'PROPOSAL_EXPIRED');
  assert.equal(decide(st('EXPIRED'), 'APPROVE', H, T0).conflict, 'PROPOSAL_EXPIRED');
  assert.equal(effectiveStatus(p, p.expiresAt - 1), 'PROPOSED');
  assert.equal(effectiveStatus(p, p.expiresAt), 'EXPIRED');
  assert.equal(effectiveStatus(st('APPROVED'), p.expiresAt + 1), 'APPROVED', 'only a never-decided proposal lapses');
});

test('expiry is checked before the hash', () => {
  const p = st('PROPOSED');
  assert.equal(decide(p, 'APPROVE', 'wrong', p.expiresAt).next, 'EXPIRED');
});

test('a repeated decision is idempotent, the opposite one is a conflict', () => {
  assert.deepEqual(decide(st('APPROVED'), 'APPROVE', H, T0), { next: 'APPROVED', changed: false });
  assert.deepEqual(decide(st('REJECTED'), 'REJECT', H, T0), { next: 'REJECTED', changed: false });
  assert.equal(decide(st('APPROVED'), 'REJECT', H, T0).conflict, 'ALREADY_DECIDED');
  assert.equal(decide(st('REJECTED'), 'APPROVE', H, T0).conflict, 'ALREADY_DECIDED');
  assert.equal(decide(st('EXECUTED'), 'APPROVE', H, T0).changed, false);
  assert.equal(decide(st('EXECUTED'), 'APPROVE', H, T0).conflict, undefined);
  assert.equal(decide(st('FAILED'), 'REJECT', H, T0).conflict, 'ALREADY_DECIDED');
  // an approved proposal that has since passed its expiry stays approved on a repeat
  assert.equal(decide(st('APPROVED'), 'APPROVE', 'x', T0 + 10_000_000).next, 'APPROVED');
});

test('a result is recorded only from APPROVED, only once', () => {
  assert.deepEqual(recordResult(st('APPROVED'), 'EXECUTED', T0), { next: 'EXECUTED', changed: true, late: false });
  assert.deepEqual(recordResult(st('APPROVED'), 'FAILED', T0), { next: 'FAILED', changed: true, late: false });
  for (const s of ['PROPOSED', 'REJECTED', 'EXPIRED', 'INVALIDATED'] as const) assert.equal(recordResult(st(s), 'EXECUTED', T0).conflict, 'NOT_APPROVED', s);
  assert.deepEqual(recordResult(st('EXECUTED'), 'EXECUTED', T0), { next: 'EXECUTED', changed: false, late: false });
  assert.equal(recordResult(st('EXECUTED'), 'FAILED', T0).conflict, 'RESULT_ALREADY_RECORDED');
  assert.equal(recordResult(st('FAILED'), 'EXECUTED', T0).conflict, 'RESULT_ALREADY_RECORDED');
  assert.equal(recordResult(st('FAILED'), 'FAILED', T0).conflict, undefined);
});

test('a late result is recorded and flagged; the flag survives an idempotent repeat', () => {
  const p = st('APPROVED');
  assert.equal(recordResult(p, 'EXECUTED', p.expiresAt - 1).late, false);
  assert.deepEqual(recordResult(p, 'EXECUTED', p.expiresAt), { next: 'EXECUTED', changed: true, late: true });
  assert.equal(recordResult({ ...st('EXECUTED'), late: true }, 'EXECUTED', p.expiresAt + 99).late, true);
});

test('argument checks: plain object only, size limit, names sorted, ref rules', () => {
  assert.equal(argsProblem({ a: 1 }), null);
  assert.equal(argsProblem({}), null);
  for (const bad of [null, [], 'x', 5, undefined]) assert.ok(argsProblem(bad), String(bad));
  assert.equal(argsProblem({ s: 'x'.repeat(MAX_ARGS_BYTES) }) !== null, true);
  assert.equal(argsProblem({ s: 'x'.repeat(MAX_ARGS_BYTES - 8) }), null);
  assert.deepEqual(argNames({ zeta: 1, alpha: 2, mid: 3 }), ['alpha', 'mid', 'zeta']);
  assert.equal(refProblem(undefined), null);
  assert.equal(refProblem('INV-2026 / 0001'), null);
  assert.ok(refProblem('x'.repeat(81)));
  assert.ok(refProblem(12));
  assert.ok(refProblem('a\nb'));
});
