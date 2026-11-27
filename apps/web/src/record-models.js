// What the dashboard of one supplier, product, employee or warehouse, and the cash dashboard, show, worked out from the API answers. Pure.
import { countBy, words } from './area-models.js';

const DAY = 86_400_000;
const num = (v) => Number(v ?? 0) || 0;
/** Money is added in paise so that sums do not drift. */
const sum = (list, pick) => (list ?? []).reduce((a, x) => a + Math.round(num(pick(x)) * 100), 0) / 100;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (key) => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
/** The calendar day `days` before `today` (YYYY-MM-DD). */
export const dayBefore = (today, days) => new Date(Date.parse(`${today}T00:00:00Z`) - days * DAY).toISOString().slice(0, 10);

/** Totals under each name, the largest first. Rows that add up to nothing are left out. */
function totals(list, nameOf, valueOf, top = 8) {
  const by = new Map();
  for (const x of list ?? []) by.set(nameOf(x), (by.get(nameOf(x)) ?? 0) + Math.round(num(valueOf(x)) * 100));
  return [...by]
    .map(([name, v]) => ({ name, total: v / 100 }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name)))
    .slice(0, top);
}

/** One supplier: what is owed, what is late, what is still on order. */
export function supplierModel({ ledger, bills, orders, receipts }, { today, months = 6, top = 8 }) {
  const posted = (bills ?? []).filter((b) => b.status === 'POSTED' && b.kind !== 'DEBIT_NOTE');
  const unpaid = posted.filter((b) => num(b.outstanding) > 0);
  const late = unpaid.filter((b) => b.dueDate && b.dueDate < today);
  const keys = [];
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  for (let i = months - 1; i >= 0; i--) keys.push(new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
  return {
    balance: ledger ? num(ledger.closing) : null,
    advance: ledger ? num(ledger.unallocatedAdvance) : null,
    unpaid: unpaid.length,
    unpaidAmount: sum(unpaid, (b) => b.outstanding),
    overdue: late.length,
    overdueAmount: sum(late, (b) => b.outstanding),
    draftBills: (bills ?? []).filter((b) => b.status === 'DRAFT').length,
    openOrders: (orders ?? []).filter((o) => ['DRAFT', 'SUBMITTED', 'APPROVED', 'PART_RECEIVED'].includes(o.status)).length,
    draftReceipts: (receipts ?? []).filter((r) => r.status === 'DRAFT').length,
    byMonth: keys.map((k) => ({
      name: monthName(k),
      total: sum(
        posted.filter((b) => String(b.invoiceDate).startsWith(k)),
        (b) => b.total,
      ),
    })),
    due: [...unpaid]
      .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))
      .slice(0, top)
      .map((b) => ({ name: b.number ?? b.supplierInvoiceNo, total: num(b.outstanding), dueDate: b.dueDate, late: Boolean(b.dueDate && b.dueDate < today) })),
    orderStatus: countBy(orders ?? [], (o) => words(o.status)),
  };
}

/** One product: how much there is, how fast it sells and which batches run out of time. */
export function productModel({ stock, batches, movements }, { today, days = 30, top = 8 }) {
  const since = dayBefore(today, days - 1);
  const recent = (movements ?? []).filter((x) => x.businessDate >= since);
  const moved = (type) => recent.filter((x) => x.movementType === type).reduce((a, x) => a + Math.abs(num(x.qty)), 0);
  const sold = Math.max(0, moved('SALE_ISSUE') - moved('SALE_RETURN_IN'));
  const available = (stock ?? []).reduce((a, x) => a + num(x.available), 0);
  const live = (batches ?? []).filter((b) => num(b.onHand) > 0 && b.daysToExpiry !== null && b.daysToExpiry !== undefined);
  const weeks = [];
  for (let end = 0; end < days; end += 7) {
    const to = dayBefore(today, end);
    const from = dayBefore(today, Math.min(end + 6, days - 1));
    weeks.unshift({
      name: `${from.slice(8)}/${from.slice(5, 7)} - ${to.slice(8)}/${to.slice(5, 7)}`,
      total: recent
        .filter((x) => x.movementType === 'SALE_ISSUE' && x.businessDate >= from && x.businessDate <= to)
        .reduce((a, x) => a + Math.abs(num(x.qty)), 0),
    });
  }
  return {
    onHand: (stock ?? []).reduce((a, x) => a + num(x.onHand), 0),
    available,
    value: sum(stock, (x) => x.value),
    sold,
    received: moved('GRN_RECEIPT'),
    daysOfStock: sold > 0 ? Math.floor(available / (sold / days)) : null,
    expired: live.filter((b) => b.daysToExpiry < 0).length,
    expiring: live.filter((b) => b.daysToExpiry >= 0 && b.daysToExpiry <= 90).length,
    weeks,
    byWarehouse: totals(
      stock,
      (x) => x.warehouseCode,
      (x) => x.onHand,
      top,
    ),
    soonest: [...live]
      .sort((a, b) => a.daysToExpiry - b.daysToExpiry)
      .slice(0, top)
      .map((b) => ({ name: b.batchNo, total: num(b.onHand), daysToExpiry: b.daysToExpiry, expiryDate: b.expiryDate })),
  };
}

