import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// WP-T3b C2: the unwired browser client of the proposal lifecycle (apps/web/src/assistant-proposals.js). It is run through the app's real api() with the network replaced here, so the
// headers, bodies and error handling are the ones a browser would use. Nothing leaves the process. The answers are shaped as apps/api/src/ai-assistant-writes.controller.ts makes them.

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const REF = '33333333-3333-4333-8333-333333333333';
const HASH = 'a'.repeat(64);
const KEY = 'key-0000000000000001';
const SOON = '2026-11-29T10:10:00.000Z';
const PERSON = 'Ramesh Patil';
const MOBILE = '9876543210';
const TOKEN = 'token-that-must-not-appear';

// ---- the browser stand-ins
const stored: string[] = []; // every write to either storage
const storage = (name: string) => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => (stored.push(`${name}:${k}`), void m.set(k, v)),
    removeItem: (k: string) => void m.delete(k),
  };
};
const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define('location', { origin: 'http://test', search: '', hash: '', pathname: '/' });
define('sessionStorage', storage('session'));
define('localStorage', storage('local'));
let dialogs = 0; // api() opens its own "sign in again" dialog for FRESH_AUTH_REQUIRED
const element = () => ({ append() {}, addEventListener() {}, showModal: () => void dialogs++, close() {}, remove() {} });
define('document', { createElement: element, body: element() });
sessionStorage.setItem('agro360.tokens', JSON.stringify({ access_token: TOKEN, expires_at: Date.now() + 3_600_000 }));
stored.length = 0;

interface Sent {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}
let sent: Sent[] = [];
let answer: () => Response | Promise<Response>;
define('fetch', async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
  sent.push({
    method: init.method,
    path: url.replace(/^.*\/api\/v1/, ''),
    headers: init.headers,
    body: init.body === undefined ? undefined : JSON.parse(init.body),
  });
  return answer();
});
const json = (status: number, data: unknown) => () => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, title: string, extra: Record<string, unknown> = {}) =>
  json(status, { type: `urn:agro360:error:${title}`, title, status, detail: `detail of ${title}`, correlationId: 'server-corr-1', ...extra });

const logged: unknown[][] = [];
for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) console[m] = (...a: unknown[]) => void logged.push(a);

const load = (path: string): Promise<any> => import(path);
await (await load('../../apps/web/src/auth.js')).init();
const P = await load('../../apps/web/src/assistant-proposals.js');
const client = P.createProposalClient();

const proposed = {
  proposalId: ID,
  display: [
    ['Action', 'Add customer'],
    ['Name', PERSON],
    ['Mobile', MOBILE],
  ],
  payloadHash: HASH,
  expiresAt: SOON,
  tier: null,
  stepUp: { required: false, satisfied: true },
};
const view = (over: Record<string, unknown> = {}) => ({
  id: ID,
  action: 'customer.create',
  state: 'PENDING',
  display: proposed.display,
  payloadHash: HASH,
  tier: null,
  branchId: null,
  createdAt: '2026-11-29T10:00:00.000Z',
  expiresAt: SOON,
  approvedAt: null,
  executedAt: null,
  domainRef: null,
  failureCode: null,
  redacted: false,
  ...over,
});
const executed = { result: { ref: REF }, verification: { verified: true, record: { id: REF, code: 'C-1', name: PERSON, mobile: MOBILE } } };

const input = { action: 'customer.create', origin: 'typed', args: { name: PERSON, mobile: MOBILE, village: '' }, idempotencyKey: KEY };
const OPS: Record<string, () => Promise<any>> = {
  propose: () => client.propose(input),
  get: () => client.get(ID),
  approve: () => client.approve(ID, { payloadHash: HASH, idempotencyKey: KEY }),
  execute: () => client.execute(ID, { idempotencyKey: KEY }),
  cancel: () => client.cancel(ID),
};
const reset = (a: typeof answer) => {
  answer = a;
  sent = [];
};
const refusal = async (op: () => Promise<unknown>) => {
  try {
    await op();
  } catch (e: any) {
    assert.equal(e.name, 'ProposalError', String(e));
    return e;
  }
  assert.fail('the call succeeded');
};

