import { createHash } from 'node:crypto';
import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, nextNo, notFound } from './common.ts';

// UC-212 / UC-335 evidence packs. The CALLER gathers the files (licences, registers, GST summaries, recall and trace extracts ...) because they live in other modules; this module freezes them with a
// manifest (name, size, sha256) and a checksum of the manifest, so the pack that was handed to an inspector can be shown again unchanged. Download is a ZIP built here (store method, no compression).

export interface PackView {
  id: string;
  packNo: string;
  scope: Record<string, unknown>;
  manifest: { name: string; bytes: number; sha256: string }[];
  checksum: string;
  createdAt: string;
}
const view = (x: Record<string, unknown>): PackView => ({
  id: x.id as string,
  packNo: x.pack_no as string,
  scope: x.scope as Record<string, unknown>,
  manifest: x.manifest as PackView['manifest'],
  checksum: x.checksum as string,
  createdAt: (x.created_at as Date).toISOString(),
});
const safeName = (n: string): string => n.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);

export async function createEvidencePack(tx: Tx, scope: Record<string, unknown>, files: Readonly<Record<string, string>>, userId?: string): Promise<PackView> {
  const names = Object.keys(files);
  if (!names.length)
    throw new DomainError('VALIDATION_FAILED', 'files: a pack needs at least one file', { errors: [{ field: 'files', message: 'needs at least one file' }] });
  const frozen: Record<string, string> = {};
  const manifest = names
    .map(safeName)
    .map((n, i) => {
      const text = files[names[i]!]!;
      frozen[n] = text;
      return { name: n, bytes: Buffer.byteLength(text, 'utf8'), sha256: createHash('sha256').update(text).digest('hex') };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const checksum = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  const id = uuidv7();
  const no = await nextNo(tx, 'EVIDENCE', 'EVP');
  await tx.query(
    `INSERT INTO compliance.evidence_pack (tenant_id, id, pack_no, scope, files, manifest, checksum, created_by) VALUES (shared.current_tenant(), $1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7)`,
    [id, no, JSON.stringify(scope), JSON.stringify(frozen), JSON.stringify(manifest), checksum, userId ?? null],
  );
  await audit(tx, 'compliance.evidence.create', 'compliance.evidence_pack', id, { packNo: no, files: manifest.length });
  return getPack(tx, id);
}
export async function listPacks(tx: Tx): Promise<PackView[]> {
  const r = await tx.query(`SELECT id::text, pack_no, scope, manifest, checksum, created_at FROM compliance.evidence_pack ORDER BY created_at DESC LIMIT 100`);
  return r.rows.map(view);
}
export async function getPack(tx: Tx, id: string): Promise<PackView> {
  assertId(id, 'evidence pack');
  const r = await tx.query(`SELECT id::text, pack_no, scope, manifest, checksum, created_at FROM compliance.evidence_pack WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('evidence pack');
  return view(r.rows[0]);
}
/** The pack as a ZIP (every download is audited). */
export async function packZip(tx: Tx, id: string): Promise<{ fileName: string; data: Buffer }> {
  assertId(id, 'evidence pack');
  const r = await tx.query(`SELECT pack_no, files, manifest FROM compliance.evidence_pack WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('evidence pack');
  const files = r.rows[0].files as Record<string, string>;
  const manifestText = JSON.stringify(r.rows[0].manifest, null, 2);
  await audit(tx, 'compliance.evidence.download', 'compliance.evidence_pack', id, { packNo: r.rows[0].pack_no });
  return { fileName: `${r.rows[0].pack_no}.zip`, data: buildZip({ ...files, 'MANIFEST.json': manifestText }) };
}

// ---- a tiny ZIP writer (method 0 = stored) -------------------------------------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function buildZip(files: Readonly<Record<string, string | Buffer>>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate()) & 0xffff;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    const nm = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nm.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nm, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nm.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nm);
    offset += local.length + nm.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}
