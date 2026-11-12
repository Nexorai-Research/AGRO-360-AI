// Seasonal anomaly (UC-375) and report drafting (UC-379). Both are pure and built only from numbers that are passed in.

export interface SeasonalAnomaly {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  anomaly: boolean;
  /** Latest 4 weeks against the same 4 weeks a year ago. */
  ratio: number | null;
  direction: 'ABOVE' | 'BELOW' | null;
  current: number | null;
  lastYear: number | null;
  detail: string;
}
/** The latest 4 weeks against the same weeks a year earlier. Flagged when they are at least 1.8 times or at most half of last year, and last year's base was 8 units or more (a small base makes ratios noise). */
export function seasonalAnomaly(history: readonly (number | null)[]): SeasonalAnomaly {
  const none = (reason: string): SeasonalAnomaly => ({
    state: 'INSUFFICIENT_DATA',
    reason,
    anomaly: false,
    ratio: null,
    direction: null,
    current: null,
    lastYear: null,
    detail: reason,
  });
  const n = history.length;
  if (n < 56) return none('less than a year and a month of weekly history');
  const cur = history.slice(n - 4);
  const ly = history.slice(n - 56, n - 52);
  if ([...cur, ...ly].some((x) => x === null)) return none('a gap in the latest weeks or in the same weeks last year');
  const c = (cur as number[]).reduce((s, x) => s + x, 0);
  const l = (ly as number[]).reduce((s, x) => s + x, 0);
  if (l < 8)
    return {
      state: 'OK',
      reason: null,
      anomaly: false,
      ratio: null,
      direction: null,
      current: c,
      lastYear: l,
      detail: 'Last year sold too little in these weeks to compare with.',
    };
  const ratio = Math.round((c / l) * 100) / 100;
  const direction = ratio >= 1.8 ? 'ABOVE' : ratio <= 0.5 ? 'BELOW' : null;
  return {
    state: 'OK',
    reason: null,
    anomaly: direction !== null,
    ratio,
    direction,
    current: c,
    lastYear: l,
    detail: `The last 4 weeks sold ${c} units against ${l} in the same weeks last year (${Math.round(ratio * 100)}%).`,
  };
}

export interface ReportFacts {
  title: string;
  from: string;
  to: string;
  groupBy: string;
  /** What the total is (for example "net sales"). */
  totalLabel: string;
  total: number | null;
  bills: number | null;
  previousChangePct: number | null;
  rows: readonly { label: string; value: number; sharePct: number | null }[];
  truncated: boolean;
  /** How the total and the row values are written: money (default), a quantity, a count or a percentage. */
  valueKind?: 'money' | 'quantity' | 'count' | 'percent';
  /** Extra fixed-template sentences built from the report's own fields (a bucket count, a tile, a ratio). Every number in `text` must be a key's value in `figures`. */
  lines?: readonly { text: string; figures?: Record<string, number | string | null> }[];
  /** True when the report has no single total (a dashboard): only the title line and `lines` are written. */
  summaryOnly?: boolean;
  /** What the percentage beside a row means when it is not a share of the total (for example "margin" or "efficiency"). */
  pctLabel?: string;
}
export interface Draft {
  title: string;
  paragraphs: string[];
  /** Every number the text states, so a reader (or a test) can check the draft against the report. */
  figures: Record<string, number | string | null>;
  note: string;
}
const plain = (n: number): string => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const fmt = (kind: ReportFacts['valueKind'], n: number): string =>
  kind === 'percent' ? `${plain(n)}%` : kind === 'money' || kind === undefined ? `₹${plain(n)}` : plain(n);

/** A short written summary of a report, assembled from its rows by fixed sentence templates - no model writes numbers, so every figure in the text is the report's own. */
export function draftReport(f: ReportFacts): Draft {
  const paragraphs: string[] = [];
  const figures: Draft['figures'] = { total: f.total, bills: f.bills, previousChangePct: f.previousChangePct };
  const money = (n: number): string => fmt(f.valueKind, n);
  const extra = (): void => {
    for (const l of f.lines ?? []) {
      paragraphs.push(l.text);
      Object.assign(figures, l.figures ?? {});
    }
  };
  if (f.summaryOnly) {
    paragraphs.push(`${f.title}, ${f.from} to ${f.to}:`);
    extra();
    if ((f.lines ?? []).length === 0) paragraphs.push('Nothing could be read for this period.');
    return { title: f.title, paragraphs, figures, note: 'Draft written from the report figures only; check it before sharing.' };
  }
  if (f.total === null) {
    paragraphs.push(`${f.title} for ${f.from} to ${f.to}: the total could not be read, so no summary is given.`);
  } else {
    let s = `${f.title}, ${f.from} to ${f.to}: ${f.totalLabel} ${money(f.total)}`;
    if (f.bills !== null) s += ` across ${f.bills} bills`;
    s += '.';
    if (f.previousChangePct !== null) s += ` That is ${f.previousChangePct >= 0 ? 'up' : 'down'} ${Math.abs(f.previousChangePct)}% on the period before.`;
    else s += ' There is no earlier period to compare with.';
    paragraphs.push(s);
  }
  const top = f.rows.slice(0, 3);
  if (top.length > 0) {
    paragraphs.push(
      `By ${f.groupBy}, the largest are ${top
        .map((r, i) => {
          figures[`top${i + 1}`] = r.value;
          return `${r.label} (${money(r.value)}${r.sharePct !== null ? `, ${r.sharePct}%${f.pctLabel ? ` ${f.pctLabel}` : ''}` : ''})`;
        })
        .join(', ')}.`,
    );
    const share = top.reduce((s, r) => s + (r.sharePct ?? 0), 0);
    if (!f.pctLabel && top.every((r) => r.sharePct !== null) && f.rows.length > 3)
      paragraphs.push(`Together these ${top.length} make up ${Math.round(share * 10) / 10}% of the total.`);
  } else paragraphs.push('There are no rows for this period.');
  extra();
  if (f.truncated) paragraphs.push('The list was cut at its row limit, so the largest items shown may not be the whole picture.');
  return { title: f.title, paragraphs, figures, note: 'Draft written from the report figures only; check it before sharing.' };
}
