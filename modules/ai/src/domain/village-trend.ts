// UC-G11 village demand model and purchasing-power trend. Pure and deterministic: from per-village figures the API layer reads (sales per rolling period, sales by category and month, overdue
// credit) it makes the demand by product category and season, and the purchasing power = spend per active customer per rolling period, adjusted for credit. A village is shown only when the
// suppression rule of UC-251 allows (>= 5 customers, >= 10 bills in the window); a smaller village is only COUNTED. Nothing carries a customer id or name. Not a forecast: it describes the past.
import { suppressVillages } from './village.ts';

export type VillageSeason = 'KHARIF' | 'RABI' | 'ZAID';
/** Default Indian crop seasons by calendar month: Kharif Jun-Oct, Rabi Nov-Mar, Zaid Apr-May. */
export const seasonOfMonth = (month: number): VillageSeason => (month >= 6 && month <= 10 ? 'KHARIF' : month >= 11 || month <= 3 ? 'RABI' : 'ZAID');
export const TREND_BAND_PCT = 5;

export interface VillageTotal {
  village: string;
  value: number;
  customers: number;
  bills: number;
}
/** Sales of one village in one rolling period (0 = the latest period). Customers are DIFFERENT customers who bought in that period. */
export interface VillagePeriodRow {
  village: string;
  period: number;
  value: number;
  customers: number;
  bills: number;
}
export interface VillageCategoryRow {
  village: string;
  category: string;
  month: string;
  value: number;
}
export interface VillageCredit {
  village: string;
  overdue: number;
}
export interface VillageTrendInput {
  /** Last month of the window, YYYY-MM. */
  asOfMonth: string;
  periodMonths: number;
  periods: number;
  totals: readonly VillageTotal[];
  byPeriod: readonly VillagePeriodRow[];
  byCategory: readonly VillageCategoryRow[];
  credit: readonly VillageCredit[];
}
export interface PeriodFigure {
  period: number;
  label: string;
  spend: number;
  activeCustomers: number;
  perCustomer: number | null;
}
export interface CategorySeasonDemand {
  season: VillageSeason;
  category: string;
  value: number;
  sharePct: number;
}
export type TrendState = 'RISING' | 'STEADY' | 'FALLING' | 'INSUFFICIENT_DATA';
export interface VillageTrend {
  village: string;
  customers: number;
  bills: number;
  spend: number;
  periods: PeriodFigure[];
  overdue: number;
  /** 1 - overdue / spend of the window, between 0 and 1: how much of what was sold is not stuck in overdue credit. */
  collectedRatio: number;
  adjustedPerCustomer: number | null;
  changePct: number | null;
  trend: TrendState;
  demand: CategorySeasonDemand[];
  explanation: string;
}
export interface VillageTrendReport {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  villages: VillageTrend[];
  suppressedVillages: number;
  rule: string;
  method: string;
}
export const VILLAGE_TREND_METHOD =
  'Purchasing power = sales to customers of the village divided by the number of different customers who bought in the period, over rolling periods. Credit-adjusted = that figure times (1 - overdue credit / sales of the window). Trend compares the latest period with the one before (band +-5%). Describes the past; not a forecast.';

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r1 = (n: number): number => Math.round(n * 10) / 10;
const key = (v: string): string => v.trim().toLowerCase();

/** Month label YYYY-MM moved back by n months. */
export function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export const periodLabel = (asOf: string, periodMonths: number, period: number): string => {
  const to = shiftMonth(asOf, -period * periodMonths);
  const from = shiftMonth(to, -(periodMonths - 1));
  return from === to ? from : `${from} to ${to}`;
};

export function villageTrends(i: VillageTrendInput): VillageTrendReport {
  const shown = suppressVillages(i.totals.map((t) => ({ village: t.village, units: t.value, customers: t.customers, bills: t.bills })));
  if (shown.villages.length === 0)
    return {
      state: 'INSUFFICIENT_DATA',
      reason: 'no village has enough customers and bills in the window to be shown',
      villages: [],
      suppressedVillages: shown.suppressedVillages,
      rule: shown.rule,
      method: VILLAGE_TREND_METHOD,
    };
  const out: VillageTrend[] = shown.villages.map((v) => {
    const k = key(v.village);
    const periods: PeriodFigure[] = [];
    for (let p = i.periods - 1; p >= 0; p--) {
      const row = i.byPeriod.find((x) => key(x.village) === k && x.period === p);
      const spend = row ? r2(row.value) : 0;
      const active = row ? row.customers : 0;
      periods.push({
        period: p,
        label: periodLabel(i.asOfMonth, i.periodMonths, p),
        spend,
        activeCustomers: active,
        perCustomer: active > 0 ? r2(spend / active) : null,
      });
    }
    const latest = periods[periods.length - 1]!;
    const prev = periods[periods.length - 2];
    const overdue = r2(i.credit.filter((c) => key(c.village) === k).reduce((s, c) => s + c.overdue, 0));
    const collectedRatio = v.units > 0 ? Math.max(0, Math.min(1, 1 - overdue / v.units)) : 1;
    const change =
      latest.perCustomer !== null && prev && prev.perCustomer !== null && prev.perCustomer > 0
        ? r1(((latest.perCustomer - prev.perCustomer) / prev.perCustomer) * 100)
        : null;
    const trend: TrendState = change === null ? 'INSUFFICIENT_DATA' : change >= TREND_BAND_PCT ? 'RISING' : change <= -TREND_BAND_PCT ? 'FALLING' : 'STEADY';
    // demand by season and category: the village's sales in the window, grouped
    const acc = new Map<string, CategorySeasonDemand>();
    let total = 0;
    for (const c of i.byCategory) {
      if (key(c.village) !== k) continue;
      const season = seasonOfMonth(Number(c.month.slice(5, 7)));
      const kk = `${season}|${c.category}`;
      const e = acc.get(kk) ?? { season, category: c.category, value: 0, sharePct: 0 };
      e.value += c.value;
      total += c.value;
      acc.set(kk, e);
    }
    const demand = [...acc.values()]
      .map((e) => ({ ...e, value: r2(e.value), sharePct: total > 0 ? r1((e.value / total) * 100) : 0 }))
      .sort((a, b) => b.value - a.value || a.category.localeCompare(b.category));
    const adjusted = latest.perCustomer === null ? null : r2(latest.perCustomer * collectedRatio);
    const explanation =
      latest.perCustomer === null
        ? `No customer of ${v.village} bought in the latest period (${latest.label}), so there is no figure for it.`
        : `${latest.activeCustomers} customers spent ${latest.spend} in ${latest.label}: ${latest.perCustomer} each` +
          (change === null
            ? '; there is no earlier period with sales to compare.'
            : `, ${change >= 0 ? 'up' : 'down'} ${Math.abs(change)}% on the period before.`) +
          ` Overdue credit of ${overdue} against sales of ${r2(v.units)} gives a credit-adjusted ${adjusted} each.`;
    return {
      village: v.village,
      customers: v.customers,
      bills: v.bills,
      spend: r2(v.units),
      periods,
      overdue,
      collectedRatio: Math.round(collectedRatio * 1000) / 1000,
      adjustedPerCustomer: adjusted,
      changePct: change,
      trend,
      demand,
      explanation,
    };
  });
  return { state: 'OK', reason: null, villages: out, suppressedVillages: shown.suppressedVillages, rule: shown.rule, method: VILLAGE_TREND_METHOD };
}
