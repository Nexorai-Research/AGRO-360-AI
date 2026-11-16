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

// Prompt 13 tenant isolation of the assistant: a person of franchise B can neither see nor use a conversation of franchise A (always "not found", and no model call is made for it), the usage of A never shows
// in B, and the database itself (row-level security) shows B zero rows of A in the three assistant tables.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
let fake: Server;
let modelCalls = 0;
let tenantA = '';
let tenantB = '';
let tokA = '';
let tokB = '';

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

before(async () => {
  db = await createTestDb();
  fake = createServer((rq, rs) => {
    rq.on('data', () => undefined);
    rq.on('end', () => {
      modelCalls++;
      rs.setHeader('content-type', 'application/json');
      rs.end(
        JSON.stringify({ content: [{ type: 'text', text: 'Stock looks fine.' }], stop_reason: 'end_turn', usage: { input_tokens: 25, output_tokens: 7 } }),
      );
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
    aiSecret: 'api-isolation-secret-'.padEnd(40, 'x'),
    assistant: { provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: fakeUrl, cliPath: '' },
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  const plan = await publishedPlan(db, `ISO${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const seed = async (label: string): Promise<{ tenant: string; tok: string }> => {
    const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
    const tenant = r.created.tenantId;
    const ctx = { tenantId: tenant, actorId: uuidv7(), correlationId: 'seed' };
    const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username: `owner-${label}`,
        fullName: `owner-${label}`,
        mobile: label === 'a' ? '9000000011' : '9000000012',
        roleIds: [roles.franchise_admin!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return { tenant, tok: await token({ tid: tenant, roles: ['franchise_admin'] }, sub) };
  };
  const a = await seed('a');
  const b = await seed('b');
  tenantA = a.tenant;
  tokA = a.tok;
  tenantB = b.tenant;
  tokB = b.tok;
  assert.notEqual(tenantA, tenantB);
});
after(async () => {
  await app.close();
  fake.close();
  await db.drop();
});

async function api(method: string, path: string, tok: string | null, body?: unknown) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json', 'Idempotency-Key': `key-${uuidv7()}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as any) : null, text };
}
const chat = (tok: string, body: unknown) => api('POST', '/assistant/chat', tok, body);
const asTenant = (tenant: string) => ({ tenantId: tenant, actorId: uuidv7(), correlationId: 'rls-check' });

let convA = '';

test('franchise A builds a conversation with a turn in it (the data B must never see)', async () => {
  const c = await api('POST', '/assistant/conversations', tokA, { title: 'A private stock talk' });
  assert.equal(c.status, 201, c.text);
  convA = c.json.id as string;
  const r = await chat(tokA, { messages: [{ role: 'user', content: 'show stock' }], conversationId: convA, clientMsgId: 'iso-a-msg-0001' });
  assert.equal(r.status, 200, r.text);
  const m = await api('GET', `/assistant/conversations/${convA}/messages`, tokA);
  assert.equal(m.json.items.length, 2);
});

test('a person of franchise B gets "not found" for read, list, rename, archive, delete, messages (read and post) on a conversation of A', async () => {
  for (const [m, p, b] of [
    ['GET', `/assistant/conversations/${convA}`, undefined],
    ['PATCH', `/assistant/conversations/${convA}`, { title: 'taken over' }],
    ['PATCH', `/assistant/conversations/${convA}`, { status: 'ARCHIVED' }],
    ['GET', `/assistant/conversations/${convA}/messages`, undefined],
    ['POST', `/assistant/conversations/${convA}/messages`, { content: 'hello from the other franchise' }],
    ['DELETE', `/assistant/conversations/${convA}`, undefined],
  ] as const) {
    const r = await api(m, p, tokB, b);
    assert.equal(r.status, 404, `${m} ${p}: ${r.text}`);
    assert.doesNotMatch(r.text, /A private stock talk|Stock looks fine/);
  }
  for (const status of ['ACTIVE', 'ARCHIVED']) {
    const l = await api('GET', `/assistant/conversations?status=${status}`, tokB);
    assert.equal(l.status, 200, l.text);
    assert.equal(l.json.items.length, 0, `B lists nothing of A (${status})`);
  }
  // nothing changed for A
  const still = await api('GET', `/assistant/conversations/${convA}`, tokA);
  assert.equal(still.json.title, 'A private stock talk');
  assert.equal(still.json.status, 'ACTIVE');
  assert.equal(still.json.messageCount, 2);
});

test('a conversation id of A used in the chat of B is "not found" and no model call is made', async () => {
  const before = modelCalls;
  const r = await chat(tokB, { messages: [{ role: 'user', content: 'show stock' }], conversationId: convA, clientMsgId: 'iso-b-msg-0001' });
  assert.equal(r.status, 404, r.text);
  assert.equal(modelCalls, before, 'the model service was not asked');
  const s = await chat(tokB, { messages: [{ role: 'user', content: 'show stock' }], conversationId: convA });
  assert.equal(s.status, 404);
  assert.equal(modelCalls, before);
  // and A is untouched: still 2 messages, no assistant answer was written into it
  assert.equal((await api('GET', `/assistant/conversations/${convA}/messages`, tokA)).json.items.length, 2);
});

test('the usage summary of B does not include the rows of A', async () => {
  const a = await api('GET', '/assistant/usage', tokA);
  const b0 = await api('GET', '/assistant/usage', tokB);
  assert.equal(a.status, 200, a.text);
  assert.equal(b0.status, 200, b0.text);
  assert.ok(a.json.turns >= 1, 'A has its turn');
  assert.equal(b0.json.turns, 0, 'B has none of it');
  assert.equal(b0.json.inputTokens, 0);
  assert.equal(b0.json.outputTokens, 0);
  // B does one turn of its own: it shows up in B only
  const own = await api('POST', '/assistant/conversations', tokB, {});
  const r = await chat(tokB, { messages: [{ role: 'user', content: 'show stock' }], conversationId: own.json.id });
  assert.equal(r.status, 200, r.text);
  const b1 = await api('GET', '/assistant/usage', tokB);
  assert.equal(b1.json.turns, 1);
  assert.equal(b1.json.inputTokens, 25);
  assert.equal((await api('GET', '/assistant/usage', tokA)).json.turns, a.json.turns, 'A did not gain the row of B');
});

test('row-level security: a transaction of B sees zero rows of A in conversation, conversation_message and assistant_usage, and cannot change them', async () => {
  const count = async (tenant: string, sql: string, args: unknown[] = []) =>
    withTenant(db.app, asTenant(tenant), (tx) => tx.query<{ n: number }>(sql, args)).then((r) => r.rows[0]!.n);
  for (const table of ['ai.conversation', 'ai.conversation_message', 'ai.assistant_usage']) {
    assert.ok(
      (await count(tenantA, `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantA])) > 0,
      `${table}: A sees its own rows (the check is meaningful)`,
    );
    assert.equal(await count(tenantB, `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [tenantA]), 0, `${table}: B sees no row of A`);
    // the whole table as B sees it holds only B's rows
    assert.equal(
      await count(tenantB, `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id <> $1`, [tenantB]),
      0,
      `${table}: only rows of B are visible to B`,
    );
  }
  assert.equal(await count(tenantB, `SELECT count(*)::int AS n FROM ai.conversation WHERE id = $1`, [convA]), 0);
  assert.equal(await count(tenantB, `SELECT count(*)::int AS n FROM ai.conversation_message WHERE conversation_id = $1`, [convA]), 0);
  assert.equal(await count(tenantB, `SELECT count(*)::int AS n FROM ai.assistant_usage WHERE conversation_id = $1`, [convA]), 0);
  // a direct UPDATE or DELETE from B's transaction touches nothing of A
  const changed = await withTenant(db.app, asTenant(tenantB), async (tx) => {
    const u = await tx.query(`UPDATE ai.conversation SET title = 'hijacked' WHERE id = $1`, [convA]);
    const d = await tx.query(`DELETE FROM ai.conversation_message WHERE conversation_id = $1`, [convA]);
    const e = await tx.query(`DELETE FROM ai.assistant_usage WHERE conversation_id = $1`, [convA]);
    return [u.rowCount, d.rowCount, e.rowCount];
  });
  assert.deepEqual(changed, [0, 0, 0]);
  assert.equal((await api('GET', `/assistant/conversations/${convA}`, tokA)).json.title, 'A private stock talk');
});
