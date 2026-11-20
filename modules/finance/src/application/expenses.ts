import { DomainError, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive } from '#org';
import { duplicateKey, nextOccurrence, parseExpense, parsePay, parseTemplate } from '../domain/finance-b.ts';
import type { ExpenseInput } from '../domain/finance-b.ts';
import { parseNote, parseReverse } from '../domain/finance.ts';
import { assertBranchInScope, assertId, audit, businessDate, emit, fieldError, nextNo, notFound, staleVersion, today } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { ensureAccount, ensureStructure, getSettings } from './chart.ts';
import { postJournal, reverseJournal } from './posting.ts';

// UC-185 expenses and UC-367 their approval: DRAFT -> SUBMITTED -> APPROVED -> PAID (or REJECTED); above the franchise amount a DIFFERENT person approves. When the expense reaches the books is a
// franchise choice (D2905-OD-01): at payment (CASH, the default) or at approval (ACCRUAL, through 2600 Accrued expenses). Reversal posts linked mirror journals; nothing is ever edited.

export interface ExpenseView {
  id: string;
  expenseNo: string;
  expenseDate: string;
  branchId: string | null;
  accountId: string;
  accountCode: string;
  accountName: string;
  payee: string;
  amount: string;
  taxAmount: string;
  inputTaxEligible: boolean;
  total: string;
  documentNo: string | null;
  attachmentRef: string | null;
  costCentreId: string | null;
  notes: string | null;
  status: string;
  paymentAccountId: string | null;
  paidOn: string | null;
  templateId: string | null;
  createdBy: string | null;
  approvedBy: string | null;
  decisionNote: string | null;
  needsApproval: boolean;
  reverseReason: string | null;
  version: number;
  warnings?: string[];
}
const COLS = `e.id, e.expense_no, to_char(e.expense_date, 'YYYY-MM-DD') AS d, e.branch_id, e.account_id, a.code AS acode, a.name AS aname, e.payee, e.amount::text, e.tax_amount::text,
  e.input_tax_eligible, (e.amount + e.tax_amount)::text AS total, e.document_no, e.attachment_ref, e.cost_centre_id, e.notes, e.status, e.payment_account_id,
  to_char(e.paid_on, 'YYYY-MM-DD') AS paid_on, e.template_id, e.created_by, e.approved_by, e.decision_note, e.reverse_reason, e.version`;
const FROM = `finance.expense e JOIN finance.account a ON a.tenant_id = e.tenant_id AND a.id = e.account_id`;
const view = (r: Record<string, unknown>, approvalAbove: string | null): ExpenseView => ({
  id: r.id as string,
  expenseNo: r.expense_no as string,
  expenseDate: r.d as string,
  branchId: (r.branch_id as string | null) ?? null,
  accountId: r.account_id as string,
  accountCode: r.acode as string,
  accountName: r.aname as string,
  payee: r.payee as string,
  amount: r.amount as string,
  taxAmount: r.tax_amount as string,
  inputTaxEligible: r.input_tax_eligible as boolean,
  total: r.total as string,
  documentNo: (r.document_no as string | null) ?? null,
  attachmentRef: (r.attachment_ref as string | null) ?? null,
  costCentreId: (r.cost_centre_id as string | null) ?? null,
  notes: (r.notes as string | null) ?? null,
  status: r.status as string,
  paymentAccountId: (r.payment_account_id as string | null) ?? null,
  paidOn: (r.paid_on as string | null) ?? null,
  templateId: (r.template_id as string | null) ?? null,
  createdBy: (r.created_by as string | null) ?? null,
  approvedBy: (r.approved_by as string | null) ?? null,
  decisionNote: (r.decision_note as string | null) ?? null,
  needsApproval: approvalAbove !== null && dec(r.total as string) > dec(approvalAbove),
  reverseReason: (r.reverse_reason as string | null) ?? null,
  version: r.version as number,
});

