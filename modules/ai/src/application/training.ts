// UC-G13 staff training assistant: the franchise's curated training texts, extractive answers (quoted passages with source and version), quizzes and the completion log. Persists in schema `ai`
// only. The AI invents nothing: with no training text the answer is "no training material yet". Managing the texts is the owner's (ai.governance.manage); asking and quizzes are for every staff member.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { gradeQuiz, makeQuiz, publicQuiz, rankPassages } from '../domain/training.ts';
import type { Hit, TrainingDoc } from '../domain/training.ts';

const fail = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const notFound = (): DomainError => new DomainError('NOT_FOUND', 'training item not found');
export const TRAINING_CATEGORIES = ['SOP', 'PRODUCT', 'SAFETY', 'BILLING', 'COMPLIANCE', 'OTHER'] as const;

export interface TrainingItem extends TrainingDoc {
  category: string;
  status: 'ACTIVE' | 'RETIRED';
  updatedAt: string;
}
const COLS = `id, title, category, source, version, body, status, updated_at`;
const view = (x: Record<string, any>): TrainingItem => ({
  id: x.id,
  title: x.title,
  category: x.category,
  source: x.source,
  version: x.version,
  body: x.body,
  status: x.status,
  updatedAt: new Date(x.updated_at).toISOString(),
});

