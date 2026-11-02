// Shared helpers for the live end-to-end checks. They talk to the REAL stack over HTTP (Keycloak, API, worker, Mailpit, PostgreSQL behind them) using the dev users
// created by `npm run env:keycloak` / `env:seed` / `env:directory`. The scripts are DESTRUCTIVE (they lock accounts, create and deactivate users, suspend a franchise,
// change a security policy), so they refuse any target that is not on this machine unless E2E_ALLOW_REMOTE=1 is set on purpose.
export const KC = process.env.E2E_KEYCLOAK_URL ?? 'http://localhost:8081';
export const API = process.env.E2E_API_URL ?? 'http://localhost:4000/api/v1';
export const MAIL = process.env.E2E_MAIL_URL ?? 'http://localhost:8025/api/v1';
export const REALM = 'agro360';
export const DEV_PASSWORD = 'Agro360#dev';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
for (const [name, url] of [
  ['E2E_KEYCLOAK_URL', KC],
  ['E2E_API_URL', API],
  ['E2E_MAIL_URL', MAIL],
])
  if (!LOCAL_HOSTS.has(new URL(url).hostname) && process.env.E2E_ALLOW_REMOTE !== '1')
    throw new Error(
      `${name}=${url} is not a local address; these scripts change data and must not run against a shared environment (set E2E_ALLOW_REMOTE=1 to override)`,
    );

/** Every request gives up after this long, so a hung service fails the check instead of blocking the job until its timeout. */
const TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS ?? 15_000);
const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

let fails = 0;
let passes = 0;
/** One assertion. Prints `PASS name` / `FAIL name` so the runner and the CI report can list each check. */
export function ck(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : `  ${detail}`}`);
  if (ok) passes++;
  else fails++;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Polls `fn` once a second until it returns a truthy value (errors count as "not yet"); returns that value, or null after `seconds`. */
export async function until(fn, seconds = 20) {
  for (let i = 0; i < seconds; i++) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* keep waiting */
    }
    await sleep(1000);
  }
  return null;
}

const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o), signal: timeout() });
const readJson = async (r) => {
  const t = await r.text();
  try {
    return t ? JSON.parse(t) : null;
  } catch {
    return t;
  }
};

/** Password-grant login (dev only; the realm enables direct grants for the dev client). Returns { status, ...tokenResponse } - also for a refused login. */
export async function login(username, password = DEV_PASSWORD) {
  const r = await fetch(
    `${KC}/realms/${REALM}/protocol/openid-connect/token`,
    form({ grant_type: 'password', client_id: 'agro360-web', username, password, scope: 'openid' }),
  );
  return { status: r.status, ...(await readJson(r)) };
}
/** Like login, but a refused login throws a clear error instead of leaving an undefined token to fail later as "Bearer undefined". */
export async function mustLogin(username, password = DEV_PASSWORD) {
  const t = await login(username, password);
  if (!t.access_token) throw new Error(`login failed for ${username}: ${t.error_description ?? t.error ?? `HTTP ${t.status}`}`);
  return t;
}
export async function refresh(refreshToken) {
  const r = await fetch(
    `${KC}/realms/${REALM}/protocol/openid-connect/token`,
    form({ grant_type: 'refresh_token', client_id: 'agro360-web', refresh_token: refreshToken }),
  );
  return { status: r.status, ...(await readJson(r)) };
}
export async function keycloakAdmin() {
  const r = await fetch(
    `${KC}/realms/master/protocol/openid-connect/token`,
    form({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: 'admin' }),
  );
  const t = await readJson(r);
  if (!t?.access_token) throw new Error('could not obtain a Keycloak admin token');
  return { Authorization: `Bearer ${t.access_token}` };
}

/** API call with a bearer token; mutations get a fresh Idempotency-Key. Returns { s: status, j: json, headers }. */
export async function api(token, method, path, body, extra = {}) {
  const h = { Authorization: `Bearer ${token}`, ...extra };
  if (method !== 'GET') h['Idempotency-Key'] = crypto.randomUUID();
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await fetch(API + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: timeout() });
  return { s: r.status, j: await readJson(r), headers: r.headers };
}
export const get = async (url, headers = {}) => {
  const r = await fetch(url, { headers, signal: timeout() });
  return { s: r.status, j: await readJson(r) };
};

export function finish(title) {
  console.log(fails === 0 ? `\n${title} OK (${passes} checks)` : `\n${title}: ${fails} FAILED of ${passes + fails}`);
  process.exit(fails === 0 ? 0 : 1);
}
