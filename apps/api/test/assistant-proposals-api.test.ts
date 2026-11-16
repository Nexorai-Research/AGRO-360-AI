import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { SYSTEM_ROLES } from '#identity';
import { uuidv7, withTenant } from '#kernel';
import { getAssistantPreferences } from '#ai';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// Prompt 13: assistant proposals (server-side approval record bound to the parameter hash) and preference memory, over the real app and a real PostgreSQL.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
let tenant = '';
let adminTok = '';
let mgrTok = '';

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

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
    aiSecret: 'api-proposal-secret-'.padEnd(40, 'x'),
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  const plan = await publishedPlan(db, `APR${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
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
  mgrTok = await token({ tid: tenant, roles: ['branch_manager'] }, await mk('mgr1', '9000000003', 'branch_manager'));
});
after(async () => {
  await app.close();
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
const sql = <T extends Record<string, any> = any>(q: string, p: unknown[] = []) =>
  withTenant(db.app, { tenantId: tenant, actorId: uuidv7(), correlationId: 'chk' }, (tx) => tx.query<T>(q, p));
const ARGS = { name: 'Asha Patil', mobile: '9876543210' };
const propose = async (tok = adminTok, args: unknown = ARGS) => {
  const r = await api('POST', '/assistant/proposals', tok, { tool: 'add_customer', args });
  assert.equal(r.status, 201, r.text);
  return r.json as { id: string; status: string; expiresAt: string; paramsHash: string };
};
const decide = (id: string, decision: string, args: unknown = ARGS, tok = adminTok) =>
  api('POST', `/assistant/proposals/${id}/decision`, tok, { decision, args });
const result = (id: string, outcome: string, ref?: string, tok = adminTok) =>
  api('POST', `/assistant/proposals/${id}/result`, tok, { outcome, ...(ref ? { ref } : {}) });

test('lifecycle: propose, approve, report; nothing but hash and names is stored; audit rows exist without the arguments', async () => {
  const p = await propose();
  assert.equal(p.status, 'PROPOSED');
  assert.match(p.paramsHash, /^[0-9a-f]{64}$/);
  const ms = Date.parse(p.expiresAt) - Date.now();
  assert.ok(ms > 8 * 60_000 && ms <= 10 * 60_000 + 5000, `expires in ~10 minutes, got ${ms}`);
  const a = await decide(p.id, 'APPROVE');
  assert.deepEqual(a.json, { id: p.id, status: 'APPROVED' });
  const x = await result(p.id, 'EXECUTED', 'CUST-0001');
  assert.equal(x.status, 200, x.text);
  assert.equal(x.json.status, 'EXECUTED');
  assert.equal(x.json.late, false);

  const row = (await sql(`SELECT * FROM ai.assistant_proposal WHERE id = $1`, [p.id])).rows[0];
  assert.equal(row.status, 'EXECUTED');
  assert.equal(row.tool, 'add_customer');
  assert.equal(row.tool_version, 1);
  assert.equal(row.tier, 'T2');
  assert.deepEqual(row.arg_names, ['mobile', 'name']);
  assert.ok(row.approver_id && row.approver_id === row.owner_id, 'the approver is the owner');
  assert.ok(row.approved_at);
  assert.doesNotMatch(JSON.stringify(row), /Asha|9876543210/, 'the arguments are never stored');

  const audit = await sql(`SELECT action, detail FROM shared.audit_event WHERE target_id = $1 ORDER BY action`, [p.id]);
  assert.deepEqual(
    audit.rows.map((r) => r.action),
    ['ai.assistant.proposal.approved', 'ai.assistant.proposal.created', 'ai.assistant.proposal.executed'],
  );
  assert.doesNotMatch(JSON.stringify(audit.rows), /Asha|9876543210/);
  assert.equal(audit.rows[0]!.detail.hash, p.paramsHash);

  const list = await api('GET', '/assistant/proposals?status=EXECUTED&limit=5', adminTok);
  assert.equal(list.status, 200, list.text);
  assert.ok(list.json.items.some((i: { id: string }) => i.id === p.id));
  assert.equal(JSON.stringify(list.json).includes('Asha'), false);
});

test('validation: tool policy, args shape and size, unknown fields, permission', async () => {
  const post = (b: unknown, tok: string | null = adminTok) => api('POST', '/assistant/proposals', tok, b);
  assert.equal((await post({ tool: 'get', args: {} })).status, 400, 'a read tool needs no approval');
  assert.equal((await post({ tool: 'run_sql', args: {} })).status, 400, 'unknown is prohibited');
  assert.equal((await post({ tool: 'add_customer', args: [] })).status, 400);
  assert.equal((await post({ tool: 'add_customer', args: 'x' })).status, 400);
  assert.equal((await post({ tool: 'add_customer' })).status, 400);
  assert.equal((await post({ tool: 'add_customer', args: { s: 'x'.repeat(4100) } })).status, 400, 'over 4096 bytes');
  assert.equal((await post({ tool: 'add_customer', args: {}, tenantId: 'x' })).status, 400, 'unknown field refused');
  assert.equal((await post({ tool: 'add_customer', args: {}, conversationId: uuidv7() })).status, 404, 'a conversation that is not yours');
  assert.equal((await post({ tool: 'add_customer', args: {} }, null)).status, 401);
  assert.equal((await api('GET', '/assistant/proposals?limit=51', adminTok)).status, 400);
  assert.equal((await api('GET', '/assistant/proposals?status=NOPE', adminTok)).status, 400);
  const p = await propose();
  assert.equal((await api('POST', `/assistant/proposals/${p.id}/decision`, adminTok, { decision: 'MAYBE', args: ARGS })).status, 400);
  assert.equal((await api('POST', `/assistant/proposals/${p.id}/decision`, adminTok, { decision: 'APPROVE', args: ARGS, extra: 1 })).status, 400);
  assert.equal((await result(p.id, 'DONE')).status, 400);
  assert.equal((await result(p.id, 'EXECUTED', 'x'.repeat(81))).status, 400);
  const conv = await api('POST', '/assistant/conversations', adminTok, {});
  const bound = await api('POST', '/assistant/proposals', adminTok, { tool: 'sign_out', args: {}, conversationId: conv.json.id });
  assert.equal(bound.status, 201, bound.text);
  assert.equal((await sql(`SELECT conversation_id, tier FROM ai.assistant_proposal WHERE id = $1`, [bound.json.id])).rows[0]!.tier, 'T1');
});

test('another person, and a malformed id, get 404 on every route', async () => {
  const p = await propose();
  for (const [m, path, b] of [
    ['POST', `/assistant/proposals/${p.id}/decision`, { decision: 'APPROVE', args: ARGS }],
    ['POST', `/assistant/proposals/${p.id}/result`, { outcome: 'EXECUTED' }],
  ] as const) {
    assert.equal((await api(m, path, mgrTok, b)).status, 404, path);
  }
  assert.equal((await api('GET', '/assistant/proposals', mgrTok)).json.items.length, 0, 'not in their list');
  assert.equal((await decide('not-a-uuid', 'APPROVE')).status, 404);
  assert.equal((await decide(uuidv7(), 'APPROVE')).status, 404);
  assert.equal((await sql(`SELECT status FROM ai.assistant_proposal WHERE id = $1`, [p.id])).rows[0]!.status, 'PROPOSED', 'untouched by the other person');
  assert.equal((await decide(p.id, 'APPROVE')).status, 200, 'the owner still can');
});

test('changed arguments invalidate the approval and it stays void (409 PROPOSAL_CHANGED, recorded)', async () => {
  const p = await propose();
  const r = await decide(p.id, 'APPROVE', { ...ARGS, name: 'Someone Else' });
  assert.equal(r.status, 409, r.text);
  assert.match(r.text, /PROPOSAL_CHANGED/);
  assert.equal((await sql(`SELECT status FROM ai.assistant_proposal WHERE id = $1`, [p.id])).rows[0]!.status, 'INVALIDATED', 'recorded, not rolled back');
  assert.equal((await decide(p.id, 'APPROVE')).status, 409, 'even the original arguments cannot revive it');
  assert.equal((await result(p.id, 'EXECUTED')).status, 409);
  const acts = (await sql(`SELECT action FROM shared.audit_event WHERE target_id = $1`, [p.id])).rows.map((x) => x.action);
  assert.ok(acts.includes('ai.assistant.proposal.invalidated'));
  // key order does not matter
  const q = await propose();
  assert.equal((await decide(q.id, 'APPROVE', { mobile: '9876543210', name: 'Asha Patil' })).status, 200);
});

test('expiry: a lapsed proposal reads as EXPIRED, cannot be decided (409, recorded), and a late result is recorded and flagged', async () => {
  const p = await propose();
  await sql(`UPDATE ai.assistant_proposal SET expires_at = now() - interval '1 second' WHERE id = $1`, [p.id]);
  const read = await api('GET', '/assistant/proposals?status=EXPIRED', adminTok);
  assert.ok(
    read.json.items.some((i: { id: string; status: string }) => i.id === p.id && i.status === 'EXPIRED'),
    'reported as EXPIRED when read',
  );
  const d = await decide(p.id, 'APPROVE');
  assert.equal(d.status, 409, d.text);
  assert.match(d.text, /PROPOSAL_EXPIRED/);
  assert.equal((await sql(`SELECT status FROM ai.assistant_proposal WHERE id = $1`, [p.id])).rows[0]!.status, 'EXPIRED');
  assert.equal((await result(p.id, 'EXECUTED')).status, 409);

  const q = await propose();
  assert.equal((await decide(q.id, 'APPROVE')).status, 200);
  await sql(`UPDATE ai.assistant_proposal SET expires_at = now() - interval '1 second' WHERE id = $1`, [q.id]);
  const late = await result(q.id, 'EXECUTED', 'late-ref');
  assert.equal(late.status, 200, late.text);
  assert.equal(late.json.late, true);
  assert.equal((await sql(`SELECT late, status FROM ai.assistant_proposal WHERE id = $1`, [q.id])).rows[0]!.late, true);
  assert.equal((await result(q.id, 'EXECUTED')).json.late, true, 'the flag survives a repeat');
});

test('duplicates: same decision is idempotent, the opposite is 409; a result is recorded once', async () => {
  const p = await propose();
  assert.equal((await decide(p.id, 'APPROVE')).status, 200);
  const again = await decide(p.id, 'APPROVE');
  assert.deepEqual(again.json, { id: p.id, status: 'APPROVED' });
  assert.equal((await decide(p.id, 'REJECT')).status, 409);
  assert.equal(
    (await sql(`SELECT count(*)::int AS n FROM shared.audit_event WHERE target_id = $1 AND action = 'ai.assistant.proposal.approved'`, [p.id])).rows[0]!.n,
    1,
    'one audit row',
  );
  assert.equal((await result(p.id, 'FAILED')).status, 200);
  assert.equal((await result(p.id, 'FAILED')).status, 200, 'same outcome again is idempotent');
  assert.equal((await result(p.id, 'EXECUTED')).status, 409, 'a different outcome is refused');

  const r = await propose();
  assert.equal((await result(r.id, 'EXECUTED')).status, 409, 'no result before approval');
  assert.equal((await decide(r.id, 'REJECT')).json.status, 'REJECTED');
  assert.equal((await decide(r.id, 'REJECT')).status, 200);
  assert.equal((await decide(r.id, 'APPROVE')).status, 409);
  assert.equal((await result(r.id, 'EXECUTED')).status, 409, 'a rejected proposal cannot report a result');
});

test('memory: CRUD, invalid values refused, isolation between people, getAssistantPreferences', async () => {
  assert.deepEqual((await api('GET', '/assistant/memory', adminTok)).json, { items: [] });
  const put = await api('PUT', '/assistant/memory/language', adminTok, { value: 'hi' });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.json.key, 'language');
  assert.equal(put.json.value, 'hi');
  assert.equal((await api('PUT', '/assistant/memory/language', adminTok, { value: 'mr' })).json.value, 'mr', 'upsert');
  assert.equal((await api('PUT', '/assistant/memory/verbosity', adminTok, { value: 'short' })).status, 200);
  assert.equal((await api('PUT', '/assistant/memory/currency_format', adminTok, { value: 'indian' })).status, 200);
  const list = (await api('GET', '/assistant/memory', adminTok)).json.items as { key: string; value: string; recordedAt: string }[];
  assert.deepEqual(
    list.map((i) => [i.key, i.value]),
    [
      ['currency_format', 'indian'],
      ['language', 'mr'],
      ['verbosity', 'short'],
    ],
  );
  assert.ok(list.every((i) => !Number.isNaN(Date.parse(i.recordedAt))));

  for (const [k, v] of [
    ['language', 'fr'],
    ['verbosity', 'loud'],
    ['currency_format', 'martian'],
    ['role', 'admin'],
    ['permission', 'all'],
    ['approval_token', 'x'],
    ['whatever', 'x'],
  ] as const)
    assert.equal((await api('PUT', `/assistant/memory/${k}`, adminTok, { value: v })).status, 400, `${k}=${v}`);
  assert.equal((await api('PUT', '/assistant/memory/language', adminTok, { value: 'en', extra: 1 })).status, 400);
  assert.equal((await api('PUT', '/assistant/memory/language', adminTok, {})).status, 400);
  assert.equal((await api('PUT', '/assistant/memory/language', null, { value: 'en' })).status, 401);

  // the other person sees nothing and writes their own value independently
  assert.deepEqual((await api('GET', '/assistant/memory', mgrTok)).json, { items: [] });
  assert.equal((await api('PUT', '/assistant/memory/language', mgrTok, { value: 'ja' })).status, 200);
  assert.equal((await api('GET', '/assistant/memory', adminTok)).json.items.find((i: { key: string }) => i.key === 'language').value, 'mr');

  const owners = (await sql(`SELECT owner_id, value FROM ai.assistant_memory WHERE key = 'language' ORDER BY value`)).rows;
  assert.equal(owners.length, 2);
  const mgrId = owners.find((o) => o.value === 'ja')!.owner_id as string;
  const adminId = owners.find((o) => o.value === 'mr')!.owner_id as string;
  const prefs = (id: string) => withTenant(db.app, { tenantId: tenant, actorId: id, correlationId: 'p' }, (tx) => getAssistantPreferences(tx));
  assert.deepEqual(await prefs(adminId), { currency_format: 'indian', language: 'mr', verbosity: 'short' });
  assert.deepEqual(await prefs(mgrId), { language: 'ja' });
  assert.deepEqual(await prefs(uuidv7()), {}, 'a person with nothing stored gets an empty object');

  assert.equal((await api('DELETE', '/assistant/memory/language', adminTok)).status, 204);
  assert.equal((await api('DELETE', '/assistant/memory/language', adminTok)).status, 204, 'forgetting twice is harmless');
  assert.equal((await api('DELETE', '/assistant/memory/role', adminTok)).status, 400);
  assert.equal((await api('GET', '/assistant/memory', adminTok)).json.items.length, 2);
  assert.equal((await api('GET', '/assistant/memory', mgrTok)).json.items.length, 1, 'the other person is unaffected');
  assert.equal((await api('DELETE', '/assistant/memory', adminTok)).status, 204);
  assert.deepEqual((await api('GET', '/assistant/memory', adminTok)).json, { items: [] });
  assert.equal((await api('GET', '/assistant/memory', mgrTok)).json.items.length, 1, 'forget-all only touches the caller');
});
