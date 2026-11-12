// Cash-flow risk (UC-377, D02 F04). A short, honest look ahead at 7, 14 and 30 days: cash and bank now, plus what customers are expected to pay, minus what is owed to suppliers. It is decision
// support, not advice and not a payment instruction (D02): it never moves money. Assumptions are part of the answer, so nobody reads a projection as a fact.
//  - Only receivables that FALL DUE inside the window are counted as inflow, and only the share that customers really paid on past due dates (collectedShare). Overdue receivables are not
//    counted as inflow (they may not be paid); overdue payables are counted as outflow from day 1 (they are owed already).
//  - Unknown cash (no cash or bank account in the books) gives INSUFFICIENT_DATA, never zero.
export interface CashInput {
  cashAndBank: number | null;
  receivables: { overdue: number; due7: number; due14: number; due30: number };
  payables: { overdue: number; due7: number; due14: number; due30: number };
  /** Share 0..1 of due receivables that are really collected; null = unknown (then 50% is assumed and said). */
  collectedShare: number | null;
  /** Cash the owner wants to keep; null = not set (then 0 is used and said). */
  buffer: number | null;
}
export interface CashHorizon {
  days: 7 | 14 | 30;
  inflow: number;
  outflow: number;
  projected: number;
  status: 'OK' | 'BELOW_BUFFER' | 'SHORTFALL';
}
export interface CashRisk {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  cashAndBank: number | null;
  horizons: CashHorizon[];
  /** The first window in which the projection is not OK, or null. */
  firstProblemDays: 7 | 14 | 30 | null;
  severity: 'HIGH' | 'MEDIUM' | 'NONE' | null;
  assumptions: string[];
}
const r2 = (n: number): number => Math.round(n * 100) / 100;

export function assessCashFlow(i: CashInput): CashRisk {
  if (i.cashAndBank === null)
    return {
      state: 'INSUFFICIENT_DATA',
      reason: 'no cash or bank account is set up in the books',
      cashAndBank: null,
      horizons: [],
      firstProblemDays: null,
      severity: null,
      assumptions: [],
    };
  const share = i.collectedShare ?? 0.5;
  const buffer = i.buffer ?? 0;
  const assumptions = [
    i.collectedShare === null
      ? 'Not enough history of past collections: half of the receivables falling due is assumed to be paid.'
      : `${Math.round(share * 100)}% of receivables falling due is expected to be paid (what was paid on past due dates).`,
    'Receivables already overdue are not counted as incoming; payables already overdue are counted as going out from the first day.',
    i.buffer === null ? 'No cash buffer is set, so only a negative balance is flagged.' : `Cash buffer ${buffer}.`,
  ];
  const win = [
    { days: 7 as const, rec: i.receivables.due7, pay: i.payables.due7 },
    { days: 14 as const, rec: i.receivables.due7 + i.receivables.due14, pay: i.payables.due7 + i.payables.due14 },
    { days: 30 as const, rec: i.receivables.due7 + i.receivables.due14 + i.receivables.due30, pay: i.payables.due7 + i.payables.due14 + i.payables.due30 },
  ];
  const horizons: CashHorizon[] = win.map((w) => {
    const inflow = r2(w.rec * share);
    const outflow = r2(i.payables.overdue + w.pay);
    const projected = r2(i.cashAndBank! + inflow - outflow);
    return { days: w.days, inflow, outflow, projected, status: projected < 0 ? 'SHORTFALL' : projected < buffer ? 'BELOW_BUFFER' : 'OK' };
  });
  const bad = horizons.find((h) => h.status !== 'OK');
  return {
    state: 'OK',
    reason: null,
    cashAndBank: i.cashAndBank,
    horizons,
    firstProblemDays: bad?.days ?? null,
    severity: horizons.some((h) => h.status === 'SHORTFALL') ? 'HIGH' : bad ? 'MEDIUM' : 'NONE',
    assumptions,
  };
}
