import type { Tx } from '#kernel';
import { businessToday, scopeClause } from './common.ts';
import { outstandingSql } from './payables-sql.ts';

/**
 * M15 read port (UC-377): what is owed to suppliers and when. Overdue bills, and bills falling due in the next 7, 14 and 30 days (each window excludes the one before), then later.
 * Posted bills only, outstanding after payments; branch scope applied. Read-only.
 */
export async function payablesDue(
  tx: Tx,
  f: { scope?: readonly string[] } = {},
): Promise<{ asOf: string; overdue: number; due7: number; due14: number; due30: number; later: number }> {
  const asOf = await businessToday(tx);
  const p: unknown[] = [asOf];
  const where = `WHERE b.status = 'POSTED' AND ${outstandingSql('b')} > 0` + scopeClause(f.scope, 'b.branch_id', p);
  const o = outstandingSql('b');
  const r = await tx.query<{ overdue: string; d7: string; d14: string; d30: string; later: string }>(
    `SELECT coalesce(sum(${o}) FILTER (WHERE b.due_date < $1::date), 0)::text AS overdue,
            coalesce(sum(${o}) FILTER (WHERE b.due_date >= $1::date AND b.due_date <= $1::date + 7), 0)::text AS d7,
            coalesce(sum(${o}) FILTER (WHERE b.due_date > $1::date + 7 AND b.due_date <= $1::date + 14), 0)::text AS d14,
            coalesce(sum(${o}) FILTER (WHERE b.due_date > $1::date + 14 AND b.due_date <= $1::date + 30), 0)::text AS d30,
            coalesce(sum(${o}) FILTER (WHERE b.due_date > $1::date + 30), 0)::text AS later
       FROM procurement.purchase_bill b ${where}`,
    p,
  );
  const x = r.rows[0]!;
  return { asOf, overdue: Number(x.overdue), due7: Number(x.d7), due14: Number(x.d14), due30: Number(x.d30), later: Number(x.later) };
}
