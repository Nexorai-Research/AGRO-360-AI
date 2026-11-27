// What the Inventory, Purchases, Sales and Staff dashboards show, worked out from the API answers. Pure; the screens only paint what these say.
// Money is added in paise (whole numbers), so many small amounts never drift a total.

const paise = (v) => Math.round(Number(v || 0) * 100);
const sumMoney = (list, pick) => list.reduce((a, x) => a + paise(pick(x)), 0) / 100;

/** Adds `amount` per name and returns the largest first. */
function ranked(list, nameOf, amountOf, top) {
  const by = new Map();
  for (const x of list) by.set(nameOf(x), (by.get(nameOf(x)) ?? 0) + paise(amountOf(x)));
  return [...by]
    .map(([name, v]) => ({ name, total: v / 100 }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name)))
    .slice(0, top);
}

/** Batches that still hold stock and expire within 90 days (GET /inventory/batches?expiringWithinDays=90), by how soon. */
export function expiryModel(batches, { top = 8 } = {}) {
  const list = batches?.items ?? [];
  const windows = [
    ['Within 30 days', 0, 30, 'age-bad'],
    ['31–60 days', 31, 60, 'age-warn2'],
    ['61–90 days', 61, 90, 'age-warn'],
  ].map(([name, from, to, tone]) => {
    const inside = list.filter((b) => b.daysToExpiry >= from && b.daysToExpiry <= to);
    return { name, tone, count: inside.length, value: sumMoney(inside, (b) => b.valueAtRisk) };
  });
  return {
    count: list.length,
    value: sumMoney(list, (b) => b.valueAtRisk),
    windows,
    soonest: [...list].sort((a, b) => a.daysToExpiry - b.daysToExpiry).slice(0, top),
    // the list is one page: say so when there are more batches than were read
    partial: Number(batches?.total ?? list.length) > list.length,
  };
}

/** The products holding the most stock value (the valuation rows are per product and branch). */
export const stockValueModel = (valuation, { top = 8 } = {}) =>
  ranked(
    valuation?.rows ?? [],
    (r) => r.skuName,
    (r) => r.value,
    top,
  );

const PAY_BUCKETS = [
  ['NOT_DUE', 'Not due', 'age-ok'],
  ['1-30', '1–30 days', 'age-info'],
  ['31-60', '31–60 days', 'age-warn'],
  ['61-90', '61–90 days', 'age-warn2'],
  ['90+', 'Over 90 days', 'age-bad'],
];

/** The payables ageing report: what is owed to suppliers, how late it is and to whom. Advances paid are shown apart, not taken off. */
export function payablesModel(aging, { top = 8 } = {}) {
  const rows = aging?.rows ?? [];
  const buckets = PAY_BUCKETS.map(([key, name, tone]) => ({ name, tone, amount: Number(aging?.totals?.[key] ?? 0) }));
  const total = sumMoney(buckets, (b) => b.amount);
  return {
    total,
    overdue: sumMoney(buckets.slice(1), (b) => b.amount),
    advance: sumMoney(rows, (r) => r.unallocatedAdvance),
    supplierCount: rows.filter((r) => paise(r.total) > 0).length,
    buckets,
    suppliers: ranked(
      rows,
      (r) => r.supplierName,
      (r) => r.total,
      top,
    ),
  };
}

/** `n` calendar days ending on `to` (YYYY-MM-DD), oldest first. */
function lastDays(to, n) {
  const end = Date.parse(`${to}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(end - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

/** Sales analysis grouped by day: today, the whole period the report covers, and a run of recent days with the empty ones kept as zero. */
export function salesModel(report, { days = 7 } = {}) {
  const rows = report?.rows ?? [];
  const by = new Map(rows.map((r) => [r.label, r]));
  const series = lastDays(report.to, days).map((key) => ({
    key,
    label: `${Number(key.slice(8))}/${Number(key.slice(5, 7))}`,
    total: Math.max(0, Number(by.get(key)?.netSales ?? 0)), // a day of returns only draws no bar
    net: Number(by.get(key)?.netSales ?? 0),
    count: Number(by.get(key)?.bills ?? 0),
  }));
  const today = series.at(-1);
  const total = sumMoney(rows, (r) => r.netSales);
  const bills = rows.reduce((a, r) => a + Number(r.bills || 0), 0);
  return { today: today.net, todayBills: today.count, total, bills, avgBill: bills ? Math.round(paise(total) / bills) / 100 : null, series };
}

const TENDER = { CASH: 'Cash', UPI_MANUAL: 'UPI', CARD_SLIP: 'Card', CREDIT: 'Credit (udhari)', MIXED: 'Mixed' };

/** How the bills of a list were paid, by bill value. Cancelled bills are left out. */
export function tenderModel(invoices) {
  const live = (invoices ?? []).filter((i) => i.status !== 'CANCELLED');
  return {
    bills: live.length,
    modes: ranked(
      live,
      (i) => TENDER[i.tenderMode] ?? i.tenderMode,
      (i) => i.total,
      10,
    ),
  };
}

/** Today's attendance of the active employees; whoever has no record is "Not marked". */
export function attendanceModel(employees, records) {
  const active = (employees ?? []).filter((e) => e.status !== 'EXITED');
  const status = new Map((records ?? []).map((a) => [a.employeeId, a.status]));
  const count = (s) => active.filter((e) => status.get(e.id) === s).length;
  return {
    active: active.length,
    present: count('PRESENT'),
    halfDay: count('HALF_DAY'),
    onLeave: count('LEAVE'),
    absent: count('ABSENT'),
    notMarked: active.filter((e) => !status.has(e.id)).length,
    byBranch: ranked(
      active,
      (e) => e.branchName ?? 'No branch',
      () => 1,
      8,
    ),
  };
}

/** Net pay per month across the payroll runs that stand (a draft or a reversed run is not pay), the last `months` of them. */
export function payrollModel(runs, { months = 6 } = {}) {
  const live = (runs ?? []).filter((r) => ['CALCULATED', 'APPROVED', 'PAID'].includes(r.status));
  const periods = [...new Set(live.map((r) => r.period))].sort().slice(-months);
  const series = periods.map((period) => ({
    period,
    total: sumMoney(
      live.filter((r) => r.period === period),
      (r) => r.netTotal,
    ),
  }));
  return {
    series,
    latest: series.at(-1) ?? null,
    toApprove: live.filter((r) => r.status === 'CALCULATED').length,
    toPay: live.filter((r) => r.status === 'APPROVED').length,
  };
}
