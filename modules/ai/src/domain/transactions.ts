// Transaction anomaly rules (UC-261, UC-258 credit extension). Pure, explainable, rules only: each finding says WHY in a sentence a shop owner can check against the records. A finding is a case for
// a person to look at, never an accusation: it names what happened and the usual level, and nothing is blocked, cancelled or reversed here (D02 F13). Thin data gives no finding.
import { duplicateRefunds } from './anomaly.ts';

export interface TxFinding {
  /** Which rule fired. */
  rule:
    | 'DISCOUNT_INVOICE'
    | 'DISCOUNT_CASHIER'
    | 'AFTER_HOURS'
    | 'REFUND_DUPLICATE'
    | 'REFUND_CASHIER'
    | 'ADJUSTMENT_LARGE'
    | 'ADJUSTMENT_PERSON'
    | 'ADJUSTMENT_REASON'
    | 'CREDIT_OVER_LIMIT'
    | 'CREDIT_UNUSUAL'
    | 'CREDIT_OVERDUE';
  kind: 'TRANSACTION' | 'CREDIT_EXTENSION';
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  title: string;
  detail: string;
  subjectRef: string;
  branchId: string | null;
  dedupeKey: string;
  facts: Record<string, string | number | null>;
}
export interface InvoiceRow {
  id: string;
  number: string;
  branchId: string;
  at: string;
  hour: number;
  by: string | null;
  byName: string | null;
  customerId: string | null;
  gross: number;
  discountTotal: number;
  discountPct: number;
  total: number;
  creditAmount: number;
}
export interface RefundRow {
  id: string;
  number: string;
  branchId: string;
  invoiceId: string;
  customerId: string | null;
  at: string;
  hour: number;
  by: string;
  byName: string | null;
  total: number;
  mode: string;
}
export interface AdjustmentRow {
  id: string;
  number: string;
  branchId: string;
  reason: string;
  value: number | null;
  date: string;
  createdAt: string;
  createdBy: string;
  createdByName: string | null;
}
const median = (a: readonly number[]): number => {
  if (a.length === 0) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};
const r2 = (n: number): number => Math.round(n * 100) / 100;
// a person is named, never shown by an internal id: when the directory has no name the finding says "a staff member" (the id stays in the finding's data)
export const nm = (n: string | null, _id: string | null): string => n ?? 'a staff member';
/** The date in the shop's time zone (IST, UTC+5:30) of an instant. */
export const istDay = (iso: string): string => new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 10);

/**
 * Discounts far above the usual. Needs 20+ invoices with a discount-share to know the usual. An invoice is flagged when its discount share is at least `minPct` AND clearly beyond the
 * usual (a modified z-score over 3.5 of the discounted invoices; twice the median when they are all alike). A cashier whose AVERAGE discount is double the franchise average over 10+ invoices is flagged once.
 */
