// Customer intelligence (UC-258 credit risk, UC-259 collection priority, UC-260 inactivity and churn). Pure and explainable: every score is a sum of named points, so a person can see
// WHY. Nothing here changes a limit, blocks a sale or contacts a customer: credit decisions stay with M09 and a person (D3301 tier T3), messages need consent and approval (M14).
export interface CustomerSignal {
  customerId: string;
  label: string;
  creditLimit: number;
  outstanding: number;
  overdue: number;
  oldestOverdueDays: number;
  settledDocs: number;
  avgDaysLate: number | null;
  daysSincePurchase: number | null;
  purchases90: number;
  purchasesPrev90: number;
  spend90: number;
  spendPrev90: number;
  onHold: boolean;
}
export type Band = 'LOW' | 'MEDIUM' | 'HIGH';
export interface Factor {
  name: string;
  points: number;
  detail: string;
}
export interface CreditRisk {
  customerId: string;
  label: string;
  state: 'OK' | 'INSUFFICIENT_DATA';
  score: number | null;
  band: Band | null;
  factors: Factor[];
  reason: string | null;
}
const band = (s: number): Band => (s >= 60 ? 'HIGH' : s >= 30 ? 'MEDIUM' : 'LOW');

/** 0..100, higher = riskier. Needs some history (a settled document or an open balance), else INSUFFICIENT_DATA rather than a guess. */
export function creditRisk(c: CustomerSignal): CreditRisk {
  const base = { customerId: c.customerId, label: c.label };
  if (c.settledDocs === 0 && c.outstanding === 0)
    return { ...base, state: 'INSUFFICIENT_DATA', score: null, band: null, factors: [], reason: 'no credit history yet' };
  const f: Factor[] = [];
  const add = (name: string, points: number, detail: string): void => {
    if (points > 0) f.push({ name, points: Math.round(points), detail });
  };
  if (c.avgDaysLate !== null) add('pays late', Math.min(30, Math.max(0, c.avgDaysLate) * 1.5), `pays ${c.avgDaysLate} days after the due date on average`);
  add('oldest overdue', Math.min(25, c.oldestOverdueDays / 3), `oldest unpaid bill is ${c.oldestOverdueDays} days overdue`);
  const share = c.outstanding > 0 ? c.overdue / c.outstanding : 0;
  add('overdue share', share * 20, `${Math.round(share * 100)}% of the balance is overdue`);
  if (c.creditLimit > 0) {
    const use = c.outstanding / c.creditLimit;
    add('limit use', Math.min(20, Math.max(0, use - 0.7) * 66), `uses ${Math.round(use * 100)}% of the credit limit`);
  } else if (c.outstanding > 0) add('no limit', 10, 'owes money but has no credit limit set');
  if (c.onHold) add('on hold', 5, 'credit is on hold');
  const score = Math.min(
    100,
    f.reduce((s, x) => s + x.points, 0),
  );
  return { ...base, state: 'OK', score, band: band(score), factors: f, reason: null };
}

export interface CollectionItem {
  rank: number;
  customerId: string;
  label: string;
  overdue: number;
  oldestOverdueDays: number;
  priority: number;
  why: string;
}
/** Who to chase first: money at stake weighted by age and by how reliably this customer pays once reminded. Customers with nothing overdue are not listed. */
export function collectionPriority(list: readonly CustomerSignal[], top = 20): CollectionItem[] {
  return list
    .filter((c) => c.overdue > 0)
    .map((c) => {
      const age = 1 + Math.min(c.oldestOverdueDays, 180) / 60;
      const slow = c.avgDaysLate !== null && c.avgDaysLate > 30 ? 1.2 : 1;
      const priority = Math.round(c.overdue * age * slow);
      return {
        customerId: c.customerId,
        label: c.label,
        overdue: c.overdue,
        oldestOverdueDays: c.oldestOverdueDays,
        priority,
        why: `${c.overdue} overdue, oldest ${c.oldestOverdueDays} days${slow > 1 ? ', usually pays late' : ''}`,
      };
    })
    .sort((a, b) => b.priority - a.priority || a.customerId.localeCompare(b.customerId))
    .slice(0, top)
    .map((x, i) => ({ rank: i + 1, ...x }));
}

export type Engagement = 'ACTIVE' | 'AT_RISK' | 'INACTIVE' | 'NEW_OR_UNKNOWN';
export interface Churn {
  customerId: string;
  label: string;
  state: Engagement;
  reason: string;
  daysSincePurchase: number | null;
  spendChangePct: number | null;
}
/** INACTIVE: bought before but nothing for 90 days. AT_RISK: bought in the last 90 days but clearly less than in the 90 before. No purchases at all = unknown, never "churned". */
export function churnRisk(c: CustomerSignal): Churn {
  const base = { customerId: c.customerId, label: c.label, daysSincePurchase: c.daysSincePurchase };
  const change = c.spendPrev90 > 0 ? Math.round(((c.spend90 - c.spendPrev90) / c.spendPrev90) * 100) : null;
  if (c.daysSincePurchase === null) return { ...base, state: 'NEW_OR_UNKNOWN', reason: 'no purchases recorded', spendChangePct: change };
  if (c.purchases90 === 0) return { ...base, state: 'INACTIVE', reason: `no purchase for ${c.daysSincePurchase} days`, spendChangePct: change };
  if (c.purchasesPrev90 >= 2 && c.spendPrev90 > 0 && c.spend90 <= c.spendPrev90 * 0.5)
    return { ...base, state: 'AT_RISK', reason: `spend fell ${Math.abs(change ?? 0)}% against the 90 days before`, spendChangePct: change };
  return { ...base, state: c.purchases90 + c.purchasesPrev90 < 2 ? 'NEW_OR_UNKNOWN' : 'ACTIVE', reason: 'buying as usual', spendChangePct: change };
}
