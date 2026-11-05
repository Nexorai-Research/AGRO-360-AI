import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { financeProvisioner } from '#finance';
import { SYSTEM_ROLES } from '#identity';
import { postOpeningDue } from '#credit';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the M09 collections API: permissions per role, validation (400), isolation (404), idempotency, the role limit on credit limits, write-off and settlement
// approvals, the hold-release override, the CSV export and the public statement link.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
// The grantor of every role in the test: the union of what the system roles hold (the escalation guard refuses to hand out a permission the grantor lacks).
const ALL_PERMS = new Set(SYSTEM_ROLES.flatMap((r) => r.permissions));

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  admin: string;
  cashier: string;
  keeper: string;
  officer: string;
  manager: string;
  acct: string;
  branchId: string;
  warehouseId: string;
  state: string;
}
let A: F;
let B: F;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
interface Resp {
  status: number;
  headers: Headers;
  body: any;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `PRC${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry()
    .register(identityProvisioner)
    .register(orgProvisioner)
    .register(catalogueProvisioner)
    .register(financeProvisioner)
    .register(customerProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const mk = async (username: string, mobile: string, role: string) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return token({ tid: id, roles: [role] }, sub);
  };
  const f: F = {
    id,
    admin: await mk('owner1', '9000000001', 'franchise_admin'),
    cashier: await mk('cash1', '9000000002', 'cashier'),
    keeper: await mk('keep1', '9000000003', 'inventory_keeper'),
    officer: await mk('buyer1', '9000000004', 'purchase_officer'),
    manager: await mk('mgr1', '9000000005', 'branch_manager'),
    acct: await mk('acct1', '9000000006', 'accountant'),
    branchId: '',
    warehouseId: '',
    state: '27',
  };
  const br = (await call('GET', '/branches', f.admin)).body.items[0];
  f.branchId = br.id;
  f.state = br.stateCode;
  f.warehouseId = (await call('GET', `/warehouses?branchId=${br.id}`, f.admin)).body.items.find((w: any) => w.sellable).id;
  return f;
}

before(async () => {
  db = await createTestDb();
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  A = await franchise();
  B = await franchise();
  // cash is how the receipts and recoveries of these tests are paid
  await db.admin.query(
    `UPDATE org.payment_mode SET enabled = true, ledger_account_id = (SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1010') WHERE tenant_id = $1 AND code = 'CASH'`,
    [A.id],
  );
});
after(async () => {
  await app.close();
  await db.drop();
});

const cust = (over: Record<string, unknown> = {}) => ({
  name: `Farmer ${uuidv7().slice(-6)}`,
  mobile: `9${Math.floor(Math.random() * 1e9)
    .toString()
    .padStart(9, '0')}`,
  village: 'Wadgaon',
  ...over,
});
const OPENING = '2026-06-01'; // inside the franchise financial year; with no default credit days it is due the same day, so overdue today
/** A customer with an opening due (a real receivable with its journal), made through the API plus the M09 port. */
async function debtor(f: F, amount = '5000') {
  const c = (await call('POST', '/customers', f.manager, cust(), key())).body;
  await withTenant(db.app, { tenantId: f.id, actorId: uuidv7(), correlationId: 'seed' }, (tx) =>
    postOpeningDue(tx, { customerId: c.id, branchId: f.branchId, amount, asOnDate: OPENING }),
  );
  return c as { id: string; name: string; version: number };
}
const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const plus = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);

