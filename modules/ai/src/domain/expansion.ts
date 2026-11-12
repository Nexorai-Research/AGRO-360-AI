// UC-G14 business expansion scenario simulator. Pure and deterministic: a 24-month projection of opening a branch or product line from the person's OWN assumptions. It is a simulation, not a
// forecast: nothing here knows the future, and every number follows from the inputs written next to it. Gross margin is normally the franchise's own history (read by the API layer) but the
// person may type another; the result says which was used.
import { DomainError } from '#kernel';

export const EXPANSION_MONTHS = 24;
export const EXPANSION_LABEL = 'Simulation from your assumptions, not a forecast.';
export const SENSITIVITY_PCT = 20;

export interface ExpansionInput {
  investment: number;
  monthlyFixedCost: number;
  /** Monthly sales at maturity (100% of the ramp). */
  matureMonthlySales: number;
  /** Percent of mature sales in month 1, 2, ...; the last value repeats for the later months. 1 to 24 values, each 0 to 150. */
  rampPct: number[];
  grossMarginPct: number;
  /** Days of sales tied up in stock and credit: working capital required = monthly sales x days / 30. */
  workingCapitalDays: number;
}
export interface ExpansionMonth {
  month: number;
  sales: number;
  grossProfit: number;
  fixedCost: number;
  operatingProfit: number;
  workingCapital: number;
  cashFlow: number;
  cumulativeCash: number;
}
export interface ExpansionRun {
  months: ExpansionMonth[];
  /** First month the month's operating profit is not negative; null = not within 24 months. */
  breakEvenMonth: number | null;
  /** First month the cumulative cash (after the investment and working capital) is not negative; null = not within 24 months. */
  paybackMonth: number | null;
  cumulativeCash24: number;
  peakFunding: number;
  totalSales: number;
}
const r2 = (n: number): number => Math.round(n * 100) / 100;
const fail = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const num = (v: unknown, field: string, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw fail(field, `must be a number from ${min} to ${max}`);
  return v;
};

/** Checks and normalises the inputs; throws VALIDATION_FAILED with the field. */
export function parseExpansionInput(b: Record<string, unknown>): ExpansionInput {
  if (!Array.isArray(b.rampPct) || b.rampPct.length < 1 || b.rampPct.length > EXPANSION_MONTHS)
    throw fail('rampPct', `give 1 to ${EXPANSION_MONTHS} percentages (month 1, 2, ...; the last repeats)`);
  const ramp = b.rampPct.map((x, k) => num(x, `rampPct[${k}]`, 0, 150));
  return {
    investment: num(b.investment, 'investment', 0, 1e10),
    monthlyFixedCost: num(b.monthlyFixedCost, 'monthlyFixedCost', 0, 1e9),
    matureMonthlySales: num(b.matureMonthlySales, 'matureMonthlySales', 0, 1e10),
    rampPct: ramp,
    grossMarginPct: num(b.grossMarginPct, 'grossMarginPct', -100, 100),
    workingCapitalDays: num(b.workingCapitalDays, 'workingCapitalDays', 0, 365),
  };
}

export function runExpansion(i: ExpansionInput): ExpansionRun {
  const months: ExpansionMonth[] = [];
  let cum = -i.investment;
  let prevWc = 0;
  let breakEven: number | null = null;
  let payback: number | null = null;
  let lowest = cum;
  let totalSales = 0;
  for (let m = 1; m <= EXPANSION_MONTHS; m++) {
    const ramp = i.rampPct[Math.min(m, i.rampPct.length) - 1]!;
    const sales = (i.matureMonthlySales * ramp) / 100;
    const gross = (sales * i.grossMarginPct) / 100;
    const op = gross - i.monthlyFixedCost;
    const wc = (sales * i.workingCapitalDays) / 30;
    const cash = op - (wc - prevWc);
    prevWc = wc;
    cum += cash;
    totalSales += sales;
    lowest = Math.min(lowest, cum);
    if (breakEven === null && op >= 0) breakEven = m;
    if (payback === null && cum >= 0) payback = m;
    months.push({
      month: m,
      sales: r2(sales),
      grossProfit: r2(gross),
      fixedCost: r2(i.monthlyFixedCost),
      operatingProfit: r2(op),
      workingCapital: r2(wc),
      cashFlow: r2(cash),
      cumulativeCash: r2(cum),
    });
  }
  return {
    months,
    breakEvenMonth: breakEven,
    paybackMonth: payback,
    cumulativeCash24: r2(cum),
    peakFunding: r2(Math.max(0, -lowest)),
    totalSales: r2(totalSales),
  };
}

