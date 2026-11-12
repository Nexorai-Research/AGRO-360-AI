// Monthly strategy, quarterly growth roadmap and the shop operations health score (UC-268; sources SRC-120, SRC-250, SRC-259). Pure.
// THE METHOD (version below) is a fixed set of rules over the numbers a person's own reports give: growth, margin, stock, collections. No model writes a finding or a target; every target
// is a formula shown next to it. The output is always a DRAFT: the owner edits and approves it (or rejects it) and the approval is bound to the exact content reviewed.
export const STRATEGY_METHOD = {
  version: 'strategy-rules-1',
  /** Sales growth (percent) at or above which the period counts as growing, and at or below the negative of which as falling. */
  growthPct: 5,
  /** A target never plans for more growth than this many percent, however fast the last period grew. */
  growthCapPct: 10,
  /** Margin points lost against the earlier period that make margin an action item. */
  marginDropPoints: 1,
  /** Number of products below reorder level from which stock is an action item (below it: watch). */
  lowStockActAt: 10,
  /** Share (percent of stock value) of slow-moving stock and of stock expired or expiring within 30 days that are action items. */
  slowSharePct: 20,
  expirySharePct: 5,
  /** Collection efficiency (percent) below which collections are an action item, and the level below which they are watched. This 80 is a default for the owner to confirm or change. */
  collectionsActPct: 60,
  collectionsGoodPct: 80,
} as const;

export interface StrategyInput {
  kind: 'MONTHLY' | 'QUARTERLY';
  periodLabel: string;
  asOf: string;
  /** Net sales of the last full month (quarter) and of the one before it. null = could not be read. */
  salesCurrent: number | null;
  salesPrevious: number | null;
  marginPctCurrent: number | null;
  marginPctPrevious: number | null;
  lowStockProducts: number | null;
  stockValue: number | null;
  slowStockValue: number | null;
  /** Value of stock that is expired or expires within 30 days. */
  expiringValue: number | null;
  collectionEfficiencyPct: number | null;
  overdueTotal: number | null;
}
export type StrategyStatus = 'GOOD' | 'WATCH' | 'ACT';
export interface StrategyFinding {
  area: 'GROWTH' | 'MARGIN' | 'STOCK' | 'COLLECTIONS';
  status: StrategyStatus;
  finding: string;
  action: string;
  /** The numbers the finding rests on, so the owner can check it. */
  basis: Record<string, number | string | null>;
}
export interface StrategyTarget {
  name: string;
  value: number;
  unit: 'rupees' | 'percent';
  /** The rule that produced the number, in words and with the inputs. */
  formula: string;
}
export interface StrategyDraft {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  kind: StrategyInput['kind'];
  periodLabel: string;
  asOf: string;
  methodVersion: string;
  status: 'DRAFT';
  notice: string;
  findings: StrategyFinding[];
  targets: StrategyTarget[];
  /** QUARTERLY only: the focus areas in order, and the sales target of each of the three months. */
  roadmap: { focus: { area: StrategyFinding['area']; why: string }[]; milestones: { month: number; salesTarget: number }[] } | null;
  /** Parts that could not be read (no permission or no data); their rules were skipped, not guessed. */
  notAvailable: string[];
}
const r1 = (n: number): number => Math.round(n * 10) / 10;
const inr = (n: number): string => `₹${Math.round(n).toLocaleString('en-IN')}`;
const M = STRATEGY_METHOD;

