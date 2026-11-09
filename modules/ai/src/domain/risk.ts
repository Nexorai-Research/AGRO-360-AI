// M15 credit-risk score from payment behaviour. Pure and explainable: a 0-100 score (100 = highest risk) built from four visible parts, each with its reason.
// A suggestion for the person deciding on credit or on whom to call first; it never changes a limit or puts a hold (that stays with M09 rules and people).
export interface PaymentFacts {
  items: number;
  billed: number;
  paidOnTime: number;
  paidLate: number;
  overdueNow: number;
  maxDaysOverdue: number;
}
export interface RiskScore {
  score: number;
  band: 'LOW' | 'MEDIUM' | 'HIGH' | 'NO_HISTORY';
  reasons: string[];
  /** Higher = call first: overdue amount weighted by the score. */
  priority: number;
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const pct = (n: number): string => `${Math.round(n * 100)}%`;

export function scoreCredit(f: PaymentFacts): RiskScore {
  if (f.items === 0 || f.billed <= 0) return { score: 0, band: 'NO_HISTORY', reasons: ['No credit sales yet.'], priority: 0 };
  const reasons: string[] = [];
  const overdueShare = clamp(f.overdueNow / f.billed, 0, 1);
  const settled = f.paidOnTime + f.paidLate;
  const lateShare = settled > 0 ? f.paidLate / settled : 0;
  const ageing = clamp(f.maxDaysOverdue / 90, 0, 1);
  // weights: overdue share 40, oldest overdue 30, habit of paying late 30
  const score = Math.round(overdueShare * 40 + ageing * 30 + lateShare * 30);
  if (f.overdueNow > 0) reasons.push(`${pct(overdueShare)} of credit billed is overdue now.`);
  if (f.maxDaysOverdue > 0) reasons.push(`Oldest overdue item is ${f.maxDaysOverdue} days late.`);
  if (settled > 0 && lateShare > 0) reasons.push(`${pct(lateShare)} of past payments came after the due date.`);
  if (reasons.length === 0) reasons.push('Pays on time and nothing is overdue.');
  const band = score >= 60 ? 'HIGH' : score >= 30 ? 'MEDIUM' : 'LOW';
  return { score, band, reasons, priority: Math.round(f.overdueNow * (score / 100) * 100) / 100 };
}
