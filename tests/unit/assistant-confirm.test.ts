import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as C from '../../apps/web/src/assistant-confirm.js';
// @ts-expect-error plain browser module without types
import { parseCommand } from '../../apps/web/src/assistant-nlu.js';

// WP-I17 / ACR-010: the confirmation controller (docs/assistant/interaction/16 section 1). Pure functions: no browser is needed.
const mk = () => {
  let t = 0;
  return C.createConfirmations({ now: () => ++t });
};
const snap = (amount = 500) => ({ action: 'record_payment', rows: [['Amount', String(amount)]] });

test('a proposal is PENDING with a frozen snapshot, and only its own control can start it, once', () => {
  const c = mk();
  const { id, supersededId } = c.propose(snap());
  assert.equal(supersededId, null);
  assert.equal(c.state(id), 'PENDING');
  assert.equal(Object.isFrozen(c.snapshot(id)), true);
  const first = c.activate(id);
  assert.equal(first.ok, true);
  assert.equal(c.state(id), 'EXECUTING');
  assert.deepEqual(c.activate(id), { ok: false, reason: 'executing' }, 'a second activation does nothing');
  assert.equal(c.complete(id, 'EXECUTED'), true);
  assert.equal(c.state(id), 'EXECUTED');
  assert.deepEqual(c.activate(id), { ok: false, reason: 'executed' });
  assert.deepEqual(c.cancel(id), { ok: false, reason: 'executed' });
});

test('the snapshot is a copy: changing the original afterwards changes nothing', () => {
  const c = mk();
  const original = snap(500);
  const { id } = c.propose(original);
  original.rows[0]![1] = '999999';
  assert.equal(c.snapshot(id).rows[0][1], '500');
  assert.throws(() => {
    'use strict';
    c.snapshot(id).rows[0][1] = '1';
  });
});

test('a new proposal supersedes the old one first; the old control can never confirm the new one', () => {
  const c = mk();
  const a = c.propose(snap(100));
  const b = c.propose(snap(200));
  assert.equal(b.supersededId, a.id);
  assert.equal(c.state(a.id), 'SUPERSEDED');
  assert.equal(c.state(b.id), 'PENDING');
  assert.deepEqual(c.activate(a.id), { ok: false, reason: 'superseded' });
  assert.equal(c.state(b.id), 'PENDING', 'the newer proposal is untouched by the old control');
  assert.equal(c.pendingCount(), 1);
  assert.equal(c.activate(b.id).ok, true);
});

test('cancel, close, abort and expiry make a proposal terminal: nothing can start it afterwards', () => {
  for (const end of [(c: any) => c.cancel(), (c: any) => c.invalidate('closed'), (c: any, id: string) => c.invalidate('aborted', id), (c: any) => c.expire()]) {
    const c = mk();
    const { id } = c.propose(snap());
    end(c, id);
    assert.notEqual(c.state(id), 'PENDING');
    assert.equal(c.activate(id).ok, false);
    assert.equal(c.pendingId(), null);
  }
  const c = mk();
  const { id } = c.propose(snap());
  c.activate(id);
  assert.deepEqual(c.cancel(id), { ok: false, reason: 'executing' }, 'a call already sent cannot be cancelled');
  assert.deepEqual(c.invalidate('closed'), [], 'nothing pending to invalidate');
});

test('an unknown id never starts anything', () => {
  const c = mk();
  c.propose(snap());
  assert.deepEqual(c.activate('p999'), { ok: false, reason: 'unknown' });
  assert.deepEqual(c.cancel('p999'), { ok: false, reason: 'unknown' });
});

// ---- words: typed or recognised speech is classified the same way and never confirms
const NEVER_CONFIRM = [
  'yes',
  'Yes!',
  'haan',
  'ok',
  'okay',
  'theek hai',
  'kar do',
  'haan karo',
  'proceed',
  'ha',
  'हाँ',
  'हां',
  'ठीक है',
  'करो',
  'nahi karo',
  'mat karo',
  'karo mat',
  'cancel karo',
  'ok cancel',
  'yes no',
  'no yes',
  'stop ok',
  'okay but wait',
  'नहीं करो',
  'sure',
  'go ahead',
  'do it',
];
test('no phrase confirms: every word list entry is a reply or unrelated, and the parser has no confirming intent', () => {
  for (const w of NEVER_CONFIRM) {
    assert.notEqual(C.classifyReply(w), 'negative', `${w} must not cancel either (ambiguous or not a cancel word)`);
    assert.notEqual(parseCommand(w, []).intent, 'confirm', w);
  }
  for (const w of ['yes', 'haan karo', 'nahi karo', 'mat karo', 'ok cancel', 'हाँ', 'नहीं करो']) assert.equal(C.classifyReply(w), 'reply', w);
  for (const w of ['sure', 'go ahead', 'do it']) assert.equal(C.classifyReply(w), 'unrelated', w);
});