test('permissions: 401 without a token; each collections action belongs to the roles that hold its right', async () => {
  const c = await debtor(A);
  assert.equal((await call('GET', '/credit/tasks', null)).status, 401);
  const probes: [string, string, unknown, string, number][] = [
    // [method, path, body, token, expected]
    ['POST', `/customers/${c.id}/promises`, { amount: '100', promiseDate: plus(5) }, 'cashier', 201],
    ['POST', `/customers/${c.id}/promises`, { amount: '100', promiseDate: plus(5) }, 'keeper', 403],
    ['GET', '/credit/tasks', undefined, 'cashier', 403],
    ['GET', '/credit/tasks', undefined, 'manager', 200],
    ['POST', '/credit/tasks/generate', {}, 'cashier', 403],
    ['POST', '/credit/tasks/generate', {}, 'manager', 200],
    ['GET', '/credit/tasks/efficiency', undefined, 'acct', 403],
    ['GET', '/credit/settings', undefined, 'acct', 200],
    ['PUT', '/credit/settings', { interestFirst: true }, 'manager', 403],
    ['GET', '/credit/reminder-rules', undefined, 'manager', 403],
    ['GET', '/credit/reminder-rules', undefined, 'admin', 200],
    ['GET', '/credit/interest-runs', undefined, 'manager', 403],
    ['GET', '/credit/interest-runs', undefined, 'acct', 200],
    ['POST', '/credit/collections/run', {}, 'acct', 403],
    ['GET', '/cheques', undefined, 'cashier', 403],
    ['GET', '/cheques', undefined, 'acct', 200],
    ['POST', `/cheques/${uuidv7()}/bounce`, { reason: 'x y z' }, 'cashier', 403],
    ['POST', `/cheques/${uuidv7()}/bounce`, { reason: 'x y z' }, 'acct', 404],
    ['POST', '/credit/write-offs', { customerId: c.id, amount: '10', reason: 'unrecoverable', evidence: 'visited the farm twice' }, 'manager', 403],
    ['POST', '/credit/settlements', { customerId: c.id, reason: 'negotiated closing' }, 'acct', 403],
    ['GET', '/credit/write-offs', undefined, 'cashier', 403],
    ['GET', '/credit/write-offs', undefined, 'acct', 200],
    ['POST', `/customers/${c.id}/guarantors`, { relationship: 'neighbour', name: 'Sunil Kale', mobile: '9876543210' }, 'cashier', 403],
    ['POST', `/customers/${c.id}/guarantors`, { relationship: 'neighbour', name: 'Sunil Kale', mobile: '9876543210' }, 'manager', 201],
    ['GET', `/customers/${c.id}/statement`, undefined, 'cashier', 403],
    ['POST', `/customers/${c.id}/statement/share`, {}, 'cashier', 403],
    ['POST', `/customers/${c.id}/statement/share`, {}, 'keeper', 403],
    ['GET', `/customers/${c.id}/statement`, undefined, 'acct', 200],
    ['GET', '/reports/receivables/aging.csv', undefined, 'cashier', 403],
    ['POST', '/receipts/' + uuidv7() + '/unallocate', {}, 'cashier', 403],
    ['POST', '/receipts/' + uuidv7() + '/unallocate', {}, 'acct', 404],
  ];
  const tok = (n: string): string => ({ cashier: A.cashier, keeper: A.keeper, manager: A.manager, acct: A.acct, admin: A.admin })[n]!;
  for (const [m, p, b, who, want] of probes) {
    const r = await call(m, p, tok(who), b, m === 'GET' ? {} : key());
    assert.equal(r.status, want, `${who} ${m} ${p}: ${JSON.stringify(r.body).slice(0, 200)}`);
  }
});

