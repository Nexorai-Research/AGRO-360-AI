// Forecast methods beyond the baseline (UC-387, UC-251): a registry of simple methods, a dependency-free gradient-boosted decision-stump model used ONLY as a challenger, a back-test that
// scores any method on rolling folds (no leakage: a fold uses only the periods before it), and the per-product "next weeks with an interval" table. Pure.
//
// The gradient-boosted model (id "gbm"): features are the lag 1, 2 and 4 weeks, the week of the year of the target week, and a trend (the mean of the 4 weeks before the target minus the mean
// of the 4 weeks before those). It is trained ONLY on the product's own history, with 60 rounds of depth-1 trees (stumps), learning rate 0.1, squared error. There is no ML runtime in the
// repo and none is needed for this size of data. It never changes a forecast by itself: it can only be compared (champion-challenger), run in shadow, and adopted after an approved promotion.
import { baselineForecast } from './forecast.ts';
import type { Comparison, MethodScore } from './champion.ts';

export const BASELINE = 'baseline';
export const METHOD_IDS = ['baseline', 'naive', 'ma8', 'ses', 'gbm'] as const;
export type MethodId = (typeof METHOD_IDS)[number];
export const isMethodId = (s: string): s is MethodId => (METHOD_IDS as readonly string[]).includes(s);
export const GBM_FEATURES = ['lag1', 'lag2', 'lag4', 'weekOfYear', 'trend'] as const;

const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const avg = (a: readonly number[]): number => a.reduce((s, x) => s + x, 0) / a.length;
const r4 = (n: number): number => Math.round(n * 10000) / 10000;
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/** ISO-like week number 1..53 of a date (good enough as a seasonal feature). */
export function weekOfYear(iso: string): number {
  const d = new Date(`${iso}T00:00:00Z`);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.floor((d.getTime() - start) / (7 * 86_400_000)) + 1;
}

// ---- gradient boosting with decision stumps -------------------------------------------------------------------------------------------------------------------
interface Stump {
  f: number;
  t: number;
  left: number;
  right: number;
}
export interface GbmModel {
  base: number;
  rate: number;
  stumps: Stump[];
  rows: number;
}
const ROUNDS = 60;
const RATE = 0.1;
const MIN_ROWS = 20;

/** Features for predicting the period AFTER `h` (so h is the whole known history), given the date at the end of the target period. */
function features(h: readonly number[], targetEnd: string): number[] | null {
  const n = h.length;
  if (n < 8) return null;
  const prev4 = h.slice(n - 4);
  const before4 = h.slice(n - 8, n - 4);
  return [h[n - 1] as number, h[n - 2] as number, h[n - 4] as number, weekOfYear(targetEnd), avg(prev4) - avg(before4)];
}

