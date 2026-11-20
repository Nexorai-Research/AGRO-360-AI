import { DomainError, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { listFinancialYears } from '#org';
import { buildVariance, fyMonths, parseBudget, parseBudgetDecision, requireNote } from '../domain/finance-b.ts';
import type { BudgetLineInput, VarianceRow } from '../domain/finance-b.ts';
import { assertId, audit, branchFilter, emit, fieldError, notFound, today } from './common.ts';
import type { FinanceAccess } from './common.ts';

// UC-366 budgets: a version per financial year, by account and month (optionally branch and cost centre). DRAFT -> PENDING_APPROVAL -> APPROVED by a DIFFERENT person; an approved budget is
// frozen (database trigger) and a change is a new version, which supersedes the old one when approved. The variance report sets the approved budget against the books.

export interface BudgetView {
  id: string;
  name: string;
  fyLabel: string;
  version: number;
  status: string;
  createdBy: string | null;
  approvedBy: string | null;
  total: string;
  lineCount: number;
  lines?: (BudgetLineInput & { accountCode: string; accountName: string })[];
}
const Q = `SELECT b.id, b.name, b.fy_label, b.version, b.status, b.created_by, b.approved_by, count(l.id)::int AS n, coalesce(sum(l.amount), 0)::text AS total
             FROM finance.budget b LEFT JOIN finance.budget_line l ON l.tenant_id = b.tenant_id AND l.budget_id = b.id`;
const view = (r: Record<string, unknown>): BudgetView => ({
  id: r.id as string,
  name: r.name as string,
  fyLabel: r.fy_label as string,
  version: r.version as number,
  status: r.status as string,
  createdBy: (r.created_by as string | null) ?? null,
  approvedBy: (r.approved_by as string | null) ?? null,
  total: r.total as string,
  lineCount: r.n as number,
});
export async function listBudgets(tx: Tx): Promise<BudgetView[]> {
  return (await tx.query(`${Q} GROUP BY b.tenant_id, b.id ORDER BY b.fy_label DESC, b.version DESC`)).rows.map(view);
}
export async function getBudget(tx: Tx, id: string): Promise<BudgetView> {
  assertId(id, 'budget');
  const r = await tx.query(`${Q} WHERE b.id = $1 GROUP BY b.tenant_id, b.id`, [id]);
  if (!r.rows[0]) throw notFound('budget');
  const lines = await tx.query(
    `SELECT l.account_id::text, a.code, a.name, l.branch_id::text, l.cost_centre_id::text, to_char(l.month, 'YYYY-MM-DD') AS month, l.amount::text
       FROM finance.budget_line l JOIN finance.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE l.budget_id = $1 ORDER BY a.code, l.month`,
    [id],
  );
  return {
    ...view(r.rows[0]),
    lines: lines.rows.map((x) => ({
      accountId: x.account_id,
      accountCode: x.code,
      accountName: x.name,
      branchId: x.branch_id ?? null,
      costCentreId: x.cost_centre_id ?? null,
      month: x.month,
      amount: x.amount,
    })),
  };
}

async function checkLines(tx: Tx, lines: readonly BudgetLineInput[]): Promise<void> {
  const ids = [...new Set(lines.map((l) => l.accountId))];
  const r = await tx.query<{ id: string; type: string; active: boolean }>(`SELECT id::text, type, active FROM finance.account WHERE id = ANY($1::uuid[])`, [
    ids,
  ]);
  const by = new Map(r.rows.map((x) => [x.id, x]));
  for (const id of ids) {
    const a = by.get(id);
    if (!a || !a.active) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${id} not found or inactive`);
    if (a.type !== 'INCOME' && a.type !== 'EXPENSE') throw fieldError('lines', 'a budget is kept for income and expense accounts');
  }
}
async function saveLines(tx: Tx, budgetId: string, lines: readonly BudgetLineInput[]): Promise<void> {
  for (const l of lines)
    await tx.query(
      `INSERT INTO finance.budget_line (tenant_id, id, budget_id, account_id, branch_id, cost_centre_id, month, amount) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7::numeric)
                    ON CONFLICT DO NOTHING`,
      [uuidv7(), budgetId, l.accountId, l.branchId, l.costCentreId, l.month, l.amount],
    );
}

export async function createBudget(tx: Tx, body: unknown): Promise<BudgetView> {
  const p = parseBudget(body);
  if (!(await listFinancialYears(tx)).some((y) => y.label === p.fyLabel)) throw fieldError('fyLabel', 'is not a financial year of this franchise');
  if ((await tx.query(`SELECT 1 FROM finance.budget WHERE fy_label = $1 AND status IN ('DRAFT','PENDING_APPROVAL')`, [p.fyLabel])).rowCount)
    throw new DomainError('DUPLICATE', `a ${p.fyLabel} budget is already being prepared; finish or reject it first`);
  await checkLines(tx, p.lines);
  const v = (await tx.query<{ v: number }>(`SELECT coalesce(max(version), 0) + 1 AS v FROM finance.budget WHERE fy_label = $1`, [p.fyLabel])).rows[0]!.v;
  const id = uuidv7();
  await tx.query(`INSERT INTO finance.budget (tenant_id, id, name, fy_label, version, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    id,
    p.name,
    p.fyLabel,
    v,
    tx.ctx.actorId,
  ]);
  await saveLines(tx, id, p.lines);
  await audit(tx, 'finance.budget.create', 'finance.budget', id, { fyLabel: p.fyLabel, version: v });
  return getBudget(tx, id);
}
export async function updateBudget(tx: Tx, id: string, body: unknown): Promise<BudgetView> {
  assertId(id, 'budget');
  const cur = (await tx.query(`SELECT status, fy_label FROM finance.budget WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('budget');
  if (cur.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'only a draft budget can be edited; make a new version');
  const p = parseBudget(body);
  if (p.fyLabel !== cur.fy_label) throw fieldError('fyLabel', 'cannot change; make a new budget for another year');
  await checkLines(tx, p.lines);
  await tx.query(`DELETE FROM finance.budget_line WHERE budget_id = $1`, [id]);
  await saveLines(tx, id, p.lines);
  await tx.query(`UPDATE finance.budget SET name = $2 WHERE id = $1`, [id, p.name]);
  await audit(tx, 'finance.budget.update', 'finance.budget', id);
  return getBudget(tx, id);
}
/** A new DRAFT version that starts as a copy of the approved (or latest) budget of the year. */
export async function reviseBudget(tx: Tx, fyLabel: string): Promise<BudgetView> {
  if ((await tx.query(`SELECT 1 FROM finance.budget WHERE fy_label = $1 AND status IN ('DRAFT','PENDING_APPROVAL')`, [fyLabel])).rowCount)
    throw new DomainError('DUPLICATE', 'a draft of this year already exists');
  const src = (await tx.query(`SELECT id, name FROM finance.budget WHERE fy_label = $1 ORDER BY (status = 'APPROVED') DESC, version DESC LIMIT 1`, [fyLabel]))
    .rows[0];
  if (!src) throw notFound('budget');
  const v = (await tx.query<{ v: number }>(`SELECT max(version) + 1 AS v FROM finance.budget WHERE fy_label = $1`, [fyLabel])).rows[0]!.v;
  const id = uuidv7();
  await tx.query(`INSERT INTO finance.budget (tenant_id, id, name, fy_label, version, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    id,
    src.name,
    fyLabel,
    v,
    tx.ctx.actorId,
  ]);
  await tx.query(
    `INSERT INTO finance.budget_line (tenant_id, id, budget_id, account_id, branch_id, cost_centre_id, month, amount)
     SELECT shared.current_tenant(), gen_random_uuid(), $1, account_id, branch_id, cost_centre_id, month, amount FROM finance.budget_line WHERE budget_id = $2`,
    [id, src.id],
  );
  await audit(tx, 'finance.budget.revise', 'finance.budget', id, { fyLabel, version: v });
  return getBudget(tx, id);
}
export async function submitBudget(tx: Tx, id: string): Promise<BudgetView> {
  assertId(id, 'budget');
  const r = await tx.query(`UPDATE finance.budget SET status = 'PENDING_APPROVAL', submitted_by = $2 WHERE id = $1 AND status = 'DRAFT' RETURNING id`, [
    id,
    tx.ctx.actorId,
  ]);
  if (!r.rowCount) {
    if (!(await tx.query(`SELECT 1 FROM finance.budget WHERE id = $1`, [id])).rowCount) throw notFound('budget');
    throw new DomainError('INVALID_TRANSITION', 'only a draft budget can be submitted');
  }
  await audit(tx, 'finance.budget.submit', 'finance.budget', id);
  return getBudget(tx, id);
}
/** Deletes a draft budget with its lines. A budget that was submitted, approved or replaced is a record and cannot be deleted. */
export async function deleteBudget(tx: Tx, id: string): Promise<void> {
  assertId(id, 'budget');
  const b = (await tx.query(`SELECT status, name, fy_label FROM finance.budget WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!b) throw notFound('budget');
  if (b.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'only a draft budget can be deleted');
  await tx.query(`DELETE FROM finance.budget_line WHERE budget_id = $1`, [id]);
  await tx.query(`DELETE FROM finance.budget WHERE id = $1`, [id]);
  await audit(tx, 'finance.budget.delete', 'finance.budget', id, { name: b.name, fyLabel: b.fy_label });
}
export async function approveBudget(tx: Tx, id: string): Promise<BudgetView> {
  assertId(id, 'budget');
  const b = (await tx.query(`SELECT status, fy_label, created_by FROM finance.budget WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!b) throw notFound('budget');
  if (b.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', 'only a submitted budget can be approved');
  if (b.created_by && b.created_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a budget must be approved by someone other than its preparer');
  await tx.query(`UPDATE finance.budget SET status = 'SUPERSEDED' WHERE fy_label = $1 AND status = 'APPROVED'`, [b.fy_label]);
  await tx.query(`UPDATE finance.budget SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [id, tx.ctx.actorId]);
  await audit(tx, 'finance.budget.approve', 'finance.budget', id, { fyLabel: b.fy_label });
  await emit(tx, 'finance.budget', id, 'BudgetApproved', { budgetId: id, fyLabel: b.fy_label });
  return getBudget(tx, id);
}
export async function rejectBudget(tx: Tx, id: string, body: unknown): Promise<BudgetView> {
  const note = requireNote(parseBudgetDecision(body).note);
  assertId(id, 'budget');
  const b = (await tx.query(`SELECT status, created_by FROM finance.budget WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!b) throw notFound('budget');
  if (b.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', 'only a submitted budget can be rejected');
  if (b.created_by && b.created_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a budget must be decided by someone other than its preparer');
  await tx.query(`UPDATE finance.budget SET status = 'DRAFT' WHERE id = $1`, [id]);
  await audit(tx, 'finance.budget.reject', 'finance.budget', id, { note });
  return getBudget(tx, id);
}

/** Approved budget against the books for the months chosen (default: the year so far). Income above budget and expense below budget are favourable (positive). */
export async function budgetVariance(
  tx: Tx,
  access: FinanceAccess,
  f: { fyLabel: string; from?: string; to?: string; branchId?: string },
): Promise<{
  budget: BudgetView | null;
  from: string;
  to: string;
  rows: VarianceRow[];
  totalBudgetExpense: string;
  totalActualExpense: string;
  totalBudgetIncome: string;
  totalActualIncome: string;
}> {
  const b = (await tx.query(`SELECT id FROM finance.budget WHERE fy_label = $1 AND status = 'APPROVED'`, [f.fyLabel])).rows[0];
  const months = fyMonths(f.fyLabel);
  const first = months[0]!;
  const t = await today(tx);
  const from = f.from ?? first;
  const to = f.to ?? (t < `${months[11]!.slice(0, 8)}28` ? t : months[11]!.slice(0, 8) + '28');
  if (!b)
    return { budget: null, from, to, rows: [], totalBudgetExpense: '0.00', totalActualExpense: '0.00', totalBudgetIncome: '0.00', totalActualIncome: '0.00' };
  if (f.branchId && access.scope.length > 0 && !access.scope.includes(f.branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
  const bf = branchFilter('jl.branch_id', 3, f.branchId, access.scope);
  const act = await tx.query<{ account_id: string; v: string }>(
    `SELECT a.id::text AS account_id, sum(CASE WHEN a.type = 'INCOME' THEN jl.credit - jl.debit ELSE jl.debit - jl.credit END)::text AS v
       FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
      WHERE a.type IN ('INCOME','EXPENSE') AND j.purpose <> 'YEAR_END_CLOSE' AND j.journal_date >= $1::date AND j.journal_date <= $2::date AND ${bf.sql}
      GROUP BY a.id`,
    [from, to, ...bf.params],
  );
  const bud = await tx.query<{ account_id: string; code: string; name: string; type: 'INCOME' | 'EXPENSE'; v: string }>(
    `SELECT a.id::text AS account_id, a.code, a.name, a.type, sum(l.amount)::text AS v
       FROM finance.budget_line l JOIN finance.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      WHERE l.budget_id = $1 AND l.month >= date_trunc('month', $2::date)::date AND l.month <= $3::date AND ($4::uuid IS NULL OR l.branch_id = $4::uuid)
      GROUP BY a.tenant_id, a.id`,
    [b.id, from, to, f.branchId ?? null],
  );
  const actualBy = new Map(act.rows.map((x) => [x.account_id, x.v]));
  const names = await tx.query<{ id: string; code: string; name: string; type: 'INCOME' | 'EXPENSE' }>(
    `SELECT id::text, code, name, type FROM finance.account WHERE id = ANY($1::uuid[])`,
    [[...new Set([...actualBy.keys(), ...bud.rows.map((x) => x.account_id)])]],
  );
  const budBy = new Map(bud.rows.map((x) => [x.account_id, x.v]));
  const rows = buildVariance(
    names.rows
      .filter((n) => (n.type === 'INCOME' || n.type === 'EXPENSE') && (budBy.has(n.id) || actualBy.has(n.id)))
      .sort((x, y) => x.code.localeCompare(y.code))
      .map((n) => ({
        accountId: n.id,
        code: n.code,
        name: n.name,
        type: n.type,
        budget: toFixed(dec(budBy.get(n.id) ?? '0'), 2),
        actual: toFixed(dec(actualBy.get(n.id) ?? '0'), 2),
      })),
  );
  const tot = (type: 'INCOME' | 'EXPENSE', k: 'budget' | 'actual'): string =>
    toFixed(
      rows.filter((r) => r.type === type).reduce((s, r) => s + dec(r[k]), 0n),
      2,
    );
  return {
    budget: await getBudget(tx, b.id as string),
    from,
    to,
    rows,
    totalBudgetExpense: tot('EXPENSE', 'budget'),
    totalActualExpense: tot('EXPENSE', 'actual'),
    totalBudgetIncome: tot('INCOME', 'budget'),
    totalActualIncome: tot('INCOME', 'actual'),
  };
}
