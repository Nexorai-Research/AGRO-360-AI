import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7 } from '#kernel';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { fullEntitlements, publishedPlan, recordingRegistry } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Platform Console API (M01): scope separation, permissions, idempotency, optimistic locking, lifecycle gate, error shape.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
let plan: { planId: string; versionId: string };
const rec = recordingRegistry();

const token = (claims: Record<string, unknown>, sub: string = uuidv7()) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
let adminTok: string;
let supportTok: string;

before(async () => {
  db = await createTestDb();
  plan = await publishedPlan(db, 'STD');
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    provisioners: rec.registry,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  adminTok = await token({ roles: ['platform_admin'] });
  supportTok = await token({ roles: ['platform_support'] });
});
after(async () => {
  await app.close();
  await db.drop();
});

interface Resp {
  status: number;
  headers: Headers;
  body: any;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });
let seq = 0;
const newBody = (over: Record<string, unknown> = {}) => {
  seq++;
  return {
    legalName: `Api Test Traders ${seq} Pvt Ltd`,
    displayName: `Api Test ${seq}`,
    businessType: 'Agro input retailer',
    stateCode: '27',
    planVersionId: plan.versionId,
    contact: { fullName: 'Asha Owner', mobile: '9876543210', email: `api${seq}@example.test` },
    ...over,
  };
};
const create = async (over: Record<string, unknown> = {}) => {
  const r = await call('POST', '/platform/franchises', adminTok, newBody(over), key());
  assert.ok([200, 201, 202].includes(r.status), JSON.stringify(r.body));
  return r;
};

// ---- scope & permissions ------------------------------------------------------------------------------------------------------------------
test('platform endpoints: no token -> 401; franchise users -> 403; support can read but not create/suspend/audit', async () => {
  assert.equal((await call('GET', '/platform/franchises', null)).status, 401);
  const tenantTok = await token({ tid: uuidv7(), roles: ['franchise_admin'] });
  assert.equal((await call('GET', '/platform/franchises', tenantTok)).status, 403);
  assert.equal((await call('POST', '/platform/franchises', tenantTok, newBody(), key())).status, 403);

  assert.equal((await call('GET', '/platform/franchises', supportTok)).status, 200);
  assert.equal((await call('GET', '/platform/plans', supportTok)).status, 200);
  assert.equal((await call('POST', '/platform/franchises', supportTok, newBody(), key())).status, 403);
  assert.equal((await call('POST', `/platform/franchises/${uuidv7()}:suspend`, supportTok, { reason: 'support must not suspend' }, key())).status, 403);
  assert.equal((await call('POST', '/platform/plans', supportTok, { code: 'NOPE', name: 'x' }, key())).status, 403);
  assert.equal((await call('GET', '/platform/audit', supportTok)).status, 403);
  assert.equal((await call('GET', '/platform/audit', adminTok)).status, 200);
});

test('mixed-scope tokens are rejected: a platform role with a franchise claim is never accepted', async () => {
  const mixed = await token({ tid: uuidv7(), roles: ['platform_admin'] });
  const r = await call('GET', '/platform/franchises', mixed);
  assert.equal(r.status, 401);
  assert.equal((await call('GET', '/me', mixed)).status, 401);
});

test('a platform operator needs an attributable (UUID) subject: anonymous-looking operators cannot act', async () => {
  const t = await token({ roles: ['platform_admin'] }, 'admin-1');
  assert.equal((await call('GET', '/platform/franchises', t)).status, 403);
});

test('platform tokens cannot use franchise endpoints and franchise tokens cannot use platform ones', async () => {
  assert.equal((await call('GET', '/me', adminTok)).status, 403, 'platform_admin has no identity.session.view and no tenant context');
});

// ---- create ------------------------------------------------------------------------------------------------------------------------------
test('create: 201 with ETag/Location, ACTIVE franchise, plan snapshot, masked/unmasked contact by permission', async () => {
  const r = await call('POST', '/platform/franchises', adminTok, newBody({ displayName: 'Create Check' }), key());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'ACTIVE');
  assert.match(r.body.franchiseId, /^FR-\d{6}$/);
  assert.match(r.body.code, /^CREATECH\d{2}$/);
  assert.equal(r.headers.get('etag'), `"${r.body.version}"`);
  assert.equal(r.headers.get('location'), `/api/v1/platform/franchises/${r.body.id}`);
  assert.equal(r.body.contact.mobile, '9876543210', 'platform_admin holds platform.franchise.pii');
  assert.equal(r.body.subscription.planCode, 'STD');
  assert.equal(r.body.provisioning.status, 'READY');

  const asSupport = await call('GET', `/platform/franchises/${r.body.id}`, supportTok);
  assert.equal(asSupport.status, 200);
  assert.equal(asSupport.body.contact.masked, true);
  assert.ok(!JSON.stringify(asSupport.body).includes('9876543210'));
  const list = await call('GET', '/platform/franchises?q=Create%20Check', supportTok);
  assert.equal(list.body.items[0].contact.mobile, '********10');
  assert.deepEqual(list.body.unavailableMetrics, ['branchCount', 'userCount', 'lastActivityAt', 'storageBytes']);
});

