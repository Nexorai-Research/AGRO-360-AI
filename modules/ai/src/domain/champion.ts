// Champion-challenger comparison (UC-387, D14 model release gates, D15 rolling evaluation). The CHAMPION is the baseline the forecast uses today; CHALLENGERS are other simple methods.
// Every method is scored on the same rolling-origin folds (each fold forecasts one period using only earlier periods), so the comparison is fair and has no leakage. A challenger is
// only RECOMMENDED for review when it is clearly better (at least 10% lower WAPE) over enough folds; nothing is ever switched automatically: a model cannot promote itself (D14).
import { baselineForecast } from './forecast.ts';

export interface MethodScore {
  id: string;
  label: string;
  role: 'CHAMPION' | 'CHALLENGER';
  folds: number;
  wape: number | null;
  bias: number | null;
}
export interface Comparison {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  folds: number;
  scores: MethodScore[];
  /** REVIEW_CHALLENGER = a person should look at promoting it; KEEP = the champion stays. Never an automatic switch. */
  decision: 'KEEP' | 'REVIEW_CHALLENGER' | null;
  best: string | null;
  note: string;
}
type Fn = (h: readonly number[], seasonLength: number) => number | null;
const avg = (a: readonly number[]): number => a.reduce((s, x) => s + x, 0) / a.length;
const METHODS: { id: string; label: string; role: MethodScore['role']; fn: Fn }[] = [
  {
    id: 'baseline',
    label: 'Current baseline (seasonal naive, else 4-period average)',
    role: 'CHAMPION',
    fn: (h, s) => {
      const f = baselineForecast({ history: h, horizon: 1, seasonLength: s });
      return f.state === 'OK' ? (f.values[0] as number) : null;
    },
  },
  { id: 'naive', label: 'Same as last period', role: 'CHALLENGER', fn: (h) => (h.length ? (h[h.length - 1] as number) : null) },
  { id: 'ma8', label: '8-period average', role: 'CHALLENGER', fn: (h) => (h.length >= 8 ? avg(h.slice(-8)) : null) },
  {
    id: 'ses',
    label: 'Exponential smoothing (alpha 0.3)',
    role: 'CHALLENGER',
    fn: (h) => {
      if (h.length < 4) return null;
      let level = h[0] as number;
      for (let i = 1; i < h.length; i++) level = 0.3 * (h[i] as number) + 0.7 * level;
      return level;
    },
  },
];

export function compareMethods(history: readonly (number | null)[], seasonLength: number, wanted = 12): Comparison {
  const none = (reason: string, folds = 0): Comparison => ({ state: 'INSUFFICIENT_DATA', reason, folds, scores: [], decision: null, best: null, note: reason });
  // Leading unusable periods are dropped; a gap inside the history makes a fold unusable for every method alike (kept fair).
  const start = history.findIndex((x) => x !== null);
  const h = start < 0 ? [] : history.slice(start);
  const n = h.length;
  const acc = new Map<string, { abs: number; sum: number; fc: number; folds: number }>(METHODS.map((m) => [m.id, { abs: 0, sum: 0, fc: 0, folds: 0 }]));
  let usedFolds = 0;
  for (let i = Math.max(12, n - wanted); i < n; i++) {
    const actual = h[i];
    const past = h.slice(0, i);
    if (actual === null || actual === undefined || past.some((x) => x === null)) continue;
    const results = METHODS.map((m) => ({ m, f: m.fn(past as number[], seasonLength) }));
    if (results.some((r) => r.f === null)) continue; // every method must be able to forecast this fold
    usedFolds++;
    for (const { m, f } of results) {
      const a = acc.get(m.id)!;
      a.abs += Math.abs(actual - (f as number));
      a.sum += actual;
      a.fc += f as number;
      a.folds++;
    }
  }
  if (usedFolds < 6) return none('fewer than 6 periods can be tested for every method (12 clean periods of history are needed first)', usedFolds);
  const scores: MethodScore[] = METHODS.map((m) => {
    const a = acc.get(m.id)!;
    return {
      id: m.id,
      label: m.label,
      role: m.role,
      folds: a.folds,
      wape: a.sum === 0 ? null : Math.round((a.abs / a.sum) * 10000) / 10000,
      bias: a.sum === 0 ? null : Math.round(((a.fc - a.sum) / a.sum) * 10000) / 10000,
    };
  });
  const champ = scores.find((s) => s.role === 'CHAMPION')!;
  const rated = scores.filter((s) => s.wape !== null).sort((x, y) => (x.wape as number) - (y.wape as number));
  const best = rated[0];
  if (champ.wape === null || !best)
    return {
      state: 'OK',
      reason: null,
      folds: usedFolds,
      scores,
      decision: 'KEEP',
      best: null,
      note: 'Nothing was sold in the tested periods, so the methods cannot be told apart.',
    };
  const better = best.id !== champ.id && (best.wape as number) <= champ.wape * 0.9;
  return {
    state: 'OK',
    reason: null,
    folds: usedFolds,
    scores,
    decision: better ? 'REVIEW_CHALLENGER' : 'KEEP',
    best: best.id,
    note: better
      ? `${best.label} is ${Math.round((1 - (best.wape as number) / champ.wape) * 100)}% more accurate than the baseline over ${usedFolds} periods. A person decides whether to adopt it; nothing changes by itself.`
      : 'No challenger is clearly better (at least 10% lower error) than the baseline, so the baseline stays.',
  };
}
