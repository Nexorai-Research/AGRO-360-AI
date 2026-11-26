// Staff & payroll: the small pure rules behind the screens (no page, no network), so they can be tested without a browser.

const paise = (v) => Math.round(Number(v) * 100);

/**
 * How an advance is recovered. The server rounds the instalment up to the paisa and payroll never takes more than the balance, so the last one is smaller than the others.
 * Returns { count, each, last } with money as text; `count` can be lower than the number asked for when a tiny amount runs out early.
 */
export function advanceSchedule(amount, installments, installmentAmount) {
  const total = paise(amount);
  const each = paise(installmentAmount);
  if (!(total > 0) || !(each > 0) || !(Number(installments) > 0)) return null;
  const count = Math.min(Number(installments), Math.ceil(total / each));
  const last = total - each * (count - 1);
  return { count, each: (each / 100).toFixed(2), last: (last / 100).toFixed(2) };
}

/** The instalments in words, with the rupee formatter given: "3 × ₹100.00", or "2 × ₹1.67, then ₹1.66". */
export function scheduleText(amount, installments, installmentAmount, money) {
  const s = advanceSchedule(amount, installments, installmentAmount);
  if (!s) return '-';
  if (s.last === s.each) return `${s.count} × ${money(s.each)}`;
  return s.count === 1 ? `1 × ${money(s.last)}` : `${s.count - 1} × ${money(s.each)}, then ${money(s.last)}`;
}

/** Totals of the advances list: what was paid out, what came back and what is still to come (a request not yet paid, or a cancelled one, is not money given). */
export function advanceTotals(rows) {
  const given = rows.filter((r) => r.status !== 'CANCELLED' && r.status !== 'PENDING');
  const sum = (list, k) => list.reduce((t, r) => t + paise(r[k] ?? 0), 0) / 100;
  return {
    given: sum(given, 'amount'),
    recovered: sum(given, 'recovered'),
    balance: sum(given, 'balance'),
    waiting: rows.filter((r) => r.status === 'PENDING').length,
  };
}

/**
 * Leave days of the period on screen for every configured leave type. `rows` are the columns leaveSeries returned (byType: { typeId: { approved, pending } }).
 * A type nobody used is listed with zeros, so the graph shows every row of the Leave types table.
 */
export function leaveByType(types, rows) {
  return (types ?? []).map((t) => {
    let taken = 0;
    let applied = 0;
    for (const r of rows ?? []) {
      taken += r.byType?.[t.id]?.approved ?? 0;
      applied += r.byType?.[t.id]?.pending ?? 0;
    }
    return { id: t.id, name: t.name, paid: !!t.paid, quota: Number(t.yearlyQuota) || 0, taken, applied };
  });
}
