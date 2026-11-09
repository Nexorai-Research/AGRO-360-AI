// M15 seasonal demand forecast. Pure functions over plain numbers: no database, no other module (module-dag: M15 imports nothing).
// Method: multiplicative seasonality. Each calendar month gets an index (its average against the overall monthly average) when at least two full years exist;
// the level is the deseasonalised mean of the last `levelMonths`. With less history the forecast is flat and says so. A suggestion only (M05-OD-04).

export interface MonthPoint {
  month: string; // YYYY-MM
  qty: number;
}
export interface ForecastMonth {
  month: string;
  qty: number;
  low: number;
  high: number;
}
export interface Forecast {
  method: 'SEASONAL' | 'FLAT' | 'NONE';
  basis: string;
  seasonality: number[]; // 12 indices, January first; all 1 when not seasonal
  forecast: ForecastMonth[];
}

const round = (n: number, d = 3): number => Math.round(n * 10 ** d) / 10 ** d;
const monthNo = (m: string): number => Number(m.slice(5, 7));
export const nextMonth = (m: string): string => {
  const y = Number(m.slice(0, 4));
  const n = monthNo(m);
  return n === 12 ? `${y + 1}-01` : `${y}-${String(n + 1).padStart(2, '0')}`;
};

export function seasonalIndices(history: readonly MonthPoint[]): number[] | null {
  if (history.length < 24) return null;
  const overall = history.reduce((s, p) => s + p.qty, 0) / history.length;
  if (overall <= 0) return null;
  const sums = new Array<number>(12).fill(0);
  const counts = new Array<number>(12).fill(0);
  for (const p of history) {
    sums[monthNo(p.month) - 1]! += p.qty;
    counts[monthNo(p.month) - 1]! += 1;
  }
  return sums.map((s, i) => (counts[i]! > 0 ? round(s / counts[i]! / overall, 4) : 1));
}

export function forecastDemand(history: readonly MonthPoint[], horizon = 3, levelMonths = 6): Forecast {
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 12) throw new RangeError('horizon must be 1..12');
  const flat = new Array<number>(12).fill(1);
  const total = history.reduce((s, p) => s + p.qty, 0);
  if (history.length === 0 || total <= 0) return { method: 'NONE', basis: 'No sales history to forecast from.', seasonality: flat, forecast: [] };
  const idx = seasonalIndices(history);
  const seasonality = idx ?? flat;
  const factor = (m: string): number => seasonality[monthNo(m) - 1] || 1;
  const recent = history.slice(-Math.min(levelMonths, history.length));
  const level = recent.reduce((s, p) => s + p.qty / factor(p.month), 0) / recent.length;
  const resid = recent.map((p) => p.qty - level * factor(p.month));
  const sd = Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / Math.max(1, recent.length - 1));
  const out: ForecastMonth[] = [];
  let m = history[history.length - 1]!.month;
  for (let i = 0; i < horizon; i++) {
    m = nextMonth(m);
    const q = level * factor(m);
    out.push({ month: m, qty: round(q), low: round(Math.max(0, q - 1.28 * sd)), high: round(q + 1.28 * sd) });
  }
  return {
    method: idx ? 'SEASONAL' : 'FLAT',
    basis: idx
      ? `Seasonal: ${history.length} months of history, level = deseasonalised mean of the last ${recent.length} months, band = 80% (1.28 x residual deviation).`
      : `Flat: only ${history.length} months of history (24 needed for seasonality); level = mean of the last ${recent.length} months.`,
    seasonality,
    forecast: out,
  };
}
