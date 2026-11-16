// OIDC authorization-code flow with PKCE (public client; no secret in the browser). Authentication itself is Keycloak's (ADR-A2).
// Tokens live in sessionStorage so a reload keeps the session but closing the tab ends it. The server re-checks every request, so the
// client-side claims below are only used to pick which screens to show, never to authorise anything.
import { config } from './config.js';

const KEY = 'agro360.tokens';
const VERIFIER = 'agro360.pkce';
let tokens = null;
let refreshing = null;

/** True only inside the Capacitor native shell. Looked up at call time with no dependency on Capacitor, so a plain browser is never affected. */
export function isNative() {
  try {
    return globalThis.Capacitor?.isNativePlatform?.() === true;
  } catch {
    return false;
  }
}
const NATIVE_REDIRECT = 'com.medhavya.agro360://callback';
const nativeRedirect = () => config.nativeRedirectUri ?? NATIVE_REDIRECT;
// The PKCE verifier and state: sessionStorage in a browser (as always); localStorage in the native shell, because Android may kill the web view while the system browser is in front.
const pkceStore = () => (isNative() ? globalThis.localStorage : globalThis.sessionStorage);
const pkce = {
  get: (k) => {
    try {
      return pkceStore().getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      pkceStore().setItem(k, v);
    } catch {
      /* storage blocked */
    }
  },
  del: (k) => {
    try {
      pkceStore().removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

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
  const native = isNative();
  pkce.set(VERIFIER, JSON.stringify({ verifier, state }));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: native ? nativeRedirect() : config.redirectUri,
    response_type: 'code',
    scope: 'openid',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  if (fresh) q.set('prompt', 'login'); // sensitive action: Keycloak must ask for the password again
  const url = `${config.issuer}/protocol/openid-connect/auth?${q}`;
  if (native) {
    const browser = globalThis.Capacitor?.Plugins?.Browser;
    if (browser?.open) {
      await browser.open({ url }); // system browser (Keycloak refuses embedded web views); the result arrives through completeNativeLogin
      return;
    }
  }
  location.assign(url);
}

/** Native shell only: finishes a login when the system browser hands back `<scheme>://callback?code=..&state=..`. Same state and PKCE checks as init(). Returns true when signed in, false when the URL is not the login callback. */
export async function completeNativeLogin(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  const expected = new URL(nativeRedirect());
  if (u.protocol !== expected.protocol || (u.hostname || u.pathname.replace(/^\/+/, '')) !== (expected.hostname || expected.pathname.replace(/^\/+/, '')))
    return false;
  let saved;
  try {
    saved = JSON.parse(pkce.get(VERIFIER) ?? 'null');
  } catch {
    saved = null;
  }
  pkce.del(VERIFIER);
  try {
    await globalThis.Capacitor?.Plugins?.Browser?.close?.();
  } catch {
    /* already closed */
  }
  const code = u.searchParams.get('code');
  if (!code || !u.searchParams.has('state')) throw new Error('login was not completed');
  if (!saved || saved.state !== u.searchParams.get('state')) throw new Error('login response did not match this device session');
  keep(await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: nativeRedirect(), code_verifier: saved.verifier }));
  return true;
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

export function logout() {
  const idToken = tokens?.id_token;
  tokens = null;
  store.del(KEY);
  const q = new URLSearchParams({ client_id: config.clientId, post_logout_redirect_uri: config.redirectUri });
  if (idToken) q.set('id_token_hint', idToken);
  location.assign(`${config.issuer}/protocol/openid-connect/logout?${q}`);
}
