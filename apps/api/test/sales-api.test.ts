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
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Sales, Customer and Credit API (M07 / M08 / M09): permissions per role, validation, idempotency, isolation, the public share link.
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

test('permissions: 401 without a token; the cashier registers customers but cannot manage categories, credit limits, cancel invoices or close the day; the auditor only reads', async () => {
  assert.equal((await call('GET', '/customers', null)).status, 401);
  assert.equal((await call('GET', '/customers', A.cashier)).status, 200);
  assert.equal((await call('POST', '/customers', A.cashier, cust(), key())).status, 201);
  for (const [m, p, b] of [
    ['POST', '/customer-categories', { name: 'VIP' }],
    ['POST', '/credit/terms', { name: 'N', kind: 'NET_DAYS', days: 10 }],
    ['POST', `/sales/invoices/${uuidv7()}/cancel`, { reason: 'wrong customer' }],
    ['POST', '/pos/day-end', {}],
    ['PATCH', '/sales/settings', {}],
  ] as const)
    assert.equal((await call(m, p, A.cashier, b, key())).status, 403, `cashier ${m} ${p}`);
  assert.equal((await call('GET', '/reports/sales-register', A.cashier)).status, 403, 'a cashier does not read the register');
  assert.equal((await call('GET', '/reports/sales-register', A.acct)).status, 200);
  assert.equal((await call('GET', '/reports/receivables/aging', A.acct)).status, 200);
  assert.equal((await call('GET', '/reports/receivables/aging', A.cashier)).status, 403);
  assert.equal((await call('POST', '/customers', A.keeper, cust(), key())).status, 403, 'the stock keeper has no customer rights');
  assert.equal((await call('POST', '/sales/invoices', A.acct, {}, key())).status, 403, 'an accountant cannot bill at the counter');
});

test('customers over HTTP: validation 400, duplicate mobile 409, quick add, optimistic lock, replay, consent default, cross-franchise 404', async () => {
  const bad = await call('POST', '/customers', A.cashier, { name: 'A', mobile: '123' }, key());
  assert.equal(bad.status, 400);
  assert.ok(
    bad.body.errors?.some((e: any) => e.field === 'mobile'),
    JSON.stringify(bad.body),
  );
  assert.equal((await call('POST', '/customers', A.cashier, { ...cust(), role: 'admin' }, key())).status, 400, 'unknown fields are refused');
  const body = cust();
  const k = key();
  const first = await call('POST', '/customers', A.cashier, body, k);
  const replay = await call('POST', '/customers', A.cashier, body, k);
  assert.equal(first.status, 201);
  assert.equal(replay.body.id, first.body.id);
  assert.equal(replay.headers.get('idempotent-replay'), 'true');
  const dup = await call('POST', '/customers', A.cashier, cust({ mobile: body.mobile }), key());
  assert.equal(dup.status, 409);
  const quick = await call('POST', '/customers/quick', A.cashier, { name: 'Quick Farmer', mobile: '9811111111', village: 'Khed' }, key());
  assert.equal(quick.status, 201);
  assert.equal(quick.body.categoryName, 'Small Farmer', 'the provisioner seeded the default categories');
  const stale = await call('PATCH', `/customers/${first.body.id}`, A.manager, { village: 'Pune' }, { ...key(), 'If-Match': '"99"' });
  assert.equal(stale.status, 409);
  const ok = await call('PATCH', `/customers/${first.body.id}`, A.manager, { village: 'Pune' }, { ...key(), 'If-Match': `"${first.body.version}"` });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.village, 'Pune');
  const cons = await call('GET', `/customers/${first.body.id}/consents`, A.cashier);
  assert.equal(cons.body.current.find((c: any) => c.purpose === 'PROMOTIONAL' && c.channel === 'SMS').granted, false);
  assert.equal((await call('GET', `/customers/${first.body.id}`, B.admin)).status, 404, 'another franchise cannot see the customer');
  assert.equal((await call('GET', `/customers/${first.body.id}/360`, A.manager)).status, 200);
});

test('credit over HTTP: the manager sets a limit and a hold, the accountant reads the ledger, receipts need a valid mode and cheque details', async () => {
  const c = (await call('POST', '/customers', A.manager, cust(), key())).body;
  const lim = await call('PUT', `/customers/${c.id}/credit-limit`, A.manager, { creditLimit: '5000' }, { ...key(), 'If-Match': '"1"' });
  assert.equal(lim.status, 200, JSON.stringify(lim.body));
  assert.equal(Number(lim.body.creditLimit), 5000);
  assert.equal((await call('PUT', `/customers/${c.id}/credit-limit`, A.manager, { creditLimit: '-1' }, { ...key(), 'If-Match': '"2"' })).status, 400);
  const hold = await call('POST', `/customers/${c.id}/credit-hold`, A.manager, { reason: 'cheque bounced' }, key());
  assert.equal(hold.body.hold, true);
  assert.equal((await call('POST', `/customers/${c.id}/credit-hold`, A.manager, {}, key())).status, 400, 'a hold needs a reason');
  assert.equal((await call('GET', `/customers/${c.id}/ledger`, A.acct)).status, 200);
  assert.equal((await call('GET', `/customers/${c.id}/ledger`, A.cashier)).status, 403);
  const rb = { customerId: c.id, branchId: A.branchId, receiptDate: '2026-06-15', amount: '10' };
  assert.equal((await call('POST', '/receipts', A.acct, { ...rb, modeCode: 'CREDIT' }, key())).status, 400);
  assert.equal((await call('POST', '/receipts', A.acct, { ...rb, modeCode: 'CHEQUE' }, key())).status, 400, 'cheque details are required');
});

