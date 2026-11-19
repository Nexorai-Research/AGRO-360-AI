import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as S from '../../apps/web/src/assistant-session.js';

// WP-F4: the lifecycle of the assistant's browser session. Times are passed in, so nothing here depends on a clock.
const open = () => S.createSession({ id: 'session-0001', now: 1000 });

test('a session is created open with an opaque id, and a bad id is refused', () => {
  const s = open();
  assert.equal(s.state, 'OPEN');
  assert.equal(S.isOpen(s), true);
  assert.deepEqual([s.hints, s.pending], [null, []]);
  assert.throws(() => S.createSession({ id: 'x', now: 1 }));
  assert.throws(() => S.createSession({ id: 'y'.repeat(65), now: 1 }));
});

test('what the screen reported is valid only on that screen: after navigation there are no hints', () => {
  let s = S.setHints(open(), '#/customers', [{ id: 'f1', label: 'Name' }], 2000);
  assert.deepEqual(S.usableHints(s, '#/customers'), [{ id: 'f1', label: 'Name' }]);
  assert.equal(S.usableHints(s, '#/sales'), null, 'navigated away: look again, never reuse');
  assert.equal(S.usableHints(open(), '#/customers'), null, 'no hints before the first scan');
  s = S.setHints(s, '#/sales', [], 3000);
  assert.equal(S.usableHints(s, '#/customers'), null);
});

test('a pending proposal has a time limit, expires on its own and can no longer be confirmed', () => {
  let s = S.addPending(open(), { id: 'p1', kind: 'record_payment' }, 5000, 60_000);
  s = S.addPending(s, { id: 'p2', kind: 'add_customer' }, 5000, 120_000);
  assert.throws(() => S.addPending(s, { id: 'p1', kind: 'record_payment' }, 5000, 1000), /already pending/);
  assert.throws(() => S.addPending(open(), { id: 'p3', kind: 'x' }, 1, 0), /time limit/);
  assert.deepEqual(S.expirePending(s, 64_999).expired, []);
  const late = S.expirePending(s, 65_000);
  assert.deepEqual(late.expired, ['p1']);
  assert.deepEqual(
    late.session.pending.map((p: { id: string }) => p.id),
    ['p2'],
  );
  assert.equal(S.resolvePending(s, 'p1', 65_000).wasPending, false, 'too late: it expired');
  const answered = S.resolvePending(s, 'p2', 65_000);
  assert.equal(answered.wasPending, true);
  assert.equal(S.resolvePending(answered.session, 'p2', 65_001).wasPending, false, 'answered once only');
});

test('closing ends the session: hints dropped, pending proposals cancelled and reported, nothing can be added, closing twice is harmless', () => {
  let s = S.setHints(open(), '#/customers', [{ id: 'f' }], 2000);
  s = S.addPending(s, { id: 'p1', kind: 'record_payment' }, 3000, 60_000);
  const closed = S.closeSession(s);
  assert.deepEqual(closed.cancelled, ['p1']);
  assert.equal(closed.session.state, 'CLOSED');
  assert.equal(S.usableHints(closed.session, '#/customers'), null);
  assert.deepEqual(closed.session.pending, []);
  assert.throws(() => S.addPending(closed.session, { id: 'p9', kind: 'x' }, 4000, 1000), /closed/);
  assert.throws(() => S.touch(closed.session, 4000), /closed/);
  assert.throws(() => S.setHints(closed.session, '#/x', [], 4000), /closed/);
  assert.deepEqual(S.closeSession(closed.session).cancelled, []);
});

test('idle is a question the caller asks with its own limit; a closed session is never idle', () => {
  const s = open();
  assert.equal(S.isIdle(s, 1500, 1000), false);
  assert.equal(S.isIdle(s, 2001, 1000), true);
  assert.equal(S.isIdle(S.touch(s, 2000), 2500, 1000), false, 'activity resets the clock');
  assert.equal(S.isIdle(S.closeSession(s).session, 99_999, 1000), false);
});