export function buildStrategy(i: StrategyInput): StrategyDraft {
  const unit = i.kind === 'MONTHLY' ? 'month' : 'quarter';
  const findings: StrategyFinding[] = [];
  const targets: StrategyTarget[] = [];
  const notAvailable: string[] = [];
  const out = (state: StrategyDraft['state'], reason: string | null, roadmap: StrategyDraft['roadmap'] = null): StrategyDraft => ({
    state,
    reason,
    kind: i.kind,
    periodLabel: i.periodLabel,
    asOf: i.asOf,
    methodVersion: M.version,
    status: 'DRAFT',
    notice: `DRAFT by rules ${M.version} over your own report figures. It is advice for the owner to edit and approve; no target is set and nothing is changed until then.`,
    findings,
    targets,
    roadmap,
    notAvailable,
  });
  if (i.salesCurrent === null && i.lowStockProducts === null && i.collectionEfficiencyPct === null)
    return out('INSUFFICIENT_DATA', 'none of sales, stock or collections could be read for this person, so there is nothing to base a strategy on');

  // growth
  if (i.salesCurrent === null) notAvailable.push('sales (needs reports.sales)');
  else if (i.salesPrevious === null || i.salesPrevious <= 0) {
    findings.push({
      area: 'GROWTH',
      status: 'WATCH',
      finding: `Sales were ${inr(i.salesCurrent)} in the last ${unit}; the ${unit} before had no sales to compare with.`,
      action: 'No growth rule can be applied yet; set the target by hand.',
      basis: { current: i.salesCurrent, previous: i.salesPrevious },
    });
  } else {
    const growth = r1(((i.salesCurrent - i.salesPrevious) / i.salesPrevious) * 100);
    const status: StrategyStatus = growth >= M.growthPct ? 'GOOD' : growth <= -M.growthPct ? 'ACT' : 'WATCH';
    findings.push({
      area: 'GROWTH',
      status,
      finding: `Sales were ${inr(i.salesCurrent)} in the last ${unit}, ${growth >= 0 ? 'up' : 'down'} ${Math.abs(growth)}% on the ${unit} before (${inr(i.salesPrevious)}).`,
      action:
        status === 'GOOD'
          ? 'Keep what is working: protect stock of the fast-moving products.'
          : status === 'ACT'
            ? 'Find out what fell: look at sales by product and by customer for the two periods and talk to the counter staff.'
            : `Growth is within ${M.growthPct}% either way: look for one product line or village to push.`,
      basis: { current: i.salesCurrent, previous: i.salesPrevious, growthPct: growth },
    });
    const step = growth > 0 ? Math.min(growth, M.growthCapPct) / 2 : 0;
    targets.push({
      name: `Sales target for the next ${unit}`,
      value: Math.round(i.salesCurrent * (1 + step / 100)),
      unit: 'rupees',
      formula: `last ${unit}'s sales ${inr(i.salesCurrent)} plus half of the growth (${growth > 0 ? Math.min(growth, M.growthCapPct) : 0}%, at most ${M.growthCapPct}%) = ${step}%; no growth is planned for when sales fell or stood still`,
    });
  }

  // margin
  if (i.marginPctCurrent === null) notAvailable.push('margin (needs reports.financial)');
  else if (i.marginPctPrevious === null) {
    findings.push({
      area: 'MARGIN',
      status: 'WATCH',
      finding: `Margin was ${i.marginPctCurrent}% in the last ${unit}; there is no earlier margin to compare with.`,
      action: 'Hold this level as the floor.',
      basis: { current: i.marginPctCurrent, previous: null },
    });
    targets.push({
      name: 'Margin floor',
      value: i.marginPctCurrent,
      unit: 'percent',
      formula: `the margin of the last ${unit} (${i.marginPctCurrent}%) is not to fall below`,
    });
  } else {
    const delta = r1(i.marginPctCurrent - i.marginPctPrevious);
    const status: StrategyStatus = delta <= -M.marginDropPoints ? 'ACT' : 'GOOD';
    findings.push({
      area: 'MARGIN',
      status,
      finding: `Margin was ${i.marginPctCurrent}% against ${i.marginPctPrevious}% the ${unit} before (${delta >= 0 ? '+' : ''}${delta} points).`,
      action:
        status === 'ACT'
          ? 'Check discounts and the cost of the latest purchases; see the profitability report for products sold below cost.'
          : 'Hold this level as the floor.',
      basis: { current: i.marginPctCurrent, previous: i.marginPctPrevious, deltaPoints: delta },
    });
    targets.push({
      name: 'Margin floor',
      value: Math.max(i.marginPctCurrent, i.marginPctPrevious),
      unit: 'percent',
      formula: `the better of the last two ${unit}s' margins (${i.marginPctCurrent}% and ${i.marginPctPrevious}%) is not to be fallen below`,
    });
  }

  // stock
  if (i.lowStockProducts === null) notAvailable.push('stock (needs inventory.view)');
  else {
    const slowShare = i.slowStockValue !== null && i.stockValue !== null && i.stockValue > 0 ? r1((i.slowStockValue / i.stockValue) * 100) : null;
    const expShare = i.expiringValue !== null && i.stockValue !== null && i.stockValue > 0 ? r1((i.expiringValue / i.stockValue) * 100) : null;
    const act =
      i.lowStockProducts >= M.lowStockActAt || (slowShare !== null && slowShare >= M.slowSharePct) || (expShare !== null && expShare >= M.expirySharePct);
    const watch = i.lowStockProducts > 0 || (slowShare !== null && slowShare > 0) || (expShare !== null && expShare > 0);
    const parts = [`${i.lowStockProducts} products are at or below their reorder level`];
    if (slowShare !== null) parts.push(`${slowShare}% of stock value has not sold recently`);
    if (expShare !== null) parts.push(`${expShare}% is expired or expires within 30 days`);
    findings.push({
      area: 'STOCK',
      status: act ? 'ACT' : watch ? 'WATCH' : 'GOOD',
      finding: parts.join('; ') + '.',
      action: act
        ? 'Reorder the products below their level, and clear slow or near-expiry stock with a price or a transfer to a branch that sells it.'
        : watch
          ? 'Review the low-stock list this week.'
          : 'Stock is healthy; keep the reorder levels current.',
      basis: { lowStockProducts: i.lowStockProducts, slowSharePct: slowShare, expirySharePct: expShare },
    });
    if (slowShare === null && i.slowStockValue === null) notAvailable.push('stock value shares (need inventory value access)');
  }

  // collections
  if (i.collectionEfficiencyPct === null) notAvailable.push('collections (needs reports.receivables)');
  else {
    const e = i.collectionEfficiencyPct;
    const status: StrategyStatus = e < M.collectionsActPct ? 'ACT' : e < M.collectionsGoodPct ? 'WATCH' : 'GOOD';
    findings.push({
      area: 'COLLECTIONS',
      status,
      finding: `Collection efficiency was ${e}%${i.overdueTotal !== null ? `, with ${inr(i.overdueTotal)} overdue` : ''}.`,
      action:
        status === 'GOOD'
          ? 'Keep following up on the oldest dues first.'
          : 'Work the collection priority list: oldest and largest dues first, and hold fresh credit for customers who are overdue.',
      basis: { efficiencyPct: e, overdue: i.overdueTotal },
    });
    targets.push({
      name: 'Collection efficiency target',
      value: Math.max(e, M.collectionsGoodPct),
      unit: 'percent',
      formula: `at least ${M.collectionsGoodPct}% (the default good level, for the owner to confirm); if the last ${unit} was already higher (${e}%), hold that`,
    });
  }

  let roadmap: StrategyDraft['roadmap'] = null;
  if (i.kind === 'QUARTERLY') {
    const order: StrategyFinding['area'][] = ['GROWTH', 'MARGIN', 'COLLECTIONS', 'STOCK'];
    const rank: Record<StrategyStatus, number> = { ACT: 0, WATCH: 1, GOOD: 2 };
    const focus = findings
      .filter((f) => f.status !== 'GOOD')
      .sort((a, b) => rank[a.status] - rank[b.status] || order.indexOf(a.area) - order.indexOf(b.area))
      .slice(0, 4)
      .map((f) => ({ area: f.area, why: f.finding }));
    const st = targets.find((t) => t.name.startsWith('Sales target'));
    const milestones: { month: number; salesTarget: number }[] = [];
    if (st) {
      const third = Math.floor(st.value / 3);
      for (let m = 1; m <= 3; m++) milestones.push({ month: m, salesTarget: m === 3 ? st.value - 2 * third : third });
    }
    roadmap = { focus, milestones };
  }
  return out('OK', null, roadmap);
}

