import { DomainError, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertPostingDateOpen, createFinancialYear, listFinancialYears, listPeriods, lockFinancialYear } from '#org';
import { addDaysIso, parseYearEnd } from '../domain/finance-b.ts';
import { assertId, audit, emit, notFound } from './common.ts';
import { ensureAccount, ensureStructure } from './chart.ts';
import { postJournal } from './posting.ts';
import { trialBalance } from './reports.ts';

// UC-196 year-end closing. The profit or loss of the year is moved into retained earnings (3900) by ONE normal journal dated the last day of the year (posted by the same engine, so it balances and
// is immutable), the year and its months are locked, the next year is created with its number series, and balances simply carry on: the books are one continuous ledger, so the closing and
// opening balances of party and balance-sheet accounts are the same figures. Closing is idempotent. Reports leave the closing journal out of the profit and loss of the year it closes.

export interface Check {
  key: string;
  label: string;
  ok: boolean;
  blocking: boolean;
  detail: string;
}
export interface YearEndView {
  fyId: string;
  fyLabel: string;
  startDate: string;
  endDate: string;
  status: string;
  closed: { closedOn: string; netProfit: string; journalId: string | null; nextFyLabel: string | null } | null;
  checks: Check[];
  canClose: boolean;
}

async function yearOf(tx: Tx, fyId: string): Promise<{ id: string; label: string; startDate: string; endDate: string; status: 'OPEN' | 'LOCKED' }> {
  assertId(fyId, 'financial year');
  const fy = (await listFinancialYears(tx)).find((y) => y.id === fyId);
  if (!fy) throw notFound('financial year');
  return { id: fy.id, label: fy.label, startDate: fy.startDate, endDate: fy.endDate, status: fy.status };
}

export async function yearEndView(tx: Tx, fyId: string): Promise<YearEndView> {
  await ensureStructure(tx);
  const fy = await yearOf(tx, fyId);
  const done = (
    await tx.query(
      `SELECT to_char(closed_on, 'YYYY-MM-DD') AS d, net_profit::text, journal_id::text, next_fy_label FROM finance.year_end_close WHERE fy_id = $1`,
      [fyId],
    )
  ).rows[0];
  const checks: Check[] = [];
  if (done)
    return {
      fyId,
      fyLabel: fy.label,
      startDate: fy.startDate,
      endDate: fy.endDate,
      status: fy.status,
      closed: { closedOn: done.d, netProfit: done.net_profit, journalId: done.journal_id ?? null, nextFyLabel: done.next_fy_label ?? null },
      checks,
      canClose: false,
    };
  const periods = await listPeriods(tx, fyId);
  const last = periods[periods.length - 1];
  checks.push({
    key: 'last_period_open',
    label: 'The last month is open (the closing entry is posted in it)',
    ok: !!last && last.status === 'OPEN',
    blocking: true,
    detail: last ? `${last.label} is ${last.status.toLowerCase()}` : 'no periods',
  });
  const drafts = (
    await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM finance.voucher WHERE status IN ('DRAFT','PENDING_APPROVAL') AND voucher_date BETWEEN $1::date AND $2::date`,
      [fy.startDate, fy.endDate],
    )
  ).rows[0]!.n;
  checks.push({ key: 'no_drafts', label: 'No draft or waiting vouchers in the year', ok: drafts === 0, blocking: true, detail: `${drafts} found` });
  const exp = (
    await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM finance.expense WHERE status IN ('DRAFT','SUBMITTED') AND expense_date BETWEEN $1::date AND $2::date`,
      [fy.startDate, fy.endDate],
    )
  ).rows[0]!.n;
  checks.push({ key: 'no_pending_expenses', label: 'No draft or submitted expenses in the year', ok: exp === 0, blocking: true, detail: `${exp} found` });
  const tb = await trialBalance(tx, { scope: [], perms: [] }, { to: fy.endDate });
  checks.push({
    key: 'books_balance',
    label: 'The books balance on the last day of the year',
    ok: tb.balanced,
    blocking: true,
    detail: `debit ${tb.totals.closingDr}, credit ${tb.totals.closingCr}`,
  });
  const open = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM finance.exception_item WHERE status <> 'RESOLVED' AND severity IN ('S1','S2')`))
    .rows[0]!.n;
  checks.push({
    key: 'no_open_exceptions',
    label: 'No serious open exceptions (reconciliation differences)',
    ok: open === 0,
    blocking: false,
    detail: `${open} open`,
  });
  const unmatched = (
    await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM finance.bank_statement_line WHERE status IN ('UNMATCHED','SUGGESTED') AND txn_date BETWEEN $1::date AND $2::date`,
      [fy.startDate, fy.endDate],
    )
  ).rows[0]!.n;
  checks.push({
    key: 'bank_matched',
    label: 'Bank statement lines of the year are matched',
    ok: unmatched === 0,
    blocking: false,
    detail: `${unmatched} open lines`,
  });
  const earlier = (await listFinancialYears(tx)).filter((y) => y.endDate < fy.startDate && y.status === 'OPEN');
  checks.push({
    key: 'earlier_closed',
    label: 'Earlier years are closed',
    ok: earlier.length === 0,
    blocking: false,
    detail: earlier.length ? `${earlier.map((y) => y.label).join(', ')} still open` : 'none open',
  });
  return {
    fyId,
    fyLabel: fy.label,
    startDate: fy.startDate,
    endDate: fy.endDate,
    status: fy.status,
    closed: null,
    checks,
    canClose: checks.filter((c) => c.blocking).every((c) => c.ok) && fy.status === 'OPEN',
  };
}

