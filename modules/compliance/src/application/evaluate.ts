import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { conditionMatches } from './rules.ts';
import type { Outcome, RuleCondition } from './rules.ts';
import { assertId, audit, emit, notFound, today } from './common.ts';

// UC-330 / UC-207 restricted-transaction validation. The evaluator reads the rule versions IN FORCE on the document date, decides, and stores an immutable record with the rule id and version of
// every decision, so any outcome can be reproduced later. An override needs the permission AND a reason, and only works when every blocking decision is marked overridable.

export interface EvalInput {
  subject: 'SALE' | 'PURCHASE' | 'ORDER' | 'CHECK';
  onDate: string;
  branchId?: string | null;
  skuId?: string | null;
  customerId?: string | null;
  qty?: string | null;
  regulatedType?: string | null;
  categoryId?: string | null;
  farmerRef?: string | null;
  docType?: string | null;
  docId?: string | null;
  /** Set only when the caller holds compliance.override. */
  override?: { canOverride: boolean; reason: string } | undefined;
  userId?: string | undefined;
}
export interface Decision {
  source: 'RULE';
  ruleId: string;
  ruleCode: string;
  version: number;
  outcome: Outcome;
  message: string;
  legalSource: string;
  overridable: boolean;
}
export interface Evaluation {
  id: string;
  outcome: Outcome;
  allowed: boolean;
  overridden: boolean;
  decisions: Decision[];
  reasons: string[];
}
const RANK: Record<Outcome, number> = { ALLOW: 0, REQUIRE_DOCUMENT: 1, REQUIRE_APPROVAL: 2, BLOCK: 3 };