test('validation 400, replay, and another franchise gets 404 for everything of ours', async () => {
  const c = await debtor(A);
  const bad = await call('POST', `/customers/${c.id}/promises`, A.manager, { amount: '100', promiseDate: today() }, key());
  assert.equal(bad.status, 400, 'a promise date must be in the future');
  assert.ok(
    bad.body.errors?.some((e: any) => e.field === 'promiseDate'),
    JSON.stringify(bad.body),
  );
  assert.equal((await call('POST', `/customers/${c.id}/promises`, A.manager, { amount: '0', promiseDate: plus(3) }, key())).status, 400);
  assert.equal(
    (await call('POST', `/customers/${c.id}/promises`, A.manager, { amount: '5', promiseDate: plus(3), owner: 'x' }, key())).status,
    400,
    'unknown fields are refused',
  );
  const body = { amount: '250', promiseDate: plus(7), note: 'after the harvest' };
  const k = key();
  const first = await call('POST', `/customers/${c.id}/promises`, A.manager, body, k);
  const again = await call('POST', `/customers/${c.id}/promises`, A.manager, body, k);
  assert.equal(first.status, 201);
  assert.equal(again.body.id, first.body.id);
  assert.equal(again.headers.get('idempotent-replay'), 'true');
  assert.equal(
    (await call('POST', `/customers/${c.id}/promises`, A.manager, { ...body, amount: '999' }, k)).status >= 400,
    true,
    'same key, other body is refused',
  );
  // validation of the other commands
  assert.equal((await call('POST', '/credit/write-offs', A.admin, { customerId: c.id, amount: '10', reason: 'x', evidence: 'short' }, key())).status, 400);
  assert.equal(
    (await call('PUT', '/credit/settings', A.admin, { interestEnabled: true }, { ...key(), 'If-Match': '"1"' })).status,
    400,
    'interest needs a rate',
  );
  assert.equal(
    (await call('PUT', '/credit/reminder-rules', A.admin, { rules: [{ name: 'x2', offsetDays: 1, channel: 'PIGEON', bodyEn: 'hello there' }] }, key())).status,
    400,
  );
  assert.equal((await call('POST', `/customers/${c.id}/guarantors`, A.manager, { relationship: 'friend', name: 'No Mobile' }, key())).status, 400);
  assert.equal(
    (await call('POST', '/credit/interest-runs', A.admin, { periodTo: '2026-07-31' }, key())).status,
    409,
    'interest is off until the franchise turns it on',
  );
  // franchise B sees nothing of A
  const task = (await call('GET', '/credit/tasks', A.manager)).body.items[0];
  for (const [m, p, b] of [
    ['GET', `/customers/${c.id}/promises`, undefined],
    ['GET', `/customers/${c.id}/guarantors`, undefined],
    ['GET', `/customers/${c.id}/statement`, undefined],
    ['GET', `/customers/${c.id}/hold-history`, undefined],
    ['POST', `/credit/tasks/${task?.id ?? uuidv7()}/outcome`, { outcome: 'PAID' }],
    ['POST', `/credit/promises/${first.body.id}/cancel`, {}],
    ['GET', `/credit/write-offs/${uuidv7()}`, undefined],
  ] as const) {
    const r = await call(m, p, B.admin, b, m === 'GET' ? {} : key());
    assert.ok(r.status === 404, `${m} ${p} -> ${r.status}`);
  }
  assert.equal((await call('GET', '/credit/tasks', B.admin)).body.items.length, 0);
  assert.equal((await call('GET', '/credit/promises', B.admin)).body.items.length, 0);
});

test('follow-up over HTTP: the list is generated, an outcome closes the task, the promise shows on the customer credit review and the 360 view', async () => {
  const c = await debtor(A);
  const gen = await call('POST', '/credit/tasks/generate', A.manager, {}, key());
  assert.equal(gen.status, 200);
  assert.ok(gen.body.created + gen.body.updated >= 1);
  const mine = (await call('GET', `/credit/tasks?status=OPEN`, A.manager)).body.items.find((t: any) => t.customerId === c.id);
  assert.ok(mine, 'an overdue customer has an open task');
  assert.equal(mine.assignedTo, null, 'nobody is the officer of the village: the manager list');
  assert.equal((await call('POST', `/credit/tasks/${mine.id}/outcome`, A.manager, {}, key())).status, 400, 'an outcome is required');
  const done = await call(
    'POST',
    `/credit/tasks/${mine.id}/outcome`,
    A.manager,
    { outcome: 'PROMISE', promiseAmount: '1500', promiseDate: plus(9), note: 'will sell the crop' },
    key(),
  );
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'DONE');
  assert.equal((await call('POST', `/credit/tasks/${mine.id}/outcome`, A.manager, { outcome: 'PAID' }, key())).status, 409, 'closing twice');
  const credit = (await call('GET', `/customers/${c.id}/credit`, A.acct)).body;
  assert.equal(credit.promises.length, 1);
  assert.equal(credit.promises[0].promisedAmount, '1500.0000');
  const v360 = (await call('GET', `/customers/${c.id}/360`, A.manager)).body;
  assert.equal(v360.promises.length, 1, 'promise history is on the customer 360 view');
  const eff = await call('GET', `/credit/tasks/efficiency?from=${today().slice(0, 7)}-01&to=${today()}`, A.manager);
  assert.equal(eff.status, 200);
  assert.ok(eff.body.rows.some((r: any) => r.promise >= 1));
  const dash = await call('GET', `/credit/promises?status=PENDING&dueBy=${plus(30)}`, A.manager);
  assert.ok(dash.body.items.some((p: any) => p.customerId === c.id));
  const mineP = dash.body.items.find((p: any) => p.customerId === c.id);
  const cancelled = await call('POST', `/credit/promises/${mineP.id}/cancel`, A.manager, {}, key());
  assert.equal(cancelled.body.status, 'CANCELLED');
});

