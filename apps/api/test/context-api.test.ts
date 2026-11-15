import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles, createRole, SYSTEM_ROLES } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { financeProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Business Context Engine (Prompt 12): every part carries its source and freshness, a part the caller may not see is named DENIED, ids of another franchise are "not found",
// ambiguity is never resolved by guessing, personal data is not in the context and the AI view is read-only, bounded and free of customer records.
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
  cashier: string;
  keeper: string;
  /** holds reports.sales only: sees sales, is denied stock and customers */
  viewer: string;
  fo: string;
  branchId: string;
}
let A: F;
let B: F;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
interface Resp {
  status: number;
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
  return { status: res.status, body: parsed };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `CTX${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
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
  const mk = async (username: string, mobile: string, roleId: string, role: string) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roleId],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return token({ tid: id, roles: [role] }, sub);
  };
  const viewerRole = await withTenant(db.app, ctx, (tx) => createRole(tx, ALL_PERMS, { name: 'Sales viewer', permissions: ['reports.sales'] }));
  const f: F = {
    id,
    admin: await mk('owner1', '9000000001', roles['franchise_admin']!, 'franchise_admin'),
    cashier: await mk('cash1', '9000000002', roles['cashier']!, 'cashier'),
    keeper: await mk('keep1', '9000000003', roles['inventory_keeper']!, 'inventory_keeper'),
    viewer: await mk('view1', '9000000009', viewerRole.id, 'sales_viewer'),
    fo: await mk('fo1', '9000000007', roles['field_officer']!, 'field_officer'),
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
    kycKey: Buffer.alloc(32, 7).toString('base64'),
    commsSecret: 'test-comms-secret-0123456789abcdef',
    portalDevOtp: true,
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

const FRESH = ['REAL_TIME', 'NEAR_REAL_TIME', 'PERIODIC', 'HISTORICAL', 'STALE', 'UNKNOWN'];
const mobile = () =>
  `9${Math.floor(Math.random() * 1e9)
    .toString()
    .padStart(9, '0')}`;
const mkCustomer = async (f: F, name: string) => (await call('POST', '/customers', f.admin, { name, mobile: mobile(), village: 'Wadgaon' }, key())).body;

test('the business context names every part with its source, freshness and status; a tenant id in the query is ignored', async () => {
  const sneaky = await call('GET', `/context/business?tenantId=${B.id}`, A.admin);
  assert.equal(sneaky.status, 400, 'a tenant id is not an accepted parameter');
  const r = await call('GET', '/context/business', A.admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = r.body.elements.map((e: { id: string }) => e.id);
  assert.deepEqual(ids, [
    'organisation.branches',
    'business.dashboard',
    'sales.performance',
    'inventory.stock',
    'inventory.expiry',
    'finance.position',
    'finance.payables',
    'finance.reconciliation',
    'tax.summary',
    'compliance.alerts',
    'payroll.outlook',
    'comms.delivery',
  ]);
  const broken = r.body.elements.filter((e: { status: string }) => e.status === 'ERROR');
  assert.deepEqual(broken, [], 'no part failed to read on a new franchise');
  for (const e of r.body.elements) {
    assert.ok(FRESH.includes(e.freshness), e.id);
    assert.ok(e.provenance.sourceModule && e.provenance.sourceRef && e.provenance.processedAt, `${e.id} carries provenance`);
    assert.equal(e.provenance.projectionVersion, 1);
    assert.ok(['AVAILABLE', 'DENIED', 'MISSING', 'ERROR'].includes(e.status));
  }
  const branches = r.body.elements[0];
  assert.equal(branches.status, 'AVAILABLE');
  assert.ok(
    branches.data.some((b: { id: string }) => b.id === A.branchId),
    'the caller own franchise, not the one named in the query',
  );
  assert.ok(!branches.data.some((b: { id: string }) => b.id === B.branchId), 'nothing of the other franchise');
  assert.equal(JSON.stringify(branches.data).includes('gstin'), false, 'no tax or contact details in the branch context');
});

test('a part the caller may not see is DENIED and named, never dropped; the verdict is PARTIAL', async () => {
  const r = await call('GET', '/context/business', A.viewer);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = Object.fromEntries(r.body.elements.map((e: { id: string }) => [e.id, e]));
  assert.equal(by['inventory.stock'].status, 'DENIED');
  assert.equal(by['inventory.stock'].data, null);
  assert.match(by['inventory.stock'].notes[0], /inventory\.view/);
  assert.equal(by['inventory.expiry'].status, 'DENIED');
  assert.notEqual(by['sales.performance'].status, 'DENIED');
  assert.equal(r.body.completeness.status, 'PARTIAL');
  assert.deepEqual([...r.body.completeness.denied].sort(), [
    'comms.delivery',
    'compliance.alerts',
    'finance.payables',
    'finance.position',
    'finance.reconciliation',
    'inventory.expiry',
    'inventory.stock',
    'payroll.outlook',
    'tax.summary',
  ]);
  assert.match(by['finance.position'].notes[0], /reports\.receivables and reports\.financial/);
});

test('route permissions: no reports.sales, no business context; stock needs inventory.view; unauthenticated is refused', async () => {
  assert.equal((await call('GET', '/context/business', A.cashier)).status, 403);
  assert.equal((await call('GET', '/context/ai', A.cashier)).status, 403);
  assert.equal((await call('GET', '/context/inventory', A.viewer)).status, 403);
  assert.equal((await call('GET', '/context/inventory', A.keeper)).status, 200);
  assert.equal((await call('GET', '/context/business', null)).status, 401);
});

test('ids of another franchise are "not found": a branch, a customer, a product', async () => {
  assert.equal((await call('GET', `/context/business?branchId=${B.branchId}`, A.admin)).status, 404);
  assert.equal((await call('GET', `/context/inventory?branchId=${B.branchId}`, A.admin)).status, 404);
  const theirs = await mkCustomer(B, 'Other Franchise Farmer');
  const r = await call('GET', `/context/customers?q=${theirs.id}`, A.admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.resolution, { outcome: 'NOT_FOUND' });
  assert.deepEqual(r.body.element.data, []);
  const p = await call('GET', `/context/products?q=${uuidv7()}`, A.admin);
  assert.deepEqual(p.body.resolution, { outcome: 'NOT_FOUND' });
});

test('two plausible matches stay AMBIGUOUS and none is chosen; an id or a unique code resolves; personal data is not returned', async () => {
  const one = await mkCustomer(A, 'Ambiguous Patil One');
  const two = await mkCustomer(A, 'Ambiguous Patil Two');
  const r = await call('GET', '/context/customers?q=Ambiguous%20Patil', A.admin);
  assert.equal(r.body.resolution.outcome, 'AMBIGUOUS', JSON.stringify(r.body));
  assert.deepEqual(r.body.resolution.candidates.map((c: { id: string }) => c.id).sort(), [one.id, two.id].sort());
  const byId = await call('GET', `/context/customers?q=${one.id}`, A.admin);
  assert.deepEqual([byId.body.resolution.outcome, byId.body.resolution.match.id, byId.body.resolution.by], ['RESOLVED', one.id, 'ID']);
  const byCode = await call('GET', `/context/customers?q=${encodeURIComponent(two.code)}`, A.admin);
  assert.deepEqual([byCode.body.resolution.outcome, byCode.body.resolution.match.id], ['RESOLVED', two.id]);
  const text = JSON.stringify(r.body);
  for (const k of ['mobile', 'gstin', 'altMobile', 'pin']) assert.equal(text.includes(`"${k}"`), false, `${k} is not part of the customer context`);
});

test('the AI view is tier T0: facts with provenance, bounded, no customer records, no personal fields, no AI claims', async () => {
  await mkCustomer(A, 'Hidden From Models');
  const r = await call('GET', '/context/ai', A.admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const v = r.body.view;
  assert.equal(v.tier, 'T0');
  assert.deepEqual(v.claims, []);
  assert.ok(v.facts.length >= 1);
  for (const f of v.facts) assert.ok(f.provenance.sourceModule && FRESH.includes(f.freshness));
  assert.equal(JSON.stringify(v).includes('Hidden From Models'), false);
  assert.equal(
    v.facts.some((f: { kind: string }) => f.kind === 'customer.directory'),
    false,
  );
  assert.ok(v.limits.maxRecordsPerKind <= 25);
  const viewer = await call('GET', '/context/ai', A.viewer);
  assert.ok(
    viewer.body.view.withheld.some((w: { kind: string; reason: string }) => w.kind === 'inventory.stock' && /may not see/.test(w.reason)),
    'a denied part is named as withheld',
  );
});

test('a role limited to a territory gets DENIED for customer context, not a partial list', async () => {
  const r = await call('GET', '/context/customers', A.fo);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.element.status, 'DENIED');
  assert.equal(r.body.element.data, null);
});

test('bad requests are refused: dates, limits, branch ids and over-long queries', async () => {
  assert.equal((await call('GET', '/context/business?from=yesterday', A.admin)).status, 400);
  assert.equal((await call('GET', '/context/business?limit=abc', A.admin)).status, 400);
  assert.equal((await call('GET', '/context/business?branchId=not-an-id', A.admin)).status, 400);
  assert.equal((await call('GET', `/context/customers?q=${'x'.repeat(81)}`, A.admin)).status, 400);
  assert.equal((await call('GET', '/context/business?limit=1&limit=2', A.admin)).status >= 400, true, 'a repeated parameter is refused');
  assert.equal((await call('GET', '/context/inventory?limit=9999', A.keeper)).status, 400, 'beyond the platform maximum is refused');
  const big = await call('GET', '/context/inventory?limit=5000', A.keeper);
  assert.equal(big.status, 200, JSON.stringify(big.body));
  assert.ok(big.body.stock.data === null || big.body.stock.data.rows.length <= 200, 'the context never returns more than its own cap');
});

test('finance, compliance, payroll and communications context: each route needs its own permission, says live or projection, and the projections can be inspected and rebuilt', async () => {
  const f = await call('GET', '/context/finance', A.admin);
  assert.equal(f.status, 200, JSON.stringify(f.body));
  assert.deepEqual(Object.keys(f.body).sort(), ['payables', 'position', 'reconciliation', 'tax']);
  for (const e of Object.values<any>(f.body)) {
    assert.notEqual(e.status, 'ERROR', JSON.stringify(e));
    assert.ok(['LIVE', 'PROJECTION'].includes(e.provenance.mode));
  }
  const live = await call('GET', '/context/finance?source=live', A.admin);
  assert.equal(live.body.payables.provenance.mode, 'LIVE');
  assert.equal(live.body.payables.provenance.lagSeconds, null, 'a live read has no lag to report');
  assert.equal((await call('GET', '/context/finance?source=cache', A.admin)).status, 400);

  assert.equal((await call('GET', '/context/finance', A.cashier)).status, 403);
  assert.equal((await call('GET', '/context/payroll', A.cashier)).status, 403);
  assert.equal((await call('GET', '/context/communications', A.cashier)).status, 403);
  assert.equal((await call('GET', '/context/compliance', A.cashier)).status, 403);
  for (const path of ['payroll', 'communications', 'compliance']) {
    const r = await call('GET', `/context/${path}`, A.admin);
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
    assert.notEqual(r.body.element.status, 'ERROR', path);
  }

  // projections: nothing is stored until the first scheduled pass; a rebuild reads the owners now
  const before = await call('GET', '/context/projections', A.admin);
  assert.equal(before.status, 200);
  assert.equal(before.body.items.length, 7);
  assert.equal((await call('POST', '/context/projections/rebuild', A.cashier, {}, key())).status, 403);
  assert.equal((await call('POST', '/context/projections/rebuild', A.admin, { kinds: ['nope'] }, key())).status, 400);
  assert.equal((await call('POST', '/context/projections/rebuild', A.admin, { kinds: 'finance.payables' }, key())).status, 400);
  const rebuilt = await call('POST', '/context/projections/rebuild', A.admin, { kinds: ['finance.payables'] }, key());
  assert.equal(rebuilt.status, 200, JSON.stringify(rebuilt.body));
  assert.deepEqual(rebuilt.body.refreshed, ['finance.payables']);
  const after = await call('GET', '/context/projections', A.admin);
  const one = after.body.items.find((i: { kind: string }) => i.kind === 'finance.payables');
  assert.deepEqual([one.status, one.pendingEvents === 0 || one.pendingEvents > 0, one.failureCount], ['OK', true, 0]);
  const served = await call('GET', '/context/finance', A.admin);
  assert.equal(served.body.payables.provenance.mode, 'PROJECTION');
  assert.ok(served.body.payables.provenance.projectedAt);
  assert.equal(JSON.stringify(after.body).includes('"data"'), false, 'the status view carries no business figure');
  // another franchise sees none of it
  const theirs = await call('GET', '/context/projections', B.admin);
  assert.ok(theirs.body.items.every((i: { status: string }) => i.status === 'MISSING'));
  // the AI view still withholds payroll, and says the projection mode in provenance
  const ai = await call('GET', '/context/ai', A.admin);
  assert.ok(ai.body.view.withheld.some((w: { kind: string }) => w.kind === 'payroll.outlook'));
  assert.ok(
    ai.body.view.facts.some((x: { kind: string; provenance: { mode: string } }) => x.kind === 'finance.payables' && x.provenance.mode === 'PROJECTION'),
  );
});
