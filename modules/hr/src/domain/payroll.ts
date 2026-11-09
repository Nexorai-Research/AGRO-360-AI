import { add, dec, ratio, sub, toFixed } from '#kernel';
import type { Dec } from '#kernel';
import { eachDay, periodRange, weekdayOf } from './hr.ts';
import { computeMonthly } from './formula.ts';
import type { StructureLine } from './formula.ts';

// M12 payroll arithmetic, pure part (UC-217 / 221): paid days from attendance and leave, proration of the structure, the advance recovery that never takes net pay below the floor, and the payslip
// totals. No database, no clock, no rate of its own: every component, floor and weekly off is handed in. All money is exact decimals rounded to the paisa.

const Z: Dec = 0n;
const m2 = (v: Dec): string => toFixed(v, 2);
const sumDec = (xs: readonly Dec[]): Dec => xs.reduce((a, x) => add(a, x), Z);

export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE';
export interface LeaveFact {
  from: string;
  to: string;
  half: boolean;
  /** The part of the leave not covered by the balance (it is not paid). Applied to the LAST working days of the leave. */
  unpaidDays: number;
}
export interface PaidDaysInput {
  period: string;
  weeklyOff: readonly string[];
  joinDate: string;
  exitDate: string | null;
  attendance: ReadonlyMap<string, AttendanceStatus>;
  leaves: readonly LeaveFact[];
}
export interface PaidDays {
  periodDays: number;
  employedDays: number;
  workingDays: number;
  paidDays: string;
  unpaidDays: string;
  missingDays: string[];
}

/**
 * Days the employee is paid for. Weekly offs inside the employment window are paid; on every other day an approved leave decides (paid leave pays, the unpaid part does not), else the attendance
 * record (present pays, half day pays half, absent does not); a working day with neither is NOT paid and is listed so the preparer can look at it.
 */
export function paidDays(i: PaidDaysInput): PaidDays {
  const { from, to, days } = periodRange(i.period);
  const start = i.joinDate > from ? i.joinDate : from;
  const end = i.exitDate !== null && i.exitDate < to ? i.exitDate : to;
  if (end < start) return { periodDays: days, employedDays: 0, workingDays: 0, paidDays: '0.00', unpaidDays: '0.00', missingDays: [] };
  const window = eachDay(start, end);
  // leave per date: paid unless it falls among the last `unpaidDays` working days of its request
  const leaveDay = new Map<string, { paid: Dec }>();
  for (const l of i.leaves) {
    const dates = eachDay(l.from, l.to).filter((d) => !i.weeklyOff.includes(weekdayOf(d)));
    let unpaid = dec(String(l.unpaidDays));
    for (let k = dates.length - 1; k >= 0; k--) {
      const d = dates[k]!;
      const full = l.half ? dec('0.5') : dec('1');
      const lose = unpaid >= full ? full : unpaid;
      unpaid = sub(unpaid, lose);
      leaveDay.set(d, { paid: sub(dec('1'), lose) });
    }
  }
  let paid = Z;
  let working = 0;
  const missing: string[] = [];
  for (const d of window) {
    if (i.weeklyOff.includes(weekdayOf(d))) {
      paid = add(paid, dec('1'));
      continue;
    }
    working++;
    const lv = leaveDay.get(d);
    if (lv) {
      paid = add(paid, lv.paid);
      continue;
    }
    const st = i.attendance.get(d);
    if (st === 'PRESENT' || st === 'LEAVE') paid = add(paid, dec('1'));
    else if (st === 'HALF_DAY') paid = add(paid, dec('0.5'));
    else if (st === 'ABSENT') paid = add(paid, Z);
    else missing.push(d);
  }
  return {
    periodDays: days,
    employedDays: window.length,
    workingDays: working,
    paidDays: m2(paid),
    unpaidDays: m2(sub(dec(String(window.length)), paid)),
    missingDays: missing,
  };
}

