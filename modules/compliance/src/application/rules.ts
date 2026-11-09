import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, notFound, today } from './common.ts';

// UC-329 jurisdiction rules as versioned, effective-dated DATA. A rule never changes in place: a change is a new version (DRAFT -> tested -> SUBMITTED -> APPROVED by a DIFFERENT person).
// A version is in force from its effective date until retired or superseded; rollback re-activates an earlier version. Every rule names the register entry (D3101) that backs it.

export type Outcome = 'ALLOW' | 'BLOCK' | 'REQUIRE_APPROVAL' | 'REQUIRE_DOCUMENT';
export const OUTCOMES: readonly Outcome[] = ['ALLOW', 'BLOCK', 'REQUIRE_APPROVAL', 'REQUIRE_DOCUMENT'];
export interface RuleFacts {
  regulatedType?: string | null;
  skuId?: string | null;
  categoryId?: string | null;
  qty?: string | null;
  hasCustomer?: boolean;
  hasFarmerRef?: boolean;
}
export interface RuleCondition {
  regulatedType?: string;
  skuId?: string;
  categoryId?: string;
  qtyOver?: string;
  customerRequired?: boolean;
  farmerRefRequired?: boolean;
}
const COND_KEYS = ['regulatedType', 'skuId', 'categoryId', 'qtyOver', 'customerRequired', 'farmerRefRequired'] as const;

/** Does the condition hold for the facts? Every key given must match; an empty condition always matches. `customerRequired` / `farmerRefRequired` match when that piece is MISSING. */
export function conditionMatches(c: RuleCondition, f: RuleFacts): boolean {
  if (c.regulatedType !== undefined && c.regulatedType !== f.regulatedType) return false;
  if (c.skuId !== undefined && c.skuId !== f.skuId) return false;
  if (c.categoryId !== undefined && c.categoryId !== f.categoryId) return false;
  if (c.qtyOver !== undefined && !(f.qty != null && Number(f.qty) > Number(c.qtyOver))) return false;
  if (c.customerRequired === true && f.hasCustomer === true) return false;
  if (c.farmerRefRequired === true && f.hasFarmerRef === true) return false;
  return true;
}
function parseCondition(r: Reader, key: string): RuleCondition {
  const raw = r.body[key];
  const out: RuleCondition = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    r.fail(key, 'must be an object');
    return out;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(COND_KEYS as readonly string[]).includes(k)) r.fail(key, `${k} is not a known condition (${COND_KEYS.join(', ')})`);
    else if (k === 'customerRequired' || k === 'farmerRefRequired') {
      if (typeof v !== 'boolean') r.fail(key, `${k} must be true or false`);
      else out[k] = v;
    } else if (k === 'qtyOver') {
      if (typeof v !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(v)) r.fail(key, 'qtyOver must be a number as text');
      else out.qtyOver = v;
    } else if (typeof v !== 'string' || v.length < 1 || v.length > 80) r.fail(key, `${k} must be text`);
    else (out as Record<string, string>)[k] = v;
  }
  if (!Object.keys(out).length && !r.errs.length) r.fail(key, 'needs at least one condition');
  return out;
}
interface TestCase {
  facts: RuleFacts;
  expect: 'MATCH' | 'NO_MATCH';
}
function parseTests(r: Reader, key: string): TestCase[] {
  const arr = r.arr(key, 50) ?? [];
  const out: TestCase[] = [];
  arr.forEach((t, i) => {
    const o = t as { facts?: RuleFacts; expect?: string };
    if (typeof o !== 'object' || o === null || typeof o.facts !== 'object' || o.facts === null || (o.expect !== 'MATCH' && o.expect !== 'NO_MATCH'))
      r.fail(key, `case ${i + 1} needs facts and expect MATCH or NO_MATCH`);
    else out.push({ facts: o.facts, expect: o.expect });
  });
  return out;
}

