import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { PERIOD_RE, periodRange } from '../domain/hr.ts';
import { incentiveFor } from '../domain/payroll.ts';
import type { CommissionFact, IncentiveResult, Slab } from '../domain/payroll.ts';
import { assertId, audit, fieldError, notFound, requirePeriod, scopeSql } from './common.ts';
import type { HrAccess } from './common.ts';

// UC-219 commission and incentives. A rule says what the commission is earned on (sales of a product category, or collections) and at what rate or slab. Sales, returns and collections belong to M07 / M09,
// which M12 may not import, so the API layer reads them (sales net of returns, collections) and passes them in as CommissionFact rows; the figure is therefore traceable to documents (each result lists
// the document numbers). Calculation is previewed first; saving makes DRAFT rows; a DIFFERENT person approves; approved incentives flow into the next payroll run of the month as an earning.

export type { CommissionFact };
export interface RuleView {
  id: string;
  code: string;
  name: string;
  basis: 'SALES' | 'COLLECTION';
  categoryId: string | null;
  ratePct: string | null;
  slabs: Slab[];
  appliesTo: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: 'ACTIVE' | 'RETIRED';
  version: number;
}
const RCOLS = `id::text, code, name, basis, category_id::text, rate_pct::text, slabs, applies_to, to_char(effective_from,'YYYY-MM-DD') AS ef, to_char(effective_to,'YYYY-MM-DD') AS et, status, version`;
const ruleView = (r: Record<string, unknown>): RuleView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  basis: r.basis as RuleView['basis'],
  categoryId: (r.category_id as string | null) ?? null,
  ratePct: (r.rate_pct as string | null) ?? null,
  slabs: (r.slabs as Slab[]) ?? [],
  appliesTo: r.applies_to as string,
  effectiveFrom: r.ef as string,
  effectiveTo: (r.et as string | null) ?? null,
  status: r.status as RuleView['status'],
  version: r.version as number,
});
export async function listRules(tx: Tx): Promise<RuleView[]> {
  return (await tx.query(`SELECT ${RCOLS} FROM hr.incentive_rule ORDER BY status, code`)).rows.map(ruleView);
}