test('create: Idempotency-Key is mandatory; replay returns the same franchise (200 + Idempotent-Replay); same key + different body -> 422', async () => {
  const body = newBody();
  const noKey = await call('POST', '/platform/franchises', adminTok, body);
  assert.equal(noKey.status, 422, 'existing contract maps VALIDATION (header) to 422');
  assert.equal(noKey.body.title, 'VALIDATION');
  const k = key();
  const a = await call('POST', '/platform/franchises', adminTok, body, k);
  const b = await call('POST', '/platform/franchises', adminTok, body, k);
  assert.equal(a.status, 201);
  assert.equal(b.status, 200);
  assert.equal(b.headers.get('idempotent-replay'), 'true');
  assert.equal(b.body.id, a.body.id);
  const c = await call('POST', '/platform/franchises', adminTok, newBody(), k);
  assert.equal(c.status, 422);
  assert.equal(c.body.title, 'IDEMPOTENCY_KEY_REUSED');
});

test('create: validation errors are 400 with field-level details; conflicts are 409 with the field; mass assignment is refused', async () => {
  const bad = await call(
    'POST',
    '/platform/franchises',
    adminTok,
    newBody({ code: 'x', gstin: 'nope', contact: { fullName: 'A', mobile: '1', email: 'e' } }),
    key(),
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.body.title, 'VALIDATION_FAILED');
  const fields = bad.body.errors.map((e: { field: string }) => e.field);
  for (const f of ['code', 'gstin', 'contact.fullName', 'contact.mobile', 'contact.email']) assert.ok(fields.includes(f), f);
  assert.ok(!/at .*\.(ts|js):\d+/.test(JSON.stringify(bad.body)), 'no stack trace');

  const mass = await call('POST', '/platform/franchises', adminTok, newBody({ tenantId: uuidv7(), status: 'ACTIVE', id: uuidv7() }), key());
  assert.equal(mass.status, 400);

  await create({ code: 'APIDUP' });
  const dup = await call('POST', '/platform/franchises', adminTok, newBody({ code: 'apidup' }), key());
  assert.equal(dup.status, 409);
  assert.equal(dup.body.title, 'DUPLICATE');
  assert.equal(dup.body.errors[0].field, 'code');
  const unknownPlan = await call('POST', '/platform/franchises', adminTok, newBody({ planVersionId: uuidv7() }), key());
  assert.equal(unknownPlan.status, 404);
});

test('create: parallel identical requests produce exactly one franchise', async () => {
  const body = newBody({ code: 'PARALLEL1' });
  const k = key();
  const rs = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/platform/franchises', adminTok, body, k)));
  for (const r of rs) assert.ok([200, 201, 202, 409].includes(r.status), `${r.status} ${JSON.stringify(r.body)}`);
  const q = await call('GET', '/platform/franchises?q=PARALLEL1', adminTok);
  assert.equal(q.body.items.length, 1);
});

// ---- update (UC-007) -----------------------------------------------------------------------------------------------------------------------
test('update: If-Match required, stale -> 409 with the current version, code/id immutable -> 400, success returns the new ETag', async () => {
  const c = await create();
  const id = c.body.id;
  const noMatch = await call('PATCH', `/platform/franchises/${id}`, adminTok, { legalName: 'Edited Legal Name' }, key());
  assert.equal(noMatch.status, 400);
  const ok = await call('PATCH', `/platform/franchises/${id}`, adminTok, { legalName: 'Edited Legal Name' }, { ...key(), 'If-Match': `"${c.body.version}"` });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.headers.get('etag'), `"${c.body.version + 1}"`);
  const stale = await call(
    'PATCH',
    `/platform/franchises/${id}`,
    adminTok,
    { legalName: 'Another Edit Name' },
    { ...key(), 'If-Match': `"${c.body.version}"` },
  );
  assert.equal(stale.status, 409);
  assert.equal(stale.body.title, 'STALE_VERSION');
  assert.equal(stale.body.currentVersion, c.body.version + 1);
  const code = await call('PATCH', `/platform/franchises/${id}`, adminTok, { code: 'NEWCODE' }, { ...key(), 'If-Match': `"${c.body.version + 1}"` });
  assert.equal(code.status, 400);
  assert.equal(code.body.errors[0].message, 'is immutable');
  const viaBody = await call('PATCH', `/platform/franchises/${id}`, adminTok, { businessType: 'Wholesale', expectedVersion: c.body.version + 1 }, key());
  assert.equal(viaBody.status, 200);
  assert.equal(
    (await call('PATCH', `/platform/franchises/${id}`, supportTok, { legalName: 'Support Edit Name' }, { ...key(), 'If-Match': '"9"' })).status,
    403,
  );
});