async function checkInput(tx: Tx, access: FinanceAccess, e: ExpenseInput, settingsAttach: string | null): Promise<void> {
  assertBranchInScope(access, e.branchId);
  if (e.branchId) await assertBranchActive(tx, e.branchId);
  const a = (await tx.query(`SELECT type, active, is_control, cash_bank FROM finance.account WHERE id = $1`, [e.accountId])).rows[0];
  if (!a || !a.active) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${e.accountId} not found or inactive`);
  if (a.type !== 'EXPENSE' || a.is_control || a.cash_bank) throw fieldError('accountId', 'must be an expense account (the category of the expense)');
  if (e.costCentreId) {
    const cc = await tx.query(`SELECT 1 FROM finance.cost_centre WHERE id = $1 AND active`, [e.costCentreId]);
    if (!cc.rowCount) throw fieldError('costCentreId', 'cost centre not found or inactive');
  }
  if (settingsAttach && dec(e.amount) > dec(settingsAttach) && !e.attachmentRef)
    throw fieldError('attachmentRef', `a bill or slip reference is required above ${settingsAttach}`);
}

async function duplicates(tx: Tx, key: string, exceptId?: string): Promise<{ expenseNo: string }[]> {
  const r = await tx.query<{ expense_no: string }>(
    `SELECT expense_no FROM finance.expense WHERE dup_key = $1 AND status NOT IN ('REJECTED','REVERSED') AND ($2::uuid IS NULL OR id <> $2::uuid)`,
    [key, exceptId ?? null],
  );
  return r.rows.map((x) => ({ expenseNo: x.expense_no }));
}

export async function createExpense(tx: Tx, access: FinanceAccess, body: unknown): Promise<ExpenseView> {
  await ensureStructure(tx);
  const e = parseExpense(body);
  const date = await businessDate(tx, e.expenseDate, 'expenseDate');
  const settings = await getSettings(tx);
  await checkInput(tx, access, e, settings.attachmentRequiredAbove);
  const key = duplicateKey({ ...e, expenseDate: date });
  const dups = await duplicates(tx, key);
  if (dups.length && !e.confirmDuplicate)
    throw new DomainError(
      'DUPLICATE_WARNING',
      `looks like ${dups[0]!.expenseNo}: same payee, amount, date and document number; send confirmDuplicate to record it anyway`,
      { duplicates: dups },
    );
  const id = uuidv7();
  const no = await nextNo(tx, 'EXPENSE', 'EX');
  await tx.query(
    `INSERT INTO finance.expense (tenant_id, id, expense_no, expense_date, branch_id, account_id, payee, amount, tax_amount, input_tax_eligible, document_no, attachment_ref, cost_centre_id, notes, dup_key, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3::date, $4, $5, $6, $7::numeric, $8::numeric, $9, $10, $11, $12, $13, $14, $15)`,
    [
      id,
      no,
      date,
      e.branchId,
      e.accountId,
      e.payee,
      e.amount,
      e.taxAmount,
      e.inputTaxEligible,
      e.documentNo,
      e.attachmentRef,
      e.costCentreId,
      e.notes,
      key,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'finance.expense.create', 'finance.expense', id, { expenseNo: no, amount: e.amount });
  const out = await getExpense(tx, id);
  return dups.length ? { ...out, warnings: [`Possible duplicate of ${dups[0]!.expenseNo}`] } : out;
}

export async function getExpense(tx: Tx, id: string): Promise<ExpenseView> {
  assertId(id, 'expense');
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE e.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('expense');
  return view(r.rows[0], (await getSettings(tx)).expenseApprovalAmount);
}
export async function listExpenses(
  tx: Tx,
  access: FinanceAccess,
  f: { status?: string; from?: string; to?: string; q?: string; limit?: number } = {},
): Promise<ExpenseView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  const add = (sql: string, v: unknown): void => {
    p.push(v);
    where.push(sql.replace(/\?/g, `$${p.length}`));
  };
  if (f.status) add('e.status = ?', f.status);
  if (f.from) add('e.expense_date >= ?::date', f.from);
  if (f.to) add('e.expense_date <= ?::date', f.to);
  if (f.q) add("(e.payee ILIKE ? OR e.expense_no ILIKE ? OR coalesce(e.document_no, '') ILIKE ?)", `%${f.q.replace(/[%_\\]/g, '\\$&')}%`);
  if (access.scope.length > 0) add('e.branch_id = ANY(?::uuid[])', [...access.scope]);
  const lim = Math.min(Math.max(f.limit ?? 100, 1), 500);
  const above = (await getSettings(tx)).expenseApprovalAmount;
  const r = await tx.query(
    `SELECT ${COLS} FROM ${FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.expense_date DESC, e.created_at DESC LIMIT ${lim}`,
    p,
  );
  return r.rows.map((x) => view(x, above));
}

export async function updateExpense(tx: Tx, access: FinanceAccess, id: string, body: unknown, expectedVersion: number): Promise<ExpenseView> {
  const cur = await lock(tx, id);
  if (cur.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'only a draft expense can be edited');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version as number);
  const e = parseExpense(body);
  const date = await businessDate(tx, e.expenseDate, 'expenseDate');
  const settings = await getSettings(tx);
  await checkInput(tx, access, e, settings.attachmentRequiredAbove);
  const key = duplicateKey({ ...e, expenseDate: date });
  const dups = await duplicates(tx, key, id);
  if (dups.length && !e.confirmDuplicate) throw new DomainError('DUPLICATE_WARNING', `looks like ${dups[0]!.expenseNo}`, { duplicates: dups });
  await tx.query(
    `UPDATE finance.expense SET expense_date = $2::date, branch_id = $3, account_id = $4, payee = $5, amount = $6::numeric, tax_amount = $7::numeric, input_tax_eligible = $8, document_no = $9,
       attachment_ref = $10, cost_centre_id = $11, notes = $12, dup_key = $13, version = version + 1 WHERE id = $1`,
    [id, date, e.branchId, e.accountId, e.payee, e.amount, e.taxAmount, e.inputTaxEligible, e.documentNo, e.attachmentRef, e.costCentreId, e.notes, key],
  );
  await audit(tx, 'finance.expense.update', 'finance.expense', id);
  return getExpense(tx, id);
}

async function lock(tx: Tx, id: string): Promise<Record<string, unknown>> {
  assertId(id, 'expense');
  const r = await tx.query(
    `SELECT e.*, (e.amount + e.tax_amount)::text AS total, to_char(e.expense_date, 'YYYY-MM-DD') AS expense_date_s FROM finance.expense e WHERE e.id = $1 FOR UPDATE`,
    [id],
  );
  if (!r.rows[0]) throw notFound('expense');
  return r.rows[0];
}

/** What the books get for an expense: the category (plus the tax when it is not claimable) and the claimable input tax. */
function splitTax(e: Record<string, unknown>): { expense: string; tax: string } {
  const amount = dec(e.amount as string);
  const tax = dec(e.tax_amount as string);
  return e.input_tax_eligible ? { expense: toFixed(amount, 4), tax: toFixed(tax, 4) } : { expense: toFixed(amount + tax, 4), tax: '0.0000' };
}

async function postAccrual(tx: Tx, e: Record<string, unknown>): Promise<string> {
  const accrued = await ensureAccount(tx, '2600');
  const { expense, tax } = splitTax(e);
  const lines = [
    {
      accountId: e.account_id as string,
      debit: expense,
      ...(e.branch_id ? { branchId: e.branch_id as string } : {}),
      ...(e.cost_centre_id ? { costCentreId: e.cost_centre_id as string } : {}),
      narration: `${e.expense_no as string} ${e.payee as string}`,
    },
    ...(dec(tax) > 0n ? [{ accountId: await ensureAccount(tx, '1300'), debit: tax, ...(e.branch_id ? { branchId: e.branch_id as string } : {}) }] : []),
    { accountId: accrued, credit: toFixed(dec(e.total as string), 4), ...(e.branch_id ? { branchId: e.branch_id as string } : {}) },
  ];
  const { journalId } = await postJournal(tx, {
    journalDate: e.expense_date_s as string,
    sourceType: 'finance.expense',
    sourceId: e.id as string,
    purpose: 'EXPENSE_ACCRUAL',
    narration: `${e.expense_no as string}: ${e.payee as string}`,
    lines,
  });
  await tx.query(`UPDATE finance.expense SET accrual_journal_id = $2 WHERE id = $1`, [e.id, journalId]);
  return journalId;
}

/** Deletes a draft expense: nothing has reached the books for it. Once submitted it is a record (reject or reverse it instead). */
export async function deleteExpense(tx: Tx, id: string): Promise<void> {
  const e = await lock(tx, id);
  if (e.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${String(e.status).toLowerCase()} expense cannot be deleted`);
  await tx.query(`DELETE FROM finance.expense WHERE id = $1`, [id]);
  await audit(tx, 'finance.expense.delete', 'finance.expense', id, { expenseNo: e.expense_no });
}
export async function submitExpense(tx: Tx, id: string): Promise<ExpenseView> {
  const e = await lock(tx, id);
  if (e.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${String(e.status).toLowerCase()} expense cannot be submitted`);
  const settings = await getSettings(tx);
  const needs = settings.expenseApprovalAmount !== null && dec(e.total as string) > dec(settings.expenseApprovalAmount);
  await tx.query(
    `UPDATE finance.expense SET status = $2, submitted_by = $3, submitted_at = now(), approved_at = CASE WHEN $2 = 'APPROVED' THEN now() END, version = version + 1 WHERE id = $1`,
    [id, needs ? 'SUBMITTED' : 'APPROVED', tx.ctx.actorId],
  );
  await audit(tx, 'finance.expense.submit', 'finance.expense', id, { expenseNo: e.expense_no, needsApproval: needs });
  // under the franchise amount the expense is approved by the rule itself; on the accrual basis it reaches the books now
  if (!needs && settings.expenseBasis === 'ACCRUAL') await postAccrual(tx, { ...e, total: e.total });
  return getExpense(tx, id);
}
export async function approveExpense(tx: Tx, id: string): Promise<ExpenseView> {
  const e = await lock(tx, id);
  if (e.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', 'only a submitted expense can be approved');
  if (e.created_by && e.created_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'an expense must be approved by someone other than its creator');
  await tx.query(`UPDATE finance.expense SET status = 'APPROVED', approved_by = $2, approved_at = now(), version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
  ]);
  if ((await getSettings(tx)).expenseBasis === 'ACCRUAL') await postAccrual(tx, e);
  await audit(tx, 'finance.expense.approve', 'finance.expense', id, { expenseNo: e.expense_no });
  await emit(tx, 'finance.expense', id, 'ExpenseApproved', { expenseId: id });
  return getExpense(tx, id);
}
export async function rejectExpense(tx: Tx, id: string, body: unknown): Promise<ExpenseView> {
  const note = parseNote(body).note;
  if (!note) throw fieldError('note', 'a reason is required to reject an expense');
  const e = await lock(tx, id);
  if (e.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', 'only a submitted expense can be rejected');
  if (e.created_by && e.created_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'an expense must be decided by someone other than its creator');
  await tx.query(`UPDATE finance.expense SET status = 'REJECTED', rejected_by = $2, decision_note = $3, version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
    note,
  ]);
  await audit(tx, 'finance.expense.reject', 'finance.expense', id, { expenseNo: e.expense_no });
  return getExpense(tx, id);
}

export async function payExpense(tx: Tx, access: FinanceAccess, id: string, body: unknown): Promise<ExpenseView> {
  const p = parsePay(body);
  const e = await lock(tx, id);
  if (e.status !== 'APPROVED') throw new DomainError('INVALID_TRANSITION', 'only an approved expense can be paid');
  const bank = (await tx.query(`SELECT cash_bank, active FROM finance.account WHERE id = $1`, [p.paymentAccountId])).rows[0];
  if (!bank || !bank.active) throw new DomainError('ACCOUNT_NOT_FOUND', 'payment ledger not found or inactive');
  if (!bank.cash_bank) throw fieldError('paymentAccountId', 'must be a cash or bank ledger');
  assertBranchInScope(access, (e.branch_id as string | null) ?? access.scope[0] ?? null);
  const on = await businessDate(tx, p.paidOn, 'paidOn');
  const settings = await getSettings(tx);
  const total = toFixed(dec(e.total as string), 4);
  const branch = e.branch_id ? { branchId: e.branch_id as string } : {};
  let lines;
  if (settings.expenseBasis === 'ACCRUAL' && e.accrual_journal_id) {
    lines = [
      { accountCode: '2600', debit: total, ...branch },
      { accountId: p.paymentAccountId, credit: total, ...branch },
    ];
  } else {
    const { expense, tax } = splitTax(e);
    lines = [
      {
        accountId: e.account_id as string,
        debit: expense,
        ...branch,
        ...(e.cost_centre_id ? { costCentreId: e.cost_centre_id as string } : {}),
        narration: `${e.expense_no as string} ${e.payee as string}`,
      },
      ...(dec(tax) > 0n ? [{ accountId: await ensureAccount(tx, '1300'), debit: tax, ...branch }] : []),
      { accountId: p.paymentAccountId, credit: total, ...branch },
    ];
  }
  const { journalId } = await postJournal(tx, {
    journalDate: on,
    sourceType: 'finance.expense',
    sourceId: id,
    purpose: 'EXPENSE_PAYMENT',
    narration: `${e.expense_no as string}: ${e.payee as string}`,
    lines,
  });
  await tx.query(
    `UPDATE finance.expense SET status = 'PAID', payment_account_id = $2, paid_on = $3::date, paid_by = $4, payment_journal_id = $5, version = version + 1 WHERE id = $1`,
    [id, p.paymentAccountId, on, tx.ctx.actorId, journalId],
  );
  await audit(tx, 'finance.expense.pay', 'finance.expense', id, { expenseNo: e.expense_no, total });
  await emit(tx, 'finance.expense', id, 'ExpensePaid', { expenseId: id, journalId });
  return getExpense(tx, id);
}

/** Reverses what an approved or paid expense put in the books (payment first, then the accrual) with a reason; both mirror journals are linked to the originals. */
export async function reverseExpense(tx: Tx, id: string, body: unknown): Promise<ExpenseView> {
  const { reason, date } = parseReverse(body);
  const e = await lock(tx, id);
  if (e.status === 'REVERSED') throw new DomainError('ALREADY_REVERSED', 'this expense was already reversed');
  if (e.status !== 'PAID' && !(e.status === 'APPROVED' && e.accrual_journal_id))
    throw new DomainError('INVALID_TRANSITION', 'only an expense that reached the books can be reversed');
  const on = await businessDate(tx, date, 'date');
  if (e.payment_journal_id)
    await reverseJournal(tx, {
      sourceType: 'finance.expense',
      sourceId: id,
      purpose: 'EXPENSE_PAYMENT',
      reversePurpose: 'EXPENSE_PAYMENT_REVERSAL',
      journalDate: on,
    });
  if (e.accrual_journal_id)
    await reverseJournal(tx, {
      sourceType: 'finance.expense',
      sourceId: id,
      purpose: 'EXPENSE_ACCRUAL',
      reversePurpose: 'EXPENSE_ACCRUAL_REVERSAL',
      journalDate: on,
    });
  await tx.query(
    `UPDATE finance.expense SET status = 'REVERSED', reversed_by = $2, reversed_at = now(), reverse_reason = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, reason],
  );
  await audit(tx, 'finance.expense.reverse', 'finance.expense', id, { expenseNo: e.expense_no, reason });
  return getExpense(tx, id);
}

