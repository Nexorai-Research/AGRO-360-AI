import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { SYSTEM_ROLES } from '#identity';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import type { WeatherHour, WeatherProvider } from '#ai';
import { createApp } from '../src/app.ts';
import { runWeatherScan } from '../src/ai-jobs.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// UC-257 weather alerts over the real app with a controllable fake weather service: alerts quote the real forecast with its source and time, an old or short forecast gives no alert, the rules and the
// locations are the owner's, a failing provider means no alert and a log entry, and the scheduled scan writes one inbox notice per alert and day.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-weather-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  adminTok: string;
  bmTok: string;
  cashierTok: string;
  branchId: string;
  branchB: string;
  ctx: { tenantId: string; actorId: string; correlationId: string };
}
let A: F;
let B: F;

/** What the fake weather service does next. */
const fake: { mode: 'rain' | 'calm' | 'down' | 'garbage' | 'short'; calls: number; points: { latitude: number; longitude: number }[] } = {
  mode: 'rain',
  calls: 0,
  points: [],
};
const topOfHour = (): number => Math.floor(Date.now() / 3_600_000) * 3_600_000;
const forecast = (rainy: boolean, count = 48): WeatherHour[] =>
  Array.from({ length: count }, (_, i) => ({
    time: new Date(topOfHour() + i * 3_600_000).toISOString(),
    precipMm: rainy && i >= 3 && i < 9 ? 3 : 0,
    tempC: 29,
    windKmh: 7,
  }));
const provider: WeatherProvider = {
  source: 'fake-weather',
  async fetch(point) {
    fake.calls++;
    fake.points.push(point);
    if (fake.mode === 'down') throw new DomainError('WEATHER_UNAVAILABLE', 'the weather service could not be reached');
    if (fake.mode === 'garbage') throw new DomainError('WEATHER_UNREADABLE', 'the weather service answered in a form that cannot be read');
    return { hours: forecast(fake.mode === 'rain', fake.mode === 'short' ? 6 : 48), dropped: 0 };
  },
};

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
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `AIW${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branchId = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
  const branchB = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second branch')`, [id, branchB]);
  const mk = async (username: string, mobile: string, role: string) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return sub;
  };
  return {
    id,
    adminTok: await token({ tid: id, roles: ['franchise_admin'] }, await mk('owner1', '9000000001', 'franchise_admin')),
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, await mk('bm1', '9000000005', 'branch_manager')),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, await mk('cash1', '9000000002', 'cashier')),
    branchId,
    branchB,
    ctx,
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
    aiSecret: SECRET,
    weather: provider,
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

const loc = (f: F, branch: string, over: Record<string, unknown> = {}) =>
  call('PUT', `/ai/weather/locations/${branch}`, f.adminTok, { name: 'Satara farm belt', latitude: 17.68, longitude: 74.02, ...over }, key());

test('permissions and validation: no token 401, a cashier has no AI access, setting up is the owner only, bad input is 400 with the field, another franchise sees nothing', async () => {
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, null)).status, 401);
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, A.cashierTok)).status, 403);
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, A.bmTok)).status, 200);
  assert.equal((await call('GET', '/ai/weather/overview', A.cashierTok)).status, 403);
  for (const [m, p, b] of [
    ['GET', '/ai/weather/locations', undefined],
    ['PUT', `/ai/weather/locations/${A.branchId}`, { name: 'x', latitude: 1, longitude: 1 }],
    ['GET', '/ai/weather/rules', undefined],
    ['PUT', '/ai/weather/rules/HEAT', { threshold: 41, expectedVersion: 0 }],
    ['POST', '/ai/weather/refresh', { branch: A.branchId }],
  ] as const)
    assert.equal((await call(m, p, A.bmTok, b, m === 'GET' ? {} : key())).status, 403, `${m} ${p}: a branch manager may not set up weather`);
  assert.equal((await call('GET', '/ai/weather', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/ai/weather?branch=nope', A.adminTok)).status, 400);
  const lat = await loc(A, A.branchId, { latitude: 120 });
  assert.equal(lat.status, 400);
  assert.ok(
    lat.body.errors?.some((e: any) => e.field === 'latitude'),
    JSON.stringify(lat.body),
  );
  assert.equal((await loc(A, A.branchId, { longitude: 'east' })).status, 400);
  assert.equal((await loc(A, A.branchId, { name: 'x' })).status, 400);
  assert.equal((await loc(A, A.branchId, { colour: 'red' })).status, 400, 'unknown fields are refused');
  assert.equal((await call('PUT', '/ai/weather/rules/HAIL', A.adminTok, { threshold: 1, expectedVersion: 0 }, key())).status, 400);
  assert.equal((await call('PUT', '/ai/weather/rules/HEAT', A.adminTok, { threshold: -3, expectedVersion: 0 }, key())).status, 400);
  assert.equal((await call('PUT', '/ai/weather/rules/HEAT', A.adminTok, { threshold: 41 }, key())).status, 400, 'the version you saw is required');
  // another franchise: its branch is not ours, and our branch is not its
  assert.equal(
    (await call('GET', `/ai/weather?branch=${A.branchId}`, B.adminTok)).status,
    200,
    'a branch id of another franchise reads as no location, never as data',
  );
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, B.adminTok)).body.location, null);
});

