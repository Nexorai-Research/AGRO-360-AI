import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';

type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const TID = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;

const token = (claims: Record<string, unknown>, key: CryptoKey = priv) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject('user-1').setIssuedAt().setExpirationTime('5m').sign(key);
const get = (path: string, headers: Record<string, string> = {}) => fetch(`${base}/api/v1${path}`, { headers });

before(async () => {
  db = await createTestDb();
  // Tenant-scope tokens are only admitted for an existing ACTIVE franchise (lifecycle gate), so the token's tenant must exist.
  await db.admin.query(`INSERT INTO platform.tenant (id, code, name, status) VALUES ($1, 'apitest', 'API test franchise', 'ACTIVE')`, [TID]);
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    docs: true,
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
});
after(async () => {
  await app.close();
  await db.drop();
});

test('liveness and readiness are public; readiness checks the database', async () => {
  assert.equal((await get('/health/live')).status, 200);
  const r = await get('/health/ready');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'ready' });
});

test('authenticated endpoint: no token -> 401 in the standard error shape with a correlation id', async () => {
  const r = await get('/me');
  assert.equal(r.status, 401);
  const b = (await r.json()) as Record<string, unknown>;
  assert.equal(b.status, 401);
  assert.equal(b.title, 'UNAUTHENTICATED');
  assert.match(String(b.type), /^urn:agro360:error:/);
  assert.ok(b.correlationId);
  assert.equal(r.headers.get('x-correlation-id'), b.correlationId);
});

test('valid token -> /me returns the verified identity (and never the token)', async () => {
  const t = await token({ tid: TID, roles: ['cashier'], branch_scope: [] });
  const r = await get('/me', { Authorization: `Bearer ${t}` });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.deepEqual(b, { userId: 'user-1', tenantId: TID, roles: ['cashier'], branchScope: [] });
  assert.ok(!JSON.stringify(b).includes(t));
});

test('token signed by a different key is rejected', async () => {
  const stranger = (await generateKeyPair('RS256')).privateKey;
  const r = await get('/me', { Authorization: `Bearer ${await token({ tid: TID, roles: ['cashier'] }, stranger)}` });
  assert.equal(r.status, 401);
});

test('a token with no role that grants the permission is 403, not 401', async () => {
  const r = await get('/me', { Authorization: `Bearer ${await token({ tid: TID, roles: ['unknown_role'] })}` });
  assert.equal(r.status, 403);
  assert.equal(((await r.json()) as { title: string }).title, 'FORBIDDEN');
});

test('tenant comes only from the token: a spoofed X-Tenant-Id header or ?tenantId is ignored', async () => {
  const other = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const r = await fetch(`${base}/api/v1/me?tenantId=${other}`, {
    headers: { Authorization: `Bearer ${await token({ tid: TID, roles: ['cashier'] })}`, 'X-Tenant-Id': other },
  });
  assert.equal(((await r.json()) as { tenantId: string }).tenantId, TID);
});

test('unknown route -> 404 in the standard shape; no stack trace or internals leak', async () => {
  const r = await get('/does-not-exist', { Authorization: `Bearer ${await token({ tid: TID, roles: ['cashier'] })}` });
  const text = await r.text();
  assert.ok([401, 404].includes(r.status));
  assert.ok(!/at .*\.(ts|js):\d+/.test(text), 'stack trace leaked');
  assert.equal((JSON.parse(text) as { status: number }).status, r.status);
});

test('an unsafe caller-supplied correlation id is replaced; a safe one is kept', async () => {
  const unsafe = await get('/health/live', { 'X-Correlation-Id': 'bad\tvalue with spaces & <script>' });
  assert.match(unsafe.headers.get('x-correlation-id') ?? '', /^[0-9a-f-]{36}$/);
  const safe = await get('/health/live', { 'X-Correlation-Id': 'req-abc12345' });
  assert.equal(safe.headers.get('x-correlation-id'), 'req-abc12345');
});

test('OpenAPI document is generated (when docs are switched on) and served at /api/v1/openapi.json', async () => {
  const r = await get('/openapi.json');
  assert.equal(r.status, 200);
  const doc = (await r.json()) as { openapi: string; paths: Record<string, unknown> };
  assert.match(doc.openapi, /^3\./);
  assert.ok(doc.paths['/api/v1/me'] && doc.paths['/api/v1/health/live']);
});