/** Trains on usable rows only (all of the 8 earlier periods must be known). Returns null with too little data (fewer than 20 usable rows). */
export function trainGbm(history: readonly (number | null)[], asOf: string): GbmModel | null {
  const n = history.length;
  const X: number[][] = [];
  const y: number[] = [];
  for (let i = 8; i < n; i++) {
    const t = history[i];
    const past = history.slice(0, i);
    if (t === null || t === undefined || !Number.isFinite(t) || t < 0) continue;
    const w = past.slice(i - 8);
    if (w.some((x) => x === null || x === undefined || !Number.isFinite(x))) continue;
    const f = features(past.slice(i - 8) as number[], addDays(asOf, -(n - 1 - i) * 7));
    if (f === null) continue;
    X.push(f);
    y.push(t);
  }
  if (X.length < MIN_ROWS) return null;
  const base = avg(y);
  const pred = y.map(() => base);
  const stumps: Stump[] = [];
  const cand: number[][] = [0, 1, 2, 3, 4].map((f) => {
    const vals = [...new Set(X.map((r) => r[f] as number))].sort((a, b) => a - b);
    if (vals.length <= 1) return [];
    const out: number[] = [];
    const step = Math.max(1, Math.floor(vals.length / 16));
    for (let k = 0; k + 1 < vals.length; k += step) out.push(((vals[k] as number) + (vals[k + 1] as number)) / 2);
    return out;
  });
  for (let round = 0; round < ROUNDS; round++) {
    const res = y.map((v, i) => v - (pred[i] as number));
    let best: { s: Stump; sse: number } | null = null;
    for (let f = 0; f < 5; f++)
      for (const t of cand[f] as number[]) {
        let ls = 0;
        let ln = 0;
        let rs = 0;
        let rn = 0;
        for (let i = 0; i < X.length; i++) {
          if ((X[i] as number[])[f]! <= t) {
            ls += res[i] as number;
            ln++;
          } else {
            rs += res[i] as number;
            rn++;
          }
        }
        if (ln === 0 || rn === 0) continue;
        const left = ls / ln;
        const right = rs / rn;
        // reduction of the squared error = ln*left^2 + rn*right^2 (the constant part is the same for every split)
        const gain = ln * left * left + rn * right * right;
        if (best === null || gain > best.sse) best = { s: { f, t, left, right }, sse: gain };
      }
    if (best === null || best.sse < 1e-9) break;
    stumps.push(best.s);
    for (let i = 0; i < X.length; i++) pred[i] = (pred[i] as number) + RATE * ((X[i] as number[])[best.s.f]! <= best.s.t ? best.s.left : best.s.right);
  }
  return { base, rate: RATE, stumps, rows: X.length };
}
function predictOne(m: GbmModel, f: readonly number[]): number {
  let v = m.base;
  for (const s of m.stumps) v += m.rate * ((f[s.f] as number) <= s.t ? s.left : s.right);
  return Math.max(0, v);
}
/** Forecast of the next `horizon` periods (recursive: each predicted period is fed back as the latest period). null = history too thin or gappy for this model. */
export function gbmForecast(history: readonly (number | null)[], horizon: number, asOf: string): number[] | null {
  const m = trainGbm(history, asOf);
  if (m === null) return null;
  const tail = history.slice(-8);
  if (tail.length < 8 || tail.some((x) => x === null || x === undefined)) return null;
  const h = [...(tail as number[])];
  const out: number[] = [];
  for (let k = 1; k <= horizon; k++) {
    const f = features(h, addDays(asOf, k * 7));
    if (f === null) return null;
    const v = predictOne(m, f);
    out.push(r3(v));
    h.push(v);
  }
  return out;
}

// ---- the methods the forecast can use -------------------------------------------------------------------------------------------------------------------------
/** The weekly values a method gives for the next `horizon` weeks, or null when it cannot forecast this history (the reason is not guessed). `asOf` is the date at the end of the last known week. */
export function forecastWith(method: string, history: readonly (number | null)[], horizon: number, seasonLength: number, asOf: string): number[] | null {
  const start = history.findIndex((x) => x !== null);
  const h = start < 0 ? [] : history.slice(start);
  if (h.length === 0) return null;
  switch (method) {
    case 'baseline': {
      const f = baselineForecast({ history: h, horizon, seasonLength });
      return f.state === 'OK' ? f.values.map(r3) : null;
    }
    case 'naive': {
      const last = h[h.length - 1];
      return last === null || last === undefined ? null : Array.from({ length: horizon }, () => last);
    }
    case 'ma8': {
      const t = h.slice(-8);
      return t.length < 8 || t.some((x) => x === null) ? null : Array.from({ length: horizon }, () => r3(avg(t as number[])));
    }
    case 'ses': {
      if (h.length < 4 || h.some((x) => x === null)) return null;
      let level = h[0] as number;
      for (let i = 1; i < h.length; i++) level = 0.3 * (h[i] as number) + 0.7 * level;
      return Array.from({ length: horizon }, () => r3(level));
    }
    case 'gbm':
      return gbmForecast(h, horizon, asOf);
    default:
      return null;
  }
}

export interface MethodBacktest {
  method: string;
  folds: number;
  wape: number | null;
  bias: number | null;
}
/** One-period-ahead rolling back-test of any method. Fold i forecasts period i from periods before i only. */
export function backtestMethod(method: string, history: readonly (number | null)[], seasonLength: number, asOf: string, wanted = 12): MethodBacktest {
  const start = history.findIndex((x) => x !== null);
  const h = start < 0 ? [] : history.slice(start);
  const n = h.length;
  let abs = 0;
  let sum = 0;
  let fc = 0;
  let folds = 0;
  for (let i = Math.max(12, n - wanted); i < n; i++) {
    const actual = h[i];
    if (actual === null || actual === undefined) continue;
    const past = h.slice(0, i);
    if (past.some((x) => x === null)) continue;
    const f = forecastWith(method, past, 1, seasonLength, addDays(asOf, -(n - i) * 7));
    if (f === null) continue;
    folds++;
    abs += Math.abs(actual - (f[0] as number));
    sum += actual;
    fc += f[0] as number;
  }
  return { method, folds, wape: folds === 0 || sum === 0 ? null : r4(abs / sum), bias: folds === 0 || sum === 0 ? null : r4((fc - sum) / sum) };
}

