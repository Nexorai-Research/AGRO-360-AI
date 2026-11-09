import { DomainError, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive, listBranches } from '#org';
import { parseCount, parseFund, parsePettyExpense, parseReplenish } from '../domain/finance-b.ts';
import { parseNote } from '../domain/finance.ts';
import { assertBranchInScope, assertId, audit, businessDate, emit, fieldError, notFound, staleVersion } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { ensureAccount, ensureStructure } from './chart.ts';
import { postJournal } from './posting.ts';
import { createVoucher } from './vouchers.ts';
import type { VoucherView } from './vouchers.ts';

// UC-198 petty cash: an imprest float per branch kept in its own CASH ledger, so the cash book and every voucher already work on it. Expenses are payment vouchers from that ledger (blocked when
// they exceed what is in the box), a replenishment is a contra voucher that tops the box up to the float, and a count compares the cash in the box with the books: a difference goes to
// Cash short / over only when a DIFFERENT person approves it.

export interface FundView {
  id: string;
  branchId: string;
  branchName: string;
  accountId: string;
  ledgerCode: string;
  floatAmount: string;
  custodian: string;
  balance: string;
  toReplenish: string;
  active: boolean;
  version: number;
  lastCount: { countedOn: string; difference: string; status: string } | null;
}
const balanceOf = async (tx: Tx, accountId: string): Promise<string> =>
  (await tx.query<{ v: string }>(`SELECT coalesce(sum(debit - credit), 0)::text AS v FROM finance.journal_line WHERE account_id = $1`, [accountId])).rows[0]!.v;

export async function listFunds(tx: Tx, access: FinanceAccess): Promise<FundView[]> {
  const r = await tx.query(
    `SELECT f.id, f.branch_id, f.account_id, a.code, f.float_amount::text, f.custodian, f.active, f.version,
            (SELECT row_to_json(c) FROM (SELECT to_char(counted_on, 'YYYY-MM-DD') AS counted_on, difference::text, status FROM finance.petty_cash_count x
                                          WHERE x.fund_id = f.id ORDER BY x.counted_on DESC, x.created_at DESC LIMIT 1) c) AS last_count
       FROM finance.petty_cash_fund f JOIN finance.account a ON a.tenant_id = f.tenant_id AND a.id = f.account_id ORDER BY a.code`,
  );
  const names = new Map((await listBranches(tx, {})).map((b) => [b.id, b.name]));
  const out: FundView[] = [];
  for (const x of r.rows) {
    if (access.scope.length > 0 && !access.scope.includes(x.branch_id)) continue;
    const bal = await balanceOf(tx, x.account_id);
    out.push({
      id: x.id,
      branchId: x.branch_id,
      branchName: names.get(x.branch_id) ?? x.branch_id.slice(0, 8),
      accountId: x.account_id,
      ledgerCode: x.code,
      floatAmount: x.float_amount,
      custodian: x.custodian,
      balance: toFixed(dec(bal), 2),
      toReplenish: toFixed(dec(x.float_amount) - dec(bal) > 0n ? dec(x.float_amount) - dec(bal) : 0n, 2),
      active: x.active,
      version: x.version,
      lastCount: x.last_count ?? null,
    });
  }
  return out;
}
const fund = async (tx: Tx, access: FinanceAccess, id: string): Promise<FundView> => {
  assertId(id, 'petty cash fund');
  const f = (await listFunds(tx, access)).find((x) => x.id === id);
  if (!f) throw notFound('petty cash fund');
  return f;
};

