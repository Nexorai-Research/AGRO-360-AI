// Persistence for the report assistant and the strategy drafts (UC-379, UC-380, UC-268), schema `ai` only (migration 0059).
//  - saved filter sets: structure only (ids and a period), per person, at most MAX_FILTER_SETS;
//  - report drafts with one append-only version per edit, readable only by their author;
//  - strategy drafts: written by rules (domain/strategy.ts), edited and approved by the owner; approval is bound to the hash of the exact content reviewed.
// Conversation text is never stored here: a question is planned and forgotten, only the resulting report figures and the person's own edits are kept.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { payloadHash } from '../domain/approval.ts';
import { MAX_FILTER_SETS, checkFigures, readFilterSet } from '../domain/reports.ts';
import type { ReportFilterSet } from '../domain/reports.ts';
import type { StrategyDraft } from '../domain/strategy.ts';

const fail = (code: string, message: string): DomainError => new DomainError(code, message);
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
const MAX_DRAFTS_PER_PERSON = 200;

// ---- saved filter sets ------------------------------------------------------------------------------------------------------------------------------------------
export interface SavedReportFilterSet {
  id: string;
  name: string;
  filters: ReportFilterSet;
  createdAt: string;
}
export async function saveFilterSet(tx: Tx, body: { name?: unknown; filters?: unknown }): Promise<SavedReportFilterSet> {
  const user = actor(tx);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 1 || name.length > 60) throw fail('VALIDATION_FAILED', 'name: 1 to 60 characters');
  const f = readFilterSet(body.filters);
  if (typeof f === 'string') throw fail('VALIDATION_FAILED', f);
  const n = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ai.report_filter_set WHERE user_id = $1`, [user])).rows[0]!.n);
  const same = await tx.query(`SELECT 1 FROM ai.report_filter_set WHERE user_id = $1 AND name = $2`, [user, name]);
  if (!same.rows[0] && n >= MAX_FILTER_SETS) throw fail('AI_LIMIT_REACHED', `you can keep at most ${MAX_FILTER_SETS} saved filter sets; delete one first`);
  const id = uuidv7();
  const r = await tx.query<{ id: string; created_at: Date }>(
    `INSERT INTO ai.report_filter_set (tenant_id, id, user_id, name, filters) VALUES (shared.current_tenant(), $1, $2, $3, $4::jsonb)
     ON CONFLICT (tenant_id, user_id, name) DO UPDATE SET filters = excluded.filters, created_at = now() RETURNING id, created_at`,
    [id, user, name, JSON.stringify(f)],
  );
  return { id: r.rows[0]!.id, name, filters: f, createdAt: r.rows[0]!.created_at.toISOString() };
}
export async function listFilterSets(tx: Tx): Promise<SavedReportFilterSet[]> {
  const r = await tx.query<Record<string, any>>(`SELECT id, name, filters, created_at FROM ai.report_filter_set WHERE user_id = $1 ORDER BY name`, [actor(tx)]);
  return r.rows.map((x) => ({ id: x.id, name: x.name, filters: x.filters, createdAt: new Date(x.created_at).toISOString() }));
}
export async function getFilterSet(tx: Tx, id: string): Promise<SavedReportFilterSet> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'filter set not found');
  const r = await tx.query<Record<string, any>>(`SELECT id, name, filters, created_at FROM ai.report_filter_set WHERE id = $1 AND user_id = $2`, [
    id,
    actor(tx),
  ]);
  const x = r.rows[0];
  if (!x) throw fail('NOT_FOUND', 'filter set not found');
  return { id: x.id, name: x.name, filters: x.filters, createdAt: new Date(x.created_at).toISOString() };
}
export async function deleteFilterSet(tx: Tx, id: string): Promise<void> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'filter set not found');
  const r = await tx.query(`DELETE FROM ai.report_filter_set WHERE id = $1 AND user_id = $2 RETURNING id`, [id, actor(tx)]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'filter set not found');
}

// ---- report drafts ----------------------------------------------------------------------------------------------------------------------------------------------
export interface DraftVersion {
  version: number;
  paragraphs: string[];
  figures: Record<string, unknown>;
  source: 'TEMPLATE' | 'MODEL' | 'EDIT';
  modelVersion: string | null;
  editedBy: string | null;
  note: string | null;
  createdAt: string;
}
export interface SavedDraft {
  id: string;
  report: string;
  title: string;
  params: Record<string, unknown>;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
  current: DraftVersion;
}
const vview = (x: Record<string, any>): DraftVersion => ({
  version: x.version,
  paragraphs: x.paragraphs,
  figures: x.figures,
  source: x.source,
  modelVersion: x.model_version,
  editedBy: x.edited_by,
  note: x.note,
  createdAt: new Date(x.created_at).toISOString(),
});
export async function createDraft(
  tx: Tx,
  d: {
    report: string;
    title: string;
    params: Record<string, unknown>;
    paragraphs: readonly string[];
    figures: Record<string, unknown>;
    source: 'TEMPLATE' | 'MODEL';
    modelVersion?: string | null;
  },
): Promise<SavedDraft> {
  const user = actor(tx);
  const n = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ai.report_draft WHERE owner_id = $1`, [user])).rows[0]!.n);
  if (n >= MAX_DRAFTS_PER_PERSON) throw fail('AI_LIMIT_REACHED', `you can keep at most ${MAX_DRAFTS_PER_PERSON} saved drafts`);
  const id = uuidv7();
  await tx.query(`INSERT INTO ai.report_draft (tenant_id, id, owner_id, report, title, params) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::jsonb)`, [
    id,
    user,
    d.report,
    d.title.slice(0, 200),
    JSON.stringify(d.params),
  ]);
  await tx.query(
    `INSERT INTO ai.report_draft_version (tenant_id, draft_id, version, paragraphs, figures, source, model_version, edited_by)
     VALUES (shared.current_tenant(), $1, 1, $2::jsonb, $3::jsonb, $4, $5, $6)`,
    [id, JSON.stringify(d.paragraphs), JSON.stringify(d.figures), d.source, d.modelVersion ?? null, user],
  );
  await writeAudit(tx, { action: 'ai.report_draft.create', targetType: 'ai.report_draft', targetId: id, detail: { report: d.report, source: d.source } });
  return getDraft(tx, id);
}
export async function getDraft(tx: Tx, id: string): Promise<SavedDraft> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'draft not found');
  const h = (await tx.query<Record<string, any>>(`SELECT * FROM ai.report_draft WHERE id = $1 AND owner_id = $2`, [id, actor(tx)])).rows[0];
  if (!h) throw fail('NOT_FOUND', 'draft not found'); // someone else's draft is the same as none
  const v = (await tx.query<Record<string, any>>(`SELECT * FROM ai.report_draft_version WHERE draft_id = $1 AND version = $2`, [id, h.current_version]))
    .rows[0]!;
  return {
    id: h.id,
    report: h.report,
    title: h.title,
    params: h.params,
    currentVersion: h.current_version,
    createdAt: new Date(h.created_at).toISOString(),
    updatedAt: new Date(h.updated_at).toISOString(),
    current: vview(v),
  };
}
export async function listDrafts(tx: Tx, limit = 50): Promise<Omit<SavedDraft, 'current'>[]> {
  const r = await tx.query<Record<string, any>>(`SELECT * FROM ai.report_draft WHERE owner_id = $1 ORDER BY updated_at DESC, id LIMIT $2`, [
    actor(tx),
    Math.min(Math.max(limit, 1), 200),
  ]);
  return r.rows.map((h) => ({
    id: h.id,
    report: h.report,
    title: h.title,
    params: h.params,
    currentVersion: h.current_version,
    createdAt: new Date(h.created_at).toISOString(),
    updatedAt: new Date(h.updated_at).toISOString(),
  }));
}
export async function draftVersions(tx: Tx, id: string): Promise<DraftVersion[]> {
  await getDraft(tx, id);
  const r = await tx.query<Record<string, any>>(`SELECT * FROM ai.report_draft_version WHERE draft_id = $1 ORDER BY version`, [id]);
  return r.rows.map(vview);
}
/**
 * A new version with the person's own wording. The edit is theirs, so it is not refused for its numbers; numbers that are in neither the report figures nor the earlier text are LISTED, so the
 * author sees them before sharing. `baseVersion` must be the current one (somebody editing in two windows gets a conflict, not a silent overwrite).
 */
