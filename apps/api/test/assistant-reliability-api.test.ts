import type { webcrypto } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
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

// Prompt 13 reliability of the model call over the real app: a bounded retry for outages, no leak of provider text or key, a reply that is not a valid answer is an error, the circuit breaker, a duplicate
// submission, a cleaned answer and the usage rows of failed turns. The fake model service is driven per test; every test that needs a clean breaker boots its own app (the breaker lives in the controller).
type CryptoKey = webcrypto.CryptoKey;
type Handler = (n: number, rq: IncomingMessage, rs: ServerResponse) => void;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const PROVIDER_SECRET = 'PROVIDER-SECRET-ACCOUNT-acct_9f8e7d6c5b4a';
const API_KEY = 'reliability-key-1234567890';
const FIXED_CATEGORIES = ['TIMEOUT', 'RATE_LIMITED', 'UNAVAILABLE', 'AUTH', 'BAD_REQUEST', 'INVALID_RESPONSE'];

let db: TestDb;
let fake: Server;
let fakeUrl = '';
let priv: CryptoKey;
let pubKey: CryptoKey;
let tenant = '';
let adminTok = '';
let calls = 0;
let handler: Handler = (_n, _rq, rs) => rs.end('{}');

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

const ok = (text: string, usage = { input_tokens: 25, output_tokens: 7 }) =>
  JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn', usage });
const json = (rs: ServerResponse, status: number, body: string) => {
  rs.statusCode = status;
  rs.setHeader('content-type', 'application/json');
  rs.end(body);
};
/** Resets the counter and installs the behaviour of the fake for one test. */
function script(h: Handler): void {
  calls = 0;
  handler = h;
}