test('no location, no forecast: the answer says so and there is no alert; nothing is made up', async () => {
  const none = await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok);
  assert.equal(none.status, 200, JSON.stringify(none.body));
  assert.deepEqual([none.body.location, none.body.evaluation, none.body.fetchedAt], [null, null, null]);
  assert.match(none.body.unavailable, /No weather location/);
  const set = await loc(A, A.branchId);
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.deepEqual([set.body.latitude, set.body.longitude, set.body.version], [17.68, 74.02, 1]);
  const noFc = await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok);
  assert.match(noFc.body.unavailable, /No forecast has been fetched/);
  assert.equal(noFc.body.evaluation, null);
  assert.equal(fake.calls, 0, 'reading never fetches');
});

test('a refresh stores the forecast as received and the alert quotes it with the source and the time; the point sent is only the coordinates', async () => {
  fake.mode = 'rain';
  fake.points = [];
  const r = await call('POST', '/ai/weather/refresh', A.adminTok, { branch: A.branchId }, key());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(fake.points, [{ latitude: 17.68, longitude: 74.02 }]);
  assert.equal(r.body.hours, 48);
  const w = await call('GET', `/ai/weather?branch=${A.branchId}`, A.bmTok);
  assert.equal(w.status, 200);
  assert.equal(w.body.source, 'fake-weather');
  assert.ok(w.body.fetchedAt && w.body.ageMinutes <= 1);
  assert.equal(w.body.stale, false);
  assert.equal(w.body.evaluation.covered, true);
  assert.equal(w.body.evaluation.summary.rainMm, 18);
  const a = w.body.evaluation.alerts.find((x: any) => x.code === 'RAIN_24H');
  assert.deepEqual([a.value, a.severity, a.threshold], [18, 'MEDIUM', 2.5]);
  assert.match(a.detail, /18 mm/);
  // the stored rows are the received hours, untouched
  const row = (await db.admin.query(`SELECT source, hours, jsonb_array_length(hourly) AS n FROM ai.weather_snapshot WHERE tenant_id = $1`, [A.id])).rows;
  assert.deepEqual([row.length, row[0].source, row[0].hours, row[0].n], [1, 'fake-weather', 48, 48]);
  // the dashboard widget lists the location with its alert; another franchise's list is empty
  const o = await call('GET', '/ai/weather/overview', A.bmTok);
  assert.equal(o.body.items.length, 1);
  assert.equal(o.body.items[0].evaluation.alerts.length, 1);
  assert.deepEqual((await call('GET', '/ai/weather/overview', B.adminTok)).body.items, []);
  // the forecast is insert-only
  await assert.rejects(db.admin.query(`UPDATE ai.weather_snapshot SET source = 'other' WHERE tenant_id = $1`, [A.id]), /IMMUTABLE|deny|not allowed|mutation/i);
});