export async function editDraft(
  tx: Tx,
  id: string,
  body: { paragraphs?: unknown; baseVersion?: unknown; note?: unknown },
): Promise<{ draft: SavedDraft; unknownNumbers: string[] }> {
  const cur = await getDraft(tx, id);
  if (
    !Array.isArray(body.paragraphs) ||
    body.paragraphs.length < 1 ||
    body.paragraphs.length > 12 ||
    body.paragraphs.some((p) => typeof p !== 'string' || p.trim().length < 1 || p.length > 1500)
  )
    throw fail('VALIDATION_FAILED', 'paragraphs: 1 to 12 texts of up to 1500 characters');
  if (body.baseVersion !== cur.currentVersion) throw fail('VERSION_CONFLICT', `the draft is at version ${cur.currentVersion}; reload it before editing`);
  if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 300)) throw fail('VALIDATION_FAILED', 'note: up to 300 characters');
  const paragraphs = (body.paragraphs as string[]).map((p) => p.trim());
  const first = (await tx.query<{ paragraphs: string[] }>(`SELECT paragraphs FROM ai.report_draft_version WHERE draft_id = $1 AND version = 1`, [id])).rows[0]!;
  const check = checkFigures(paragraphs.join('\n'), [...first.paragraphs, JSON.stringify(cur.current.figures)]);
  const next = cur.currentVersion + 1;
  await tx.query(
    `INSERT INTO ai.report_draft_version (tenant_id, draft_id, version, paragraphs, figures, source, edited_by, note)
     VALUES (shared.current_tenant(), $1, $2, $3::jsonb, $4::jsonb, 'EDIT', $5, $6)`,
    [id, next, JSON.stringify(paragraphs), JSON.stringify(cur.current.figures), actor(tx), (body.note as string | undefined) ?? null],
  );
  await tx.query(`UPDATE ai.report_draft SET current_version = $2, updated_at = now() WHERE id = $1`, [id, next]);
  await writeAudit(tx, { action: 'ai.report_draft.edit', targetType: 'ai.report_draft', targetId: id, detail: { version: next } });
  return { draft: await getDraft(tx, id), unknownNumbers: check.unknown };
}

