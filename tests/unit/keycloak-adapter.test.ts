import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeycloakAdmin } from '#keycloak';

// The adapter is exercised against a scripted fake of the Keycloak Admin REST API: idempotency, franchise isolation of accounts, session ownership, no body echo.
interface Call {
  method: string;
  path: string;
  body?: any;
}
function fake(routes: (c: Call) => { status: number; json?: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/protocol/openid-connect/token')) return new Response(JSON.stringify({ access_token: 'T', expires_in: 300 }), { status: 200 });
    const c: Call = {
      method: init?.method ?? 'GET',
      path: u.pathname.replace('/admin/realms/agro360', '') + u.search,
      ...(init?.body ? { body: JSON.parse(init.body as string) } : {}),
    };
    calls.push(c);
    const r = routes(c);
    return new Response(r.json === undefined ? null : JSON.stringify(r.json), { status: r.status, headers: r.headers });
  }) as typeof fetch;
  return { calls, kc: new KeycloakAdmin({ baseUrl: 'http://kc', realm: 'agro360', adminUser: 'a', adminPassword: 'p', fetchImpl }) };
}
const TENANT = '0193aaaa-0000-7000-8000-000000000001';

test('createUser: creates with the franchise attribute and a forced password update; returns the id from Location', async () => {
  const { kc, calls } = fake((c) =>
    c.method === 'GET' ? { status: 200, json: [] } : { status: 201, headers: { location: 'http://kc/admin/realms/agro360/users/abc-123' } },
  );
  const r = await kc.createUser({ username: 'ravi@demo', email: 'r@x.test', fullName: 'Ravi Kumar Patil', mobile: '9811111111', tenantId: TENANT });
  assert.equal(r.sub, 'abc-123');
  const post = calls.find((c) => c.method === 'POST')!;
  assert.deepEqual(post.body.attributes.tenant_id, [TENANT]);
  assert.deepEqual(post.body.requiredActions, ['UPDATE_PASSWORD']);
  assert.equal(post.body.firstName, 'Ravi');
  assert.equal(post.body.lastName, 'Kumar Patil');
});
test('createUser: redelivery returns the existing account of the SAME franchise and refuses an account of another franchise', async () => {
  const same = fake(() => ({ status: 200, json: [{ id: 'kc-1', attributes: { tenant_id: [TENANT] } }] }));
  assert.deepEqual(await same.kc.createUser({ username: 'u@f', email: null, fullName: 'A B', mobile: '9811111111', tenantId: TENANT }), { sub: 'kc-1' });
  assert.equal(same.calls.filter((c) => c.method === 'POST').length, 0, 'no second account is created');
  const other = fake(() => ({ status: 200, json: [{ id: 'kc-2', attributes: { tenant_id: ['0193aaaa-0000-7000-8000-0000000000ff'] } }] }));
  await assert.rejects(other.kc.createUser({ username: 'u@f', email: null, fullName: 'A B', mobile: '9811111111', tenantId: TENANT }), /different franchise/);
});
test('revokeSession: only a session that belongs to the user is revoked', async () => {
  const { kc, calls } = fake((c) =>
    c.path.includes('/sessions') && c.method === 'GET'
      ? { status: 200, json: [{ id: 's1', start: 1, lastAccess: 2, ipAddress: '1.2.3.4', clients: { web: 'agro360-web' } }] }
      : { status: 204 },
  );
  assert.equal(await kc.revokeSession('u1', 'someone-elses'), false);
  assert.equal(
    calls.some((c) => c.method === 'DELETE'),
    false,
  );
  assert.equal(await kc.revokeSession('u1', 's1'), true);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === '/sessions/s1'));
});
test('setEnabled is a no-op when already in that state; unlock and resetMfa call the right endpoints; errors never echo the response body', async () => {
  const a = fake((c) => (c.method === 'GET' ? { status: 200, json: { id: 'u1', enabled: false, requiredActions: [] } } : { status: 204 }));
  await a.kc.setEnabled('u1', false);
  assert.equal(a.calls.filter((c) => c.method === 'PUT').length, 0);
  await a.kc.setEnabled('u1', true);
  assert.equal(a.calls.find((c) => c.method === 'PUT')!.body.enabled, true);
  const b = fake((c) =>
    c.path.endsWith('/credentials')
      ? {
          status: 200,
          json: [
            { id: 'c1', type: 'otp' },
            { id: 'c2', type: 'password' },
          ],
        }
      : c.method === 'GET'
        ? { status: 200, json: { id: 'u1' } }
        : { status: 204 },
  );
  await b.kc.resetMfa('u1');
  assert.deepEqual(
    b.calls.filter((c) => c.method === 'DELETE').map((c) => c.path),
    ['/users/u1/credentials/c1'],
    'only the second factor is removed, never the password',
  );
  assert.deepEqual(b.calls.find((c) => c.method === 'PUT')!.body.requiredActions, ['CONFIGURE_TOTP']);
  await b.kc.unlock('u1');
  assert.ok(b.calls.some((c) => c.method === 'DELETE' && c.path === '/attack-detection/brute-force/users/u1'));
  const bad = fake(() => ({ status: 500, json: { error: 'secret user data' } }));
  await assert.rejects(bad.kc.unlock('u1'), (e: Error) => !e.message.includes('secret') && /500/.test(e.message));
});
