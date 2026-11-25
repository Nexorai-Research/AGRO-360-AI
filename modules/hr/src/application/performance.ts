import { add, dec, ratio, sub, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { periodRange } from '../domain/hr.ts';
import { fieldError, scopeSql } from './common.ts';
import type { HrAccess } from './common.ts';
import type { CommissionFact } from '../domain/payroll.ts';

// UC-222 staff performance. Sales and collections come from the API layer as CommissionFact rows (M07 / M09 are not imported here); attendance, leave, field visits and approved incentives are read
// from this module's own tables. Net sales are sales less returns in the period; a person with no facts still appears with zeros so a quiet month is visible.

export interface PerformanceRow {
  employeeId: string;
  code: string;
  name: string;
  branchId: string;
  designation: string | null;
  netSales: string;
  salesCount: number;
  returns: string;
  collections: string;
  presentDays: string;
  absentDays: string;
  leaveDays: string;
  visitsPlanned: number;
  visitsDone: number;
  visitRate: string | null;
  incentive: string;
}
export async function performanceReport(
  tx: Tx,
  a: HrAccess,
  f: { from: string; to: string; branchId?: string },
  facts: readonly CommissionFact[],
): Promise<{ from: string; to: string; rows: PerformanceRow[]; totals: { netSales: string; collections: string; incentive: string } }> {
  for (const k of ['from', 'to'] as const) if (!/^\d{4}-\d{2}-\d{2}$/.test(f[k])) throw fieldError(k, 'must be a date (YYYY-MM-DD)');
  const sc = scopeSql('e.branch_id', 4, a.scope);
  const emps = await tx.query(
    `SELECT e.id::text, e.code, e.name, e.branch_id::text, e.designation FROM hr.employee e
      WHERE e.join_date <= $2::date AND (e.exit_date IS NULL OR e.exit_date >= $1::date) AND ($3::uuid IS NULL OR e.branch_id = $3)${sc.sql} ORDER BY e.code`,
    [f.from, f.to, f.branchId ?? null, ...sc.params],
  );
  const ids = emps.rows.map((e) => e.id as string);
  const att = new Map<string, Record<string, number>>();
  const visits = new Map<string, { planned: number; done: number }>();
  const inc = new Map<string, bigint>();
  if (ids.length) {
    for (const x of (
      await tx.query(
        `SELECT employee_id::text, status, count(*)::int AS n FROM hr.attendance WHERE att_date BETWEEN $1::date AND $2::date AND employee_id = ANY($3::uuid[]) GROUP BY employee_id, status`,
        [f.from, f.to, ids],
      )
    ).rows) {
      const m = att.get(x.employee_id) ?? {};
      m[x.status] = x.n;
      att.set(x.employee_id, m);
    }
    for (const x of (
      await tx.query(
        `SELECT p.employee_id::text, count(*) FILTER (WHERE p.status <> 'CANCELLED')::int AS planned, count(*) FILTER (WHERE p.status = 'VISITED')::int AS done FROM hr.beat_plan p
          WHERE p.plan_date BETWEEN $1::date AND $2::date AND p.employee_id = ANY($3::uuid[]) GROUP BY p.employee_id`,
        [f.from, f.to, ids],
      )
    ).rows)
      visits.set(x.employee_id, { planned: x.planned, done: x.done });
    // Incentives are worked out per month. A range that covers the whole month takes the month's figure; a shorter range (one day) takes only the share earned on the documents dated inside it:
    // each invoice or receipt counts at the rate that month's figure was worked out at, and a return takes that amount back.
    for (const x of (
      await tx.query(
        `SELECT employee_id::text, period, amount::text, rate_pct::text, detail FROM hr.incentive_calc WHERE status IN ('APPROVED','IN_PAYROLL') AND period BETWEEN $1 AND $2 AND employee_id = ANY($3::uuid[])`,
        [f.from.slice(0, 7), f.to.slice(0, 7), ids],
      )
    ).rows) {
      const month = periodRange(x.period as string);
      let share: bigint;
      if (f.from <= month.from && f.to >= month.to) share = dec(x.amount);
      else {
        const docs = ((x.detail as { kind: string; date: string; amount: string }[] | null) ?? []).filter((d) => d.date >= f.from && d.date <= f.to);
        const net = docs.reduce((t, d) => (d.kind === 'RETURN' ? sub(t, dec(d.amount)) : add(t, dec(d.amount))), 0n);
        share = net > 0n ? ratio(net, dec(x.rate_pct), dec('100')) : 0n;
      }
      inc.set(x.employee_id, add(inc.get(x.employee_id) ?? 0n, share));
    }
  }
  const by = new Map<string, CommissionFact[]>();
  for (const x of facts) if (x.date >= f.from && x.date <= f.to) by.set(x.employeeId, [...(by.get(x.employeeId) ?? []), x]);
  const total = { sales: 0n, coll: 0n, inc: 0n };
  const rows: PerformanceRow[] = emps.rows.map((e) => {
    const mine = by.get(e.id) ?? [];
    const sum = (kind: CommissionFact['kind']): bigint => mine.filter((x) => x.kind === kind).reduce((s, x) => add(s, dec(x.amount)), 0n);
    const sales = sum('SALE');
    const back = sum('RETURN');
    const coll = sum('COLLECTION');
    const a2 = att.get(e.id) ?? {};
    const v = visits.get(e.id) ?? { planned: 0, done: 0 };
    const incentive = inc.get(e.id) ?? 0n;
    total.sales = add(total.sales, sub(sales, back));
    total.coll = add(total.coll, coll);
    total.inc = add(total.inc, incentive);
    return {
      employeeId: e.id,
      code: e.code,
      name: e.name,
      branchId: e.branch_id,
      designation: e.designation ?? null,
      netSales: toFixed(sub(sales, back), 2),
      salesCount: mine.filter((x) => x.kind === 'SALE').length,
      returns: toFixed(back, 2),
      collections: toFixed(coll, 2),
      presentDays: String((a2.PRESENT ?? 0) + (a2.HALF_DAY ?? 0) * 0.5),
      absentDays: String(a2.ABSENT ?? 0),
      leaveDays: String(a2.LEAVE ?? 0),
      visitsPlanned: v.planned,
      visitsDone: v.done,
      visitRate: v.planned > 0 ? String(Math.round((v.done / v.planned) * 100)) : null,
      incentive: toFixed(incentive, 2),
    };
  });
  return { from: f.from, to: f.to, rows, totals: { netSales: toFixed(total.sales, 2), collections: toFixed(total.coll, 2), incentive: toFixed(total.inc, 2) } };
}
