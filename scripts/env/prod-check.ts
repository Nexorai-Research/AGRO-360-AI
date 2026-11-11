// Checks that a Keycloak realm is configured for production (QA items 1, 2, 15): no password grant on the web client,
// no localhost redirect URIs, no enabled development users. Needs KC_URL, KC_ADMIN_USER and KC_ADMIN_PASSWORD.
// Exit code 1 when anything is wrong, so it can gate a deploy.
import { DEV_USERS, KEYCLOAK as KC } from './dev-constants.ts';

type Json = Record<string, any>;
const R = `${KC.baseUrl}/admin/realms/${KC.realm}`;

async function get(path: string, token: string): Promise<Json[]> {
  const res = await fetch(`${R}${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as Json[];
}

const tokenRes = await fetch(`${KC.baseUrl}/realms/master/protocol/openid-connect/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: KC.adminUser, password: KC.adminPassword }),
});
if (!tokenRes.ok) throw new Error(`admin token failed: HTTP ${tokenRes.status}`);
const token = ((await tokenRes.json()) as Json).access_token as string;

const problems: string[] = [];
const client = (await get(`/clients?clientId=${encodeURIComponent(KC.webClient)}`, token))[0];
if (!client) problems.push(`client ${KC.webClient} not found`);
else {
  if (client.directAccessGrantsEnabled) problems.push('web client still has Direct Access Grants (password grant) ON');
  const local = ((client.redirectUris as string[]) ?? []).filter((u) => /\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(u));
  if (local.length) problems.push(`web client still allows redirects to ${local.join(', ')}`);
}
for (const du of DEV_USERS) {
  const found = await get(`/users?username=${encodeURIComponent(du.username)}&exact=true`, token);
  if (found[0]?.enabled) problems.push(`development user ${du.username} is still enabled`);
}

if (problems.length) {
  console.error(`NOT production-ready:\n - ${problems.join('\n - ')}\nFix: APP_ENV=production PUBLIC_URL=... KC_ADMIN_PASSWORD=... npm run env:keycloak`);
  process.exit(1);
}
console.log('realm is production-ready: no password grant, no localhost redirects, no enabled development users');
