import type { Tx } from '#kernel';
import { today } from './common.ts';
import type { ReportAccess } from './common.ts';

// Read-only feed for M15 (UC-377 cash-flow risk, UC-268 weekly insights): cash and bank now, what customers owe by due window, and how much of what fell due was really collected.
// Branch scope is applied in SQL; nothing is written.
export interface CashPosition {
  asOf: string;
  /** Sum of cash and bank accounts from the books; null when the franchise has none set up. */
  cashAndBank: number | null;
  receivables: { overdue: number; due7: number; due14: number; due30: number };
  /** Share (0..1) of the value of documents that fell due in the last 90 days that was paid by now; null when nothing fell due. */
  collectedShare90: number | null;
}
export async function cashPosition(tx: Tx, a: ReportAccess): Promise<CashPosition> {
  const asOf = await today(tx);
  const scope = a.scope.length ? [...a.scope] : null;
  const cash = await tx.query<{ accounts: number; balance: string }>(
    `SELECT count(DISTINCT a.id)::int AS accounts, round(coalesce(sum(l.debit - l.credit), 0), 2)::text AS balance
       FROM finance.account a LEFT JOIN finance.journal_line l ON l.tenant_id = a.tenant_id AND l.account_id = a.id AND ($1::uuid[] IS NULL OR l.branch_id = ANY($1::uuid[]))
      WHERE a.cash_bank IS NOT NULL AND a.active`,
    [scope],
  );
  const rec = await tx.query<{ overdue: string; d7: string; d14: string; d30: string }>(
    `SELECT coalesce(sum(outstanding) FILTER (WHERE due_date < $1::date), 0)::text AS overdue,
            coalesce(sum(outstanding) FILTER (WHERE due_date >= $1::date AND due_date <= $1::date + 7), 0)::text AS d7,
            coalesce(sum(outstanding) FILTER (WHERE due_date > $1::date + 7 AND due_date <= $1::date + 14), 0)::text AS d14,
            coalesce(sum(outstanding) FILTER (WHERE due_date > $1::date + 14 AND due_date <= $1::date + 30), 0)::text AS d30
       FROM reporting.ds_receivables WHERE outstanding > 0 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`,
    [asOf, scope],
  );
  const share = await tx.query<{ due: string; open: string }>(
    `SELECT coalesce(sum(original), 0)::text AS due, coalesce(sum(outstanding), 0)::text AS open
       FROM reporting.ds_receivables WHERE due_date >= $1::date - 90 AND due_date < $1::date AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`,
    [asOf, scope],
  );
  const due = Number(share.rows[0]!.due);
  const c = cash.rows[0]!;
  const r = rec.rows[0]!;
  return {
    asOf,
    cashAndBank: c.accounts > 0 ? Number(c.balance) : null,
    receivables: { overdue: Number(r.overdue), due7: Number(r.d7), due14: Number(r.d14), due30: Number(r.d30) },
    collectedShare90: due > 0 ? Math.max(0, Math.min(1, 1 - Number(share.rows[0]!.open) / due)) : null,
  };
}
