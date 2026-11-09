// M15 anomaly scoring: robust z-score (median and MAD) so one extreme value cannot hide itself. Pure; used for M02 UC-404 and M10 checks through the API layer.
export interface Scored {
  index: number;
  value: number;
  score: number;
  anomalous: boolean;
}
const median = (a: number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
export function scoreAnomalies(values: readonly number[], threshold = 3.5): { median: number; mad: number; scored: Scored[] } {
  if (values.length === 0) return { median: 0, mad: 0, scored: [] };
  const med = median([...values]);
  const mad = median(values.map((v) => Math.abs(v - med)));
  const scored = values.map((v, index) => {
    // 0.6745 makes MAD comparable to a standard deviation; when MAD is 0 any value different from the median is flagged
    const raw = mad === 0 ? (v === med ? 0 : Infinity * Math.sign(v - med)) : (0.6745 * (v - med)) / mad;
    return { index, value: v, score: Number.isFinite(raw) ? Math.round(raw * 1000) / 1000 : raw, anomalous: Math.abs(raw) > threshold };
  });
  return { median: med, mad, scored };
}
