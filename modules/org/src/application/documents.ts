import { createHash } from 'node:crypto';
import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { DOCUMENT_CATEGORIES, documentStatus, parseDocumentReplace, parseDocumentUpload } from '../domain/platform-config.ts';
import type { DocumentStatus } from '../domain/platform-config.ts';
import { audit, businessToday, emit, notFound } from './common.ts';

// Document library. Files live in the database (bytea) for now: the object-storage decision is open (M02-OD-14), and the 4 MB limit keeps rows small.
// Every version is kept, the same content cannot be stored twice in a franchise, and nothing is deleted - a document is deactivated and can be restored.

export interface DocumentView {
  id: string;
  title: string;
  category: string;
  expiresOn: string | null;
  notes: string | null;
  active: boolean;
  status: DocumentStatus;
  currentVersion: number;
  filename: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  updatedAt: string;
}
export interface DocumentVersionView {
  version: number;
  filename: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string | null;
  uploadedAt: string;
}

const COLS = `d.id, d.title, d.category, to_char(d.expires_on, 'YYYY-MM-DD') AS expires_on, d.notes, d.active, d.current_version, d.updated_at,
  v.filename, v.content_type, v.size_bytes, v.uploaded_at`;
const FROM = `org.document d JOIN org.document_version v ON v.tenant_id = d.tenant_id AND v.document_id = d.id AND v.version = d.current_version`;

function view(r: Record<string, unknown>, today: string): DocumentView {
  return {
    id: r.id as string,
    title: r.title as string,
    category: r.category as string,
    expiresOn: r.expires_on as string | null,
    notes: r.notes as string | null,
    active: r.active as boolean,
    status: documentStatus(r.active as boolean, r.expires_on as string | null, today),
    currentVersion: r.current_version as number,
    filename: r.filename as string,
    contentType: r.content_type as string,
    sizeBytes: r.size_bytes as number,
    uploadedAt: (r.uploaded_at as Date).toISOString(),
    updatedAt: (r.updated_at as Date).toISOString(),
  };
}
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

