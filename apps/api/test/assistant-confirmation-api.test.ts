import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_ROLES } from '#identity';
import { uuidv7 } from '#kernel';
import { startAssistantHarness } from './assistant-harness.ts';
import type { Harness } from './assistant-harness.ts';

// WP-I17 / ACR-010: what the server side guarantees to the browser's confirmation of a write. The assistant runs a confirmed add-customer through POST /customers with the person's own token and ONE
// idempotency key per proposal (assistant-tools.js). These tests use the real API and database. They show what the server does and what it does not do: it refuses a role without the permission,
// it records a repeated key once and a new key twice. It does not know whether a person confirmed (server-side approval is WP-T3b, see docs/assistant/interaction/16 section 2): that is why
// the same-key behaviour matters and why production chat writes stay blocked until that approval exists.
let h: Harness;
const A = 0;
before(async () => {
  h = await startAssistantHarness({ tenants: 1 });
});
after(async () => {
  await h.close();
});

const call = (path: string, tok: string, key: string, body: unknown, method = 'POST') =>
  fetch(`${h.base}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'Idempotency-Key': key },
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
const customers = async (tok: string, mobile: string) => {
  const r = await fetch(`${h.base}/api/v1/customers?q=${mobile}&limit=50`, { headers: { Authorization: `Bearer ${tok}` } });
  assert.equal(r.status, 200);
  return ((await r.json()) as { items: { id: string; mobile?: string }[] }).items.filter((c) => c.mobile === mobile);
};
const mobile = (n: number) => `9${String(Date.now() + n).slice(-9)}`;

test('one confirmation, one key: the same key sent twice records one customer and returns the same record', async () => {
  const admin = await h.person(A, 'franchise_admin');
  const m = mobile(1);
  const key = `proposal-${uuidv7()}`;
  const body = { name: 'Confirm Test One', mobile: m };
  const first = await call('/customers', admin.token, key, body);
  assert.equal(first.status, 201, await first.clone().text());
  const second = await call('/customers', admin.token, key, body);
  assert.ok(second.status === 200 || second.status === 201, `replay answered ${second.status}`);
  assert.equal(((await first.json()) as { id: string }).id, ((await second.json()) as { id: string }).id, 'the replay returns the original record');
  assert.equal((await customers(admin.token, m)).length, 1, 'exactly one customer was created');
});

test('a changed argument is a different proposal: with a new key the server records a second record, so the browser must never reuse a key for changed arguments', async () => {
  const admin = await h.person(A, 'franchise_admin');
  const m = mobile(2);
  const first = await call('/customers', admin.token, `proposal-${uuidv7()}`, { name: 'Changed Argument A', mobile: m });
  assert.equal(first.status, 201, await first.clone().text());
  const other = await call('/customers', admin.token, `proposal-${uuidv7()}`, { name: 'Changed Argument B', mobile: mobile(3) });
  assert.equal(other.status, 201, await other.clone().text());
  // the same key with a different body is refused, never applied as a different request
  const key = `proposal-${uuidv7()}`;
  assert.equal((await call('/customers', admin.token, key, { name: 'Key Reuse A', mobile: mobile(4) })).status, 201);
  const reuse = await call('/customers', admin.token, key, { name: 'Key Reuse B', mobile: mobile(5) });
  assert.ok(reuse.status >= 400, `the same key with a different body must not create another record (got ${reuse.status})`);
});

test('authorization is enforced by the API at execution, whatever the browser did: a role without customer.create is refused and nothing is recorded', async () => {
  const denied: string[] = [];
  for (const r of SYSTEM_ROLES) if (!(await h.rolePermissions(A, r.key)).has('customer.create')) denied.push(r.key);
  assert.ok(denied.length > 0, 'at least one system role lacks customer.create');
  const admin = await h.person(A, 'franchise_admin');
  const m = mobile(6);
  for (const role of denied) {
    const p = await h.person(A, role);
    const res = await call('/customers', p.token, `proposal-${uuidv7()}`, { name: 'Refused Role', mobile: m });
    assert.equal(res.status, 403, `${role} must be refused`);
  }
  assert.equal((await customers(admin.token, m)).length, 0, 'a refused call records nothing');
});

test('a write without an idempotency key is refused: the browser always sends the proposal key', async () => {
  const admin = await h.person(A, 'franchise_admin');
  const res = await fetch(`${h.base}/api/v1/customers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'No Key', mobile: mobile(7) }),
  });
  assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`);
});