export interface RuleVersionView {
  id: string;
  ruleId: string;
  code: string;
  name: string;
  subject: string;
  jurisdiction: string;
  legalSource: string;
  version: number;
  condition: RuleCondition;
  outcome: Outcome;
  message: string;
  overridable: boolean;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'RETIRED';
  testedOk: boolean;
  createdBy: string | null;
  approvedBy: string | null;
  inForce: boolean;
}
const Q = `SELECT v.id::text, v.rule_id::text, r.code, r.name, r.subject, r.jurisdiction, r.legal_source, v.version, v.condition, v.outcome, v.message, v.overridable,
       to_char(v.effective_from,'YYYY-MM-DD') AS ef, to_char(v.effective_to,'YYYY-MM-DD') AS et, v.status, v.tested_ok, v.created_by::text, v.approved_by::text,
       (v.status = 'APPROVED' AND v.effective_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date AND (v.effective_to IS NULL OR v.effective_to >= (now() AT TIME ZONE 'Asia/Kolkata')::date)) AS in_force
  FROM compliance.rule_version v JOIN compliance.rule r ON r.tenant_id = v.tenant_id AND r.id = v.rule_id`;
const view = (x: Record<string, unknown>): RuleVersionView => ({
  id: x.id as string,
  ruleId: x.rule_id as string,
  code: x.code as string,
  name: x.name as string,
  subject: x.subject as string,
  jurisdiction: x.jurisdiction as string,
  legalSource: x.legal_source as string,
  version: x.version as number,
  condition: x.condition as RuleCondition,
  outcome: x.outcome as Outcome,
  message: x.message as string,
  overridable: x.overridable as boolean,
  effectiveFrom: x.ef as string,
  effectiveTo: (x.et as string | null) ?? null,
  status: x.status as RuleVersionView['status'],
  testedOk: x.tested_ok as boolean,
  createdBy: (x.created_by as string | null) ?? null,
  approvedBy: (x.approved_by as string | null) ?? null,
  inForce: x.in_force as boolean,
});
export async function listRules(tx: Tx, f: { subject?: string; status?: string } = {}): Promise<RuleVersionView[]> {
  const r = await tx.query(`${Q} WHERE ($1::text IS NULL OR r.subject = $1) AND ($2::text IS NULL OR v.status = $2) ORDER BY r.code, v.version DESC`, [
    f.subject ?? null,
    f.status ?? null,
  ]);
  return r.rows.map(view);
}
export async function getRuleVersion(tx: Tx, id: string): Promise<RuleVersionView> {
  assertId(id, 'rule version');
  const r = await tx.query(`${Q} WHERE v.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('rule version');
  return view(r.rows[0]);
}

const VERSION_FIELDS = ['condition', 'outcome', 'message', 'overridable', 'effectiveFrom', 'effectiveTo', 'testCases'] as const;
function parseVersion(r: Reader) {
  const condition = parseCondition(r, 'condition');
  const outcome = r.oneOf('outcome', OUTCOMES, true);
  const message = r.str('message', { min: 2, max: 300, required: true });
  const overridable = r.bool('overridable') ?? false;
  const effectiveFrom = r.date('effectiveFrom', { required: true });
  const effectiveTo = r.date('effectiveTo', { nullable: true });
  const tests = r.has('testCases') ? parseTests(r, 'testCases') : [];
  if (effectiveFrom && effectiveTo && effectiveTo < effectiveFrom) r.fail('effectiveTo', 'cannot be before effectiveFrom');
  if (outcome === 'ALLOW' && overridable) r.fail('overridable', 'an ALLOW outcome has nothing to override');
  r.done();
  return { condition, outcome: outcome!, message: message!, overridable, effectiveFrom: effectiveFrom!, effectiveTo: effectiveTo ?? null, tests };
}
async function insertVersion(tx: Tx, ruleId: string, version: number, v: ReturnType<typeof parseVersion>, userId: string | undefined): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.rule_version (tenant_id, id, rule_id, version, condition, outcome, message, overridable, effective_from, effective_to, test_cases, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4::jsonb, $5, $6, $7, $8::date, $9::date, $10::jsonb, $11)`,
    [
      id,
      ruleId,
      version,
      JSON.stringify(v.condition),
      v.outcome,
      v.message,
      v.overridable,
      v.effectiveFrom,
      v.effectiveTo,
      JSON.stringify(v.tests),
      userId ?? null,
    ],
  );
  return id;
}

