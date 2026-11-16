import type { webcrypto } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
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

// UC-249 streaming over the real app with a fake model service: the words arrive as `text` events, the last `done` event is the answer, a failure before the first byte is an ordinary JSON error and
// a failure after it is an `error` event, and the stream is audited and metered exactly like the whole answer (never the text of the conversation).
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-stream-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
let fake: Server;
let upstream: { stream: unknown; model: unknown }[] = [];
let tenant = '';
let adminTok = '';
// @ts-expect-error plain browser module without types
const { SseParser } = (await import('../../web/src/stream.js')) as { SseParser: new () => { feed(c: string): { event: string; data: string }[] } };
let cashierTok = '';

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const delta = (index: number, text: string) => sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text } });

/** What the fake model service does, chosen by the text of the last user message (never by anything the person could not type). */
function respond(mode: string, rs: ServerResponse): void {
  if (mode.includes('MODE:http500')) {
    rs.statusCode = 500;
    rs.end('{"error":{"message":"secret-provider-detail sk-ant-123"}}');
    return;
  }
  rs.setHeader('content-type', 'text/event-stream');
  const head = sse('message_start', { type: 'message_start', message: { id: 'm1', role: 'assistant' } }) + sse('ping', { type: 'ping' });
  if (mode.includes('MODE:midfail')) {
    rs.write(head + sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + delta(0, 'Half an ans'));
    rs.write(sse('error', { type: 'error', error: { type: 'overloaded_error', message: 'secret-provider-detail sk-ant-123' } }));
    rs.end();
    return;
  }
  if (mode.includes('MODE:cutoff')) {
    rs.write(head + sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + delta(0, 'Cut off'));
    rs.end(); // no message_stop: half an answer must never be returned as an answer
    return;
  }
  if (mode.includes('MODE:splitsecret')) {
    rs.write(
      head +
        sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
        delta(0, 'My key is sk-ant-abc') +
        delta(0, 'def123456789 and <scr') +
        delta(0, 'ipt>alert(1)</scr') +
        delta(0, 'ipt> fine. Done soon.') +
        sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
        sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' } }) +
        sse('message_stop', { type: 'message_stop' }),
    );
    rs.end();
    return;
  }
  const events =
    head +
    sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
    delta(0, 'Stock of Urea ') +
    delta(0, 'looks low. ') +
    delta(0, 'Reorder soon.') +
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
    sse('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }) + // an empty text block is dropped
    sse('content_block_stop', { type: 'content_block_stop', index: 1 }) +
    sse('content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'get', input: {} } }) +
    sse('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"/ai/sto' } }) +
    sse('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'ck/expiry-risk"}' } }) +
    sse('content_block_stop', { type: 'content_block_stop', index: 2 }) +
    sse('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' } }) +
    sse('message_stop', { type: 'message_stop' });
  // the network cuts the stream at awkward places: inside a line, between the CR and LF is not needed here, but inside an event and inside a word are
  const cuts = [7, 61, 140, 141, 300, 301, 302];
  let at = 0;
  for (const c of cuts) {
    rs.write(events.slice(at, c));
    at = c;
  }
  rs.end(events.slice(at));
}