/** A model-worded version of the current text. The caller has already checked every number against the report; this only stores it as a new version, on top of the version the model was shown. */
export async function addModelVersion(
  tx: Tx,
  id: string,
  o: { paragraphs: readonly string[]; baseVersion: number; modelVersion: string },
): Promise<SavedDraft> {
  const cur = await getDraft(tx, id);
  if (o.baseVersion !== cur.currentVersion)
    throw fail('VERSION_CONFLICT', `the draft changed to version ${cur.currentVersion} while the wording was being written; nothing was saved`);
  const next = cur.currentVersion + 1;
  await tx.query(
    `INSERT INTO ai.report_draft_version (tenant_id, draft_id, version, paragraphs, figures, source, model_version, edited_by)
     VALUES (shared.current_tenant(), $1, $2, $3::jsonb, $4::jsonb, 'MODEL', $5, $6)`,
    [id, next, JSON.stringify(o.paragraphs), JSON.stringify(cur.current.figures), o.modelVersion, actor(tx)],
  );
  await tx.query(`UPDATE ai.report_draft SET current_version = $2, updated_at = now() WHERE id = $1`, [id, next]);
  await writeAudit(tx, { action: 'ai.report_draft.polish', targetType: 'ai.report_draft', targetId: id, detail: { version: next, model: o.modelVersion } });
  return getDraft(tx, id);
}
/** The text of the first (template) version: the report's own sentences, which every later wording is checked against. */
export async function templateParagraphs(tx: Tx, id: string): Promise<string[]> {
  await getDraft(tx, id);
  return (await tx.query<{ paragraphs: string[] }>(`SELECT paragraphs FROM ai.report_draft_version WHERE draft_id = $1 AND version = 1`, [id])).rows[0]!
    .paragraphs;
}

