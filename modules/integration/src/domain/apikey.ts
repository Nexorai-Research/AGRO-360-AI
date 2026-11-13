// API keys for the public API (UC-272). Pure functions: make a key, read one, check it. The key is shown once; only its SHA-256 is stored.
// Format: agk_<tenant id without dashes>_<8 char prefix>_<32 char secret>. The tenant id inside the key lets the server open the right franchise before it looks the key up
// (the lookup runs under row-level security), and the prefix is what the owner sees in the list.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const SCOPES = ['catalogue.read', 'stock.read', 'sales.read'] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_TITLES: Record<Scope, string> = {
  'catalogue.read': 'Read products (no costs)',
  'stock.read': 'Read stock levels',
  'sales.read': 'Read invoices (no customer names)',
};
export const isScope = (s: unknown): s is Scope => typeof s === 'string' && (SCOPES as readonly string[]).includes(s);

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; // no look-alike characters
const pick = (n: number): string => {
  const b = randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHABET[b[i]! % ALPHABET.length];
  return s;
};

export interface NewKey {
  /** The whole key, shown once. */
  key: string;
  prefix: string;
  hash: string;
}
export const hashKey = (key: string): string => createHash('sha256').update(key).digest('hex');
export function makeKey(tenantId: string): NewKey {
  const prefix = pick(8);
  const key = `agk_${tenantId.replace(/-/g, '')}_${prefix}_${pick(32)}`;
  return { key, prefix, hash: hashKey(key) };
}

const KEY_RE = /^agk_([0-9a-f]{32})_([A-Za-z0-9]{8})_([A-Za-z0-9]{32})$/;
export interface ParsedKey {
  tenantId: string;
  prefix: string;
}
/** Reads the parts of a presented key without trusting it; null when the shape is wrong. */
export function parseKey(key: string): ParsedKey | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  const h = m[1]!;
  return { tenantId: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`, prefix: m[2]! };
}
export function hashMatches(storedHex: string, key: string): boolean {
  const a = Buffer.from(storedHex, 'hex');
  const b = Buffer.from(hashKey(key), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface KeyState {
  status: 'ACTIVE' | 'REVOKED';
  expiresAt: Date | null;
  scopes: readonly string[];
}
export type KeyVerdict = { ok: true } | { ok: false; code: 'KEY_REVOKED' | 'KEY_EXPIRED' | 'SCOPE_MISSING' };
export function checkKey(k: KeyState, scope: Scope, now: Date): KeyVerdict {
  if (k.status !== 'ACTIVE') return { ok: false, code: 'KEY_REVOKED' };
  if (k.expiresAt && k.expiresAt.getTime() <= now.getTime()) return { ok: false, code: 'KEY_EXPIRED' };
  if (!k.scopes.includes(scope)) return { ok: false, code: 'SCOPE_MISSING' };
  return { ok: true };
}

// ---- IP allowlist -----------------------------------------------------------------------------------------------------------------------------------------------
const v4 = (a: string): number | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return null;
  const p = m.slice(1).map(Number) as [number, number, number, number];
  return p.some((x) => x > 255) ? null : ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
};
/** An entry is an IPv4 address, an IPv4 range such as 203.0.113.0/24, or an exact IPv6 address. */
export function validAllowEntry(e: string): boolean {
  const [addr, bits, ...rest] = e.split('/');
  if (rest.length || !addr) return false;
  if (v4(addr) !== null) return bits === undefined || (/^\d{1,2}$/.test(bits) && Number(bits) <= 32);
  return bits === undefined && /^[0-9a-fA-F:]+$/.test(addr) && addr.includes(':') && addr.length <= 39;
}
/** Is `ip` (as the server sees it, an IPv4-mapped IPv6 form is unwrapped) inside one of the entries? An empty or missing list allows every address. */
export function ipAllowed(ip: string | undefined, list: readonly string[] | null | undefined): boolean {
  if (!list || list.length === 0) return true;
  if (!ip) return false;
  const addr = ip.replace(/^::ffff:/i, '');
  const n = v4(addr);
  return list.some((e) => {
    const [base, bits] = e.split('/') as [string, string | undefined];
    if (n === null) return base.toLowerCase() === addr.toLowerCase();
    const b = v4(base);
    if (b === null) return false;
    const width = bits === undefined ? 32 : Number(bits);
    if (width === 0) return true;
    const mask = width === 32 ? 0xffffffff : (0xffffffff << (32 - width)) >>> 0;
    return (n & mask) >>> 0 === (b & mask) >>> 0;
  });
}
