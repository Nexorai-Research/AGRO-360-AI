// UC-250: the rows of a natural-language report ({ label, value, sharePct }) as a horizontal bar chart. Pure: it decides the bars (their length, direction and label) and says what is NOT drawn;
// the screen only paints them. Bars are measured from zero on one common scale, so a bar twice as long is twice the value; negative values (a loss, a credit) point left and are never hidden.

const MAX_BARS = 12;
const MAX_LABEL = 28;

const short = (s) => {
  const t = String(s ?? '').trim() || '(blank)';
  return t.length > MAX_LABEL ? `${t.slice(0, MAX_LABEL - 1)}…` : t;
};

/**
 * @param {{ label: string, value: number, sharePct?: number | null }[]} rows
 * @param {{ max?: number }} [opts]
 * @returns {{ bars: { label: string, fullLabel: string, value: number, negative: boolean, start: number, length: number, sharePct: number | null }[],
 *   hasNegative: boolean, omitted: number, drawable: boolean, reason: string | null, domain: { min: number, max: number } }}
 */
export function barChartModel(rows, opts = {}) {
  const max = Math.max(1, Math.min(opts.max ?? MAX_BARS, 30));
  const clean = (Array.isArray(rows) ? rows : []).filter((r) => r && Number.isFinite(Number(r.value)));
  const none = (reason) => ({ bars: [], hasNegative: false, omitted: 0, drawable: false, reason, domain: { min: 0, max: 0 } });
  if (clean.length === 0) return none('There are no figures to draw.');
  if (clean.length === 1) return none('A chart of one figure says nothing; read the number in the table.');
  // the largest by size, whatever the sign, keep the order the report gave them (it is already sorted the way the person asked)
  const shown = clean.slice(0, max);
  const values = shown.map((r) => Number(r.value));
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  if (lo === 0 && hi === 0) return none('Every figure is zero, so there is nothing to compare.');
  const span = hi - lo;
  const bars = shown.map((r) => {
    const v = Number(r.value);
    const from = Math.min(0, v);
    const to = Math.max(0, v);
    return {
      label: short(r.label),
      fullLabel: String(r.label ?? ''),
      value: v,
      negative: v < 0,
      start: (from - lo) / span,
      length: (to - from) / span,
      sharePct: r.sharePct === undefined ? null : r.sharePct,
    };
  });
  return {
    bars,
    hasNegative: lo < 0,
    omitted: clean.length - shown.length,
    drawable: true,
    reason: null,
    domain: { min: lo, max: hi },
  };
}

/**
 * Whether bar `i` of `n` gets its date under the axis when every `every`-th bar is labelled. The last bar is always labelled, so a regular label that would
 * stand closer than half a step to it is left out instead of being printed on top of it ("28 N29ov").
 */
export function axisLabelAt(i, n, every) {
  if (i === n - 1) return true;
  return i % every === 0 && n - 1 - i >= Math.max(1, every / 2);
}

/** A bar chart says nothing when it has one bar, or when every bar is the same length; such rows read better as a plain list (AUX-008). */
export function barsTellNothing(rows) {
  const vals = (rows ?? []).map((r) => Number(r.total)).filter((v) => Number.isFinite(v) && v > 0);
  return vals.length <= 1 || vals.every((v) => v === vals[0]);
}
