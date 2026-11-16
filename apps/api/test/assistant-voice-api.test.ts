import type { webcrypto } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { SYSTEM_ROLES } from '#identity';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// The optional speech routes (POST /assistant/stt and /assistant/tts) over the real app with a fake speech service. Off without VOICE_SERVICE_URL (404), sign-in required, the service's own
// error text never reaches the browser, one decision-log row per call with hashes and counts only, and a per-person rate limit.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SPOKEN = 'CONFIDENTIAL-SPOKEN-WORDS';

let db: TestDb;
let on: Awaited<ReturnType<typeof createApp>>;
let off: Awaited<ReturnType<typeof createApp>>;
let onBase: string;
let offBase: string;
let fake: Server;
let priv: CryptoKey;
let tenant: string;
let seen: { path: string; auth: string | undefined; contentType: string | undefined; bytes: number }[] = [];
let mode: 'ok' | 'not-installed' | 'broken-secret' = 'ok';
const users: Record<string, { id: string; tok: string }> = {};

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

const wavBytes = (seconds: number): Buffer => {
  const data = Buffer.alloc(Math.round(16_000 * 2 * seconds));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16_000, 24);
  h.writeUInt32LE(32_000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
};

before(async () => {
  db = await createTestDb();
  fake = createServer((rq, rs) => {
    const parts: Buffer[] = [];
    rq.on('data', (d: Buffer) => parts.push(d));
    rq.on('end', () => {
      const body = Buffer.concat(parts);
      seen.push({ path: rq.url ?? '', auth: rq.headers.authorization, contentType: rq.headers['content-type'], bytes: body.length });
      if (mode === 'not-installed') {
        rs.statusCode = 501;
        rs.setHeader('content-type', 'application/json');
        return rs.end(JSON.stringify({ error: { code: 'MODEL_NOT_INSTALLED', message: 'C:/secret/models/path hf_SECRETTOKEN' } }));
      }
      if (mode === 'broken-secret') {
        rs.statusCode = 500;
        return rs.end('Traceback hf_SECRETTOKEN');
      }
      if (rq.url?.startsWith('/stt')) {
        rs.setHeader('content-type', 'application/json');
        return rs.end(JSON.stringify({ text: SPOKEN, lang: 'en', engine: 'whisper', audioSeconds: 1 }));
      }
      rs.setHeader('content-type', 'audio/wav');
      rs.end(wavBytes(0.2));
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const voice = { baseUrl: `http://127.0.0.1:${(fake.address() as { port: number }).port}`, token: 'service-secret' };
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  const common = {
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  };
  on = await createApp({ ...common, voice });
  off = await createApp(common);
  await on.listen(0);
  await off.listen(0);
  onBase = (await on.getUrl()).replace('[::1]', 'localhost');
  offBase = (await off.getUrl()).replace('[::1]', 'localhost');
  const plan = await publishedPlan(db, `VOX${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  tenant = r.created.tenantId;
  const ctx = { tenantId: tenant, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  for (const [name, mobile] of [
    ['voiceone', '9200000001'],
    ['voicetwo', '9200000002'],
  ] as const) {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username: name,
        fullName: name,
        mobile,
        roleIds: [roles.cashier!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    users[name] = { id: sub, tok: await token({ tid: tenant, roles: ['cashier'] }, sub) };
  }
});
after(async () => {
  await on.close();
  await off.close();
  fake.close();
  await db.drop();
});

const call = async (base: string, route: 'stt' | 'tts', tok: string | null, body: unknown) => {
  const res = await fetch(`${base}/api/v1/assistant/${route}`, {
    method: 'POST',
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json', 'Idempotency-Key': `key-${uuidv7()}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
};
const sttBody = { lang: 'en', audio: wavBytes(1).toString('base64') };
const rows = async () =>
  (
    await db.admin.query(
      `SELECT tool, outcome, model_version, summary FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.assistant_voice' ORDER BY created_at`,
      [tenant],
    )
  ).rows;

test('without VOICE_SERVICE_URL both routes answer 404 VOICE_DISABLED and call nothing', async () => {
  seen = [];
  for (const [route, body] of [['stt', sttBody] as const, ['tts', { lang: 'en', text: 'hello' }] as const]) {
    const r = await call(offBase, route, users.voiceone!.tok, body);
    assert.equal(r.status, 404, r.text);
    assert.match(r.text, /VOICE_DISABLED/);
  }
  assert.equal(seen.length, 0);
});

test('sign-in is required', async () => {
  assert.equal((await call(onBase, 'stt', null, sttBody)).status, 401);
  assert.equal((await call(onBase, 'tts', null, { lang: 'en', text: 'hello' })).status, 401);
});

test('speech to text: the audio is forwarded with the service token and the words come back; the log row holds counts only', async () => {
  mode = 'ok';
  seen = [];
  const r = await call(onBase, 'stt', users.voiceone!.tok, sttBody);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(JSON.parse(r.text), { text: SPOKEN, lang: 'en' });
  assert.equal(seen[0]!.path, '/stt?lang=en');
  assert.equal(seen[0]!.auth, 'Bearer service-secret');
  assert.equal(seen[0]!.contentType, 'audio/wav');
  const logged = await rows();
  assert.equal(logged.at(-1)!.outcome, 'OK');
  assert.equal(JSON.stringify(logged).includes(SPOKEN), false, 'the transcript is not stored');
  assert.equal(
    JSON.stringify(await db.admin.query(`SELECT * FROM ai.tool_invocation WHERE tenant_id = $1`, [tenant])).includes(sttBody.audio.slice(0, 40)),
    false,
  );
});

test('text to speech returns base64 WAV and never leaks the service address or token', async () => {
  mode = 'ok';
  const r = await call(onBase, 'tts', users.voiceone!.tok, { lang: 'hi', text: 'namaste' });
  assert.equal(r.status, 200, r.text);
  const j = JSON.parse(r.text) as { audio: string; mime: string };
  assert.equal(j.mime, 'audio/wav');
  assert.equal(Buffer.from(j.audio, 'base64').subarray(0, 4).toString('latin1'), 'RIFF');
  assert.equal(r.text.includes('service-secret') || r.text.includes('127.0.0.1'), false);
});

test('bad requests are refused before the service is called', async () => {
  seen = [];
  assert.equal((await call(onBase, 'stt', users.voiceone!.tok, { lang: 'fr', audio: sttBody.audio })).status, 422);
  assert.equal((await call(onBase, 'stt', users.voiceone!.tok, { lang: 'en', audio: 'not base64!' })).status, 422);
  assert.equal((await call(onBase, 'stt', users.voiceone!.tok, { lang: 'en', audio: Buffer.alloc(1_100_000).toString('base64') })).status, 422);
  assert.equal((await call(onBase, 'tts', users.voiceone!.tok, { lang: 'en', text: 'x'.repeat(601) })).status, 422);
  assert.equal((await call(onBase, 'tts', users.voiceone!.tok, { lang: 'en', text: '   ' })).status, 422);
  assert.equal(seen.length, 0);
});

test('a language without an installed model is 501, a broken service is 503, and neither shows the service text', async () => {
  mode = 'not-installed';
  const a = await call(onBase, 'tts', users.voiceone!.tok, { lang: 'mr', text: 'namaskar' });
  assert.equal(a.status, 501);
  assert.match(a.text, /VOICE_MODEL_NOT_INSTALLED/);
  mode = 'broken-secret';
  const b = await call(onBase, 'stt', users.voiceone!.tok, sttBody);
  assert.equal(b.status, 503);
  for (const t of [a.text, b.text]) assert.equal(t.includes('SECRETTOKEN') || t.includes('C:/secret'), false);
  assert.ok((await rows()).some((x) => x.outcome === 'ERROR'));
  mode = 'ok';
});

test('one person is limited per minute; a colleague is not', async () => {
  mode = 'ok';
  let limited = 0;
  for (let i = 0; i < 25; i++) if ((await call(onBase, 'tts', users.voiceone!.tok, { lang: 'en', text: 'hello' })).status === 429) limited++;
  assert.ok(limited >= 1, 'the 21st request in a minute is refused');
  assert.equal((await call(onBase, 'tts', users.voicetwo!.tok, { lang: 'en', text: 'hello' })).status, 200);
});
