import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_ROLES } from '#identity';
import { uuidv7, withTenant } from '#kernel';
import { render } from '../src/metrics.ts';
import { startAssistantHarness } from './assistant-harness.ts';
import type { Harness } from './assistant-harness.ts';
import { SECRET_PROVIDER_TEXT } from '../../../tests/helpers/reasoning-standin.ts';

// WP-T1a / WP-F2 / WP-F3 / WP-F5 / WP-T10a: the foundation of the assistant over the real API, real database and real row-level security, with a fake reasoning provider on loopback. What is pinned
// here was not covered before: the whole-answer route, the per-person limit, refusals and their codes, tenant isolation of the decision log, the role matrix of the calls the assistant's tools make, the
// guards on the whole-answer route and what the decision log holds (one row per turn, never the text).
let h: Harness;
let none: Harness;
const [A, B] = [0, 1];
let admin: Awaited<ReturnType<Harness['person']>>;
let cashier: Awaited<ReturnType<Harness['person']>>;
let otherTenant: Awaited<ReturnType<Harness['person']>>;
before(async () => {
  h = await startAssistantHarness({ tenants: 2 });
  admin = await h.person(A, 'franchise_admin');
  cashier = await h.person(A, 'cashier');
  otherTenant = await h.person(B, 'cashier');
  none = await startAssistantHarness({ assistant: 'none' });
});
after(async () => {
  await h.close();
  await none.close();
});

interface Problem {
  type: string;
  title: string;
  status: number;
  detail: string;
  correlationId: string;
}
const post = (base: string, path: string, tok: string | null, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/v1${path}`, {
    method: 'POST',
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), 'content-type': 'application/json', 'Idempotency-Key': `key-${uuidv7()}`, ...headers },
    body: JSON.stringify(body),
  });
const chat = (tok: string | null, text: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  post(h.base, '/assistant/chat', tok, { messages: [{ role: 'user', content: text }], ...extra }, headers);
const rows = async (tenant: string) =>
  (await h.db.admin.query(`SELECT * FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.assistant_chat' ORDER BY created_at`, [tenant])).rows as Record<
    string,
    any
  >[];

test('the whole answer has exactly the contract of API-A2, carries both versions, and is audited as one row without the conversation text', async () => {
  const before = (await rows(h.tenants[A]!)).length;
  const res = await chat(cashier.token, 'MODE:toolUse my private note ZXQ-777');
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, any>;
  assert.deepEqual(Object.keys(body).sort(), ['content', 'modelVersion', 'promptVersion', 'stopReason']);
  assert.equal(body.stopReason, 'tool_use');
  assert.deepEqual(body.content, [
    { type: 'text', text: 'Checking.' },
    { type: 'tool_use', id: 'toolu_1', name: 'get', input: { path: '/ai/stock/expiry-risk' } },
  ]);
  assert.equal(body.modelVersion, 'test-model');
  assert.match(body.promptVersion, /^[0-9a-f]{16}$/);
  const after = await rows(h.tenants[A]!);
  assert.equal(after.length, before + 1, 'one row per turn');
  const row = after[after.length - 1]!;
  assert.equal(row.outcome, 'OK');
  assert.equal(row.summary, 'asked for get');
  assert.equal(row.model_version, 'test-model');
  assert.ok(row.correlation_id && row.actor_id, 'who and which request');
  assert.equal(JSON.stringify(row).includes('ZXQ-777'), false, 'never the text of the conversation');
});

test('a failure of the model service is a fixed sentence with status 502, audited as an error, and never carries the provider text or key', async () => {
  const before = (await rows(h.tenants[A]!)).filter((r) => r.outcome === 'ERROR').length;
  const res = await chat(cashier.token, 'MODE:refused');
  assert.equal(res.status, 502);
  const p = (await res.json()) as Problem;
  assert.equal(p.type, 'urn:agro360:error:ASSISTANT_UNAVAILABLE');
  assert.equal(p.detail, 'the AI service answered 500');
  assert.ok(p.correlationId);
  assert.equal(JSON.stringify(p).includes('sk-ant-123'), false);
  assert.equal(JSON.stringify(p).includes(SECRET_PROVIDER_TEXT), false);
  assert.equal((await rows(h.tenants[A]!)).filter((r) => r.outcome === 'ERROR').length, before + 1);
});

test('refusals before any model call: no token, a token for another audience, a malformed conversation; each with its code and no row', async () => {
  const n = (await rows(h.tenants[A]!)).length;
  const calls = h.provider.requests.length;
  assert.equal((await chat(null, 'hello')).status, 401);
  const wrongAud = await h.forge({ tid: h.tenants[A]!, roles: ['cashier'] }, cashier.sub, { aud: 'someone-else' });
  assert.equal((await chat(wrongAud, 'hello')).status, 401);
  assert.equal((await chat('not.a.token', 'hello')).status, 401);
  for (const bad of [
    { messages: [] },
    { messages: [{ role: 'assistant', content: 'hello' }] },
    { messages: [{ role: 'user', content: 'x'.repeat(130_000) }] },
    {},
    { messages: 'hi' },
  ]) {
    const res = await post(h.base, '/assistant/chat', cashier.token, bad);
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 60));
    assert.equal(((await res.json()) as Problem).type, 'urn:agro360:error:VALIDATION_FAILED');
  }
  assert.equal(h.provider.requests.length, calls, 'the model was not called');
  assert.equal((await rows(h.tenants[A]!)).length, n, 'refusals write no decision row');
});

