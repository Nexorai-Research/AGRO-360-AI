// M02 live end-to-end: directory-authorised tokens, single-use refresh rotation, lockout + unlock, own sessions, user creation -> IdP account -> invite mail ->
// deactivation disables the IdP account. Needs: Keycloak, API (with KEYCLOAK_ADMIN_PASSWORD), worker, Mailpit.
import { KC, MAIL, REALM, api, ck, finish, get, keycloakAdmin, login, mustLogin, refresh, until } from '../lib.mjs';

const BRANCH_A = '01930000-0000-7000-8000-0000000000a1';

console.log('== directory-authorised tokens (strict mode: token roles are NOT trusted)');
const owner1 = await mustLogin('a.owner');
let r = await api(owner1.access_token, 'GET', '/me');
ck('a.owner /me answers 200 via the directory', r.s === 200, r.j?.tenantId);
r = await api(owner1.access_token, 'GET', '/users');
ck('a.owner can list users (identity.user.manage from the directory)', r.s === 200 && r.j.items.length >= 5, r.j?.items?.length);
const cashier1 = await mustLogin('a.cashier');
ck('a.cashier cannot list users', (await api(cashier1.access_token, 'GET', '/users')).s === 403);
const bOwner = await mustLogin('b.owner');
ck(
  'franchise B owner does not see franchise A users',
  (await api(bOwner.access_token, 'GET', '/users')).j.items.every((u) => u.username !== 'a.cashier'),
);

console.log('== UC-023 refresh rotation (single-use, reuse detected)');
const rt1 = owner1.refresh_token;
const rotated = await refresh(rt1);
ck('first refresh succeeds and returns a NEW refresh token', rotated.status === 200 && rotated.refresh_token !== rt1);
const reused = await refresh(rt1);
ck('re-using the old refresh token is rejected', reused.status === 400, reused.error);
const child = await refresh(rotated.refresh_token);
ck('after reuse the whole session family is revoked (descendant also fails)', child.status === 400, child.error);

console.log('== UC-032 lockout, UC-031 sessions, admin unlock');
const owner = (await mustLogin('a.owner')).access_token;
const cashId = (await api(owner, 'GET', '/users?q=a.cashier')).j.items[0].id;
try {
  for (let i = 0; i < 6; i++) await login('a.cashier', `wrong-password-${i}`);
  const locked = await login('a.cashier');
  ck('correct password is refused while the account is locked', locked.status !== 200, locked.error_description);
  const sessions = await api(owner, 'GET', '/auth/sessions');
  ck(
    'own sessions are listed with a masked IP',
    sessions.s === 200 && sessions.j.items.length >= 1 && (sessions.j.items[0].ip ?? '*').includes('*'),
    sessions.j?.items?.[0]?.ip,
  );
  ck('admin unlock via the API', (await api(owner, 'POST', `/users/${cashId}:unlock`, { reason: 'identity verified by phone, ticket 1042' })).s === 200);
  ck('cashier can sign in again after the unlock', (await login('a.cashier')).status === 200);
  ck(
    'franchise B owner cannot unlock a franchise A user (404)',
    (await api(bOwner.access_token, 'POST', `/users/${cashId}:unlock`, { reason: 'cross franchise attempt' })).s === 404,
  );
} finally {
  // never leave the shared dev user locked for the next run (the Keycloak lock lasts 15 minutes)
  await api(owner, 'POST', `/users/${cashId}:unlock`, { reason: 'e2e cleanup after the lockout scenario' });
}

console.log('== UC-027/004/022 create -> IdP account + invite -> deactivate -> IdP account disabled');
const roles = (await api(owner, 'GET', '/roles')).j;
const cashierRole = roles.items.find((x) => x.systemKey === 'cashier').id;
const uname = `e2e${crypto.randomUUID().replace(/-/g, '').slice(0, 6)}`;
const created = await api(owner, 'POST', '/users', {
  username: uname,
  fullName: 'E2E Staff',
  mobile: `9${String(Date.now()).slice(-9)}`,
  email: `${uname}@example.test`,
  roleIds: [cashierRole],
  branchIds: [BRANCH_A],
});
ck('user created as PENDING_INVITE', created.s === 201 && created.j.status === 'PENDING_INVITE', created.s === 201 ? '' : JSON.stringify(created.j));
const linked = await until(async () => {
  const g = await api(owner, 'GET', `/users/${created.j.id}`);
  return g.j?.status === 'ACTIVE' ? g.j : null;
}, 30);
ck('the worker created the Keycloak account and linked it (ACTIVE)', linked !== null);
const admin = await keycloakAdmin();
const kcUser = async () => (await get(`${KC}/admin/realms/${REALM}/users?username=${uname}@demo-a&exact=true`, admin)).j;
const found = await kcUser();
ck('the Keycloak user exists under <username>@<franchise code>', Array.isArray(found) && found.length === 1 && found[0].enabled === true, found?.[0]?.username);
const mails = await get(`${MAIL}/messages`);
ck('the invite e-mail reached Mailpit', mails.s === 200 && (mails.j.messages ?? []).some((m) => JSON.stringify(m.To ?? []).includes(uname)));
await api(owner, 'POST', `/users/${created.j.id}:deactivate`, { reason: 'end-to-end check' });
const disabled = await until(async () => {
  const u = await kcUser();
  return Array.isArray(u) && u[0]?.enabled === false;
}, 30);
ck('deactivation disabled the Keycloak account', disabled === true);
ck('the directory shows DEACTIVATED', (await api(owner, 'GET', `/users/${created.j.id}`)).j.status === 'DEACTIVATED');

finish('identity-security');
