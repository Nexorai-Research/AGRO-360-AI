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
export const tileKind = (t) => (t.state === 'OK' ? (ALERT[t.id] || (t.unit !== 'percent' && Number(t.value) < 0) ? 'attention' : 'activity') : 'quiet');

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

const RUPEES = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Money on the report screens: rupee sign, Indian grouping, two decimals, the minus before the sign; a dash when there is no figure (never a made-up zero). */
export const rupee = (v) => {
  if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return '-';
  const x = Number(v);
  return `${x < 0 ? '-' : ''}₹${RUPEES.format(Math.abs(x))}`;
};

/** A tax rate without padding zeros: "5.0000" -> "5%", "2.5000" -> "2.5%". */
export const ratePct = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '-' : `${Number(v)}%`);

/** One point per day (or per month for a range longer than 31 days) from `from` to `to`; a day or month with no row is zero, so a quiet one shows as a gap in sales and not as a missing date. */
export const trendPoints = (rows, from, to, key) => {
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
  const monthly = days > 31;
  const by = new Map((rows ?? []).map((r) => [String(r.label), num(r[key])]));
  const labels = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10);
    const label = monthly ? day.slice(0, 7) : day;
    if (labels[labels.length - 1] !== label) labels.push(label);
  }
  return labels.map((label) => ({ label: monthly ? label : label.slice(5), value: by.get(label) ?? 0 }));
};

/** The choices that are narrowing a report, in words: the search text and each filter's chosen option. Empty = nothing is filtered. */
export const activeFilters = (search, filters) => [
  ...(String(search ?? '').trim() ? [`Search: ${String(search).trim()}`] : []),
  ...filters.filter((f) => f.value).map((f) => `${f.label}: ${f.text}`),
];

/** How long a card figure is, so a long one is set smaller and stays on one line inside its card: '' | 'long' | 'xlong'. */
export const figureSize = (text) => {
  const length = String(text ?? '').length;
  return length > 15 ? 'xlong' : length > 11 ? 'long' : '';
};

/** The largest entries (money in or out) across several account ledgers, the largest first: what to look at when a balance seems wrong. */
export const biggestEntries = (ledgers, top = 20) =>
  (ledgers ?? [])
    .flatMap((l) =>
      (l.entries ?? []).map((e) => ({
        account: l.name,
        date: e.date,
        what:
          e.narration ||
          e.voucherNo ||
          String(e.purpose || e.sourceType || '')
            .replace(/[._]/g, ' ')
            .toLowerCase(),
        in: num(e.debit),
        out: num(e.credit),
      })),
    )
    .sort((a, b) => Math.max(b.in, b.out) - Math.max(a.in, a.out) || String(b.date).localeCompare(String(a.date)))
    .slice(0, top);
