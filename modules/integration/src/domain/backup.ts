// Backups (UC-276, UC-401, UC-402). Pure: the encrypted container, the manifest comparison and the RTO/RPO verdict.
// The backup file is NDJSON ("one JSON object per line"): a header line, then for every table a table line followed by its rows, then a trailer with the counts. It is gzip-compressed and then
// encrypted with AES-256-GCM using a key derived from the server secret and the franchise id (so a copy taken from one franchise cannot be opened with another's key).
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

export const BACKUP_FORMAT = 'agro360-tenant-backup-1';
const MAGIC = Buffer.from('A360BK1\n');

export const keyFor = (serverSecret: string, tenantId: string): Buffer => createHmac('sha256', serverSecret).update(`backup:${tenantId}`).digest();
export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** MAGIC | 12-byte nonce | 16-byte tag | ciphertext. */
export function seal(plain: Buffer, key: Buffer): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([c.update(gzipSync(plain)), c.final()]);
  return Buffer.concat([MAGIC, nonce, c.getAuthTag(), body]);
}
export function open(sealed: Buffer, key: Buffer): Buffer {
  if (sealed.length < MAGIC.length + 28 || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('not a backup file');
  const nonce = sealed.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = sealed.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const d = createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(tag);
  return gunzipSync(Buffer.concat([d.update(sealed.subarray(MAGIC.length + 28)), d.final()]));
}

export type Manifest = Record<string, number>;

/** Reads a decrypted backup and returns the row count it really holds per table, plus whether the header and trailer are in order. */
export function readCounts(plain: Buffer): { tenantId: string | null; counts: Manifest; trailer: Manifest | null; wellFormed: boolean } {
  const counts: Manifest = {};
  let header: { format?: string; tenantId?: string } | null = null;
  let trailer: Manifest | null = null;
  let current: string | null = null;
  let wellFormed = true;
  for (const line of plain.toString('utf8').split('\n')) {
    if (line === '') continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      wellFormed = false;
      continue;
    }
    if (o.$header) header = o.$header as { format?: string; tenantId?: string };
    else if (typeof o.$table === 'string') {
      current = o.$table;
      counts[current] = counts[current] ?? 0;
    } else if (o.$trailer) trailer = o.$trailer as Manifest;
    else if (current) counts[current] = (counts[current] ?? 0) + 1;
    else wellFormed = false;
  }
  if (!header || header.format !== BACKUP_FORMAT || !trailer) wellFormed = false;
  return { tenantId: header?.tenantId ?? null, counts, trailer, wellFormed };
}

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}
/** Tables whose live count differs from the backup. Rows added after the backup are normal: this is information about drift, not a failure. */
export function drift(backup: Manifest, live: Manifest): { table: string; backup: number; live: number }[] {
  const out: { table: string; backup: number; live: number }[] = [];
  for (const t of new Set([...Object.keys(backup), ...Object.keys(live)])) {
    const b = backup[t] ?? 0;
    const l = live[t] ?? 0;
    if (b !== l) out.push({ table: t, backup: b, live: l });
  }
  return out.sort((a, b) => a.table.localeCompare(b.table));
}
export function equalManifests(a: Manifest, b: Manifest): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** A DR exercise passes when the time to be back and the data lost are both inside the targets. */
export function drPassed(i: { rtoTarget: number; rpoTarget: number; rtoActual: number; rpoActual: number }): boolean {
  return i.rtoActual <= i.rtoTarget && i.rpoActual <= i.rpoTarget;
}