// ---- UC-251 the forecast table: next weeks per product with an interval from the back-test error ----------------------------------------------------------------
export interface WeekForecast {
  week: number;
  from: string;
  to: string;
  value: number;
  low: number | null;
  high: number | null;
}
export interface ProductForecast {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  method: string;
  /** Back-test error of THIS method on this product's own history; the interval is plus or minus this share. null = could not be measured, so no interval is invented. */
  wape: number | null;
  folds: number;
  weeks: WeekForecast[];
  total: number | null;
  totalLow: number | null;
  totalHigh: number | null;
}
export function productForecast(
  history: readonly (number | null)[],
  opts: { method?: string; horizon?: number; asOf: string; seasonLength?: number },
): ProductForecast {
  const method = opts.method ?? BASELINE;
  const horizon = opts.horizon ?? 4;
  const seasonLength = opts.seasonLength ?? 52;
  const none = (reason: string, folds = 0): ProductForecast => ({
    state: 'INSUFFICIENT_DATA',
    reason,
    method,
    wape: null,
    folds,
    weeks: [],
    total: null,
    totalLow: null,
    totalHigh: null,
  });
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 13) return none('horizon must be 1 to 13 weeks');
  const values = forecastWith(method, history, horizon, seasonLength, opts.asOf);
  if (values === null)
    return none(
      method === BASELINE ? 'not enough usable sales history for the baseline (8 weeks, few gaps)' : `the ${method} method cannot forecast this history`,
    );
  const start = history.findIndex((x) => x !== null);
  const bt = backtestMethod(method, start < 0 ? [] : history.slice(start), seasonLength, opts.asOf, 8);
  const band = bt.folds >= 4 && bt.wape !== null ? Math.min(1, bt.wape) : null;
  const weeks: WeekForecast[] = values.map((v, k) => ({
    week: k + 1,
    from: addDays(opts.asOf, k * 7 + 1),
    to: addDays(opts.asOf, k * 7 + 7),
    value: v,
    low: band === null ? null : r3(Math.max(0, v * (1 - band))),
    high: band === null ? null : r3(v * (1 + band)),
  }));
  const total = r3(values.reduce((s, x) => s + x, 0));
  return {
    state: 'OK',
    reason: band === null ? 'the error of this method could not be measured on this history, so no interval is shown' : null,
    method,
    wape: bt.wape,
    folds: bt.folds,
    weeks,
    total,
    totalLow: band === null ? null : r3(Math.max(0, total * (1 - band))),
    totalHigh: band === null ? null : r3(total * (1 + band)),
  };
}

// ---- UC-387 gradient-boosting candidate: compared with the baseline on the SAME folds; recommended only when clearly better -----------------------------------------
/**
 * Baseline against the gradient-boosted challenger on folds where both can forecast. The result has the shape of a stored comparison, so a clearly better challenger can be proposed for
 * promotion through the usual two-person record. If it cannot beat the baseline by 10% over 6 or more periods it is simply not recommended (decision KEEP, best null).
 */
