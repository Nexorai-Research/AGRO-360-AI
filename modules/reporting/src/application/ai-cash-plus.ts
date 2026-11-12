import type { Tx } from '#kernel';
import { today } from './common.ts';

// Read-only feeds for M15 cash-flow risk (UC-377): what customers paid month by month, and what the bank statement says against the books. Branch scope is applied in SQL; nothing is written.

export interface MonthlyCollections {
  asOf: string;
  /** Receipts collected per calendar month for the last 24 complete months plus the current one, oldest first. Months with no receipt are absent. */
  months: { month: string; amount: number }[];
}
export async function collectionsByMonth(tx: Tx, scope: readonly string[] = [], months = 24): Promise<MonthlyCollections> {
  const asOf = await today(tx);
  const r = await tx.query<{ m: string; amount: string }>(
    `SELECT to_char(entry_date,'YYYY-MM') AS m, sum(amount)::text AS amount
       FROM reporting.ds_receivable_entries
      WHERE kind = 'RECEIPT' AND entry_date >= (date_trunc('month', $1::date) - ($2::int * interval '1 month'))::date AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))
      GROUP BY 1 ORDER BY 1`,
    [asOf, Math.min(Math.max(Math.trunc(months), 1), 60), scope.length ? [...scope] : null],
  );
  return { asOf, months: r.rows.map((x) => ({ month: x.m, amount: Number(x.amount) })) };
}

export interface BankCheckRow {
  bankAccountId: string;
  bankName: string;
  last4: string;
  /** The latest signed reconciliation of this account, or null when it has never been reconciled. */
  reconciled: { asOn: string; statementBalance: number; bookBalanceThen: number } | null;
  /** What the books say for this bank account now (sum of its postings). */
  bookBalanceNow: number;
  /** The closing balance of the latest imported statement and the date it runs to, if any. */
  latestStatement: { periodTo: string | null; closingBalance: number | null } | null;
}
/** One row per active bank account. Branch scope narrows the postings of the books. */
export async function bankCheck(tx: Tx, scope: readonly string[] = []): Promise<{ asOf: string; accounts: BankCheckRow[] }> {
  const asOf = await today(tx);
  const sc = scope.length ? [...scope] : null;
  const r = await tx.query<Record<string, any>>(
    `SELECT ba.id, ba.bank_name, ba.account_no_last4,
            rec.as_on, rec.statement_balance, rec.book_balance,
            st.period_to, st.closing_balance,
            (SELECT coalesce(sum(l.debit - l.credit), 0) FROM finance.journal_line l WHERE l.tenant_id = ba.tenant_id AND l.account_id = ba.account_id AND ($1::uuid[] IS NULL OR l.branch_id = ANY($1::uuid[])))::text AS book_now
       FROM finance.bank_account ba
       LEFT JOIN LATERAL (SELECT to_char(as_on,'YYYY-MM-DD') AS as_on, statement_balance, book_balance FROM finance.bank_reconciliation x
                           WHERE x.tenant_id = ba.tenant_id AND x.bank_account_id = ba.id ORDER BY as_on DESC LIMIT 1) rec ON true
       LEFT JOIN LATERAL (SELECT to_char(period_to,'YYYY-MM-DD') AS period_to, closing_balance FROM finance.bank_statement s
                           WHERE s.tenant_id = ba.tenant_id AND s.bank_account_id = ba.id ORDER BY coalesce(period_to, imported_at::date) DESC, imported_at DESC LIMIT 1) st ON true
      WHERE ba.active ORDER BY ba.bank_name, ba.id`,
    [sc],
  );
  return {
    asOf,
    accounts: r.rows.map((x) => ({
      bankAccountId: x.id,
      bankName: x.bank_name,
      last4: x.account_no_last4,
      reconciled: x.as_on ? { asOn: x.as_on, statementBalance: Number(x.statement_balance), bookBalanceThen: Number(x.book_balance) } : null,
      bookBalanceNow: Number(x.book_now),
      latestStatement:
        x.period_to !== null || x.closing_balance !== null
          ? { periodTo: x.period_to, closingBalance: x.closing_balance === null ? null : Number(x.closing_balance) }
          : null,
    })),
  };
}