export async function createFund(tx: Tx, access: FinanceAccess, body: unknown): Promise<FundView> {
  await ensureStructure(tx);
  const p = parseFund(body);
  assertBranchInScope(access, p.branchId);
  await assertBranchActive(tx, p.branchId);
  if ((await tx.query(`SELECT 1 FROM finance.petty_cash_fund WHERE branch_id = $1`, [p.branchId])).rowCount)
    throw new DomainError('DUPLICATE', 'this branch already has a petty cash fund');
  const used = new Set((await tx.query<{ code: string }>(`SELECT code FROM finance.account WHERE code ~ '^10[6-9][0-9]$'`)).rows.map((x) => Number(x.code)));
  let code = 0;
  for (let c = 1060; c <= 1099 && !code; c++) if (!used.has(c)) code = c;
  if (!code) throw new DomainError('VALIDATION_FAILED', 'no ledger code is left for a new petty cash fund (1060..1099)');
  const branch = (await listBranches(tx, {})).find((b) => b.id === p.branchId);
  const group = (await tx.query(`SELECT id FROM finance.account_group WHERE is_system AND section = 'CASH_BANK' LIMIT 1`)).rows[0];
  const accountId = uuidv7();
  await tx.query(
    `INSERT INTO finance.account (tenant_id, id, code, name, type, is_control, group_id, cash_bank, description) VALUES (shared.current_tenant(), $1, $2, $3, 'ASSET', false, $4, 'CASH', 'Petty cash float')`,
    [accountId, String(code), `Petty cash - ${branch?.name ?? 'branch'}`, group?.id ?? null],
  );
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.petty_cash_fund (tenant_id, id, branch_id, account_id, float_amount, custodian, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5, $6)`,
    [id, p.branchId, accountId, p.floatAmount, p.custodian, tx.ctx.actorId],
  );
  await audit(tx, 'finance.petty.create', 'finance.petty_cash_fund', id, { branchId: p.branchId, floatAmount: p.floatAmount });
  return fund(tx, access, id);
}

export async function updateFund(tx: Tx, access: FinanceAccess, id: string, body: unknown, expectedVersion: number): Promise<FundView> {
  const cur = await fund(tx, access, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const b = body as Record<string, unknown>;
  const float = b.floatAmount !== undefined ? parseFund({ branchId: cur.branchId, floatAmount: b.floatAmount, custodian: b.custodian ?? cur.custodian }) : null;
  await tx.query(
    `UPDATE finance.petty_cash_fund SET float_amount = coalesce($2::numeric, float_amount), custodian = coalesce($3, custodian), version = version + 1 WHERE id = $1`,
    [id, float?.floatAmount ?? null, float?.custodian ?? (typeof b.custodian === 'string' ? b.custodian : null)],
  );
  await audit(tx, 'finance.petty.update', 'finance.petty_cash_fund', id);
  return fund(tx, access, id);
}

export async function pettyExpense(tx: Tx, access: FinanceAccess, fundId: string, body: unknown): Promise<VoucherView> {
  const f = await fund(tx, access, fundId);
  const p = parsePettyExpense(body);
  if (dec(p.amount) > dec(f.balance)) throw fieldError('amount', `the box holds ${f.balance}; replenish it before spending more`);
  return createVoucher(tx, access, 'PAYMENT', {
    ...(p.date ? { voucherDate: p.date } : {}),
    narration: p.narration,
    branchId: f.branchId,
    ...(p.slipRef ? { attachmentRef: p.slipRef } : {}),
    paidFromAccountId: f.accountId,
    items: [{ accountId: p.accountId, amount: p.amount, ...(p.costCentreId ? { costCentreId: p.costCentreId } : {}) }],
    postNow: true,
  });
}

export async function replenishFund(tx: Tx, access: FinanceAccess, fundId: string, body: unknown): Promise<VoucherView> {
  const f = await fund(tx, access, fundId);
  const p = parseReplenish(body);
  const need = dec(f.floatAmount) - dec(f.balance);
  if (need <= 0n) throw fieldError('fundId', 'the box is already at its float');
  return createVoucher(tx, access, 'CONTRA', {
    ...(p.date ? { voucherDate: p.date } : {}),
    narration: `Petty cash replenishment - ${f.branchName}`,
    branchId: f.branchId,
    fromAccountId: p.fromAccountId,
    toAccountId: f.accountId,
    amount: toFixed(need, 2),
    postNow: true,
  });
}

export interface CountView {
  id: string;
  fundId: string;
  countedOn: string;
  countedAmount: string;
  bookAmount: string;
  difference: string;
  status: string;
  note: string | null;
}
const cv = (r: Record<string, unknown>): CountView => ({
  id: r.id as string,
  fundId: r.fund_id as string,
  countedOn: r.d as string,
  countedAmount: r.counted_amount as string,
  bookAmount: r.book_amount as string,
  difference: r.difference as string,
  status: r.status as string,
  note: (r.note as string | null) ?? null,
});
const CQ = `SELECT id, fund_id, to_char(counted_on, 'YYYY-MM-DD') AS d, counted_amount::text, book_amount::text, difference::text, status, note FROM finance.petty_cash_count`;
export async function listCounts(tx: Tx, access: FinanceAccess, fundId: string): Promise<CountView[]> {
  await fund(tx, access, fundId);
  return (await tx.query(`${CQ} WHERE fund_id = $1 ORDER BY counted_on DESC, created_at DESC LIMIT 100`, [fundId])).rows.map(cv);
}
/** Compares the counted cash with the books. No difference: recorded as MATCHED. A difference waits for a second person; nothing is posted until then. */
export async function countFund(tx: Tx, access: FinanceAccess, fundId: string, body: unknown): Promise<CountView> {
  const f = await fund(tx, access, fundId);
  const p = parseCount(body);
  const on = await businessDate(tx, p.date, 'date');
  const diff = sub(dec(p.countedAmount), dec(f.balance));
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.petty_cash_count (tenant_id, id, fund_id, counted_on, counted_amount, book_amount, difference, status, note, counted_by)
     VALUES (shared.current_tenant(), $1, $2, $3::date, $4::numeric, $5::numeric, $6::numeric, $7, $8, $9)`,
    [id, fundId, on, p.countedAmount, f.balance, toFixed(diff, 4), diff === 0n ? 'MATCHED' : 'PENDING_APPROVAL', p.note, tx.ctx.actorId],
  );
  await audit(tx, 'finance.petty.count', 'finance.petty_cash_count', id, { difference: toFixed(diff, 2) });
  return (await tx.query(`${CQ} WHERE id = $1`, [id])).rows.map(cv)[0]!;
}
export async function approveCount(tx: Tx, access: FinanceAccess, id: string): Promise<CountView> {
  assertId(id, 'count');
  const c = (await tx.query(`SELECT * FROM finance.petty_cash_count WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!c) throw notFound('count');
  const f = await fund(tx, access, c.fund_id);
  if (c.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', 'only a count with a difference waiting for approval can be approved');
  if (c.counted_by && c.counted_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a difference must be approved by someone other than the person who counted');
  const diff = dec(c.difference);
  const over = await ensureAccount(tx, '6910');
  // the difference belongs to the day of the count
  const on = (await tx.query<{ d: string }>(`SELECT to_char(counted_on, 'YYYY-MM-DD') AS d FROM finance.petty_cash_count WHERE id = $1`, [id])).rows[0]!.d;
  const amt = toFixed(diff < 0n ? -diff : diff, 4);
  const { journalId } = await postJournal(tx, {
    journalDate: on,
    sourceType: 'finance.petty_count',
    sourceId: id,
    purpose: 'COUNT_DIFFERENCE',
    narration: `Petty cash count difference - ${f.branchName}`,
    lines:
      diff < 0n
        ? [
            { accountId: over, debit: amt, branchId: f.branchId },
            { accountId: f.accountId, credit: amt, branchId: f.branchId },
          ]
        : [
            { accountId: f.accountId, debit: amt, branchId: f.branchId },
            { accountId: over, credit: amt, branchId: f.branchId },
          ],
  });
  await tx.query(`UPDATE finance.petty_cash_count SET status = 'POSTED', approved_by = $2, journal_id = $3 WHERE id = $1`, [id, tx.ctx.actorId, journalId]);
  await audit(tx, 'finance.petty.count.approve', 'finance.petty_cash_count', id, { difference: toFixed(diff, 2) });
  await emit(tx, 'finance.petty_cash_count', id, 'PettyCashDifferencePosted', { countId: id, journalId });
  return (await tx.query(`${CQ} WHERE id = $1`, [id])).rows.map(cv)[0]!;
}
export async function rejectCount(tx: Tx, access: FinanceAccess, id: string, body: unknown): Promise<CountView> {
  const note = parseNote(body).note;
  if (!note) throw fieldError('note', 'a reason is required');
  const c = (await tx.query(`SELECT * FROM finance.petty_cash_count WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!c) throw notFound('count');
  await fund(tx, access, c.fund_id);
  if (c.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', 'only a count waiting for approval can be rejected');
  if (c.counted_by && c.counted_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a difference must be decided by someone other than the person who counted');
  await tx.query(`UPDATE finance.petty_cash_count SET status = 'REJECTED', approved_by = $2, note = coalesce(note || ' | ', '') || $3 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
    `rejected: ${note}`,
  ]);
  return (await tx.query(`${CQ} WHERE id = $1`, [id])).rows.map(cv)[0]!;
}
