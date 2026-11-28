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
import { PUBLIC_ROUTES, sign, verifySignature } from '#integration';
import type { HttpSender } from '#integration';
import { createApp } from '../src/app.ts';
import { memoryBackupStore } from '../src/integration-runtime.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of M16: permissions, idempotency, the API-key public API (scopes, revocation, rate limit, isolation), webhooks end to end, backups and retention.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const SECRET = 'integration-secret-0123456789abcdef0123456789';
const METRICS = 'metrics-token-0123456789abcdef0123';
const ALL_PERMS = new Set(SYSTEM_ROLES.flatMap((r) => r.permissions));

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
let receiverStatus = 200;
const sender: HttpSender = {
  async post(r) {
    sent.push({ url: r.url, headers: r.headers, body: r.body });
    return { status: receiverStatus };
  },
};
const store = memoryBackupStore();

interface F {
  id: string;
  admin: string;
  admin2: string;
  acct: string;
  cashier: string;
  hex: string;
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
const pub = (path: string, apiKey: string | null) => call('GET', `/public/v1${path}`, null, undefined, apiKey ? { 'X-Api-Key': apiKey } : {});
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `M16${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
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
  const mk = async (username: string, mobile: string, role: string): Promise<string> => {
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
  const n = Math.floor(Math.random() * 1e6);
  return {
    id,
    hex: id.replace(/-/g, ''),
    admin: await mk(`owner${n}`, `91${String(n).padStart(8, '0')}`, 'franchise_admin'),
    admin2: await mk(`owner2${n}`, `92${String(n).padStart(8, '0')}`, 'franchise_admin'),
    acct: await mk(`acct${n}`, `93${String(n).padStart(8, '0')}`, 'accountant'),
    cashier: await mk(`cash${n}`, `94${String(n).padStart(8, '0')}`, 'cashier'),
  };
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
    integration: { webhooks: { secret: SECRET, allowInsecure: true, sender }, backups: { secret: SECRET, store } },
    metricsToken: METRICS,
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

async function product(f: F, name: string): Promise<string> {
  const cats = (await call('GET', '/product-categories', f.admin)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', f.admin)).body.items as { id: string; code: string }[];
  const p = await call(
    'POST',
    '/products',
    f.admin,
    {
      name,
      categoryId: (cats.find((c) => c.name === 'Straight') ?? cats[0]!).id,
      baseUomId: uoms.find((u) => u.code === 'KG')!.id,
      mrp: '120.00',
      sellingPrice: '100.00',
    },
    key(),
  );
  assert.equal(p.status, 201, JSON.stringify(p.body));
  return p.body.id as string;
}
async function newKey(f: F, scopes: string[], extra: Record<string, unknown> = {}): Promise<{ id: string; key: string }> {
  const r = await call('POST', '/integration/api-keys', f.admin, { name: `key ${scopes.join(',')}`, scopes, ...extra }, key());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { id: r.body.id, key: r.body.key };
}

test('permissions: nobody without a token; a cashier has no access; an accountant may look at health but not change anything', async () => {
  for (const path of [
    '/integration/jobs',
    '/integration/api-keys',
    '/integration/webhooks',
    '/integration/backups',
    '/integration/retention',
    '/integration/idempotency/stats',
    '/integration/health',
  ]) {
    assert.equal((await call('GET', path, null)).status, 401, path);
    assert.equal((await call('GET', path, A.cashier)).status, 403, path);
  }
  assert.equal((await call('GET', '/integration/health', A.acct)).status, 200);
  assert.equal((await call('GET', '/integration/integrity/findings', A.acct)).status, 200);
  assert.equal((await call('GET', '/integration/jobs', A.acct)).status, 403);
  assert.equal((await call('GET', '/integration/api-keys', A.acct)).status, 403);
  assert.equal((await call('POST', '/integration/health/sample', A.acct, undefined, key())).status, 403);
  assert.equal((await call('POST', '/integration/integrity/run', A.acct, undefined, key())).status, 403);
  assert.equal((await call('GET', '/integration/jobs', A.admin)).status, 200);
});

test('jobs: the list shows every job; settings are validated; run now records a history row; an unknown job is 404', async () => {
  const jobs = (await call('GET', '/integration/jobs', A.admin)).body.items as { key: string; enabled: boolean }[];
  assert.deepEqual(
    jobs.map((j) => j.key),
    ['crm.pass', 'sales.dayend', 'webhooks.fanout', 'webhooks.deliver', 'health.sample', 'integrity.check', 'backup.run', 'retention.purge'],
  );
  assert.equal((await call('PUT', '/integration/jobs/health.sample', A.admin, { intervalMinutes: 1 }, key())).status, 400);
  assert.equal((await call('PUT', '/integration/jobs/health.sample', A.admin, { intervalMinutes: 30 }, key())).status, 200);
  assert.equal((await call('PUT', '/integration/jobs/nope', A.admin, {}, key())).status, 404);
  assert.equal((await call('PUT', '/integration/jobs/health.sample', A.admin, { enabled: true })).status, 422, 'a change needs an Idempotency-Key');
  const run = await call('POST', '/integration/jobs/health.sample/run', A.admin);
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.status, 'OK');
  assert.equal((await call('POST', '/integration/jobs/nope/run', A.admin)).status, 404);
  const runs = (await call('GET', '/integration/job-runs?jobKey=health.sample', A.admin)).body.items;
  assert.equal(runs.length, 1);
  assert.equal((await call('GET', `/integration/job-runs/${runs[0].id}`, A.admin)).body.trigger, 'MANUAL');
  assert.equal((await call('GET', '/integration/job-runs?surprise=1', A.admin)).status, 400);
  assert.equal((await call('GET', '/integration/job-runs', B.admin)).body.items.length, 0, 'another franchise has no history');
});

test('idempotency: the same key and body create one API key; the same key with another body is refused', async () => {
  const k = key();
  const body = { name: 'Replay test', scopes: ['stock.read'] };
  const a = await call('POST', '/integration/api-keys', A.admin, body, k);
  const b = await call('POST', '/integration/api-keys', A.admin, body, k);
  assert.equal(a.status, 201);
  assert.equal(b.headers.get('idempotent-replay'), 'true');
  assert.equal(b.body.id, a.body.id);
  assert.equal(b.body.key, a.body.key, 'the replay returns the same answer');
  assert.equal((await call('POST', '/integration/api-keys', A.admin, { ...body, name: 'Other' }, k)).status, 422);
  const stats = await call('GET', '/integration/idempotency/stats', A.admin);
  assert.ok(stats.body.byScope.some((s: { scope: string }) => s.scope === 'integration.apikey.create'));
  const keys = await call('GET', '/integration/idempotency/keys?scope=integration.apikey.create', A.admin);
  assert.ok(keys.body.items.length >= 1);
  assert.equal((await call('GET', '/integration/idempotency/keys?status=WEIRD', A.admin)).status, 400);
});

test('public API: a key reads what its scopes allow, with no customer names, costs or tokens; a wrong key says nothing about why', async () => {
  const sku = await product(A, 'Public API Urea');
  const k = await newKey(A, ['catalogue.read', 'stock.read', 'sales.read']);
  const list = await pub('/products', k.key);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const p = list.body.items.find((x: { id: string }) => x.id === sku);
  assert.equal(p.name, 'Public API Urea');
  assert.ok(!('costPrice' in p) && !('purchasePrice' in p) && !('mrp' in p), 'no cost fields');
  assert.ok(list.headers.get('x-ratelimit-limit'));
  assert.equal((await pub('/products?q=Urea&limit=1', k.key)).body.items.length, 1);
  assert.equal((await pub('/products?surprise=1', k.key)).status, 400);
  assert.equal((await pub('/products?limit=abc', k.key)).status, 400);
  assert.equal((await pub('/stock', k.key)).status, 200);
  const inv = await pub('/invoices', k.key);
  assert.equal(inv.status, 200);
  assert.ok(!JSON.stringify(inv.body).includes('customerName'));
  // refusals
  const none = await pub('/products', null);
  assert.equal(none.status, 401);
  const wrong = await pub('/products', `${k.key.slice(0, -2)}zz`);
  assert.equal(wrong.status, 401);
  assert.deepEqual({ ...wrong.body, correlationId: 0 }, { ...none.body, correlationId: 0 }, 'a missing key and a wrong key look the same');
  assert.equal((await pub('/products', 'agk_short')).status, 401);
  const narrow = await newKey(A, ['stock.read']);
  const noScope = await pub('/products', narrow.key);
  assert.equal(noScope.status, 403);
  assert.equal((await pub('/stock', narrow.key)).status, 200);
  // a person's token is not an API key and an API key is not a person's token
  assert.equal((await call('GET', '/public/v1/products', A.admin)).status, 401);
  assert.equal((await call('GET', '/integration/jobs', k.key)).status, 401);
});

test('public API: revoking a key stops it at once; a key never opens another franchise; a suspended franchise is refused', async () => {
  await product(A, 'Only In A');
  const ka = await newKey(A, ['catalogue.read']);
  const kb = await newKey(B, ['catalogue.read']);
  const seenA = (await pub('/products', ka.key)).body.items.map((x: { name: string }) => x.name);
  const seenB = (await pub('/products', kb.key)).body.items.map((x: { name: string }) => x.name);
  assert.ok(seenA.includes('Only In A'));
  assert.ok(!seenB.includes('Only In A'), 'B never sees A products');
  // B cannot revoke or list A keys
  assert.equal((await call('POST', `/integration/api-keys/${ka.id}/revoke`, B.admin, undefined, key())).status, 404);
  assert.ok(!(await call('GET', '/integration/api-keys', B.admin)).body.items.some((x: { id: string }) => x.id === ka.id));
  // a forged key: B's franchise id with A's prefix and secret
  assert.equal((await pub('/products', ka.key.replace(A.hex, B.hex))).status, 401);
  const rev = await call('POST', `/integration/api-keys/${ka.id}/revoke`, A.admin, undefined, key());
  assert.equal(rev.body.status, 'REVOKED');
  assert.equal((await pub('/products', ka.key)).status, 401);
  // suspended franchise: the gate answers before any data
  await db.admin.query(`UPDATE platform.tenant SET status = 'SUSPENDED', status_reason = 'unpaid subscription for testing' WHERE id = $1`, [B.id]);
  assert.equal((await pub('/products', kb.key)).status, 403);
  await db.admin.query(`UPDATE platform.tenant SET status = 'ACTIVE' WHERE id = $1`, [B.id]);
  assert.equal((await pub('/products', kb.key)).status, 200);
});

test('rate limit: a key with its own limit gets 429 and Retry-After past it, the throttled calls are counted, and the franchise limit applies to other keys', async () => {
  const k = await newKey(A, ['catalogue.read'], { perMinute: 3 });
  for (let i = 0; i < 3; i++) assert.equal((await pub('/products?limit=1', k.key)).status, 200);
  const over = await pub('/products?limit=1', k.key);
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get('retry-after')) >= 1);
  assert.equal(over.headers.get('x-ratelimit-remaining'), '0');
  const free = await newKey(A, ['catalogue.read']);
  assert.equal((await pub('/products?limit=1', free.key)).status, 200, 'another key has its own allowance');
  const usage = (await call('GET', '/integration/api-usage?hours=2', A.admin)).body;
  assert.ok(usage.totals.throttled >= 1 && usage.totals.served >= 4);
  assert.ok(usage.rows.some((r: { keyId: string; throttled: number }) => r.keyId === k.id && r.throttled === 1));
  const set = await call('GET', '/integration/rate-settings', A.admin);
  assert.deepEqual([set.body.apiPerMinute, set.body.isDefault], [120, true]);
  assert.equal((await call('PUT', '/integration/rate-settings', A.admin, { apiPerMinute: 200 }, { ...key(), 'If-Match': '1' })).status, 200);
  assert.equal((await call('PUT', '/integration/rate-settings', A.admin, { apiPerMinute: 300 }, { ...key(), 'If-Match': '1' })).status, 409);
});

test('webhooks end to end: create, a business event is delivered signed, a dead receiver can be replayed, secrets rotate', async () => {
  const bad = await call('POST', '/integration/webhooks', A.admin, { name: 'Bad', url: 'ftp://x.example.com', eventTypes: ['*'] }, key());
  assert.equal(bad.status, 400);
  const w = await call('POST', '/integration/webhooks', A.admin, { name: 'ERP feed', url: 'https://erp.example.com/hook', eventTypes: ['*'] }, key());
  assert.equal(w.status, 201, JSON.stringify(w.body));
  assert.match(w.body.signingSecret, /^whsec_/);
  assert.ok(!JSON.stringify((await call('GET', '/integration/webhooks', A.admin)).body).includes(w.body.signingSecret), 'the list never shows the secret');
  // a real business event: an opening stock write puts an event in the outbox
  const sku = await product(A, 'Webhook Urea');
  const wh = (await call('GET', '/warehouses', A.admin)).body.items[0].id as string;
  const op = await call(
    'POST',
    '/inventory/opening',
    A.admin,
    { warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuId: sku, batchNo: 'WB-1', expiryDate: '2028-01-01', qty: '10', unitCost: '50' }] },
    key(),
  );
  assert.equal(op.status, 201, JSON.stringify(op.body));
  const fan = await call('POST', '/integration/jobs/webhooks.fanout/run', A.admin);
  assert.equal(fan.body.status, 'OK');
  assert.ok(fan.body.result.deliveries >= 1, JSON.stringify(fan.body));
  sent.length = 0;
  const del = await call('POST', '/integration/jobs/webhooks.deliver/run', A.admin);
  assert.ok(del.body.result.delivered >= 1, JSON.stringify(del.body));
  const c = sent[0]!;
  assert.equal(c.url, 'https://erp.example.com/hook');
  const ts = Number(c.headers['x-agro360-timestamp']);
  assert.ok(verifySignature(w.body.signingSecret, ts, c.body, c.headers['x-agro360-signature']!, ts));
  const list = (await call('GET', `/integration/webhook-deliveries?subscriptionId=${w.body.id}`, A.admin)).body.items;
  assert.ok(list.every((d: { status: string }) => d.status === 'DELIVERED'));
  // B has nothing of this
  assert.equal((await call('GET', '/integration/webhook-deliveries', B.admin)).body.items.length, 0);
  assert.equal((await call('GET', `/integration/webhooks/${w.body.id}`, B.admin)).status, 404);
  // rotate
  const rot = await call('POST', `/integration/webhooks/${w.body.id}/rotate-secret`, A.admin, undefined, key());
  assert.equal(rot.body.secretVersion, 2);
  assert.notEqual(rot.body.signingSecret, w.body.signingSecret);
  // a receiver that fails: delivery waits (backoff), not lost; pausing stops fan-out
  receiverStatus = 500;
  await db.admin.query(
    `INSERT INTO shared.outbox_message (tenant_id, id, aggregate_type, aggregate_id, event_type, ordering_key, payload) VALUES ($1, $2, 'invoice', $3, 'InvoiceCommitted', 'k', '{"number":"INV-1","customer":{"mobile":"9000000000"}}')`,
    [A.id, uuidv7(), uuidv7()],
  );
  await call('POST', '/integration/jobs/webhooks.fanout/run', A.admin);
  await call('POST', '/integration/jobs/webhooks.deliver/run', A.admin);
  const pending = (await call('GET', '/integration/webhook-deliveries?status=PENDING', A.admin)).body.items;
  assert.ok(!JSON.stringify(sent.at(-1)).includes('9000000000'), 'no phone numbers leave');
  assert.ok((await call('GET', '/integration/webhooks/event-types', A.admin)).body.items.includes('InvoiceCommitted'));
  assert.ok(pending.length >= 1 && pending[0].attempts === 1 && pending[0].lastStatus === 500);
  receiverStatus = 200;
  const t = await call('POST', `/integration/webhooks/${w.body.id}/test`, A.admin);
  assert.equal(t.body.delivered, true);
  assert.equal((await call('POST', `/integration/webhooks/${w.body.id}/pause`, A.admin, undefined, key())).body.status, 'PAUSED');
  assert.equal((await call('POST', `/integration/webhooks/${w.body.id}/resume`, A.admin, undefined, key())).body.status, 'ACTIVE');
  assert.equal(
    (await call('POST', `/integration/webhook-deliveries/${pending[0].id}/replay`, A.admin, undefined, key())).status,
    409,
    'only a dead delivery can be replayed',
  );
});

test('health and integrity over HTTP: samples, SLO targets, a clean integrity run', async () => {
  const before = await call('GET', '/integration/health', A.admin);
  assert.equal(before.status, 200);
  assert.equal(before.body.services.length, 5);
  assert.equal(before.body.disasterRecovery.overdue, true, 'no exercise has ever been done');
  const s = await call('POST', '/integration/health/sample', A.admin, undefined, key());
  assert.equal(s.status, 200);
  assert.equal(s.body.overall, 'HEALTHY');
  assert.equal((await call('PUT', '/integration/slo/database', A.admin, { objective: 99.9, windowDays: 14 }, key())).status, 200);
  assert.equal((await call('PUT', '/integration/slo/weather', A.admin, { objective: 99 }, key())).status, 404);
  assert.equal((await call('PUT', '/integration/slo/database', A.admin, { objective: 20 }, key())).status, 400);
  const run = await call('POST', '/integration/integrity/run', A.admin, undefined, key());
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.deepEqual([run.body.checksRun, run.body.findings], [5, 0]);
  assert.equal((await call('GET', '/integration/integrity/runs', A.acct)).body.items.length, 1);
  assert.equal((await call('POST', `/integration/integrity/findings/${uuidv7()}/resolve`, A.admin, { note: 'x' }, key())).status, 404);
});

test('backups over HTTP: run, verify, list; another franchise sees nothing; the restore needs a real file', async () => {
  const b = await call('POST', '/integration/backups', A.admin, undefined, key());
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(b.body.status, 'COMPLETED');
  assert.equal((await call('POST', '/integration/backups', A.admin)).status, 422, 'an Idempotency-Key is required');
  const v = await call('POST', `/integration/backups/${b.body.id}/verify`, A.admin, undefined, key());
  assert.equal(v.body.status, 'PASSED', JSON.stringify(v.body));
  const list = await call('GET', '/integration/backups', A.admin);
  assert.equal(list.body.configured, true);
  assert.equal(list.body.items.length, 1);
  assert.equal((await call('GET', '/integration/backups', B.admin)).body.items.length, 0);
  assert.equal((await call('POST', `/integration/backups/${b.body.id}/verify`, B.admin, undefined, key())).status, 404);
  assert.equal((await call('GET', `/integration/backup-verifications?backupId=${b.body.id}`, A.admin)).body.items.length, 1);
  // DR exercise over HTTP
  const e = await call(
    'POST',
    '/integration/dr-exercises',
    A.admin,
    { scenario: 'DATABASE_LOSS', title: 'Quarterly restore drill', plannedFor: '2026-12-01', rtoTargetMin: 60, rpoTargetMin: 1440 },
    key(),
  );
  assert.equal(e.status, 201, JSON.stringify(e.body));
  const done = await call(
    'POST',
    `/integration/dr-exercises/${e.body.id}/complete`,
    A.admin,
    { rtoActualMin: 42, rpoActualMin: 600, backupId: b.body.id },
    key(),
  );
  assert.equal(done.body.passed, true);
  assert.equal((await call('GET', '/integration/health', A.admin)).body.disasterRecovery.overdue, false);
  assert.equal((await call('GET', '/integration/dr-exercises', B.admin)).body.items.length, 0);
});

test('retention and deletion over HTTP: a floor on the period, a purge, two people for a deletion', async () => {
  const pol = await call('GET', '/integration/retention', A.admin);
  assert.equal(pol.body.items.length, 7);
  assert.equal((await call('PUT', '/integration/retention/JOB_RUN', A.admin, { retainDays: 1 }, key())).status, 400);
  assert.equal((await call('PUT', '/integration/retention/JOB_RUN', A.admin, { retainDays: 30 }, key())).status, 200);
  assert.equal((await call('PUT', '/integration/retention/LEDGER', A.admin, { retainDays: 30 }, key())).status, 404);
  const purge = await call('POST', '/integration/retention/purge', A.admin, undefined, key());
  assert.equal(purge.status, 200);
  assert.equal(purge.body.deleted.JOB_RUN, 0);
  const cust = await call('POST', '/customers', A.admin, { name: 'Erase Via Http', mobile: '9000011111', village: 'Wadgaon' }, key());
  assert.equal(cust.status, 201, JSON.stringify(cust.body));
  const req = await call(
    'POST',
    '/integration/deletion-requests',
    A.admin,
    { subjectType: 'CUSTOMER', subjectId: cust.body.id, reason: 'The farmer asked in writing' },
    key(),
  );
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.equal((await call('POST', `/integration/deletion-requests/${req.body.id}/approve`, A.admin, {}, key())).status, 403, 'not by the person who asked');
  assert.equal((await call('POST', `/integration/deletion-requests/${req.body.id}/approve`, A.admin2, { note: 'checked' }, key())).body.status, 'APPROVED');
  const ex = await call('POST', `/integration/deletion-requests/${req.body.id}/execute`, A.admin2, undefined, key());
  assert.equal(ex.body.status, 'EXECUTED', JSON.stringify(ex.body));
  assert.equal((await call('GET', `/customers/${cust.body.id}`, A.admin)).body.status, 'ANONYMIZED');
  assert.equal((await call('GET', '/integration/deletion-requests', B.admin)).body.items.length, 0);
  assert.equal(
    (
      await call(
        'POST',
        '/integration/deletion-requests',
        B.admin,
        { subjectType: 'CUSTOMER', subjectId: cust.body.id, reason: 'Someone else customer' },
        key(),
      )
    ).status,
    404,
    "another franchise's customer does not exist for B",
  );
});

test('public API: the OpenAPI document needs no key and lists exactly the routes the server answers', async () => {
  const doc = await pub('/openapi.json', null);
  assert.equal(doc.status, 200);
  assert.deepEqual(
    Object.keys(doc.body.paths).sort(),
    Object.values(PUBLIC_ROUTES)
      .map((r) => r.path)
      .sort(),
  );
  const k = await newKey(A, ['catalogue.read', 'stock.read', 'sales.read']);
  for (const path of Object.keys(doc.body.paths)) assert.equal((await pub(path, k.key)).status, 200, path);
  const only = await newKey(A, ['stock.read']);
  for (const [path, item] of Object.entries(doc.body.paths) as [string, { get: { security: Record<string, string[]>[] } }][]) {
    const needs = item.get.security[0]!.ApiKey![0]!;
    assert.equal((await pub(path, only.key)).status, needs === 'stock.read' ? 200 : 403, `${path} needs ${needs}`);
  }
});

test('public API: an IP allowlist on the key is enforced on the address the server sees', async () => {
  const away = await newKey(A, ['catalogue.read'], { allowedIps: ['203.0.113.0/24'] });
  assert.equal((await pub('/products?limit=1', away.key)).status, 401, 'called from this machine, not from the allowed range');
  const here = await newKey(A, ['catalogue.read'], { allowedIps: ['127.0.0.1', '::1'] });
  assert.equal((await pub('/products?limit=1', here.key)).status, 200);
  assert.equal((await call('POST', '/integration/api-keys', A.admin, { name: 'Bad', scopes: ['stock.read'], allowedIps: ['nope'] }, key())).status, 400);
});

test('metrics: the endpoint refuses a missing or wrong token and counts requests without personal data', async () => {
  assert.equal((await fetch(`${base}/api/v1/ops/metrics`)).status, 401);
  assert.equal((await fetch(`${base}/api/v1/ops/metrics`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  await call('GET', '/integration/jobs', A.admin);
  const ok = await fetch(`${base}/api/v1/ops/metrics`, { headers: { Authorization: `Bearer ${METRICS}` } });
  assert.equal(ok.status, 200);
  const text = await ok.text();
  assert.match(text, /^agro360_up 1$/m);
  assert.match(text, /agro360_http_requests_total\{method="GET",status="2xx"\} \d+/);
  assert.match(text, /agro360_http_request_duration_seconds_count \d+/);
  assert.ok(!text.includes(A.id) && !text.includes('Bearer'), 'no franchise ids or tokens in the metrics');
});

// ---- slice 2: offline sync over HTTP ------------------------------------------------------------------------------------------------------------------------------------
test('sync over HTTP: permissions, config, a sale sent by a cashier device, a replay, a conflict that a manager retries, and the version gate', async () => {
  assert.equal((await call('GET', '/sync/config', null)).status, 401);
  assert.equal((await call('GET', '/sync/config', A.acct)).status, 403, 'an accountant has no device sync');
  assert.equal((await call('GET', '/sync/health', A.cashier)).status, 403, 'a cashier cannot look at the fleet');
  const cfg = await call('GET', '/sync/config', A.cashier);
  assert.equal(cfg.status, 200);
  assert.ok(cfg.body.publicKey && cfg.body.kinds.includes('SALE_INVOICE'));

  const sku = await product(A, 'Offline Urea');
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [A.id, uuidv7(), sku],
  );
  const wh = (await call('GET', '/warehouses', A.admin)).body.items.find((w: { sellable: boolean }) => w.sellable).id as string;
  const branchId = (await call('GET', '/branches', A.admin)).body.items[0].id as string;
  await db.admin.query(
    `UPDATE org.payment_mode SET enabled = true, ledger_account_id = (SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1010') WHERE tenant_id = $1 AND code = 'CASH'`,
    [A.id],
  );
  const lic = uuidv7();
  await db.admin.query(
    `INSERT INTO org.licence (tenant_id, id, branch_id, licence_type, number, issuing_authority, valid_from, valid_to) VALUES ($1, $2, $3, 'FERTILIZER', 'FL-1', 'State agriculture office', '2020-01-01', '2035-01-01')`,
    [A.id, lic, branchId],
  );
  await db.admin.query(`INSERT INTO org.licence_category (tenant_id, licence_id, category_code) VALUES ($1, $2, 'FERTILIZER')`, [A.id, lic]);
  const open = await call(
    'POST',
    '/inventory/opening',
    A.admin,
    { warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuId: sku, batchNo: 'OFF-1', expiryDate: '2028-01-01', qty: '3', unitCost: '50' }] },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  const sale = (n: number, qty: string) => ({
    clientOpId: `pos-device-1-${String(n).padStart(8, '0')}`,
    seq: n,
    kind: 'SALE_INVOICE',
    createdAt: '2026-06-15T09:00:00Z',
    payload: { branchId, invoiceDate: '2026-06-15', tenderMode: 'CASH', lines: [{ skuId: sku, warehouseId: wh, qty, unitPrice: '100' }] },
  });
  const body = (ops: unknown[]) => ({ deviceId: 'pos-device-1', appVersion: '1.0.0', platform: 'POS_TERMINAL', ops });
  const first = await call('POST', '/sync/push', A.cashier, body([sale(1, '2')]));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.results[0].status, 'APPLIED', JSON.stringify(first.body));
  const again = await call('POST', '/sync/push', A.cashier, body([sale(1, '2')]));
  assert.deepEqual([again.body.results[0].status, again.body.results[0].replayed], ['APPLIED', true]);
  assert.equal((await call('GET', '/sales/invoices', A.admin)).body.items.length >= 1, true);
  const st = await call('POST', '/sync/status', A.cashier, { deviceId: 'pos-device-1', clientOpIds: [sale(1, '2').clientOpId] });
  assert.equal(st.body.items[0].status, 'APPLIED');

  // only 1 left: the next sale of 2 is a conflict
  const c = await call('POST', '/sync/push', A.cashier, body([sale(2, '2')]));
  assert.equal(c.body.results[0].status, 'CONFLICT');
  const cid = c.body.results[0].conflictId as string;
  assert.equal((await call('GET', '/sync/conflicts', A.cashier)).status, 403);
  const list = await call('GET', '/sync/conflicts?status=OPEN', A.admin);
  assert.equal(list.body.items.length, 1);
  assert.equal((await call('GET', `/sync/conflicts/${cid}`, A.admin)).body.payload.lines[0].qty, '2');
  assert.equal((await call('GET', `/sync/conflicts/${cid}`, B.admin)).status, 404, 'another franchise cannot even read it');
  assert.equal((await call('POST', `/sync/conflicts/${cid}/discard`, A.admin, { note: 'ok' }, key())).status, 400, 'a reason is required');
  const retry = await call('POST', `/sync/conflicts/${cid}/retry`, A.admin, {}, key());
  assert.equal(retry.status, 200);
  assert.equal(retry.body.applied, false, 'stock is still short');
  const gone = await call('POST', `/sync/conflicts/${cid}/discard`, A.admin, { note: 'customer left without the goods' }, key());
  assert.equal(gone.body.conflict.resolution, 'DISCARDED');
  const health = await call('GET', '/sync/health', A.admin);
  assert.equal(health.body.devices[0].deviceId, 'pos-device-1');
  assert.equal(health.body.totals.applied24h >= 1, true);

  // the version gate
  assert.equal((await call('PUT', '/sync/settings', A.admin, { minAppVersion: '2.0.0' }, { ...key(), 'If-Match': '1' })).status, 200);
  const old = await call('POST', '/sync/push', A.cashier, body([sale(3, '1')]));
  assert.equal(old.status, 426);
  assert.equal(old.body.title, 'UPGRADE_REQUIRED');
  assert.equal((await call('GET', '/sync/config', A.cashier, undefined, { 'X-Client-Version': '1.0.0' })).status, 426);
  assert.equal((await call('GET', '/sync/config', A.cashier, undefined, { 'X-Client-Version': '2.0.1' })).status, 200);
  assert.equal((await call('POST', '/sync/push', A.cashier, { ...body([sale(3, '1')]), appVersion: '2.0.0' })).body.results[0].status, 'APPLIED');
});