/** A new rule with its first DRAFT version. */
export async function createRule(tx: Tx, body: unknown, userId?: string): Promise<RuleVersionView> {
  const r = new Reader(body, ['code', 'name', 'subject', 'jurisdiction', 'legalSource', ...VERSION_FIELDS]);
  const code = r.str('code', { min: 2, max: 40, required: true, upper: true, pattern: /^[A-Z0-9_-]{2,40}$/, msg: 'capital letters, digits, _ and - only' });
  const name = r.str('name', { min: 2, max: 120, required: true });
  const subject = r.oneOf('subject', ['SALE', 'PURCHASE', 'ORDER'] as const, true);
  const jurisdiction = r.str('jurisdiction', { min: 2, max: 60, required: true });
  const legalSource = r.str('legalSource', { min: 2, max: 300, required: true });
  const v = parseVersion(r);
  if ((await tx.query(`SELECT 1 FROM compliance.rule WHERE code = $1`, [code])).rows[0])
    throw new DomainError('DUPLICATE', `rule ${code} already exists; add a new version to it`);
  const ruleId = uuidv7();
  await tx.query(
    `INSERT INTO compliance.rule (tenant_id, id, code, name, subject, jurisdiction, legal_source, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [ruleId, code, name, subject, jurisdiction, legalSource, userId ?? null],
  );
  const id = await insertVersion(tx, ruleId, 1, v, userId);
  await audit(tx, 'compliance.rule.create', 'compliance.rule', ruleId, { code });
  return getRuleVersion(tx, id);
}
/** A change to a rule is a new DRAFT version (rules are never edited in place). */
export async function addRuleVersion(tx: Tx, ruleId: string, body: unknown, userId?: string): Promise<RuleVersionView> {
  assertId(ruleId, 'rule');
  const r = new Reader(body, [...VERSION_FIELDS]);
  const v = parseVersion(r);
  if (!(await tx.query(`SELECT 1 FROM compliance.rule WHERE id = $1`, [ruleId])).rows[0]) throw notFound('rule');
  const n = (await tx.query<{ n: number }>(`SELECT coalesce(max(version), 0)::int + 1 AS n FROM compliance.rule_version WHERE rule_id = $1`, [ruleId])).rows[0]!
    .n;
  const id = await insertVersion(tx, ruleId, n, v, userId);
  await audit(tx, 'compliance.rule.version', 'compliance.rule_version', id, { version: n });
  return getRuleVersion(tx, id);
}
interface LockedVersion {
  status: string;
  created_by: string | null;
  condition: RuleCondition;
  test_cases: TestCase[];
  rule_id: string;
  effective_from: string;
}
async function lockVersion(tx: Tx, id: string): Promise<LockedVersion> {
  assertId(id, 'rule version');
  const r = await tx.query(
    `SELECT status, created_by::text, condition, test_cases, rule_id::text, to_char(effective_from,'YYYY-MM-DD') AS effective_from FROM compliance.rule_version WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!r.rows[0]) throw notFound('rule version');
  return r.rows[0] as unknown as LockedVersion;
}
/** Run the sample cases of a draft. The version can be submitted only when every case gives the expected answer (and there is at least one). */
export async function testRuleVersion(
  tx: Tx,
  id: string,
  extra?: unknown,
): Promise<{ id: string; ok: boolean; results: { index: number; expect: string; actual: string; ok: boolean }[] }> {
  const v = await lockVersion(tx, id);
  if (v.status !== 'DRAFT') throw new DomainError('INVALID_STATE', 'only a draft version is tested');
  let cases = v.test_cases;
  if (extra !== undefined && extra !== null) {
    const r = new Reader(extra, ['testCases']);
    const t = parseTests(r, 'testCases');
    r.done();
    if (t.length) cases = t;
  }
  const results = cases.map((t, index) => {
    const actual = conditionMatches(v.condition, t.facts) ? 'MATCH' : 'NO_MATCH';
    return { index, expect: t.expect, actual, ok: actual === t.expect };
  });
  const ok = results.length > 0 && results.every((x) => x.ok);
  await tx.query(`UPDATE compliance.rule_version SET tested_ok = $2, tested_at = now(), test_cases = $3::jsonb WHERE id = $1`, [id, ok, JSON.stringify(cases)]);
  await audit(tx, 'compliance.rule.test', 'compliance.rule_version', id, { ok });
  return { id, ok, results };
}
export async function submitRuleVersion(tx: Tx, id: string, userId?: string): Promise<RuleVersionView> {
  const v = await lockVersion(tx, id);
  if (v.status !== 'DRAFT') throw new DomainError('INVALID_STATE', 'only a draft version is submitted');
  const ok = (await tx.query<{ t: boolean }>(`SELECT tested_ok AS t FROM compliance.rule_version WHERE id = $1`, [id])).rows[0]!.t;
  if (!ok) throw new DomainError('RULE_NOT_TESTED', 'test the version with sample cases (all must pass) before submitting it');
  await tx.query(`UPDATE compliance.rule_version SET status = 'SUBMITTED', submitted_by = $2 WHERE id = $1`, [id, userId ?? null]);
  await audit(tx, 'compliance.rule.submit', 'compliance.rule_version', id);
  return getRuleVersion(tx, id);
}
/** Approval by a DIFFERENT person. The earlier approved version of the same rule ends the day before this one starts, so exactly one version is in force on any date. */
export async function approveRuleVersion(tx: Tx, id: string, userId?: string): Promise<RuleVersionView> {
  const v = await lockVersion(tx, id);
  if (v.status !== 'SUBMITTED') throw new DomainError('INVALID_STATE', 'only a submitted version is approved');
  if (userId && v.created_by === userId) throw new DomainError('MAKER_CHECKER', 'a rule must be approved by someone other than its author');
  await supersede(tx, v.rule_id, id, v.effective_from);
  await tx.query(`UPDATE compliance.rule_version SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [id, userId ?? null]);
  await audit(tx, 'compliance.rule.approve', 'compliance.rule_version', id);
  await emit(tx, 'compliance.rule', v.rule_id, 'ComplianceRuleActivated', { ruleId: v.rule_id, versionId: id });
  return getRuleVersion(tx, id);
}
async function supersede(tx: Tx, ruleId: string, keepId: string, from: string): Promise<void> {
  await tx.query(
    `UPDATE compliance.rule_version SET effective_to = ($3::date - 1) WHERE rule_id = $1 AND id <> $2 AND status = 'APPROVED' AND effective_from < $3::date AND (effective_to IS NULL OR effective_to >= $3::date)`,
    [ruleId, keepId, from],
  );
}
export async function retireRuleVersion(tx: Tx, id: string, userId?: string): Promise<RuleVersionView> {
  const v = await lockVersion(tx, id);
  if (v.status !== 'APPROVED') throw new DomainError('INVALID_STATE', 'only an approved version is retired');
  await tx.query(`UPDATE compliance.rule_version SET status = 'RETIRED', retired_by = $2, retired_at = now() WHERE id = $1`, [id, userId ?? null]);
  await audit(tx, 'compliance.rule.retire', 'compliance.rule_version', id);
  return getRuleVersion(tx, id);
}
/** Rollback: re-activate a RETIRED version from today on (the version in force now, if any, is ended the day before). */
export async function activateRuleVersion(tx: Tx, id: string): Promise<RuleVersionView> {
  const v = await lockVersion(tx, id);
  if (v.status !== 'RETIRED') throw new DomainError('INVALID_STATE', 'only a retired version can be re-activated (new versions go through approval)');
  const t = await today(tx);
  await tx.query(
    `UPDATE compliance.rule_version SET effective_to = ($3::date - 1) WHERE rule_id = $1 AND id <> $2 AND status = 'APPROVED' AND (effective_to IS NULL OR effective_to >= $3::date)`,
    [v.rule_id, id, t],
  );
  await tx.query(`UPDATE compliance.rule_version SET status = 'APPROVED', effective_to = NULL, retired_by = NULL, retired_at = NULL WHERE id = $1`, [id]);
  await audit(tx, 'compliance.rule.activate', 'compliance.rule_version', id);
  return getRuleVersion(tx, id);
}
