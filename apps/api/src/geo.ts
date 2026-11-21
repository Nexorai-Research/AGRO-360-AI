// Where an IP address is, as a short place name ("Pune, Maharashtra, India") for the account sessions list and the security events list.
//
// A private or local address is answered here (it has no place on a map). Any other address needs a lookup service, and sending a person's IP to a third party is a choice the
// operator makes, so it is OFF until GEO_LOOKUP_URL is set to a URL with {ip} in it, for example https://ipwho.is/{ip} or http://ip-api.com/json/{ip}. Answers are kept for a day
// (a person's place rarely changes during one) and a slow or failing service never delays or breaks a page: the place is simply left out.

const DAY = 24 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; place: string | null }>();

const PRIVATE = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // carrier-grade NAT
];
export function isPrivateIp(raw: string): boolean {
  const ip = raw.replace(/^::ffff:/i, '').toLowerCase();
  if (ip === '::1' || ip === '::' || ip.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(ip)) return true;
  return PRIVATE.some((re) => re.test(ip));
}

interface Reply {
  success?: boolean;
  status?: string;
  city?: string;
  region?: string;
  regionName?: string;
  country?: string;
  country_name?: string;
}

/** The place for an address, or null when it cannot be told (no service set up, the service did not answer, or it did not know). */
export async function locateIp(ip: string | null | undefined, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!ip) return null;
  if (isPrivateIp(ip)) return 'This computer or local network';
  const template = process.env.GEO_LOOKUP_URL;
  if (!template?.includes('{ip}')) return null;
  const clean = ip.replace(/^::ffff:/i, '');
  const hit = cache.get(clean);
  if (hit && Date.now() - hit.at < DAY) return hit.place;
  let place: string | null = null;
  try {
    const res = await fetcher(template.replace('{ip}', encodeURIComponent(clean)), {
      signal: AbortSignal.timeout(1500),
      headers: { accept: 'application/json' },
    });
    if (res.ok) {
      const j = (await res.json()) as Reply;
      if (j.success !== false && j.status !== 'fail') {
        const parts = [j.city, j.regionName ?? j.region, j.country_name ?? j.country].filter((x): x is string => typeof x === 'string' && x.trim() !== '');
        place = [...new Set(parts)].join(', ') || null;
      }
    }
  } catch {
    place = null;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(clean, { at: Date.now(), place });
  return place;
}

/** Adds `location` to each item that has an `ip`, asking about each distinct address once. */
export async function withLocations<T extends { ip: string | null }>(items: T[], fetcher?: typeof fetch): Promise<(T & { location: string | null })[]> {
  const places = new Map<string, string | null>();
  for (const ip of new Set(items.map((i) => i.ip).filter((x): x is string => !!x))) places.set(ip, await locateIp(ip, fetcher));
  return items.map((i) => ({ ...i, location: i.ip ? (places.get(i.ip) ?? null) : null }));
}