export async function evaluateTransaction(tx: Tx, i: EvalInput): Promise<Evaluation> {
  const subj = i.subject === 'CHECK' ? null : i.subject;
  const rules = await tx.query(
    `SELECT v.rule_id::text, r.code, r.legal_source, v.version, v.condition, v.outcome, v.message, v.overridable
       FROM compliance.rule_version v JOIN compliance.rule r ON r.tenant_id = v.tenant_id AND r.id = v.rule_id
      WHERE v.status = 'APPROVED' AND v.effective_from <= $1::date AND (v.effective_to IS NULL OR v.effective_to >= $1::date) AND ($2::text IS NULL OR r.subject = $2) ORDER BY r.code`,
    [i.onDate, subj],
  );
  const decisions: Decision[] = [];
  for (const x of rules.rows)
    if (
      conditionMatches(x.condition as RuleCondition, {
        regulatedType: i.regulatedType ?? null,
        skuId: i.skuId ?? null,
        categoryId: i.categoryId ?? null,
        qty: i.qty ?? null,
        hasCustomer: !!i.customerId,
        hasFarmerRef: !!i.farmerRef?.trim(),
      })
    )
      decisions.push({
        source: 'RULE',
        ruleId: x.rule_id,
        ruleCode: x.code,
        version: x.version,
        outcome: x.outcome,
        message: x.message,
        legalSource: x.legal_source,
        overridable: x.overridable,
      });
  let outcome: Outcome = 'ALLOW';
  for (const d of decisions) if (RANK[d.outcome] > RANK[outcome]) outcome = d.outcome;
  const stopping = decisions.filter((d) => d.outcome !== 'ALLOW');
  const canOverride = !!i.override?.canOverride && (i.override.reason?.trim().length ?? 0) >= 3 && stopping.length > 0 && stopping.every((d) => d.overridable);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.evaluation_record (tenant_id, id, subject, doc_type, doc_id, branch_id, sku_id, customer_id, qty, on_date, outcome, decisions, overridden_by, override_reason, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::numeric, $9::date, $10, $11::jsonb, $12, $13, $14)`,
    [
      id,
      i.subject,
      i.docType ?? null,
      i.docId ?? null,
      i.branchId ?? null,
      i.skuId ?? null,
      i.customerId ?? null,
      i.qty ?? null,
      i.onDate,
      outcome,
      JSON.stringify(decisions),
      canOverride ? (i.userId ?? null) : null,
      canOverride ? i.override!.reason.trim() : null,
      i.userId ?? null,
    ],
  );
  if (outcome !== 'ALLOW') await emit(tx, 'compliance.evaluation_record', id, 'RestrictionEvaluated', { evaluationId: id, outcome, overridden: canOverride });
  if (canOverride) await audit(tx, 'compliance.evaluation.override', 'compliance.evaluation_record', id, { rules: stopping.map((d) => d.ruleCode) });
  return { id, outcome, allowed: outcome === 'ALLOW' || canOverride, overridden: canOverride, decisions, reasons: stopping.map((d) => d.message) };
}
/** Throws the first stopping decision as a DomainError (COMPLIANCE_BLOCKED / COMPLIANCE_APPROVAL_REQUIRED / COMPLIANCE_DOCUMENT_REQUIRED) unless overridden. The record is stored either way. */
export async function enforce(tx: Tx, i: EvalInput): Promise<Evaluation> {
  const e = await evaluateTransaction(tx, i);
  if (!e.allowed) {
    const code =
      e.outcome === 'BLOCK' ? 'COMPLIANCE_BLOCKED' : e.outcome === 'REQUIRE_APPROVAL' ? 'COMPLIANCE_APPROVAL_REQUIRED' : 'COMPLIANCE_DOCUMENT_REQUIRED';
    throw new DomainError(code, e.reasons.join('; '), { evaluationId: e.id, decisions: e.decisions });
  }
  return e;
}
/** Attach the document an evaluation was made for (allowed once by the database). */
export async function attachDocument(tx: Tx, evaluationId: string, docType: string, docId: string): Promise<void> {
  assertId(evaluationId, 'evaluation');
  await tx.query(`UPDATE compliance.evaluation_record SET doc_type = $2, doc_id = $3 WHERE id = $1 AND doc_id IS NULL`, [evaluationId, docType, docId]);
}

export interface EvaluationView {
  id: string;
  subject: string;
  docType: string | null;
  docId: string | null;
  branchId: string | null;
  skuId: string | null;
  qty: string | null;
  onDate: string;
  outcome: Outcome;
  decisions: Decision[];
  overriddenBy: string | null;
  overrideReason: string | null;
  createdAt: string;
}
const COLS = `id::text, subject, doc_type, doc_id::text, branch_id::text, sku_id::text, qty::text, to_char(on_date,'YYYY-MM-DD') AS d, outcome, decisions, overridden_by::text, override_reason, created_at`;
const view = (x: Record<string, unknown>): EvaluationView => ({
  id: x.id as string,
  subject: x.subject as string,
  docType: (x.doc_type as string | null) ?? null,
  docId: (x.doc_id as string | null) ?? null,
  branchId: (x.branch_id as string | null) ?? null,
  skuId: (x.sku_id as string | null) ?? null,
  qty: (x.qty as string | null) ?? null,
  onDate: x.d as string,
  outcome: x.outcome as Outcome,
  decisions: x.decisions as Decision[],
  overriddenBy: (x.overridden_by as string | null) ?? null,
  overrideReason: (x.override_reason as string | null) ?? null,
  createdAt: (x.created_at as Date).toISOString(),
});
export async function listEvaluations(
  tx: Tx,
  f: { from?: string; to?: string; outcome?: string; overriddenOnly?: boolean; skuId?: string; limit?: number } = {},
): Promise<EvaluationView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.evaluation_record WHERE ($1::date IS NULL OR on_date >= $1) AND ($2::date IS NULL OR on_date <= $2) AND ($3::text IS NULL OR outcome = $3)
        AND (NOT $4::boolean OR overridden_by IS NOT NULL) AND ($5::uuid IS NULL OR sku_id = $5) ORDER BY created_at DESC LIMIT $6`,
    [f.from ?? null, f.to ?? null, f.outcome ?? null, f.overriddenOnly ?? false, f.skuId ?? null, Math.min(f.limit ?? 200, 500)],
  );
  return r.rows.map(view);
}
export async function getEvaluation(tx: Tx, id: string): Promise<EvaluationView> {
  assertId(id, 'evaluation');
  const r = await tx.query(`SELECT ${COLS} FROM compliance.evaluation_record WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('evaluation');
  return view(r.rows[0]);
}
/** UC-207 acceptance: the override report - every sale that went through on an override, with the reason and who did it. */
export async function overrideReport(tx: Tx, f: { from: string; to: string }): Promise<{ rows: EvaluationView[]; count: number }> {
  const rows = await listEvaluations(tx, { from: f.from, to: f.to, overriddenOnly: true, limit: 500 });
  return { rows, count: rows.length };
}
/** Dry run for the screen: same decision, nothing stored. */
export async function checkOnly(tx: Tx, body: unknown): Promise<{ outcome: Outcome; decisions: Decision[] }> {
  const r = new Reader(body, ['subject', 'onDate', 'skuId', 'qty', 'regulatedType', 'categoryId', 'customerId', 'farmerRef']);
  const subject = r.oneOf('subject', ['SALE', 'PURCHASE', 'ORDER'] as const, true);
  const onDate = r.date('onDate') ?? (await today(tx));
  const skuId = r.uuid('skuId', { nullable: true });
  const qty = r.decimal('qty', { dp: 6, nullable: true });
  const regulatedType = r.str('regulatedType', { min: 1, max: 20, nullable: true });
  const categoryId = r.uuid('categoryId', { nullable: true });
  const customerId = r.uuid('customerId', { nullable: true });
  const farmerRef = r.str('farmerRef', { min: 1, max: 100, nullable: true });
  r.done();
  const rules = await tx.query(
    `SELECT v.rule_id::text, r.code, r.legal_source, v.version, v.condition, v.outcome, v.message, v.overridable FROM compliance.rule_version v JOIN compliance.rule r ON r.tenant_id = v.tenant_id AND r.id = v.rule_id
      WHERE v.status = 'APPROVED' AND v.effective_from <= $1::date AND (v.effective_to IS NULL OR v.effective_to >= $1::date) AND r.subject = $2`,
    [onDate, subject],
  );
  const decisions: Decision[] = [];
  for (const x of rules.rows)
    if (
      conditionMatches(x.condition as RuleCondition, {
        regulatedType: regulatedType ?? null,
        skuId: skuId ?? null,
        categoryId: categoryId ?? null,
        qty: qty ?? null,
        hasCustomer: !!customerId,
        hasFarmerRef: !!farmerRef,
      })
    )
      decisions.push({
        source: 'RULE',
        ruleId: x.rule_id,
        ruleCode: x.code,
        version: x.version,
        outcome: x.outcome,
        message: x.message,
        legalSource: x.legal_source,
        overridable: x.overridable,
      });
  let outcome: Outcome = 'ALLOW';
  for (const d of decisions) if (RANK[d.outcome] > RANK[outcome]) outcome = d.outcome;
  return { outcome, decisions };
}