export function unusualDiscounts(invoices: readonly InvoiceRow[], opts: { minPct?: number } = {}): TxFinding[] {
  const minPct = opts.minPct ?? 10;
  const withDisc = invoices.filter((i) => i.discountPct > 0);
  if (invoices.length < 20 || withDisc.length < 8) return [];
  const pcts = withDisc.map((i) => i.discountPct);
  const med = median(pcts);
  const mad = median(pcts.map((p) => Math.abs(p - med)));
  const beyond = (p: number): boolean => (mad === 0 ? p >= med * 2 : (0.6745 * (p - med)) / mad > 3.5);
  const out: TxFinding[] = [];
  for (const i of withDisc)
    if (i.discountPct >= minPct && beyond(i.discountPct))
      out.push({
        rule: 'DISCOUNT_INVOICE',
        kind: 'TRANSACTION',
        severity: i.discountPct >= minPct * 3 ? 'HIGH' : 'MEDIUM',
        title: `Invoice ${i.number}: ${i.discountPct}% discount (usual ${r2(med)}%)`,
        detail: `${nm(i.byName, i.by)} gave ${r2(i.discountTotal)} off ${r2(i.gross)}. Most discounted invoices are near ${r2(med)}%.`,
        subjectRef: i.id,
        branchId: i.branchId,
        dedupeKey: `DISC_INV:${i.id}`,
        facts: { discountPct: i.discountPct, usualPct: r2(med), discount: r2(i.discountTotal), by: i.by },
      });
  const all = invoices.reduce((s, i) => s + i.discountPct, 0) / invoices.length;
  const by = new Map<string, InvoiceRow[]>();
  for (const i of invoices) if (i.by) by.set(i.by, [...(by.get(i.by) ?? []), i]);
  for (const [id, list] of by) {
    if (list.length < 10) continue;
    const avg = list.reduce((s, i) => s + i.discountPct, 0) / list.length;
    if (avg >= all * 2 && avg >= minPct / 2)
      out.push({
        rule: 'DISCOUNT_CASHIER',
        kind: 'TRANSACTION',
        severity: 'MEDIUM',
        title: `${nm(list[0]!.byName, id)} discounts about ${r2(avg)}% on average (shop ${r2(all)}%)`,
        detail: `Over ${list.length} invoices. This is a pattern to talk about, not proof of a problem: it may reflect the customers this person serves.`,
        subjectRef: id,
        branchId: null,
        dedupeKey: `DISC_CASHIER:${id}`,
        facts: { avgPct: r2(avg), shopPct: r2(all), invoices: list.length },
      });
  }
  return out.sort((a, b) => (a.severity === b.severity ? a.title.localeCompare(b.title) : a.severity === 'HIGH' ? -1 : 1)).slice(0, 30);
}

/** Billing or refunding outside the shop's hours. One finding per person per day. `open` and `close` are hours of the day (default 7 and 21: not before 07:00, not from 21:00). */
export function afterHours(invoices: readonly InvoiceRow[], refunds: readonly RefundRow[], opts: { open?: number; close?: number } = {}): TxFinding[] {
  const open = opts.open ?? 7;
  const close = opts.close ?? 21;
  const odd = (h: number): boolean => h < open || h >= close;
  const groups = new Map<string, { by: string | null; name: string | null; day: string; branchId: string; n: number; total: number; hours: Set<number> }>();
  const add = (by: string | null, name: string | null, at: string, hour: number, branchId: string, amount: number): void => {
    if (!odd(hour)) return;
    const day = istDay(at);
    const k = `${by ?? 'unknown'}:${day}`;
    const g = groups.get(k) ?? { by, name, day, branchId, n: 0, total: 0, hours: new Set<number>() };
    g.n++;
    g.total += amount;
    g.hours.add(hour);
    groups.set(k, g);
  };
  for (const i of invoices) add(i.by, i.byName, i.at, i.hour, i.branchId, i.total);
  for (const r of refunds) add(r.by, r.byName, r.at, r.hour, r.branchId, r.total);
  return [...groups.values()]
    .map((g): TxFinding => ({
      rule: 'AFTER_HOURS',
      kind: 'TRANSACTION',
      severity: g.n >= 3 || g.total >= 50_000 ? 'MEDIUM' : 'LOW',
      title: `${nm(g.name, g.by)}: ${g.n} bill${g.n > 1 ? 's' : ''} or refund${g.n > 1 ? 's' : ''} outside ${open}:00-${close}:00 on ${g.day}`,
      detail: `Total ${r2(g.total)}, at hour${g.hours.size > 1 ? 's' : ''} ${[...g.hours].sort((a, b) => a - b).join(', ')}. Opening hours used: ${open}:00 to ${close}:00.`,
      subjectRef: g.by ?? 'unknown',
      branchId: g.branchId,
      dedupeKey: `AFTER_HOURS:${g.by ?? 'unknown'}:${g.day}`,
      facts: { count: g.n, total: r2(g.total), day: g.day, by: g.by },
    }))
    .sort((a, b) => Number(b.facts.total) - Number(a.facts.total))
    .slice(0, 30);
}