test('only an exact negative cancels (whole message, any language in the list); mixed phrases are replies', () => {
  for (const w of ['no', 'No', 'nope', 'nahi', 'nahin', 'cancel', 'Cancel.', 'stop', 'ruko', 'mat', 'नहीं', 'रुको', 'रद्द', 'नाही', 'नको', 'मत'])
    assert.equal(C.classifyReply(w), 'negative', w);
  for (const w of ['nahi karo', 'mat karo', 'cancel karo', 'ok cancel', 'no yes', 'stop ok', 'cancel it now please'])
    assert.notEqual(C.classifyReply(w), 'negative', w);
  assert.equal(parseCommand('nahi', []).intent, 'cancel');
  assert.equal(parseCommand('cancel', []).intent, 'cancel');
});

test('unrelated text: longer sentences, questions and numbers are unrelated and never an answer', () => {
  for (const w of ["today's sales", 'show me the stock of urea', 'ok please show today sales and the stock', '500', 'Ramesh Patil', ''])
    assert.equal(C.classifyReply(w), 'unrelated', w);
});

test('one idempotency key per proposal looks like a valid key (16 to 128 characters) and differs each time', () => {
  const a = C.newIdempotencyKey();
  const b = C.newIdempotencyKey();
  assert.ok(a.length >= 16 && a.length <= 128);
  assert.notEqual(a, b);
});

// ---- the exhaustive sequence test (L23): every sequence of up to five events over the alphabet
// K: activate the CURRENT proposal's control   O: activate an OLD (earlier) proposal's control   X: cancel control or an exact negative word
// A: reply-like words   U: unrelated text   P: a new proposal   T: turn abort of the current proposal   C: panel closed   E: expiry
// The words A and U are handled exactly as assistant.js does: they never reach the controller, so they are modelled as no-ops here and the classification is asserted separately above.
test('exhaustive: execution is reachable only by K on the current PENDING proposal; terminal states never change; at most one proposal is pending', () => {
  const EV = ['K', 'O', 'X', 'A', 'U', 'P', 'T', 'C', 'E'] as const;
  let sequences = 0;
  const run = (seq: readonly string[]) => {
    const c = mk();
    const all: string[] = [];
    let current: string | null = null;
    const executed: string[] = [];
    const prev = new Map<string, string>();
    const snapshotStates = () => Object.fromEntries(all.map((id) => [id, c.state(id)]));
    for (const e of seq) {
      const before = snapshotStates();
      const pendingBefore = c.pendingId();
      if (e === 'P') {
        const r = c.propose(snap(all.length + 1));
        all.push(r.id);
        current = r.id;
      } else if (e === 'K' && current) {
        const r = c.activate(current);
        if (r.ok) {
          assert.equal(pendingBefore, current, 'K starts only the current PENDING proposal');
          executed.push(current);
          c.complete(current, 'EXECUTED');
        }
      } else if (e === 'O') {
        const olds = all.filter((id) => id !== current);
        for (const id of olds) {
          const r = c.activate(id);
          assert.equal(r.ok, false, 'an old control never starts anything');
        }
      } else if (e === 'X') c.cancel();
      else if (e === 'T' && current) c.invalidate('aborted', current);
      else if (e === 'C') c.invalidate('closed');
      else if (e === 'E') c.expire();
      // invariants after every event
      assert.ok(c.pendingCount() <= 1, 'at most one proposal pending');
      const after = snapshotStates();
      for (const [id, st] of Object.entries(before)) {
        if (['EXECUTED', 'FAILED', 'CANCELLED', 'SUPERSEDED', 'EXPIRED', 'INVALIDATED'].includes(st as string))
          assert.equal(after[id], st, `terminal state of ${id} changed on ${e}`);
      }
      void prev;
    }
    assert.equal(new Set(executed).size, executed.length, 'no proposal executes twice');
    sequences++;
  };
  const gen = (prefix: string[], depth: number) => {
    if (prefix.length) run(prefix);
    if (depth === 0) return;
    for (const e of EV) gen([...prefix, e], depth - 1);
  };
  gen([], 5);
  assert.equal(sequences, EV.length + EV.length ** 2 + EV.length ** 3 + EV.length ** 4 + EV.length ** 5);
});

test('every execution in a sequence is preceded by that proposal being PENDING and by K only (no other event type executes)', () => {
  // an action without a prior proposal, after close, abort, expiry or cancel, never starts
  const c = mk();
  assert.equal(c.activate('p1').ok, false);
  for (const end of ['close', 'abort', 'expire', 'cancel']) {
    const d = mk();
    const { id } = d.propose(snap());
    if (end === 'close') d.invalidate('closed');
    if (end === 'abort') d.invalidate('aborted', id);
    if (end === 'expire') d.expire();
    if (end === 'cancel') d.cancel();
    assert.equal(d.activate(id).ok, false, end);
  }
});
