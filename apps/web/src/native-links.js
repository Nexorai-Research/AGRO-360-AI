// Android/iOS shell (Capacitor) only: receives the links the system hands to the app (App plugin `appUrlOpen`) and routes them.
//   <scheme>://callback?code=..&state=..  -> finishes the Keycloak sign-in that was started in the system browser (auth.js), then reloads into the signed-in app.
//   agro360://ask?q=..  /  agro360://listen -> the same capture contract as a phone-assistant shortcut (voice-link.js); mapping mirrors apps/mobile/src/deep-link.mjs.
// A link is not the person: text is sanitised, kept for minutes, and a command that changes data is never sent from it (assistant.js uses autoSendOk).
import { completeNativeLogin, isNative } from './auth.js';
import { captureLink, MAX_ASK_CHARS } from './voice-link.js';

const unsafe = (c) => c < 32 || c === 127 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
const clean = (s) =>
  [...String(s ?? '').normalize('NFKC')]
    .map((ch) => (unsafe(ch.codePointAt(0)) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ASK_CHARS);

/** `agro360://ask?q=..` / `agro360://listen` -> a query string for captureLink, or null for anything else. */
export function linkToSearch(link) {
  let u;
  try {
    u = new URL(String(link));
  } catch {
    return null;
  }
  if (u.protocol !== 'agro360:') return null;
  const action = (u.hostname || u.pathname.replace(/^\/+/, '')).toLowerCase();
  let ask = '';
  let listen;
  if (action === 'ask') {
    ask = clean(u.searchParams.get('q') ?? u.searchParams.get('ask'));
    listen = u.searchParams.get('listen') === '1';
  } else if (action === 'listen') listen = true;
  else return null;
  if (!ask && !listen) return null;
  const out = new URLSearchParams();
  if (ask) out.set('ask', ask);
  if (listen) out.set('listen', '1');
  return `?${out}`;
}

/** Handles one received URL. Returns 'login' | 'link' | 'ignored'. Injectable for tests. */
export async function handleUrl(url, env = {}) {
  const { win = globalThis.window, store = globalThis.sessionStorage, complete = completeNativeLogin } = env;
  if (await complete(url)) {
    win.location.reload();
    return 'login';
  }
  const search = linkToSearch(url);
  if (!search) return 'ignored';
  if (!captureLink({ search, pathname: '/', hash: '' }, store, { replaceState() {} })) return 'ignored';
  win.dispatchEvent(new win.Event('agro360:voice-link'));
  return 'link';
}

/** Call once at start. Does nothing in a plain browser. */
export function initNativeLinks(env = {}) {
  const { win = globalThis.window, native = isNative() } = env;
  if (!native) return false;
  const app = win.Capacitor?.Plugins?.App;
  if (!app?.addListener) return false;
  const run = (url) =>
    handleUrl(url, env).catch((e) => {
      win.dispatchEvent(new win.CustomEvent('agro360:native-login-failed', { detail: String(e?.message ?? e) }));
    });
  app.addListener('appUrlOpen', (e) => run(e?.url));
  app.getLaunchUrl?.().then(
    (r) => r?.url && run(r.url),
    () => {},
  );
  return true;
}