// ---- strategy drafts --------------------------------------------------------------------------------------------------------------------------------------------
export interface OwnerEdits {
  notes?: string;
  /** Finding areas the owner dropped from the plan. */
  dropped?: string[];
}
export interface StoredStrategy {
  id: string;
  kind: 'MONTHLY' | 'QUARTERLY';
  branchId: string;
  periodLabel: string;
  asOf: string;
  methodVersion: string;
  content: StrategyDraft;
  ownerEdits: OwnerEdits;
  payloadHash: string;
  status: 'DRAFT' | 'APPROVED' | 'REJECTED';
  version: number;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}
const sview = (x: Record<string, any>): StoredStrategy => ({
  id: x.id,
  kind: x.kind,
  branchId: x.branch_id,
  periodLabel: x.period_label,
  asOf: x.as_of,
  methodVersion: x.method_version,
  content: x.content,
  ownerEdits: x.owner_edits,
  payloadHash: x.payload_hash,
  status: x.status,
  version: x.version,
  createdAt: new Date(x.created_at).toISOString(),
  decidedBy: x.decided_by,
  decidedAt: x.decided_at ? new Date(x.decided_at).toISOString() : null,
  decisionNote: x.decision_note,
});
const SCOLS = `id, kind, branch_id, period_label, to_char(as_of,'YYYY-MM-DD') AS as_of, method_version, content, owner_edits, payload_hash, status, version, created_at, decided_by, decided_at, decision_note`;
/** The hash the owner approves: the system's content together with the owner's edits, so approving after a later edit or regeneration is refused. */
export const strategyHash = (content: StrategyDraft, edits: OwnerEdits): string => payloadHash({ content, edits });