before(async () => {
  db = await createTestDb();
  fake = createServer((rq, rs) => {
    let raw = '';
    rq.on('data', (d: Buffer) => (raw += d.toString('utf8')));
    rq.on('end', () => {
      const b = JSON.parse(raw) as { stream?: boolean; model?: string; messages: { content: unknown }[] };
      upstream.push({ stream: b.stream, model: b.model });
      respond(JSON.stringify(b.messages[b.messages.length - 1]!.content), rs);
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    aiSecret: SECRET,
    assistant: { provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: fakeUrl, cliPath: '' },
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  const plan = await publishedPlan(db, `AIS${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  tenant = r.created.tenantId;
  const ctx = { tenantId: tenant, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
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
  adminTok = await token({ tid: tenant, roles: ['franchise_admin'] }, await mk('owner1', '9000000001', 'franchise_admin'));
  cashierTok = await token({ tid: tenant, roles: ['cashier'] }, await mk('cash1', '9000000002', 'cashier'));
});
after(async () => {
  await app.close();
  fake.close();
  await db.drop();
});

interface Streamed {
  status: number;
  contentType: string;
  events: { event: string; data: any }[];
  raw: string;
}
async function stream(tok: string | null, body: unknown): Promise<Streamed> {
  const res = await fetch(`${base}/api/v1/assistant/chat/stream`, {
    method: 'POST',
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json', 'Idempotency-Key': `key-${uuidv7()}` },
    body: JSON.stringify(body),
  });
  const contentType = res.headers.get('content-type') ?? '';
  const raw = await res.text();
  if (!contentType.includes('text/event-stream')) return { status: res.status, contentType, events: [], raw };
  const p = new SseParser();
  const events = p.feed(raw).map((e: { event: string; data: string }) => ({ event: e.event, data: JSON.parse(e.data) }));
  return { status: res.status, contentType, events, raw };
}
const ask = (text: string) => ({ messages: [{ role: 'user', content: text }] });

test('the words arrive as text events and the done event is the whole answer: text first, the tool call assembled from its pieces, an empty block dropped', async () => {
  upstream = [];
  const r = await stream(cashierTok, ask('what should I reorder? my secret note ZXQ-123'));
  assert.equal(r.status, 200, r.raw);
  assert.match(r.contentType, /^text\/event-stream/);
  assert.deepEqual(upstream, [{ stream: true, model: 'test-model' }], 'the model was asked to stream');
  const names = r.events.map((e) => e.event);
  // the preview is released a sentence at a time (the model sent three pieces): two sentences, then the authoritative done event
  assert.deepEqual(names, ['text', 'text', 'done']);
  assert.deepEqual(
    r.events.slice(0, 2).map((e) => e.data.text),
    ['Stock of Urea looks low. ', 'Reorder soon.'],
  );
  const done = r.events[2]!.data;
  assert.equal(done.stopReason, 'tool_use');
  assert.deepEqual(done.content, [
    { type: 'text', text: 'Stock of Urea looks low. Reorder soon.' },
    { type: 'tool_use', id: 'toolu_1', name: 'get', input: { path: '/ai/stock/expiry-risk' } },
  ]);
  assert.equal(done.modelVersion, 'test-model');
  assert.match(done.promptVersion, /^[0-9a-f]{16}$/);
  // audited like a whole answer, without the conversation text
  const log = (
    await db.admin.query(`SELECT outcome, summary, model_version, prompt_version FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.assistant_chat'`, [
      tenant,
    ])
  ).rows;
  assert.equal(log.length, 1);
  assert.equal(log[0].outcome, 'OK');
  assert.equal(log[0].model_version, 'test-model');
  assert.match(log[0].summary, /asked for get/);
  assert.equal(JSON.stringify(log).includes('ZXQ-123'), false);
});

test('a refusal before the first byte is an ordinary JSON error with its status, never a stream', async () => {
  assert.equal((await stream(null, ask('hi'))).status, 401);
  const bad = await stream(cashierTok, { messages: [] });
  assert.equal(bad.status >= 400 && bad.status < 500, true, bad.raw);
  assert.doesNotMatch(bad.contentType, /event-stream/);
  const wrongLast = await stream(cashierTok, { messages: [{ role: 'assistant', content: 'hello' }] });
  assert.equal(wrongLast.status >= 400 && wrongLast.status < 500, true);
  // the model's service answers 500: the person gets a fixed sentence, never the provider's text or key
  const down = await stream(cashierTok, ask('MODE:http500'));
  assert.equal(down.status, 502, down.raw); // the model's service failed: a bad gateway, like the whole-answer endpoint
  assert.doesNotMatch(down.contentType, /event-stream/);
  assert.equal(down.raw.includes('sk-ant-123'), false);
  assert.equal(down.raw.includes('secret-provider-detail'), false);
});

test('a failure after the stream began is an error event with a fixed sentence and no done event; half an answer is never returned as an answer', async () => {
  for (const mode of ['MODE:midfail', 'MODE:cutoff']) {
    const r = await stream(cashierTok, ask(mode));
    assert.equal(r.status, 200, 'the status was sent with the first byte');
    const last = r.events[r.events.length - 1]!;
    assert.equal(last.event, 'error', mode);
    assert.equal(last.data.code, 'ASSISTANT_UNAVAILABLE');
    assert.equal(
      r.events.some((e) => e.event === 'done'),
      false,
      mode,
    );
    assert.equal(r.raw.includes('sk-ant-123'), false, 'the provider error text never reaches the browser');
    assert.equal(r.raw.includes('secret-provider-detail'), false);
  }
  const errors = (
    await db.admin.query(`SELECT count(*)::int AS n FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.assistant_chat' AND outcome = 'ERROR'`, [
      tenant,
    ])
  ).rows[0].n;
  assert.ok(errors >= 3, 'the failed streams are audited as errors (the 500 and the two broken streams)');
});

test('streaming is under the same controls: the quota stops it before the model is called and so does the kill switch', async () => {
  const settings = await fetch(`${base}/api/v1/ai/settings`, { headers: { Authorization: `Bearer ${adminTok}` } }).then((x) => x.json() as Promise<any>);
  const put = (body: unknown, version: number) =>
    fetch(`${base}/api/v1/ai/settings`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminTok}`, 'content-type': 'application/json', 'Idempotency-Key': `key-${uuidv7()}`, 'If-Match': String(version) },
      body: JSON.stringify(body),
    }).then((x) => x.json() as Promise<any>);
  const q0 = await put({ monthlyQuota: 0 }, settings.version);
  upstream = [];
  const limited = await stream(cashierTok, ask('hello'));
  assert.equal(limited.status, 429);
  assert.doesNotMatch(limited.contentType, /event-stream/);
  assert.equal(upstream.length, 0, 'the model was not called');
  const off = await put({ monthlyQuota: 1000, enabled: false }, q0.version);
  const dead = await stream(cashierTok, ask('hello'));
  assert.equal(dead.status >= 400, true);
  assert.doesNotMatch(dead.contentType, /event-stream/);
  assert.equal(upstream.length, 0);
  await put({ enabled: true }, off.version);
  assert.equal((await stream(cashierTok, ask('hello again'))).status, 200);
});

test('a secret or a script split across two model pieces never reaches the browser, in a text event or in done', async () => {
  const r = await stream(cashierTok, ask('MODE:splitsecret'));
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.events[r.events.length - 1]!.event, 'done');
  assert.doesNotMatch(r.raw, /sk-ant-|abcdef123456789|def123456789|<script|alert\(1\)/);
  assert.match(
    r.events
      .filter((e) => e.event === 'text')
      .map((e) => e.data.text)
      .join(''),
    /\[removed\]/,
  );
});
