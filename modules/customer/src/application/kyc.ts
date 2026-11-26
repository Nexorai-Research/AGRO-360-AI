import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { KYC_TYPES, parseKyc } from '../domain/crm.ts';
import { maskIdentifier } from '../domain/agri.ts';
import { assertId, audit, notFound } from './common.ts';
import { getCustomer } from './customers.ts';

// UC-146 customer KYC documents. The file is encrypted (AES-256-GCM) before it reaches the database, with a key that lives outside it; only a masked identifier is stored; every list,
// view, download, upload and refused attempt is written to an access log the owner can read. Without a key the feature answers 503 instead of storing a plain file.

export interface KycCipher {
  encrypt(plain: Uint8Array): Buffer;
  decrypt(blob: Buffer): Buffer;
}
/** `key` is 32 bytes, base64. The stored blob is iv(12) | tag(16) | ciphertext. */
export function aesGcmCipher(keyBase64: string): KycCipher {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('the KYC encryption key must be 32 bytes (base64)');
  return {
    encrypt(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(plain), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    decrypt(blob) {
      const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
      d.setAuthTag(blob.subarray(12, 28));
      return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
    },
  };
}
export const kycNotConfigured = (): DomainError =>
  new DomainError('KYC_NOT_CONFIGURED', 'Unable to upload or open the KYC document at the moment. Please try again later or contact your administrator.');

export interface KycView {
  id: string;
  customerId: string;
  docType: string;
  numberMasked: string | null;
  expiresOn: string | null;
  expired: boolean;
  filename: string;
  contentType: string;
  sizeBytes: number;
  status: string;
  uploadedAt: string;
}
const COLS = `id, customer_id, doc_type, number_masked, to_char(expires_on,'YYYY-MM-DD') AS expires_on, (expires_on IS NOT NULL AND expires_on < (now() AT TIME ZONE 'Asia/Kolkata')::date) AS expired,
  filename, content_type, size_bytes, status, uploaded_at`;
const view = (r: Record<string, unknown>): KycView => ({
  id: r.id as string,
  customerId: r.customer_id as string,
  docType: r.doc_type as string,
  numberMasked: r.number_masked as string | null,
  expiresOn: r.expires_on as string | null,
  expired: r.expired as boolean,
  filename: r.filename as string,
  contentType: r.content_type as string,
  sizeBytes: r.size_bytes as number,
  status: r.status as string,
  uploadedAt: new Date(r.uploaded_at as string).toISOString(),
});
export async function logKycAccess(
  tx: Tx,
  customerId: string,
  documentId: string | null,
  action: 'LIST' | 'VIEW' | 'DOWNLOAD' | 'UPLOAD' | 'DENIED' | 'REMOVE' | 'UPDATE',
): Promise<void> {
  await tx.query(
    `INSERT INTO customer.kyc_access_log (tenant_id, id, customer_id, document_id, actor_id, action) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5)`,
    [uuidv7(), customerId, documentId, tx.ctx.actorId, action],
  );
}
export async function uploadKyc(tx: Tx, customerId: string, body: unknown, cipher: KycCipher | null): Promise<KycView> {
  if (!cipher) throw kycNotConfigured();
  const i = parseKyc(body, maskIdentifier);
  await getCustomer(tx, customerId);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.kyc_document (tenant_id, id, customer_id, doc_type, number_masked, expires_on, filename, content_type, size_bytes, sha256, content_enc, uploaded_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11)`,
    [
      id,
      customerId,
      i.docType,
      i.numberMasked,
      i.expiresOn,
      i.filename,
      i.contentType,
      i.bytes.length,
      createHash('sha256').update(i.bytes).digest('hex'),
      cipher.encrypt(i.bytes),
      tx.ctx.actorId,
    ],
  );
  await logKycAccess(tx, customerId, id, 'UPLOAD');
  await audit(tx, 'customer.kyc.upload', 'customer.kyc_document', id, { customerId, docType: i.docType });
  return (await listKyc(tx, customerId, false)).find((d) => d.id === id)!;
}
export async function listKyc(tx: Tx, customerId: string, log = true): Promise<KycView[]> {
  await getCustomer(tx, customerId);
  const r = await tx.query(`SELECT ${COLS} FROM customer.kyc_document WHERE customer_id = $1 AND status = 'ACTIVE' ORDER BY uploaded_at DESC, id DESC`, [
    customerId,
  ]);
  if (log) await logKycAccess(tx, customerId, null, 'LIST');
  return r.rows.map(view);
}
/** Decrypts and returns the file; the access is logged first, inside the same transaction, so a download without a log row cannot happen. */
export async function downloadKyc(
  tx: Tx,
  customerId: string,
  id: string,
  cipher: KycCipher | null,
): Promise<{ filename: string; contentType: string; contentBase64: string }> {
  if (!cipher) throw kycNotConfigured();
  assertId(id, 'document');
  const r = (
    await tx.query(`SELECT filename, content_type, content_enc FROM customer.kyc_document WHERE id = $1 AND customer_id = $2 AND status = 'ACTIVE'`, [
      id,
      customerId,
    ])
  ).rows[0];
  if (!r) throw notFound('document');
  await logKycAccess(tx, customerId, id, 'DOWNLOAD');
  return { filename: r.filename, contentType: r.content_type, contentBase64: cipher.decrypt(r.content_enc as Buffer).toString('base64') };
}
export async function removeKyc(tx: Tx, customerId: string, id: string): Promise<void> {
  assertId(id, 'document');
  const r = await tx.query(
    `UPDATE customer.kyc_document SET status = 'REMOVED', content_enc = ''::bytea WHERE id = $1 AND customer_id = $2 AND status = 'ACTIVE' RETURNING id`,
    [id, customerId],
  );
  if (!r.rows[0]) throw notFound('document');
  await logKycAccess(tx, customerId, id, 'REMOVE');
  await audit(tx, 'customer.kyc.remove', 'customer.kyc_document', id, { customerId });
}
/** Changes what is written about a stored document (its type, number and expiry date); the file itself is never touched. Any expiry date is accepted, past or future. */
export async function updateKyc(tx: Tx, customerId: string, id: string, body: unknown): Promise<KycView> {
  assertId(id, 'document');
  const r = new Reader(body, ['docType', 'number', 'expiresOn']);
  const docType = r.oneOf('docType', KYC_TYPES);
  const number = r.str('number', { min: 1, max: 40, nullable: true });
  const expiresOn = r.date('expiresOn', { nullable: true });
  r.done();
  const cur = await tx.query(
    `SELECT doc_type, number_masked, to_char(expires_on,'YYYY-MM-DD') AS expires_on FROM customer.kyc_document WHERE id = $1 AND customer_id = $2 AND status = 'ACTIVE'`,
    [id, customerId],
  );
  if (!cur.rows[0]) throw notFound('document');
  const row = cur.rows[0] as { doc_type: string; number_masked: string | null; expires_on: string | null };
  await tx.query(`UPDATE customer.kyc_document SET doc_type = $2, number_masked = $3, expires_on = $4::date WHERE id = $1`, [
    id,
    docType ?? row.doc_type,
    number === undefined ? row.number_masked : number === null ? null : maskIdentifier(number),
    expiresOn === undefined ? row.expires_on : expiresOn,
  ]);
  await logKycAccess(tx, customerId, id, 'UPDATE');
  await audit(tx, 'customer.kyc.update', 'customer.kyc_document', id, { customerId, fields: Object.keys(r.body).filter((k) => k !== 'expectedVersion') });
  return (await listKyc(tx, customerId, false)).find((d) => d.id === id)!;
}
export interface KycAccessView {
  id: string;
  documentId: string | null;
  actorId: string | null;
  action: string;
  at: string;
}
/** The access log, newest first (UC-146 acceptance: visible to the owner). */
export async function kycAccessLog(tx: Tx, customerId: string, limit = 200): Promise<KycAccessView[]> {
  await getCustomer(tx, customerId);
  const r = await tx.query(
    `SELECT id, document_id, actor_id, action, at FROM customer.kyc_access_log WHERE customer_id = $1 ORDER BY at DESC, id DESC LIMIT $2`,
    [customerId, Math.min(Math.max(limit, 1), 500)],
  );
  return r.rows.map((x) => ({ id: x.id, documentId: x.document_id, actorId: x.actor_id, action: x.action, at: new Date(x.at).toISOString() }));
}
export { KYC_TYPES };
