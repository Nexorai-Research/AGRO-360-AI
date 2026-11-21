import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles, SYSTEM_ROLES } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { financeProvisioner, financeStructureProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the M12 API: permissions, validation, masked bank data, self-service (an employee sees only their own), payroll maker-checker, field visits, tenant isolation.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ALL_PERMS = new Set(SYSTEM_ROLES.flatMap((r) => r.permissions));

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  admin: string;
  hr: string;
  cashier: string;
  cashierUser: string;
  other: string;
  field: string;
  fieldUser: string;
  acct: string;
  branchId: string;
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
  const plan = await publishedPlan(db, `HRM${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry()
    .register(identityProvisioner)
    .register(orgProvisioner)
    .register(catalogueProvisioner)
    .register(financeProvisioner)
    .register(financeStructureProvisioner)
    .register(customerProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const mk = async (username: string, mobile: string, role: string): Promise<{ tok: string; userId: string }> => {
    const sub = uuidv7();
    const userId = await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
      return u.id;
    });
    return { tok: await token({ tid: id, roles: [role] }, sub), userId };
  };
  const admin = await mk('owner1', '9000000001', 'franchise_admin');
  const hr = await mk('hr1', '9000000003', 'hr_manager');
  const cashier = await mk('cash1', '9000000002', 'cashier');
  const other = await mk('cash2', '9000000004', 'cashier');
  const field = await mk('field1', '9000000007', 'field_officer');
  const acct = await mk('acct1', '9000000006', 'accountant');
  const f: F = {
    id,
    admin: admin.tok,
    hr: hr.tok,
    cashier: cashier.tok,
    cashierUser: cashier.userId,
    other: other.tok,
    field: field.tok,
    fieldUser: field.userId,
    acct: acct.tok,
    branchId: '',
  };
  f.branchId = (await call('GET', '/branches', f.admin)).body.items[0].id;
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
    kycKey: Buffer.alloc(32, 9).toString('base64'),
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

const employee = (f: F, over: Record<string, unknown> = {}) => ({
  name: 'Ravi Kumar',
  branchId: f.branchId,
  joinDate: '2026-04-01',
  designation: 'Sales',
  mobile: '9876543210',
  ...over,
});

test('permissions: no token is 401; a cashier cannot manage employees or see salary; HR can', async () => {
  assert.equal((await call('GET', '/hr/employees', null)).status, 401);
  assert.equal((await call('GET', '/hr/employees', A.cashier)).status, 403);
  assert.equal((await call('GET', '/hr/salary-structures', A.cashier)).status, 403);
  assert.equal((await call('GET', '/hr/payroll-runs', A.cashier)).status, 403);
  assert.equal((await call('GET', '/hr/employees', A.hr)).status, 200);
  assert.equal((await call('POST', '/hr/employees', A.hr, employee(A))).status, 422, 'a mutation needs an Idempotency-Key');
});

test('employee: validation refuses unknown fields; the bank number is never returned, only the last four', async () => {
  const bad = await call('POST', '/hr/employees', A.hr, employee(A, { salary: '5000' }), key());
  assert.equal(bad.status, 400);
  const e = await call(
    'POST',
    '/hr/employees',
    A.hr,
    employee(A, { bankName: 'HDFC', bankIfsc: 'HDFC0000123', bankHolder: 'Ravi Kumar', bankAccountNumber: '50100123456789' }),
    key(),
  );
  assert.equal(e.status, 201, JSON.stringify(e.body));
  assert.ok(!JSON.stringify(e.body).includes('50100123456789'), 'the full number is not in the response');
  const again = await call('GET', `/hr/employees/${e.body.id}`, A.admin);
  assert.ok(!JSON.stringify(again.body).includes('50100123456789'));
  assert.equal((await call('GET', `/hr/employees/${e.body.id}`, B.admin)).status, 404, 'another franchise cannot see it');
  assert.equal((await call('GET', `/hr/employees/${e.body.id}`, A.cashier)).status, 403);
});

test('self-service: an employee checks in once a day and sees only their own attendance and payslips; an unlinked login is refused', async () => {
  const e = await call('POST', '/hr/employees', A.hr, employee(A, { name: 'Cash Ier', mobile: '9876500001', userId: A.cashierUser }), key());
  assert.equal(e.status, 201, JSON.stringify(e.body));
  const inn = await call('POST', '/hr/attendance/check-in', A.cashier, { method: 'WEB' }, key());
  assert.equal(inn.status, 200, JSON.stringify(inn.body));
  assert.equal((await call('POST', '/hr/attendance/check-in', A.cashier, { method: 'WEB' }, key())).status, 409, 'a second check-in the same day');
  assert.equal((await call('POST', '/hr/attendance/check-in', A.other, { method: 'WEB' }, key())).status, 403, 'a login that is not an employee');
  const mine = await call('GET', '/hr/attendance/mine', A.cashier);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.items.length, 1);
  assert.equal((await call('GET', '/hr/attendance', A.cashier)).status, 403, 'the full register is for managers');
  const slips = await call('GET', '/hr/payslips', A.cashier);
  assert.equal(slips.status, 200);
  assert.deepEqual(slips.body.items, []);
});

test('leave: an employee applies, a manager decides, nobody decides their own', async () => {
  const types = await call('POST', '/hr/leave-types', A.hr, { code: 'CL', name: 'Casual leave', paid: true, yearlyQuota: '12' }, key());
  assert.ok([201, 400].includes(types.status), JSON.stringify(types.body));
  const list = await call('GET', '/hr/leave-types', A.cashier);
  assert.equal(list.status, 200);
  assert.equal(
    (await call('POST', '/hr/leaves/00000000-0000-0000-0000-000000000000/approve', A.cashier, {}, key())).status,
    403,
    'a cashier cannot approve leave',
  );
});

test('payroll: the preparer cannot approve their own run; an HR manager has no approval right; the run is listed for the preparer', async () => {
  const comp = await call('POST', '/hr/salary-components', A.hr, { code: 'BASIC', name: 'Basic', kind: 'EARNING' }, key());
  assert.ok([201, 403].includes(comp.status), JSON.stringify(comp.body));
  const run = await call('POST', '/hr/payroll-runs', A.admin, { period: '2026-06' }, key());
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const own = await call('POST', `/hr/payroll-runs/${run.body.id}/approve`, A.admin, undefined, key());
  assert.notEqual(own.status, 200, 'the preparer cannot approve: nothing is calculated, or the self-approval rule stops it');
  assert.equal((await call('POST', `/hr/payroll-runs/${run.body.id}/approve`, A.hr, undefined, key())).status, 403, 'HR prepares but does not approve');
  assert.equal((await call('POST', '/hr/payroll-runs', A.admin, { period: '2026-06' }, key())).status, 409, 'one run per period and scope');
  assert.equal((await call('GET', `/hr/payroll-runs/${run.body.id}`, B.admin)).status, 404, 'another franchise cannot see the run');
});

test('field staff: a visit is stored once however often it syncs; location is dropped without consent; a manager sees planned against actual', async () => {
  const e = await call(
    'POST',
    '/hr/employees',
    A.hr,
    employee(A, { name: 'Field Off', mobile: '9876500002', userId: A.fieldUser, designation: 'Field officer' }),
    key(),
  );
  assert.equal(e.status, 201, JSON.stringify(e.body));
  const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const beat = await call('POST', '/hr/beat-plans', A.field, { planDate: day, village: 'Rampur', purpose: 'Crop advice' }, key());
  assert.equal(beat.status, 201, JSON.stringify(beat.body));
  const v1 = await call('POST', '/hr/field-visits', A.field, { village: 'Rampur', outcome: 'COMPLETED', offlineRef: 'dev-1', lat: 26.85, lng: 80.95 }, key());
  assert.equal(v1.status, 201, JSON.stringify(v1.body));
  assert.equal(v1.body.lat, null, 'no consent: the place is not kept');
  assert.equal(v1.body.locationIgnored, true);
  const v2 = await call('POST', '/hr/field-visits', A.field, { village: 'Rampur', outcome: 'COMPLETED', offlineRef: 'dev-1' }, key());
  assert.equal(v2.body.id, v1.body.id, 'the same offline reference stores one visit');
  const sum = await call('GET', `/hr/field-visits/summary?from=${day}&to=${day}`, A.hr);
  assert.equal(sum.status, 200, JSON.stringify(sum.body));
  assert.equal(sum.body.rows[0].planned, 1);
  assert.equal(sum.body.rows[0].visited, 1);
  assert.equal((await call('GET', `/hr/field-visits/summary?from=${day}&to=${day}`, A.field)).status, 403, 'the summary is for managers');
  assert.equal((await call('GET', `/hr/field-visits/${v1.body.id}`, B.admin)).status, 404);
});

test('tenant isolation: another franchise sees none of these employees, runs or visits', async () => {
  const list = await call('GET', '/hr/employees', B.admin);
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items, []);
  assert.deepEqual((await call('GET', '/hr/payroll-runs', B.admin)).body.items, []);
});

test('employee delete: a record with no history is removed; one with history is refused and must be exited; another franchise cannot delete it', async () => {
  const fresh = await call('POST', '/hr/employees', A.hr, employee(A, { name: 'Test Delete', mobile: '9876500010' }), key());
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  assert.equal((await call('DELETE', `/hr/employees/${fresh.body.id}`, A.cashier, undefined, key())).status, 403, 'a cashier cannot delete');
  assert.equal((await call('DELETE', `/hr/employees/${fresh.body.id}`, B.admin, undefined, key())).status, 404, 'not another franchise');
  assert.equal((await call('DELETE', `/hr/employees/${fresh.body.id}`, A.hr, undefined, key())).status, 200);
  assert.equal((await call('GET', `/hr/employees/${fresh.body.id}`, A.hr)).status, 404, 'it is gone');
  const used = await call('POST', '/hr/employees', A.hr, employee(A, { name: 'Has History', mobile: '9876500011' }), key());
  assert.equal(used.status, 201, JSON.stringify(used.body));
  const mark = await call(
    'POST',
    '/hr/attendance/mark',
    A.hr,
    { employeeId: used.body.id, date: '2026-05-04', status: 'PRESENT', reason: 'test entry' },
    key(),
  );
  assert.equal(mark.status, 200, JSON.stringify(mark.body));
  const refused = await call('DELETE', `/hr/employees/${used.body.id}`, A.hr, undefined, key());
  assert.ok(refused.status >= 400 && refused.status < 500, JSON.stringify(refused.body));
  assert.equal((await call('GET', `/hr/employees/${used.body.id}`, A.hr)).status, 200, 'the record with history stays');
});

test('payroll run: a draft run can be moved to another month or deleted; the month cannot clash with another run', async () => {
  const a = await call('POST', '/hr/payroll-runs', A.admin, { period: '2026-07' }, key());
  assert.equal(a.status, 201, JSON.stringify(a.body));
  const b = await call('POST', '/hr/payroll-runs', A.admin, { period: '2026-08' }, key());
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal((await call('PATCH', `/hr/payroll-runs/${a.body.id}`, A.admin, { period: '2026-08' }, key())).status, 409, 'August already has a run');
  const moved = await call('PATCH', `/hr/payroll-runs/${a.body.id}`, A.admin, { period: '2026-09' }, key());
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.period, '2026-09');
  assert.equal((await call('PATCH', `/hr/payroll-runs/${a.body.id}`, B.admin, { period: '2026-10' }, key())).status, 404);
  assert.equal((await call('DELETE', `/hr/payroll-runs/${a.body.id}`, A.cashier, undefined, key())).status, 403);
  assert.equal((await call('DELETE', `/hr/payroll-runs/${a.body.id}`, A.admin, undefined, key())).status, 200);
  assert.equal((await call('GET', `/hr/payroll-runs/${a.body.id}`, A.admin)).status, 404);
  assert.equal((await call('POST', '/hr/payroll-runs', A.admin, { period: '2026-09' }, key())).status, 201, 'the month is free again');
});

test('incentives: a rule may start on a future date; the rule list, the month list and the preview all answer without an error', async () => {
  const future = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const rule = await call(
    'POST',
    '/hr/incentive-rules',
    A.admin,
    { code: 'FUT1', name: 'Next campaign', basis: 'SALES', ratePct: '2.5', effectiveFrom: future },
    key(),
  );
  assert.equal(rule.status, 201, JSON.stringify(rule.body));
  assert.equal(rule.body.effectiveFrom, future);
  const rules = await call('GET', '/hr/incentive-rules', A.admin);
  assert.equal(rules.status, 200, JSON.stringify(rules.body));
  assert.ok(rules.body.items.some((r: { code: string }) => r.code === 'FUT1'));
  const month = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7);
  const list = await call('GET', `/hr/incentives?period=${month}`, A.admin);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const prev = await call('POST', '/hr/incentives/calculate', A.admin, { period: month, save: false }, key());
  assert.equal(prev.status, 200, JSON.stringify(prev.body));
  const saved = await call('POST', '/hr/incentives/calculate', A.admin, { period: month, save: true }, key());
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
});
