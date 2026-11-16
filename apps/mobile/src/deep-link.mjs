// Pure helper: turns a link the Android shell received into the address of the web app. voice-link.js on the web side re-sanitises, and the server still refuses command tools for link turns.
// agro360://ask?q=Low%20stock  ->  <base>/?ask=Low+stock        agro360://listen  ->  <base>/?listen=1
// https://<same host>/?ask=..&listen=1 -> only ask/listen kept. Anything else -> null.
export const MAX_ASK_CHARS = 300;
const unsafe = (c) => c < 32 || c === 127 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
const clean = (s) =>
  [...String(s ?? '').normalize('NFKC')]
    .map((ch) => (unsafe(ch.codePointAt(0)) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ASK_CHARS);

/** @param {string} link received URL  @param {string} base web app origin, e.g. https://app.example  @returns {string|null} */
export function mapDeepLink(link, base) {
  let u;
  let b;
  try {
    u = new URL(String(link));
    b = new URL(base);
  } catch {
    return null;
  }
  let ask = '';
  let listen;
  if (u.protocol === 'agro360:') {
    const action = (u.hostname || u.pathname.replace(/^\/+/, '')).toLowerCase();
    if (action === 'ask') {
      ask = clean(u.searchParams.get('q') ?? u.searchParams.get('ask'));
      listen = u.searchParams.get('listen') === '1';
    } else if (action === 'listen') listen = true;
    else return null;
  } else if (u.protocol === 'https:' && u.origin === b.origin) {
    ask = clean(u.searchParams.get('ask'));
    listen = u.searchParams.get('listen') === '1';
  } else return null;
  if (!ask && !listen) return null;
  const out = new URL('/', b.origin);
  if (ask) out.searchParams.set('ask', ask);
  if (listen) out.searchParams.set('listen', '1');
  return out.toString();
}