test('one person may ask 30 times a minute; the 31st is refused with RATE_LIMITED and another person is not affected', async () => {
  const busy = await h.person(A, 'cashier');
  const calls = h.provider.requests.length;
  for (let i = 0; i < 30; i++) assert.equal((await chat(busy.token, `MODE:text ${i}`)).status, 200, `request ${i + 1}`);
  const over = await chat(busy.token, 'MODE:text 31');
  assert.equal(over.status, 429);
  assert.equal(((await over.json()) as Problem).type, 'urn:agro360:error:RATE_LIMITED');
  assert.equal(h.provider.requests.length, calls + 30, 'the refused request did not reach the model');
  assert.equal((await chat(cashier.token, 'MODE:text other person')).status, 200);
});

test('tenant isolation: a tenant identifier in the body or a header is ignored, and each franchise sees only its own decision rows', async () => {
  const a0 = (await rows(h.tenants[A]!)).length;
  const b0 = (await rows(h.tenants[B]!)).length;
  const res = await chat(otherTenant.token, 'MODE:text', { tenantId: h.tenants[A], tenant: h.tenants[A] }, { 'x-tenant-id': h.tenants[A]! });
  assert.equal(res.status, 200);
  assert.equal((await rows(h.tenants[A]!)).length, a0, 'nothing was written to the franchise named in the body');
  assert.equal((await rows(h.tenants[B]!)).length, b0 + 1, 'the row belongs to the franchise of the token');
  // the database itself confines each franchise (forced row-level security), whatever the application does
  for (const [t, expected] of [
    [h.tenants[A]!, (await rows(h.tenants[A]!)).length],
    [h.tenants[B]!, (await rows(h.tenants[B]!)).length],
  ] as const) {
    const seen = await withTenant(h.db.app, { tenantId: t, actorId: uuidv7(), correlationId: 'iso' }, async (tx) => {
      const r = await tx.query<{ n: number; t: number }>(
        `SELECT count(*)::int AS n, count(DISTINCT tenant_id)::int AS t FROM ai.tool_invocation WHERE tool = 'ai.assistant_chat'`,
      );
      return r.rows[0]!;
    });
    assert.deepEqual(seen, { n: expected, t: 1 });
  }
});

test('the assistant is not configured: 503 with its code, before anything else is looked at', async () => {
  const p = await person(none);
  const res = await post(none.base, '/assistant/chat', p.token, { messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as Problem).type, 'urn:agro360:error:ASSISTANT_NOT_CONFIGURED');
  const s = await post(none.base, '/assistant/chat/stream', p.token, { messages: [{ role: 'user', content: 'hello' }] });
  assert.equal(s.status, 503);
});
const person = (x: Harness) => x.person(0, 'cashier');

