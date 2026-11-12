// Cash-flow risk, second part (UC-377): expected payroll and tax outflows, the seasonal pattern of collections and a cross-check of the books against the bank. It builds on assessCashFlow
// (cashflow.ts) and keeps its promise: assumptions are part of the answer, a figure that is not available is SAID to be missing and never guessed, and nothing here moves money.
import { assessCashFlow } from './cashflow.ts';
import type { CashHorizon, CashInput, CashRisk } from './cashflow.ts';

const r2 = (n: number): number => Math.round(n * 100) / 100;
const dayMs = 86_400_000;
const parse = (d: string): number => Date.parse(`${d}T00:00:00Z`);
export const daysBetween = (from: string, to: string): number => Math.round((parse(to) - parse(from)) / dayMs);
const lastDayOf = (period: string): string => {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

// ---- seasonal pattern of collections -----------------------------------------------------------------------------------------------------------------------------
export interface SeasonIndex {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  /** Calendar month (YYYY-MM) the index is for. */
  month: string | null;
  /** Collections of that calendar month in earlier years against the average month of the window; 1 = an average month. Limited to 0.5 .. 1.5. */
  index: number | null;
  monthsOfHistory: number;
}
const monthOf = (iso: string): string => iso.slice(0, 7);
/**
 * `months` are the receipts collected per calendar month (see collectionsByMonth). Only COMPLETE months before the current one count. Needs a window of at least 12 months that also holds the
 * same calendar month of an earlier year; otherwise INSUFFICIENT_DATA. The month looked at is the one containing today + 15 days, the middle of the 30-day look-ahead.
 */
export function seasonIndex(months: readonly { month: string; amount: number }[], today: string): SeasonIndex {
  const current = monthOf(today);
  const target = monthOf(new Date(parse(today) + 15 * dayMs).toISOString().slice(0, 10));
  const done = months.filter((m) => m.month < current && m.amount >= 0);
  const none = (reason: string, n: number): SeasonIndex => ({ state: 'INSUFFICIENT_DATA', reason, month: target, index: null, monthsOfHistory: n });
  if (done.length === 0) return none('no collections recorded in earlier months', 0);
  const first = done[0]!.month;
  const lastIdx = (() => {
    const [y, m] = current.split('-').map(Number) as [number, number];
    return y * 12 + (m - 1) - 1;
  })();
  const [fy, fm] = first.split('-').map(Number) as [number, number];
  const span = lastIdx - (fy * 12 + (fm - 1)) + 1;
  if (span < 12) return none(`only ${span} month(s) of collection history; at least 12 are needed to see a seasonal pattern`, span);
  const same = done.filter((m) => m.month.slice(5) === target.slice(5));
  if (same.length === 0) return none(`no earlier ${target.slice(5)}-month in the collection history`, span);
  const total = done.reduce((s, m) => s + m.amount, 0);
  const avg = total / span; // months with no receipt inside the span count as zero
  if (avg <= 0) return none('collections in the window are zero', span);
  const sameAvg = same.reduce((s, m) => s + m.amount, 0) / same.length;
  const idx = Math.max(0.5, Math.min(1.5, sameAvg / avg));
  return { state: 'OK', reason: null, month: target, index: r2(idx), monthsOfHistory: span };
}

// ---- outflows -------------------------------------------------------------------------------------------------------------------------------------------------------
export interface Outflow {
  label: 'PAYROLL' | 'GST';
  amount: number;
  /** Days from today until it is expected to go out (0 = already due). */
  inDays: number;
  note: string;
}
export interface PayrollFacts {
  latest: { period: string; status: string; employees: number; netTotal: number } | null;
  expectedPeriod: string | null;
}
/** The next salary payment is taken as the net total of the latest approved or paid run, paid on the last day of the expected month. Headcount and attendance changes are NOT predicted. */
export function payrollOutflow(p: PayrollFacts, today: string): { outflow: Outflow | null; missing: string | null } {
  if (!p.latest || !p.expectedPeriod)
    return { outflow: null, missing: 'Expected payroll is not included: no approved or paid payroll run exists to base it on.' };
  if (p.latest.netTotal <= 0) return { outflow: null, missing: 'Expected payroll is not included: the latest payroll run has a net total of zero.' };
  const due = lastDayOf(p.expectedPeriod);
  return {
    outflow: {
      label: 'PAYROLL',
      amount: r2(p.latest.netTotal),
      inDays: Math.max(0, daysBetween(today, due)),
      note: `Payroll for ${p.expectedPeriod}: the same as the run for ${p.latest.period} (${p.latest.employees} employees, net ${r2(p.latest.netTotal)}), expected on ${due}. Changes in staff or attendance are not predicted.`,
    },
    missing: null,
  };
}
export interface GstFacts {
  period: string;
  dueDate: string;
  payable: number;
  /** True when the month is not over yet, so the figure is what has accrued so far. */
  partial: boolean;
}
/** The GST payable estimate of M11 (GSTR-3B arithmetic, for review) is an outflow on the 20th. Nothing payable adds nothing. */
export function gstOutflow(g: GstFacts | null, today: string): { outflow: Outflow | null; missing: string | null } {
  if (!g) return { outflow: null, missing: 'Expected GST payment is not included: the GST payable estimate is not available.' };
  if (g.payable <= 0) return { outflow: null, missing: null };
  return {
    outflow: {
      label: 'GST',
      amount: r2(g.payable),
      inDays: Math.max(0, daysBetween(today, g.dueDate)),
      note: `GST payable for ${g.period}: ${r2(g.payable)}${g.partial ? ' so far (the month is not over)' : ''}, due ${g.dueDate}. An estimate from the return data for review, not a filing.`,
    },
    missing: null,
  };
}

// ---- the projection with the extra outflows and the seasonal share ---------------------------------------------------------------------------------------------
export interface CashPlus extends CashRisk {
  season: SeasonIndex;
  outflows: Outflow[];
}
export function assessCashFlowPlus(base: CashInput, season: SeasonIndex, outflows: readonly Outflow[], statements: readonly string[] = []): CashPlus {
  const adjustable = season.state === 'OK' && season.index !== null && base.collectedShare !== null;
  const share = adjustable ? Math.max(0, Math.min(1, (base.collectedShare as number) * (season.index as number))) : base.collectedShare;
  const risk = assessCashFlow({ ...base, collectedShare: share });
  const assumptions = [...risk.assumptions];
  if (adjustable)
    assumptions.push(
      `The collected share is adjusted for the season: ${season.month} usually collects ${season.index} times an average month (${season.monthsOfHistory} months of history), so ${Math.round((base.collectedShare as number) * 100)}% became ${Math.round((share as number) * 100)}%.`,
    );
  else if (season.state === 'INSUFFICIENT_DATA') assumptions.push(`No seasonal adjustment of collections: ${season.reason}.`);
  else assumptions.push('No seasonal adjustment of collections: there is no collected share to adjust.');
  for (const o of outflows) assumptions.push(o.note);
  assumptions.push(...statements);
  if (risk.state !== 'OK') return { ...risk, assumptions, season, outflows: [...outflows] };
  const buffer = base.buffer ?? 0;
  const horizons: CashHorizon[] = risk.horizons.map((h) => {
    const extra = r2(outflows.filter((o) => o.inDays <= h.days).reduce((s, o) => s + o.amount, 0));
    const outflow = r2(h.outflow + extra);
    const projected = r2(h.projected - extra);
    return { days: h.days, inflow: h.inflow, outflow, projected, status: projected < 0 ? 'SHORTFALL' : projected < buffer ? 'BELOW_BUFFER' : 'OK' };
  });
  const bad = horizons.find((h) => h.status !== 'OK');
  return {
    ...risk,
    horizons,
    firstProblemDays: bad?.days ?? null,
    severity: horizons.some((h) => h.status === 'SHORTFALL') ? 'HIGH' : bad ? 'MEDIUM' : 'NONE',
    assumptions,
    season,
    outflows: [...outflows],
  };
}

// ---- bank cross-check ------------------------------------------------------------------------------------------------------------------------------------------------
export interface BankAccountFacts {
  bankAccountId: string;
  bankName: string;
  last4: string;
  reconciled: { asOn: string; statementBalance: number; bookBalanceThen: number } | null;
  bookBalanceNow: number;
  latestStatement: { periodTo: string | null; closingBalance: number | null } | null;
}
export interface BankFlag {
  bankAccountId: string;
  bankName: string;
  last4: string;
  flag: 'DIFFERENCE' | 'STALE' | 'NEVER_RECONCILED' | 'OK';
  statementBalance: number | null;
  bookBalanceAtThatDate: number | null;
  difference: number | null;
  asOn: string | null;
  bookBalanceNow: number;
  detail: string;
}
export interface BankCrossCheck {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  items: BankFlag[];
  /** Sum of the differences of the accounts flagged DIFFERENCE (statement less books), or null when none. */
  totalDifference: number | null;
  anyFlag: boolean;
}
/** The latest SIGNED reconciliation of each account: the statement balance against the books on that date. A difference above 1 rupee, or a reconciliation older than 35 days, is flagged. */
export function bankCrossCheck(accounts: readonly BankAccountFacts[], today: string): BankCrossCheck {
  if (accounts.length === 0)
    return { state: 'INSUFFICIENT_DATA', reason: 'no bank account is set up in the books', items: [], totalDifference: null, anyFlag: false };
  const items: BankFlag[] = accounts.map((a) => {
    const base = { bankAccountId: a.bankAccountId, bankName: a.bankName, last4: a.last4, bookBalanceNow: r2(a.bookBalanceNow) };
    if (!a.reconciled)
      return {
        ...base,
        flag: 'NEVER_RECONCILED' as const,
        statementBalance: a.latestStatement?.closingBalance ?? null,
        bookBalanceAtThatDate: null,
        difference: null,
        asOn: a.latestStatement?.periodTo ?? null,
        detail: 'never reconciled against a statement, so the book balance is not confirmed by the bank',
      };
    const diff = r2(a.reconciled.statementBalance - a.reconciled.bookBalanceThen);
    const age = daysBetween(a.reconciled.asOn, today);
    const common = {
      ...base,
      statementBalance: r2(a.reconciled.statementBalance),
      bookBalanceAtThatDate: r2(a.reconciled.bookBalanceThen),
      difference: diff,
      asOn: a.reconciled.asOn,
    };
    if (Math.abs(diff) >= 1)
      return {
        ...common,
        flag: 'DIFFERENCE' as const,
        detail: `on ${a.reconciled.asOn} the statement showed ${r2(a.reconciled.statementBalance)} and the books ${r2(a.reconciled.bookBalanceThen)}: ${diff} not explained`,
      };
    if (age > 35)
      return {
        ...common,
        flag: 'STALE' as const,
        detail: `last reconciled ${age} days ago; what the books hold now (${r2(a.bookBalanceNow)}) is not confirmed since`,
      };
    return { ...common, flag: 'OK' as const, detail: `agreed with the statement on ${a.reconciled.asOn}` };
  });
  const diffs = items.filter((i) => i.flag === 'DIFFERENCE');
  return {
    state: 'OK',
    reason: null,
    items,
    totalDifference: diffs.length ? r2(diffs.reduce((s, i) => s + (i.difference as number), 0)) : null,
    anyFlag: items.some((i) => i.flag !== 'OK'),
  };
}