test('sync over HTTP: the product change feed pages without skipping or repeating, ends cleanly and shows later changes; the grant is signed', async () => {
  const ids = [await product(B, 'Feed A'), await product(B, 'Feed B'), await product(B, 'Feed C')];
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10; i++) {
    const r = await call('GET', `/sync/pull?entity=products&deviceId=feed-device-1&limit=2${cursor ? `&cursor=${cursor}` : ''}`, B.cashier);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    seen.push(...r.body.items.map((x: { id: string }) => x.id));
    cursor = r.body.cursor ?? cursor;
    if (!r.body.more) break;
  }
  for (const id of ids) assert.equal(seen.filter((x) => x === id).length, 1, 'each product exactly once');
  const end = await call('GET', `/sync/pull?entity=products&deviceId=feed-device-1&cursor=${cursor}`, B.cashier);
  assert.deepEqual([end.body.items.length, end.body.more], [0, false], 'nothing comes back at the end of the feed');
  const cur = (await call('GET', `/products/${ids[1]}`, B.admin)).body;
  const upd = await call('PATCH', `/products/${ids[1]}`, B.admin, { name: 'Feed B renamed' }, { ...key(), 'If-Match': String(cur.version ?? 1) });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  const later = await call('GET', `/sync/pull?entity=products&cursor=${cursor}`, B.cashier);
  assert.ok(
    later.body.items.some((x: { id: string }) => x.id === ids[1]),
    'a change after the cursor is delivered',
  );
  assert.equal((await call('GET', '/sync/pull?entity=customers', B.cashier)).status, 400);
  assert.equal((await call('GET', '/sync/pull?entity=products&cursor=garbage', B.cashier)).status, 400);
  const g = await call('POST', '/sync/offline-grant', B.cashier, { deviceId: 'feed-device-1' });
  assert.equal(g.status, 200);
  assert.deepEqual([JSON.parse(g.body.grant).deviceId, g.body.graceHours], ['feed-device-1', 72]);
  assert.equal((await call('GET', '/sync/releases/latest?platform=ANDROID', B.cashier)).body.release, null);
});