/** Expense report by category (UC-185 acceptance): what reached the books in the period, with the claimable input tax shown apart. */
export async function expenseReport(
  tx: Tx,
  access: FinanceAccess,
  f: { from?: string; to?: string },
): Promise<{ from: string; to: string; rows: { accountId: string; code: string; name: string; count: number; amount: string; tax: string }[]; total: string }> {
  const t = await today(tx);
  const to = f.to ?? t;
  const from = f.from ?? `${to.slice(0, 4)}-01-01`;
  const p: unknown[] = [from, to];
  let scope = '';
  if (access.scope.length > 0) {
    p.push([...access.scope]);
    scope = ' AND e.branch_id = ANY($3::uuid[])';
  }
  const rows = (
    await tx.query(
      `SELECT a.id::text AS id, a.code, a.name, count(*)::int AS n, sum(e.amount)::text AS amount, sum(CASE WHEN e.input_tax_eligible THEN e.tax_amount ELSE 0 END)::text AS tax
         FROM finance.expense e JOIN finance.account a ON a.tenant_id = e.tenant_id AND a.id = e.account_id
        WHERE (e.status = 'PAID' OR (e.status = 'APPROVED' AND e.accrual_journal_id IS NOT NULL)) AND e.expense_date >= $1::date AND e.expense_date <= $2::date${scope}
        GROUP BY a.tenant_id, a.id ORDER BY a.code`,
      p,
    )
  ).rows;
  const total = rows.reduce((s, x) => s + dec(x.amount), 0n);
  return {
    from,
    to,
    rows: rows.map((x) => ({ accountId: x.id, code: x.code, name: x.name, count: x.n, amount: toFixed(dec(x.amount), 2), tax: toFixed(dec(x.tax), 2) })),
    total: toFixed(total, 2),
  };
}