export interface SlipLine {
  code: string;
  name: string;
  amount: string;
}
export interface AdvanceDue {
  advanceId: string;
  advanceNo: string;
  /** Instalment due this month. */
  due: string;
  /** What is still to be recovered; the instalment never exceeds it. */
  outstanding: string;
}
export interface SlipInput {
  period: string;
  lines: readonly StructureLine[];
  /** Values such as BASIC for formulas when the structure has no such line. */
  extra?: ReadonlyMap<string, Dec>;
  paidDays: string;
  incentive: string;
  advances: readonly AdvanceDue[];
  netPayFloor: string;
}
export interface Slip {
  earnings: SlipLine[];
  deductions: SlipLine[];
  gross: string;
  totalDeductions: string;
  incentive: string;
  advanceRecovery: string;
  advances: { advanceId: string; advanceNo: string; amount: string }[];
  deferredAdvance: string;
  net: string;
  warnings: { code: string; message: string }[];
}

/** One month's slip for one employee. Earnings and deductions marked `prorate` scale with paid days over calendar days; the incentive is added as an earning and is not prorated. */
export function computeSlip(i: SlipInput): Slip {
  const { days } = periodRange(i.period);
  const monthly = computeMonthly(i.lines, i.extra ?? new Map());
  const prorated = (amount: string, prorate: boolean): string => (prorate ? m2(ratio(dec(amount), dec(i.paidDays), dec(String(days)))) : amount);
  const earnings: SlipLine[] = [];
  const deductions: SlipLine[] = [];
  for (const m of monthly) {
    const line = { code: m.code, name: m.name, amount: prorated(m.amount, m.prorate) };
    (m.kind === 'EARNING' ? earnings : deductions).push(line);
  }
  const incentive = dec(i.incentive);
  const gross = add(sumDec(earnings.map((e) => dec(e.amount))), incentive);
  const ded = sumDec(deductions.map((d) => dec(d.amount)));
  const warnings: { code: string; message: string }[] = [];
  // advance recovery: oldest first, each limited by its balance, the total limited so net pay stays at or above the floor
  let room = sub(sub(gross, ded), dec(i.netPayFloor));
  if (room < Z) room = Z;
  const taken: { advanceId: string; advanceNo: string; amount: string }[] = [];
  let recovered = Z;
  let deferred = Z;
  for (const a of i.advances) {
    const want = dec(a.due) < dec(a.outstanding) ? dec(a.due) : dec(a.outstanding);
    if (want <= Z) continue;
    const take = want <= room ? want : room;
    if (take > Z) {
      taken.push({ advanceId: a.advanceId, advanceNo: a.advanceNo, amount: m2(take) });
      recovered = add(recovered, take);
      room = sub(room, take);
    }
    if (take < want) deferred = add(deferred, sub(want, take));
  }
  if (deferred > Z)
    warnings.push({
      code: 'ADVANCE_DEFERRED',
      message: `${m2(deferred)} of the advance instalment was not recovered because net pay would fall below the floor`,
    });
  const net = sub(sub(gross, ded), recovered);
  if (net < Z) warnings.push({ code: 'NEGATIVE_NET', message: 'the deductions are more than the earnings' });
  return {
    earnings,
    deductions,
    gross: m2(gross),
    totalDeductions: m2(ded),
    incentive: m2(incentive),
    advanceRecovery: m2(recovered),
    advances: taken,
    deferredAdvance: m2(deferred),
    net: m2(net),
    warnings,
  };
}

/** A reviewer's signed correction applied to a calculated slip; the net is recomputed and may not go below zero unless the caller accepts it. */
export function applyAdjustment(slip: Pick<Slip, 'gross' | 'totalDeductions' | 'advanceRecovery'>, adjustment: string): { net: string } {
  return { net: m2(add(sub(sub(dec(slip.gross), dec(slip.totalDeductions)), dec(slip.advanceRecovery)), dec(adjustment))) };
}

export interface JournalSlip {
  branchId: string;
  gross: string;
  totalDeductions: string;
  advanceRecovery: string;
  adjustment: string;
  net: string;
}
export interface JournalLine {
  account: 'EXPENSE' | 'PAYABLE' | 'DEDUCTIONS' | 'ADVANCES';
  branchId: string;
  debit?: string;
  credit?: string;
}
/**
 * The ONE journal of a run, by branch: Dr salary expense (gross, plus a positive adjustment), Cr salary payable (net), Cr deductions payable (component deductions plus a negative adjustment),
 * Cr employee advances (recovered). Debits equal credits for every branch by construction; the caller still checks.
 */