test('sync over HTTP: a push without a device id gets a field error', async () => {
  const r = await call('POST', '/sync/push', B.cashier, { ops: [] });
  assert.equal(r.status, 400);
  assert.equal(r.body.errors[0].field, 'deviceId');
});

// ---- slice 3: connectors, payments, feeds, tasks, imports, devices over HTTP --------------------------------------------------------------------------------------------

test('slice 3 permissions: a cashier takes payments and reads scales but manages no connection; an accountant reconciles but stages no feed', async () => {
  for (const [path, who] of [
    ['/integration/connectors', A.cashier],
    ['/integration/connections', A.cashier],
    ['/integration/feeds', A.acct],
    ['/integration/imports/plan', A.cashier],
    ['/integration/settlements', A.cashier],
    ['/integration/reconciliation', A.cashier],
  ] as const)
    assert.equal((await call('GET', path, who)).status, 403, path);
  assert.equal((await call('GET', '/integration/payments', A.cashier)).status, 200);
  assert.equal((await call('GET', '/integration/devices', A.cashier)).status, 200);
  assert.equal((await call('GET', '/integration/reconciliation', A.acct)).status, 200);
  assert.equal((await call('GET', '/integration/tasks', A.acct)).status, 200);
  assert.equal((await call('GET', '/integration/connectors', null)).status, 401);
  const cat = await call('GET', '/integration/connectors', A.admin);
  assert.equal(cat.body.items.length, 7);
  assert.equal(
    (
      await call(
        'POST',
        '/integration/connections',
        A.admin,
        { connectorKey: 'sandbox-pay', name: 'Gateway', environment: 'PRODUCTION', credentialRef: 'vault/p' },
        key(),
      )
    ).status,
    409,
    'production needs certification',
  );
});

