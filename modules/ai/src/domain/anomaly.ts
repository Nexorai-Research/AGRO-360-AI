// Anomaly rules (UC-261, 375, 376). Rules first, explainable and cheap; a signal is a case for a person to review, never an accusation or an automatic block (D02 F13).
// Robust statistics (median and MAD) so one earlier wrong entry does not hide the next one. Too little history = no signal and a stated reason.
export interface PricePoint {
  at: string;
  supplierId: string;
  rate: number;
  ref: string;
}
export interface PriceSignal {
  ref: string;
  at: string;
  supplierId: string;
  rate: number;
  median: number;
  /** Signed: positive = dearer than usual. */
  deviationPct: number;
  score: number;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  reason: string;
}
export interface PriceScan {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  basedOn: number;
  median: number | null;
  signals: PriceSignal[];
}

const median = (a: number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};
const r2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Flags purchase rates far from the usual rate of the same product. Needs at least 6 rates. A rate is flagged when it is both more than `minPct` away from the median and more
 * than 3.5 robust deviations away (modified z-score); with a flat history (MAD 0) only the percentage rule applies.
 */
export function scanSupplierPrices(points: readonly PricePoint[], opts: { minPct?: number } = {}): PriceScan {
  const minPct = opts.minPct ?? 15;
  const good = points.filter((p) => Number.isFinite(p.rate) && p.rate > 0);
  if (good.length < 6)
    return { state: 'INSUFFICIENT_DATA', reason: 'fewer than 6 purchase rates for this product', basedOn: good.length, median: null, signals: [] };
  const rates = good.map((p) => p.rate);
  const med = median(rates);
  const mad = median(rates.map((r) => Math.abs(r - med)));
  const signals: PriceSignal[] = [];
  for (const p of good) {
    const dev = ((p.rate - med) / med) * 100;
    const z = mad === 0 ? (Math.abs(dev) >= minPct ? 99 : 0) : (0.6745 * Math.abs(p.rate - med)) / mad;
    if (Math.abs(dev) < minPct || z < 3.5) continue;
    const abs = Math.abs(dev);
    signals.push({
      ref: p.ref,
      at: p.at,
      supplierId: p.supplierId,
      rate: p.rate,
      median: r2(med),
      deviationPct: r2(dev),
      score: r2(Math.min(z, 99)),
      severity: abs >= 50 ? 'HIGH' : abs >= 30 ? 'MEDIUM' : 'LOW',
      reason: `Rate ${p.rate} is ${r2(abs)}% ${dev > 0 ? 'above' : 'below'} the usual ${r2(med)} for this product.`,
    });
  }
  signals.sort((a, b) => b.score - a.score);
  return { state: 'OK', reason: null, basedOn: good.length, median: r2(med), signals };
}

export interface RefundRow {
  id: string;
  customerId: string;
  amount: number;
  at: string;
}
/** UC-261 duplicate refund: the same customer refunded the same amount within `withinHours`. The later one is flagged. */
export function duplicateRefunds(rows: readonly RefundRow[], withinHours = 24): { id: string; duplicateOf: string; reason: string }[] {
  const sorted = [...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const out: { id: string; duplicateOf: string; reason: string }[] = [];
  for (let i = 0; i < sorted.length; i++)
    for (let j = i - 1; j >= 0; j--) {
      const a = sorted[j] as RefundRow;
      const b = sorted[i] as RefundRow;
      if (Date.parse(b.at) - Date.parse(a.at) > withinHours * 3600_000) break;
      if (a.customerId === b.customerId && a.amount === b.amount) {
        out.push({ id: b.id, duplicateOf: a.id, reason: `Same customer and amount ${b.amount} refunded twice within ${withinHours} hours.` });
        break;
      }
    }
  return out;
}
