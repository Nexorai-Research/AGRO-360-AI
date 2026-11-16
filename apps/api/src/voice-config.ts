// The optional self-hosted speech service (services/voice). It exists only when VOICE_SERVICE_URL is set. The address is checked here, once, at start-up, so a typo or a public address can never turn
// the API into a request forwarder (SSRF): by default only localhost and private-network addresses are accepted, and anything else needs the host named in VOICE_SERVICE_ALLOW_HOSTS. Pure, so it is unit-tested.
import { isIPv4, isIPv6 } from 'node:net';

export interface VoiceConfig {
  /** The service address without a trailing slash (for example http://127.0.0.1:8765). */
  baseUrl: string;
  /** Optional shared secret sent as a bearer token (VOICE_SERVICE_TOKEN); never sent to the browser. */
  token: string | null;
}

/** True for localhost, 127.0.0.0/8, 10/8, 172.16/12, 192.168/16, ::1 and fc00::/7. Link-local (169.254.x.x, the cloud metadata address), 0.0.0.0 and public addresses are not private here. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost') return true;
  if (isIPv4(h)) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (isIPv6(h)) return h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h);
  return false; // a name other than localhost is never trusted by its look; it has to be listed explicitly
}

/** Reads VOICE_SERVICE_URL, VOICE_SERVICE_TOKEN and VOICE_SERVICE_ALLOW_HOSTS. Unset URL = the feature is off (null). A URL that is not allowed stops the start-up with a clear message. */
export function voiceConfigFromEnv(env: Record<string, string | undefined>): VoiceConfig | null {
  const raw = env.VOICE_SERVICE_URL?.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('VOICE_SERVICE_URL is not a valid address');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('VOICE_SERVICE_URL must start with http:// or https://');
  if (u.username || u.password) throw new Error('VOICE_SERVICE_URL must not contain a user name or password (use VOICE_SERVICE_TOKEN)');
  if (u.search || u.hash) throw new Error('VOICE_SERVICE_URL must not contain a query or a fragment');
  const allowed = (env.VOICE_SERVICE_ALLOW_HOSTS ?? '')
    .split(',')
    .map((x) =>
      x
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, ''),
    )
    .filter(Boolean);
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!isPrivateHost(host) && !allowed.includes(host))
    throw new Error('VOICE_SERVICE_URL must point to localhost or a private-network address (or list the host in VOICE_SERVICE_ALLOW_HOSTS)');
  const token = env.VOICE_SERVICE_TOKEN?.trim();
  return { baseUrl: `${u.origin}${u.pathname.replace(/\/+$/, '')}`, token: token ? token : null };
}