test('the quota and the kill switch stop the whole-answer route before the model is called, and no row is written', async () => {
  const get = () => fetch(`${h.base}/api/v1/ai/settings`, { headers: { Authorization: `Bearer ${admin.token}` } }).then((x) => x.json() as Promise<any>);
  const put = (body: unknown, version: number) =>
    fetch(`${h.base}/api/v1/ai/settings`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${admin.token}`,
        'content-type': 'application/json',
        'Idempotency-Key': `key-${uuidv7()}`,
        'If-Match': String(version),
      },
      body: JSON.stringify(body),
    }).then((x) => x.json() as Promise<any>);
  const s0 = await get();
  const calls = h.provider.requests.length;
  const n = (await rows(h.tenants[A]!)).length;
  const q0 = await put({ monthlyQuota: 0 }, s0.version);
  const limited = await chat(cashier.token, 'MODE:text');
  assert.equal(limited.status, 429);
  assert.equal(((await limited.json()) as Problem).type, 'urn:agro360:error:AI_QUOTA_EXCEEDED');
  const off = await put({ monthlyQuota: 1000, enabled: false }, q0.version);
  const dead = await chat(cashier.token, 'MODE:text');
  assert.equal(dead.status, 503);
  assert.equal(((await dead.json()) as Problem).type, 'urn:agro360:error:AI_DISABLED');
  assert.equal(h.provider.requests.length, calls, 'the model was not called');
  assert.equal((await rows(h.tenants[A]!)).length, n);
  await put({ enabled: true }, off.version);
  assert.equal((await chat(cashier.token, 'MODE:text')).status, 200, 'and it works again when switched on');
});

// ---- the calls the assistant's tools make run with the person's own token: the API decides, per role
const CALLS: { name: string; permission: string; call: (tok: string) => Promise<Response> }[] = [
  { name: 'add_customer: POST /customers', permission: 'customer.create', call: (t) => post(h.base, '/customers', t, {}) },
  { name: 'record_payment: POST /receipts', permission: 'receipt.create', call: (t) => post(h.base, '/receipts', t, {}) },
  {
    name: 'get: GET /sales/invoices',
    permission: 'sales.view',
    call: (t) => fetch(`${h.base}/api/v1/sales/invoices?limit=1`, { headers: { Authorization: `Bearer ${t}` } }),
  },
  { name: 'get: GET /users', permission: 'identity.user.manage', call: (t) => fetch(`${h.base}/api/v1/users`, { headers: { Authorization: `Bearer ${t}` } }) },
  {
    name: 'get: GET /ai/stock/expiry-risk',
    permission: 'ai.assistant.use',
    call: (t) => fetch(`${h.base}/api/v1/ai/stock/expiry-risk`, { headers: { Authorization: `Bearer ${t}` } }),
  },
];
test('role matrix: for every system role, a call the assistant makes is refused (403) exactly when the role lacks its permission', async () => {
  const outcomes: string[] = [];
  for (const role of SYSTEM_ROLES) {
    const p = await h.person(A, role.key);
    const held = await h.rolePermissions(A, role.key);
    for (const c of CALLS) {
      const res = await c.call(p.token);
      const has = held.has(c.permission);
      if (!has) assert.equal(res.status, 403, `${role.key} must be refused for ${c.name}`);
      else if (c.permission !== 'ai.assistant.use') assert.notEqual(res.status, 403, `${role.key} must not be refused for ${c.name}`); // an invalid body is 422, a valid read is 200
      outcomes.push(`${role.key}|${c.permission}|${has ? 'allowed' : 'refused'}`);
    }
  }
  assert.equal(outcomes.length, SYSTEM_ROLES.length * CALLS.length);
  // the documented finding: roles without ai.assistant.use cannot use the AI advice reads the chat tool offers
  const without: string[] = [];
  for (const r of SYSTEM_ROLES) if (!(await h.rolePermissions(A, r.key)).has('ai.assistant.use')) without.push(r.key);
  assert.ok(without.includes('cashier'), 'the cashier has no ai.assistant.use today (decision: grant by default before the chat permission is tightened)');
});

test('the decision log is complete and clean: every row of the franchise is one turn of the assistant, with who and which request, and none holds a message', async () => {
  const all = await rows(h.tenants[A]!);
  assert.ok(all.length >= 30, `rows: ${all.length}`);
  for (const r of all) {
    assert.equal(r.tool, 'ai.assistant_chat');
    assert.ok(['OK', 'ERROR'].includes(r.outcome));
    assert.ok(r.correlation_id, 'correlation id');
    assert.match(r.prompt_version, /^[0-9a-f]{16}$/);
    const text = JSON.stringify(r);
    for (const secret of ['ZXQ-777', 'my private note', 'MODE:', 'sk-ant-123']) assert.equal(text.includes(secret), false, secret);
  }
  // append-only: not even the application role can change or delete a row
  await assert.rejects(h.db.app.query(`UPDATE ai.tool_invocation SET summary = 'x' WHERE tenant_id = $1`, [h.tenants[A]]));
  await assert.rejects(h.db.app.query(`DELETE FROM ai.tool_invocation WHERE tenant_id = $1`, [h.tenants[A]]));
});

test('operational visibility: each turn is counted by mode and outcome with fixed labels, tool requests are counted by tool name, and no text of a conversation reaches the metrics', async () => {
  const lineOf = (series: string): string | undefined =>
    render()
      .split(String.fromCharCode(10))
      .find((l) => l.startsWith(`${series} `));
  const count = (series: string): number => Number(lineOf(series)?.slice(series.length + 1) ?? 0);
  const ok = 'agro360_assistant_turns_total{mode="whole",outcome="ok"}';
  const err = 'agro360_assistant_turns_total{mode="whole",outcome="error"}';
  const refused = 'agro360_assistant_turns_total{mode="whole",outcome="refused"}';
  const tool = 'agro360_assistant_tool_requests_total{tool="get"}';
  const [ok0, err0, ref0, tool0] = [count(ok), count(err), count(refused), count(tool)];
  assert.equal((await chat(cashier.token, 'MODE:toolUse metrics marker QWE-999')).status, 200);
  assert.equal((await chat(cashier.token, 'MODE:refused')).status, 502);
  assert.equal((await post(h.base, '/assistant/chat', cashier.token, { messages: [] })).status, 400);
  assert.deepEqual([count(ok) - ok0, count(err) - err0, count(refused) - ref0, count(tool) - tool0], [1, 1, 1, 1]);
  const text = render();
  for (const secret of ['QWE-999', 'MODE:', 'sk-ant-123', 'metrics marker']) assert.equal(text.includes(secret), false, secret);
});

test('WP-T3d: what the model asks for is reviewed before it reaches the browser: unknown tools, malformed arguments and tools the role may not use are removed, counted and replaced by a fixed sentence', async () => {
  const refusals = (reason: string) => {
    const series = `agro360_assistant_tool_refusals_total{reason="${reason}"}`;
    const line = render()
      .split(String.fromCharCode(10))
      .find((l) => l.startsWith(`${series} `));
    return Number(line?.slice(series.length + 1) ?? 0);
  };
  const ask = async (tok: string, mode: string) =>
    (await chat(tok, `MODE:${mode}`)).json() as Promise<{ content: { type: string; name?: string; text?: string }[]; stopReason: string }>;
  const REFUSED = 'I could not run that request. Please check that your role allows it, or ask in another way.';
  for (const [mode, reason] of [
    ['unknownTool', 'UNKNOWN'],
    ['badArgs', 'INVALID'],
    ['badMode', 'INVALID'],
  ] as const) {
    const before = refusals(reason);
    const a = await ask(cashier.token, mode);
    assert.equal(
      a.content.some((b) => b.type === 'tool_use'),
      false,
      mode,
    );
    assert.equal(a.content[a.content.length - 1]!.text, REFUSED);
    assert.equal(a.stopReason, 'end_turn');
    assert.equal(refusals(reason) - before, 1, mode);
  }
  // a payment request passes only for a role that holds receipt.create
  let allowed: Awaited<ReturnType<Harness['person']>> | undefined;
  let denied: Awaited<ReturnType<Harness['person']>> | undefined;
  for (const r of SYSTEM_ROLES) {
    const has = (await h.rolePermissions(A, r.key)).has('receipt.create');
    if (has && !allowed) allowed = await h.person(A, r.key);
    if (!has && !denied) denied = await h.person(A, r.key);
  }
  assert.ok(allowed && denied, 'both kinds of role exist');
  const ok = await ask(allowed.token, 'payment');
  assert.equal(ok.content.filter((b) => b.type === 'tool_use').length, 1);
  assert.equal(ok.stopReason, 'tool_use');
  const before = refusals('DENIED');
  const no = await ask(denied.token, 'payment');
  assert.equal(
    no.content.some((b) => b.type === 'tool_use'),
    false,
  );
  assert.equal(refusals('DENIED') - before, 1);
});
