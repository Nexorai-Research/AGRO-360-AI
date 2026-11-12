import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-377): what the last payroll cost, so a cash projection can include the next salary payment. The caller decides who may see it (hr.salary.view). Nothing is written.
export interface PayrollOutlook {
  /** The latest run that was approved or paid (a draft or reversed run is not a cost yet). null = there is none. */
  latest: { period: string; status: string; employees: number; netTotal: number; grossTotal: number } | null;
  /** The month (YYYY-MM) in which the next salary payment is expected: the month after the latest run, or the current month when that one is not paid yet. */
  expectedPeriod: string | null;
}
const nextMonth = (p: string): string => {
  const [y, m] = p.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};
export async function payrollOutlook(tx: Tx, scope: readonly string[] = []): Promise<PayrollOutlook> {
  const r = await tx.query<{ period: string; status: string; employees: number; net: string; gross: string }>(
    `SELECT period, status, employee_count AS employees, net_total::text AS net, gross_total::text AS gross
       FROM hr.payroll_run WHERE status IN ('APPROVED','PAID') AND ($1::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($1::uuid[]))
      ORDER BY period DESC, created_at DESC, id LIMIT 1`,
    [scope.length ? [...scope] : null],
  );
  const x = r.rows[0];
  if (!x) return { latest: null, expectedPeriod: null };
  const now = (await tx.query<{ p: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM') AS p`)).rows[0]!.p;
  // a run for this month or a later one that is PAID means the next payment is next month; otherwise the month of the latest run's successor, but never in the past
  let expected = nextMonth(x.period);
  if (expected < now) expected = now;
  return {
    latest: { period: x.period, status: x.status, employees: x.employees, netTotal: Number(x.net), grossTotal: Number(x.gross) },
    expectedPeriod: expected,
  };
}