// ---------------------------------------------------------------- the requests and the good answers
test('propose: the exact request the server accepts, and a checked, frozen answer', async () => {
  reset(json(201, proposed));
  const out = await client.propose({ ...input, correlationId: 'corr-0000-0001' });
  assert.equal(sent.length, 1);
  const r = sent[0]!;
  assert.deepEqual([r.method, r.path], ['POST', '/assistant/proposals']);
  assert.deepEqual(r.body, { action: 'customer.create', origin: 'typed', arguments: { name: PERSON, mobile: MOBILE } }, 'empty optional fields are left out');
  assert.equal(r.headers['Idempotency-Key'], KEY);
  assert.equal(r.headers['X-Correlation-Id'], 'corr-0000-0001');
  assert.equal(out.correlationId, 'corr-0000-0001');
  assert.deepEqual([out.proposalId, out.payloadHash, out.expiresAt, out.tier, out.stepUp.required], [ID, HASH, SOON, null, false]);
  assert.equal(Object.isFrozen(out) && Object.isFrozen(out.display) && Object.isFrozen(out.display[0]), true);
  assert.equal('approved' in out || 'state' in out || 'executed' in out, false);
});

test('propose: a receipt sends only the five accepted arguments', async () => {
  reset(json(201, { ...proposed, tier: 'T3', stepUp: { required: true, satisfied: false } }));
  const args = { customerId: OTHER, branchId: REF, modeCode: 'CASH', amount: '2500.50', reference: 'R-1' };
  const out = await client.propose({ action: 'receipt.create', origin: 'model', args, idempotencyKey: KEY });
  assert.deepEqual(sent[0]!.body.arguments, args);
  assert.deepEqual({ ...out.stepUp }, { required: true, satisfied: false });
});

test('the browser cannot send who it is, the franchise or the date, nor any unknown argument', async () => {
  reset(json(201, proposed));
  for (const extra of ['tenantId', 'actorId', 'userId', 'franchiseId', 'permissions', 'receiptDate', 'approved'])
    assert.equal((await refusal(() => client.propose({ ...input, args: { ...input.args, [extra]: 'x' } }))).code, 'CLIENT_INPUT', extra);
  for (const bad of [
    { action: 'payment.delete' },
    { origin: 'server' },
    { args: null },
    { idempotencyKey: 'short' },
    { idempotencyKey: undefined },
    { correlationId: 'bad id' },
  ])
    assert.equal((await refusal(() => client.propose({ ...input, ...bad }))).kind, 'input', JSON.stringify(bad));
  assert.equal(sent.length, 0, 'nothing was sent');
});

test('get: every lifecycle state the server can give is passed on as it is', async () => {
  assert.deepEqual([...P.PROPOSAL_STATES], ['PENDING', 'APPROVED', 'EXECUTED', 'FAILED', 'REJECTED', 'SUPERSEDED', 'EXPIRED']);
  for (const state of P.PROPOSAL_STATES) {
    reset(
      json(
        200,
        view(
          state === 'EXECUTED'
            ? { state, domainRef: REF, executedAt: SOON, approvedAt: SOON }
            : { state, failureCode: state === 'FAILED' ? 'DUPLICATE_MOBILE' : null },
        ),
      ),
    );
    const out = await client.get(ID);
    assert.equal(out.state, state);
    assert.deepEqual([sent[0]!.method, sent[0]!.path, sent[0]!.body], ['GET', `/assistant/proposals/${ID}`, undefined]);
    assert.equal(sent[0]!.headers['Idempotency-Key'], undefined);
  }
  reset(json(200, view({ state: 'EXPIRED', redacted: true, display: [] })));
  assert.equal((await client.get(ID)).redacted, true);
});

test('approve: the hash in `confirmation`, the contract path, and an answer that is approval only', async () => {
  reset(json(200, { approvalId: ID, expiresAt: SOON }));
  const out = await client.approve(ID, { payloadHash: HASH, idempotencyKey: KEY });
  assert.deepEqual([sent[0]!.method, sent[0]!.path], ['POST', `/assistant/proposals/${ID}/approval`]);
  assert.deepEqual(sent[0]!.body, { confirmation: { payloadHash: HASH } });
  assert.equal(sent[0]!.headers['Idempotency-Key'], KEY);
  assert.deepEqual(Object.keys(out).sort(), ['approvalId', 'correlationId', 'expiresAt']);
});

