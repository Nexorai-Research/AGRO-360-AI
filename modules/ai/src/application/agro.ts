// UC-254/255/256: the curated agronomy knowledge, its review workflow, the crop doctor cases and the record of what was shown. Persists in schema `ai` only; the vision service is a port the API
// layer passes in and catalogue/stock/compliance facts for the product list are read by the API layer through those modules' own ports.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { agroNorm, onlyApprovedAgro, validateEntry } from '../domain/agro.ts';
import type { AgroEntry, AgroKind, AgroStatus, AgroMatch, AgroOutcome } from '../domain/agro.ts';

const fail = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const state = (m: string): DomainError => new DomainError('INVALID_STATE', m);

/** What the API layer provides for UC-254: one photo (already stripped of location data) with the crop, answered as candidate names with a confidence each. */
export interface AgroVisionResult {
  /** The photo is too dark, blurred or small to judge. */
  poorImage: boolean;
  /** The photo does not show a crop. */
  notCrop: boolean;
  candidates: { name: string; confidence: number }[];
}
export interface AgroVisionPort {
  readonly source: string;
  identify(input: {
    image: Uint8Array;
    mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
    crop: string;
    stage: string | null;
    symptoms: string | null;
  }): Promise<AgroVisionResult>;
}

// ---- entries -----------------------------------------------------------------------------------------------------------------------------------------------------
export interface EntryView extends AgroEntry {
  author: string;
  reviewer: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  updatedAt: string;
}
const COLS = `id::text, kind, crop, name_en, name_hi, name_mr, stage, season, symptoms, summary, cultural, biological, chemical, ingredients, dose_text, source, source_ref, version, status,
  author::text, reviewer::text, reviewed_at, review_note, sample, updated_at`;
const eview = (x: Record<string, any>): EntryView => ({
  id: x.id,
  kind: x.kind,
  crop: x.crop,
  nameEn: x.name_en,
  nameHi: x.name_hi,
  nameMr: x.name_mr,
  stage: x.stage,
  season: x.season,
  symptoms: x.symptoms,
  summary: x.summary,
  cultural: x.cultural,
  biological: x.biological,
  chemical: x.chemical,
  ingredients: x.ingredients,
  doseText: x.dose_text,
  source: x.source,
  sourceRef: x.source_ref,
  version: x.version,
  status: x.status,
  sample: x.sample,
  author: x.author,
  reviewer: x.reviewer,
  reviewedAt: x.reviewed_at ? new Date(x.reviewed_at).toISOString() : null,
  reviewNote: x.review_note,
  updatedAt: new Date(x.updated_at).toISOString(),
});
const DBCOLS = (v: ReturnType<typeof okValue>) => [
  v.kind,
  v.crop,
  agroNorm(v.crop),
  v.nameEn,
  v.nameHi,
  v.nameMr,
  v.stage,
  v.season,
  JSON.stringify(v.symptoms),
  v.summary,
  v.cultural,
  v.biological,
  v.chemical,
  JSON.stringify(v.ingredients),
  v.doseText,
  v.source,
  v.sourceRef,
];
function okValue(body: Record<string, unknown>) {
  const r = validateEntry(body);
  if (!r.ok) throw new DomainError('VALIDATION_FAILED', `${r.errors[0]!.field}: ${r.errors[0]!.message}`, { errors: r.errors });
  return r.value;
}

