import { DomainError, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { postJournal } from './posting.ts';
import { ensureAccount } from './chart.ts';
import { assertBranchInScope, assertId, audit, businessDate, emit, fieldError, today } from './common.ts';
import type { FinanceAccess } from './common.ts';
import type { VoucherView } from './vouchers.ts';

// UC-178 posting rules (effective-dated account choice for the automatic postings built here), UC-179 ineligible input tax to expense, UC-180 payment-gateway fees,
// UC-177 per-branch cash position, UC-183 printable voucher.

const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const amount = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !AMOUNT.test(v) || Number(v) <= 0) throw fieldError(field, 'must be an amount above zero with at most 2 decimals, as text');
  return v;
};
const dateOf = (v: unknown, field: string): string | null => {
  if (v == null) return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw fieldError(field, 'must be a date (YYYY-MM-DD)');
  return v;
};

// ---- UC-178 posting rules -----------------------------------------------------------------------------------------------------------------------
export const POSTING_RULE_DEFAULTS: Readonly<Record<string, string>> = {
  INELIGIBLE_INPUT_TAX_EXPENSE: '6920',
  GATEWAY_FEE_EXPENSE: '6930',
  INPUT_TAX_RECEIVABLE: '1300',
};
export interface PostingRuleView {
  id: string;
  ruleKey: string;
  accountCode: string;
  effectiveFrom: string;
  note: string | null;
}
export async function listPostingRules(tx: Tx): Promise<{ defaults: Record<string, string>; rules: PostingRuleView[] }> {
  const r = await tx.query(
    `SELECT id::text, rule_key, account_code, to_char(effective_from,'YYYY-MM-DD') AS d, note FROM finance.posting_rule ORDER BY rule_key, effective_from DESC`,
  );
  return {
    defaults: { ...POSTING_RULE_DEFAULTS },
    rules: r.rows.map((x) => ({ id: x.id, ruleKey: x.rule_key, accountCode: x.account_code, effectiveFrom: x.d, note: x.note ?? null })),
  };
}
/** The account code a rule resolves to on a date: the latest rule effective on or before it, else the built-in default. */
export async function resolvePostingAccount(tx: Tx, ruleKey: string, onDate: string): Promise<string> {
  const r = await tx.query<{ account_code: string }>(
    `SELECT account_code FROM finance.posting_rule WHERE rule_key = $1 AND effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1`,
    [ruleKey, onDate],
  );
  const code = r.rows[0]?.account_code ?? POSTING_RULE_DEFAULTS[ruleKey];
  if (!code) throw new DomainError('NOT_FOUND', `posting rule ${ruleKey} not found`);
  return code;
}
export async function setPostingRule(tx: Tx, body: unknown): Promise<PostingRuleView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['ruleKey', 'accountCode', 'effectiveFrom', 'note'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.ruleKey !== 'string' || !(b.ruleKey in POSTING_RULE_DEFAULTS))
    throw fieldError('ruleKey', `must be one of ${Object.keys(POSTING_RULE_DEFAULTS).join(', ')}`);
  if (typeof b.accountCode !== 'string' || !/^[0-9]{3,10}$/.test(b.accountCode)) throw fieldError('accountCode', 'must be an account code');
  const from = dateOf(b.effectiveFrom, 'effectiveFrom');
  if (!from) throw fieldError('effectiveFrom', 'is required');
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 300)) throw fieldError('note', 'must be text up to 300 characters');
  const acct = await tx.query<{ type: string }>(`SELECT type FROM finance.account WHERE code = $1 AND active`, [b.accountCode]);
  if (!acct.rows[0]) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${b.accountCode} not found or inactive`);
  const wantsExpense = b.ruleKey.endsWith('_EXPENSE');
  if (wantsExpense && acct.rows[0].type !== 'EXPENSE') throw fieldError('accountCode', 'must be an expense account for this rule');
  if (!wantsExpense && acct.rows[0].type !== 'ASSET') throw fieldError('accountCode', 'must be an asset account for this rule');
  const dup = await tx.query(`SELECT 1 FROM finance.posting_rule WHERE rule_key = $1 AND effective_from = $2::date`, [b.ruleKey, from]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', 'a rule for this key already starts on that date; give a later date (history is never edited)');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.posting_rule (tenant_id, id, rule_key, account_code, effective_from, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5, $6)`,
    [id, b.ruleKey, b.accountCode, from, b.note ?? null, tx.ctx.actorId],
  );
  await audit(tx, 'finance.posting_rule.set', 'finance.posting_rule', id, { ruleKey: b.ruleKey, accountCode: b.accountCode, from });
  return { id, ruleKey: b.ruleKey, accountCode: b.accountCode, effectiveFrom: from, note: (b.note as string | null | undefined) ?? null };
}

// ---- UC-179 ineligible input tax to expense -----------------------------------------------------------------------------------------------------
/**
 * Input tax that cannot be claimed (blocked credit, a bill outside the filing window) is moved from "Input tax receivable" to an expense: Dr expense, Cr input tax receivable.
 * One journal per source; a repeat with the same sourceId returns the same journal.
 */
