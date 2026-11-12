// Reorder recommendation (UC-251 stock-out date, UC-253 reorder suggestion; D03 CU-05 / CU-06). Pure: the API layer reads stock, sales and open orders through the owning modules' ports.
// Fails closed: stale, thin or gappy data gives NO recommendation with the reason, never an invented quantity. A recommendation is a DRAFT proposal; M06 creates the requisition after approval.
import { baselineForecast, wape } from './forecast.ts';

export interface ReorderInput {
  /** Units sold per period, oldest first; null = the period is not usable history (before the product had any movement, or a data gap). */
  history: readonly (number | null)[];
  periodDays: number;
  onHand: number;
  reserved: number;
  /** Already on its way (purchase orders and requisitions). MUST be given: leaving it out would risk buying twice (D03 business rule). */
  onOrder: number;
  leadTimeDays: number;
  safetyDays: number;
  /** Minimum order quantity and pack size of the supplier; 0 / 1 = none. */
  moq?: number;
  packSize?: number;
  /** Most budget the owner allows for this line, in units; the proposal is cut to it and the shortfall is shown (D03 alternate flow). */
  maxQty?: number;
  /** Days since the stock figure was last updated; a figure older than `maxStockAgeDays` is stale. */
  stockAgeDays?: number;
  maxStockAgeDays?: number;
  /** Today as an ISO date (passed in so the engine is pure). */
  today: string;
  /**
   * A forecast method the franchise ADOPTED for this product after an approved promotion (UC-387). Given the horizon in periods it returns the values, or null when it cannot forecast this
   * history (the baseline is used then). Absent = the baseline. The caller sets it only from an approved promotion; the engine itself has no say in which method is used.
   */
  forecaster?: (horizon: number) => { method: string; values: number[] } | null;
}

export type ReorderState = 'RECOMMEND' | 'NO_ACTION' | 'INSUFFICIENT_DATA';
export interface ReorderResult {
  state: ReorderState;
  reason: string | null;
  method: 'seasonal_naive' | 'moving_average' | (string & {}) | null;
  dailyDemand: number | null;
  /** Date the available stock runs out at the forecast demand; null when demand is zero or unknown. */
  stockoutDate: string | null;
  daysOfCover: number | null;
  /** 1 - WAPE of the same method on the last periods, null when it cannot be measured (null = unknown, not zero). */
  confidence: number | null;
  quantity: number;
  /** Quantity wanted before the owner's cap; equals `quantity` when no cap applies. */
  uncappedQuantity: number;
  assumptions: string[];
}

const empty = (state: ReorderState, reason: string): ReorderResult => ({
  state,
  reason,
  method: null,
  dailyDemand: null,
  stockoutDate: null,
  daysOfCover: null,
  confidence: null,
  quantity: 0,
  uncappedQuantity: 0,
  assumptions: [],
});

export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const round3 = (n: number): number => Math.round(n * 1000) / 1000;

export function recommendReorder(i: ReorderInput): ReorderResult {
  const bad = [i.onHand, i.reserved, i.onOrder, i.leadTimeDays, i.safetyDays].some((x) => !Number.isFinite(x) || x < 0);
  if (bad || !Number.isInteger(i.periodDays) || i.periodDays < 1 || i.periodDays > 31)
    return empty('INSUFFICIENT_DATA', 'stock, order or lead-time figures are missing or negative');
  if (i.reserved > i.onHand) return empty('INSUFFICIENT_DATA', 'reserved stock is more than stock on hand; the stock figure is inconsistent');
  if (i.stockAgeDays !== undefined && i.stockAgeDays > (i.maxStockAgeDays ?? 2)) return empty('INSUFFICIENT_DATA', 'the stock figure is stale');

  const seasonLength = Math.max(8, Math.round(364 / i.periodDays));
  const horizonDays = i.leadTimeDays + i.safetyDays;
  const horizon = Math.min(seasonLength, Math.max(1, Math.ceil(horizonDays / i.periodDays)));
  const adopted = i.forecaster ? i.forecaster(horizon) : null;
  const f: { state: 'OK' | 'INSUFFICIENT_DATA'; method: string | null; values: number[]; reason: string | null; basedOn: number } =
    adopted !== null && adopted.values.length === horizon
      ? { state: 'OK', method: adopted.method, values: adopted.values, reason: null, basedOn: i.history.length }
      : baselineForecast({ history: i.history, horizon, seasonLength });
  if (f.state !== 'OK' || f.method === null) return empty('INSUFFICIENT_DATA', f.reason ?? 'not enough sales history');

  const dailyDemand = f.values.reduce((s, x) => s + x, 0) / f.values.length / i.periodDays;
  const free = i.onHand - i.reserved;
  const available = free + i.onOrder;
  const need = dailyDemand * horizonDays;

  // Backtest the same baseline on the last periods (never on data it has seen): 1 - WAPE.
  let confidence: number | null = null;
  const hold = Math.min(4, Math.floor(i.history.length / 4));
  if (hold >= 2 && adopted === null) {
    const train = i.history.slice(0, i.history.length - hold);
    const actual = i.history.slice(-hold);
    const bt = baselineForecast({ history: train, horizon: hold, seasonLength });
    if (bt.state === 'OK' && actual.every((x): x is number => x !== null)) {
      const w = wape(actual, bt.values);
      if (w !== null) confidence = round3(Math.max(0, Math.min(1, 1 - w)));
    }
  }

  const daysOfCover = dailyDemand > 0 ? round3(free / dailyDemand) : null;
  const stockoutDate = daysOfCover === null ? null : addDays(i.today, Math.floor(daysOfCover));
  const assumptions = [
    adopted !== null
      ? `Demand uses the ${f.method} method the owner adopted after an approved promotion, over ${f.basedOn} periods of ${i.periodDays} days. The confidence is not measured for an adopted method here; see the accuracy of this product.`
      : `Demand is a ${f.method === 'seasonal_naive' ? 'seasonal-naive' : 'moving-average'} baseline over ${f.basedOn} periods of ${i.periodDays} days.`,
    `Cover is needed for lead time ${i.leadTimeDays} + safety ${i.safetyDays} days.`,
    `Stock on order (${i.onOrder}) is counted as available so the same need is not bought twice.`,
  ];
  const base = { method: f.method, dailyDemand: round3(dailyDemand), stockoutDate, daysOfCover, confidence, assumptions };
  const shortfall = need - available;
  if (shortfall <= 0)
    return {
      ...base,
      state: 'NO_ACTION',
      reason: 'available stock and open orders cover the demand until the next delivery',
      quantity: 0,
      uncappedQuantity: 0,
    };

  const moq = Math.max(i.moq ?? 0, 0);
  const pack = Math.max(i.packSize ?? 1, 1);
  const want = Math.ceil(Math.max(shortfall, moq) / pack) * pack;
  let quantity = want;
  if (i.maxQty !== undefined) {
    quantity = Math.floor(Math.min(want, i.maxQty) / pack) * pack;
    if (quantity < moq)
      return {
        ...base,
        state: 'NO_ACTION',
        reason: 'the owner cap is below the supplier minimum order; nothing can be proposed',
        quantity: 0,
        uncappedQuantity: want,
      };
    if (quantity < want) assumptions.push(`Quantity is cut to ${quantity} by the owner cap; the need is ${want}.`);
  }
  return { ...base, state: 'RECOMMEND', reason: null, quantity: round3(quantity), uncappedQuantity: round3(want) };
}