async function insertVersion(tx: Tx, documentId: string, version: number, f: { filename: string; bytes: Uint8Array; contentType: string }): Promise<void> {
  const hash = sha(f.bytes);
  const dup = await tx.query<{ document_id: string }>(`SELECT document_id FROM org.document_version WHERE sha256 = $1`, [hash]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', 'this exact file is already in the library', { documentId: dup.rows[0].document_id });
  await tx.query(
    `INSERT INTO org.document_version (tenant_id, document_id, version, filename, content_type, size_bytes, sha256, content, uploaded_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [documentId, version, f.filename, f.contentType, f.bytes.length, hash, Buffer.from(f.bytes), tx.ctx.actorId],
  );
}

export async function uploadDocument(tx: Tx, body: unknown): Promise<DocumentView> {
  const input = parseDocumentUpload(body);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO org.document (tenant_id, id, title, category, expires_on, notes, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [id, input.title, input.category, input.expiresOn, input.notes, tx.ctx.actorId],
  );
  await insertVersion(tx, id, 1, input);
  await audit(tx, 'org.document.upload', 'org.document', id, { category: input.category, sizeBytes: input.bytes.length });
  await emit(tx, 'Document', id, 'DocumentUploaded', { documentId: id });
  return getDocument(tx, id);
}

export async function replaceDocument(tx: Tx, id: string, body: unknown): Promise<DocumentView> {
  if (!UUID_RE.test(id)) throw notFound('document');
  const file = parseDocumentReplace(body);
  const cur = (await tx.query<{ current_version: number }>(`SELECT current_version FROM org.document WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('document');
  const next = cur.current_version + 1;
  await insertVersion(tx, id, next, file);
  await tx.query(`UPDATE org.document SET current_version = $2, updated_at = now() WHERE id = $1`, [id, next]);
  await audit(tx, 'org.document.replace', 'org.document', id, { version: next, sizeBytes: file.bytes.length });
  return getDocument(tx, id);
}

export async function setDocumentActive(tx: Tx, id: string, active: boolean): Promise<DocumentView> {
  if (!UUID_RE.test(id)) throw notFound('document');
  const cur = (await tx.query<{ active: boolean }>(`SELECT active FROM org.document WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('document');
  if (cur.active === active) throw new DomainError('INVALID_TRANSITION', active ? 'the document is already active' : 'the document is already inactive');
  await tx.query(`UPDATE org.document SET active = $2, updated_at = now() WHERE id = $1`, [id, active]);
  await audit(tx, active ? 'org.document.restore' : 'org.document.deactivate', 'org.document', id);
  return getDocument(tx, id);
}

/**
 * Deletes a document for good: the file and every version. The audit trail keeps what it was (title, file name, versions) but not the file. The tables refuse any delete unless the
 * transaction names this very document (agro.purge_document), see migration 0093.
 */
export async function deleteDocument(tx: Tx, id: string): Promise<{ id: string; deleted: true }> {
  if (!UUID_RE.test(id)) throw notFound('document');
  const doc = await getDocument(tx, id); // 404 when it is not this franchise's
  const versions = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.document_version WHERE document_id = $1`, [id])).rows[0]!.n;
  await tx.query(`SELECT set_config('agro.purge_document', $1, true)`, [id]);
  await tx.query(`DELETE FROM org.document_version WHERE document_id = $1`, [id]);
  await tx.query(`DELETE FROM org.document WHERE id = $1`, [id]);
  await tx.query(`SELECT set_config('agro.purge_document', '', true)`);
  await audit(tx, 'org.document.delete', 'org.document', id, { title: doc.title, filename: doc.filename, category: doc.category, versions });
  return { id, deleted: true };
}

export async function getDocument(tx: Tx, id: string): Promise<DocumentView> {
  if (!UUID_RE.test(id)) throw notFound('document');
  const r = (await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE d.id = $1`, [id])).rows[0];
  if (!r) throw notFound('document');
  return view(r, await businessToday(tx));
}

export async function listDocumentVersions(tx: Tx, id: string): Promise<DocumentVersionView[]> {
  await getDocument(tx, id);
  const r = await tx.query(
    `SELECT version, filename, content_type, size_bytes, sha256, uploaded_by, uploaded_at FROM org.document_version WHERE document_id = $1 ORDER BY version DESC`,
    [id],
  );
  return r.rows.map((x) => ({
    version: x.version as number,
    filename: x.filename as string,
    contentType: x.content_type as string,
    sizeBytes: x.size_bytes as number,
    sha256: x.sha256 as string,
    uploadedBy: x.uploaded_by as string | null,
    uploadedAt: (x.uploaded_at as Date).toISOString(),
  }));
}

export interface DocumentFilter {
  q?: string;
  category?: string;
  status?: string;
  limit?: string;
  cursor?: string;
}
export async function listDocuments(tx: Tx, f: DocumentFilter): Promise<{ items: DocumentView[]; next_cursor: string | null }> {
  const errs: { field: string; message: string }[] = [];
  const where: string[] = [];
  const p: unknown[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  const today = await businessToday(tx);
  if (f.q !== undefined && f.q.trim()) {
    const like = bind('%' + f.q.trim().replace(/[\\%_]/g, '\\$&') + '%');
    where.push(`(d.title ILIKE ${like} OR v.filename ILIKE ${like})`);
  }
  if (f.category !== undefined) {
    if (!(DOCUMENT_CATEGORIES as readonly string[]).includes(f.category)) errs.push({ field: 'category', message: 'is not a known category' });
    else where.push(`d.category = ${bind(f.category)}`);
  }
  if (f.status !== undefined) {
    // Bind `today` only for the statuses that use it: an unreferenced $n parameter makes Postgres fail with
    // "could not determine data type of parameter", which surfaced as a 500 for the INACTIVE filter.
    const s: Record<string, () => string> = {
      ACTIVE: () => {
        const t = bind(today);
        return `d.active AND (d.expires_on IS NULL OR d.expires_on > (${t}::date + 30))`;
      },
      EXPIRING_SOON: () => {
        const t = bind(today);
        return `d.active AND d.expires_on >= ${t}::date AND d.expires_on <= (${t}::date + 30)`;
      },
      EXPIRED: () => `d.active AND d.expires_on < ${bind(today)}::date`,
      INACTIVE: () => `NOT d.active`,
    };
    const build = Object.hasOwn(s, f.status) ? s[f.status] : undefined;
    if (!build) errs.push({ field: 'status', message: 'must be ACTIVE, EXPIRING_SOON, EXPIRED or INACTIVE' });
    else where.push(build());
  }
  let limit = 50;
  if (f.limit !== undefined) {
    const n = Number(f.limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) errs.push({ field: 'limit', message: 'must be an integer between 1 and 200' });
    else limit = n;
  }
  if (f.cursor !== undefined) {
    try {
      const c = JSON.parse(Buffer.from(f.cursor, 'base64url').toString('utf8')) as { t: string; id: string };
      if (typeof c.t !== 'string' || Number.isNaN(Date.parse(c.t)) || !UUID_RE.test(c.id)) throw new Error('bad');
      where.push(`(d.updated_at, d.id) < (${bind(c.t)}::timestamptz, ${bind(c.id)}::uuid)`);
    } catch {
      errs.push({ field: 'cursor', message: 'is not a valid cursor' });
    }
  }
  if (errs.length) throw new DomainError('VALIDATION_FAILED', errs.map((e) => `${e.field}: ${e.message}`).join('; '), { errors: errs });
  const r = await tx.query(
    `SELECT ${COLS} FROM ${FROM} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.updated_at DESC, d.id DESC LIMIT ${bind(limit + 1)}`,
    p,
  );
  const rows = r.rows.slice(0, limit);
  const last = rows[rows.length - 1];
  return {
    items: rows.map((x) => view(x, today)),
    next_cursor:
      r.rows.length > limit && last ? Buffer.from(JSON.stringify({ t: (last.updated_at as Date).toISOString(), id: last.id })).toString('base64url') : null,
  };
}

/** Totals by status and category plus the 10 newest uploads - the library dashboard. */
export async function documentDashboard(
  tx: Tx,
): Promise<{ total: number; byStatus: Record<string, number>; byCategory: Record<string, number>; recent: DocumentView[] }> {
  const today = await businessToday(tx);
  const all = await tx.query(`SELECT ${COLS} FROM ${FROM} ORDER BY d.created_at DESC, d.id DESC`);
  const views = all.rows.map((x) => view(x, today));
  const count = (key: (d: DocumentView) => string): Record<string, number> =>
    views.reduce<Record<string, number>>((m, d) => ((m[key(d)] = (m[key(d)] ?? 0) + 1), m), {});
  return { total: views.length, byStatus: count((d) => d.status), byCategory: count((d) => d.category), recent: views.slice(0, 10) };
}

export async function downloadDocument(tx: Tx, id: string, version?: string): Promise<{ filename: string; contentType: string; contentBase64: string }> {
  if (!UUID_RE.test(id)) throw notFound('document');
  let v: number | null = null;
  if (version !== undefined) {
    v = Number(version);
    if (!Number.isInteger(v) || v < 1)
      throw new DomainError('VALIDATION_FAILED', 'version: must be a whole number', { errors: [{ field: 'version', message: 'must be a whole number' }] });
  }
  const r = (
    await tx.query<{ filename: string; content_type: string; content: Buffer }>(
      `SELECT v.filename, v.content_type, v.content FROM org.document d JOIN org.document_version v ON v.tenant_id = d.tenant_id AND v.document_id = d.id
        WHERE d.id = $1 AND v.version = COALESCE($2::int, d.current_version)`,
      [id, v],
    )
  ).rows[0];
  if (!r) throw notFound('document');
  await audit(tx, 'org.document.download', 'org.document', id, { version: v });
  return { filename: r.filename, contentType: r.content_type, contentBase64: r.content.toString('base64') };
}
