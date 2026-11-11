import type { Tx } from '#kernel';

/**
 * Port for the cash-flow forecast (M10 UC-361): salary still to be paid on APPROVED payroll runs (net pay less what has been paid), as a decimal string.
 * Only approved runs count - a run that is only calculated may still change. Scope: the whole franchise (the forecast is franchise-wide).
 */
export async function payrollDue(tx: Tx): Promise<string> {
  const r = await tx.query<{ due: string }>(
    `SELECT coalesce(sum(greatest(p.net - p.paid_amount, 0)), 0)::numeric(19,2)::text AS due
       FROM hr.payslip p JOIN hr.payroll_run r ON r.tenant_id = p.tenant_id AND r.id = p.run_id WHERE r.status = 'APPROVED'`,
  );
  return r.rows[0]!.due;
}
