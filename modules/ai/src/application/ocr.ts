// M15 UC-266 / UC-G09 / UC-G10: the stored OCR suggestions. Persists in schema `ai` only; the vision service is a port (VisionProvider in the domain file) and the other modules (M03 document
// library, M06 bills) are reached by the API layer. Nothing here creates anything outside `ai.ocr_document`.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import type { Extracted, OcrKind, Validation } from '../domain/ocr.ts';
import { OCR_KINDS, RETENTION_YEARS } from '../domain/ocr.ts';

export interface OcrDocumentView {
  id: string;
  kind: OcrKind;
  status: 'REVIEW' | 'CONFIRMED' | 'REJECTED';
  branchId: string;
  filename: string;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
  orgDocumentId: string | null;
  retainUntil: string;
  provider: string;
  extracted: Extracted;
  validation: Validation;
  suggestion: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  version: number;
  createdAt: string;
  decidedAt: string | null;
}
const COLS = `id, kind, status, branch_id, filename, media_type, size_bytes, sha256, org_document_id, to_char(retain_until,'YYYY-MM-DD') AS retain_until, provider, extracted, validation,
  suggestion, result, version, created_at, decided_at`;
const view = (x: Record<string, any>): OcrDocumentView => ({
  id: x.id,
  kind: x.kind,
  status: x.status,
  branchId: x.branch_id,
  filename: x.filename,
  mediaType: x.media_type,
  sizeBytes: x.size_bytes,
  sha256: x.sha256,
  orgDocumentId: x.org_document_id,
  retainUntil: x.retain_until,
  provider: x.provider,
  extracted: x.extracted,
  validation: x.validation,
  suggestion: x.suggestion,
  result: x.result,
  version: x.version,
  createdAt: x.created_at.toISOString(),
  decidedAt: x.decided_at ? x.decided_at.toISOString() : null,
});
const scopeArg = (scope?: readonly string[]): string[] | null => (scope && scope.length ? [...scope] : null);
const notFound = (): DomainError => new DomainError('NOT_FOUND', 'document not found');

