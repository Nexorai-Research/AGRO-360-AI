// Siri / Google Assistant / shortcut entry (no native app needed). A phone shortcut ("Hey Siri, ask Agro" built once in the iOS Shortcuts app with "Dictate Text" then "Open URL", or a Google
// Assistant routine, or the installed app's icon shortcuts) opens the app with `?ask=<what was said>` and/or `?listen=1`. This file turns that address into a request for the assistant.
// The address is NOT the person: anyone can send a link. So (1) the text is sanitised and short, (2) it is remembered for a few minutes only and used once (sign-in may happen in between),
// (3) a command that changes data is never sent from a link: the text is only placed in the box and the person presses Send, and (4) the server is told the turn came from a link and then
// refuses to let the model propose a command tool for it (assistant-harden.ts). Pure apart from the store and location objects passed in, so it is unit-tested.

const KEY = 'agro360.voice.link';
const TTL_MS = 5 * 60_000;
export const MAX_ASK_CHARS = 300;
/** Intents (from assistant-nlu.js) that change data or the session: never auto-sent from a link. */
export const COMMAND_INTENTS = new Set(['add_customer', 'receive_payment', 'logout', 'confirm', 'cancel']);

// Control characters and bidirectional overrides are replaced by spaces (by code point, so no invisible character sits in this source file); line breaks become spaces.
const unsafe = (c) => c < 32 || c === 127 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
const clean = (s) =>
  [...String(s ?? '').normalize('NFKC')]
    .map((ch) => (unsafe(ch.codePointAt(0)) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ASK_CHARS);

/** `{ ask, listen }` from a query string, or null when it asks for nothing. */
export function parseLink(search) {
  let p;
  try {
    p = new URLSearchParams(search);
  } catch {
    return null;
  }
  const ask = clean(p.get('ask'));
  const listen = p.get('listen') === '1';
  if (!ask && !listen) return null;
  return { ask, listen };
}

/** Reads the link from the address, keeps it for the assistant, and removes it from the address bar (so a reload or a shared screenshot does not repeat it). */
export function captureLink(loc, store, history, now = Date.now()) {
  const link = parseLink(loc.search);
  if (!link) return null;
  try {
    store.setItem(KEY, JSON.stringify({ ...link, at: now }));
  } catch {
    /* storage blocked: the link is lost, nothing breaks */
  }
  try {
    const p = new URLSearchParams(loc.search);
    for (const k of ['ask', 'listen', 'source']) p.delete(k);
    const rest = p.toString();
    history.replaceState(null, '', loc.pathname + (rest ? `?${rest}` : '') + (loc.hash ?? ''));
  } catch {
    /* ignore */
  }
  return link;
}

/** The waiting link, once: it is removed as it is read, and an old one (sign-in took too long) is dropped. */
export function takeLink(store, now = Date.now()) {
  let raw;
  try {
    raw = store.getItem(KEY);
    store.removeItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (typeof v?.at !== 'number' || now - v.at > TTL_MS || v.at > now + 1000) return null;
    const ask = clean(v.ask);
    const listen = v.listen === true;
    return ask || listen ? { ask, listen } : null;
  } catch {
    return null;
  }
}

/** Whether the text may be sent at once: only when it is not a command that changes data or the session. */
export const autoSendOk = (intent) => !COMMAND_INTENTS.has(intent);
