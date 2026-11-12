// Seasonal demand planning (UC-252): how much will sell in a coming season window (for example the kharif sowing weeks), judged from the SAME weeks last year scaled by how this year is
// running against last year, and how much of it is already covered by stock and open orders. Needs more than a year of weekly history; with less it says so instead of guessing a season
// (D08: complex claims must beat the baseline; with one season of history only the baseline is honest). The range comes from the back-test error, never from a made-up percentage.
import { rollingBacktest } from './monitoring.ts';

export interface SeasonalInput {
  /** Weekly units sold, oldest first, null = not usable. Needs at least 56 weeks. */
  history: readonly (number | null)[];
  /** Weeks from now until the window starts (0 = the coming week) and the window length; start + weeks must be within one year. */
  startInWeeks: number;
  weeks: number;
  onHand: number;
  onOrder: number;
  leadTimeDays: number;
  /** Today as ISO date, to turn weeks into dates. */
  today: string;
}
export interface SeasonalPlan {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  lastYearUnits: number | null;
  /** This year against last year over the latest 8 weeks, clamped to 0.5..2; 1 when it cannot be measured. */
  growth: number | null;
  expected: number | null;
  low: number | null;
  high: number | null;
  /** Units still to arrive to cover the expected demand. */
  toBuy: number | null;
  /** Last day to order so it arrives before the window starts. */
  orderBy: string | null;
  assumptions: string[];
}
const none = (reason: string): SeasonalPlan => ({
  state: 'INSUFFICIENT_DATA',
  reason,
  windowFrom: null,
  windowTo: null,
  lastYearUnits: null,
  growth: null,
  expected: null,
  low: null,
  high: null,
  toBuy: null,
  orderBy: null,
  assumptions: [],
});
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const r1 = (n: number): number => Math.round(n * 10) / 10;

export function seasonalPlan(i: SeasonalInput): SeasonalPlan {
  const n = i.history.length;
  if (!Number.isInteger(i.startInWeeks) || !Number.isInteger(i.weeks) || i.startInWeeks < 0 || i.weeks < 1 || i.startInWeeks + i.weeks > 52)
    return none('the window must start now or later and end within one year');
  if (n < 56) return none('less than a year of weekly history, so a season pattern cannot be read');
  // The same weeks last year: week k ahead of today corresponds to index n - 52 + k.
  const lastYear = Array.from({ length: i.weeks }, (_, k) => i.history[n - 52 + i.startInWeeks + k]);
  if (lastYear.some((x) => x === null || x === undefined)) return none('last year has a gap in those weeks');
  const base = (lastYear as number[]).reduce((s, x) => s + x, 0);
  const assumptions = ['Expected demand repeats the same weeks of last year, scaled by this year against last year.'];
  let growth = 1;
  if (n >= 60) {
    const now8 = i.history.slice(n - 8);
    const then8 = i.history.slice(n - 60, n - 52);
    if (now8.every((x) => x !== null) && then8.every((x) => x !== null)) {
      const a = (now8 as number[]).reduce((s, x) => s + x, 0);
      const b = (then8 as number[]).reduce((s, x) => s + x, 0);
      if (b > 0) {
        growth = Math.min(2, Math.max(0.5, a / b));
        assumptions.push(`The latest 8 weeks are ${Math.round(growth * 100)}% of the same weeks last year.`);
      }
    } else assumptions.push('Growth could not be measured (gaps in the latest weeks); last year is used as it is.');
  }
  const expected = base * growth;
  const bt = rollingBacktest(i.history, 52);
  const band = bt.state === 'OK' && bt.wape !== null ? Math.max(0.15, Math.min(0.6, bt.wape)) : 0.3;
  assumptions.push(
    bt.state === 'OK' && bt.wape !== null
      ? `The range is plus or minus ${Math.round(band * 100)}% (the back-test error of the baseline).`
      : 'The back-test error could not be measured; a 30% range is assumed.',
  );
  const covered = i.onHand + i.onOrder;
  const windowFrom = addDays(i.today, i.startInWeeks * 7 + 1);
  return {
    state: 'OK',
    reason: null,
    windowFrom,
    windowTo: addDays(windowFrom, i.weeks * 7 - 1),
    lastYearUnits: r1(base),
    growth: Math.round(growth * 100) / 100,
    expected: r1(expected),
    low: r1(expected * (1 - band)),
    high: r1(expected * (1 + band)),
    toBuy: r1(Math.max(0, expected - covered)),
    orderBy: addDays(windowFrom, -i.leadTimeDays),
    assumptions,
  };
}