export async function getEntry(tx: Tx, id: string): Promise<EntryView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'knowledge entry not found');
  const r = await tx.query(`SELECT ${COLS} FROM ai.agro_knowledge WHERE id = $1`, [id]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'knowledge entry not found');
  return eview(r.rows[0]);
}
export async function listEntries(tx: Tx, f: { status?: string; crop?: string; kind?: string; approvedOnly?: boolean } = {}): Promise<EntryView[]> {
  const status = f.approvedOnly ? 'APPROVED' : (f.status ?? null);
  if (status && !['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'RETIRED'].includes(status)) throw fail('status', 'not a known status');
  const r = await tx.query(
    `SELECT ${COLS} FROM ai.agro_knowledge WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR crop_norm = $2) AND ($3::text IS NULL OR kind = $3) ORDER BY crop, kind, name_en, id LIMIT 500`,
    [status, f.crop ? agroNorm(f.crop) : null, f.kind ?? null],
  );
  return r.rows.map(eview);
}
/** Approved entries of one crop (all crops when none given): the only knowledge any feature reads. */
export async function approvedFor(tx: Tx, crop?: string): Promise<EntryView[]> {
  return onlyApprovedAgro(await listEntries(tx, { approvedOnly: true, ...(crop ? { crop } : {}) }));
}
export async function approvedCount(tx: Tx): Promise<number> {
  return Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ai.agro_knowledge WHERE status = 'APPROVED'`)).rows[0]!.n);
}

export async function createEntry(tx: Tx, body: Record<string, unknown>, opts: { sample?: boolean } = {}): Promise<EntryView> {
  const v = okValue(body);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.agro_knowledge (tenant_id, id, kind, crop, crop_norm, name_en, name_hi, name_mr, stage, season, symptoms, summary, cultural, biological, chemical, ingredients, dose_text, source, source_ref, author, sample)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15::jsonb, $16, $17, $18, $19, $20)`,
    [id, ...DBCOLS(v), tx.ctx.actorId, opts.sample === true],
  );
  await writeAudit(tx, {
    action: 'ai.agro_knowledge.create',
    targetType: 'ai.agro_knowledge',
    targetId: id,
    detail: { kind: v.kind, crop: v.crop, name: v.nameEn, source: v.source },
  });
  return getEntry(tx, id);
}
/** A draft or a rejected entry is edited by its author; each edit raises the version and returns it to DRAFT. */
export async function updateEntry(tx: Tx, id: string, body: Record<string, unknown>, expectedVersion: number): Promise<EntryView> {
  const cur = await getEntry(tx, id);
  if (cur.status !== 'DRAFT' && cur.status !== 'REJECTED') throw state(`a ${cur.status.toLowerCase()} entry cannot be edited; make a new entry`);
  if (cur.author !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the author edits a draft');
  if (cur.version !== expectedVersion) throw new DomainError('VERSION_CONFLICT', 'the entry was changed by someone else; reload and try again');
  const v = okValue(body);
  await tx.query(
    `UPDATE ai.agro_knowledge SET kind=$2, crop=$3, crop_norm=$4, name_en=$5, name_hi=$6, name_mr=$7, stage=$8, season=$9, symptoms=$10::jsonb, summary=$11, cultural=$12, biological=$13, chemical=$14,
            ingredients=$15::jsonb, dose_text=$16, source=$17, source_ref=$18, version = version + 1, status = 'DRAFT', review_note = NULL, updated_at = now() WHERE id = $1`,
    [id, ...DBCOLS(v)],
  );
  await writeAudit(tx, { action: 'ai.agro_knowledge.update', targetType: 'ai.agro_knowledge', targetId: id, detail: { version: cur.version + 1 } });
  return getEntry(tx, id);
}
export async function submitEntry(tx: Tx, id: string): Promise<EntryView> {
  const cur = await getEntry(tx, id);
  if (cur.status !== 'DRAFT' && cur.status !== 'REJECTED') throw state(`a ${cur.status.toLowerCase()} entry cannot be submitted`);
  if (cur.author !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the author submits a draft');
  await tx.query(`UPDATE ai.agro_knowledge SET status = 'SUBMITTED', updated_at = now() WHERE id = $1`, [id]);
  await writeAudit(tx, { action: 'ai.agro_knowledge.submit', targetType: 'ai.agro_knowledge', targetId: id, detail: { version: cur.version } });
  return getEntry(tx, id);
}
async function review(tx: Tx, id: string, to: 'APPROVED' | 'REJECTED', note: string | null): Promise<EntryView> {
  const cur = await getEntry(tx, id);
  if (cur.status !== 'SUBMITTED') throw state('only a submitted entry is reviewed');
  if (cur.author === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the reviewer must be a different person than the author');
  await tx.query(`UPDATE ai.agro_knowledge SET status = $2, reviewer = $3, reviewed_at = now(), review_note = $4, updated_at = now() WHERE id = $1`, [
    id,
    to,
    tx.ctx.actorId,
    note,
  ]);
  await writeAudit(tx, {
    action: `ai.agro_knowledge.${to === 'APPROVED' ? 'approve' : 'reject'}`,
    targetType: 'ai.agro_knowledge',
    targetId: id,
    detail: { version: cur.version, note },
  });
  return getEntry(tx, id);
}
const noteOf = (v: unknown, required: boolean): string | null => {
  if (v === undefined || v === null || v === '') {
    if (required) throw fail('note', 'is required');
    return null;
  }
  if (typeof v !== 'string' || v.trim().length < 3 || v.trim().length > 500) throw fail('note', '3 to 500 characters');
  return v.trim();
};
export const approveEntry = (tx: Tx, id: string, note?: unknown): Promise<EntryView> => review(tx, id, 'APPROVED', noteOf(note, false));
export const rejectEntry = (tx: Tx, id: string, note?: unknown): Promise<EntryView> => review(tx, id, 'REJECTED', noteOf(note, true));
export async function retireEntry(tx: Tx, id: string, note?: unknown): Promise<EntryView> {
  const cur = await getEntry(tx, id);
  if (cur.status !== 'APPROVED') throw state('only an approved entry is retired');
  const n = noteOf(note, true);
  await tx.query(`UPDATE ai.agro_knowledge SET status = 'RETIRED', review_note = $2, updated_at = now() WHERE id = $1`, [id, n]);
  await writeAudit(tx, { action: 'ai.agro_knowledge.retire', targetType: 'ai.agro_knowledge', targetId: id, detail: { note: n } });
  return getEntry(tx, id);
}

// ---- cases -------------------------------------------------------------------------------------------------------------------------------------------------------
export interface CaseView {
  id: string;
  branchId: string | null;
  askedBy: string;
  crop: string;
  stage: string | null;
  symptomsText: string | null;
  via: 'PHOTO' | 'TEXT';
  photo: { sha256: string; bytes: number; type: string } | null;
  outcome: AgroOutcome | 'POOR_IMAGE' | 'NOT_CROP';
  candidates: { knowledgeId: string; version: number; name: string; confidence: number; basis?: string }[];
  topConfidence: number | null;
  escalation: 'NONE' | 'REQUESTED' | 'ANSWERED';
  escalatedAt: string | null;
  escalatedNote: string | null;
  expertAnswer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
  createdAt: string;
}
const CCOLS = `id::text, branch_id::text, asked_by::text, crop, stage, symptoms_text, via, photo_sha256, photo_bytes, photo_type, outcome, candidates, top_confidence, escalation, escalated_at, escalated_note,
  expert_answer, answered_by::text, answered_at, created_at`;
const iso = (d: unknown): string | null => (d ? new Date(d as string).toISOString() : null);
const cview = (x: Record<string, any>): CaseView => ({
  id: x.id,
  branchId: x.branch_id,
  askedBy: x.asked_by,
  crop: x.crop,
  stage: x.stage,
  symptomsText: x.symptoms_text,
  via: x.via,
  photo: x.photo_sha256 ? { sha256: x.photo_sha256, bytes: x.photo_bytes, type: x.photo_type } : null,
  outcome: x.outcome,
  candidates: x.candidates,
  topConfidence: x.top_confidence === null ? null : Number(x.top_confidence),
  escalation: x.escalation,
  escalatedAt: iso(x.escalated_at),
  escalatedNote: x.escalated_note,
  expertAnswer: x.expert_answer,
  answeredBy: x.answered_by,
  answeredAt: iso(x.answered_at),
  createdAt: iso(x.created_at)!,
});
export interface NewCase {
  branchId: string | null;
  crop: string;
  stage: string | null;
  symptomsText: string | null;
  photo: { sha256: string; bytes: number; type: 'image/jpeg' | 'image/png' | 'image/webp' } | null;
  outcome: CaseView['outcome'];
  matches: AgroMatch[];
  escalate: boolean;
}
export async function recordCase(tx: Tx, c: NewCase): Promise<CaseView> {
  const id = uuidv7();
  const top = c.matches[0]?.confidence ?? null;
  await tx.query(
    `INSERT INTO ai.agro_case (tenant_id, id, branch_id, asked_by, crop, stage, symptoms_text, via, photo_sha256, photo_bytes, photo_type, outcome, candidates, top_confidence, escalation, escalated_at)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::text, CASE WHEN $14::text = 'REQUESTED' THEN now() END)`,
    [
      id,
      c.branchId,
      tx.ctx.actorId,
      c.crop,
      c.stage,
      c.symptomsText,
      c.photo ? 'PHOTO' : 'TEXT',
      c.photo?.sha256 ?? null,
      c.photo?.bytes ?? null,
      c.photo?.type ?? null,
      c.outcome,
      JSON.stringify(c.matches.map((m) => ({ knowledgeId: m.knowledgeId, version: m.version, name: m.name, confidence: m.confidence, basis: m.basis }))),
      top,
      c.escalate ? 'REQUESTED' : 'NONE',
    ],
  );
  await writeAudit(tx, {
    action: 'ai.agro_case.create',
    targetType: 'ai.agro_case',
    targetId: id,
    detail: { crop: c.crop, via: c.photo ? 'PHOTO' : 'TEXT', outcome: c.outcome, escalated: c.escalate },
  });
  return getCase(tx, id);
}
export async function getCase(tx: Tx, id: string, scope?: readonly string[], mineOnly?: string): Promise<CaseView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'case not found');
  const r = await tx.query(
    `SELECT ${CCOLS} FROM ai.agro_case WHERE id = $1 AND ($2::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR asked_by = $3)`,
    [id, scope && scope.length ? [...scope] : null, mineOnly ?? null],
  );
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'case not found');
  return cview(r.rows[0]);
}
export async function listCases(tx: Tx, f: { escalation?: string; mineOnly?: string; scope?: readonly string[] } = {}): Promise<CaseView[]> {
  if (f.escalation && !['NONE', 'REQUESTED', 'ANSWERED'].includes(f.escalation)) throw fail('escalation', 'NONE, REQUESTED or ANSWERED');
  const r = await tx.query(
    `SELECT ${CCOLS} FROM ai.agro_case WHERE ($1::text IS NULL OR escalation = $1) AND ($2::uuid IS NULL OR asked_by = $2) AND ($3::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($3::uuid[]))
     ORDER BY created_at DESC, id LIMIT 200`,
    [f.escalation ?? null, f.mineOnly ?? null, f.scope && f.scope.length ? [...f.scope] : null],
  );
  return r.rows.map(cview);
}
/** The person asks for an expert on a case that is not yet escalated. */
export async function escalateCase(tx: Tx, id: string, note: unknown, scope?: readonly string[], mineOnly?: string): Promise<CaseView> {
  const c = await getCase(tx, id, scope, mineOnly);
  if (c.escalation !== 'NONE') throw state('this case is already with an expert');
  await tx.query(`UPDATE ai.agro_case SET escalation = 'REQUESTED', escalated_at = now(), escalated_note = $2 WHERE id = $1`, [id, noteOf(note, false)]);
  await writeAudit(tx, { action: 'ai.agro_case.escalate', targetType: 'ai.agro_case', targetId: id, detail: {} });
  return getCase(tx, id);
}
/** An expert answers a case. The answer is the expert's own text, kept with their name; the AI adds nothing. */
export async function answerCase(tx: Tx, id: string, answer: unknown, scope?: readonly string[]): Promise<CaseView> {
  const c = await getCase(tx, id, scope);
  if (c.escalation !== 'REQUESTED') throw state('only a case waiting for an expert can be answered');
  if (typeof answer !== 'string' || answer.trim().length < 5 || answer.trim().length > 2000) throw fail('answer', '5 to 2000 characters');
  await tx.query(`UPDATE ai.agro_case SET escalation = 'ANSWERED', expert_answer = $2, answered_by = $3, answered_at = now() WHERE id = $1`, [
    id,
    answer.trim(),
    tx.ctx.actorId,
  ]);
  await writeAudit(tx, { action: 'ai.agro_case.answer', targetType: 'ai.agro_case', targetId: id, detail: {} });
  return getCase(tx, id);
}

// ---- what was shown ----------------------------------------------------------------------------------------------------------------------------------------------
export async function recordShown(
  tx: Tx,
  caseId: string | null,
  entries: readonly { id: string; version: number }[],
  surface: 'DIAGNOSIS' | 'PRODUCTS' | 'ADVISORY',
): Promise<void> {
  for (const e of entries)
    await tx.query(
      `INSERT INTO ai.agro_shown (tenant_id, id, case_id, knowledge_id, version, surface, shown_to) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
      [uuidv7(), caseId, e.id, e.version, surface, tx.ctx.actorId],
    );
}
export async function shownLog(
  tx: Tx,
  knowledgeId: string,
): Promise<{ surface: string; version: number; shownTo: string; shownAt: string; caseId: string | null }[]> {
  const r = await tx.query(
    `SELECT surface, version, shown_to::text, shown_at, case_id::text FROM ai.agro_shown WHERE knowledge_id = $1 ORDER BY shown_at DESC, id LIMIT 200`,
    [knowledgeId],
  );
  return r.rows.map((x) => ({ surface: x.surface, version: x.version, shownTo: x.shown_to, shownAt: iso(x.shown_at)!, caseId: x.case_id }));
}
export type { AgroKind, AgroStatus };
