// M01 UC-008 live: suspending a franchise ends its IdP sessions (worker) and blocks its API calls (request gate); reactivating restores access.
// Needs: Keycloak, API, worker, the dev platform operator. Touches only the demo-b franchise and ALWAYS restores it (also when a check throws).
import { api, ck, finish, mustLogin, refresh, until } from '../lib.mjs';

const pa = (await mustLogin('platform.admin')).access_token;
const demoB = (await api(pa, 'GET', '/platform/franchises?q=demo-b')).j.items.find((f) => f.code === 'demo-b');
ck('the demo-b franchise exists and is ACTIVE', demoB?.status === 'ACTIVE', demoB?.status);
if (!demoB) finish('franchise-lifecycle');

let suspended = false;
try {
  const t = await mustLogin('b.owner');
  ck('b.owner works before the suspension', (await api(t.access_token, 'GET', '/me')).s === 200);
  const s = await api(pa, 'POST', `/platform/franchises/${demoB.id}:suspend`, { reason: 'live verification of session revocation' });
  suspended = s.s === 200;
  ck('suspend is accepted', suspended);

  // Poll with the LATEST refresh token: reusing an old one would be rejected for the wrong reason (token-reuse detection) and prove nothing.
  let rt = t.refresh_token;
  const revoked = await until(async () => {
    const r = await refresh(rt);
    if (r.status === 200) {
      rt = r.refresh_token;
      return false; // the worker has not revoked the session yet
    }
    return r.status === 400;
  }, 40);
  ck('the refresh token is revoked at the IdP by the worker', revoked === true);
  const blocked = (await api(t.access_token, 'GET', '/me')).s;
  ck('the existing access token is refused by the request gate', blocked === 403 || blocked === 401, String(blocked));
} finally {
  if (suspended) {
    const r = await api(pa, 'POST', `/platform/franchises/${demoB.id}:reactivate`, { reason: 'live verification finished, restoring' });
    ck('reactivate is accepted', r.s === 200, String(r.s));
  }
}
// the request gate caches a franchise's status for a few seconds, so allow it to notice the reactivation
const back = await until(async () => {
  const again = await mustLogin('b.owner');
  return (await api(again.access_token, 'GET', '/me')).s === 200;
}, 40);
ck('b.owner can sign in and call the API again', back === true);

finish('franchise-lifecycle');
