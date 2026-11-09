import type { Tx } from '#kernel';

/**
 * Cash deposited to a bank on a business day at a branch (UC-184 contra vouchers that move money from a cash ledger to a bank ledger). Port for M07 day-end closing (UC-132: "cash deposited
 * to the bank"). With `shiftId`, only deposits that name that shift as their source. Reversed vouchers do not count.
 */
export async function cashDepositsOn(tx: Tx, p: { branchId: string; date: string; shiftId?: string }): Promise<{ count: number; amount: string }> {
  const r = await tx.query<{ n: number; amount: string }>(
    `SELECT count(DISTINCT v.id)::int AS n, coalesce(sum(l.debit), 0)::text AS amount
       FROM finance.voucher v
       JOIN finance.voucher_line l ON l.tenant_id = v.tenant_id AND l.voucher_id = v.id AND l.debit > 0
       JOIN finance.account b ON b.tenant_id = l.tenant_id AND b.id = l.account_id AND b.cash_bank = 'BANK'
      WHERE v.kind = 'CONTRA' AND v.status = 'POSTED' AND v.branch_id = $1 AND v.voucher_date = $2::date
        AND EXISTS (SELECT 1 FROM finance.voucher_line c JOIN finance.account ca ON ca.tenant_id = c.tenant_id AND ca.id = c.account_id AND ca.cash_bank = 'CASH'
                     WHERE c.tenant_id = v.tenant_id AND c.voucher_id = v.id AND c.credit > 0)
        AND ($3::uuid IS NULL OR (v.source_type = 'sales.shift' AND v.source_id = $3::uuid))`,
    [p.branchId, p.date, p.shiftId ?? null],
  );
  return { count: r.rows[0]!.n, amount: r.rows[0]!.amount };
}