export function payrollJournal(slips: readonly JournalSlip[]): JournalLine[] {
  const by = new Map<string, { exp: Dec; net: Dec; ded: Dec; adv: Dec }>();
  for (const s of slips) {
    const e = by.get(s.branchId) ?? { exp: Z, net: Z, ded: Z, adv: Z };
    const adj = dec(s.adjustment);
    e.exp = add(e.exp, add(dec(s.gross), adj > Z ? adj : Z));
    e.net = add(e.net, dec(s.net));
    e.ded = add(e.ded, add(dec(s.totalDeductions), adj < Z ? -adj : Z));
    e.adv = add(e.adv, dec(s.advanceRecovery));
    by.set(s.branchId, e);
  }
  const out: JournalLine[] = [];
  for (const [branchId, e] of [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (e.exp > Z) out.push({ account: 'EXPENSE', branchId, debit: m2(e.exp) });
    if (e.net > Z) out.push({ account: 'PAYABLE', branchId, credit: m2(e.net) });
    else if (e.net < Z) out.push({ account: 'PAYABLE', branchId, debit: m2(-e.net) });
    if (e.ded > Z) out.push({ account: 'DEDUCTIONS', branchId, credit: m2(e.ded) });
    if (e.adv > Z) out.push({ account: 'ADVANCES', branchId, credit: m2(e.adv) });
  }
  return out;
}

// ---- incentives (UC-219) ------------------------------------------------------------------------------------------------------------------------------
export interface CommissionFact {
  employeeId: string;
  kind: 'SALE' | 'RETURN' | 'COLLECTION';
  /** Amount of the document (before tax for sales and returns, as the caller decides; the rule says which). */
  amount: string;
  date: string;
  docNo: string;
  categoryId?: string | null;
}
export interface Slab {
  from: string;
  to: string | null;
  ratePct: string;
}
export interface IncentiveRuleFacts {
  basis: 'SALES' | 'COLLECTION';
  categoryId: string | null;
  ratePct: string | null;
  slabs: readonly Slab[];
}
export interface IncentiveResult {
  baseAmount: string;
  returnsAmount: string;
  netBase: string;
  ratePct: string;
  amount: string;
  detail: { docNo: string; kind: string; date: string; amount: string }[];
}
/** The rate on a base from a slab table: the slab whose `from` is the highest not above the base (a `to` of null is open ended). */
export function slabRate(slabs: readonly Slab[], base: string): string {
  const b = dec(base);
  let best: Slab | null = null;
  for (const s of slabs) if (dec(s.from) <= b && (s.to === null || b < dec(s.to)) && (best === null || dec(s.from) > dec(best.from))) best = s;
  return best ? best.ratePct : '0';
}
/** Commission of one employee for one rule: sales (or collections) of the period less the returns of the period, times the rate. Never negative. */
export function incentiveFor(rule: IncentiveRuleFacts, facts: readonly CommissionFact[]): IncentiveResult {
  const match = (f: CommissionFact): boolean => rule.categoryId === null || f.categoryId === rule.categoryId;
  const kinds = rule.basis === 'SALES' ? (['SALE', 'RETURN'] as const) : (['COLLECTION'] as const);
  const used = facts.filter((f) => (kinds as readonly string[]).includes(f.kind) && match(f));
  const base = sumDec(used.filter((f) => f.kind !== 'RETURN').map((f) => dec(f.amount)));
  const back = sumDec(used.filter((f) => f.kind === 'RETURN').map((f) => dec(f.amount)));
  const net = sub(base, back) > Z ? sub(base, back) : Z;
  const rate = rule.ratePct ?? slabRate(rule.slabs, m2(net));
  const amount = ratio(net, dec(rate), dec('100'));
  return {
    baseAmount: m2(base),
    returnsAmount: m2(back),
    netBase: m2(net),
    ratePct: toFixed(dec(rate), 4),
    amount: m2(amount),
    detail: used.map((f) => ({ docNo: f.docNo, kind: f.kind, date: f.date, amount: f.amount })),
  };
}