// ---- suspend / reactivate and the lifecycle gate (UC-008) -----------------------------------------------------------------------------------
test("suspend blocks the franchise's API access immediately (FRANCHISE_SUSPENDED); reactivate restores it; both are audited", async () => {
  const c = await create();
  const id = c.body.id;
  const tenantTok = await token({ tid: id, roles: ['franchise_admin'] });
  assert.equal((await call('GET', '/me', tenantTok)).status, 200);

  assert.equal((await call('POST', `/platform/franchises/${id}:suspend`, adminTok, { reason: 'short' }, key())).status, 400);
  const s = await call('POST', `/platform/franchises/${id}:suspend`, adminTok, { reason: 'non-payment of subscription' }, key());
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.status, 'SUSPENDED');
  const blocked = await call('GET', '/me', tenantTok);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.title, 'FRANCHISE_SUSPENDED');
  assert.equal((await call('POST', `/platform/franchises/${id}:suspend`, adminTok, { reason: 'suspending twice over' }, key())).status, 409);

  const a = await call('POST', `/platform/franchises/${id}:reactivate`, adminTok, { reason: 'payment received, ticket 77' }, key());
  assert.equal(a.status, 200);
  assert.equal((await call('GET', '/me', tenantTok)).status, 200);
  const audit = await call('GET', `/platform/audit?franchiseId=${id}`, adminTok);
  const acts = audit.body.items.map((i: { action: string }) => i.action);
  assert.ok(acts.includes('platform.franchise.suspend') && acts.includes('platform.franchise.reactivate'));
});

test('lifecycle gate: unknown franchises and franchises still provisioning (DRAFT) are refused, whatever the token says', async () => {
  const ghost = await token({ tid: uuidv7(), roles: ['franchise_admin'] });
  const g = await call('GET', '/me', ghost);
  assert.equal(g.status, 403);
  assert.equal(g.body.title, 'FRANCHISE_NOT_ACTIVE');

  rec.failWith.error = new Error('template missing');
  try {
    const failed = await call('POST', '/platform/franchises', adminTok, newBody(), key());
    assert.equal(failed.status, 202, 'provisioning did not complete');
    assert.equal(failed.body.status, 'DRAFT');
    assert.equal(failed.body.provisioning.status, 'FAILED');
    const draftTok = await token({ tid: failed.body.id, roles: ['franchise_admin'] });
    assert.equal((await call('GET', '/me', draftTok)).body.title, 'FRANCHISE_NOT_ACTIVE', 'a half-provisioned franchise is never usable');
    rec.failWith.error = null;
    const fixed = await call('POST', `/platform/franchises/${failed.body.id}:reprovision`, adminTok, undefined, key());
    assert.equal(fixed.status, 200);
    assert.equal(fixed.body.status, 'ACTIVE');
    assert.equal((await call('GET', '/me', draftTok)).status, 200);
  } finally {
    rec.failWith.error = null;
  }
});