export interface SensitivityRow {
  driver: 'SALES' | 'GROSS_MARGIN' | 'FIXED_COST' | 'INVESTMENT';
  label: string;
  direction: 'DOWN' | 'UP';
  breakEvenMonth: number | null;
  paybackMonth: number | null;
  cumulativeCash24: number;
  peakFunding: number;
}
const DRIVERS: { driver: SensitivityRow['driver']; label: string; apply: (i: ExpansionInput, f: number) => ExpansionInput }[] = [
  { driver: 'SALES', label: 'Mature sales', apply: (i, f) => ({ ...i, matureMonthlySales: i.matureMonthlySales * f }) },
  { driver: 'GROSS_MARGIN', label: 'Gross margin', apply: (i, f) => ({ ...i, grossMarginPct: i.grossMarginPct * f }) },
  { driver: 'FIXED_COST', label: 'Monthly fixed cost', apply: (i, f) => ({ ...i, monthlyFixedCost: i.monthlyFixedCost * f }) },
  { driver: 'INVESTMENT', label: 'Investment', apply: (i, f) => ({ ...i, investment: i.investment * f }) },
];
/** Each driver moved 20% down and 20% up on its own, everything else as entered. */
export function sensitivity(i: ExpansionInput): SensitivityRow[] {
  const out: SensitivityRow[] = [];
  for (const d of DRIVERS)
    for (const dir of ['DOWN', 'UP'] as const) {
      const run = runExpansion(d.apply(i, 1 + (dir === 'UP' ? SENSITIVITY_PCT : -SENSITIVITY_PCT) / 100));
      out.push({
        driver: d.driver,
        label: `${d.label} ${dir === 'UP' ? '+' : '-'}${SENSITIVITY_PCT}%`,
        direction: dir,
        breakEvenMonth: run.breakEvenMonth,
        paybackMonth: run.paybackMonth,
        cumulativeCash24: run.cumulativeCash24,
        peakFunding: run.peakFunding,
      });
    }
  return out;
}

export interface ExpansionResult {
  label: string;
  inputs: ExpansionInput;
  marginSource: 'FRANCHISE_HISTORY' | 'ENTERED';
  base: ExpansionRun;
  sensitivity: SensitivityRow[];
  notes: string[];
  fingerprint: string;
}
export function simulateExpansion(i: ExpansionInput, marginSource: 'FRANCHISE_HISTORY' | 'ENTERED'): ExpansionResult {
  const base = runExpansion(i);
  const notes = [
    EXPANSION_LABEL,
    marginSource === 'FRANCHISE_HISTORY' ? 'Gross margin is your own margin over the last 12 months.' : 'Gross margin was entered by you.',
    base.breakEvenMonth === null
      ? 'The month never reaches break-even within 24 months on these assumptions.'
      : `Monthly break-even in month ${base.breakEvenMonth}.`,
    base.paybackMonth === null
      ? 'The investment is not paid back within 24 months on these assumptions.'
      : `Cumulative cash turns positive in month ${base.paybackMonth}.`,
    'Working capital is taken as sales x days / 30 and is tied up as sales grow; it is not released at the end.',
  ];
  const fp = [i.investment, i.monthlyFixedCost, i.matureMonthlySales, i.grossMarginPct, i.workingCapitalDays, i.rampPct.join(',')].join('|');
  return { label: EXPANSION_LABEL, inputs: i, marginSource, base, sensitivity: sensitivity(i), notes, fingerprint: `exp-${hash(fp)}` };
}
function hash(s: string): string {
  let h = 5381;
  for (let k = 0; k < s.length; k++) h = ((h << 5) + h + s.charCodeAt(k)) >>> 0;
  return h.toString(16).padStart(8, '0');
}