/** One employee over a stretch of days. A part that was not read is `null`. */
export function employeeModel({ attendance, leaves, advances }) {
  const marked = attendance ?? [];
  const is = (s) => marked.filter((a) => a.status === s).length;
  const open = (advances ?? []).filter((a) => !['CANCELLED', 'CLOSED'].includes(a.status));
  return {
    marked: attendance ? marked.length : null,
    present: is('PRESENT'),
    half: is('HALF_DAY'),
    hours: Math.round(marked.reduce((a, x) => a + num(x.workedMinutes), 0) / 6) / 10,
    flagged: marked.filter((a) => a.flag || a.outsideFence || a.autoClosed).length,
    byStatus: countBy(marked, (a) => words(a.status)),
    leaves: leaves ? leaves.length : null,
    leavePending: (leaves ?? []).filter((l) => l.status === 'SUBMITTED').length,
    leaveStatus: countBy(leaves ?? [], (l) => words(l.status)),
    advanceBalance: advances
      ? sum(
          open.filter((a) => a.status !== 'PENDING'),
          (a) => a.balance,
        )
      : null,
    advancePending: open.filter((a) => a.status === 'PENDING').length,
  };
}

/** One warehouse: what it holds and what is close to being lost. */
export function warehouseModel(stock, { top = 8 } = {}) {
  const held = (stock ?? []).filter((x) => num(x.onHand) > 0);
  const aged = (test) => held.filter((x) => x.daysToExpiry !== null && x.daysToExpiry !== undefined && test(x.daysToExpiry));
  const expired = aged((d) => d < 0);
  const expiring = aged((d) => d >= 0 && d <= 90);
  return {
    products: new Set(held.map((x) => x.skuId)).size,
    batches: held.length,
    value: sum(held, (x) => x.value),
    expired: expired.length,
    expiredValue: sum(expired, (x) => x.value),
    expiring: expiring.length,
    expiringValue: sum(expiring, (x) => x.value),
    topByValue: totals(
      held,
      (x) => x.skuName,
      (x) => x.value,
      top,
    ),
    soonest: [...expired, ...expiring]
      .sort((a, b) => a.daysToExpiry - b.daysToExpiry)
      .slice(0, top)
      .map((x) => ({ name: `${x.skuName} (${x.batchNo ?? '-'})`, total: num(x.value), daysToExpiry: x.daysToExpiry })),
  };
}

/** The tills over the last days: cash sales, shifts that did not tally and how customers paid. */
export function cashModel(shifts, { today, days = 30 }) {
  const since = dayBefore(today, days - 1);
  const list = (shifts ?? []).filter((s) => s.businessDate >= since || s.status === 'OPEN');
  const closed = list.filter((s) => s.difference !== null && s.difference !== undefined);
  const short = closed.filter((s) => num(s.difference) < 0);
  const over = closed.filter((s) => num(s.difference) > 0);
  const tenders = list.flatMap((s) => Object.entries(s.tenderTotals ?? {}));
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const key = dayBefore(today, i);
    week.push({
      name: `${key.slice(8)}/${key.slice(5, 7)}`,
      total: sum(
        list.filter((s) => s.businessDate === key),
        (s) => s.cashSales,
      ),
    });
  }
  return {
    shifts: list.length,
    open: list.filter((s) => s.status === 'OPEN').length,
    cashSales: sum(list, (s) => s.cashSales),
    short: short.length,
    shortAmount: Math.abs(sum(short, (s) => s.difference)),
    over: over.length,
    overAmount: sum(over, (s) => s.difference),
    week,
    byTender: totals(
      tenders,
      ([mode]) => words(mode),
      ([, v]) => v,
    ),
    byTerminal: totals(
      list,
      (s) => s.terminal,
      (s) => s.cashSales,
    ),
    differences: [...short, ...over]
      .sort((a, b) => Math.abs(num(b.difference)) - Math.abs(num(a.difference)))
      .slice(0, 8)
      .map((s) => ({ name: `${s.businessDate} · ${s.terminal}`, total: Math.abs(num(s.difference)), short: num(s.difference) < 0 })),
  };
}
