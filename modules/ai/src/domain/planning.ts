// Seasonal planning helpers (UC-252): a franchise season name becomes a window of weeks, owner-entered events adjust the plan, and a whole-catalogue plan is totalled. Pure.
// Season months come from M13 (the franchise's own seasons or the documented default); the API layer passes them in, so M15 imports no other module.
import type { SeasonalPlan } from './seasonal.ts';

export interface SeasonDef {
  code: string;
  name: string;
  startMonth: number;
  endMonth: number;
}
const DAY = 86_400_000;
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const diff = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY);
const monthEnd = (y: number, m: number): string => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const pad = (n: number): string => String(n).padStart(2, '0');

export interface SeasonWindow {
  code: string;
  name: string;
  /** First and last day of the occurrence the plan is for (the current one if today is inside it, else the next). */
  from: string;
  to: string;
  /** The same window in whole weeks from today, as the plan engine takes it. */
  startInWeeks: number;
  weeks: number;
  inProgress: boolean;
}
/** The next (or current) occurrence of a season. A season that wraps the year end (Rabi, November to March) is handled. The window is cut to the 52 weeks the plan can look ahead. */
export function seasonWindow(s: SeasonDef, today: string): SeasonWindow | null {
  if (![s.startMonth, s.endMonth].every((m) => Number.isInteger(m) && m >= 1 && m <= 12)) return null;
  const y = Number(today.slice(0, 4));
  const wraps = s.startMonth > s.endMonth;
  let found: { from: string; to: string } | null = null;
  for (const sy of [y - 1, y, y + 1]) {
    const from = `${sy}-${pad(s.startMonth)}-01`;
    const to = monthEnd(wraps ? sy + 1 : sy, s.endMonth);
    if (to >= today) {
      found = { from, to };
      break;
    }
  }
  if (!found) return null;
  const inProgress = found.from <= today;
  const startDay = inProgress ? addDays(today, 1) : found.from;
  const startInWeeks = Math.max(0, Math.floor(diff(startDay, addDays(today, 1)) / 7));
  const lastDay = diff(found.to, startDay) + 1;
  const weeks = Math.min(52 - startInWeeks, Math.max(1, Math.ceil(lastDay / 7)));
  if (startInWeeks >= 52) return null;
  return { code: s.code, name: s.name, from: found.from, to: found.to, startInWeeks, weeks, inProgress };
}

export interface CalendarEvent {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  upliftPct: number;
  branchId: string | null;
  skuId: string | null;
}
export interface AppliedEvent {
  id: string;
  name: string;
  overlapDays: number;
  upliftPct: number;
  extraUnits: number;
}
/**
 * Adds the owner's events to a plan. An event counts only for the days it overlaps the window, as that share of the expected demand times the uplift the owner entered. Nothing is added
 * when no event was entered. Last year's weeks may already contain the same festival, so the owner is told to enter only the EXTRA uplift.
 */
export function applyEvents(
  plan: SeasonalPlan,
  events: readonly CalendarEvent[],
  opts: { skuId?: string; branchId?: string; covered: number },
): { plan: SeasonalPlan; applied: AppliedEvent[] } {
  if (plan.state !== 'OK' || plan.expected === null || plan.windowFrom === null || plan.windowTo === null) return { plan, applied: [] };
  const days = diff(plan.windowTo, plan.windowFrom) + 1;
  const applied: AppliedEvent[] = [];
  let extra = 0;
  for (const e of events) {
    if (e.skuId !== null && e.skuId !== opts.skuId) continue;
    if (e.branchId !== null && e.branchId !== opts.branchId) continue;
    const from = e.startDate > plan.windowFrom ? e.startDate : plan.windowFrom;
    const to = e.endDate < plan.windowTo ? e.endDate : plan.windowTo;
    const overlap = diff(to, from) + 1;
    if (overlap <= 0) continue;
    const add = plan.expected * (overlap / days) * (e.upliftPct / 100);
    extra += add;
    applied.push({ id: e.id, name: e.name, overlapDays: overlap, upliftPct: e.upliftPct, extraUnits: Math.round(add * 10) / 10 });
  }
  if (applied.length === 0) return { plan, applied };
  const r1 = (n: number): number => Math.round(n * 10) / 10;
  const expected = Math.max(0, plan.expected + extra);
  const ratio = plan.expected > 0 ? expected / plan.expected : 1;
  const covered = opts.covered;
  return {
    plan: {
      ...plan,
      expected: r1(expected),
      low: plan.low === null ? null : r1(plan.low * ratio),
      high: plan.high === null ? null : r1(plan.high * ratio),
      toBuy: r1(Math.max(0, expected - covered)),
      assumptions: [
        ...plan.assumptions,
        ...applied.map(
          (a) =>
            `Event "${a.name}" (entered by the owner): ${a.upliftPct}% on ${a.overlapDays} day(s) of the window adds ${a.extraUnits} units. Last year's weeks may already include this event, so enter only the extra uplift.`,
        ),
      ],
    },
    applied,
  };
}

export interface CataloguePlanLine {
  skuId: string;
  skuName: string;
  plan: SeasonalPlan;
}
export interface CataloguePlan {
  products: number;
  planned: number;
  notPlanned: number;
  buy: { skuId: string; skuName: string; toBuy: number; orderBy: string | null }[];
  /** Units to buy summed over the products. Products have different units of measure, so this is a count of units, not a value. */
  totalUnitsToBuy: number;
  earliestOrderBy: string | null;
  unplanned: { skuId: string; skuName: string; reason: string }[];
}
/** Totals a plan per product. A product that cannot be planned is listed with the reason, never counted as zero. */
export function totalCataloguePlan(lines: readonly CataloguePlanLine[]): CataloguePlan {
  const ok = lines.filter((l) => l.plan.state === 'OK' && l.plan.toBuy !== null);
  const buy = ok
    .filter((l) => (l.plan.toBuy as number) > 0)
    .map((l) => ({ skuId: l.skuId, skuName: l.skuName, toBuy: l.plan.toBuy as number, orderBy: l.plan.orderBy }))
    .sort((a, b) => b.toBuy - a.toBuy || a.skuName.localeCompare(b.skuName));
  const dates = buy
    .map((b) => b.orderBy)
    .filter((d): d is string => d !== null)
    .sort();
  return {
    products: lines.length,
    planned: ok.length,
    notPlanned: lines.length - ok.length,
    buy,
    totalUnitsToBuy: Math.round(buy.reduce((s, b) => s + b.toBuy, 0) * 10) / 10,
    earliestOrderBy: dates[0] ?? null,
    unplanned: lines.filter((l) => !ok.includes(l)).map((l) => ({ skuId: l.skuId, skuName: l.skuName, reason: l.plan.reason ?? 'no plan' })),
  };
}
