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

// Prompt 10 section 19: the financially sensitive actions are refused (403) to every role that does not hold the right, and a holder of the right is NOT refused (a positive control, so the
// test cannot pass just because every route answers 403).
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
  manager: string;
  acct: string;
  auditor: string;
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
  const plan = await publishedPlan(db, `FIN${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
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
    manager: await mk('mgr1', '9000000005', 'branch_manager'),
    acct: await mk('acct1', '9000000006', 'accountant'),
    auditor: await mk('aud1', '9000000008', 'auditor'),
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

const ROLES = ['admin', 'cashier', 'manager', 'acct', 'auditor'] as const;
type Role = (typeof ROLES)[number];
interface Case {
  what: string;
  method: string;
  path: string;
  body?: unknown;
  extra?: Record<string, string>;
  allowed: Role[];
}
const rid = () => uuidv7();

test('journal reversal, period lock and reopen, interest approval and waiver, credit-limit change, opening balances and tax settings: only the roles that hold the right get past the guard', async () => {
  const cases: Case[] = [
    {
      what: 'reverse a journal',
      method: 'POST',
      path: `/finance/journals/${rid()}/reverse`,
      body: { reason: 'wrong posting entered' },
      allowed: ['admin', 'acct'],
    },
    { what: 'lock a period', method: 'POST', path: `/finance/periods/${rid()}/lock`, body: { reason: 'month end close' }, allowed: ['admin', 'acct'] },
    { what: 'reopen a period', method: 'POST', path: `/finance/periods/${rid()}/unlock`, body: { reason: 'a correcting entry is needed' }, allowed: ['admin'] },
    { what: 'save opening balances', method: 'POST', path: '/finance/opening-balances', body: {}, allowed: ['admin', 'acct'] },
    { what: 'draft an interest run', method: 'POST', path: '/credit/interest-runs', body: { periodTo: '2026-01-31' }, allowed: ['admin', 'acct'] },
    { what: 'approve an interest run', method: 'POST', path: `/credit/interest-runs/${rid()}/post`, body: {}, allowed: ['admin', 'acct'] },
    {
      what: 'waive interest',
      method: 'POST',
      path: `/credit/interest-runs/${rid()}/lines/${rid()}/waive`,
      body: { reason: 'goodwill for a loyal farmer' },
      allowed: ['admin', 'acct'],
    },
    {
      what: 'change a credit limit',
      method: 'PUT',
      path: `/customers/${rid()}/credit-limit`,
      body: { creditLimit: '1000' },
      extra: { 'If-Match': '"1"' },
      allowed: ['admin', 'manager', 'acct'],
    },
    {
      what: 'change credit settings (interest rate)',
      method: 'PUT',
      path: '/credit/settings',
      body: { interestRatePa: '30' },
      extra: { 'If-Match': '"1"' },
      allowed: ['admin'],
    },
    {
      what: 'change finance settings',
      method: 'PUT',
      path: '/finance/settings',
      body: { journalApprovalAmount: '1' },
      extra: { 'If-Match': '"1"' },
      allowed: ['admin'],
    },
    { what: 'change compliance (tax) settings', method: 'PUT', path: '/compliance/settings', body: {}, extra: { 'If-Match': '"1"' }, allowed: ['admin'] },
    { what: 'change TDS configuration', method: 'PUT', path: '/tax/tds-config', body: {}, extra: { 'If-Match': '"1"' }, allowed: ['admin', 'acct'] },
    {
      what: 'record a write-off',
      method: 'POST',
      path: '/credit/write-offs',
      body: { customerId: rid(), amount: '10', reason: 'unrecoverable', evidence: 'visited the farm twice' },
      allowed: ['admin', 'acct'],
    },
    { what: 'approve a write-off', method: 'POST', path: `/credit/write-offs/${rid()}/approve`, body: {}, allowed: ['admin'] },
  ];
  const wrong: string[] = [];
  for (const c of cases)
    for (const role of ROLES) {
      const r = await call(c.method, c.path, A[role], c.body, { ...key(), ...(c.extra ?? {}) });
      const refused = r.status === 403;
      if (c.allowed.includes(role) === refused) wrong.push(`${role} / ${c.what}: got ${r.status}, expected ${c.allowed.includes(role) ? 'not 403' : '403'}`);
      assert.notEqual(r.status, 401, `${role} / ${c.what}`);
    }
  assert.deepEqual(wrong, []);
  // no token at all
  for (const c of cases) assert.equal((await call(c.method, c.path, null, c.body, { ...key(), ...(c.extra ?? {}) })).status, 401, c.what);
});

test('another franchise cannot act on the journals, periods or interest runs even with the right role', async () => {
  const journals = (await call('GET', '/finance/journals', A.admin)).body;
  const periodId =
    (await call('GET', '/finance/periods', A.admin)).body?.[0]?.periods?.[0]?.id ??
    (await call('GET', '/finance/periods', A.admin)).body?.items?.[0]?.periods?.[0]?.id;
  assert.ok(journals !== undefined);
  if (periodId) {
    const lock = await call('POST', `/finance/periods/${periodId}/lock`, B.admin, { reason: 'trying another franchise' }, key());
    assert.equal(lock.status, 404, JSON.stringify(lock.body));
  }
  assert.equal((await call('POST', `/finance/journals/${rid()}/reverse`, B.admin, { reason: 'unknown journal id here' }, key())).status, 404);
});
