// Data-quality score (UC-381, D05 data-quality contracts). Tells a person how far to trust a forecast for one product at one branch, and why. Forecasts and recommendations already fail
// closed on bad data; this explains the reason and shows it BEFORE someone asks for a recommendation. Pure.
export interface QualityInput {
  /** Weekly units sold, oldest first, null = not usable (before the first movement, or a gap). */
  history: readonly (number | null)[];
  onHand: number;
  reserved: number;
}
export interface QualityIssue {
  code: 'SHORT_HISTORY' | 'GAPS' | 'STALE' | 'SPIKES' | 'INCONSISTENT_STOCK' | 'ALL_ZERO';
  points: number;
  detail: string;
}
export interface QualityScore {
  score: number;
  band: 'GOOD' | 'FAIR' | 'POOR';
  /** Whether the reorder engine will accept this data (it needs 8+ usable periods and a small share of gaps). */
  usableForForecast: boolean;
  issues: QualityIssue[];
}
const median = (a: number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length === 0 ? 0 : s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/** 100 minus the points of each issue found. */
export function scoreDataQuality(i: QualityInput): QualityScore {
  const issues: QualityIssue[] = [];
  const n = i.history.length;
  const known = i.history.filter((x): x is number => x !== null && Number.isFinite(x) && x >= 0);
  const add = (code: QualityIssue['code'], points: number, detail: string): void => {
    if (points > 0) issues.push({ code, points: Math.round(points), detail });
  };
  if (known.length < 8) add('SHORT_HISTORY', 40, `only ${known.length} usable weeks of sales (8 are needed)`);
  else if (known.length < 26) add('SHORT_HISTORY', 10, `${known.length} usable weeks; a full season needs 52`);
  const missing = n === 0 ? 1 : (n - known.length) / n;
  if (known.length >= 8 && missing > 0.05) add('GAPS', Math.min(30, missing * 100), `${Math.round(missing * 100)}% of weeks have no usable figure`);
  if (known.length > 0 && known.every((x) => x === 0)) add('ALL_ZERO', 30, 'nothing was sold in any week; a forecast would be flat zero');
  let trailing = 0;
  for (let k = n - 1; k >= 0 && (i.history[k] === 0 || i.history[k] === null); k--) trailing++;
  if (known.some((x) => x > 0) && trailing >= 4) add('STALE', Math.min(25, trailing * 3), `no sale in the last ${trailing} weeks`);
  const med = median(known.filter((x) => x > 0));
  const spikes = med > 0 ? known.filter((x) => x > med * 5).length : 0;
  if (spikes > 0) add('SPIKES', Math.min(15, spikes * 5), `${spikes} week(s) are more than 5 times the usual; check for a bulk or wrong entry`);
  if (i.reserved > i.onHand || i.onHand < 0) add('INCONSISTENT_STOCK', 30, 'reserved stock is more than stock on hand');
  const score = Math.max(0, 100 - issues.reduce((s, x) => s + x.points, 0));
  return {
    score,
    band: score >= 80 ? 'GOOD' : score >= 55 ? 'FAIR' : 'POOR',
    usableForForecast: known.length >= 8 && missing <= 0.2 && !issues.some((x) => x.code === 'INCONSISTENT_STOCK'),
    issues,
  };
}
