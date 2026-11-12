// Data quality of the sources other than stock history (UC-381): customers, prices and suppliers. Each is scored from COUNTS the owning module's read-only port gives (no names, no amounts),
// with the points each problem costs, in the same style as the stock-history score. Pure.
export type QualitySource = 'STOCK_HISTORY' | 'CUSTOMERS' | 'PRICES' | 'SUPPLIERS';
export type QualityBand = 'GOOD' | 'FAIR' | 'POOR';
export interface SourceIssue {
  code: string;
  count: number;
  points: number;
  detail: string;
  /** A few record codes (customer, product or supplier codes) to look at first; never names or amounts. */
  examples: string[];
}
export interface SourceScore {
  source: QualitySource;
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  score: number | null;
  band: QualityBand | null;
  checked: number;
  issues: SourceIssue[];
}
export const bandOf = (s: number): QualityBand => (s >= 80 ? 'GOOD' : s >= 55 ? 'FAIR' : 'POOR');

export interface CustomerCounts {
  active: number;
  missingVillage: number;
  missingMobile: number;
  /** Customers who share a normalised name and village with another customer (each member of a group counts). */
  possibleDuplicates: number;
  examples: { missingVillage: string[]; missingMobile: string[]; duplicates: string[] };
}
export interface PriceCounts {
  activeProducts: number;
  withoutPrice: number;
  /** Selling price below the latest purchase price. */
  belowCost: number;
  examples: { withoutPrice: string[]; belowCost: string[] };
}
export interface SupplierCounts {
  active: number;
  missingLeadTime: number;
  examples: { missingLeadTime: string[] };
}
const pct = (n: number, d: number): number => (d === 0 ? 0 : n / d);
function build(
  source: QualitySource,
  checked: number,
  items: { code: string; count: number; weight: number; detail: (p: number) => string; examples: string[] }[],
): SourceScore {
  if (checked === 0) return { source, state: 'INSUFFICIENT_DATA', reason: 'there are no records to check yet', score: null, band: null, checked, issues: [] };
  const issues: SourceIssue[] = [];
  for (const i of items) {
    if (i.count <= 0) continue;
    const share = pct(i.count, checked);
    const points = Math.round(Math.min(i.weight, share * i.weight * 2));
    issues.push({ code: i.code, count: i.count, points, detail: i.detail(Math.round(share * 100)), examples: i.examples.slice(0, 5) });
  }
  const score = Math.max(0, 100 - issues.reduce((s, x) => s + x.points, 0));
  return { source, state: 'OK', reason: null, score, band: bandOf(score), checked, issues: issues.filter((i) => i.count > 0) };
}
/** Points per problem grow with its share of the records and are capped by the weight: 35 for a missing village, 35 for a missing mobile, 30 for duplicates. */
export function scoreCustomers(c: CustomerCounts): SourceScore {
  return build('CUSTOMERS', c.active, [
    {
      code: 'MISSING_VILLAGE',
      count: c.missingVillage,
      weight: 35,
      detail: (p) => `${p}% of customers have no village, so village-level demand cannot include them`,
      examples: c.examples.missingVillage,
    },
    {
      code: 'MISSING_MOBILE',
      count: c.missingMobile,
      weight: 35,
      detail: (p) => `${p}% of customers have no mobile number, so they cannot be reached`,
      examples: c.examples.missingMobile,
    },
    {
      code: 'POSSIBLE_DUPLICATES',
      count: c.possibleDuplicates,
      weight: 30,
      detail: (p) => `${p}% of customers share a name and village with another customer`,
      examples: c.examples.duplicates,
    },
  ]);
}
export function scorePrices(c: PriceCounts): SourceScore {
  return build('PRICES', c.activeProducts, [
    { code: 'NO_PRICE', count: c.withoutPrice, weight: 55, detail: (p) => `${p}% of active products have no price`, examples: c.examples.withoutPrice },
    {
      code: 'PRICE_BELOW_COST',
      count: c.belowCost,
      weight: 45,
      detail: (p) => `${p}% of active products sell below their latest purchase price`,
      examples: c.examples.belowCost,
    },
  ]);
}
export function scoreSuppliers(c: SupplierCounts): SourceScore {
  return build('SUPPLIERS', c.active, [
    {
      code: 'NO_LEAD_TIME',
      count: c.missingLeadTime,
      weight: 100,
      detail: (p) => `${p}% of active suppliers have no lead time, so reorder dates fall back to a default of 7 days`,
      examples: c.examples.missingLeadTime,
    },
  ]);
}

export interface BranchStockQuality {
  branchId: string;
  branchName: string;
  products: number;
  /** Mean product score; null when there were no products with sales to score. */
  score: number | null;
  band: QualityBand | null;
  usable: number;
  poor: number;
  worst: { skuId: string; skuName: string; score: number; issues: string[] }[];
}
/** A branch's stock-history score is the mean of the scores of its best-selling products, with the weakest ones named so that someone can fix them. */
export function rollUpBranch(
  branchId: string,
  branchName: string,
  items: { skuId: string; skuName: string; score: number; usable: boolean; issues: string[] }[],
): BranchStockQuality {
  if (items.length === 0) return { branchId, branchName, products: 0, score: null, band: null, usable: 0, poor: 0, worst: [] };
  const score = Math.round(items.reduce((s, i) => s + i.score, 0) / items.length);
  return {
    branchId,
    branchName,
    products: items.length,
    score,
    band: bandOf(score),
    usable: items.filter((i) => i.usable).length,
    poor: items.filter((i) => bandOf(i.score) === 'POOR').length,
    worst: [...items]
      .sort((a, b) => a.score - b.score || a.skuName.localeCompare(b.skuName))
      .slice(0, 5)
      .map((i) => ({ skuId: i.skuId, skuName: i.skuName, score: i.score, issues: i.issues })),
  };
}