/** The same customer refunded the same amount twice in a day, and a person who does far more refunds than the others (5+ and 3 times the middle person, with at least 3 people refunding). */
export function refundPatterns(refunds: readonly RefundRow[]): TxFinding[] {
  const out: TxFinding[] = [];
  const dup = duplicateRefunds(refunds.map((r) => ({ id: r.id, customerId: r.customerId ?? `invoice:${r.invoiceId}`, amount: r.total, at: r.at })));
  const byId = new Map(refunds.map((r) => [r.id, r]));
  for (const d of dup) {
    const r = byId.get(d.id)!;
    const first = byId.get(d.duplicateOf)!;
    out.push({
      rule: 'REFUND_DUPLICATE',
      kind: 'TRANSACTION',
      severity: 'HIGH',
      title: `Refund ${r.number} repeats ${first.number}: ${r2(r.total)} twice`,
      detail: d.reason,
      subjectRef: r.id,
      branchId: r.branchId,
      dedupeKey: `REFUND_DUP:${r.id}`,
      facts: { amount: r2(r.total), first: first.number, by: r.by },
    });
  }
  const per = new Map<string, RefundRow[]>();
  for (const r of refunds) per.set(r.by, [...(per.get(r.by) ?? []), r]);
  if (per.size >= 3) {
    const typical = median([...per.values()].map((l) => l.length));
    for (const [id, list] of per)
      if (list.length >= 5 && list.length >= typical * 3)
        out.push({
          rule: 'REFUND_CASHIER',
          kind: 'TRANSACTION',
          severity: 'MEDIUM',
          title: `${nm(list[0]!.byName, id)} made ${list.length} refunds (the usual person makes ${r2(typical)})`,
          detail: `Total refunded ${r2(list.reduce((s, r) => s + r.total, 0))}. Check the reasons on the returns; some branches simply have more returns.`,
          subjectRef: id,
          branchId: null,
          dedupeKey: `REFUND_CASHIER:${id}`,
          facts: { refunds: list.length, typical: r2(typical), total: r2(list.reduce((s, r) => s + r.total, 0)) },
        });
  }
  return out;
}

/** Stock adjustments that stand out: one far larger than the usual, many by one person in a week, repeated theft or leakage by one person. */
export function stockAdjustmentPatterns(adj: readonly AdjustmentRow[]): TxFinding[] {
  const out: TxFinding[] = [];
  const values = adj.map((a) => a.value).filter((v): v is number => v !== null && v > 0);
  if (values.length >= 5) {
    const med = median(values);
    for (const a of adj)
      if (a.value !== null && med > 0 && a.value >= med * 3 && a.value >= 1000)
        out.push({
          rule: 'ADJUSTMENT_LARGE',
          kind: 'TRANSACTION',
          severity: a.value >= med * 10 ? 'HIGH' : 'MEDIUM',
          title: `Stock adjustment ${a.number}: ${r2(a.value)} (usual ${r2(med)})`,
          detail: `${a.reason.toLowerCase()} on ${a.date}, raised by ${nm(a.createdByName, a.createdBy)}.`,
          subjectRef: a.id,
          branchId: a.branchId,
          dedupeKey: `ADJ_LARGE:${a.id}`,
          facts: { value: r2(a.value), usual: r2(med), reason: a.reason, by: a.createdBy },
        });
  }
  const by = new Map<string, AdjustmentRow[]>();
  for (const a of adj) by.set(a.createdBy, [...(by.get(a.createdBy) ?? []), a]);
  for (const [id, list] of by) {
    const sorted = [...list].sort((x, y) => x.date.localeCompare(y.date));
    for (let i = 0; i + 2 < sorted.length; i++) {
      const span = (Date.parse(sorted[i + 2]!.date) - Date.parse(sorted[i]!.date)) / 86_400_000;
      if (span <= 7) {
        out.push({
          rule: 'ADJUSTMENT_PERSON',
          kind: 'TRANSACTION',
          severity: 'MEDIUM',
          title: `${nm(list[0]!.createdByName, id)} raised 3 stock adjustments within ${Math.max(span, 1)} days`,
          detail: `${sorted[i]!.number}, ${sorted[i + 1]!.number} and ${sorted[i + 2]!.number}. Each was approved by a different person, as the rule requires; the pattern is what is worth a look.`,
          subjectRef: id,
          branchId: null,
          dedupeKey: `ADJ_PERSON:${id}:${sorted[i]!.date}`,
          facts: { count: list.length, from: sorted[i]!.date, by: id },
        });
        break;
      }
    }
    const shrink = list.filter((a) => a.reason === 'THEFT' || a.reason === 'LEAKAGE');
    if (shrink.length >= 2)
      out.push({
        rule: 'ADJUSTMENT_REASON',
        kind: 'TRANSACTION',
        severity: shrink.length >= 4 ? 'HIGH' : 'MEDIUM',
        title: `${nm(list[0]!.createdByName, id)} wrote off stock as theft or leakage ${shrink.length} times`,
        detail: `${shrink.map((a) => a.number).join(', ')}. Compare with the stock counts and the shelf.`,
        subjectRef: id,
        branchId: null,
        dedupeKey: `ADJ_REASON:${id}`,
        facts: { count: shrink.length, by: id },
      });
  }
  return out.slice(0, 30);
}

