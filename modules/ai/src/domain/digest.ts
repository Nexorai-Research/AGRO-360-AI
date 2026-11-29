// Daily exception digest (UC-371) and weekly business insights (UC-268). Pure: the API layer scans the franchise through the owning modules' ports and hands the results here. The digest lists
// only what needs a person's attention, most severe first, each with a reason and a link to the evidence. Weekly insights add the week against the week before and three things to do.
import type { CollectionItem } from './customers.ts';
import type { CashRisk } from './cashflow.ts';
import type { ExpiryRisk } from './expiry.ts';
import type { ReorderResult } from './reorder.ts';

export type Severity = 'HIGH' | 'MEDIUM' | 'LOW';
export type ExceptionKind =
  | 'STOCKOUT'
  | 'EXPIRY'
  | 'CASH_FLOW'
  | 'COLLECTION'
  | 'CHURN'
  | 'SEASONAL_ANOMALY'
  | 'DATA_QUALITY'
  | 'DRIFT'
  | 'COMPLIANCE'
  | 'SECURITY'
  | 'TRANSACTION'
  | 'CREDIT_EXTENSION';
export interface Exception {
  kind: ExceptionKind;
  severity: Severity;
  title: string;
  detail: string;
  /** What the exception is about (a product id, a customer id, ...); with `kind` it makes the dedupe key. */
  subjectRef: string;
  branchId: string | null;
  /** API path of the evidence. */
  link: string;
  dedupeKey: string;
  /** Numbers behind the title, for the risk register. */
  facts: Record<string, string | number | null>;
}
const rank: Record<Severity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };

export interface StockScanItem {
  skuId: string;
  skuName: string;
  result: ReorderResult;
  leadTimeDays: number;
  safetyDays: number;
}
export interface DigestInput {
  branchId: string | null;
  stock: readonly StockScanItem[];
  expiry: readonly ExpiryRisk[];
  collections: readonly CollectionItem[];
  inactiveCustomers: number;
  atRiskCustomers: number;
  cash: CashRisk | null;
  seasonal: readonly { skuId: string; skuName: string; ratio: number; direction: 'ABOVE' | 'BELOW'; detail: string }[];
  /** Findings from other modules (compliance alerts, security incidents), already shaped as exceptions. */
  extra?: readonly Exception[];
}
export interface Digest {
  counts: Record<Severity, number>;
  total: number;
  summary: string;
  items: Exception[];
  /** Parts of the scan that could not run, so a short digest is never mistaken for a clean bill of health. */
  notScanned: string[];
  /** Items a person snoozed: hidden, counted, and back when the snooze ends. */
  snoozed: number;
}
const q = (qs: Record<string, string | null | undefined>): string =>
  new URLSearchParams(Object.entries(qs).filter((e): e is [string, string] => typeof e[1] === 'string')).toString();