export async function getOcrDocument(tx: Tx, id: string, scope?: readonly string[]): Promise<OcrDocumentView> {
  if (!UUID_RE.test(id)) throw notFound();
  const r = await tx.query(`SELECT ${COLS} FROM ai.ocr_document WHERE id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`, [id, scopeArg(scope)]);
  if (!r.rows[0]) throw notFound();
  return view(r.rows[0]);
}
/** The bytes still held here (not yet filed in the document library). */
export async function ocrContent(tx: Tx, id: string): Promise<Uint8Array | null> {
  const r = await tx.query<{ content: Buffer | null }>(`SELECT content FROM ai.ocr_document WHERE id = $1`, [id]);
  return r.rows[0]?.content ? new Uint8Array(r.rows[0].content) : null;
}
export async function listOcrDocuments(tx: Tx, f: { kind?: string; status?: string; limit?: number }, scope?: readonly string[]): Promise<OcrDocumentView[]> {
  if (f.kind && !(OCR_KINDS as readonly string[]).includes(f.kind))
    throw new DomainError('VALIDATION_FAILED', 'kind: not a known kind', { errors: [{ field: 'kind', message: 'not a known kind' }] });
  if (f.status && !['REVIEW', 'CONFIRMED', 'REJECTED'].includes(f.status))
    throw new DomainError('VALIDATION_FAILED', 'status: not a known status', { errors: [{ field: 'status', message: 'not a known status' }] });
  const r = await tx.query(
    `SELECT ${COLS} FROM ai.ocr_document WHERE ($1::text IS NULL OR kind = $1) AND ($2::text IS NULL OR status = $2) AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))
      ORDER BY created_at DESC, id LIMIT $4`,
    [f.kind ?? null, f.status ?? null, scopeArg(scope), Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map(view);
}
/** The one already stored for this file (same kind and content), so uploading it twice does not read it twice. */
export async function findOcrBySha(tx: Tx, kind: OcrKind, sha256: string, scope?: readonly string[]): Promise<OcrDocumentView | null> {
  const r = await tx.query(`SELECT ${COLS} FROM ai.ocr_document WHERE kind = $1 AND sha256 = $2 AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))`, [
    kind,
    sha256,
    scopeArg(scope),
  ]);
  return r.rows[0] ? view(r.rows[0]) : null;
}

export async function createOcrDocument(
  tx: Tx,
  p: {
    kind: OcrKind;
    branchId: string;
    filename: string;
    mediaType: string;
    bytes: Uint8Array;
    sha256: string;
    orgDocumentId: string | null;
    provider: string;
    extracted: Extracted;
    validation: Validation;
    suggestion?: Record<string, unknown> | null;
    today: string;
  },
): Promise<OcrDocumentView> {
  const id = uuidv7();
  const retain = `${Number(p.today.slice(0, 4)) + RETENTION_YEARS}${p.today.slice(4)}`;
  await tx.query(
    `INSERT INTO ai.ocr_document (tenant_id, id, kind, branch_id, filename, media_type, size_bytes, sha256, content, org_document_id, retain_until, provider, extracted, validation, suggestion, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, $12::jsonb, $13::jsonb, $14::jsonb, $15)`,
    [
      id,
      p.kind,
      p.branchId,
      p.filename,
      p.mediaType,
      p.bytes.length,
      p.sha256,
      p.orgDocumentId ? null : Buffer.from(p.bytes),
      p.orgDocumentId,
      retain,
      p.provider,
      JSON.stringify(p.extracted),
      JSON.stringify(p.validation),
      p.suggestion ? JSON.stringify(p.suggestion) : null,
      tx.ctx.actorId,
    ],
  );
  await writeAudit(tx, {
    action: 'ai.ocr.create',
    targetType: 'ai.ocr_document',
    detail: { id, kind: p.kind, sizeBytes: p.bytes.length, provider: p.provider },
  });
  return getOcrDocument(tx, id);
}

/** A person's corrected fields, re-validated by the caller. Optimistic: the version they saw must be the current one. */
export async function saveOcrReview(tx: Tx, id: string, extracted: Extracted, validation: Validation, expectedVersion: number): Promise<OcrDocumentView> {
  const cur = await getOcrDocument(tx, id);
  if (cur.status !== 'REVIEW') throw new DomainError('INVALID_STATE', `the document is already ${cur.status.toLowerCase()}`);
  if (cur.version !== expectedVersion) throw new DomainError('VERSION_CONFLICT', 'the document was changed by someone else; reload and try again');
  await tx.query(`UPDATE ai.ocr_document SET extracted = $2::jsonb, validation = $3::jsonb, version = version + 1 WHERE id = $1`, [
    id,
    JSON.stringify(extracted),
    JSON.stringify(validation),
  ]);
  await writeAudit(tx, { action: 'ai.ocr.review', targetType: 'ai.ocr_document', detail: { id, kind: cur.kind } });
  return getOcrDocument(tx, id);
}
/** The person's decision. CONFIRMED keeps what was made (`result`) and drops the held bytes once they are filed. */
export async function decideOcr(
  tx: Tx,
  id: string,
  status: 'CONFIRMED' | 'REJECTED',
  p: { result?: Record<string, unknown>; orgDocumentId?: string | null; expectedVersion: number },
): Promise<OcrDocumentView> {
  const cur = await getOcrDocument(tx, id);
  if (cur.status !== 'REVIEW') throw new DomainError('INVALID_STATE', `the document is already ${cur.status.toLowerCase()}`);
  if (cur.version !== p.expectedVersion) throw new DomainError('VERSION_CONFLICT', 'the document was changed by someone else; reload and try again');
  await tx.query(
    `UPDATE ai.ocr_document SET status = $2, result = $3::jsonb, org_document_id = coalesce($4, org_document_id), content = CASE WHEN coalesce($4, org_document_id) IS NULL THEN content ELSE NULL END,
            decided_by = $5, decided_at = now(), version = version + 1 WHERE id = $1`,
    [id, status, p.result ? JSON.stringify(p.result) : null, p.orgDocumentId ?? null, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: `ai.ocr.${status.toLowerCase()}`, targetType: 'ai.ocr_document', detail: { id, kind: cur.kind, result: p.result ?? null } });
  return getOcrDocument(tx, id);
}
