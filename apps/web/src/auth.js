// OIDC authorization-code flow with PKCE (public client; no secret in the browser). Authentication itself is Keycloak's (ADR-A2).
// Tokens live in sessionStorage so a reload keeps the session but closing the tab ends it. The server re-checks every request, so the
// client-side claims below are only used to pick which screens to show, never to authorise anything.
import { config } from './config.js';

const KEY = 'agro360.tokens';
const VERIFIER = 'agro360.pkce';
let tokens = null;
let refreshing = null;

const store = {
  get(k) {
    try {
      return sessionStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      sessionStorage.setItem(k, v);
    } catch {
      /* storage blocked: session lasts until reload */
    }
  },
  del(k) {
    try {
      sessionStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

export function claims(token = tokens?.access_token) {
  if (!token) return null;
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(part))));
  } catch {
    return null;
  }
}

async function tokenRequest(form) {
  const r = await fetch(`${config.issuer}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.clientId, ...form }),
  });
  if (!r.ok) throw new Error('token request refused');
  return r.json();
}

function keep(t) {
  tokens = { ...t, expires_at: Date.now() + (t.expires_in ?? 300) * 1000 };
  store.set(KEY, JSON.stringify(tokens));
}

/** Starts the redirect to the Keycloak login page. `franchiseCode` is only a hint shown to the user; the login name is `<username>@<code>`. */
export async function login({ fresh = false } = {}) {
  const verifier = random();
  const state = random();
  store.set(VERIFIER, JSON.stringify({ verifier, state }));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  if (fresh) q.set('prompt', 'login'); // sensitive action: Keycloak must ask for the password again
  // the sign-in screen opens in the language the person chose in the app (the theme has English, Hindi and Marathi; any other value falls back to English there)
  const ui = document.documentElement.lang;
  if (['en', 'hi', 'mr'].includes(ui)) q.set('ui_locales', ui);
  location.assign(`${config.issuer}/protocol/openid-connect/auth?${q}`);
}

/** Call once at start: completes a login redirect if present, otherwise restores the stored session. Returns true when signed in. */
export async function init() {
  const p = new URLSearchParams(location.search);
  if (p.has('code') && p.has('state')) {
    let saved;
    try {
      saved = JSON.parse(store.get(VERIFIER) ?? 'null');
    } catch {
      saved = null;
    }
    store.del(VERIFIER);
    history.replaceState(null, '', location.pathname);
    if (!saved || saved.state !== p.get('state')) throw new Error('login response did not match this browser session');
    keep(await tokenRequest({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: config.redirectUri, code_verifier: saved.verifier }));
    return true;
  }
  try {
    tokens = JSON.parse(store.get(KEY) ?? 'null');
  } catch {
    tokens = null;
  }
  return Boolean(tokens);
}

/** Returns a valid access token, refreshing (single-flight, because refresh tokens are single-use) when it is about to expire. */
export async function accessToken() {
  if (!tokens) return null;
  if (tokens.expires_at - Date.now() > 20_000) return tokens.access_token;
  refreshing ??= tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })
    .then(keep)
    .catch(() => {
      tokens = null;
      store.del(KEY);
    })
    .finally(() => {
      refreshing = null;
    });
  await refreshing;
  return tokens?.access_token ?? null;
}

export function signedIn() {
  return Boolean(tokens);
}

const NOTICE = 'agro360.signed-out-notice';

/**
 * The franchise was suspended (or terminated): end the session here AND at Keycloak. Without the Keycloak logout "Sign in" comes straight back without
 * asking for a password, so nobody can use another account in this browser. `message` is shown on the sign-in screen after the redirect.
 * Only the first of several refused calls does it (afterwards there is no session left, and a second logout would lose the id token hint).
 */
export function endBlockedSession(message) {
  if (!tokens) return;
  store.set(NOTICE, message);
  logout();
}

/** The message left by endBlockedSession, once. */
export function takeSignOutNotice() {
  const notice = store.get(NOTICE);
  store.del(NOTICE);
  return notice;
}

export function logout() {
  const idToken = tokens?.id_token;
  tokens = null;
  store.del(KEY);
  const q = new URLSearchParams({ client_id: config.clientId, post_logout_redirect_uri: config.redirectUri });
  if (idToken) q.set('id_token_hint', idToken);
  location.assign(`${config.issuer}/protocol/openid-connect/logout?${q}`);
}