test('an old forecast and a short one give no alert, and say why', async () => {
  await db.admin.query(`ALTER TABLE ai.weather_snapshot DISABLE TRIGGER weather_snapshot_no_update`);
  await db.admin.query(`UPDATE ai.weather_snapshot SET fetched_at = now() - interval '14 hours' WHERE tenant_id = $1`, [A.id]);
  await db.admin.query(`ALTER TABLE ai.weather_snapshot ENABLE TRIGGER weather_snapshot_no_update`);
  const old = await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok);
  assert.equal(old.body.stale, true);
  assert.equal(old.body.evaluation, null);
  assert.match(old.body.unavailable, /hours old, so no alert/);
  fake.mode = 'short';
  assert.equal((await call('POST', '/ai/weather/refresh', A.adminTok, { branch: A.branchId }, key())).status, 200);
  const short = await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok);
  assert.equal(short.body.evaluation.covered, false);
  assert.deepEqual(short.body.evaluation.alerts, []);
  assert.match(short.body.unavailable, /covers only \d+ of the next 24 hours/);
});

test('rules: a threshold can be moved, a rule switched off, and a stale version is refused; the alert follows', async () => {
  fake.mode = 'rain';
  await call('POST', '/ai/weather/refresh', A.adminTok, { branch: A.branchId }, key());
  const list = await call('GET', '/ai/weather/rules', A.adminTok);
  assert.equal(list.body.items.length, 4);
  const rain = list.body.items.find((x: any) => x.code === 'RAIN_24H');
  assert.deepEqual([rain.threshold, rain.isDefault, rain.version, rain.basis.length > 10], [2.5, true, 0, true]);
  const strict = await call('PUT', '/ai/weather/rules/RAIN_24H', A.adminTok, { threshold: 25, expectedVersion: 0 }, key());
  assert.equal(strict.status, 200, JSON.stringify(strict.body));
  assert.deepEqual([strict.body.threshold, strict.body.isDefault, strict.body.version], [25, false, 1]);
  assert.equal((await call('PUT', '/ai/weather/rules/RAIN_24H', A.adminTok, { threshold: 5, expectedVersion: 0 }, key())).status, 409);
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok)).body.evaluation.alerts.length, 0, '18 mm is under the new 25 mm rule');
  const off = await call('PUT', '/ai/weather/rules/RAIN_24H', A.adminTok, { threshold: 10, enabled: false, expectedVersion: 1 }, key());
  assert.equal(off.status, 200);
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok)).body.evaluation.alerts.length, 0, 'switched off');
  await call('PUT', '/ai/weather/rules/RAIN_24H', A.adminTok, { threshold: 10, enabled: true, expectedVersion: 2 }, key());
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok)).body.evaluation.alerts.length, 1, 'back on, 18 mm is over 10 mm');
  // the owner's own changes are in the audit trail
  const audit = await db.admin.query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'ai.weather_rule.save'`, [A.id]);
  assert.equal(audit.rows[0].n, 3);
});

test('a location can be changed with its version; a second branch has its own; a stale version is refused', async () => {
  const mine = (await call('GET', '/ai/weather/locations', A.adminTok)).body.items[0];
  assert.equal(
    (await call('PUT', `/ai/weather/locations/${A.branchId}`, A.adminTok, { latitude: 18.5, expectedVersion: mine.version + 5 }, key())).status,
    409,
  );
  const ok = await call('PUT', `/ai/weather/locations/${A.branchId}`, A.adminTok, { latitude: 18.5, expectedVersion: mine.version }, key());
  assert.deepEqual([ok.status, ok.body.latitude, ok.body.longitude, ok.body.version], [200, 18.5, 74.02, mine.version + 1]);
  assert.equal((await loc(A, A.branchB, { name: 'Pune outskirts', latitude: 18.52, longitude: 73.86 })).status, 200);
  assert.equal((await call('GET', '/ai/weather/locations', A.adminTok)).body.items.length, 2);
  assert.equal((await call('GET', '/ai/weather/locations', B.adminTok)).body.items.length, 0);
});

test('a failing provider means no alert, an error entry in the decision log and a clear answer; the last good forecast stays what it was', async () => {
  const before = (await db.admin.query(`SELECT count(*)::int AS n FROM ai.weather_snapshot WHERE tenant_id = $1`, [A.id])).rows[0].n;
  for (const [mode, text] of [
    ['down', /could not be reached/],
    ['garbage', /cannot be read/],
  ] as const) {
    fake.mode = mode;
    const r = await call('POST', '/ai/weather/refresh', A.adminTok, { branch: A.branchId }, key());
    assert.equal(r.status, 502, JSON.stringify(r.body));
    assert.match(r.body.detail, text);
  }
  assert.equal(
    (await db.admin.query(`SELECT count(*)::int AS n FROM ai.weather_snapshot WHERE tenant_id = $1`, [A.id])).rows[0].n,
    before,
    'a failed fetch stores nothing',
  );
  // the scheduled scan with the same failing provider: no notice, an ERROR row in the decision log, and it does not throw
  const notices0 = (await db.admin.query(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1 AND kind = 'WEATHER'`, [A.id])).rows[0].n;
  const future = new Date(Date.now() + 6 * 3_600_000); // the stored forecast is old enough to be fetched again
  const res = await withTenant(db.app, A.ctx, (tx) => runWeatherScan(tx, provider, { now: future }));
  assert.equal(
    res.ran.every((x) => x.outcome === 'ERROR'),
    true,
    JSON.stringify(res.ran),
  );
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1 AND kind = 'WEATHER'`, [A.id])).rows[0].n, notices0);
  const errs = await db.admin.query(`SELECT count(*)::int AS n FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.weather' AND outcome = 'ERROR'`, [
    A.id,
  ]);
  assert.ok(errs.rows[0].n >= 1);
  // no provider at all: nothing is fetched, nothing alerts, and the scan says why
  const none = await withTenant(db.app, A.ctx, (tx) => runWeatherScan(tx, null, { now: future }));
  assert.ok(
    none.ran.every((x) => x.outcome === 'OK' && x.detail?.unavailable === 'no weather provider is configured'),
    JSON.stringify(none.ran),
  );
});