test('words are not an approval: yes, haan, ok and other non-hashes send nothing', async () => {
  reset(json(200, { approvalId: ID, expiresAt: SOON }));
  for (const word of ['yes', 'haan', 'ok', 'confirm', 'हाँ', '', undefined, null, true, 'A'.repeat(64), 'a'.repeat(63)])
    assert.equal((await refusal(() => client.approve(ID, { payloadHash: word, idempotencyKey: KEY }))).kind, 'input', String(word));
  assert.equal((await refusal(() => client.approve(ID))).kind, 'input');
  assert.equal(sent.length, 0);
});

test('execute: an empty body, the key, and success only for a verified record', async () => {
  reset(json(200, executed));
  const out = await client.execute(ID, { idempotencyKey: KEY });
  assert.deepEqual([sent[0]!.method, sent[0]!.path, sent[0]!.body], ['POST', `/assistant/proposals/${ID}/execute`, {}]);
  assert.equal(sent[0]!.headers['Idempotency-Key'], KEY);
  assert.equal(out.ref, REF);
  assert.equal(out.record.id, REF);
});

test('cancel: the server must answer REJECTED', async () => {
  reset(json(200, { state: 'REJECTED' }));
  assert.equal((await client.cancel(ID)).state, 'REJECTED');
  assert.deepEqual([sent[0]!.method, sent[0]!.path], ['POST', `/assistant/proposals/${ID}/cancel`]);
});

test('an id that is not an id never reaches a path', async () => {
  reset(json(200, view()));
  for (const bad of ['', 'abc', '../customers', `${ID}/execute`, undefined])
    for (const call of [() => client.get(bad), () => client.cancel(bad), () => client.execute(bad, { idempotencyKey: KEY })])
      assert.equal((await refusal(call)).kind, 'input', String(bad));
  assert.equal(sent.length, 0);
});

// ---------------------------------------------------------------- idempotency and correlation
test('a retry of a step sends the same key and the same request; different steps have different keys', async () => {
  const keys = P.newProposalKeys();
  assert.equal(new Set(Object.values(keys)).size, 3);
  for (const k of Object.values(keys)) assert.match(String(k), /^[A-Za-z0-9._:-]{16,128}$/);
  assert.equal(Object.isFrozen(keys), true);
  reset(() => Promise.reject(new TypeError('offline')));
  await refusal(() => client.execute(ID, { idempotencyKey: keys.execute }));
  answer = json(200, executed);
  await client.execute(ID, { idempotencyKey: keys.execute });
  assert.equal(sent.length, 2, 'the client did not retry by itself');
  assert.deepEqual([sent[0]!.headers['Idempotency-Key'], sent[0]!.body], [sent[1]!.headers['Idempotency-Key'], sent[1]!.body]);
});

test('every call carries a correlation id the server accepts; the answer or the error names it', async () => {
  reset(json(200, view()));
  const a = await client.get(ID);
  const b = await client.get(ID);
  assert.match(sent[0]!.headers['X-Correlation-Id']!, /^[A-Za-z0-9._-]{8,64}$/);
  assert.notEqual(a.correlationId, b.correlationId);
  assert.equal(a.correlationId, sent[0]!.headers['X-Correlation-Id']);
  reset(problem(404, 'NOT_FOUND'));
  assert.equal((await refusal(OPS.get!)).correlationId, 'server-corr-1', "the server's own id wins");
  reset(() => Promise.reject(new TypeError('offline')));
  assert.equal((await refusal(() => client.get(ID, { correlationId: 'corr-0000-0002' }))).correlationId, 'corr-0000-0002');
});

// ---------------------------------------------------------------- errors
const CASES: [number, string, string][] = [
  [400, 'AI_ARGS_INVALID', 'invalid'],
  [401, 'UNAUTHENTICATED', 'signed-out'],
  [403, 'AI_TOOL_DENIED', 'forbidden'],
  [403, 'AI_WRITES_DISABLED', 'forbidden'],
  [404, 'NOT_FOUND', 'not-found'],
  [409, 'PAYLOAD_CHANGED', 'conflict'],
  [422, 'PAYMENT_MODE_DISABLED', 'invalid'],
  [429, 'RATE_LIMITED', 'rate-limit'],
  [500, 'INTERNAL', 'server'],
  [503, 'HTTP_ERROR', 'server'],
];
for (const [status, code, kind] of CASES)
  test(`${status} ${code} is '${kind}' on every call; execute is never reported as not done`, async () => {
    for (const [name, op] of Object.entries(OPS)) {
      reset(problem(status, code));
      const e = await refusal(op);
      assert.deepEqual([e.status, e.code, e.kind, e.operation, e.detail], [status, code, kind, name, `detail of ${code}`]);
      const expected = name === 'get' ? 'not-done' : name === 'execute' || status >= 500 ? 'unknown' : 'not-done';
      assert.equal(e.outcome, expected, `${name} ${status}`);
      assert.equal(sent.length, 1, 'no retry');
    }
  });