// ---- recurring templates -----------------------------------------------------------------------------------------------------------------------------------------------
export interface TemplateView {
  id: string;
  name: string;
  accountId: string;
  accountCode: string;
  payee: string;
  amount: string;
  taxAmount: string;
  dayOfMonth: number;
  nextDate: string;
  active: boolean;
  version: number;
}
const tview = (r: Record<string, unknown>): TemplateView => ({
  id: r.id as string,
  name: r.name as string,
  accountId: r.account_id as string,
  accountCode: r.code as string,
  payee: r.payee as string,
  amount: r.amount as string,
  taxAmount: r.tax_amount as string,
  dayOfMonth: r.day_of_month as number,
  nextDate: r.next as string,
  active: r.active as boolean,
  version: r.version as number,
});
const TQ = `SELECT t.id, t.name, t.account_id, a.code, t.payee, t.amount::text, t.tax_amount::text, t.day_of_month, to_char(t.next_date, 'YYYY-MM-DD') AS next, t.active, t.version
              FROM finance.expense_template t JOIN finance.account a ON a.tenant_id = t.tenant_id AND a.id = t.account_id`;
export async function listTemplates(tx: Tx): Promise<TemplateView[]> {
  return (await tx.query(`${TQ} ORDER BY t.name`)).rows.map(tview);
}
export async function createTemplate(tx: Tx, access: FinanceAccess, body: unknown): Promise<TemplateView> {
  const t = parseTemplate(body);
  assertBranchInScope(access, t.branchId);
  const a = (await tx.query(`SELECT type, active, is_control, cash_bank FROM finance.account WHERE id = $1`, [t.accountId])).rows[0];
  if (!a || !a.active || a.type !== 'EXPENSE' || a.is_control || a.cash_bank) throw fieldError('accountId', 'must be an active expense account');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.expense_template (tenant_id, id, name, account_id, payee, amount, tax_amount, input_tax_eligible, branch_id, cost_centre_id, day_of_month, next_date, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6::numeric, $7, $8, $9, $10, $11::date, $12)`,
    [
      id,
      t.name,
      t.accountId,
      t.payee,
      t.amount,
      t.taxAmount,
      t.inputTaxEligible,
      t.branchId,
      t.costCentreId,
      t.dayOfMonth,
      nextOccurrence(t.startDate, t.dayOfMonth),
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'finance.expense_template.create', 'finance.expense_template', id, { name: t.name });
  return (await tx.query(`${TQ} WHERE t.id = $1`, [id])).rows.map(tview)[0]!;
}
export async function setTemplateActive(tx: Tx, id: string, active: boolean, expectedVersion: number): Promise<TemplateView> {
  assertId(id, 'template');
  const cur = (await tx.query(`SELECT version FROM finance.expense_template WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('template');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  await tx.query(`UPDATE finance.expense_template SET active = $2, version = version + 1 WHERE id = $1`, [id, active]);
  return (await tx.query(`${TQ} WHERE t.id = $1`, [id])).rows.map(tview)[0]!;
}
/** Makes the DRAFT expense of every active template that has fallen due (idempotent: one per template and month, by a unique index), and moves the template on. */
export async function generateRecurring(tx: Tx, upTo?: string): Promise<{ created: number }> {
  const limit = upTo ?? (await today(tx));
  const due = await tx.query(
    `SELECT *, to_char(next_date, 'YYYY-MM-DD') AS next_s FROM finance.expense_template WHERE active AND next_date <= $1::date ORDER BY next_date FOR UPDATE`,
    [limit],
  );
  let created = 0;
  for (const t of due.rows) {
    let next = t.next_s as string;
    while (next <= limit) {
      const key = duplicateKey({ payee: t.payee, amount: t.amount, expenseDate: next, documentNo: null });
      const no = await nextNo(tx, 'EXPENSE', 'EX');
      const r = await tx.query(
        `INSERT INTO finance.expense (tenant_id, id, expense_no, expense_date, branch_id, account_id, payee, amount, tax_amount, input_tax_eligible, cost_centre_id, notes, dup_key, template_id, created_by)
         VALUES (shared.current_tenant(), $1, $2, $3::date, $4, $5, $6, $7::numeric, $8::numeric, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING RETURNING id`,
        [
          uuidv7(),
          no,
          next,
          t.branch_id,
          t.account_id,
          t.payee,
          t.amount,
          t.tax_amount,
          t.input_tax_eligible,
          t.cost_centre_id,
          `Recurring: ${t.name as string}`,
          key,
          t.id,
          tx.ctx.actorId,
        ],
      );
      if (r.rowCount) created++;
      const d = new Date(`${next}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() + 1); // the day is 1-28, so every month has it
      next = d.toISOString().slice(0, 10);
    }
    await tx.query(`UPDATE finance.expense_template SET next_date = $2::date WHERE id = $1`, [t.id, next]);
  }
  return { created };
}