test('credit limit over HTTP: the manager is capped by the role limit (credit_limit_amount), the franchise admin is not', async () => {
  const c = (await call('POST', '/customers', A.manager, cust(), key())).body;
  const role = (await call('GET', '/roles', A.admin)).body.items.find((r: any) => r.systemKey === 'branch_manager');
  await db.admin.query(`INSERT INTO identity.role_limit (tenant_id, role_id, limit_key, value) VALUES ($1, $2, 'credit_limit_amount', 20000)`, [A.id, role.id]);
  const over = await call('PUT', `/customers/${c.id}/credit-limit`, A.manager, { creditLimit: '50000' }, { ...key(), 'If-Match': '"1"' });
  assert.equal(over.status, 403, JSON.stringify(over.body));
  assert.equal(over.body.title, 'APPROVAL_REQUIRED');
  const ok = await call('PUT', `/customers/${c.id}/credit-limit`, A.manager, { creditLimit: '20000' }, { ...key(), 'If-Match': '"1"' });
  assert.equal(ok.status, 200);
  const adm = await call('PUT', `/customers/${c.id}/credit-limit`, A.admin, { creditLimit: '50000' }, { ...key(), 'If-Match': '"2"' });
  assert.equal(adm.status, 200, 'the franchise admin may exceed any role limit');
  assert.equal(Number(adm.body.creditLimit), 50000);
  const hist = (await call('GET', `/customers/${c.id}/credit`, A.acct)).body.history;
  assert.equal(hist.length, 2, 'both changes are in the history');
});

test('hold over HTTP: the overdue rule holds the customer, a manager cannot release over the rule, the franchise admin can with a reason; the history shows it', async () => {
  const c = await debtor(A);
  const set = await call('PUT', '/credit/settings', A.admin, { autoHoldEnabled: true, holdOverdueDays: 5 }, { ...key(), 'If-Match': '"1"' });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.version, 2);
  assert.equal((await call('PUT', '/credit/settings', A.admin, { holdOverdueDays: 9 }, { ...key(), 'If-Match': '"1"' })).status, 409, 'stale settings');
  const run = await call('POST', '/credit/collections/run', A.admin, {}, key());
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.ok(run.body.held >= 1);
  assert.equal((await call('GET', `/customers/${c.id}/credit`, A.acct)).body.account.hold, true);
  const seen = await call('GET', `/customers?q=${encodeURIComponent(c.name)}`, A.cashier);
  assert.equal(seen.body.items.find((x: any) => x.id === c.id).creditHold, true, 'the cashier sees the hold badge without any ledger right');
  const rel = await call('POST', `/customers/${c.id}/credit-release`, A.manager, { reason: 'paid by phone' }, key());
  assert.equal(rel.status, 403);
  assert.equal(rel.body.title, 'HOLD_RULE_BREACHED');
  const ok = await call('POST', `/customers/${c.id}/credit-release`, A.admin, { reason: 'owner agreed a payment plan' }, key());
  assert.equal(ok.status, 200);
  assert.equal(ok.body.hold, false);
  const h = (await call('GET', `/customers/${c.id}/hold-history`, A.acct)).body.items;
  assert.deepEqual(
    h.map((x: any) => `${x.action}/${x.source}`),
    ['RELEASE/OVERRIDE', 'HOLD/AUTO'],
  );
  await call('PUT', '/credit/settings', A.admin, { autoHoldEnabled: false }, { ...key(), 'If-Match': '"2"' });
});