export async function postIneligibleInputTax(
  tx: Tx,
  access: FinanceAccess,
  body: unknown,
): Promise<{ journalId: string; amount: string; expenseCode: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['amount', 'reason', 'date', 'branchId', 'sourceType', 'sourceId'].includes(k)) throw fieldError(k, 'is not a known field');
  const amt = amount(b.amount, 'amount');
  if (typeof b.reason !== 'string' || b.reason.trim().length < 3 || b.reason.trim().length > 300)
    throw fieldError('reason', 'a reason of 3-300 characters is required');
  const date = await businessDate(tx, dateOf(b.date, 'date'), 'date');
  const branchId = typeof b.branchId === 'string' ? b.branchId : undefined;
  if (branchId) {
    assertId(branchId, 'branch');
    assertBranchInScope(access, branchId);
  }
  const sourceId = typeof b.sourceId === 'string' ? b.sourceId : uuidv7();
  assertId(sourceId, 'source');
  const sourceType = typeof b.sourceType === 'string' && /^[a-z][a-z0-9_.]{2,59}$/.test(b.sourceType) ? b.sourceType : 'finance.ineligible_itc';
  const have = await tx.query<{ id: string }>(`SELECT id::text FROM finance.journal WHERE source_type = $1 AND source_id = $2 AND purpose = 'INELIGIBLE_ITC'`, [
    sourceType,
    sourceId,
  ]);
  const expenseCode = await resolvePostingAccount(tx, 'INELIGIBLE_INPUT_TAX_EXPENSE', date);
  if (have.rows[0]) return { journalId: have.rows[0].id, amount: amt, expenseCode };
  const inputCode = await resolvePostingAccount(tx, 'INPUT_TAX_RECEIVABLE', date);
  await ensureAccount(tx, expenseCode).catch(() => undefined);
  await ensureAccount(tx, inputCode).catch(() => undefined);
  const bal = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(l.debit - l.credit), 0)::text AS v FROM finance.journal_line l JOIN finance.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE a.code = $1`,
    [inputCode],
  );
  if (dec(amt) > dec(bal.rows[0]!.v)) throw new DomainError('EXCEEDS_INPUT_TAX', `only ${toFixed(dec(bal.rows[0]!.v), 2)} of input tax is receivable`);
  const posted = await postJournal(tx, {
    journalDate: date,
    sourceType,
    sourceId,
    purpose: 'INELIGIBLE_ITC',
    narration: `Ineligible input tax: ${b.reason.trim()}`,
    lines: [
      { accountCode: expenseCode, debit: amt, ...(branchId ? { branchId } : {}) },
      { accountCode: inputCode, credit: amt, ...(branchId ? { branchId } : {}) },
    ],
  });
  await audit(tx, 'finance.itc.ineligible', 'finance.journal', posted.journalId, { amount: amt, reason: b.reason.trim() });
  await emit(tx, 'finance.journal', posted.journalId, 'IneligibleInputTaxPosted', { journalId: posted.journalId, amount: amt });
  return { journalId: posted.journalId, amount: amt, expenseCode };
}

// ---- UC-180 payment-gateway fees ----------------------------------------------------------------------------------------------------------------
/** A fee the gateway or bank keeps from a settlement: Dr gateway fee expense (+ Dr input tax on the fee's GST), Cr the bank / clearing account it was taken from. */
export async function postGatewayFee(tx: Tx, access: FinanceAccess, body: unknown): Promise<{ journalId: string; total: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['accountId', 'fee', 'gst', 'date', 'branchId', 'reference', 'sourceId'].includes(k)) throw fieldError(k, 'is not a known field');
  const fee = amount(b.fee, 'fee');
  const gst = b.gst == null ? '0' : amount(b.gst, 'gst');
  if (typeof b.accountId !== 'string') throw fieldError('accountId', 'the bank or clearing account the fee was taken from is required');
  assertId(b.accountId, 'account');
  const acct = await tx.query<{ cash_bank: string | null }>(`SELECT cash_bank FROM finance.account WHERE id = $1 AND active`, [b.accountId]);
  if (!acct.rows[0]) throw new DomainError('ACCOUNT_NOT_FOUND', 'account not found or inactive');
  if (acct.rows[0].cash_bank !== 'BANK') throw fieldError('accountId', 'must be a bank ledger');
  const date = await businessDate(tx, dateOf(b.date, 'date'), 'date');
  const branchId = typeof b.branchId === 'string' ? b.branchId : undefined;
  if (branchId) {
    assertId(branchId, 'branch');
    assertBranchInScope(access, branchId);
  }
  if (b.reference != null && (typeof b.reference !== 'string' || b.reference.length > 100)) throw fieldError('reference', 'must be text up to 100 characters');
  const sourceId = typeof b.sourceId === 'string' ? b.sourceId : uuidv7();
  assertId(sourceId, 'source');
  const total = toFixed(add(dec(fee), dec(gst)), 2);
  const have = await tx.query<{ id: string }>(
    `SELECT id::text FROM finance.journal WHERE source_type = 'finance.gateway_fee' AND source_id = $1 AND purpose = 'GATEWAY_FEE'`,
    [sourceId],
  );
  if (have.rows[0]) return { journalId: have.rows[0].id, total };
  const expenseCode = await resolvePostingAccount(tx, 'GATEWAY_FEE_EXPENSE', date);
  await ensureAccount(tx, expenseCode).catch(() => undefined);
  const lines: Parameters<typeof postJournal>[1]['lines'] = [{ accountCode: expenseCode, debit: fee, ...(branchId ? { branchId } : {}) }];
  if (dec(gst) > 0n) {
    const inputCode = await resolvePostingAccount(tx, 'INPUT_TAX_RECEIVABLE', date);
    await ensureAccount(tx, inputCode).catch(() => undefined);
    lines.push({ accountCode: inputCode, debit: gst, ...(branchId ? { branchId } : {}) });
  }
  lines.push({ accountId: b.accountId, credit: total, ...(branchId ? { branchId } : {}) });
  const posted = await postJournal(tx, {
    journalDate: date,
    sourceType: 'finance.gateway_fee',
    sourceId,
    purpose: 'GATEWAY_FEE',
    narration: `Gateway fee${b.reference ? ` ${b.reference}` : ''}`,
    lines,
  });
  await audit(tx, 'finance.gateway_fee.post', 'finance.journal', posted.journalId, { fee, gst });
  return { journalId: posted.journalId, total };
}

// ---- UC-177 per-branch cash position ------------------------------------------------------------------------------------------------------------
export interface BranchCash {
  branchId: string | null;
  branchName: string;
  cash: string;
  negative: boolean;
}
/** The cash held at each branch on a date: the cash ledgers' lines grouped by the branch they carry. Lines with no branch show as "Head office / unassigned". */
export async function cashByBranch(tx: Tx, access: FinanceAccess, q: { asOn?: string }): Promise<{ asOn: string; branches: BranchCash[]; total: string }> {
  const t = await today(tx);
  const asOn = dateOf(q.asOn, 'asOn') ?? t;
  if (asOn > t) throw fieldError('asOn', 'cannot be in the future');
  const r = await tx.query<{ branch_id: string | null; name: string | null; v: string }>(
    `SELECT l.branch_id::text, b.name, sum(l.debit - l.credit)::text AS v
       FROM finance.journal_line l JOIN finance.journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
       JOIN finance.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
       LEFT JOIN org.branch b ON b.tenant_id = l.tenant_id AND b.id = l.branch_id
      WHERE a.cash_bank = 'CASH' AND j.journal_date <= $1::date AND ($2::uuid[] IS NULL OR l.branch_id = ANY($2::uuid[]))
      GROUP BY l.branch_id, b.name ORDER BY b.name NULLS LAST`,
    [asOn, access.scope.length > 0 ? [...access.scope] : null],
  );
  let total = 0n;
  const branches = r.rows.map((x) => {
    total = add(total, dec(x.v));
    return { branchId: x.branch_id, branchName: x.name ?? 'Head office / unassigned', cash: toFixed(dec(x.v), 2), negative: dec(x.v) < 0n };
  });
  return { asOn, branches, total: toFixed(total, 2) };
}

// ---- UC-183 printable voucher -------------------------------------------------------------------------------------------------------------------
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const KIND_TITLE: Record<string, string> = { PAYMENT: 'Payment Voucher', RECEIPT: 'Receipt Voucher', JOURNAL: 'Journal Voucher', CONTRA: 'Contra Voucher' };
/** A printable voucher (HTML): number, date, narration, the debit / credit lines, total, and signature boxes for maker and approver. All text is escaped. */
export function renderVoucherHtml(v: VoucherView): string {
  const rows = (v.lines ?? [])
    .map(
      (l) =>
        `<tr><td>${esc(l.accountCode)} ${esc(l.accountName)}</td><td>${esc(l.narration ?? '')}</td><td class="n">${esc(l.debit)}</td><td class="n">${esc(l.credit)}</td></tr>`,
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.voucherNo)}</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:6px 8px;font-size:13px}th{background:#eee;text-align:left}.n{text-align:right}.sig{display:flex;gap:24px;margin-top:48px}.sig div{flex:1;border-top:1px solid #333;padding-top:4px;font-size:12px}</style></head><body>
<h2>${esc(KIND_TITLE[v.kind] ?? v.kind)}</h2><p><b>No:</b> ${esc(v.voucherNo)} &nbsp; <b>Date:</b> ${esc(v.voucherDate)} &nbsp; <b>Status:</b> ${esc(v.status)}${v.attachmentRef ? ` &nbsp; <b>Bill / slip ref:</b> ${esc(v.attachmentRef)}` : ''}</p>
<p>${esc(v.narration)}</p>
<table><thead><tr><th>Account</th><th>Narration</th><th class="n">Debit</th><th class="n">Credit</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><th colspan="2">Total</th><th class="n" colspan="2">${esc(v.total)}</th></tr></tfoot></table>
<div class="sig"><div>Prepared by</div><div>Approved by</div><div>Received by</div></div></body></html>`;
}