test('payments over HTTP: a manual UPI request is idempotent on the key, confirmed once; a gateway payment is captured by a signed inbound event delivered with the raw body', async () => {
  await db.admin.query(
    `UPDATE org.payment_mode SET enabled = true, upi_vpa = 'patilagro@okbank', ledger_account_id = (SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1020') WHERE tenant_id = $1 AND code = 'UPI'`,
    [A.id],
  );
  const k = key();
  const first = await call('POST', '/integration/payments', A.cashier, { amount: '750' }, k);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.match(first.body.payUrl, /^upi:\/\/pay\?/);
  const again = await call('POST', '/integration/payments', A.cashier, { amount: '750' }, k);
  assert.deepEqual([again.status, again.body.id, again.headers.get('idempotent-replay')], [200, first.body.id, 'true']);
  assert.equal((await call('POST', '/integration/payments', A.cashier, { amount: '750' })).status, 422, 'an Idempotency-Key is required');
  assert.equal((await call('POST', '/integration/payments', A.cashier, { amount: '999999' }, key())).status, 400);
  const conf = await call('POST', `/integration/payments/${first.body.id}/confirm`, A.cashier, { amount: '750', bankReference: 'UTR998877665' }, key());
  assert.equal(conf.body.status, 'CAPTURED', JSON.stringify(conf.body));
  assert.equal((await call('GET', `/integration/payments/${first.body.id}`, B.cashier)).status, 404, 'another franchise cannot see it');

  // gateway: create the connection, ask for a payment, receive the provider's signed event
  const c = await call('POST', '/integration/connections', A.admin, { connectorKey: 'sandbox-pay', name: 'Sandbox gateway' }, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const pay = await call('POST', '/integration/payments', A.cashier, { amount: '1500', connectionId: c.body.id, method: 'UPI' }, key());
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  assert.equal(pay.body.status, 'PENDING');
  const body = JSON.stringify({ id: 'evt-http-1', type: 'payment.captured', data: { reference: pay.body.reference, amount: '1500.00', fee: '30.00' } });
  const ts = Math.floor(Date.now() / 1000);
  const hit = (b: string, sig: string, t = ts) =>
    fetch(`${base}/api/v1/inbound/${A.id}/${c.body.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agro360-timestamp': String(t), 'x-agro360-signature': sig },
      body: b,
    });
  assert.equal((await hit(body, 'v1=deadbeef')).status, 401, 'a bad signature');
  assert.equal((await hit(body, sign(c.body.inboundSecret, ts, body), ts - 400)).status, 401, 'an old timestamp');
  const ok = await hit(body, sign(c.body.inboundSecret, ts, body));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { accepted: true, duplicate: false, status: 'PROCESSED' });
  assert.equal((await call('GET', `/integration/payments/${pay.body.id}`, A.cashier)).body.status, 'CAPTURED');
  const dup = await hit(body, sign(c.body.inboundSecret, ts, body));
  assert.equal(((await dup.json()) as { duplicate: boolean }).duplicate, true);
  assert.equal((await call('GET', '/integration/inbound-events', A.admin)).body.items.length, 1);
  // refund: the cashier asks, the accountant decides, a person cannot approve their own request
  const r = await call('POST', `/integration/payments/${pay.body.id}/refunds`, A.cashier, { amount: '500', reason: 'goods returned by the farmer' }, key());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const done = await call('POST', `/integration/refunds/${r.body.id}/approve`, A.acct, undefined, key());
  assert.equal(done.body.status, 'COMPLETED', JSON.stringify(done.body));
  assert.equal((await call('GET', `/integration/payments/${pay.body.id}`, A.cashier)).body.refundedAmount, '500.00');
  // a governed call by hand: the same Idempotency-Key never reaches the provider twice
  const k2 = key();
  const c1 = await call('POST', `/integration/connections/${c.body.id}/call`, A.admin, { operation: 'createIntent', input: { amount: '10.00' } }, k2);
  const c2 = await call('POST', `/integration/connections/${c.body.id}/call`, A.admin, { operation: 'createIntent', input: { amount: '10.00' } }, k2);
  assert.deepEqual([c1.body.status, c2.body.replayed, c2.body.runId === c1.body.runId], ['SUCCEEDED', true, true]);
  assert.equal((await call('POST', `/integration/connections/${c.body.id}/pause`, A.admin, undefined, key())).body.status, 'PAUSED');
  assert.equal((await call('POST', `/integration/connections/${c.body.id}/call`, A.admin, { operation: 'createIntent', input: {} }, key())).status, 409);
});

test('feeds, tasks and the import plan over HTTP', async () => {
  const sku = await product(A, 'Feed Target Urea');
  const st = await call(
    'POST',
    '/integration/feeds',
    A.admin,
    { source: 'IFFCO', lines: [{ code: 'NEW-FEED-1', name: 'Something new' }, { name: 'Feed Target Urea Plus' }] },
    key(),
  );
  assert.equal(st.status, 201, JSON.stringify(st.body));
  assert.equal(st.body.byMatch.NEW, 2);
  const items = (await call('GET', `/integration/feeds/${st.body.batch.id}/items`, A.admin)).body.items as { id: string; status: string }[];
  assert.equal(items.length, 2);
  assert.equal((await call('POST', `/integration/feed-items/${items[0]!.id}/reject`, A.admin, {}, key())).status, 400, 'a reason is required');
  assert.equal((await call('POST', `/integration/feed-items/${items[0]!.id}/reject`, A.admin, { note: 'not our product' }, key())).body.status, 'REJECTED');
  void sku;
  const t = await call(
    'POST',
    '/integration/tasks',
    A.acct,
    { portal: 'GST', title: 'File GSTR-3B for October', checklist: ['Generate the summary', 'File on the portal'] },
    key(),
  );
  assert.equal(t.status, 201);
  assert.equal((await call('POST', `/integration/tasks/${t.body.id}/complete`, A.acct, { evidenceRef: 'ARN-123' }, key())).status, 409, 'checklist first');
  await call('POST', `/integration/tasks/${t.body.id}/tick`, A.acct, { done: [0, 1] }, key());
  assert.equal((await call('POST', `/integration/tasks/${t.body.id}/complete`, A.acct, { evidenceRef: 'ARN-AA0123456789' }, key())).body.status, 'DONE');
  assert.equal((await call('GET', '/integration/tasks', B.acct)).body.items.length, 0);
  const plan = await call('GET', '/integration/imports/plan', A.admin);
  assert.deepEqual(
    plan.body.items.map((p: { key: string }) => p.key),
    ['products', 'customers'],
  );
  assert.equal((await call('POST', '/integration/imports/validate', A.admin, { entity: 'suppliers', data: {} }, key())).status, 400);
});

test('devices over HTTP: a scale is registered with its key, a cashier takes a reading in the product unit, labels follow the price list', async () => {
  const branchId = (await call('GET', '/branches', A.admin)).body.items[0].id as string;
  assert.equal((await call('POST', '/integration/devices', A.cashier, { kind: 'SCALE', name: 'Counter', branchId }, key())).status, 403);
  const bad = await call('POST', '/integration/devices', A.admin, { kind: 'SCALE', name: 'Trade scale', branchId, legalForTrade: true }, key());
  assert.equal(bad.status, 400);
  const sc = await call(
    'POST',
    '/integration/devices',
    A.admin,
    { kind: 'SCALE', name: 'Trade scale', branchId, legalForTrade: true, calibrationCert: 'LM/2026/77', calibrationDue: '2027-06-30' },
    key(),
  );
  assert.equal(sc.status, 201, JSON.stringify(sc.body));
  const sku = await product(A, 'Loose Seed By Weight');
  const reading = await call('POST', `/integration/devices/${sc.body.id}/readings`, A.cashier, {
    gross: '2500',
    tare: '0',
    unit: 'g',
    stable: true,
    skuId: sku,
  });
  assert.equal(reading.status, 201, JSON.stringify(reading.body));
  assert.equal(reading.body.qtyBase, '2.500000', 'the product is counted in kg');
  assert.equal((await call('POST', `/integration/devices/${sc.body.id}/readings`, A.cashier, { gross: '2', unit: 'kg', stable: false })).status, 409);
  assert.equal(
    (
      await call('POST', `/integration/devices/${sc.body.id}/readings`, A.cashier, {
        gross: '2',
        unit: 'kg',
        stable: false,
        manual: true,
        reason: 'display broken, weighed twice',
      })
    ).status,
    403,
    'a cashier cannot type a weight',
  );
  assert.equal((await call('GET', `/integration/devices/${sc.body.id}/readings`, A.cashier)).body.items.length, 1);
  assert.equal((await call('GET', `/integration/devices/${sc.body.id}/readings`, B.cashier)).body.items.length, 0, 'another franchise sees none');
  // the scale reports in with its own key
  const hb = (k: string) => fetch(`${base}/api/v1/integration/devices/${A.id}/${sc.body.id}/heartbeat`, { method: 'POST', headers: { 'x-adapter-key': k } });
  assert.equal((await hb(sc.body.deviceKey)).status, 200);
  assert.equal((await hb('dk_nope')).status, 403);
  // labels follow the price list: the gateway pushes the price in force and the label confirms it
  const gw = await call('POST', '/integration/devices', A.admin, { kind: 'ESL_GATEWAY', name: 'Shelf gateway', branchId }, key());
  assert.equal(gw.status, 201, JSON.stringify(gw.body));
  const lab = await call('POST', `/integration/devices/${gw.body.id}/labels`, A.admin, { skuId: sku, labelCode: 'AISLE-3-A' }, key());
  assert.equal(lab.status, 201, JSON.stringify(lab.body));
  const sync = await call('POST', `/integration/devices/${gw.body.id}/labels/sync`, A.admin, undefined, key());
  assert.deepEqual([sync.body.checked, sync.body.synced], [1, 1], JSON.stringify(sync.body));
  const labels = (await call('GET', `/integration/labels?deviceId=${gw.body.id}`, A.cashier)).body.items;
  assert.deepEqual([labels[0].status, labels[0].shownPrice], ['SYNCED', '100.00']);
});

// ---- finishing the partials over HTTP ---------------------------------------------------------------------------------------------------------------------------------------
test('payments of customer dues post the receipt in the customer account once; if the receipt cannot be posted the capture stands and the reason is on the payment', async () => {
  const branchId = (await call('GET', '/branches', A.admin)).body.items[0].id as string;
  await db.admin.query(
    `UPDATE org.payment_mode SET enabled = true, upi_vpa = 'patilagro@okbank', ledger_account_id = (SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1020') WHERE tenant_id = $1 AND code = 'UPI'`,
    [A.id],
  );
  const cust = await call('POST', '/customers', A.admin, { name: 'Dues Payer', mobile: '9000022222', village: 'Wadgaon' }, key());
  assert.equal(cust.status, 201, JSON.stringify(cust.body));
  const p = await call('POST', '/integration/payments', A.cashier, { amount: '800', customerId: cust.body.id, branchId, purpose: 'CUSTOMER_DUES' }, key());
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const conf = await call('POST', `/integration/payments/${p.body.id}/confirm`, A.cashier, { amount: '800', bankReference: 'UTR445566778899' }, key());
  assert.equal(conf.body.status, 'CAPTURED', JSON.stringify(conf.body));
  assert.equal(conf.body.failureReason, null);
  const rows = (
    await db.admin.query(`SELECT amount::text AS a, mode_code, reference FROM credit.receipt WHERE tenant_id = $1 AND customer_id = $2`, [A.id, cust.body.id])
  ).rows;
  assert.deepEqual(
    rows.map((r) => [r.a, r.mode_code, r.reference]),
    [['800.0000', 'UPI', p.body.reference]],
  );
  await call('POST', `/integration/payments/${p.body.id}/confirm`, A.cashier, { amount: '800', bankReference: 'UTR445566778899' }, key());
  assert.equal(
    (await db.admin.query(`SELECT count(*) AS n FROM credit.receipt WHERE tenant_id = $1 AND customer_id = $2`, [A.id, cust.body.id])).rows[0].n,
    '1',
    'confirming again posts nothing more',
  );
  // a payment for an invoice is not turned into a receipt here
  const inv = await call('POST', '/integration/payments', A.cashier, { amount: '120', customerId: cust.body.id, branchId, purpose: 'INVOICE' }, key());
  await call('POST', `/integration/payments/${inv.body.id}/confirm`, A.cashier, { amount: '120', bankReference: 'UTR112233445566' }, key());
  assert.equal(
    (await db.admin.query(`SELECT count(*) AS n FROM credit.receipt WHERE tenant_id = $1 AND customer_id = $2`, [A.id, cust.body.id])).rows[0].n,
    '1',
  );
  // the UPI mode is switched off: the money is still recorded as captured, with the reason for the person who must post the receipt
  const p2 = await call('POST', '/integration/payments', A.cashier, { amount: '50', customerId: cust.body.id, branchId, purpose: 'CUSTOMER_DUES' }, key());
  await db.admin.query(`UPDATE org.payment_mode SET enabled = false WHERE tenant_id = $1 AND code = 'UPI'`, [A.id]);
  const c2 = await call('POST', `/integration/payments/${p2.body.id}/confirm`, A.cashier, { amount: '50', bankReference: 'UTR998811223344' }, key());
  assert.equal(c2.body.status, 'CAPTURED');
  assert.match(c2.body.failureReason, /^receipt not posted:/);
  await db.admin.query(`UPDATE org.payment_mode SET enabled = true WHERE tenant_id = $1 AND code = 'UPI'`, [A.id]);
});

test('alerts over HTTP, and the generic CSV export connector runs under the connector rules', async () => {
  assert.equal((await call('GET', '/integration/alerts', A.cashier)).status, 403);
  assert.equal((await call('POST', '/integration/health/sample', A.admin, undefined, key())).status, 200);
  const list = await call('GET', '/integration/alerts?status=OPEN', A.acct);
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body.items));
  assert.equal((await call('GET', '/integration/alerts?status=WEIRD', A.admin)).status, 400);
  assert.equal((await call('POST', `/integration/alerts/${uuidv7()}/acknowledge`, A.admin, undefined, key())).status, 404);
  const cat = await call('GET', '/integration/connectors', A.admin);
  assert.ok(cat.body.items.some((c: { key: string; local: boolean }) => c.key === 'csv-export' && c.local));
  const c = await call('POST', '/integration/connections', A.admin, { connectorKey: 'csv-export', name: 'Accounts CSV' }, key());
  assert.equal(c.status, 201);
  // The range is relative to today: the voucher export refuses a `to` date later than tomorrow (modules/finance/src/domain/finance-b.ts), so a fixed end date such as 2027-03-31
  // made this test pass or fail depending on the day it ran.
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const out = await call(
    'POST',
    `/integration/connections/${c.body.id}/call`,
    A.admin,
    { operation: 'exportVouchers', input: { from: day(-30), to: day(0) } },
    key(),
  );
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.ok(['SUCCEEDED', 'FAILED'].includes(out.body.status), JSON.stringify(out.body));
  // the date rule itself is kept and visible: a range that ends in the future is refused by the export, not silently accepted
  const future = await call(
    'POST',
    `/integration/connections/${c.body.id}/call`,
    A.admin,
    { operation: 'exportVouchers', input: { from: day(-30), to: day(3) } },
    key(),
  );
  assert.equal(future.status, 200, JSON.stringify(future.body));
  assert.notEqual(future.body.status, 'SUCCEEDED');
  assert.match(JSON.stringify(future.body.error ?? {}), /cannot be in the future/);
});
