// Idempotent DEV bootstrap of the Keycloak realm via the Admin REST API (ADR-A2: single realm, tenant as a claim).
// Creates: realm, roles, client scope with claim mappers (tid, branch_scope, roles, audience), clients, dev users.
// Dev-only conveniences (password grant, http, simple passwords) MUST NOT be copied to production configuration.
import { randomBytes } from 'node:crypto';
import { DEV_PASSWORD, DEV_USERS, KEYCLOAK as KC, ROLES } from './dev-constants.ts';

type Json = Record<string, any>;
const base = KC.baseUrl;

async function http(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  ok: number[] = [200, 201, 204],
): Promise<{ status: number; data: any; headers: Headers }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!ok.includes(res.status)) throw new Error(`${method} ${path} -> ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  return { status: res.status, data, headers: res.headers };
}

async function adminToken(): Promise<string> {
  const res = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: KC.adminUser, password: KC.adminPassword }),
  });
  if (!res.ok) throw new Error(`admin token failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as Json).access_token as string;
}

async function waitForKeycloak(timeoutMs = 180_000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${base}/realms/master/.well-known/openid-configuration`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`Keycloak not reachable at ${base} after ${timeoutMs / 1000}s`);
}

const R = `/admin/realms/${KC.realm}`;

async function ensureRealm(t: string): Promise<void> {
  const r = await http('GET', R, t, undefined, [200, 404]);
  if (r.status === 200) {
    console.log('realm: exists');
    return;
  }
  await http('POST', '/admin/realms', t, {
    realm: KC.realm,
    enabled: true,
    displayName: 'AGRO 360 AI (dev)',
    sslRequired: 'none',
    registrationAllowed: false,
    loginWithEmailAllowed: true,
    duplicateEmailsAllowed: false,
    resetPasswordAllowed: true,
    bruteForceProtected: true,
    accessTokenLifespan: 300,
    ssoSessionIdleTimeout: 1800,
  });
  console.log('realm: created');
}

/**
 * Realm security settings that implement UC-021/023/032 in the IdP (re-applied on every run, so an existing realm is brought in line):
 * 15-minute access tokens, 7-day sessions, ROTATING single-use refresh tokens (reuse revokes the session), brute-force lockout after 5 failures
 * within a 15-minute window for 15 minutes. Dev uses http; production must also set sslRequired to external or all.
 */
async function ensureRealmSecurity(t: string): Promise<void> {
  const cur = (await http('GET', R, t)).data as Json;
  await http('PUT', R, t, {
    ...cur,
    accessTokenLifespan: 900,
    ssoSessionMaxLifespan: 7 * 24 * 3600,
    ssoSessionIdleTimeout: 7 * 24 * 3600,
    // the sign-in screens in the product's look (infra/keycloak/themes/agro360, mounted into the Keycloak container)
    loginTheme: 'agro360',
    // the sign-in screens speak the three committed languages; the theme carries their words (infra/keycloak/themes/agro360/login/messages)
    internationalizationEnabled: true,
    supportedLocales: ['en', 'hi', 'mr'],
    defaultLocale: 'en',
    revokeRefreshToken: true,
    refreshTokenMaxReuse: 0,
    bruteForceProtected: true,
    permanentLockout: false,
    failureFactor: 5,
    maxFailureWaitSeconds: 900,
    waitIncrementSeconds: 900,
    minimumQuickLoginWaitSeconds: 900,
    quickLoginCheckMilliSeconds: 1000,
    maxDeltaTimeSeconds: 900,
    // DEV ONLY: invitation / reset e-mails go to the local Mailpit container (http://localhost:8025). Production configures a real, authenticated SMTP relay.
    smtpServer: { host: 'mailpit', port: '1025', from: 'no-reply@agro360.local', fromDisplayName: 'AGRO 360 AI (dev)' },
  });
  console.log('realm security: access 15m, refresh rotating single-use, session 7d, lockout 5 failures/15m for 15m');
}

async function ensureUserProfile(t: string): Promise<void> {
  const cur = (await http('GET', `${R}/users/profile`, t)).data as Json;
  const attrs: Json[] = cur.attributes ?? [];
  const perms = { view: ['admin', 'user'], edit: ['admin'] };
  let changed = false;
  for (const a of [
    { name: 'tenant_id', multivalued: false },
    { name: 'branch_ids', multivalued: true },
  ]) {
    if (!attrs.find((x) => x.name === a.name)) {
      attrs.push({ name: a.name, displayName: a.name, validations: {}, permissions: perms, multivalued: a.multivalued });
      changed = true;
    }
  }
  if (changed) {
    await http('PUT', `${R}/users/profile`, t, { ...cur, attributes: attrs });
    console.log('user profile: tenant_id, branch_ids declared');
  } else console.log('user profile: ok');
}

async function ensureRoles(t: string): Promise<void> {
  const existing = new Set(((await http('GET', `${R}/roles?max=200`, t)).data as Json[]).map((r) => r.name));
  for (const name of ROLES) if (!existing.has(name)) await http('POST', `${R}/roles`, t, { name, description: `AGRO 360 ${name}` });
  console.log(`roles: ${ROLES.length} ensured`);
}

async function ensureClaimsScope(t: string): Promise<string> {
  const scopes = (await http('GET', `${R}/client-scopes`, t)).data as Json[];
  let scope = scopes.find((s) => s.name === 'agro360-claims');
  if (!scope) {
    const r = await http('POST', `${R}/client-scopes`, t, {
      name: 'agro360-claims',
      protocol: 'openid-connect',
      attributes: { 'include.in.token.scope': 'false', 'display.on.consent.screen': 'false' },
    });
    const id = r.headers.get('location')?.split('/').pop();
    scope = { id, name: 'agro360-claims' };
  }
  const id = scope.id as string;
  const mappers = ((await http('GET', `${R}/client-scopes/${id}/protocol-mappers/models`, t)).data as Json[]).map((m) => m.name);
  const add = async (m: Json): Promise<void> => {
    if (!mappers.includes(m.name)) await http('POST', `${R}/client-scopes/${id}/protocol-mappers/models`, t, { protocol: 'openid-connect', ...m });
  };
  const tok = { 'access.token.claim': 'true', 'id.token.claim': 'true', 'userinfo.token.claim': 'true' };
  await add({
    name: 'tenant-id (tid)',
    protocolMapper: 'oidc-usermodel-attribute-mapper',
    config: { 'user.attribute': 'tenant_id', 'claim.name': 'tid', 'jsonType.label': 'String', ...tok },
  });
  await add({
    name: 'branch-scope',
    protocolMapper: 'oidc-usermodel-attribute-mapper',
    config: { 'user.attribute': 'branch_ids', 'claim.name': 'branch_scope', 'jsonType.label': 'String', multivalued: 'true', ...tok },
  });
  await add({
    name: 'roles (flat)',
    protocolMapper: 'oidc-usermodel-realm-role-mapper',
    config: { 'claim.name': 'roles', 'jsonType.label': 'String', multivalued: 'true', ...tok },
  });
  await add({
    name: 'audience (api)',
    protocolMapper: 'oidc-audience-mapper',
    config: { 'included.client.audience': KC.apiClient, 'access.token.claim': 'true', 'id.token.claim': 'false' },
  });
  console.log('client scope agro360-claims: mappers ensured (tid, branch_scope, roles, aud)');
  return id;
}

async function ensureClient(t: string, scopeId: string, def: Json): Promise<void> {
  const found = (await http('GET', `${R}/clients?clientId=${encodeURIComponent(def.clientId)}`, t)).data as Json[];
  let id = found[0]?.id as string | undefined;
  if (!id) {
    const r = await http('POST', `${R}/clients`, t, def);
    id = r.headers.get('location')?.split('/').pop();
    console.log(`client ${def.clientId}: created`);
  } else {
    await http('PUT', `${R}/clients/${id}`, t, { ...found[0], ...def });
    console.log(`client ${def.clientId}: updated`);
  }
  await http('PUT', `${R}/clients/${id}/default-client-scopes/${scopeId}`, t);
}

async function ensureUsers(t: string): Promise<void> {
  const allRoles = (await http('GET', `${R}/roles?max=200`, t)).data as Json[];
  for (const du of DEV_USERS) {
    const attributes: Json = { ...(du.tenant ? { tenant_id: [du.tenant] } : {}), ...(du.branches.length ? { branch_ids: du.branches } : {}) };
    const found = (await http('GET', `${R}/users?username=${encodeURIComponent(du.username)}&exact=true`, t)).data as Json[];
    let id = found[0]?.id as string | undefined;
    const rep = { username: du.username, email: du.email, firstName: du.first, lastName: du.last, enabled: true, emailVerified: true, attributes };
    if (!id) {
      const r = await http('POST', `${R}/users`, t, rep);
      id = r.headers.get('location')?.split('/').pop();
    } else {
      await http('PUT', `${R}/users/${id}`, t, rep);
    }
    await http('PUT', `${R}/users/${id}/reset-password`, t, { type: 'password', value: DEV_PASSWORD, temporary: false });
    const want = allRoles.filter((r) => du.roles.includes(r.name));
    await http(
      'POST',
      `${R}/users/${id}/role-mappings/realm`,
      t,
      want.map((r) => ({ id: r.id, name: r.name })),
    );
  }
  console.log(`users: ${DEV_USERS.length} ensured (password: ${DEV_PASSWORD})`);
}

/** Production: any development user left by an earlier bootstrap is disabled and its published password is replaced by a random one. */
async function retireDevUsers(t: string): Promise<void> {
  let retired = 0;
  for (const du of DEV_USERS) {
    const found = (await http('GET', `${R}/users?username=${encodeURIComponent(du.username)}&exact=true`, t)).data as Json[];
    const user = found[0];
    if (!user) continue;
    await http('PUT', `${R}/users/${user.id}`, t, { ...user, enabled: false });
    await http('PUT', `${R}/users/${user.id}/reset-password`, t, { type: 'password', value: randomBytes(24).toString('base64url'), temporary: false });
    retired += 1;
  }
  console.log(`development users retired: ${retired}`);
}

// A production realm is not a development one: no password grant, no localhost redirects, and no ready-made users with a published password (APP_ENV=production).
const PRODUCTION = process.env.APP_ENV === 'production';
if (PRODUCTION && !process.env.KC_ADMIN_PASSWORD)
  throw new Error('KC_ADMIN_PASSWORD is required to bootstrap a production realm (the development default is not accepted)');
if (PRODUCTION && !process.env.PUBLIC_URL) throw new Error('PUBLIC_URL is required to bootstrap a production realm (it is the only allowed redirect origin)');

await waitForKeycloak();
const t = await adminToken();
await ensureRealm(t);
await ensureRealmSecurity(t);
await ensureUserProfile(t);
await ensureRoles(t);
const scopeId = await ensureClaimsScope(t);
await ensureClient(t, scopeId, {
  clientId: KC.webClient,
  name: PRODUCTION ? 'AGRO 360 Web' : 'AGRO 360 Web (dev)',
  enabled: true,
  publicClient: true,
  standardFlowEnabled: true,
  directAccessGrantsEnabled: !PRODUCTION, // DEV ONLY: lets scripts/tests obtain tokens with a password; in production the login page and its second factor cannot be bypassed
  redirectUris: [
    ...(PRODUCTION ? [] : ['http://localhost:5173/*', 'http://localhost:4000/*']),
    ...(process.env.PUBLIC_URL ? [`${process.env.PUBLIC_URL}/*`] : []),
  ],
  webOrigins: ['+'],
  protocol: 'openid-connect',
  attributes: { 'pkce.code.challenge.method': 'S256' },
});
await ensureClient(t, scopeId, { clientId: KC.apiClient, name: 'AGRO 360 API', enabled: true, bearerOnly: true, protocol: 'openid-connect' });
if (PRODUCTION) {
  await retireDevUsers(t);
  console.log('production realm: the development users are not created (existing ones are disabled); create the first owner through the franchise invitation');
} else await ensureUsers(t);
console.log('keycloak bootstrap complete');
