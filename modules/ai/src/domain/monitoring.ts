// Forecast accuracy (UC-373), drift (UC-374) and explanation (UC-372). Pure. Accuracy is a rolling-origin backtest: for each of the last N periods the baseline forecasts ONE period
// using only the history before it, and is compared with what really happened (no leakage, D08). The same is done for a naive "same as last period" forecast, so the dashboard shows
// whether the model is better than doing nothing clever. Too few folds = INSUFFICIENT_DATA, not a made-up score.
import { baselineForecast } from './forecast.ts';

export interface Fold {
  index: number;
  actual: number;
  forecast: number;
  naive: number;
}
export interface Accuracy {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  folds: number;
  /** Weighted absolute percentage error; null when the actuals are all zero (undefined, not zero). */
  wape: number | null;
  naiveWape: number | null;
  /** forecast total minus actual total, over the actual total: positive = over-forecast. */
  bias: number | null;
  beatsNaive: boolean | null;
  method: string | null;
  foldDetail: Fold[];
}

const wapeOf = (f: Fold[], pick: (x: Fold) => number): number | null => {
  const d = f.reduce((s, x) => s + Math.abs(x.actual), 0);
  return d === 0 ? null : f.reduce((s, x) => s + Math.abs(x.actual - pick(x)), 0) / d;
};
const r4 = (n: number | null): number | null => (n === null ? null : Math.round(n * 10000) / 10000);

export function rollingBacktest(history: readonly (number | null)[], seasonLength: number, wanted = 8): Accuracy {
  const none = (reason: string, folds = 0): Accuracy => ({
    state: 'INSUFFICIENT_DATA',
    reason,
    folds,
    wape: null,
    naiveWape: null,
    bias: null,
    beatsNaive: null,
    method: null,
    foldDetail: [],
  });
  const n = history.length;
  const folds: Fold[] = [];
  let method: string | null = null;
  for (let i = Math.max(8, n - wanted); i < n; i++) {
    const actual = history[i];
    const last = history[i - 1];
    if (actual === null || actual === undefined || last === null || last === undefined) continue;
    const f = baselineForecast({ history: history.slice(0, i), horizon: 1, seasonLength });
    if (f.state !== 'OK') continue;
    method = f.method;
    folds.push({ index: i, actual, forecast: f.values[0] as number, naive: last });
  }
  if (folds.length < 4) return none('fewer than 4 periods can be back-tested', folds.length);
  const w = wapeOf(folds, (x) => x.forecast);
  const nw = wapeOf(folds, (x) => x.naive);
  const sumA = folds.reduce((s, x) => s + x.actual, 0);
  const bias = sumA === 0 ? null : (folds.reduce((s, x) => s + x.forecast, 0) - sumA) / sumA;
  return {
    state: 'OK',
    reason: null,
    folds: folds.length,
    wape: r4(w),
    naiveWape: r4(nw),
    bias: r4(bias),
    beatsNaive: w === null || nw === null ? null : w <= nw,
    method,
    foldDetail: folds,
  };
}

export interface Drift {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  drifted: boolean;
  recentWape: number | null;
  referenceWape: number | null;
  /** What to do: nothing is switched by itself (D14: a model never changes or promotes itself). */
  action: 'NONE' | 'REVIEW_MODEL';
}
/** Recent error against the error before it. Drift = clearly worse (at least 50% higher and 0.10 worse in absolute terms) over at least 4 periods each. */
export function detectDrift(history: readonly (number | null)[], seasonLength: number, window = 4): Drift {
  const out = (reason: string): Drift => ({ state: 'INSUFFICIENT_DATA', reason, drifted: false, recentWape: null, referenceWape: null, action: 'NONE' });
  const all = rollingBacktest(history, seasonLength, window * 2);
  if (all.state !== 'OK' || all.foldDetail.length < window * 2) return out('not enough history to compare two windows');
  const ref = all.foldDetail.slice(0, window);
  const rec = all.foldDetail.slice(window);
  const rw = wapeOf(rec, (x) => x.forecast);
  const fw = wapeOf(ref, (x) => x.forecast);
  if (rw === null || fw === null) return out('a window had no sales, so the error is undefined');
  const drifted = rw > fw * 1.5 && rw - fw >= 0.1;
  return { state: 'OK', reason: null, drifted, recentWape: r4(rw), referenceWape: r4(fw), action: drifted ? 'REVIEW_MODEL' : 'NONE' };
}

export interface Explanation {
  summary: string;
  drivers: { name: string; detail: string }[];
  caveats: string[];
}
/** Plain-language reasons for a forecast, built only from numbers the engine really used (UC-372). */
export function explainForecast(i: {
  method: string;
  history: readonly (number | null)[];
  periodDays: number;
  dailyDemand: number;
  onHand: number;
  onOrder: number;
  leadTimeDays: number;
  safetyDays: number;
}): Explanation {
  const known = i.history.filter((x): x is number => x !== null);
  const avg = (a: number[]): number => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const recent = avg(known.slice(-4));
  const before = avg(known.slice(-8, -4));
  const trend = before === 0 ? null : (recent - before) / before;
  const drivers = [
    {
      name: 'method',
      detail:
        i.method === 'seasonal_naive'
          ? 'Repeats the same weeks of last season (a full season of history exists).'
          : i.method === 'moving_average'
            ? 'Average of the last 4 weeks (less than a season of history, so no seasonal pattern is assumed).'
            : `The ${i.method} method, adopted by the owner after an approved promotion (see /ai/forecast/method).`,
    },
    { name: 'recent demand', detail: `About ${recent.toFixed(1)} units a ${i.periodDays}-day period over the last 4 periods.` },
    { name: 'cover needed', detail: `${i.leadTimeDays} days lead time + ${i.safetyDays} days safety at ${i.dailyDemand} a day.` },
    { name: 'stock', detail: `${i.onHand} on hand and ${i.onOrder} already ordered.` },
  ];
  if (trend !== null)
    drivers.push({ name: 'trend', detail: `Last 4 periods are ${Math.abs(trend * 100).toFixed(0)}% ${trend >= 0 ? 'higher' : 'lower'} than the 4 before.` });
  const caveats = ['A baseline, not a prediction of promotions, weather or price changes.'];
  if (i.history.some((x) => x === null)) caveats.push('Some periods had no usable data and were skipped.');
  return { summary: `Expected demand ${i.dailyDemand} units a day.`, drivers, caveats };
}
