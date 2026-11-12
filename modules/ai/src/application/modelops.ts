// Model operations records (UC-373 accuracy over time, UC-387 comparison history and promotion approval). Persists in schema `ai` only.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import type { Accuracy } from '../domain/monitoring.ts';
import type { Comparison } from '../domain/champion.ts';
import { MODEL_VERSION } from './recommendations.ts';

const fail = (code: string, message: string): DomainError => new DomainError(code, message);
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};

// ---- UC-373 franchise-wide accuracy ----------------------------------------------------------------------------------------------------------------------------
export interface ProductAccuracy {
  skuId: string;
  skuName: string;
  accuracy: Accuracy;
}
export interface BranchAccuracy {
  products: number;
  measured: number;
  /** Error pooled over every measured fold of every product (sum of absolute errors over sum of actuals), so a big product weighs more than a small one. */
  wape: number | null;
  naiveWape: number | null;
  /** Share (percent) of measured products where the baseline was at least as good as "same as last period". */
  beatsNaivePct: number | null;
  worst: { skuId: string; skuName: string; wape: number }[];
  notMeasured: number;
}
/** Rolls the per-product back-tests up to a branch figure. Products that could not be measured are counted, not hidden, and never counted as perfect. */
export function summariseAccuracy(items: readonly ProductAccuracy[]): BranchAccuracy {
  const ok = items.filter((i) => i.accuracy.state === 'OK' && i.accuracy.wape !== null);
  let abs = 0;
  let nabs = 0;
  let sum = 0;
  for (const i of items) {
    if (i.accuracy.state !== 'OK') continue;
    for (const f of i.accuracy.foldDetail) {
      abs += Math.abs(f.actual - f.forecast);
      nabs += Math.abs(f.actual - f.naive);
      sum += Math.abs(f.actual);
    }
  }
  const r4 = (n: number): number => Math.round(n * 10000) / 10000;
  const beats = ok.filter((i) => i.accuracy.beatsNaive === true).length;
  return {
    products: items.length,
    measured: ok.length,
    wape: sum === 0 ? null : r4(abs / sum),
    naiveWape: sum === 0 ? null : r4(nabs / sum),
    beatsNaivePct: ok.length === 0 ? null : Math.round((beats / ok.length) * 1000) / 10,
    worst: [...ok]
      .sort((a, b) => (b.accuracy.wape as number) - (a.accuracy.wape as number))
      .slice(0, 5)
      .map((i) => ({ skuId: i.skuId, skuName: i.skuName, wape: i.accuracy.wape as number })),
    notMeasured: items.length - ok.length,
  };
}
export interface AccuracySnapshot {
  id: string;
  branchId: string;
  takenOn: string;
  products: number;
  wape: number | null;
  naiveWape: number | null;
  beatsNaivePct: number | null;
  modelVersion: string;
}
/** One snapshot per branch per day (a second call the same day replaces it), so the trend has one point a day. */
export async function saveAccuracySnapshot(tx: Tx, branchId: string, today: string, s: BranchAccuracy): Promise<void> {
  if (!UUID_RE.test(branchId)) throw fail('VALIDATION_FAILED', 'branchId: must be an id');
  await tx.query(
    `INSERT INTO ai.accuracy_snapshot (tenant_id, id, branch_id, taken_on, products, wape, naive_wape, beats_naive_pct, model_version, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3::date, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (tenant_id, branch_id, taken_on) DO UPDATE SET products = $4, wape = $5, naive_wape = $6, beats_naive_pct = $7, model_version = $8, created_by = $9, created_at = now()`,
    [uuidv7(), branchId, today, s.measured, s.wape, s.naiveWape, s.beatsNaivePct, MODEL_VERSION, tx.ctx.actorId ?? null],
  );
}
export async function accuracyHistory(tx: Tx, branchId: string, days = 90): Promise<AccuracySnapshot[]> {
  if (!UUID_RE.test(branchId)) throw fail('VALIDATION_FAILED', 'branch: must be an id');
  const r = await tx.query<Record<string, any>>(
    `SELECT id, branch_id, to_char(taken_on,'YYYY-MM-DD') AS taken_on, products, wape::float8 AS wape, naive_wape::float8 AS naive_wape, beats_naive_pct::float8 AS beats, model_version
       FROM ai.accuracy_snapshot WHERE branch_id = $1 AND taken_on > (now() AT TIME ZONE 'Asia/Kolkata')::date - $2::int ORDER BY taken_on`,
    [branchId, Math.min(Math.max(days, 1), 730)],
  );
  return r.rows.map((x) => ({
    id: x.id,
    branchId: x.branch_id,
    takenOn: x.taken_on,
    products: x.products,
    wape: x.wape,
    naiveWape: x.naive_wape,
    beatsNaivePct: x.beats,
    modelVersion: x.model_version,
  }));
}