export interface CreditCustomer {
  customerId: string;
  label: string;
  creditLimit: number;
  outstanding: number;
  oldestOverdueDays: number;
}
/**
 * Credit given in a way that stands out (SRC-196): to a customer whose balance is above the limit set, to a customer with no limit set at all, to one whose oldest bill is more than 90 days
 * overdue, or an invoice on credit three times the customer's usual (4+ credit invoices to compare). Seen on the next pass after the sale, because M07 cannot call M15 (the core never calls the AI).
 */
export function creditExtension(customers: readonly CreditCustomer[], creditInvoices: readonly InvoiceRow[]): TxFinding[] {
  const byCust = new Map<string, InvoiceRow[]>();
  for (const i of creditInvoices) if (i.customerId && i.creditAmount > 0) byCust.set(i.customerId, [...(byCust.get(i.customerId) ?? []), i]);
  const out: TxFinding[] = [];
  for (const c of customers) {
    const list = byCust.get(c.customerId);
    if (!list || list.length === 0) continue;
    const given = list.reduce((s, i) => s + i.creditAmount, 0);
    const base = {
      kind: 'CREDIT_EXTENSION' as const,
      subjectRef: c.customerId,
      branchId: null,
      facts: { limit: c.creditLimit, outstanding: r2(c.outstanding), givenRecently: r2(given), creditInvoices: list.length },
    };
    if (c.creditLimit > 0 && c.outstanding > c.creditLimit)
      out.push({
        ...base,
        rule: 'CREDIT_OVER_LIMIT',
        severity: 'HIGH',
        title: `${c.label}: owes ${r2(c.outstanding)} against a limit of ${r2(c.creditLimit)}`,
        detail: `${list.length} credit invoice(s) in the last days, ${r2(given)} on credit. The balance is above the limit.`,
        dedupeKey: `CREDIT_OVER:${c.customerId}`,
      });
    else if (c.creditLimit === 0 && c.outstanding > 0)
      out.push({
        ...base,
        rule: 'CREDIT_OVER_LIMIT',
        severity: 'MEDIUM',
        title: `${c.label}: credit given with no credit limit set`,
        detail: `${r2(given)} on credit recently and ${r2(c.outstanding)} outstanding, but the customer has no limit.`,
        dedupeKey: `CREDIT_NOLIMIT:${c.customerId}`,
      });
    if (c.oldestOverdueDays > 90)
      out.push({
        ...base,
        rule: 'CREDIT_OVERDUE',
        severity: 'HIGH',
        title: `${c.label}: more credit given while a bill is ${c.oldestOverdueDays} days overdue`,
        detail: `${r2(given)} on credit recently on top of an old unpaid bill.`,
        dedupeKey: `CREDIT_OVERDUE:${c.customerId}`,
      });
    if (list.length >= 4) {
      const med = median(list.map((i) => i.creditAmount));
      const big = list.find((i) => med > 0 && i.creditAmount >= med * 3);
      if (big)
        out.push({
          ...base,
          rule: 'CREDIT_UNUSUAL',
          severity: 'MEDIUM',
          title: `${c.label}: invoice ${big.number} on credit is ${r2(big.creditAmount)} (usual ${r2(med)})`,
          detail: `Three times the customer's usual credit invoice.`,
          dedupeKey: `CREDIT_UNUSUAL:${big.id}`,
        });
    }
  }
  return out;
}