// ---- plans & subscription -----------------------------------------------------------------------------------------------------------------
test('plans: create -> draft -> incomplete publish is 400 with the missing keys -> complete -> publish -> immutable; retired plans cannot be assigned', async () => {
  const p = await call('POST', '/platform/plans', adminTok, { code: 'API-PLAN', name: 'Api plan' }, key());
  assert.equal(p.status, 201);
  const v = await call(
    'POST',
    `/platform/plans/${p.body.id}/versions`,
    adminTok,
    { currency: 'INR', priceMonthly: '99.00', entitlements: { 'module.sales': true } },
    key(),
  );
  assert.equal(v.status, 201);
  const vid = v.body.versions[0].id;
  const early = await call('POST', `/platform/plans/${p.body.id}/versions/${vid}:publish`, adminTok, undefined, key());
  assert.equal(early.status, 400);
  assert.ok(early.body.errors.length >= 10);
  const upd = await call(
    'PUT',
    `/platform/plans/${p.body.id}/versions/${vid}`,
    adminTok,
    { currency: 'INR', priceMonthly: '99.00', entitlements: fullEntitlements({ 'limit.users': 3 }) },
    key(),
  );
  assert.equal(upd.status, 200);
  const pub = await call('POST', `/platform/plans/${p.body.id}/versions/${vid}:publish`, adminTok, undefined, key());
  assert.equal(pub.status, 200);
  assert.equal(pub.body.versions[0].status, 'PUBLISHED');
  assert.equal((await call('PUT', `/platform/plans/${p.body.id}/versions/${vid}`, adminTok, { entitlements: fullEntitlements() }, key())).status, 409);
  const neg = await call('POST', `/platform/plans/${p.body.id}/versions`, adminTok, { entitlements: { 'limit.users': -5 } }, key());
  assert.equal(neg.status, 400);

  const retired = await call('POST', `/platform/plans/${p.body.id}:retire`, adminTok, undefined, key());
  assert.equal(retired.status, 200);
  assert.equal(retired.body.status, 'RETIRED');
  const f = await call('POST', '/platform/franchises', adminTok, newBody({ planVersionId: vid }), key());
  assert.equal(f.status, 422);
  assert.equal(f.body.title, 'PLAN_NOT_ASSIGNABLE');
});

test('subscription: PUT assigns a plan; overrides need platform.entitlement.manage; the effective entitlements come back', async () => {
  const small = await publishedPlan(db, 'API-SMALL', fullEntitlements({ 'limit.users': 2, 'module.hr': false }));
  const c = await create();
  const id = c.body.id;
  const r = await call(
    'PUT',
    `/platform/franchises/${id}/subscription`,
    adminTok,
    { planVersionId: small.versionId, reason: 'customer chose the small plan' },
    key(),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.subscription.planCode, 'API-SMALL');
  assert.equal(r.body.effective.find((e: { key: string }) => e.key === 'limit.users').limit, 2);
  assert.equal(r.body.effective.find((e: { key: string }) => e.key === 'module.hr').enabled, false);

  const withOverride = await call(
    'PUT',
    `/platform/franchises/${id}/subscription`,
    adminTok,
    {
      planVersionId: small.versionId,
      reason: 'seasonal increase for harvest',
      overrides: [{ key: 'limit.users', value: 7, reason: 'harvest season staff increase' }],
    },
    key(),
  );
  assert.equal(withOverride.status, 200);
  assert.equal(withOverride.body.effective.find((e: { key: string }) => e.key === 'limit.users').limit, 7);
  const ent = await call('GET', `/platform/franchises/${id}/entitlements`, supportTok);
  assert.equal(ent.status, 200);
  assert.equal(ent.body.entitlements.find((e: { key: string }) => e.key === 'limit.users').source, 'OVERRIDE');
  const bad = await call(
    'PUT',
    `/platform/franchises/${id}/subscription`,
    adminTok,
    { planVersionId: small.versionId, reason: 'negative override attempt', overrides: [{ key: 'limit.users', value: -1, reason: 'invalid negative value' }] },
    key(),
  );
  assert.equal(bad.status, 400);
});

// ---- input hygiene ------------------------------------------------------------------------------------------------------------------------
test('unknown / malformed ids are indistinguishable 404s; repeated or hostile query parameters are 400s, never 500s', async () => {
  for (const id of [uuidv7(), 'not-a-uuid', "1' OR '1'='1"]) {
    assert.equal((await call('GET', `/platform/franchises/${encodeURIComponent(id)}`, adminTok)).status, 404);
    assert.equal(
      (await call('POST', `/platform/franchises/${encodeURIComponent(id)}:suspend`, adminTok, { reason: 'unknown franchise id' }, key())).status,
      404,
    );
  }
  for (const q of ['status=a&status=b', 'q[x]=1', 'sort=password', 'limit=-1', 'cursor=zzz', "plan=x'--"]) {
    const r = await call('GET', `/platform/franchises?${q}`, adminTok);
    assert.equal(r.status, 400, q);
    assert.equal(r.body.title, 'VALIDATION_FAILED');
  }
  assert.equal((await call('GET', '/platform/audit?limit=9999', adminTok)).status, 400);
  assert.equal((await call('GET', '/platform/audit?actor=x', adminTok)).status, 400);
});
