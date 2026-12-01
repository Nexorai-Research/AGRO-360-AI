// What the board view of Invoices shows, worked out from the invoice list answer. Pure: no DOM, no network.

const MODE = { CASH: 'Cash', UPI_MANUAL: 'UPI', CARD_SLIP: 'Card', CREDIT: 'Credit', MIXED: 'Split' };
export const modeLabel = (mode) => MODE[mode] ?? mode ?? '';

const PAY_WORD = {
  CASH: 'Cash',
  UPI: 'UPI',
  UPI_MANUAL: 'UPI',
  CARD: 'Card',
  CARD_SLIP: 'Card',
  BANK_TRANSFER: 'Bank transfer',
  CHEQUE: 'Cheque',
  CREDIT: 'Credit',
};
/** How a bill was paid, in words: each way money came in (the list's payModes), then "Credit" for a part left on credit, e.g. ["Cash", "Credit"].
 *  An answer without payModes falls back to the stored summary ("Split" for MIXED). */
export function paidWords(i) {
  const modes = Array.isArray(i?.payModes) ? i.payModes : null;
  const words = modes
    ? modes.map((m) => PAY_WORD[m] ?? String(m).charAt(0) + String(m).slice(1).toLowerCase().replace(/_/g, ' '))
    : i?.tenderMode && !['MIXED', 'CREDIT'].includes(i.tenderMode)
      ? [modeLabel(i.tenderMode)]
      : [];
  if (Number(i?.creditAmount) > 0) words.push('Credit');
  const out = [...new Set(words)];
  if (out.length) return out;
  return i?.tenderMode ? [modeLabel(i.tenderMode)] : [];
}

const paise = (v) => Math.round((Number(v) || 0) * 100);

/** PAID, PART or CREDIT: what was left on credit when the bill was made. It does not say what the customer still owes today. */
export function payState(invoice) {
  const credit = paise(invoice.creditAmount);
  if (credit <= 0) return 'PAID';
  return credit >= paise(invoice.total) ? 'CREDIT' : 'PART';
}

/** The figures of the five cards over a set of invoices. A cancelled bill counts only as cancelled. */
export function figures(invoices) {
  const live = invoices.filter((i) => i.status !== 'CANCELLED');
  const credit = live.filter((i) => payState(i) !== 'PAID');
  return {
    bills: live.length,
    amount: live.reduce((a, i) => a + paise(i.total), 0) / 100,
    paid: live.length - credit.length,
    credit: credit.length,
    cancelled: invoices.length - live.length,
  };
}

/** The first and last day of this month so far, and the same number of days of the month before (`today` is YYYY-MM-DD). */
export function monthWindows(today) {
  const [y, m, d] = today.split('-').map(Number);
  const iso = (date) => date.toISOString().slice(0, 10);
  const lastDayBefore = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  return {
    now: { from: iso(new Date(Date.UTC(y, m - 1, 1))), to: today },
    before: { from: iso(new Date(Date.UTC(y, m - 2, 1))), to: iso(new Date(Date.UTC(y, m - 2, Math.min(d, lastDayBefore)))) },
  };
}

/** Change in percent, one decimal. `null` when there is nothing before to compare with. */
export function change(now, before) {
  if (!before) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

/** Rows that match the search text, status, payment state and tender mode. An empty filter matches all. */
export function matching(invoices, { q = '', status = '', pay = '', mode = '' } = {}) {
  const needle = q.trim().toLowerCase();
  return invoices.filter(
    (i) =>
      (!status || i.status === status) &&
      (!pay || (i.status !== 'CANCELLED' && payState(i) === pay)) &&
      (!mode || i.tenderMode === mode) &&
      (!needle || `${i.number} ${i.customerName ?? 'Walk-in'}`.toLowerCase().includes(needle)),
  );
}

/** A new list ordered by one column. `dir` is 1 (up) or -1 (down); bills equal in that column keep their order. */
export function ordered(invoices, key, dir) {
  const read = {
    number: (i) => i.number,
    customer: (i) => i.customerName ?? 'Walk-in',
    date: (i) => i.invoiceDate,
    total: (i) => paise(i.total),
  }[key];
  if (!read) return [...invoices];
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...invoices].sort((a, b) => {
    const [x, y] = [read(a), read(b)];
    return dir * (typeof x === 'number' ? x - y : collator.compare(x, y));
  });
}

/** Page numbers to offer, 0-based, with `null` where pages are left out: first, last and the neighbours of the current one. */
export function pageNumbers(page, pages) {
  const keep = [...new Set([0, page - 1, page, page + 1, pages - 1])].filter((n) => n >= 0 && n < pages).sort((a, b) => a - b);
  return keep.flatMap((n, i) => (i && n - keep[i - 1] > 1 ? [null, n] : [n]));
}

export const initials = (name) =>
  String(name ?? '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => [...w][0] ?? '')
    .join('')
    .toUpperCase();