// ---- UC-387 comparison history and promotion --------------------------------------------------------------------------------------------------------------------
export interface StoredComparison {
  id: string;
  subjectRef: string;
  branchId: string;
  folds: number;
  decision: string;
  best: string | null;
  scores: unknown;
  createdAt: string;
}
export async function saveComparison(tx: Tx, subjectRef: string, branchId: string, c: Comparison): Promise<StoredComparison> {
  if (c.state !== 'OK' || c.decision === null) throw fail('NO_RECOMMENDATION', c.reason ?? 'the methods could not be compared');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.model_comparison (tenant_id, id, subject_ref, branch_id, folds, decision, best, scores, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
    [id, subjectRef, branchId, c.folds, c.decision, c.best, JSON.stringify(c.scores), tx.ctx.actorId ?? null],
  );
  return getComparison(tx, id);
}
const cview = (x: Record<string, any>): StoredComparison => ({
  id: x.id,
  subjectRef: x.subject_ref,
  branchId: x.branch_id,
  folds: x.folds,
  decision: x.decision,
  best: x.best,
  scores: x.scores,
  createdAt: new Date(x.created_at).toISOString(),
});
export async function getComparison(tx: Tx, id: string): Promise<StoredComparison> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'comparison not found');
  const r = await tx.query(`SELECT id, subject_ref, branch_id, folds, decision, best, scores, created_at FROM ai.model_comparison WHERE id = $1`, [id]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'comparison not found');
  return cview(r.rows[0]);
}
export async function comparisonHistory(tx: Tx, f: { subjectRef?: string | undefined; limit?: number | undefined }): Promise<StoredComparison[]> {
  const r = await tx.query(
    `SELECT id, subject_ref, branch_id, folds, decision, best, scores, created_at FROM ai.model_comparison WHERE ($1::text IS NULL OR subject_ref = $1) ORDER BY created_at DESC, id LIMIT $2`,
    [f.subjectRef ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map(cview);
}
export interface Promotion {
  id: string;
  comparisonId: string;
  methodId: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  proposedBy: string;
  decidedBy: string | null;
  note: string | null;
  createdAt: string;
  decidedAt: string | null;
}
const pview = (x: Record<string, any>): Promotion => ({
  id: x.id,
  comparisonId: x.comparison_id,
  methodId: x.method_id,
  status: x.status,
  proposedBy: x.proposed_by,
  decidedBy: x.decided_by,
  note: x.note,
  createdAt: new Date(x.created_at).toISOString(),
  decidedAt: x.decided_at ? new Date(x.decided_at).toISOString() : null,
});
const PCOLS = `id, comparison_id, method_id, status, proposed_by, decided_by, note, created_at, decided_at`;
/** A person proposes adopting the challenger that a stored comparison named. Only the best method of a REVIEW_CHALLENGER comparison can be proposed. */
export async function proposePromotion(tx: Tx, comparisonId: string): Promise<Promotion> {
  const c = await getComparison(tx, comparisonId);
  if (c.decision !== 'REVIEW_CHALLENGER' || !c.best) throw fail('INVALID_TRANSITION', 'this comparison found no challenger clearly better than the baseline');
  const open = await tx.query(`SELECT 1 FROM ai.model_promotion WHERE comparison_id = $1 AND status = 'PROPOSED'`, [comparisonId]);
  if (open.rows[0]) throw fail('ALREADY_OPEN', 'a promotion is already waiting for a decision on this comparison');
  const id = uuidv7();
  await tx.query(`INSERT INTO ai.model_promotion (tenant_id, id, comparison_id, method_id, proposed_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    id,
    comparisonId,
    c.best,
    actor(tx),
  ]);
  await writeAudit(tx, { action: 'ai.promotion.propose', targetType: 'ai.model_promotion', targetId: id, detail: { method: c.best } });
  return getPromotion(tx, id);
}
export async function getPromotion(tx: Tx, id: string): Promise<Promotion> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'promotion not found');
  const r = await tx.query(`SELECT ${PCOLS} FROM ai.model_promotion WHERE id = $1`, [id]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'promotion not found');
  return pview(r.rows[0]);
}
export async function listPromotions(tx: Tx, status?: string): Promise<Promotion[]> {
  const r = await tx.query(`SELECT ${PCOLS} FROM ai.model_promotion WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC, id LIMIT 100`, [
    status ?? null,
  ]);
  return r.rows.map(pview);
}
/** A DIFFERENT person decides (also a database CHECK). The record is the approval; nothing is switched here, so adopting the method stays a deliberate release step (D14). */
export async function decidePromotion(tx: Tx, id: string, body: { decision?: unknown; note?: unknown }): Promise<Promotion> {
  if (body.decision !== 'APPROVED' && body.decision !== 'REJECTED') throw fail('VALIDATION_FAILED', 'decision: APPROVED or REJECTED');
  if (typeof body.note !== 'string' || body.note.trim().length < 3 || body.note.length > 500)
    throw fail('VALIDATION_FAILED', 'note: a reason of 3 to 500 characters is required');
  const r = await tx.query(`SELECT ${PCOLS} FROM ai.model_promotion WHERE id = $1 FOR UPDATE`, [
    UUID_RE.test(id) ? id : '00000000-0000-0000-0000-000000000000',
  ]);
  const p = r.rows[0];
  if (!p) throw fail('NOT_FOUND', 'promotion not found');
  if (p.status !== 'PROPOSED') throw fail('INVALID_TRANSITION', `the promotion is ${p.status}`);
  if (p.proposed_by === actor(tx)) throw fail('APPROVAL_SAME_PERSON', 'the person who proposed the promotion cannot decide it');
  await tx.query(`UPDATE ai.model_promotion SET status = $2, decided_by = $3, note = $4, decided_at = now() WHERE id = $1`, [
    id,
    body.decision,
    actor(tx),
    body.note.trim(),
  ]);
  await writeAudit(tx, {
    action: 'ai.promotion.' + body.decision.toLowerCase(),
    targetType: 'ai.model_promotion',
    targetId: id,
    detail: { method: p.method_id, note: body.note.trim() },
  });
  return getPromotion(tx, id);
}
