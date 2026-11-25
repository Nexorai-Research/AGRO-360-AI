// Reports & analytics: the small pure rules behind the screens (no page, no network), so they can be tested without a browser.

/** A figure from the server as a number; blank, missing or not a number is 0. */
export const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 0 : Number(v));

/** A quantity without trailing zeros: 5.000 -> 5. */
export const qty = (v) => (v === null || v === undefined || v === '' ? '-' : String(Number(v)));

/** Every row whose visible values contain all the typed words (any case); no words keeps every row. */
export const rowMatches = (row, q) => {
  const words = String(q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return true;
  const hay = Object.values(row)
    .flatMap((v) => (Array.isArray(v) ? v : [v]))
    .filter((v) => v !== null && v !== undefined && typeof v !== 'object')
    .join(' ')
    .toLowerCase();
  return words.every((w) => hay.includes(w));
};

/** The `count` calendar days ending on `to` (YYYY-MM-DD), oldest first, so a quiet day is a zero bar and not a missing one. */
export const lastDays = (to, count) => {
  const end = new Date(`${to}T00:00:00`);
  return Array.from({ length: count }, (_, i) => {
    const x = new Date(end);
    x.setDate(end.getDate() - (count - 1 - i));
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  });
};

/** Dashboard figures that mean "someone has to act" when they are above zero, and how serious. */
export const ALERT = {
  receivables_overdue: 'warn',
  low_stock_count: 'warn',
  low_stock_alerts: 'warn',
  expiry_exposure: 'warn',
  near_expiry_alerts: 'warn',
  expired_stock: 'bad',
  pending_approvals: 'warn',
  promises_due: 'warn',
  deliveries_pending: 'warn',
};

/** 'attention' (an alert with something in it), 'activity' (a figure with activity) or 'quiet' (no activity, or not enough data). */
export const tileKind = (t) => (t.state === 'OK' ? (ALERT[t.id] ? 'attention' : 'activity') : 'quiet');

/** What share of the whole each value is, in percent with one decimal; negative values count as zero. */
export const shares = (values) => {
  const total = values.reduce((s, v) => s + Math.max(0, num(v)), 0);
  return values.map((v) => (total > 0 ? Math.round((Math.max(0, num(v)) / total) * 1000) / 10 : 0));
};

/**
 * A clean value axis: steps of 1, 2 or 5 times a power of ten (never 707.25 or 1.4K) that start at or below the lowest value and end at or above the highest, about `count` of them.
 * Pure. Returns { lo, hi, ticks }.
 */
export function niceScale(min, max, count = 4) {
  const range = max - min || Math.abs(max) || 1;
  const rough = range / count;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step + 1e-9) * step;
  const hi = Math.ceil(max / step - 1e-9) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks };
}
