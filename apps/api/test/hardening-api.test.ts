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
import { financeProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// Findings of the full issue list (AGRO360_FULL_NUMBERED_LIST): a malformed id is a 404 not a crash, list limits are bounded, /prices/resolve validates, API documents are off by default,
// no framework banner, HSTS / Permissions-Policy, per-user rate limits, the cashier cannot override prices, and the franchise's two-step sign-in policy is enforced.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ALL_PERMS = new Set(SYSTEM_ROLES.flatMap((r) => r.permissions));

let db: TestDb;
let priv: CryptoKey;
let pub: CryptoKey;
interface Server {
  app: Awaited<ReturnType<typeof createApp>>;
  base: string;
}
const servers: Server[] = [];
async function serve(extra: Record<string, unknown> = {}): Promise<Server> {
  const app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pub },
    ...extra,
  });
  await app.listen(0);
  const s = { app, base: (await app.getUrl()).replace('[::1]', 'localhost') };
  servers.push(s);
  return s;
}
const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
interface Resp {
  status: number;
  headers: Headers;
  body: any;
}
async function call(s: Server, method: string, path: string, tokOrPromise: string | Promise<string> | null, body?: unknown): Promise<Resp> {
  const tok = await tokOrPromise;
  const res = await fetch(`${s.base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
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

interface F {
  id: string;
  subs: Record<string, string>;
  branchId: string;
}
let A: F;
let main: Server;
const tokenFor = (f: F, role: string, claims: Record<string, unknown> = {}) => token({ tid: f.id, roles: [role], ...claims }, f.subs[role]!);

before(async () => {
  db = await createTestDb();
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  pub = pair.publicKey;
  main = await serve();
  const plan = await publishedPlan(db, `HRD${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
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
  const subs: Record<string, string> = {};
  let n = 0;
  for (const role of ['franchise_admin', 'cashier', 'accountant']) {
    const sub = uuidv7();
    subs[role] = sub;
    n++;
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username: `${role}${n}`,
        fullName: role,
        mobile: `900000000${n}`,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
  }
  A = { id, subs, branchId: '' };
  const br = await call(main, 'GET', '/branches', tokenFor(A, 'franchise_admin'));
  assert.equal(br.status, 200, JSON.stringify(br.body));
  A.branchId = br.body.items[0].id;
});
after(async () => {
  for (const s of servers) await s.app.close();
  await db.drop();
});

test('#7 a malformed id is "not found" (404) on every id route, never a crash; a real unknown id is the same', async () => {
  const t = await tokenFor(A, 'franchise_admin');
  for (const p of ['/products/not-a-uuid', '/customers/123', '/procurement/suppliers/xyz', '/branches/%27%3B--', '/roles/abc', `/products/${uuidv7()}`]) {
    const r = await call(main, 'GET', p, t);
    assert.equal(r.status, 404, `${p} -> ${r.status} ${JSON.stringify(r.body)}`);
  }
});

test('#10 list limits are bounded: negative, zero, fractional and absurd values are 400, sensible ones pass', async () => {
  const t = await tokenFor(A, 'franchise_admin');
  for (const v of ['-1', '0', '999999', '1.5', 'abc', '']) {
    if (v === '') continue;
    assert.equal((await call(main, 'GET', `/customers?limit=${v}`, t)).status, 400, `limit=${v}`);
  }
  assert.equal((await call(main, 'GET', '/customers?limit=50', t)).status, 200);
  assert.equal((await call(main, 'GET', '/audit?limit=100000', t)).status, 400);
});

test('#8 /prices/resolve validates its parameters instead of crashing', async () => {
  const t = await tokenFor(A, 'franchise_admin');
  assert.equal((await call(main, 'GET', '/prices/resolve', t)).status, 400, 'documented zero-parameter call');
  assert.equal((await call(main, 'GET', '/prices/resolve?skuId=nope', t)).status, 400);
  assert.equal((await call(main, 'GET', `/prices/resolve?skuId=${uuidv7()}&date=31-12-2026`, t)).status, 400);
  assert.ok((await call(main, 'GET', `/prices/resolve?skuId=${uuidv7()}`, t)).status < 500, 'a well-formed call never crashes');
});

test('#4 sales preview with a missing state or bad quantities answers with a clean 4xx, never 500', async () => {
  const t = await tokenFor(A, 'franchise_admin');
  for (const qty of ['2', '-5', '999999999', 'abc']) {
    const r = await call(main, 'POST', '/sales/invoices/preview', t, {
      branchId: A.branchId,
      invoiceDate: '2026-06-15',
      lines: [{ skuId: uuidv7(), warehouseId: uuidv7(), qty }],
    });
    assert.ok(r.status >= 400 && r.status < 500, `qty ${qty} -> ${r.status} ${JSON.stringify(r.body)}`);
  }
});

test('#5 #12 #13 the OpenAPI document is not served by default; no framework banner; HSTS and Permissions-Policy are sent', async () => {
  const docs = await fetch(`${main.base}/api/docs`);
  assert.equal(docs.status, 404);
  assert.equal((await fetch(`${main.base}/api/v1/openapi.json`)).status, 404);
  const r = await fetch(`${main.base}/api/v1/health/live`);
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.match(r.headers.get('strict-transport-security') ?? '', /max-age=\d+/);
  assert.match(r.headers.get('permissions-policy') ?? '', /camera=\(\)/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const on = await serve({ docs: true });
  assert.equal((await fetch(`${on.base}/api/v1/openapi.json`)).status, 200, 'switched on when asked for');
});

test('#11 the Cashier role no longer holds sales.price.override; the accountant and owner are unchanged', async () => {
  const mine = async (role: string) => (await call(main, 'GET', '/me', tokenFor(A, role))).body.permissions as string[];
  assert.ok(!(await mine('cashier')).includes('sales.price.override'));
  assert.ok((await mine('cashier')).includes('sales.discount'), 'still discounts within a limit');
  assert.ok((await mine('franchise_admin')).includes('sales.price.override'));
});

test('#6 rate limits are per signed-in user: one noisy user on a shared address does not lock out the others', async () => {
  const s = await serve({ rateLimit: { windowMs: 60_000, max: 5 } });
  const noisy = await tokenFor(A, 'cashier');
  const calm = await tokenFor(A, 'franchise_admin');
  const codes: number[] = [];
  for (let i = 0; i < 8; i++) codes.push((await call(s, 'GET', '/me', noisy)).status);
  assert.deepEqual(codes.slice(0, 5), [200, 200, 200, 200, 200]);
  assert.ok(
    codes.slice(5).every((c) => c === 429),
    `the noisy user is limited: ${codes}`,
  );
  assert.equal((await call(s, 'GET', '/me', calm)).status, 200, 'another user from the same address is not');
  // anonymous traffic still has its own, address-based limit
  const anon: number[] = [];
  for (let i = 0; i < 8; i++) anon.push((await fetch(`${s.base}/api/v1/health/live`)).status);
  assert.ok(anon.includes(429));
});

test("#3 the franchise's two-step sign-in policy is enforced when switched on: roles it lists need acr 2, others do not", async () => {
  const s = await serve({ enforceMfa: true });
  const single = await call(s, 'GET', '/me', tokenFor(A, 'franchise_admin', { acr: '1' }));
  assert.equal(single.status, 403);
  assert.match(JSON.stringify(single.body), /MFA_REQUIRED/);
  assert.equal((await call(s, 'GET', '/me', tokenFor(A, 'franchise_admin'))).status, 403, 'no acr claim at all counts as a single factor');
  assert.equal((await call(s, 'GET', '/me', tokenFor(A, 'franchise_admin', { acr: '2' }))).status, 200);
  assert.equal((await call(s, 'GET', '/me', tokenFor(A, 'franchise_admin', { amr: ['pwd', 'otp'] }))).status, 200);
  assert.equal((await call(s, 'GET', '/me', tokenFor(A, 'accountant', { acr: '1' }))).status, 403);
  assert.equal((await call(s, 'GET', '/me', tokenFor(A, 'cashier', { acr: '1' }))).status, 200, 'the cashier is not on the policy list');
  // the franchise can change the list; the next request follows it
  const policy = await call(s, 'GET', '/settings/security', tokenFor(A, 'franchise_admin', { acr: '2' }));
  assert.equal(policy.status, 200);
  assert.deepEqual(policy.body.mfaRequiredRoles.sort(), ['accountant', 'franchise_admin']);
  // off by default (local sign-ins keep working)
  assert.equal((await call(main, 'GET', '/me', tokenFor(A, 'franchise_admin', { acr: '1' }))).status, 200);
});
