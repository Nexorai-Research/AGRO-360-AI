// Baseline forecast (D08, blueprint section 11): seasonal-naive and moving average first. Complex models must beat this baseline out of time before they ship.
// Fails closed: with too little or too stale history the answer is INSUFFICIENT_DATA with the reason, never an invented number.
export type ForecastState = 'OK' | 'INSUFFICIENT_DATA';
export interface Forecast {
  state: ForecastState;
  method: 'seasonal_naive' | 'moving_average' | null;
  /** One value per future period, same unit as the history. Empty unless state is OK. */
  values: number[];
  reason: string | null;
  /** Number of history periods given. */
  basedOn: number;
}

export interface ForecastInput {
  /** Oldest first, one entry per period (e.g. per week). null = missing period. */
  history: readonly (number | null)[];
  horizon: number;
  /** Periods per season (52 weekly, 12 monthly). */
  seasonLength: number;
  /** At most this share of the history may be missing. */
  maxMissingShare?: number;
}

const insufficient = (reason: string, basedOn: number): Forecast => ({ state: 'INSUFFICIENT_DATA', method: null, values: [], reason, basedOn });

export function baselineForecast(i: ForecastInput): Forecast {
  const n = i.history.length;
  if (!Number.isInteger(i.horizon) || i.horizon < 1 || i.horizon > i.seasonLength) return insufficient('horizon must be 1..seasonLength', n);
  const known = i.history.filter((x): x is number => x !== null && Number.isFinite(x) && x >= 0);
  if (n < 8) return insufficient('fewer than 8 periods of history', n);
  if ((n - known.length) / n > (i.maxMissingShare ?? 0.2)) return insufficient('too many missing periods', n);
  // Moving average of the last 4 known periods: the fallback for a missing period and the method when there is less than a season of history.
  const ma = (): number => {
    const last = known.slice(-4);
    return last.reduce((s, x) => s + x, 0) / last.length;
  };
  if (n >= i.seasonLength) {
    const values = Array.from({ length: i.horizon }, (_, k) => {
      const v = i.history[n - i.seasonLength + k];
      return v === null || v === undefined || !Number.isFinite(v) || v < 0 ? ma() : v;
    });
    return { state: 'OK', method: 'seasonal_naive', values, reason: null, basedOn: n };
  }
  return { state: 'OK', method: 'moving_average', values: Array.from({ length: i.horizon }, ma), reason: null, basedOn: n };
}

/** WAPE = sum|actual - forecast| / sum|actual|. null when the actuals are all zero (undefined, not zero) or the lengths differ. */
export function wape(actual: readonly number[], forecast: readonly number[]): number | null {
  if (actual.length !== forecast.length || actual.length === 0) return null;
  const denom = actual.reduce((s, a) => s + Math.abs(a), 0);
  if (denom === 0) return null;
  return actual.reduce((s, a, k) => s + Math.abs(a - (forecast[k] as number)), 0) / denom;
}