// ---- shop operations health score (SRC-259) -------------------------------------------------------------------------------------------------------------------
export interface OpsHealthInput {
  /** Products looked at, and how many of them may run out before a new order could arrive. */
  products: number | null;
  stockoutRisk: number | null;
  /** Batches holding stock, and how many of them are expired or expire within 30 days. */
  batches: number | null;
  expiredOrSoon: number | null;
  collectionEfficiencyPct: number | null;
  /** Pooled forecast error (WAPE) of the latest snapshot, 0 = perfect. */
  forecastWape: number | null;
  /** Average data-quality score (0-100) of the products looked at. */
  dataQualityAvg: number | null;
  openHigh: number;
  openMedium: number;
}
export interface OpsHealthComponent {
  key: 'STOCK_AVAILABILITY' | 'EXPIRY_EXPOSURE' | 'COLLECTIONS' | 'FORECAST_ACCURACY' | 'DATA_QUALITY' | 'OPEN_RISKS';
  label: string;
  max: number;
  points: number | null;
  available: boolean;
  explanation: string;
}
export interface OpsHealth {
  /** 0-100. The points earned over the points that could be measured, so a part that could not be read does not count as a failure or a success. */
  score: number | null;
  band: 'HEALTHY' | 'WATCH' | 'AT_RISK' | null;
  earned: number;
  measuredMax: number;
  complete: boolean;
  components: OpsHealthComponent[];
  methodVersion: string;
}
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const r2 = (n: number): number => Math.round(n * 100) / 100;
export function healthScore(i: OpsHealthInput): OpsHealth {
  const comp = (key: OpsHealthComponent['key'], label: string, max: number, points: number | null, explanation: string): OpsHealthComponent => ({
    key,
    label,
    max,
    points: points === null ? null : r2(points),
    available: points !== null,
    explanation,
  });
  const c: OpsHealthComponent[] = [];
  c.push(
    i.products !== null && i.products > 0 && i.stockoutRisk !== null
      ? comp(
          'STOCK_AVAILABILITY',
          'Stock availability',
          20,
          20 * (1 - clamp01(i.stockoutRisk / i.products)),
          `${i.stockoutRisk} of ${i.products} products may run out before a new order arrives; 20 points minus that share`,
        )
      : comp('STOCK_AVAILABILITY', 'Stock availability', 20, null, 'no product sales history could be read'),
  );
  c.push(
    i.batches !== null && i.batches > 0 && i.expiredOrSoon !== null
      ? comp(
          'EXPIRY_EXPOSURE',
          'Expiry exposure',
          15,
          15 * (1 - clamp01(i.expiredOrSoon / i.batches)),
          `${i.expiredOrSoon} of ${i.batches} batches in stock are expired or expire within 30 days; 15 points minus that share`,
        )
      : comp('EXPIRY_EXPOSURE', 'Expiry exposure', 15, null, 'no batches in stock could be read'),
  );
  c.push(
    i.collectionEfficiencyPct !== null
      ? comp(
          'COLLECTIONS',
          'Collections',
          20,
          20 * clamp01(i.collectionEfficiencyPct / 100),
          `collection efficiency ${i.collectionEfficiencyPct}%; 20 points times that share`,
        )
      : comp('COLLECTIONS', 'Collections', 20, null, 'collections could not be read (needs reports.receivables)'),
  );
  c.push(
    i.forecastWape !== null
      ? comp(
          'FORECAST_ACCURACY',
          'Forecast accuracy',
          15,
          15 * (1 - clamp01(i.forecastWape)),
          `forecast error ${r2(i.forecastWape * 100)}% (lower is better); 15 points minus that share`,
        )
      : comp('FORECAST_ACCURACY', 'Forecast accuracy', 15, null, 'no forecast accuracy has been measured yet'),
  );
  c.push(
    i.dataQualityAvg !== null
      ? comp(
          'DATA_QUALITY',
          'Data quality',
          15,
          15 * clamp01(i.dataQualityAvg / 100),
          `average data-quality score ${r2(i.dataQualityAvg)} of 100; 15 points times that share`,
        )
      : comp('DATA_QUALITY', 'Data quality', 15, null, 'no product data could be scored'),
  );
  c.push(
    comp(
      'OPEN_RISKS',
      'Open risks',
      15,
      Math.max(0, 15 - 3 * i.openHigh - i.openMedium),
      `${i.openHigh} urgent and ${i.openMedium} to-watch cases are open; 15 points minus 3 per urgent and 1 per to-watch case`,
    ),
  );
  const measured = c.filter((x) => x.available);
  const earned = r2(measured.reduce((s, x) => s + (x.points as number), 0));
  const measuredMax = measured.reduce((s, x) => s + x.max, 0);
  const score = measuredMax === 0 ? null : Math.round((earned / measuredMax) * 100);
  return {
    score,
    band: score === null ? null : score >= 75 ? 'HEALTHY' : score >= 50 ? 'WATCH' : 'AT_RISK',
    earned,
    measuredMax,
    complete: measured.length === c.length,
    components: c,
    methodVersion: 'health-rules-1',
  };
}