before(async () => {
  db = await createTestDb();
  fake = createServer((rq, rs) => {
    rq.on('data', () => undefined);
    rq.on('end', () => handler(++calls, rq, rs));
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  pubKey = pair.publicKey;
  const plan = await publishedPlan(db, `REL${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  tenant = r.created.tenantId;
  const ctx = { tenantId: tenant, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const sub = uuidv7();
  await withTenant(db.app, ctx, async (tx) => {
    const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
      username: 'owner1',
      fullName: 'owner1',
      mobile: '9000000001',
      roleIds: [roles.franchise_admin!],
      allBranches: true,
    });
    await linkIdentity(tx, u.id, sub);
  });
  adminTok = await token({ tid: tenant, roles: ['franchise_admin'] }, sub);
});
after(async () => {
  fake.close();
  await db.drop();
});

/** One app (with its own circuit breaker and rate window) over the shared database and fake service. */
async function boot() {
  const app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    aiSecret: 'api-reliability-secret-'.padEnd(40, 'x'),
    assistant: { provider: 'api', apiKey: API_KEY, model: 'test-model', baseUrl: fakeUrl, cliPath: '' },
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pubKey },
  });
  await app.listen(0);
  const base = (await app.getUrl()).replace('[::1]', 'localhost');
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${adminTok}`, 'content-type': 'application/json', 'Idempotency-Key': `key-${uuidv7()}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as any) : null, text };
  };
  const newConv = async () => (await api('POST', '/assistant/conversations', {})).json.id as string;
  const chat = (body: unknown) => api('POST', '/assistant/chat', body);
  return { app, api, chat, newConv };
}

const q = <T extends Record<string, unknown> = Record<string, any>>(sql: string, args: unknown[] = []) =>
  withTenant(db.app, { tenantId: tenant, actorId: uuidv7(), correlationId: 'chk' }, (tx) => tx.query<T>(sql, args)).then((r) => r.rows);
const usageOf = (conv: string) =>
  q(
    `SELECT outcome, error_category, input_tokens, output_tokens, security_flags, to_jsonb(u)::text AS everything FROM ai.assistant_usage u WHERE conversation_id = $1 ORDER BY created_at`,
    [conv],
  );
const userMsg = (text: string, conversationId?: string, extra: Record<string, unknown> = {}) => ({
  messages: [{ role: 'user', content: text }],
  ...(conversationId ? { conversationId } : {}),
  ...extra,
});
/** An ERROR usage row: a category from the fixed set, tokens at zero, and nothing of the text, the key or the provider message anywhere in the row. */
function assertErrorRow(row: any, category?: string, text = 'show stock'): void {
  assert.equal(row.outcome, 'ERROR');
  assert.ok(FIXED_CATEGORIES.includes(row.error_category) || row.error_category === 'UNAVAILABLE', `category ${row.error_category}`);
  if (category) assert.equal(row.error_category, category);
  assert.equal(row.input_tokens, 0);
  assert.equal(row.output_tokens, 0);
  assert.ok(
    !row.everything.includes(PROVIDER_SECRET) && !row.everything.includes(API_KEY) && !row.everything.includes(text),
    'no text, key or provider message in the row',
  );
}

test('(a) provider 500 then success: the chat succeeds after one bounded retry, and the fake saw exactly two calls', async () => {
  const s = await boot();
  try {
    script((n, _rq, rs) => (n === 1 ? json(rs, 500, JSON.stringify({ error: PROVIDER_SECRET })) : json(rs, 200, ok('Stock looks fine.'))));
    const conv = await s.newConv();
    const t0 = Date.now();
    const r = await s.chat(userMsg('show stock', conv));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.content[0].text, 'Stock looks fine.');
    assert.equal(calls, 2, 'one failure + one retry');
    assert.ok(Date.now() - t0 >= 240, 'the retry waited (500ms with 50-100% jitter)');
    const rows = await usageOf(conv);
    assert.deepEqual(
      rows.map((x) => x.outcome),
      ['OK'],
      'one usage row for the turn, success',
    );
  } finally {
    await s.app.close();
  }
});

test('(b) provider 429 always: an error after at most 3 calls, and neither the provider text nor the key is in the response', async () => {
  const s = await boot();
  try {
    script((_n, _rq, rs) => json(rs, 429, JSON.stringify({ error: { type: 'rate_limit_error', message: PROVIDER_SECRET } })));
    const conv = await s.newConv();
    const r = await s.chat(userMsg('show stock', conv));
    assert.ok(r.status >= 500, r.text);
    assert.equal(calls, 3, 'first call and two retries, never more');
    assert.doesNotMatch(r.text, new RegExp(PROVIDER_SECRET));
    assert.doesNotMatch(r.text, new RegExp(API_KEY));
    assert.doesNotMatch(r.text, /rate_limit_error/);
    assert.match(r.text, /busy right now/, 'only the fixed sentence of the category');
    const rows = await usageOf(conv);
    assert.equal(rows.length, 1);
    assertErrorRow(rows[0], 'RATE_LIMITED');
    // the failed turn stored nothing in the conversation
    assert.equal((await s.api('GET', `/assistant/conversations/${conv}/messages`)).json.items.length, 0);
  } finally {
    await s.app.close();
  }
});

test('(b2) provider 401 and 400 are not retried (one call each) and also leak nothing', async () => {
  const s = await boot();
  try {
    for (const [status, category] of [
      [401, 'AUTH'],
      [400, 'BAD_REQUEST'],
    ] as const) {
      script((_n, _rq, rs) => json(rs, status, JSON.stringify({ error: PROVIDER_SECRET })));
      const conv = await s.newConv();
      const r = await s.chat(userMsg('show stock', conv));
      assert.ok(r.status >= 400, r.text);
      assert.equal(calls, 1, `${status}: no retry`);
      assert.doesNotMatch(r.text, new RegExp(PROVIDER_SECRET));
      const rows = await usageOf(conv);
      assertErrorRow(rows[0], category);
    }
  } finally {
    await s.app.close();
  }
});

test(
  '(c) provider timeout is NOT tested: the controller timeout is a fixed 60s AbortSignal.timeout (and 3 attempts), which cannot be driven cheaply without editing src',
  { skip: 'not testable without editing src (fixed 60s timeout)' },
  () => undefined,
);

test('(d) invalid JSON, empty content and an unknown block type are 502 and never an answer, with no retry', async () => {
  const s = await boot();
  try {
    const replies: [string, (rs: ServerResponse) => void][] = [
      ['not json', (rs) => json(rs, 200, '<html>gateway says ' + PROVIDER_SECRET + '</html>')],
      ['empty content', (rs) => json(rs, 200, JSON.stringify({ content: [], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 0 } }))],
      [
        'unknown block',
        (rs) =>
          json(
            rs,
            200,
            JSON.stringify({ content: [{ type: 'image', source: PROVIDER_SECRET }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 1 } }),
          ),
      ],
      ['text not a string', (rs) => json(rs, 200, JSON.stringify({ content: [{ type: 'text', text: 42 }], stop_reason: 'end_turn' }))],
      ['no stop reason', (rs) => json(rs, 200, JSON.stringify({ content: [{ type: 'text', text: 'hi' }] }))],
    ];
    for (const [label, send] of replies) {
      script((_n, _rq, rs) => send(rs));
      const conv = await s.newConv();
      const r = await s.chat(userMsg('show stock', conv));
      assert.equal(r.status, 502, `${label}: ${r.text}`);
      assert.equal(r.json.content, undefined, `${label}: never an answer`);
      assert.doesNotMatch(r.text, new RegExp(PROVIDER_SECRET), label);
      assert.equal(calls, 1, `${label}: an unusable reply is not retried`);
      const rows = await usageOf(conv);
      assert.equal(rows.length, 1, label);
      assertErrorRow(rows[0], 'INVALID_RESPONSE');
      assert.equal((await s.api('GET', `/assistant/conversations/${conv}/messages`)).json.items.length, 0, `${label}: nothing stored`);
    }
  } finally {
    await s.app.close();
  }
});

test('(e) circuit breaker: after 5 failed calls the next turn is refused without any call reaching the fake (the open state; recovery needs the 30s clock and is not driven)', async () => {
  const s = await boot();
  try {
    script((_n, _rq, rs) => json(rs, 500, JSON.stringify({ error: PROVIDER_SECRET })));
    const failed: string[] = [];
    // turn 1 = 3 failed calls (call + 2 retries); turn 2 reaches the 5th failure and the breaker opens before the retry
    for (let i = 0; i < 2; i++) {
      const conv = await s.newConv();
      failed.push(conv);
      const r = await s.chat(userMsg('show stock', conv));
      assert.ok(r.status >= 500, r.text);
    }
    assert.equal(calls, 5, 'five failed provider calls opened the breaker');
    const after5 = calls;
    for (let i = 0; i < 3; i++) {
      const conv = await s.newConv();
      failed.push(conv);
      const r = await s.chat(userMsg('show stock', conv));
      assert.equal(r.status, 502, r.text);
      assert.match(r.text, /temporarily unavailable/);
      assert.doesNotMatch(r.text, new RegExp(PROVIDER_SECRET));
    }
    assert.equal(calls, after5, 'no call reached the fake while the breaker is open');
    // every one of those turns is a usage ERROR row with a category and no text
    for (const conv of failed) {
      const rows = await usageOf(conv);
      assert.equal(rows.length, 1);
      assertErrorRow(rows[0]);
    }
    // another person-visible state: the stream endpoint is refused too while open
    const res = await fetch(`${(await s.app.getUrl()).replace('[::1]', 'localhost')}/api/v1/assistant/chat/stream`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminTok}`, 'content-type': 'application/json' },
      body: JSON.stringify(userMsg('show stock')),
    });
    assert.equal(res.status, 502);
    assert.equal(calls, after5);
  } finally {
    await s.app.close();
  }
});