export async function listTrainingItems(tx: Tx, includeRetired = false): Promise<TrainingItem[]> {
  const r = await tx.query(`SELECT ${COLS} FROM ai.training_item WHERE ($1 OR status = 'ACTIVE') ORDER BY title, id LIMIT 500`, [includeRetired]);
  return r.rows.map(view);
}
async function load(tx: Tx, id: string, lock = false): Promise<TrainingItem> {
  if (!UUID_RE.test(id)) throw notFound();
  const r = await tx.query(`SELECT ${COLS} FROM ai.training_item WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw notFound();
  return view(r.rows[0]);
}
export const getTrainingItem = (tx: Tx, id: string): Promise<TrainingItem> => load(tx, id);

const text = (b: Record<string, unknown>, k: string, min: number, max: number, required: boolean): string | undefined => {
  const v = b[k];
  if (v === undefined) {
    if (required) throw fail(k, 'is required');
    return undefined;
  }
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) throw fail(k, `${min} to ${max} characters`);
  return v.trim();
};
function checkKeys(b: Record<string, unknown>, ok: string[]): void {
  for (const k of Object.keys(b)) if (!ok.includes(k)) throw fail(k, 'is not a known field');
}

/** Adds a training text (version 1). */
export async function createTrainingItem(tx: Tx, body: Record<string, unknown>): Promise<TrainingItem> {
  checkKeys(body, ['title', 'category', 'source', 'body']);
  const title = text(body, 'title', 3, 150, true)!;
  const source = text(body, 'source', 2, 200, true)!;
  const content = text(body, 'body', 20, 20000, true)!;
  const category = body.category === undefined ? 'SOP' : body.category;
  if (typeof category !== 'string' || !(TRAINING_CATEGORIES as readonly string[]).includes(category))
    throw fail('category', `one of ${TRAINING_CATEGORIES.join(', ')}`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.training_item (tenant_id, id, title, category, source, body, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [id, title, category, source, content, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'ai.training_item.create', targetType: 'ai.training_item', targetId: id, detail: { title, source, category } });
  return load(tx, id);
}

/** Changes a training text. A change of the text, title or source raises the version (answers and completions always name the version they used). */
export async function updateTrainingItem(tx: Tx, id: string, body: Record<string, unknown>, expectedVersion: number): Promise<TrainingItem> {
  checkKeys(body, ['title', 'category', 'source', 'body', 'status']);
  const cur = await load(tx, id, true);
  if (cur.version !== expectedVersion) throw new DomainError('VERSION_CONFLICT', 'the training text was changed by someone else; reload and try again');
  const title = text(body, 'title', 3, 150, false) ?? cur.title;
  const source = text(body, 'source', 2, 200, false) ?? cur.source;
  const content = text(body, 'body', 20, 20000, false) ?? cur.body;
  const category = body.category === undefined ? cur.category : body.category;
  if (typeof category !== 'string' || !(TRAINING_CATEGORIES as readonly string[]).includes(category))
    throw fail('category', `one of ${TRAINING_CATEGORIES.join(', ')}`);
  const status = body.status === undefined ? cur.status : body.status;
  if (status !== 'ACTIVE' && status !== 'RETIRED') throw fail('status', 'ACTIVE or RETIRED');
  const changed = title !== cur.title || source !== cur.source || content !== cur.body;
  await tx.query(
    `UPDATE ai.training_item SET title = $2, category = $3, source = $4, body = $5, status = $6, version = version + $7, updated_by = $8, updated_at = now() WHERE id = $1`,
    [id, title, category, source, content, status, changed ? 1 : 0, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'ai.training_item.update', targetType: 'ai.training_item', targetId: id, detail: { changed, status } });
  return load(tx, id);
}

export interface TrainingAnswer {
  question: string;
  found: boolean;
  message: string;
  passages: Pick<Hit, 'itemId' | 'title' | 'source' | 'version' | 'text' | 'score'>[];
}
/** Extractive answer: the best passages of the active texts, quoted with their source and version. No material, or nothing that matches, is said plainly. */
export async function askTraining(tx: Tx, question: unknown): Promise<TrainingAnswer> {
  if (typeof question !== 'string' || question.trim().length < 2 || question.length > 300) throw fail('question', '2 to 300 characters');
  const items = await listTrainingItems(tx);
  if (items.length === 0)
    return { question, found: false, message: 'There is no training material yet. Ask the owner to add the franchise SOPs.', passages: [] };
  const hits = rankPassages(question, items, 3);
  if (hits.length === 0) return { question, found: false, message: 'Nothing in the training material matches this question. Ask your manager.', passages: [] };
  return {
    question,
    found: true,
    message: 'From the franchise training material (quoted, not rewritten):',
    passages: hits.map(({ itemId, title, source, version, text: t, score }) => ({ itemId, title, source, version, text: t, score })),
  };
}

export async function trainingQuiz(
  tx: Tx,
  id: string,
): Promise<{ itemId: string; title: string; version: number; questions: ReturnType<typeof publicQuiz>; message: string | null }> {
  const it = await load(tx, id);
  if (it.status !== 'ACTIVE') throw notFound();
  const qs = makeQuiz(it);
  return {
    itemId: it.id,
    title: it.title,
    version: it.version,
    questions: publicQuiz(qs),
    message: qs.length === 0 ? 'This text is too short to make a quiz from.' : null,
  };
}

export interface Completion {
  id: string;
  itemId: string;
  title: string;
  itemVersion: number;
  userId: string;
  score: number;
  total: number;
  passed: boolean;
  completedAt: string;
}
/** Grades the answers against the quiz of the CURRENT version and logs the result for the person who took it. */
export async function submitTrainingQuiz(tx: Tx, id: string, answers: unknown): Promise<Completion> {
  if (
    !Array.isArray(answers) ||
    answers.length > 20 ||
    !answers.every(
      (a) =>
        typeof a === 'object' &&
        a !== null &&
        Number.isInteger((a as any).id) &&
        Number.isInteger((a as any).option) &&
        (a as any).option >= 0 &&
        (a as any).option < 6,
    )
  )
    throw fail('answers', 'a list of {id, option}');
  const it = await load(tx, id);
  if (it.status !== 'ACTIVE') throw notFound();
  const qs = makeQuiz(it);
  if (qs.length === 0) throw new DomainError('QUIZ_NOT_AVAILABLE', 'this text is too short to make a quiz from');
  const g = gradeQuiz(qs, answers as { id: number; option: number }[]);
  const cid = uuidv7();
  await tx.query(
    `INSERT INTO ai.training_completion (tenant_id, id, item_id, item_version, user_id, score, total, passed) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [cid, id, it.version, tx.ctx.actorId, g.score, g.total, g.passed],
  );
  await writeAudit(tx, {
    action: 'ai.training_quiz.submit',
    targetType: 'ai.training_item',
    targetId: id,
    detail: { version: it.version, score: g.score, total: g.total },
  });
  return { id: cid, itemId: id, title: it.title, itemVersion: it.version, userId: tx.ctx.actorId ?? '', ...g, completedAt: new Date().toISOString() };
}

/** The log: a person sees their own; the owner (`all`) sees everyone's. */
export async function listCompletions(tx: Tx, all: boolean): Promise<Completion[]> {
  const r = await tx.query(
    `SELECT c.id, c.item_id, i.title, c.item_version, c.user_id, c.score, c.total, c.passed, c.completed_at
       FROM ai.training_completion c JOIN ai.training_item i ON i.tenant_id = c.tenant_id AND i.id = c.item_id
      WHERE ($1 OR c.user_id = $2) ORDER BY c.completed_at DESC, c.id DESC LIMIT 300`,
    [all, tx.ctx.actorId],
  );
  return r.rows.map((x) => ({
    id: x.id,
    itemId: x.item_id,
    title: x.title,
    itemVersion: x.item_version,
    userId: x.user_id,
    score: x.score,
    total: x.total,
    passed: x.passed,
    completedAt: new Date(x.completed_at).toISOString(),
  }));
}