test('409: INVALID_TRANSITION carries no state, so none is invented; get() gives the real one', async () => {
  reset(problem(409, 'INVALID_TRANSITION'));
  for (const op of ['approve', 'execute', 'cancel']) {
    const e = await refusal(OPS[op]!);
    assert.deepEqual([e.code, e.kind, e.outcome, 'state' in e], ['INVALID_TRANSITION', 'conflict', 'unknown', false], op);
  }
  reset(json(200, view({ state: 'EXPIRED' })));
  assert.equal((await client.get(ID)).state, 'EXPIRED');
});

test('409: a known state sent by the server is kept; anything else, or any other code, is not', async () => {
  for (const state of P.PROPOSAL_STATES) {
    reset(problem(409, 'INVALID_TRANSITION', { state }));
    const e = await refusal(OPS.execute!);
    assert.deepEqual([e.state, e.outcome], [state, 'unknown'], 'the outcome of execute stays unknown whatever the state says');
  }
  for (const body of [{ state: 'DONE' }, { state: 5 }, { state: null }]) {
    reset(problem(409, 'INVALID_TRANSITION', body));
    assert.equal('state' in (await refusal(OPS.approve!)), false, JSON.stringify(body));
  }
  reset(problem(409, 'PAYLOAD_CHANGED', { state: 'EXECUTED' }));
  assert.equal('state' in (await refusal(OPS.approve!)), false);
});

test('409 idempotency in progress is unknown, not a refusal', async () => {
  for (const code of ['IDEMPOTENCY_IN_PROGRESS', 'IDEMPOTENCY_CONFLICT']) {
    reset(problem(409, code));
    assert.equal((await refusal(OPS.approve!)).outcome, 'unknown', code);
  }
});

test('422: field errors are passed on, and only their field and message', async () => {
  reset(problem(422, 'VALIDATION', { errors: [{ field: 'mobile', message: 'is not valid', value: MOBILE }, 'junk'], stack: 'secret stack' }));
  const e = await refusal(OPS.propose!);
  assert.deepEqual(e.fields, [{ field: 'mobile', message: 'is not valid' }]);
  assert.equal('stack' in e && String(e.stack).includes('secret stack'), false);
  assert.equal('body' in e, false);
});

test('403 FRESH_AUTH_REQUIRED is reported, and the app shows its usual sign-in prompt', async () => {
  const before = dialogs;
  reset(problem(403, 'FRESH_AUTH_REQUIRED'));
  const e = await refusal(OPS.approve!);
  assert.deepEqual([e.code, e.kind, e.outcome], ['FRESH_AUTH_REQUIRED', 'forbidden', 'not-done']);
  assert.equal(dialogs, before + 1);
});

test('a network failure is unknown for anything that changes, and its own message is not carried', async () => {
  for (const [name, op] of Object.entries(OPS)) {
    reset(() => Promise.reject(new TypeError(`failed for ${TOKEN}`)));
    const e = await refusal(op);
    assert.deepEqual([e.kind, e.code, e.status, e.outcome], ['network', 'NETWORK', 0, name === 'get' ? 'not-done' : 'unknown'], name);
    assert.equal(e.message.includes(TOKEN), false);
  }
});

test('an error answer that is not JSON still has a code', async () => {
  reset(() => new Response('<html>bad gateway</html>', { status: 502 }));
  const e = await refusal(OPS.execute!);
  assert.deepEqual([e.code, e.kind, e.outcome], ['HTTP_502', 'server', 'unknown']);
});

test('signed out: nothing is sent', async () => {
  const request = async () => {
    const { ApiError } = await load('../../apps/web/src/api.js');
    throw new ApiError(401, { title: 'You are signed out' });
  };
  const e = await refusal(() => P.createProposalClient({ request }).execute(ID, { idempotencyKey: KEY }));
  assert.deepEqual([e.kind, e.status, e.code], ['signed-out', 401, 'HTTP_401']);
});