test('(e2) a successful call resets the failure count: failures separated by a success never open the breaker', async () => {
  const s = await boot();
  try {
    // 4 failing calls (400 and 401 do not count, so use 500 with a stop: fail, fail, then success resets)
    script((n, _rq, rs) => (n <= 2 || (n >= 4 && n <= 5) ? json(rs, 500, '{}') : json(rs, 200, ok('Stock looks fine.'))));
    const r1 = await s.chat(userMsg('show stock')); // calls 1,2 fail, 3 ok
    assert.equal(r1.status, 200, r1.text);
    const r2 = await s.chat(userMsg('show stock')); // calls 4,5 fail, 6 ok
    assert.equal(r2.status, 200, r2.text);
    assert.equal(calls, 6);
    const r3 = await s.chat(userMsg('show stock'));
    assert.equal(r3.status, 200, r3.text);
    assert.equal(calls, 7, 'the breaker stayed closed');
  } finally {
    await s.app.close();
  }
});

test('(f) two parallel chats with the same clientMsgId in the same conversation store one user message and one answer, and the state is consistent', async () => {
  const s = await boot();
  try {
    script((_n, _rq, rs) => setTimeout(() => json(rs, 200, ok('Stock looks fine.')), 150));
    const conv = await s.newConv();
    const body = userMsg('show stock', conv, { clientMsgId: 'parallel-msg-0001' });
    const [a, b] = await Promise.all([s.chat(body), s.chat(body)]);
    assert.equal(a.status, 200, a.text);
    assert.equal(b.status, 200, b.text);
    assert.equal(a.json.content[0].text, 'Stock looks fine.');
    assert.equal(b.json.content[0].text, 'Stock looks fine.');
    const items = (await s.api('GET', `/assistant/conversations/${conv}/messages`)).json.items as { seq: number; role: string }[];
    assert.deepEqual(
      items.map((m) => [m.seq, m.role]),
      [
        [1, 'user'],
        [2, 'assistant'],
      ],
      'exactly one user message and one answer, numbered without a gap',
    );
    assert.equal((await s.api('GET', `/assistant/conversations/${conv}`)).json.messageCount, 2);
    const rows = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ai.conversation_message WHERE conversation_id = $1 AND client_msg_id = $2`, [
      conv,
      'parallel-msg-0001',
    ]);
    assert.equal(rows[0]!.n, 1);
  } finally {
    await s.app.close();
  }
});

test('(g) a chat inside an archived conversation is a clear 4xx and makes no model call', async () => {
  const s = await boot();
  try {
    script((_n, _rq, rs) => json(rs, 200, ok('Stock looks fine.')));
    const conv = await s.newConv();
    assert.equal((await s.api('PATCH', `/assistant/conversations/${conv}`, { status: 'ARCHIVED' })).json.status, 'ARCHIVED');
    const r = await s.chat(userMsg('show stock', conv, { clientMsgId: 'archived-msg-0001' }));
    assert.ok(r.status >= 400 && r.status < 500, `a clear 4xx, got ${r.status}: ${r.text}`);
    assert.equal(calls, 0, 'the model was not asked for an archived conversation');
    assert.equal((await s.api('GET', `/assistant/conversations/${conv}/messages`)).json.items.length, 0);
  } finally {
    await s.app.close();
  }
});

test('(h) a model answer with a script tag, a secret-looking key and a success claim without a tool result is returned cleaned (exact text)', async () => {
  const s = await boot();
  try {
    script((_n, _rq, rs) => json(rs, 200, ok('Done, I recorded it. <script>alert(1)</script> The key is sk-ant-abcdefghij1234567890 and <b>bold</b> text.')));
    const conv = await s.newConv();
    const r = await s.chat(userMsg('show stock', conv));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.content.length, 1);
    const text = r.json.content[0].text as string;
    assert.equal(text, 'This has not been done yet. The key is [removed] and bold text.');
    assert.doesNotMatch(r.text, /<script|alert\(1\)|sk-ant-|<b>|I recorded it/);
    assert.equal(
      r.json.content.some((b: { type: string }) => b.type === 'tool_use'),
      false,
    );
    // what is stored is the cleaned answer, and the usage row carries the flags (not the text)
    const items = (await s.api('GET', `/assistant/conversations/${conv}/messages`)).json.items as { role: string; content: string }[];
    assert.equal(items[1]!.content, text);
    const rows = await usageOf(conv);
    assert.equal(rows[0]!.outcome, 'OK');
    for (const f of ['answer:SECRET_REMOVED', 'answer:UNSAFE_MARKUP', 'answer:UNCONFIRMED_ACTION_CLAIM'])
      assert.ok(rows[0]!.security_flags.includes(f), `flag ${f}: ${rows[0]!.security_flags}`);
    assert.doesNotMatch(rows[0]!.everything, /sk-ant-|alert/);
  } finally {
    await s.app.close();
  }
});

test('(i) every failed turn writes one ERROR usage row with a category from the fixed set and no text (500s that never recover, 429, and an invalid reply)', async () => {
  const s = await boot();
  try {
    const cases: [string, Handler][] = [
      ['500', (_n, _rq, rs) => json(rs, 500, JSON.stringify({ error: PROVIDER_SECRET }))],
      ['429', (_n, _rq, rs) => json(rs, 429, JSON.stringify({ error: PROVIDER_SECRET }))],
      ['bad', (_n, _rq, rs) => json(rs, 200, '{"nope":"' + PROVIDER_SECRET + '"}')],
    ];
    for (const [label, h] of cases) {
      script(h);
      const conv = await s.newConv();
      const text = `please show stock ${label}`;
      const r = await s.chat(userMsg(text, conv));
      assert.ok(r.status >= 500, `${label}: ${r.text}`);
      const rows = await usageOf(conv);
      assert.equal(rows.length, 1, `${label}: one row for the failed turn`);
      assertErrorRow(rows[0], undefined, text);
      assert.ok(FIXED_CATEGORIES.includes(rows[0]!.error_category), `${label}: ${rows[0]!.error_category}`);
    }
  } finally {
    await s.app.close();
  }
});