export function compareGbm(history: readonly (number | null)[], seasonLength: number, asOf: string, wanted = 12): Comparison {
  const none = (reason: string, folds = 0): Comparison => ({ state: 'INSUFFICIENT_DATA', reason, folds, scores: [], decision: null, best: null, note: reason });
  const start = history.findIndex((x) => x !== null);
  const h = start < 0 ? [] : history.slice(start);
  const n = h.length;
  const acc = { baseline: { abs: 0, sum: 0, fc: 0 }, gbm: { abs: 0, sum: 0, fc: 0 } };
  let folds = 0;
  for (let i = Math.max(30, n - wanted); i < n; i++) {
    const actual = h[i];
    const past = h.slice(0, i);
    if (actual === null || actual === undefined || past.some((x) => x === null)) continue;
    const at = addDays(asOf, -(n - i) * 7);
    const b = forecastWith('baseline', past, 1, seasonLength, at);
    const g = forecastWith('gbm', past, 1, seasonLength, at);
    if (b === null || g === null) continue;
    folds++;
    acc.baseline.abs += Math.abs(actual - (b[0] as number));
    acc.baseline.sum += actual;
    acc.baseline.fc += b[0] as number;
    acc.gbm.abs += Math.abs(actual - (g[0] as number));
    acc.gbm.sum += actual;
    acc.gbm.fc += g[0] as number;
  }
  if (folds < 6)
    return none(
      "fewer than 6 periods can be tested for both methods (the gradient-boosted model needs about 38 clean weeks of this product's own history)",
      folds,
    );
  const score = (id: string, label: string, role: MethodScore['role'], a: { abs: number; sum: number; fc: number }): MethodScore => ({
    id,
    label,
    role,
    folds,
    wape: a.sum === 0 ? null : r4(a.abs / a.sum),
    bias: a.sum === 0 ? null : r4((a.fc - a.sum) / a.sum),
  });
  const scores = [
    score('baseline', 'Current baseline (seasonal naive, else 4-period average)', 'CHAMPION', acc.baseline),
    score('gbm', 'Gradient-boosted stumps (lags 1, 2, 4, week of year, trend; own history only)', 'CHALLENGER', acc.gbm),
  ];
  const champ = scores[0] as MethodScore;
  const chal = scores[1] as MethodScore;
  if (champ.wape === null || chal.wape === null)
    return {
      state: 'OK',
      reason: null,
      folds,
      scores,
      decision: 'KEEP',
      best: null,
      note: 'Nothing was sold in the tested periods, so the methods cannot be told apart.',
    };
  const better = champ.wape > 0 && chal.wape <= champ.wape * 0.9;
  return {
    state: 'OK',
    reason: null,
    folds,
    scores,
    decision: better ? 'REVIEW_CHALLENGER' : 'KEEP',
    best: better ? 'gbm' : null,
    note: better
      ? `The gradient-boosted model is ${Math.round((1 - chal.wape / champ.wape) * 100)}% more accurate than the baseline over ${folds} periods. A person decides whether to adopt it; nothing changes by itself.`
      : 'The gradient-boosted model is not clearly better (at least 10% lower error) than the baseline, so it is not recommended.',
  };
}

// ---- UC-387 shadow evidence ------------------------------------------------------------------------------------------------------------------------------------
export interface ShadowRow {
  championValue: number;
  challengerValue: number;
  actual: number | null;
}
export interface ShadowReport {
  scored: number;
  open: number;
  championWape: number | null;
  challengerWape: number | null;
  verdict: 'CHALLENGER_BETTER' | 'CHAMPION_BETTER' | 'TIE' | 'TOO_EARLY';
  note: string;
}
/** Which of the two was closer to what really sold, pooled over the scored weeks. Fewer than 6 scored weeks is "too early": no verdict from a handful of weeks. */
export function shadowVerdict(rows: readonly ShadowRow[]): ShadowReport {
  const scored = rows.filter((r) => r.actual !== null) as (ShadowRow & { actual: number })[];
  const open = rows.length - scored.length;
  const sum = scored.reduce((s, r) => s + r.actual, 0);
  const cw = sum === 0 ? null : r4(scored.reduce((s, r) => s + Math.abs(r.actual - r.championValue), 0) / sum);
  const hw = sum === 0 ? null : r4(scored.reduce((s, r) => s + Math.abs(r.actual - r.challengerValue), 0) / sum);
  if (scored.length < 6 || cw === null || hw === null)
    return {
      scored: scored.length,
      open,
      championWape: cw,
      challengerWape: hw,
      verdict: 'TOO_EARLY',
      note: `${scored.length} week(s) scored; at least 6 are needed before the two can be compared.`,
    };
  const verdict = cw > 0 && hw <= cw * 0.9 ? 'CHALLENGER_BETTER' : hw > 0 && cw <= hw * 0.9 ? 'CHAMPION_BETTER' : 'TIE';
  return {
    scored: scored.length,
    open,
    championWape: cw,
    challengerWape: hw,
    verdict,
    note:
      verdict === 'CHALLENGER_BETTER'
        ? 'The challenger was clearly closer (at least 10% lower error) over the scored weeks. Propose a promotion for a person to approve; nothing was switched.'
        : verdict === 'CHAMPION_BETTER'
          ? 'The current method was clearly closer over the scored weeks.'
          : 'The two were within 10% of each other.',
  };
}
