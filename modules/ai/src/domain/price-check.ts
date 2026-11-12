// Supplier price checks on posted bill lines (UC-376): one new rate against the product's history, the supplier-wise view and the lines to raise as cases. Same robust rule as
// anomaly.ts (median, MAD and a percentage floor), over the rates that were really billed. A check is a signal for a person; it never blocks a bill (D02 F13).
export interface LineRate {
  lineId: string;
  skuId: string;
  skuName: string;
  supplierId: string;
  supplierName: string;
  at: string;
  rate: number;
}
export const MIN_HISTORY = 6;
const med = (a: number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};
const r2 = (n: number): number => Math.round(n * 100) / 100;

export interface RateCheck {
  verdict: 'OK' | 'ANOMALY' | 'INSUFFICIENT_DATA';
  reason: string;
  basedOn: number;
  median: number | null;
  deviationPct: number | null;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  /** The same supplier's own usual rate for this product, when it has at least 3 earlier lines. */
  supplierMedian: number | null;
}
const level = (absPct: number): 'LOW' | 'MEDIUM' | 'HIGH' => (absPct >= 50 ? 'HIGH' : absPct >= 30 ? 'MEDIUM' : 'LOW');

/** `history` must NOT contain the rate being checked. A flat history (MAD 0) uses the percentage rule alone. */
export function checkRate(history: readonly LineRate[], supplierId: string, rate: number, minPct = 15): RateCheck {
  const good = history.filter((h) => Number.isFinite(h.rate) && h.rate > 0);
  if (!Number.isFinite(rate) || rate <= 0)
    return {
      verdict: 'INSUFFICIENT_DATA',
      reason: 'the rate must be above zero',
      basedOn: good.length,
      median: null,
      deviationPct: null,
      severity: null,
      supplierMedian: null,
    };
  const own = good.filter((h) => h.supplierId === supplierId).map((h) => h.rate);
  const supplierMedian = own.length >= 3 ? r2(med(own)) : null;
  if (good.length < MIN_HISTORY)
    return {
      verdict: 'INSUFFICIENT_DATA',
      reason: `only ${good.length} earlier bill line(s) for this product; at least ${MIN_HISTORY} are needed to know the usual rate`,
      basedOn: good.length,
      median: null,
      deviationPct: null,
      severity: null,
      supplierMedian,
    };
  const rates = good.map((h) => h.rate);
  const m = med(rates);
  const mad = med(rates.map((x) => Math.abs(x - m)));
  const dev = ((rate - m) / m) * 100;
  const z = mad === 0 ? (Math.abs(dev) >= minPct ? 99 : 0) : (0.6745 * Math.abs(rate - m)) / mad;
  const flagged = Math.abs(dev) >= minPct && z >= 3.5;
  return {
    verdict: flagged ? 'ANOMALY' : 'OK',
    reason: flagged
      ? `Rate ${rate} is ${r2(Math.abs(dev))}% ${dev > 0 ? 'above' : 'below'} the usual ${r2(m)} for this product (${good.length} earlier bill lines).`
      : `Rate ${rate} is within the usual range around ${r2(m)} (${r2(dev)}% from the middle, ${good.length} earlier bill lines).`,
    basedOn: good.length,
    median: r2(m),
    deviationPct: r2(dev),
    severity: flagged ? level(Math.abs(dev)) : null,
    supplierMedian,
  };
}

const bySku = (lines: readonly LineRate[]): Map<string, LineRate[]> => {
  const m = new Map<string, LineRate[]>();
  for (const l of lines) m.set(l.skuId, [...(m.get(l.skuId) ?? []), l]);
  return m;
};

export interface LineFinding {
  lineId: string;
  skuId: string;
  skuName: string;
  supplierId: string;
  supplierName: string;
  at: string;
  rate: number;
  check: RateCheck;
}
/** Checks each line of `recent` against every OTHER line of the same product in `all` (so a line is never compared with itself). Returns only the flagged lines, worst first. */
export function flaggedLines(all: readonly LineRate[], recent: readonly LineRate[], minPct = 15): LineFinding[] {
  const groups = bySku(all);
  const out: LineFinding[] = [];
  for (const l of recent) {
    const others = (groups.get(l.skuId) ?? []).filter((x) => x.lineId !== l.lineId);
    const check = checkRate(others, l.supplierId, l.rate, minPct);
    if (check.verdict === 'ANOMALY')
      out.push({ lineId: l.lineId, skuId: l.skuId, skuName: l.skuName, supplierId: l.supplierId, supplierName: l.supplierName, at: l.at, rate: l.rate, check });
  }
  return out.sort((a, b) => Math.abs(b.check.deviationPct ?? 0) - Math.abs(a.check.deviationPct ?? 0) || a.lineId.localeCompare(b.lineId));
}

export interface SupplierRow {
  supplierId: string;
  supplierName: string;
  /** Lines that could be judged (the product has enough history). */
  lines: number;
  flagged: number;
  flaggedShare: number;
  /** Mean signed deviation (%) of the supplier's rates from each product's median; positive = dearer than the usual. */
  avgDeviationPct: number;
  products: number;
}
export interface SupplierView {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  judgedLines: number;
  skippedLines: number;
  items: SupplierRow[];
}
/** Per supplier: how many of its lines were far from the product's median, and how far on average. Lines of products with fewer than 6 lines in total are skipped and counted. */
export function supplierView(lines: readonly LineRate[], minPct = 15): SupplierView {
  const groups = bySku(lines);
  const acc = new Map<string, { name: string; lines: number; flagged: number; dev: number; skus: Set<string> }>();
  let judged = 0;
  let skipped = 0;
  for (const [sku, ls] of groups) {
    if (ls.length < MIN_HISTORY) {
      skipped += ls.length;
      continue;
    }
    const rates = ls.map((x) => x.rate);
    const m = med(rates);
    const mad = med(rates.map((x) => Math.abs(x - m)));
    for (const l of ls) {
      const dev = ((l.rate - m) / m) * 100;
      const z = mad === 0 ? (Math.abs(dev) >= minPct ? 99 : 0) : (0.6745 * Math.abs(l.rate - m)) / mad;
      const a = acc.get(l.supplierId) ?? { name: l.supplierName, lines: 0, flagged: 0, dev: 0, skus: new Set<string>() };
      a.lines++;
      a.dev += dev;
      a.skus.add(sku);
      if (Math.abs(dev) >= minPct && z >= 3.5) a.flagged++;
      acc.set(l.supplierId, a);
      judged++;
    }
  }
  if (judged === 0)
    return {
      state: 'INSUFFICIENT_DATA',
      reason: `no product has ${MIN_HISTORY} or more posted bill lines yet`,
      judgedLines: 0,
      skippedLines: skipped,
      items: [],
    };
  const items = [...acc.entries()]
    .map(([supplierId, a]) => ({
      supplierId,
      supplierName: a.name,
      lines: a.lines,
      flagged: a.flagged,
      flaggedShare: Math.round((a.flagged / a.lines) * 1000) / 1000,
      avgDeviationPct: r2(a.dev / a.lines),
      products: a.skus.size,
    }))
    .sort((x, y) => y.flaggedShare - x.flaggedShare || y.avgDeviationPct - x.avgDeviationPct || x.supplierId.localeCompare(y.supplierId));
  return { state: 'OK', reason: null, judgedLines: judged, skippedLines: skipped, items };
}