test('sales over HTTP: unknown fields and a missing branch are 400, the share link of a wrong token is a plain 404, the settings round-trip', async () => {
  const noBranch = await call('POST', '/sales/invoices/preview', A.cashier, { lines: [] });
  assert.equal(noBranch.status, 400);
  const unknown = await call('POST', '/sales/invoices/preview', A.cashier, { branchId: A.branchId, invoiceDate: '2026-06-15', total: '1', lines: [] });
  assert.equal(unknown.status, 400);
  assert.equal(
    (await call('POST', '/sales/invoices', A.cashier, { branchId: A.branchId, invoiceDate: '2026-06-15', lines: [] })).status >= 400,
    true,
    'an Idempotency-Key is required',
  );
  assert.equal((await call('GET', '/public/invoices/not-a-token', null)).status, 404);
  assert.equal((await call('GET', `/public/invoices/${A.id}.${'x'.repeat(30)}`, null)).status, 404);
  const s = await call('GET', '/sales/settings', A.cashier);
  assert.equal(s.status, 200);
  const upd = await call('PATCH', '/sales/settings', A.admin, { returnWindowDays: 30 }, { ...key(), 'If-Match': `"${s.body.version}"` });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.returnWindowDays, 30);
  assert.equal((await call('GET', '/sales/invoices', B.cashier)).body.items.length, 0, 'franchise B sees none of A');
  assert.equal((await call('GET', `/sales/invoices/${uuidv7()}`, A.manager)).status, 404);
});

test('day-end over HTTP (UC-132): the day can be previewed before it is closed, closing it lists it with its figures, a second close is refused, a cashier cannot preview', async () => {
  const day = '2026-01-05';
  const q = `?branchId=${A.branchId}&businessDate=${day}`;
  assert.equal((await call('GET', `/pos/day-end${q}`, A.cashier)).status, 403);
  const pv = await call('GET', `/pos/day-end${q}`, A.admin);
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.equal(pv.body.preview.businessDate, day);
  assert.equal(pv.body.preview.invoices, '0');
  for (const k of [
    'byTender',
    'cashDeposited',
    'cashDeposits',
    'cancelledValue',
    'returnsValue',
    'creditSales',
    'openShifts',
    'closedShifts',
    'cashDifference',
  ])
    assert.ok(k in pv.body.preview, `the summary has ${k}`);
  assert.ok(!Object.keys(pv.body.preview).some((k) => k.includes('_')), 'one naming style');
  assert.equal((await call('GET', `/pos/day-end?branchId=${A.branchId}&businessDate=not-a-date`, A.admin)).status, 400);
  const closed = await call('POST', '/pos/day-end', A.admin, { branchId: A.branchId, businessDate: day, note: 'quiet day' }, key());
  assert.equal(closed.status, 201, JSON.stringify(closed.body));
  const list = await call('GET', `/pos/day-end?branchId=${A.branchId}`, A.admin);
  const row = list.body.items.find((d: any) => d.businessDate === day);
  assert.ok(row, JSON.stringify(list.body));
  assert.equal(row.note, 'quiet day');
  assert.equal(row.summary.invoices, '0');
  assert.equal((await call('POST', '/pos/day-end', A.admin, { branchId: A.branchId, businessDate: day }, key())).status, 409);
  assert.equal((await call('GET', `/pos/day-end${q}`, B.admin)).status, 404, 'another franchise cannot see this branch');
});

test('invoice fields added for loyalty redemption and the overdue override are accepted by the HTTP whitelist (a field the whitelist forgets is a silent 400)', async () => {
  for (const f of [{ redeemPoints: 1 }, { confirmOverdue: true }, { creditOverrideReason: 'known customer' }, { reservationId: uuidv7() }]) {
    const r = await call('POST', '/sales/invoices', A.cashier, { branchId: A.branchId, invoiceDate: '2026-06-15', lines: [], ...f }, key());
    assert.ok(!JSON.stringify(r.body).includes('not an accepted field'), `${Object.keys(f)[0]} must be an accepted field, got ${JSON.stringify(r.body)}`);
  }
  const unknown = await call('POST', '/sales/invoices', A.cashier, { branchId: A.branchId, invoiceDate: '2026-06-15', lines: [], total: '1' }, key());
  assert.ok(JSON.stringify(unknown.body).includes('not an accepted field'), 'a client-supplied total is still refused');
});

test('customer adjustments over HTTP: the admin posts and lists them, a repeat of the same Idempotency-Key posts once, the cashier is refused, a wrong account is 400', async () => {
  const c = (await call('POST', '/customers', A.manager, cust(), key())).body;
  const k = key();
  const body = { customerId: c.id, branchId: A.branchId, kind: 'DEBIT', amount: '25.00', accountCode: '4910', reason: 'service charge' };
  const first = await call('POST', '/credit/adjustments', A.admin, body, k);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const again = await call('POST', '/credit/adjustments', A.admin, body, k);
  assert.equal(again.body.number, first.body.number, 'a retry returns the same adjustment');
  const mine = (await call('GET', `/credit/adjustments?customerId=${c.id}`, A.admin)).body;
  assert.equal((Array.isArray(mine) ? mine : mine.items).length, 1, 'posted once');
  assert.equal((await call('POST', '/credit/adjustments', A.cashier, body, key())).status, 403);
  assert.equal((await call('POST', '/credit/adjustments', A.admin, { ...body, accountCode: '4030' }, key())).status, 400);
});