export async function closeYear(tx: Tx, fyId: string, body: unknown): Promise<YearEndView> {
  const { reason } = parseYearEnd(body);
  const fy = await yearOf(tx, fyId);
  // one closing at a time per franchise; a repeat of the same close finds the first one (idempotent)
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('finance.yearend:' || shared.current_tenant()::text, 0))`);
  if ((await tx.query(`SELECT 1 FROM finance.year_end_close WHERE fy_id = $1`, [fyId])).rowCount) return yearEndView(tx, fyId);
  const view = await yearEndView(tx, fyId);
  const failed = view.checks.filter((c) => c.blocking && !c.ok);
  if (failed.length)
    throw new DomainError('YEAR_END_CHECKS', `the year cannot be closed yet: ${failed.map((c) => c.label).join('; ')}`, { checks: view.checks });
  const retained = await ensureAccount(tx, '3900');
  // profit and loss of the year by account and branch, excluding any earlier closing entry
  const rows = await tx.query<{ account_id: string; branch_id: string | null; net: string }>(
    `SELECT a.id::text AS account_id, jl.branch_id::text AS branch_id, sum(jl.debit - jl.credit)::text AS net
       FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
      WHERE a.type IN ('INCOME','EXPENSE') AND j.purpose <> 'YEAR_END_CLOSE' AND j.journal_date BETWEEN $1::date AND $2::date
      GROUP BY a.id, jl.branch_id HAVING sum(jl.debit - jl.credit) <> 0`,
    [fy.startDate, fy.endDate],
  );
  let profit = 0n;
  const lines: { accountId: string; debit?: string; credit?: string; branchId?: string }[] = [];
  const perBranch = new Map<string | null, bigint>();
  for (const r of rows.rows) {
    const net = dec(r.net); // debit - credit
    // an income account with a credit balance is debited to bring it to zero; an expense account with a debit balance is credited
    if (net < 0n) lines.push({ accountId: r.account_id, debit: toFixed(-net, 4), ...(r.branch_id ? { branchId: r.branch_id } : {}) });
    else lines.push({ accountId: r.account_id, credit: toFixed(net, 4), ...(r.branch_id ? { branchId: r.branch_id } : {}) });
    profit = sub(profit, net);
    perBranch.set(r.branch_id, sub(perBranch.get(r.branch_id) ?? 0n, net));
  }
  let journalId: string | null = null;
  if (lines.length) {
    for (const [branch, p] of perBranch) {
      if (p === 0n) continue;
      // profit is a credit to retained earnings, a loss a debit
      lines.push(
        p > 0n
          ? { accountId: retained, credit: toFixed(p, 4), ...(branch ? { branchId: branch } : {}) }
          : { accountId: retained, debit: toFixed(-p, 4), ...(branch ? { branchId: branch } : {}) },
      );
    }
    try {
      await assertPostingDateOpen(tx, fy.endDate);
    } catch (e) {
      if (e instanceof DomainError && e.code === 'PERIOD_LOCKED')
        throw new DomainError('YEAR_END_CHECKS', 'the last month of the year is locked; reopen it before closing the year');
      throw e;
    }
    journalId = (
      await postJournal(tx, {
        journalDate: fy.endDate,
        sourceType: 'finance.yearend',
        sourceId: fyId,
        purpose: 'YEAR_END_CLOSE',
        narration: `Year-end closing ${fy.label}`,
        lines,
      })
    ).journalId;
  }
  // the next year, with its number series, if it does not exist yet
  const nextStart = addDaysIso(fy.endDate, 1);
  let next = (await listFinancialYears(tx)).find((y) => y.startDate === nextStart);
  if (!next) next = await createFinancialYear(tx, { startDate: nextStart });
  await lockFinancialYear(tx, fyId, { reason });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.year_end_close (tenant_id, id, fy_id, fy_label, closed_on, net_profit, journal_id, next_fy_label, closed_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5::numeric, $6, $7, $8)`,
    [id, fyId, fy.label, fy.endDate, toFixed(profit, 4), journalId, next.label, tx.ctx.actorId],
  );
  await audit(tx, 'finance.yearend.close', 'finance.year_end_close', id, { fyLabel: fy.label, netProfit: toFixed(profit, 2), reason });
  await emit(tx, 'finance.year_end_close', id, 'YearEndClosed', { financialYearId: fyId, journalId });
  return yearEndView(tx, fyId);
}
