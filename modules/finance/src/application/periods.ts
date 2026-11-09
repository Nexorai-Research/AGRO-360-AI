import type { Tx } from '#kernel';
import { listFinancialYears, listPeriods, lockPeriod, unlockPeriod } from '#org';
import type { FinancialYearView, PeriodView } from '#org';

// UC-195 period locking. M03 (UC-040) owns the financial years and periods and is the one authority the posting engine asks (CR-027); M10 is where an accountant locks and, with a reason, reopens
// the latest locked period. Posting into a locked period is refused by the posting engine for every document type, and by the database as the last line of defence.

export interface PeriodRow extends PeriodView {
  journals: number;
  /** Only the latest locked period of an open year can be reopened. */
  canReopen: boolean;
}
export interface YearRow extends FinancialYearView {
  periods: PeriodRow[];
}

export async function periodsOverview(tx: Tx): Promise<YearRow[]> {
  const years = await listFinancialYears(tx);
  const counts = await tx.query<{ period_id: string; n: number }>(`SELECT period_id::text, count(*)::int AS n FROM finance.journal GROUP BY period_id`);
  const byPeriod = new Map(counts.rows.map((r) => [r.period_id, r.n]));
  const out: YearRow[] = [];
  let latestLocked: string | null = null;
  const all: { y: FinancialYearView; ps: PeriodView[] }[] = [];
  for (const y of years) {
    const ps = await listPeriods(tx, y.id);
    all.push({ y, ps });
    for (const p of ps) if (p.status === 'LOCKED' && (latestLocked === null || p.startDate > latestLocked)) latestLocked = p.startDate;
  }
  for (const { y, ps } of all)
    out.push({
      ...y,
      periods: ps.map((p) => ({
        ...p,
        journals: byPeriod.get(p.id) ?? 0,
        canReopen: p.status === 'LOCKED' && y.status === 'OPEN' && p.startDate === latestLocked,
      })),
    });
  return out;
}

export { lockPeriod, unlockPeriod };