test('write-off and settlement over HTTP: the accountant proposes, the franchise admin approves, nobody approves their own; the receivable, the report and the CSV agree', async () => {
  const c = await debtor(A, '4000');
  const made = await call(
    'POST',
    '/credit/write-offs',
    A.acct,
    { customerId: c.id, amount: '1500', reason: 'untraceable', evidence: 'visited three times, phone is off' },
    key(),
  );
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const wo = made.body;
  assert.equal(wo.status, 'PROPOSED');
  assert.equal((await call('POST', `/credit/write-offs/${wo.id}/approve`, A.acct, {}, key())).status, 403, 'the accountant has no approval right');
  const own = await call(
    'POST',
    '/credit/write-offs',
    A.admin,
    { customerId: c.id, amount: '100', reason: 'small balance', evidence: 'not worth chasing at all' },
    key(),
  );
  assert.equal((await call('POST', `/credit/write-offs/${own.body.id}/approve`, A.admin, {}, key())).status, 403, 'two-person rule');
  const ok = await call('POST', `/credit/write-offs/${wo.id}/approve`, A.admin, { note: 'agreed' }, key());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'APPROVED');
  const rec = await call('POST', `/credit/write-offs/${wo.id}/recover`, A.acct, { amount: '200', modeCode: 'CASH', recoveryDate: today() }, key());
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  assert.equal(rec.body.recovered, '200.0000');
  const report = (await call('GET', '/credit/write-offs?status=APPROVED', A.acct)).body;
  assert.ok(report.items.some((i: any) => i.id === wo.id));
  const csv = await call('GET', '/credit/write-offs/export.csv', A.acct);
  assert.equal(csv.status, 200);
  assert.match(String(csv.headers.get('content-type')), /text\/csv/);
  assert.match(csv.body, /^Number,Customer,Amount,Status/);
  assert.ok(String(csv.body).includes(wo.number));
  // what is still open on the customer: 4000 - 1500 = 2500, settle it for good
  const st = await call('POST', '/credit/settlements', A.manager, { customerId: c.id, reason: 'negotiated closing of the account' }, key());
  assert.equal(st.status, 201, JSON.stringify(st.body));
  assert.equal(st.body.discount, '2500.0000');
  assert.equal((await call('POST', `/credit/settlements/${st.body.id}/approve`, A.manager, {}, key())).status, 403, 'not by the person who recorded it');
  const set = await call('POST', `/credit/settlements/${st.body.id}/approve`, A.admin, {}, key());
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const aging = (await call('GET', '/reports/receivables/aging', A.acct)).body;
  assert.ok(!aging.rows.some((r: any) => r.customerId === c.id), 'nothing is owed any more');
  const acsv = await call('GET', '/reports/receivables/aging.csv', A.acct);
  assert.equal(acsv.status, 200);
  assert.match(acsv.body, /^Customer,NOT_DUE,0-30,31-60,61-90,91-180,180\+,Total,Advance on account/);
  assert.match(String(acsv.headers.get('content-disposition')), /receivables-aging-\d{4}-\d{2}-\d{2}\.csv/);
});

test('receipts over HTTP: unallocate and allocate again; a receipt cannot take back more than it gave', async () => {
  const c = await debtor(A, '3000');
  const rc = (
    await call('POST', '/receipts', A.acct, { customerId: c.id, branchId: A.branchId, receiptDate: today(), modeCode: 'CASH', amount: '1000' }, key())
  ).body;
  assert.equal(rc.allocated, '1000.0000');
  const item = rc.allocations[0].receivableId;
  const over = await call('POST', `/receipts/${rc.id}/unallocate`, A.acct, { allocations: [{ receivableId: item, amount: '1000.01' }] }, key());
  assert.equal(over.status, 409);
  const back = await call('POST', `/receipts/${rc.id}/unallocate`, A.acct, {}, key());
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.deepEqual([back.body.onAccount, back.body.allocations.length], ['1000.0000', 0]);
  const re = await call('POST', `/receipts/${rc.id}/allocate`, A.acct, { allocations: [{ receivableId: item, amount: '600' }] }, key());
  assert.equal(re.body.onAccount, '400.0000');
});

test('statement over HTTP: printable HTML in the customer language, a secure link anyone can open until it expires, and nothing for a wrong token', async () => {
  const c = await debtor(A, '1200');
  const html = await call('GET', `/customers/${c.id}/statement.html?language=hi`, A.acct);
  assert.equal(html.status, 200);
  assert.match(String(html.headers.get('content-type')), /text\/html/);
  assert.match(html.body, /खाता विवरण/);
  assert.equal((await call('GET', `/customers/${c.id}/statement?language=xx`, A.acct)).status, 400);
  const share = await call('POST', `/customers/${c.id}/statement/share`, A.acct, { language: 'mr', ttlDays: 3 }, key());
  assert.equal(share.status, 200, JSON.stringify(share.body));
  assert.match(share.body.path, /^\/api\/v1\/public\/statements\/[0-9a-f-]{36}\.[\w-]{20,}$/);
  const open = await call('GET', share.body.path.replace('/api/v1', ''), null);
  assert.equal(open.status, 200);
  assert.match(open.body, /खाते विवरण/);
  assert.match(String(open.headers.get('content-security-policy')), /default-src 'none'/);
  assert.equal((await call('GET', share.body.path.replace('/api/v1', '') + 'x', null)).status, 404);
  assert.equal((await call('GET', '/public/statements/not-a-token', null)).status, 404);
  const sent = await call('POST', `/customers/${c.id}/statement/share`, A.acct, { send: true }, key());
  assert.equal(sent.body.message.status, 'QUEUED', 'queued for WhatsApp through M14 (no provider: it stays queued and says so)');
});