export function buildDigest(i: DigestInput, opts: { max?: number; notScanned?: string[]; hidden?: ReadonlySet<string> } = {}): Digest {
  const items: Exception[] = [];
  for (const s of i.stock) {
    const r = s.result;
    if (r.state !== 'RECOMMEND' || r.daysOfCover === null) continue;
    const need = s.leadTimeDays + s.safetyDays;
    if (r.daysOfCover > need) continue;
    const high = r.daysOfCover < s.leadTimeDays;
    items.push({
      kind: 'STOCKOUT',
      severity: high ? 'HIGH' : 'MEDIUM',
      title: `${s.skuName} may run out in ${Math.max(0, Math.floor(r.daysOfCover))} days`,
      detail: `${r.daysOfCover} days of cover at ${r.dailyDemand} a day; the supplier takes ${s.leadTimeDays} days${high ? ', so stock runs out before a new order can arrive' : ''}. The engine would buy ${r.quantity}.`,
      subjectRef: s.skuId,
      branchId: i.branchId,
      link: `/ai/forecast/explain?${q({ product: s.skuId, branch: i.branchId })}`,
      dedupeKey: `STOCKOUT:${s.skuId}:${i.branchId ?? ''}`,
      facts: { daysOfCover: r.daysOfCover, dailyDemand: r.dailyDemand, suggestedQty: r.quantity, stockoutDate: r.stockoutDate },
    });
  }
  for (const e of i.expiry.filter((x) => x.severity === 'EXPIRED' || x.severity === 'HIGH' || x.severity === 'MEDIUM').slice(0, 15)) {
    items.push({
      kind: 'EXPIRY',
      severity: e.severity === 'MEDIUM' ? 'MEDIUM' : 'HIGH',
      title:
        e.severity === 'EXPIRED'
          ? `${e.skuName} batch ${e.batchNo} has expired`
          : `${e.skuName} batch ${e.batchNo}: ${e.atRiskQty} units may not sell before ${e.expiryDate}`,
      detail: e.note,
      subjectRef: e.batchId,
      branchId: e.branchId,
      link: `/ai/stock/expiry-risk?${q({ branch: e.branchId })}`,
      dedupeKey: `EXPIRY:${e.batchId}:${e.branchId}`,
      facts: { daysLeft: e.daysLeft, atRiskQty: e.atRiskQty, atRiskValue: e.atRiskValue, action: e.action },
    });
  }
  for (const c of i.collections.slice(0, 5)) {
    items.push({
      kind: 'COLLECTION',
      severity: c.oldestOverdueDays > 60 ? 'HIGH' : 'MEDIUM',
      title: `${c.label}: ${c.overdue} overdue`,
      detail: c.why,
      subjectRef: c.customerId,
      branchId: null,
      link: '/ai/customers/collection-priority',
      dedupeKey: `COLLECTION:${c.customerId}`,
      facts: { overdue: c.overdue, oldestOverdueDays: c.oldestOverdueDays, rank: c.rank },
    });
  }
  if (i.cash && i.cash.state === 'OK' && i.cash.severity && i.cash.severity !== 'NONE') {
    const h = i.cash.horizons.find((x) => x.days === i.cash!.firstProblemDays)!;
    items.push({
      kind: 'CASH_FLOW',
      severity: i.cash.severity === 'HIGH' ? 'HIGH' : 'MEDIUM',
      title: h.status === 'SHORTFALL' ? `Cash may run short within ${h.days} days` : `Cash may fall below the buffer within ${h.days} days`,
      detail: `Projected ${inr(h.projected)} after ${inr(h.inflow)} expected in and ${inr(h.outflow)} due out. ${i.cash.assumptions[0] ?? ''}`,
      subjectRef: 'cash',
      branchId: null,
      link: '/ai/cashflow',
      dedupeKey: 'CASH_FLOW:cash',
      facts: { projected: h.projected, days: h.days, inflow: h.inflow, outflow: h.outflow },
    });
  }
  if (i.inactiveCustomers + i.atRiskCustomers > 0)
    items.push({
      kind: 'CHURN',
      severity: 'LOW',
      title: `${i.inactiveCustomers} customers have stopped buying, ${i.atRiskCustomers} are buying much less`,
      detail: 'No purchase for 90 days, or spend at half of the 90 days before.',
      subjectRef: 'customers',
      branchId: null,
      link: '/ai/customers/churn',
      dedupeKey: 'CHURN:customers',
      facts: { inactive: i.inactiveCustomers, atRisk: i.atRiskCustomers },
    });
  for (const a of i.seasonal.slice(0, 5))
    items.push({
      kind: 'SEASONAL_ANOMALY',
      severity: 'MEDIUM',
      title: `${a.skuName} is selling ${a.direction === 'ABOVE' ? 'far above' : 'far below'} the same weeks last year`,
      detail: a.detail,
      subjectRef: a.skuId,
      branchId: i.branchId,
      link: `/ai/anomalies/seasonal?${q({ product: a.skuId, branch: i.branchId })}`,
      dedupeKey: `SEASONAL_ANOMALY:${a.skuId}:${i.branchId ?? ''}`,
      facts: { ratio: a.ratio },
    });
  items.push(...(i.extra ?? []));
  return finish(items, opts);
}

function finish(all: Exception[], opts: { max?: number; notScanned?: string[]; hidden?: ReadonlySet<string>; alreadySnoozed?: number }): Digest {
  const hidden = opts.hidden ?? new Set<string>();
  const items = all.filter((x) => !hidden.has(x.dedupeKey));
  const snoozed = all.length - items.length + (opts.alreadySnoozed ?? 0);
  items.sort((a, b) => rank[a.severity] - rank[b.severity] || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
  const max = opts.max ?? 30;
  const shown = items.slice(0, max);
  const counts: Record<Severity, number> = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const x of items) counts[x.severity]++;
  const notScanned = opts.notScanned ?? [];
  const tail = `${snoozed ? `; ${snoozed} snoozed` : ''}${notScanned.length ? `; not scanned: ${notScanned.join(', ')}` : ''}`;
  const summary =
    items.length === 0
      ? `Nothing needs attention in what was scanned${tail}.`
      : `${counts.HIGH} urgent, ${counts.MEDIUM} to watch, ${counts.LOW} for information${items.length > max ? `; the first ${max} are shown` : ''}${tail}.`;
  return { counts, total: items.length, summary, items: shown, notScanned, snoozed };
}