// ---------------------------------------------------------------- HTTP success is not proof
const MALFORMED: Record<string, unknown[]> = {
  propose: [
    {},
    { ...proposed, proposalId: 'x' },
    { ...proposed, display: [] },
    { ...proposed, display: [['only one']] },
    { ...proposed, display: [['Amount', 500]] },
    { ...proposed, payloadHash: 'yes' },
    { ...proposed, expiresAt: 'soon' },
    { ...proposed, tier: 'T9' },
    { ...proposed, stepUp: { required: 'true', satisfied: true } },
    { ...proposed, stepUp: undefined },
  ],
  get: [
    {},
    view({ id: OTHER }),
    view({ state: 'DONE' }),
    view({ action: 'x' }),
    view({ redacted: 'no' }),
    view({ state: 'EXECUTED' }),
    view({ state: 'EXECUTED', domainRef: REF }),
    view({ expiresAt: null }),
  ],
  approve: [{}, { approvalId: OTHER, expiresAt: SOON }, { approvalId: ID }, { ok: true }],
  execute: [
    {},
    { ok: true },
    { result: { ref: REF } },
    { verification: executed.verification },
    { ...executed, verification: { verified: false, reason: 'amount differs' } },
    { ...executed, verification: { verified: 'true', record: { id: REF } } },
    { ...executed, verification: { verified: true } },
    { ...executed, verification: { verified: true, record: { id: OTHER } } },
    { result: { ref: '' }, verification: executed.verification },
  ],
  cancel: [{}, { state: 'PENDING' }, { state: 'EXECUTED' }, { cancelled: true }],
};
for (const [name, bodies] of Object.entries(MALFORMED))
  test(`${name}: an unreadable or incomplete 200 is never success`, async () => {
    for (const body of [...bodies, null, [], 'done', 5]) {
      reset(json(200, body));
      const e = await refusal(OPS[name]!);
      assert.deepEqual([e.kind, e.code, e.outcome], ['malformed', 'MALFORMED_RESPONSE', name === 'get' ? 'not-done' : 'unknown'], JSON.stringify(body));
    }
    for (const raw of [() => new Response('OK', { status: 200 }), () => new Response(null, { status: 204 })]) {
      reset(raw);
      assert.equal((await refusal(OPS[name]!)).kind, 'malformed');
    }
  });

// ---------------------------------------------------------------- nothing leaks, nothing is kept
test('errors carry no token and no request data', async () => {
  for (const a of [problem(500, 'INTERNAL'), problem(403, 'AI_TOOL_DENIED'), json(200, { junk: PERSON })]) {
    reset(a);
    const e = await refusal(OPS.propose!);
    const text = JSON.stringify({ ...e, message: e.message, stack: e.stack });
    for (const secret of [TOKEN, PERSON, MOBILE, KEY]) assert.equal(text.includes(secret), false, secret);
  }
});

test('nothing was written to either storage and nothing was logged by all of the above', () => {
  assert.deepEqual(stored, []);
  assert.deepEqual(logged, []);
});

// ---------------------------------------------------------------- the source: unwired, and no side doors
const root = join(import.meta.dirname, '..', '..');
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

// WP-T3b C3 and C4 wired it for customer creation and payments.
test('the client is used only by the assistant panel and its write flow', () => {
  const users = files(join(root, 'apps/web'))
    .filter((f) => /.(js|html|json|webmanifest)$/.test(f) && !f.endsWith('assistant-proposals.js'))
    .filter((f) => /assistant-proposals|createProposalClient|newProposalKeys/.test(readFileSync(f, 'utf8')))
    .map((f) => f.slice(Math.max(f.lastIndexOf('/'), f.lastIndexOf(String.fromCharCode(92))) + 1))
    .sort();
  assert.deepEqual(users, ['assistant-write-flow.js', 'assistant.js'].sort());
});

test('the client has no storage, no console, no token handling and no direct business endpoint', () => {
  const src = strip(readFileSync(join(root, 'apps/web/src/assistant-proposals.js'), 'utf8'));
  for (const banned of [
    /localStorage|sessionStorage|indexedDB|document\.cookie/,
    /console\./,
    /accessToken|Authorization|Bearer/,
    /['"`]\/(customers|receipts)/,
    /\bfetch\(/,
    /ALLOW_CHAT_WRITES|chatWrites/,
  ])
    assert.equal(banned.test(src), false, String(banned));
  assert.deepEqual(
    [...src.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]),
    ['./api.js'],
  );
});
