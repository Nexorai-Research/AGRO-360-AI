import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// MD-03 (provisional value, not measured): approval, execution and the calls that settle them are waited for 60 seconds each. Running out of time is NOT failure: the request is still on its
// way and may succeed. It is only the reason to read the server's state. Nothing is executed twice and no second proposal is made. The real flow runs with a stand-in client and mocked timers.
Object.defineProperty(globalThis, 'location', { value: { origin: 'http://test', search: '', hash: '', pathname: '/' }, configurable: true });
const load = (path: string): Promise<any> => import(path);
const { writeByProposal, WRITE_TIME_LIMIT_MS, UNKNOWN_MESSAGE } = await load('../../apps/web/src/assistant-write-flow.js');

const LIMIT = 60_000;
const ID = '11111111-1111-4111-8111-111111111111';
const never = () => new Promise<never>(() => {});
const turns = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

type Step = 'propose' | 'approve' | 'execute' | 'get' | 'cancel';
function start(behave: Partial<Record<Step, () => Promise<unknown>>> = {}, states: string[] = []) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const calls: Step[] = [];
  let state = 'PENDING';
  const normal: Record<Step, () => Promise<unknown>> = {
    propose: async () => ({
      proposalId: ID,
      display: [],
      payloadHash: 'a'.repeat(64),
      expiresAt: '2026-11-29T10:10:00Z',
      stepUp: { required: false, satisfied: true },
    }),
    approve: async () => ((state = 'APPROVED'), { approvalId: ID }),
    execute: async () => ((state = 'EXECUTED'), { ref: 'r1' }),
    get: async () => ({ state: (state = states.shift() ?? state), domainRef: state === 'EXECUTED' ? 'r1' : null }),
    cancel: async () => ((state = 'REJECTED'), { state: 'REJECTED' }),
  };
  const step = (name: Step) => () => (calls.push(name), (behave[name] ?? normal[name])());
  const client = { propose: step('propose'), approve: step('approve'), execute: step('execute'), get: step('get'), cancel: step('cancel') };
  let outcome: any;
  void writeByProposal({
    client,
    action: 'receipt.create',
    origin: 'typed',
    args: {},
    write: { ended: () => null, settle: () => {} },
    allowed: async () => true,
    confirm: async () => true,
  }).then((o: unknown) => (outcome = o));
  return {
    calls,
    outcome: () => outcome,
    async pass(ms: number) {
      await turns();
      mock.timers.tick(ms);
      await turns();
    },
    count: (name: Step) => calls.filter((c) => c === name).length,
  };
}
const run = (name: string, fn: () => Promise<void>) =>
  test(name, async () => {
    try {
      await fn();
    } finally {
      mock.timers.reset();
    }
  });

run('the limit is 60 seconds, and the panel does not use another', async () => {
  assert.equal(WRITE_TIME_LIMIT_MS, LIMIT);
  assert.equal(/timeLimitMs/.test(readFileSync('apps/web/src/assistant.js', 'utf8')), false);
});

run('approval hangs: nothing happens before the limit; then the state is read, execution is never sent, the open proposal is cancelled', async () => {
  const s = start({ approve: never });
  await s.pass(LIMIT - 1);
  assert.deepEqual(s.calls, ['propose', 'approve']);
  assert.equal(s.outcome(), undefined);
  await s.pass(1);
  assert.deepEqual(s.calls, ['propose', 'approve', 'get', 'cancel']);
  assert.deepEqual(s.outcome(), { status: 'failed', message: 'The server did not answer in time.' });
});

run('an approval that answers after the limit does not start an execution', async () => {
  let answer!: (v: unknown) => void;
  const s = start({ approve: () => new Promise((r) => (answer = r)) });
  await s.pass(LIMIT);
  answer({ approvalId: ID });
  await turns();
  assert.equal(s.count('execute'), 0);
});

run('execution hangs but the server finished: said as done, never executed again', async () => {
  const s = start({ execute: never }, ['EXECUTED']);
  await s.pass(LIMIT);
  assert.deepEqual(s.outcome(), { status: 'done', ref: 'r1' });
  assert.deepEqual(s.calls, ['propose', 'approve', 'execute', 'get']);
});

run('execution hangs, still running: the cancel is refused and the second read finds it done', async () => {
  const s = start({ execute: never, cancel: async () => Promise.reject(new Error('INVALID_TRANSITION')) }, ['APPROVED', 'EXECUTED']);
  await s.pass(LIMIT);
  assert.deepEqual(s.outcome(), { status: 'done', ref: 'r1' });
  assert.equal(s.count('execute'), 1);
});

run('execution hangs and so does the cancel (it waits for the row lock): after its own limit, unknown, not "not recorded"', async () => {
  const s = start({ execute: never, cancel: never }, ['APPROVED', 'APPROVED']);
  await s.pass(LIMIT);
  assert.equal(s.outcome(), undefined);
  await s.pass(LIMIT);
  assert.deepEqual(s.outcome(), { status: 'unknown', message: UNKNOWN_MESSAGE['receipt.create'] });
  assert.deepEqual(s.calls, ['propose', 'approve', 'execute', 'get', 'cancel', 'get']);
});

run('the state read hangs too: unknown', async () => {
  const s = start({ execute: never, get: never });
  await s.pass(LIMIT);
  assert.equal(s.outcome(), undefined);
  await s.pass(LIMIT);
  assert.equal(s.outcome().status, 'unknown');
  assert.deepEqual(s.calls, ['propose', 'approve', 'execute', 'get']);
});

run('every call hangs: it still ends, as unknown, with one proposal and one execution', async () => {
  const s = start({ execute: never, cancel: never, get: never });
  for (let i = 0; i < 4; i++) await s.pass(LIMIT);
  assert.equal(s.outcome().status, 'unknown');
  assert.deepEqual([s.count('propose'), s.count('execute')], [1, 1]);
});

run('an answer just before the limit is a normal answer; an execution that succeeds late changes nothing afterwards', async () => {
  let answer!: (v: unknown) => void;
  const s = start({ execute: () => new Promise((r) => (answer = r)) });
  await s.pass(LIMIT - 1);
  answer({ ref: 'r1' });
  await turns();
  assert.deepEqual(s.outcome(), { status: 'done', ref: 'r1' });
  assert.equal(s.count('get'), 0);
  mock.timers.reset();
  let late!: (v: unknown) => void;
  const t = start({ execute: () => new Promise((r) => (late = r)), get: never });
  await t.pass(LIMIT);
  await t.pass(LIMIT);
  const first = t.outcome();
  late({ ref: 'r1' });
  await turns();
  assert.equal(t.outcome(), first);
  assert.equal(t.count('execute'), 1);
});
