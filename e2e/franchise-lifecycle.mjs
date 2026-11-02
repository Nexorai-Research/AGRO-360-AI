// M01 UC-008 live: suspending a franchise ends its IdP sessions (worker) and blocks its API calls (request gate); reactivating restores access.
// Needs: Keycloak, API, worker, the dev platform operator. Touches only the demo-b franchise and restores it.
import { api, ck, finish, login, refresh, sleep } from './lib.mjs';

const pa = (await login('platform.admin')).access_token;
const demoB = (await api(pa, 'GET', '/platform/franchises?q=demo-b')).j.items.find((f) => f.code === 'demo-b');
ck('the demo-b franchise exists and is ACTIVE', demoB?.status === 'ACTIVE', demoB?.status);
if (!demoB) finish('franchise-lifecycle');

const t = await login('b.owner');
ck('b.owner works before the suspension', (await api(t.access_token, 'GET', '/me')).s === 200);
ck('suspend is accepted', (await api(pa, 'POST', `/platform/franchises/${demoB.id}:suspend`, { reason: 'live verification of session revocation' })).s === 200);
await sleep(8000);
ck('the refresh token was revoked at the IdP by the worker', (await refresh(t.refresh_token)).status === 400);
const blocked = (await api(t.access_token, 'GET', '/me')).s;
ck('the existing access token is refused by the request gate', blocked === 403 || blocked === 401, String(blocked));
ck(
  'reactivate is accepted',
  (await api(pa, 'POST', `/platform/franchises/${demoB.id}:reactivate`, { reason: 'live verification finished, restoring' })).s === 200,
);
await sleep(16000);
const again = await login('b.owner');
ck('b.owner can sign in and call the API again', again.access_token && (await api(again.access_token, 'GET', '/me')).s === 200);

finish('franchise-lifecycle');