/** Stores a freshly written strategy. The same kind, branch and period while still a DRAFT is rewritten (new version); once approved or rejected it is left alone and returned as it stands. */
export async function saveStrategy(tx: Tx, branchId: string, s: StrategyDraft): Promise<{ strategy: StoredStrategy; kept: boolean }> {
  if (s.state !== 'OK') throw fail('AI_INSUFFICIENT_DATA', s.reason ?? 'not enough data');
  const hash = strategyHash(s, {});
  const ex = (
    await tx.query<Record<string, any>>(`SELECT ${SCOLS} FROM ai.strategy_draft WHERE kind = $1 AND branch_id = $2 AND period_label = $3 FOR UPDATE`, [
      s.kind,
      branchId,
      s.periodLabel,
    ])
  ).rows[0];
  if (ex) {
    if (ex.status !== 'DRAFT') return { strategy: sview(ex), kept: true };
    const r = await tx.query<Record<string, any>>(
      `UPDATE ai.strategy_draft SET content = $2::jsonb, owner_edits = '{}'::jsonb, payload_hash = $3, as_of = $4::date, method_version = $5, version = version + 1 WHERE id = $1 RETURNING ${SCOLS}`,
      [ex.id, JSON.stringify(s), hash, s.asOf, s.methodVersion],
    );
    return { strategy: sview(r.rows[0]!), kept: false };
  }
  const r = await tx.query<Record<string, any>>(
    `INSERT INTO ai.strategy_draft (tenant_id, id, kind, branch_id, period_label, as_of, method_version, content, payload_hash, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6, $7::jsonb, $8, $9) RETURNING ${SCOLS}`,
    [uuidv7(), s.kind, branchId, s.periodLabel, s.asOf, s.methodVersion, JSON.stringify(s), hash, tx.ctx.actorId ?? null],
  );
  return { strategy: sview(r.rows[0]!), kept: false };
}
export async function getStrategy(tx: Tx, id: string, scope: readonly string[] = []): Promise<StoredStrategy> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'strategy not found');
  const x = (await tx.query<Record<string, any>>(`SELECT ${SCOLS} FROM ai.strategy_draft WHERE id = $1`, [id])).rows[0];
  if (!x || (scope.length > 0 && !scope.includes(x.branch_id))) throw fail('NOT_FOUND', 'strategy not found');
  return sview(x);
}
export async function listStrategies(
  tx: Tx,
  f: { kind?: string | undefined; status?: string | undefined; limit?: number | undefined },
  scope: readonly string[] = [],
): Promise<StoredStrategy[]> {
  const r = await tx.query<Record<string, any>>(
    `SELECT ${SCOLS} FROM ai.strategy_draft WHERE ($1::text IS NULL OR kind = $1) AND ($2::text IS NULL OR status = $2) AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))
      ORDER BY created_at DESC, id LIMIT $4`,
    [f.kind ?? null, f.status ?? null, scope.length ? [...scope] : null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map(sview);
}
/** The owner's edits to a DRAFT: a note and the finding areas dropped from the plan. Any edit changes the hash, so an earlier review no longer counts. */
export async function editStrategy(
  tx: Tx,
  id: string,
  body: { notes?: unknown; dropped?: unknown; expectedVersion?: unknown },
  scope: readonly string[] = [],
): Promise<StoredStrategy> {
  const cur = await getStrategy(tx, id, scope);
  if (cur.status !== 'DRAFT') throw fail('VERSION_CONFLICT', `the strategy is already ${cur.status.toLowerCase()}`);
  if (body.expectedVersion !== cur.version) throw fail('VERSION_CONFLICT', `the strategy is at version ${cur.version}; reload it first`);
  const edits: OwnerEdits = {};
  if (body.notes !== undefined) {
    if (typeof body.notes !== 'string' || body.notes.length > 1000) throw fail('VALIDATION_FAILED', 'notes: up to 1000 characters');
    if (body.notes.trim()) edits.notes = body.notes.trim();
  }
  if (body.dropped !== undefined) {
    const areas = new Set(cur.content.findings.map((f) => f.area as string));
    if (!Array.isArray(body.dropped) || body.dropped.some((a) => typeof a !== 'string' || !areas.has(a)))
      throw fail('VALIDATION_FAILED', `dropped: a list of ${[...areas].join(', ')}`);
    if (body.dropped.length) edits.dropped = [...new Set(body.dropped as string[])];
  }
  const r = await tx.query<Record<string, any>>(
    `UPDATE ai.strategy_draft SET owner_edits = $2::jsonb, payload_hash = $3, version = version + 1 WHERE id = $1 RETURNING ${SCOLS}`,
    [id, JSON.stringify(edits), strategyHash(cur.content, edits)],
  );
  await writeAudit(tx, {
    action: 'ai.strategy.edit',
    targetType: 'ai.strategy_draft',
    targetId: id,
    detail: { dropped: edits.dropped ?? [], hasNotes: !!edits.notes },
  });
  return sview(r.rows[0]!);
}
/** The owner approves or rejects what they reviewed: `payloadHash` must be the hash of the content as it stands now. A rejection needs a reason. */
export async function decideStrategy(
  tx: Tx,
  id: string,
  body: { decision?: unknown; payloadHash?: unknown; note?: unknown },
  scope: readonly string[] = [],
): Promise<StoredStrategy> {
  const cur = await getStrategy(tx, id, scope);
  if (body.decision !== 'APPROVE' && body.decision !== 'REJECT') throw fail('VALIDATION_FAILED', 'decision: APPROVE or REJECT');
  if (cur.status !== 'DRAFT') throw fail('VERSION_CONFLICT', `the strategy is already ${cur.status.toLowerCase()}`);
  if (typeof body.payloadHash !== 'string' || body.payloadHash !== cur.payloadHash)
    throw fail('PAYLOAD_CHANGED', 'the strategy changed since you reviewed it; read it again and approve what you see');
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (body.decision === 'REJECT' && note.length < 3) throw fail('VALIDATION_FAILED', 'note: a reason of at least 3 characters is needed to reject');
  if (note.length > 500) throw fail('VALIDATION_FAILED', 'note: up to 500 characters');
  const status = body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  const r = await tx.query<Record<string, any>>(
    `UPDATE ai.strategy_draft SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1 AND status = 'DRAFT' RETURNING ${SCOLS}`,
    [id, status, actor(tx), note || null],
  );
  if (!r.rows[0]) throw fail('VERSION_CONFLICT', 'the strategy was decided by someone else just now');
  await writeAudit(tx, {
    action: `ai.strategy.${status.toLowerCase()}`,
    targetType: 'ai.strategy_draft',
    targetId: id,
    detail: { kind: cur.kind, period: cur.periodLabel, payloadHash: cur.payloadHash },
  });
  return sview(r.rows[0]);
}