function parseSlabs(r: Reader, v: unknown): Slab[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 20) {
    r.fail('slabs', 'must be a list of up to 20 slabs');
    return undefined;
  }
  const out: Slab[] = [];
  v.forEach((x, i) => {
    const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
    const num = (k: string): string | null => (o[k] === null || o[k] === undefined ? null : /^\d{1,12}(\.\d{1,4})?$/.test(String(o[k])) ? String(o[k]) : 'x');
    const from = num('from');
    const to = num('to');
    const rate = num('ratePct');
    if (from === null || from === 'x' || to === 'x' || rate === null || rate === 'x' || Number(rate) > 100 || (to !== null && Number(to) <= Number(from)))
      r.fail(`slabs[${i}]`, 'needs from, an optional larger to, and a rate from 0 to 100');
    else out.push({ from, to, ratePct: rate });
  });
  return out;
}
export async function createRule(tx: Tx, body: unknown, userId?: string): Promise<RuleView> {
  const r = new Reader(body, ['code', 'name', 'basis', 'categoryId', 'ratePct', 'slabs', 'appliesTo', 'effectiveFrom', 'effectiveTo']);
  const code = r.str('code', { min: 2, max: 30, required: true, upper: true, pattern: /^[A-Z0-9_-]{2,30}$/, msg: 'letters, digits, dash and underscore only' });
  const name = r.str('name', { min: 2, max: 120, required: true });
  const basis = r.oneOf('basis', ['SALES', 'COLLECTION'] as const, true);
  const categoryId = r.uuid('categoryId', { nullable: true });
  const rate = r.decimal('ratePct', { dp: 4, max: '100', nullable: true });
  const slabs = parseSlabs(r, r.has('slabs') ? r.body.slabs : undefined) ?? [];
  const appliesTo = r.oneOf('appliesTo', ['ALL', 'SALES_STAFF', 'FIELD_OFFICER'] as const) ?? 'ALL';
  const from = r.date('effectiveFrom', { required: true });
  const to = r.date('effectiveTo', { nullable: true });
  if (rate == null && slabs.length === 0) r.fail('ratePct', 'give a rate or at least one slab');
  if (from && to && to < from) r.fail('effectiveTo', 'cannot be before the start date');
  if (categoryId && basis === 'COLLECTION') r.fail('categoryId', 'a collection rule cannot be limited to a product category');
  r.done();
  if (categoryId && !(await tx.query(`SELECT 1 FROM catalogue.category WHERE id = $1`, [categoryId])).rows[0])
    throw fieldError('categoryId', 'category not found');
  if ((await tx.query(`SELECT 1 FROM hr.incentive_rule WHERE code = $1`, [code])).rows[0]) throw new DomainError('DUPLICATE', `rule ${code} already exists`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO hr.incentive_rule (tenant_id, id, code, name, basis, category_id, rate_pct, slabs, applies_to, effective_from, effective_to, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::jsonb, $8, $9::date, $10::date, $11)`,
    [id, code, name, basis, categoryId ?? null, rate ?? null, JSON.stringify(slabs), appliesTo, from, to ?? null, userId ?? null],
  );
  await audit(tx, 'hr.incentive_rule.create', 'hr.incentive_rule', id, { code });
  return ruleView((await tx.query(`SELECT ${RCOLS} FROM hr.incentive_rule WHERE id = $1`, [id])).rows[0]!);
}
export async function retireRule(tx: Tx, id: string): Promise<RuleView> {
  assertId(id, 'incentive rule');
  const u = await tx.query(`UPDATE hr.incentive_rule SET status = 'RETIRED', version = version + 1 WHERE id = $1 AND status = 'ACTIVE' RETURNING ${RCOLS}`, [
    id,
  ]);
  if (!u.rows[0]) throw notFound('active incentive rule');
  await audit(tx, 'hr.incentive_rule.retire', 'hr.incentive_rule', id);
  return ruleView(u.rows[0]);
}

export interface CalcRow {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  ruleId: string;
  ruleCode: string;
  result: IncentiveResult;
  /** An earlier saved row that is already approved: the preview shows it but nothing is changed. */
  locked: boolean;
}
export interface IncentiveCalcView extends Omit<CalcRow, 'locked'> {
  id: string;
  period: string;
  status: string;
  calculatedBy: string | null;
  approvedBy: string | null;
}

/**
 * Work out every employee's incentive for a month from the facts passed in. With `save` the rows are written as DRAFT (replacing earlier drafts of the same employee and rule); an approved row is never
 * touched. Without `save` it is a preview and writes nothing (UC-219: "Rule preview before approval").
 */
export async function calculateIncentives(
  tx: Tx,
  a: HrAccess,
  period: string,
  facts: readonly CommissionFact[],
  o: { save: boolean; userId?: string },
): Promise<{ period: string; saved: boolean; rows: CalcRow[]; total: string }> {
  requirePeriod(period);
  const { from, to } = periodRange(period);
  const rules = (
    await tx.query(
      `SELECT ${RCOLS} FROM hr.incentive_rule WHERE status = 'ACTIVE' AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $1::date) ORDER BY code`,
      [from, to],
    )
  ).rows.map(ruleView);
  const sc = scopeSql('e.branch_id', 1, a.scope);
  const emps = (
    await tx.query(
      `SELECT e.id::text, e.code, e.name, e.designation FROM hr.employee e WHERE e.status <> 'EXITED' OR e.exit_date >= '${from}'::date${sc.sql ? ` AND true${sc.sql}` : ''}`,
      sc.params,
    )
  ).rows as {
    id: string;
    code: string;
    name: string;
    designation: string | null;
  }[];
  const byEmp = new Map<string, CommissionFact[]>();
  for (const f of facts) {
    if (f.date < from || f.date > to) continue;
    byEmp.set(f.employeeId, [...(byEmp.get(f.employeeId) ?? []), f]);
  }
  const rows: CalcRow[] = [];
  let total = 0n;
  for (const e of emps) {
    const mine = byEmp.get(e.id);
    if (!mine) continue;
    for (const rule of rules) {
      if (rule.appliesTo === 'FIELD_OFFICER' && !/field/i.test(e.designation ?? '')) continue;
      if (rule.appliesTo === 'SALES_STAFF' && /field/i.test(e.designation ?? '')) continue;
      const res = incentiveFor({ basis: rule.basis, categoryId: rule.categoryId, ratePct: rule.ratePct, slabs: rule.slabs }, mine);
      if (res.detail.length === 0 && Number(res.amount) === 0) continue;
      const locked = !!(
        await tx.query(`SELECT 1 FROM hr.incentive_calc WHERE period = $1 AND employee_id = $2 AND rule_id = $3 AND status <> 'DRAFT'`, [period, e.id, rule.id])
      ).rows[0];
      rows.push({ employeeId: e.id, employeeCode: e.code, employeeName: e.name, ruleId: rule.id, ruleCode: rule.code, result: res, locked });
      total += BigInt(res.amount.replace('.', ''));
      if (o.save && !locked)
        await tx.query(
          `INSERT INTO hr.incentive_calc (tenant_id, id, period, employee_id, rule_id, base_amount, returns_amount, net_base, rate_pct, amount, detail, calculated_by)
           VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10::jsonb, $11)
           ON CONFLICT (tenant_id, period, employee_id, rule_id) DO UPDATE SET base_amount = EXCLUDED.base_amount, returns_amount = EXCLUDED.returns_amount, net_base = EXCLUDED.net_base,
             rate_pct = EXCLUDED.rate_pct, amount = EXCLUDED.amount, detail = EXCLUDED.detail, calculated_by = EXCLUDED.calculated_by WHERE hr.incentive_calc.status = 'DRAFT'`,
          [
            uuidv7(),
            period,
            e.id,
            rule.id,
            res.baseAmount,
            res.returnsAmount,
            res.netBase,
            res.ratePct,
            res.amount,
            JSON.stringify(res.detail),
            o.userId ?? null,
          ],
        );
    }
  }
  if (o.save) await audit(tx, 'hr.incentive.calculate', 'hr.incentive_calc', undefined, { period, rows: rows.length });
  const t = String(total).padStart(3, '0');
  return { period, saved: o.save, rows, total: `${t.slice(0, -2)}.${t.slice(-2)}` };
}

export async function listIncentives(tx: Tx, a: HrAccess, f: { period?: string; status?: string } = {}): Promise<IncentiveCalcView[]> {
  const sc = scopeSql('e.branch_id', 3, a.scope);
  const r = await tx.query(
    `SELECT c.id::text, c.period, c.employee_id::text, e.code AS ecode, e.name AS ename, c.rule_id::text, ru.code AS rcode, c.base_amount::text, c.returns_amount::text, c.net_base::text, c.rate_pct::text,
            c.amount::text, c.detail, c.status, c.calculated_by::text, c.approved_by::text
       FROM hr.incentive_calc c JOIN hr.employee e ON e.tenant_id = c.tenant_id AND e.id = c.employee_id JOIN hr.incentive_rule ru ON ru.tenant_id = c.tenant_id AND ru.id = c.rule_id
      WHERE ($1::text IS NULL OR c.period = $1) AND ($2::text IS NULL OR c.status = $2)${sc.sql} ORDER BY c.period DESC, e.code, ru.code LIMIT 500`,
    [f.period ?? null, f.status ?? null, ...sc.params],
  );
  return r.rows.map((x) => ({
    id: x.id,
    period: x.period,
    employeeId: x.employee_id,
    employeeCode: x.ecode,
    employeeName: x.ename,
    ruleId: x.rule_id,
    ruleCode: x.rcode,
    result: { baseAmount: x.base_amount, returnsAmount: x.returns_amount, netBase: x.net_base, ratePct: x.rate_pct, amount: x.amount, detail: x.detail ?? [] },
    status: x.status,
    calculatedBy: x.calculated_by ?? null,
    approvedBy: x.approved_by ?? null,
  }));
}
/** Approve saved incentives of a month; the approver must differ from the person who calculated them (service and database). */
export async function approveIncentives(tx: Tx, a: HrAccess, period: string, ids?: readonly string[]): Promise<{ approved: number }> {
  if (!PERIOD_RE.test(period)) throw fieldError('period', 'must be a month as YYYY-MM');
  const draft = await tx.query(
    `SELECT id::text, calculated_by::text FROM hr.incentive_calc WHERE period = $1 AND status = 'DRAFT' AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))`,
    [period, ids && ids.length ? [...ids] : null],
  );
  if (!draft.rows.length) throw new DomainError('NOTHING_TO_APPROVE', 'there are no draft incentives for this month');
  if (a.userId && draft.rows.some((d) => d.calculated_by === a.userId))
    throw new DomainError('SELF_APPROVAL', 'incentives cannot be approved by the person who calculated them');
  const u = await tx.query(
    `UPDATE hr.incentive_calc SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = ANY($1::uuid[]) AND status = 'DRAFT' RETURNING id`,
    [draft.rows.map((d) => d.id), a.userId ?? null],
  );
  await audit(tx, 'hr.incentive.approve', 'hr.incentive_calc', undefined, { period, approved: u.rows.length });
  return { approved: u.rows.length };
}
