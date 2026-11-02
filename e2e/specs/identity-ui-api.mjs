// The API calls the web screens make (users, roles, security centre, my account, platform console), exercised with real Keycloak tokens, CORS included.
// A browser-driven suite (Playwright) is still pending; this proves the contract the screens rely on. It changes the franchise security policy and puts it back at the end.
// Assumes the API runs with the default (non-production) CORS_ORIGINS, which allows the dev web origin below.
import { API, api, ck, finish, mustLogin } from '../lib.mjs';

const ORIGIN = 'http://localhost:5173';
const owner = (await mustLogin('a.owner')).access_token;
const cashier = (await mustLogin('a.cashier')).access_token;
const platform = (await mustLogin('platform.admin')).access_token;

let r = await api(owner, 'GET', '/me', undefined, { Origin: ORIGIN });
ck('/me returns directory permissions', r.s === 200 && r.j.permissions.includes('identity.user.manage'), `${r.j?.permissions?.length} permissions`);
ck('CORS allows the web origin', r.headers.get('access-control-allow-origin') === ORIGIN);
const pre = await fetch(`${API}/users`, {
  method: 'OPTIONS',
  headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,idempotency-key' },
  signal: AbortSignal.timeout(15_000),
});
ck(
  'CORS pre-flight answers 204 for the web origin',
  pre.status === 204 && (pre.headers.get('access-control-allow-headers') ?? '').toLowerCase().includes('idempotency-key'),
);
const evil = await fetch(`${API}/users`, {
  method: 'OPTIONS',
  headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'GET' },
  signal: AbortSignal.timeout(15_000),
});
ck('CORS does not echo an unknown origin', evil.headers.get('access-control-allow-origin') === null);

for (const p of [
  '/users?limit=100',
  '/roles',
  '/permissions',
  '/devices',
  '/auth/sessions',
  '/security/incidents',
  '/security/events?limit=50',
  '/me/preferences',
  '/settings/security',
]) {
  r = await api(owner, 'GET', p);
  ck(`GET ${p}`, r.s === 200, String(r.s));
}
r = await api(owner, 'PUT', '/me/preferences', { theme: 'dark', language: 'mr' });
ck('PUT /me/preferences', r.s === 200 && r.j.theme === 'dark');
await api(owner, 'PUT', '/me/preferences', { theme: 'light', language: 'en' });

const original = (await api(owner, 'GET', '/settings/security')).j;
try {
  r = await api(
    owner,
    'PUT',
    '/settings/security',
    { minLength: 10, historyCount: 5, mfaRequiredRoles: ['franchise_admin'] },
    { 'If-Match': `"${original.version}"` },
  );
  ck('PUT /settings/security with If-Match', r.s === 200 && r.j.minLength === 10);
  r = await api(owner, 'PUT', '/settings/security', { minLength: 4 }, { 'If-Match': `"${r.j.version}"` });
  ck('the password policy cannot be weakened below the platform minimum (400)', r.s === 400);
} finally {
  // put the franchise policy back as it was, so repeated runs and other scripts see the same state
  const current = (await api(owner, 'GET', '/settings/security')).j;
  await api(
    owner,
    'PUT',
    '/settings/security',
    { minLength: original.minLength, historyCount: original.historyCount, mfaRequiredRoles: original.mfaRequiredRoles },
    { 'If-Match': `"${current.version}"` },
  );
}
const restored = (await api(owner, 'GET', '/settings/security')).j;
ck('the security policy was restored', restored.minLength === original.minLength && restored.historyCount === original.historyCount);

const roles = (await api(owner, 'GET', '/roles')).j.items;
const clone = await api(owner, 'POST', '/roles', { name: `UI clone ${Date.now() % 100000}`, cloneFromRoleId: roles.find((x) => x.systemKey === 'cashier').id });
ck('clone a system role', clone.s === 201, String(clone.s));
if (clone.s === 201) {
  ck(
    'set role limits',
    (await api(owner, 'PUT', `/roles/${clone.j.id}/limits`, { limits: { line_discount_pct: '5' } }, { 'If-Match': `"${clone.j.version}"` })).s === 200,
  );
  ck('delete the unused custom role', (await api(owner, 'DELETE', `/roles/${clone.j.id}`)).s === 204);
}
const dev = await api(owner, 'POST', '/devices', { name: 'E2E till', platform: 'WEB' });
ck('register a device: the key is returned once', dev.s === 201 && typeof dev.j.deviceKey === 'string');
if (dev.s === 201) ck('revoke the device', (await api(owner, 'POST', `/devices/${dev.j.device.id}:revoke`, { reason: 'e2e cleanup' })).s === 200);
const inc = await api(owner, 'POST', '/security/incidents', { title: 'E2E incident', severity: 'LOW' });
ck('open an incident', inc.s === 201);
if (inc.s === 201) {
  ck(
    'move the incident to INVESTIGATING',
    (await api(owner, 'POST', `/security/incidents/${inc.j.id}:transition`, { status: 'INVESTIGATING' }, { 'If-Match': `"${inc.j.version}"` })).s === 200,
  );
  ck(
    'add a note (stored as text)',
    (await api(owner, 'POST', `/security/incidents/${inc.j.id}/notes`, { note: '<img src=x onerror=alert(1)> stays text' })).s === 201,
  );
}
ck('a cashier lacks identity.user.manage in /me', !(await api(cashier, 'GET', '/me')).j.permissions.includes('identity.user.manage'));
ck('a cashier is refused the user list (403)', (await api(cashier, 'GET', '/users')).s === 403);

for (const p of ['/platform/franchises?limit=100', '/platform/plans', '/platform/audit?limit=100']) {
  r = await api(platform, 'GET', p);
  ck(`platform GET ${p}`, r.s === 200 && Array.isArray(r.j.items), `${r.j?.items?.length} items`);
}
const first = (await api(platform, 'GET', '/platform/franchises')).j.items[0];
r = await api(platform, 'GET', `/platform/franchises/${first.id}`);
ck('franchise detail has provisioning steps and entitlements', r.s === 200 && Array.isArray(r.j.provisioning.steps) && Array.isArray(r.j.entitlements));
ck('a franchise token cannot use platform endpoints (403)', (await api(owner, 'GET', '/platform/franchises')).s === 403);

finish('identity-ui-api');