test('the scheduled scan writes one inbox notice per alert and day with the source and time, reuses a young forecast, and a second run adds nothing', async () => {
  fake.mode = 'rain';
  fake.calls = 0;
  const now = new Date();
  // the last stored forecast is the short one from an earlier test: the scan must fetch a new one because that one cannot be used... it is young, so force it
  const first = await withTenant(db.app, A.ctx, (tx) => runWeatherScan(tx, provider, { now, force: true }));
  assert.equal(first.ran.length, 2, 'both branches have a location');
  assert.ok(
    first.ran.every((x) => x.outcome === 'OK'),
    JSON.stringify(first.ran),
  );
  assert.equal(fake.calls, 2);
  const n = await db.admin.query(
    `SELECT title, body, severity, branch_id::text, needs_permission FROM ai.notification WHERE tenant_id = $1 AND kind = 'WEATHER' ORDER BY title`,
    [A.id],
  );
  assert.equal(n.rows.length, 2, 'one rain alert for each branch');
  assert.match(n.rows[0].title, /Rain expected: 18 mm in 24 hours/);
  assert.match(n.rows[0].body, /Source: fake-weather, fetched /);
  assert.match(n.rows[0].body, /Do not spray/);
  assert.equal(n.rows[0].severity, 'MEDIUM');
  // a second pass a little later: the forecast is young, so it is reused (no provider call) and the same alerts make no new notice
  fake.calls = 0;
  const again = await withTenant(db.app, A.ctx, (tx) => runWeatherScan(tx, provider, { now: new Date(now.getTime() + 20 * 60_000) }));
  assert.equal(fake.calls, 0);
  assert.ok(
    again.ran.every((x) => x.detail?.reused === true && x.detail?.notices === 0),
    JSON.stringify(again.ran),
  );
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM ai.notification WHERE tenant_id = $1 AND kind = 'WEATHER'`, [A.id])).rows[0].n, 2);
  // the notices reach the people who read the inbox; another franchise has none
  const inbox = await call('GET', '/ai/inbox', A.bmTok);
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body.items.filter((x: any) => x.kind === 'WEATHER').length, 2);
  assert.equal((await call('GET', '/ai/inbox', B.adminTok)).body.items.filter((x: any) => x.kind === 'WEATHER').length, 0);
  // kill switch: AI off means no weather read and no scan
  const s = await call('GET', '/ai/settings', A.adminTok);
  assert.equal((await call('PUT', '/ai/settings', A.adminTok, { enabled: false }, { ...key(), 'If-Match': String(s.body.version) })).status, 200);
  assert.equal((await call('GET', `/ai/weather?branch=${A.branchId}`, A.adminTok)).status, 503);
  const off = await withTenant(db.app, A.ctx, (tx) => runWeatherScan(tx, provider, { now, force: true }));
  assert.match(String(off.skipped), /switched off/);
});