/**
 * One digest for several branches (UC-371). The same finding seen from two branches (a customer who owes money, the cash position) is listed once; the most severe copy wins. Snoozed items stay hidden.
 */
export function mergeDigests(ds: readonly Digest[], opts: { max?: number; hidden?: ReadonlySet<string> } = {}): Digest {
  const by = new Map<string, Exception>();
  for (const d of ds)
    for (const x of d.items) {
      const cur = by.get(x.dedupeKey);
      if (!cur || rank[x.severity] < rank[cur.severity]) by.set(x.dedupeKey, x);
    }
  const notScanned = [...new Set(ds.flatMap((d) => d.notScanned))];
  return finish([...by.values()], { ...opts, notScanned, alreadySnoozed: ds.reduce((n, d) => n + d.snoozed, 0) });
}

export interface WeeklyInput {
  weekEnd: string;
  salesThisWeek: number | null;
  salesLastWeek: number | null;
  movers: readonly { skuName: string; thisWeek: number; lastWeek: number }[];
  digest: Digest;
  overdueTotal: number | null;
  cash: CashRisk | null;
}
export interface Weekly {
  weekEnd: string;
  headline: string;
  sales: { thisWeek: number | null; lastWeek: number | null; changePct: number | null };
  risingProducts: { skuName: string; changePct: number }[];
  fallingProducts: { skuName: string; changePct: number }[];
  counts: Digest['counts'];
  actions: string[];
  notes: string[];
}
/** The week in numbers and up to three things to do first. A figure that could not be read stays null and is said so; it is never shown as zero. */
export function weeklyInsights(i: WeeklyInput): Weekly {
  const change =
    i.salesThisWeek !== null && i.salesLastWeek !== null && i.salesLastWeek > 0
      ? Math.round(((i.salesThisWeek - i.salesLastWeek) / i.salesLastWeek) * 1000) / 10
      : null;
  const pctOf = (m: { thisWeek: number; lastWeek: number }): number => Math.round(((m.thisWeek - m.lastWeek) / m.lastWeek) * 1000) / 10;
  const eligible = i.movers.filter((m) => m.lastWeek >= 5);
  const risingProducts = eligible
    .filter((m) => m.thisWeek > m.lastWeek)
    .sort((a, b) => pctOf(b) - pctOf(a))
    .slice(0, 3)
    .map((m) => ({ skuName: m.skuName, changePct: pctOf(m) }));
  const fallingProducts = eligible
    .filter((m) => m.thisWeek < m.lastWeek)
    .sort((a, b) => pctOf(a) - pctOf(b))
    .slice(0, 3)
    .map((m) => ({ skuName: m.skuName, changePct: pctOf(m) }));
  const notes: string[] = [];
  if (i.salesThisWeek === null) notes.push('Sales for the week could not be read.');
  if (change === null && i.salesThisWeek !== null) notes.push('Last week had no sales to compare with.');
  if (eligible.length < i.movers.length)
    notes.push('Products that sold fewer than 5 units last week are left out of the movers, because a small base makes percentages misleading.');
  const actions = i.digest.items
    .filter((x) => x.severity !== 'LOW')
    .slice(0, 3)
    .map((x) => x.title);
  const headline =
    i.salesThisWeek === null
      ? 'Sales for the week are not available.'
      : change === null
        ? `Sales this week: ${i.salesThisWeek}.`
        : `Sales this week: ${i.salesThisWeek}, ${change >= 0 ? 'up' : 'down'} ${Math.abs(change)}% on last week.`;
  return {
    weekEnd: i.weekEnd,
    headline,
    sales: { thisWeek: i.salesThisWeek, lastWeek: i.salesLastWeek, changePct: change },
    risingProducts,
    fallingProducts,
    counts: i.digest.counts,
    actions,
    notes,
  };
}

/** ₹3,21,217 or −₹3,21,217: an amount in a sentence a person reads (AUX-191). */
export function inr(v: number | string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  const body = Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  return `${n < 0 ? '−' : ''}₹${body}`;
}
