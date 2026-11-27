import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startAssistantHarness } from './assistant-harness.ts';
import type { Harness } from './assistant-harness.ts';

// WP-T3b over HTTP (real app, real database, fake reasoning provider): propose, approve, execute and cancel assistant business writes. The owner screens' endpoints are used only to
// look at what exists afterwards. Chat writes are ON in the first harness (the test configuration) and OFF in the second (the default of every real server).
let on: Harness;
let off: Harness;
let two: Harness;
const NOW = () => Math.floor(Date.now() / 1000);
before(async () => {
  on = await startAssistantHarness({ allowWrites: true, chatReceiptLimit: '10000', tenants: 2 });
  off = await startAssistantHarness({ allowWrites: false, chatReceiptLimit: '10000' });
  two = await startAssistantHarness({ allowWrites: true });
});
after(async () => {
  await on.close();
  await off.close();
  await two.close();
});

let n = 0;
const call = async (
  h: Harness,
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  key: string | false = `k-${(n += 1)}-${Math.random().toString(16).slice(2)}-pad`,
) => {
  const r = await fetch(`${h.base}/api/v1${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: r.status, json, headers: r.headers };
};
/** A token with a fresh (or chosen) auth_time for a person made by the harness. */
const fresh = (h: Harness, tenant: number, role: string, authTime?: number | null) =>
  h.person(tenant, role).then(async (p) => ({
    ...p,
    fresh: await h.forge({ tid: h.tenants[tenant]!, roles: [role], ...(authTime === null ? {} : { auth_time: authTime ?? NOW() - 30 }) }, p.sub),
  }));

const mobile = (i: number) => `98${String(70000000 + i).padStart(8, '0')}`;
const customerArgs = (i: number) => ({ name: `Chat Customer ${i}`, mobile: mobile(i), village: 'Shirur' });
/** The ledger set-up a receipt needs (accounts, an open year with periods around today, CASH enabled), written straight into the test database like the other suites do. */
async function prepareLedger(h: Harness, tenantIndex: number) {
  const t = h.tenants[tenantIndex]!;
  const q = (text: string, v: unknown[] = []) => h.db.admin.query(text, v);
  const accounts: Array<[string, string, string]> = [
    ['1010', 'Cash in hand', 'ASSET'],
    ['1100', 'Accounts receivable (control)', 'ASSET'],
    ['2300', 'Customer advances', 'LIABILITY'],
    ['4040', 'Settlement discount allowed (contra)', 'INCOME'],
    ['4900', 'Other income', 'INCOME'],
    ['4910', 'Interest on overdue dues', 'INCOME'],
    ['4920', 'Bad debts recovered', 'INCOME'],
    ['5050', 'Bad debts written off', 'EXPENSE'],
  ];
  for (const [c, n, ty] of accounts)
    await q(`INSERT INTO finance.account (tenant_id, id, code, name, type) VALUES ($1, gen_random_uuid(), $2, $3, $4) ON CONFLICT DO NOTHING`, [t, c, n, ty]);
  await q(
    `UPDATE org.payment_mode SET enabled = true, ledger_account_id = (SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1010') WHERE tenant_id = $1 AND code = 'CASH'`,
    [t],
  );
}

const setups = new Map<Harness, Promise<{ admin: { token: string }; branchId: string; customerId: string }>>();
const setup = (h: Harness) => {
  if (!setups.has(h)) setups.set(h, setup1(h));
  return setups.get(h)!;
};
async function setup1(h: Harness) {
  const admin = await h.person(0, 'franchise_admin');
  const branches = await call(h, 'GET', '/branches', admin.token, undefined, false);
  assert.equal(branches.status, 200, JSON.stringify(branches.json));
  const branchId: string = branches.json.items[0].id;
  const c = await call(h, 'POST', '/customers', admin.token, { name: 'Existing Payer', mobile: mobile(900) });
  assert.equal(c.status, 201, JSON.stringify(c.json));
  return { admin, branchId, customerId: c.json.id as string };
}
const customersWithMobile = async (h: Harness, token: string, m: string) =>
  (await call(h, 'GET', `/customers?q=${m}&limit=10`, token, undefined, false)).json.items.length as number;
const proposeCustomer = (h: Harness, token: string, i: number) =>
  call(h, 'POST', '/assistant/proposals', token, { action: 'customer.create', origin: 'model', arguments: customerArgs(i) });
const approve = (h: Harness, token: string, id: string, payloadHash: unknown) =>
  call(h, 'POST', `/assistant/proposals/${id}/approval`, token, { confirmation: { payloadHash } });
const execute = (h: Harness, token: string, id: string, key?: string) => call(h, 'POST', `/assistant/proposals/${id}/execute`, token, {}, key);

test('customer: propose, approve the exact hash, execute once; a repeat and another key create nothing more', async () => {
  const me = await fresh(on, 0, 'branch_manager');
  const p = await proposeCustomer(on, me.token, 1);
  assert.equal(p.status, 201, JSON.stringify(p.json));
  assert.deepEqual(p.json.display.map((r: string[]) => r[0]).slice(0, 3), ['Action', 'Name', 'Mobile'], 'the rows are built by the server');
  assert.equal(await customersWithMobile(on, me.token, mobile(1)), 0, 'a proposal creates nothing');
  const a = await approve(on, me.token, p.json.proposalId, p.json.payloadHash);
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(a.json.approvalId, p.json.proposalId);
  assert.equal(await customersWithMobile(on, me.token, mobile(1)), 0, 'an approval creates nothing');
  const key = 'exec-key-0000000000000001';
  const e = await execute(on, me.token, p.json.proposalId, key);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  assert.equal(e.json.verification.verified, true);
  assert.equal(await customersWithMobile(on, me.token, mobile(1)), 1);
  const same = await execute(on, me.token, p.json.proposalId, key);
  assert.equal(same.status, 200);
  assert.equal(same.headers.get('Idempotent-Replay'), 'true');
  const other = await execute(on, me.token, p.json.proposalId, 'exec-key-0000000000000002');
  assert.equal(other.status, 200, 'another key is a replay of the proposal, not a second write');
  assert.equal(await customersWithMobile(on, me.token, mobile(1)), 1, 'exactly one customer whatever the keys');
  const got = await call(on, 'GET', `/assistant/proposals/${p.json.proposalId}`, me.token, undefined, false);
  assert.deepEqual([got.status, got.json.state], [200, 'EXECUTED']);
  assert.equal((await approve(on, me.token, p.json.proposalId, p.json.payloadHash)).status, 409, 'an executed proposal cannot be approved again');
});

test('the request cannot choose what is shown, who it is, or the date: closed schema, server-built rows, server-dated receipts', async () => {
  const me = await fresh(on, 0, 'branch_manager');
  const { branchId, customerId } = await setup(on);
  const withDisplay = await call(on, 'POST', '/assistant/proposals', me.token, {
    action: 'customer.create',
    origin: 'model',
    arguments: customerArgs(2),
    display: [['Name', 'x']],
  });
  assert.equal(withDisplay.status, 400, 'a display sent by the caller is refused, not trusted');
  for (const field of ['tenantId', 'actorId', 'permissions', 'branchScope'])
    assert.equal(
      (await call(on, 'POST', '/assistant/proposals', me.token, { action: 'customer.create', origin: 'model', arguments: customerArgs(3), [field]: 'x' }))
        .status,
      400,
      field,
    );
  const dated = await call(on, 'POST', '/assistant/proposals', me.token, {
    action: 'receipt.create',
    origin: 'typed',
    arguments: { customerId, branchId, modeCode: 'CASH', amount: 100, receiptDate: '2020-01-01' },
  });
  assert.equal(dated.status, 400, 'the receipt date is not an argument');
  const ok = await call(on, 'POST', '/assistant/proposals', me.token, {
    action: 'receipt.create',
    origin: 'typed',
    arguments: { customerId, branchId, modeCode: 'CASH', amount: 100 },
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  const rows = Object.fromEntries(ok.json.display as string[][]);
  assert.equal(rows.Customer, `Existing Payer (${mobile(900)})`, 'the customer line comes from the system of record');
  assert.equal(rows.Date, new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), 'dated by the server (India calendar day)');
  assert.deepEqual(ok.json.stepUp, { required: true, satisfied: false }, 'this token has no auth_time: the step-up is not satisfied');
});

test('an owning-function refusal is recorded as FAILED with its own code and creates nothing (here: payment mode CASH not yet enabled)', async () => {
  const { branchId, customerId } = await setup(on);
  const me = await fresh(on, 0, 'branch_manager');
  const p = await call(on, 'POST', '/assistant/proposals', me.token, {
    action: 'receipt.create',
    origin: 'typed',
    arguments: { customerId, branchId, modeCode: 'CASH', amount: 10 },
  });
  assert.equal(p.status, 201, JSON.stringify(p.json));
  assert.equal((await approve(on, me.fresh, p.json.proposalId, p.json.payloadHash)).status, 200);
  const e = await execute(on, me.fresh, p.json.proposalId);
  assert.deepEqual([e.status, e.json.title], [422, 'PAYMENT_MODE_DISABLED'], 'the owner module refused; its own code is returned');
  const got = await call(on, 'GET', `/assistant/proposals/${p.json.proposalId}`, me.token, undefined, false);
  assert.deepEqual([got.json.state, got.json.failureCode], ['FAILED', 'PAYMENT_MODE_DISABLED']);
  const list = await call(on, 'GET', `/receipts?customerId=${customerId}&limit=20`, me.token, undefined, false);
  assert.equal(list.json.items.length, 0, 'no receipt exists');
  assert.equal(
    (await execute(on, me.fresh, p.json.proposalId, 'a-brand-new-key-0000000')).json.title,
    'INVALID_TRANSITION',
    'a failed proposal is not retried; a new one is needed',
  );
});

test('receipt: a limit, a strict step-up, then exactly one verified receipt', async () => {
  await prepareLedger(on, 0);
  const { branchId, customerId } = await setup(on);
  const me = await fresh(on, 0, 'branch_manager');
  const prop = (amount: unknown, token = me.token) =>
    call(on, 'POST', '/assistant/proposals', token, {
      action: 'receipt.create',
      origin: 'typed',
      arguments: { customerId, branchId, modeCode: 'CASH', amount },
    });
  const over = await prop(10000.01);
  assert.deepEqual([over.status, over.json.title], [403, 'AI_TOOL_DENIED'], 'above the owner limit');
  const p = await prop('2500.50');
  assert.equal(p.status, 201, JSON.stringify(p.json));
  // no auth_time at all, a stale one: never satisfy the step-up
  const noClaim = await approve(on, me.token, p.json.proposalId, p.json.payloadHash);
  assert.deepEqual([noClaim.status, noClaim.json.title], [403, 'FRESH_AUTH_REQUIRED'], 'a token without auth_time cannot approve a receipt');
  const staleTok = await on.forge({ tid: on.tenants[0]!, roles: ['branch_manager'], auth_time: NOW() - 7200 }, me.sub);
  assert.equal((await approve(on, staleTok, p.json.proposalId, p.json.payloadHash)).json.title, 'FRESH_AUTH_REQUIRED', 'a stale sign-in');
  assert.equal((await execute(on, me.fresh, p.json.proposalId)).status, 409, 'not approved yet');
  const a = await approve(on, me.fresh, p.json.proposalId, p.json.payloadHash);
  assert.equal(a.status, 200, JSON.stringify(a.json));
  const e = await execute(on, me.fresh, p.json.proposalId);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  assert.equal(e.json.verification.verified, true);
  const receipts = await call(on, 'GET', `/receipts?customerId=${customerId}&limit=20`, me.token, undefined, false);
  assert.equal(receipts.json.items.filter((r: { amount: string }) => Number(r.amount) === 2500.5).length, 1, 'exactly one receipt of that amount');
  assert.equal((await execute(on, me.fresh, p.json.proposalId)).status, 200, 'a repeat is a replay');
  assert.equal(
    (await call(on, 'GET', `/receipts?customerId=${customerId}&limit=20`, me.token, undefined, false)).json.items.length,
    receipts.json.items.length,
    'and writes nothing',
  );
});

test('a wrong hash is refused and recorded; a different person, franchise or role gets nothing', async () => {
  const me = await fresh(on, 0, 'branch_manager');
  const p = await proposeCustomer(on, me.token, 10);
  const wrong = await approve(on, me.token, p.json.proposalId, 'f'.repeat(64));
  assert.deepEqual([wrong.status, wrong.json.title], [409, 'PAYLOAD_CHANGED']);
  const colleague = await fresh(on, 0, 'franchise_admin');
  assert.equal(
    (await call(on, 'GET', `/assistant/proposals/${p.json.proposalId}`, colleague.token, undefined, false)).status,
    404,
    'another person in the franchise',
  );
  assert.equal((await approve(on, colleague.token, p.json.proposalId, p.json.payloadHash)).status, 404);
  assert.equal((await execute(on, colleague.token, p.json.proposalId)).status, 404);
  const elsewhere = await fresh(on, 1, 'branch_manager');
  assert.equal((await call(on, 'GET', `/assistant/proposals/${p.json.proposalId}`, elsewhere.token, undefined, false)).status, 404, 'another franchise');
  assert.equal((await call(on, 'POST', `/assistant/proposals/${p.json.proposalId}/cancel`, elsewhere.token, {}, false)).status, 404);
  assert.equal((await call(on, 'GET', `/assistant/proposals/${p.json.proposalId}`, null, undefined, false)).status, 401, 'no sign-in');
  const events = await on.db.admin.query(`SELECT event FROM ai.assistant_write_proposal_event WHERE proposal_id = $1 ORDER BY at`, [p.json.proposalId]);
  assert.deepEqual(
    events.rows.map((r) => r.event),
    ['propose', 'approve_refused'],
  );
  assert.equal((await approve(on, me.token, p.json.proposalId, p.json.payloadHash)).status, 200, 'the right hash still works');
});

test('permissions are the existing ones: ai.assistant.use plus the tool permission; no role was widened', async () => {
  const cashier = await on.person(0, 'cashier');
  assert.equal((await on.rolePermissions(0, 'cashier')).has('ai.assistant.use'), false, 'the cashier still does not hold ai.assistant.use');
  assert.equal(
    (await proposeCustomer(on, cashier.token, 20)).status,
    403,
    'a cashier cannot use the chat writes until the owner decides to grant ai.assistant.use',
  );
  const accountant = await on.person(0, 'accountant');
  const noTool = await proposeCustomer(on, accountant.token, 21);
  assert.deepEqual([noTool.status, noTool.json.title], [403, 'AI_TOOL_DENIED'], 'ai.assistant.use without customer.create');
  const keeper = await on.person(0, 'inventory_keeper');
  assert.equal((await proposeCustomer(on, keeper.token, 22)).json.title, 'AI_TOOL_DENIED');
  const rows = await on.db.admin.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND actor_id IN ($2, $3, $4)`, [
    on.tenants[0],
    cashier.userId,
    accountant.userId,
    keeper.userId,
  ]);
  assert.equal(rows.rowCount, 0, 'refused proposals leave no row');
});

test('a missing Idempotency-Key, an unknown action and a cancelled proposal are refused; cancel is idempotent', async () => {
  const me = await fresh(on, 0, 'branch_manager');
  const noKey = await call(on, 'POST', '/assistant/proposals', me.token, { action: 'customer.create', origin: 'model', arguments: customerArgs(30) }, false);
  assert.ok(noKey.status >= 400 && noKey.status < 500, `no key: ${noKey.status}`);
  assert.equal(
    (await call(on, 'POST', '/assistant/proposals', me.token, { action: 'payment.delete', origin: 'model', arguments: {} })).status,
    400,
    'an unknown action',
  );
  const p = await proposeCustomer(on, me.token, 31);
  assert.equal((await approve(on, me.token, p.json.proposalId, p.json.payloadHash)).status, 200);
  const c1 = await call(on, 'POST', `/assistant/proposals/${p.json.proposalId}/cancel`, me.token, {}, false);
  const c2 = await call(on, 'POST', `/assistant/proposals/${p.json.proposalId}/cancel`, me.token, {}, false);
  assert.deepEqual([c1.status, c1.json.state, c2.status, c2.json.state], [200, 'REJECTED', 200, 'REJECTED']);
  const e = await execute(on, me.token, p.json.proposalId);
  assert.deepEqual([e.status, e.json.title], [409, 'INVALID_TRANSITION'], 'a cancelled proposal never executes');
  assert.equal(await customersWithMobile(on, me.token, mobile(31)), 0, 'and nothing was created');
});

test('a second proposal supersedes the first, which can then never be executed', async () => {
  const me = await fresh(on, 0, 'branch_manager');
  const first = await proposeCustomer(on, me.token, 40);
  assert.equal((await approve(on, me.token, first.json.proposalId, first.json.payloadHash)).status, 200);
  const second = await proposeCustomer(on, me.token, 41);
  assert.equal(second.status, 201);
  const e = await execute(on, me.token, first.json.proposalId);
  assert.deepEqual([e.status, e.json.title], [409, 'INVALID_TRANSITION']);
  assert.equal(await customersWithMobile(on, me.token, mobile(40)), 0);
});

test('with the switch OFF (the default of every real server) nothing can be proposed, approved or executed, and capabilities say so', async () => {
  const me = await fresh(off, 0, 'branch_manager');
  const caps = await call(off, 'GET', '/assistant/capabilities', me.token, undefined, false);
  assert.deepEqual(caps.json, { chatWrites: false, approvalRequired: false });
  const p = await proposeCustomer(off, me.token, 50);
  assert.deepEqual([p.status, p.json.title], [403, 'AI_WRITES_DISABLED']);
  const fake = '00000000-0000-4000-8000-000000000001';
  assert.equal((await approve(off, me.token, fake, 'a'.repeat(64))).json.title, 'AI_WRITES_DISABLED');
  assert.equal((await execute(off, me.token, fake)).json.title, 'AI_WRITES_DISABLED');
  const rows = await off.db.admin.query(`SELECT count(*)::int AS n FROM ai.assistant_write_proposal`);
  assert.equal(rows.rows[0].n, 0, 'nothing was stored');
  const onCaps = await call(on, 'GET', '/assistant/capabilities', (await fresh(on, 0, 'cashier')).token, undefined, false);
  assert.deepEqual(onCaps.json, { chatWrites: true, approvalRequired: true });
});

test('a server with chat writes ON but no receipt limit configured refuses every chat receipt (fail closed)', async () => {
  const { admin } = await setup(two);
  const branchId = (await call(two, 'GET', '/branches', admin.token, undefined, false)).json.items[0].id;
  const c = (await call(two, 'GET', '/customers?limit=1', admin.token, undefined, false)).json.items[0].id;
  const r = await call(two, 'POST', '/assistant/proposals', admin.token, {
    action: 'receipt.create',
    origin: 'typed',
    arguments: { customerId: c, branchId, modeCode: 'CASH', amount: 1 },
  });
  assert.deepEqual([r.status, r.json.title], [403, 'AI_TOOL_DENIED']);
});

test('a duplicate customer asked for through chat is refused by the owner module exactly as on the screen: FAILED, its own code, nothing created', async () => {
  await setup(on);
  const me = await fresh(on, 0, 'branch_manager');
  const dup = await call(on, 'POST', '/assistant/proposals', me.token, {
    action: 'customer.create',
    origin: 'model',
    arguments: { name: 'Someone Else', mobile: mobile(900) },
  });
  assert.equal(dup.status, 201, 'the proposal is valid; the duplicate is the owner module concern at execution');
  assert.equal((await approve(on, me.token, dup.json.proposalId, dup.json.payloadHash)).status, 200);
  const e = await execute(on, me.token, dup.json.proposalId);
  assert.deepEqual([e.status, e.json.title], [409, 'DUPLICATE_MOBILE']);
  assert.equal((await call(on, 'GET', `/assistant/proposals/${dup.json.proposalId}`, me.token, undefined, false)).json.state, 'FAILED');
  assert.equal(await customersWithMobile(on, me.token, mobile(900)), 1, 'still exactly the one existing customer');
});

test('idempotency is bound to the person: a colleague who repeats the same key and the same request gets no replay of another person stored answer', async () => {
  const owner = await fresh(on, 0, 'branch_manager');
  const colleague = await fresh(on, 0, 'franchise_admin');
  const proposeKey = 'shared-key-propose-0000001';
  const body = { action: 'customer.create', origin: 'model', arguments: customerArgs(60) };
  const p = await call(on, 'POST', '/assistant/proposals', owner.token, body, proposeKey);
  assert.equal(p.status, 201);
  // the colleague repeats the identical request with the identical key: it must be a NEW proposal of their own, not the owner's stored answer
  const again = await call(on, 'POST', '/assistant/proposals', colleague.token, body, proposeKey);
  assert.equal(again.status, 201);
  assert.notEqual(again.json.proposalId, p.json.proposalId, 'the owner proposal id and hash were not replayed to another person');
  assert.equal(again.headers.get('Idempotent-Replay'), null);
  assert.equal((await approve(on, owner.token, p.json.proposalId, p.json.payloadHash)).status, 200);
  const execKey = 'shared-key-execute-0000001';
  assert.equal((await execute(on, owner.token, p.json.proposalId, execKey)).status, 200);
  const stolen = await execute(on, colleague.token, p.json.proposalId, execKey);
  assert.equal(stolen.status, 404, 'the stored result (a customer name and mobile) is not replayed to another person');
  assert.equal(stolen.json.verification, undefined);
  const own = await execute(on, owner.token, p.json.proposalId, execKey);
  assert.equal(own.headers.get('Idempotent-Replay'), 'true', 'the owner still gets their own replay');
});

test('idempotency per person, the full matrix: same person and same request replays; same key with another request is refused; a retry after an error runs again; the stored answer sits under the person scope', async () => {
  const me = await fresh(on, 0, 'branch_manager');
  const other = await fresh(on, 0, 'franchise_admin');
  const key = 'matrix-key-propose-000001';
  const body = { action: 'customer.create', origin: 'model', arguments: customerArgs(70) };
  const first = await call(on, 'POST', '/assistant/proposals', me.token, body, key);
  assert.equal(first.status, 201);
  // same person, same request, same key: the stored answer, flagged as a replay, no second proposal
  const replay = await call(on, 'POST', '/assistant/proposals', me.token, body, key);
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('Idempotent-Replay'), 'true');
  assert.equal(replay.json.proposalId, first.json.proposalId);
  assert.equal((await on.db.admin.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE actor_id = $1`, [me.sub])).rowCount, 1, 'one proposal, not two');
  // same person, same key, a different request: refused, never silently replayed
  const conflict = await call(on, 'POST', '/assistant/proposals', me.token, { ...body, arguments: customerArgs(71) }, key);
  assert.deepEqual([conflict.status, conflict.json.title], [422, 'IDEMPOTENCY_KEY_REUSED']);
  // another person, same key, same request: their own record, never the stored answer of the first
  const theirs = await call(on, 'POST', '/assistant/proposals', other.token, body, key);
  assert.equal(theirs.status, 201);
  assert.equal(theirs.headers.get('Idempotent-Replay'), null);
  assert.notEqual(theirs.json.proposalId, first.json.proposalId);
  // another person, same key, a CONFLICTING request: their own scope again, so no cross-person signal about the other person's request
  const theirsOther = await call(on, 'POST', '/assistant/proposals', other.token, { ...body, arguments: customerArgs(72) }, key);
  assert.equal(theirsOther.json.title, 'IDEMPOTENCY_KEY_REUSED', 'conflicts are judged against their own earlier request only');
  // a retry after an error that rolled back runs again (nothing was stored for the failed attempt)
  const key2 = 'matrix-key-approval-00001';
  const wrong = await call(
    on,
    'POST',
    `/assistant/proposals/${first.json.proposalId}/approval`,
    me.token,
    { confirmation: { payloadHash: 'e'.repeat(64) } },
    key2,
  );
  assert.equal(wrong.status, 409, 'a wrong hash is an answer, stored under the key');
  const retryOk = await call(
    on,
    'POST',
    `/assistant/proposals/${first.json.proposalId}/approval`,
    me.token,
    { confirmation: { payloadHash: first.json.payloadHash } },
    'matrix-key-approval-00002',
  );
  assert.equal(retryOk.status, 200, 'with a new key and the right hash it goes through');
  // confidentiality of what is stored: every stored answer of this feature sits under a scope that names the person, so the same key from another person is another record
  const scopes = await on.db.admin.query<{ scope: string }>(
    `SELECT DISTINCT scope FROM shared.idempotency_record WHERE tenant_id = $1 AND scope LIKE 'ai.assistant.%'`,
    [on.tenants[0]],
  );
  assert.ok(scopes.rows.length > 0);
  for (const r of scopes.rows) assert.match(r.scope, /^ai\.assistant\.(propose|approve|execute):[0-9a-f-]{36}$/, r.scope);
  assert.ok(scopes.rows.some((r) => r.scope.endsWith(me.sub)) && scopes.rows.some((r) => r.scope.endsWith(other.sub)), 'both people have their own scope');
});
