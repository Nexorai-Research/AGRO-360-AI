// UC-379: turns the result of a governed M13 report into the facts a draft is written from. PURE: each builder reads only fields of the report it is given, so every figure in a draft is the
// report's own (the sentence templates are in modules/ai/src/domain/narrative.ts). Structural types, so the report functions' results can be passed as they are and unit tests can pass plain objects.
import type { ReportFacts } from '#ai';

const num = (v: string | number | null | undefined): number | null =>
  v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const share = (v: string | null | undefined): number | null => num(v);
const plain = (n: number): string => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const inr = (n: number): string => `₹${plain(n)}`;

interface Rows<R> {
  from: string;
  to: string;
  groupBy: string;
  rows: R[];
  truncated: boolean;
}
/** Which single row to keep when the question named a product or a customer (the report is then grouped by that and the row of that id is the answer). */
export interface Keep {
  id: string;
  /** what the row is called in the title */
  kind: 'product' | 'customer';
}
const mask = (label: string, key: string, maskCustomers: boolean, groupBy: string): string =>
  maskCustomers && groupBy === 'customer' ? (key === 'walk-in' || key === '-' ? 'Walk-in' : `Customer ${key.slice(-4).toUpperCase()}`) : label;

export interface SalesLike extends Rows<{ key: string; label: string; quantity: string; netSales: string; bills: number | null; sharePct: string | null }> {
  totals: { netSales: string; bills: number };
  previous: { changePct: string | null };
}
export function factsSales(r: SalesLike, keep?: Keep, maskCustomers = false): ReportFacts {
  if (keep) {
    const row = r.rows.find((x) => x.key === keep.id);
    const label = row ? mask(row.label, row.key, maskCustomers, r.groupBy) : null;
    return {
      title: label ? `Sales of ${label}` : `Sales of this ${keep.kind}`,
      from: r.from,
      to: r.to,
      groupBy: r.groupBy,
      totalLabel: 'net sales',
      total: row ? num(row.netSales) : 0,
      bills: row ? row.bills : 0,
      previousChangePct: null,
      rows: [],
      truncated: false,
      lines: row
        ? [{ text: `Quantity sold: ${plain(Number(row.quantity))}.`, figures: { quantity: Number(row.quantity) } }]
        : [{ text: 'There were no sales of it in this period.' }],
    };
  }
  return {
    title: 'Sales',
    from: r.from,
    to: r.to,
    groupBy: r.groupBy,
    totalLabel: 'net sales',
    total: num(r.totals.netSales),
    bills: r.totals.bills,
    previousChangePct: num(r.previous.changePct),
    rows: r.rows.map((x) => ({ label: mask(x.label, x.key, maskCustomers, r.groupBy), value: Number(x.netSales), sharePct: share(x.sharePct) })),
    truncated: r.truncated,
  };
}

export interface PurchasesLike extends Rows<{ key: string; label: string; value: string; sharePct: string | null }> {
  totals: { value: string; bills: number };
}
export function factsPurchases(r: PurchasesLike, keep?: Keep): ReportFacts {
  if (keep) {
    const row = r.rows.find((x) => x.key === keep.id);
    return {
      title: row ? `Purchases of ${row.label}` : 'Purchases of this product',
      from: r.from,
      to: r.to,
      groupBy: r.groupBy,
      totalLabel: 'purchases',
      total: row ? Number(row.value) : 0,
      bills: null,
      previousChangePct: null,
      rows: [],
      truncated: false,
      lines: row ? [] : [{ text: 'There were no purchases of it in this period.' }],
    };
  }
  return {
    title: 'Purchases',
    from: r.from,
    to: r.to,
    groupBy: r.groupBy,
    totalLabel: 'purchases',
    total: num(r.totals.value),
    bills: r.totals.bills,
    previousChangePct: null,
    rows: r.rows.map((x) => ({ label: x.label, value: Number(x.value), sharePct: share(x.sharePct) })),
    truncated: r.truncated,
  };
}

export interface ProfitLike extends Rows<{ key: string; label: string; netSales: string; cost: string; margin: string; marginPct: string | null }> {
  totals: { netSales: string; cost: string; margin: string; marginPct: string | null };
  leakage: { belowCost: unknown[]; heavyDiscount: unknown[]; returns: { returnedValue: string; marginLost: string } };
}
export function factsProfit(r: ProfitLike, keep?: Keep): ReportFacts {
  if (keep) {
    const row = r.rows.find((x) => x.key === keep.id);
    return {
      title: row ? `Profit on ${row.label}` : 'Profit on this product',
      from: r.from,
      to: r.to,
      groupBy: r.groupBy,
      totalLabel: 'margin',
      total: row ? Number(row.margin) : 0,
      bills: null,
      previousChangePct: null,
      rows: [],
      truncated: false,
      lines: row
        ? [
            {
              text: `Net sales ${inr(Number(row.netSales))} and cost ${inr(Number(row.cost))}${row.marginPct !== null ? `, a margin of ${row.marginPct}%` : ''}.`,
              figures: { netSales: Number(row.netSales), cost: Number(row.cost), marginPct: share(row.marginPct) },
            },
          ]
        : [{ text: 'There were no sales of it in this period.' }],
    };
  }
  const lines: NonNullable<ReportFacts['lines']>[number][] = [
    {
      text: `Net sales ${inr(Number(r.totals.netSales))} and cost ${inr(Number(r.totals.cost))}${r.totals.marginPct !== null ? `, a margin of ${r.totals.marginPct}%` : ''}.`,
      figures: { netSales: Number(r.totals.netSales), cost: Number(r.totals.cost), marginPct: share(r.totals.marginPct) },
    },
  ];
  if (r.leakage.belowCost.length > 0)
    lines.push({ text: `${r.leakage.belowCost.length} products were sold below cost.`, figures: { belowCostProducts: r.leakage.belowCost.length } });
  if (Number(r.leakage.returns.marginLost) !== 0)
    lines.push({
      text: `Sales returns took ${inr(Number(r.leakage.returns.marginLost))} of margin.`,
      figures: { returnsMarginLost: Number(r.leakage.returns.marginLost) },
    });
  return {
    title: 'Profitability',
    from: r.from,
    to: r.to,
    groupBy: r.groupBy,
    totalLabel: 'margin',
    total: num(r.totals.margin),
    bills: null,
    previousChangePct: null,
    rows: r.rows.map((x) => ({ label: x.label, value: Number(x.margin), sharePct: share(x.marginPct) })),
    truncated: r.truncated,
    pctLabel: 'margin',
    lines,
  };
}

export interface CollectionsLike extends Rows<{ key: string; label: string; due: string; collected: string; efficiencyPct: string | null }> {
  totals: { due: string; collected: string; efficiencyPct: string | null };
  ageing: { over90: string };
}
export function factsCollections(r: CollectionsLike, keep?: Keep, maskCustomers = false): ReportFacts {
  const row = keep ? r.rows.find((x) => x.key === keep.id) : undefined;
  if (keep) {
    return {
      title: row ? `Collections from ${mask(row.label, row.key, maskCustomers, r.groupBy)}` : 'Collections from this customer',
      from: r.from,
      to: r.to,
      groupBy: r.groupBy,
      totalLabel: 'collected',
      total: row ? Number(row.collected) : 0,
      bills: null,
      previousChangePct: null,
      rows: [],
      truncated: false,
      lines: row
        ? [
            {
              text: `That is ${row.efficiencyPct ?? 'n/a'}${row.efficiencyPct !== null ? '%' : ''} of the ${inr(Number(row.due))} due.`,
              figures: { due: Number(row.due), efficiencyPct: share(row.efficiencyPct) },
            },
          ]
        : [{ text: 'Nothing was due from or collected from them in this period.' }],
    };
  }
  return {
    title: 'Collections',
    from: r.from,
    to: r.to,
    groupBy: r.groupBy,
    totalLabel: 'collected',
    total: num(r.totals.collected),
    bills: null,
    previousChangePct: null,
    rows: r.rows.map((x) => ({ label: mask(x.label, x.key, maskCustomers, r.groupBy), value: Number(x.collected), sharePct: share(x.efficiencyPct) })),
    truncated: r.truncated,
    pctLabel: 'efficiency',
    lines: [
      {
        text: `Collection efficiency was ${r.totals.efficiencyPct ?? 'n/a'}${r.totals.efficiencyPct !== null ? '%' : ''} of the ${inr(Number(r.totals.due))} that was due.`,
        figures: { due: Number(r.totals.due), efficiencyPct: share(r.totals.efficiencyPct) },
      },
      { text: `Overdue by more than 90 days: ${inr(Number(r.ageing.over90))}.`, figures: { over90: Number(r.ageing.over90) } },
    ],
  };
}

// ---- stock reports ----------------------------------------------------------------------------------------------------------------------------------------------
export interface StockLike {
  asOn: string;
  groupBy: string;
  rows: { key: string; label: string; quantity: string; value: string | null }[];
  totals: { value: string | null };
}
export function factsStock(r: StockLike, keep?: string): ReportFacts {
  const rows = keep ? r.rows.filter((x) => x.key === keep) : r.rows;
  const known = r.totals.value !== null;
  if (known && !keep)
    return {
      title: 'Stock on hand',
      from: r.asOn,
      to: r.asOn,
      groupBy: r.groupBy,
      totalLabel: 'stock value',
      total: num(r.totals.value),
      bills: null,
      previousChangePct: null,
      rows: rows.map((x) => ({ label: x.label, value: Number(x.value), sharePct: null })),
      truncated: false,
    };
  const lines: NonNullable<ReportFacts['lines']>[number][] = [];
  if (!keep) lines.push({ text: `${rows.length} products have stock on hand.`, figures: { products: rows.length } });
  if (keep && rows.length === 0) lines.push({ text: 'There is no stock of this product on hand.' });
  rows.slice(0, 5).forEach((x, i) => {
    const q = Number(x.quantity);
    lines.push({
      text: `${x.label}: ${plain(q)} on hand${x.value !== null ? `, worth ${inr(Number(x.value))}` : ''}.`,
      figures: { [`row${i + 1}Quantity`]: q, ...(x.value !== null ? { [`row${i + 1}Value`]: Number(x.value) } : {}) },
    });
  });
  return {
    title: 'Stock on hand',
    from: r.asOn,
    to: r.asOn,
    groupBy: r.groupBy,
    totalLabel: '',
    total: null,
    bills: null,
    previousChangePct: null,
    rows: [],
    truncated: false,
    summaryOnly: true,
    lines,
  };
}

export interface ExpiryLike {
  asOn: string;
  withinDays: number;
  rows: { skuId: string; product: string; batchNo: string; expiry: string; daysLeft: number; quantity: string }[];
  buckets: {
    expired: { batches: number; value: string | null };
    within30: { batches: number; value: string | null };
    within60: { batches: number; value: string | null };
    within90: { batches: number; value: string | null };
  };
}
export function factsExpiry(r: ExpiryLike, keepSku?: string): ReportFacts {
  const lines: NonNullable<ReportFacts['lines']>[number][] = [];
  const base = {
    title: 'Stock close to expiry',
    from: r.asOn,
    to: r.asOn,
    groupBy: 'batch',
    totalLabel: '',
    total: null,
    bills: null,
    previousChangePct: null,
    rows: [],
    truncated: false,
    summaryOnly: true,
  } as const;
  if (keepSku) {
    const rows = r.rows.filter((x) => x.skuId === keepSku);
    if (rows.length === 0)
      lines.push({ text: `No batch of this product is expired or expires within ${r.withinDays} days.`, figures: { withinDays: r.withinDays } });
    rows.slice(0, 6).forEach((x, i) =>
      lines.push({
        text: `${x.product} batch ${x.batchNo} ${x.daysLeft < 0 ? `expired on ${x.expiry}` : `expires on ${x.expiry} (${x.daysLeft} days)`}, ${plain(Number(x.quantity))} units.`,
        figures: { [`batch${i + 1}Days`]: x.daysLeft, [`batch${i + 1}Quantity`]: Number(x.quantity) },
      }),
    );
    return { ...base, lines };
  }
  const b = r.buckets;
  const w = (label: string, x: { batches: number; value: string | null }, key: string): void => {
    lines.push({
      text: `${label}: ${x.batches} batches${x.value !== null ? `, worth ${inr(Number(x.value))}` : ''}.`,
      figures: { [`${key}Batches`]: x.batches, ...(x.value !== null ? { [`${key}Value`]: Number(x.value) } : {}) },
    });
  };
  w('Already expired', b.expired, 'expired');
  w('Expiring within 30 days', b.within30, 'within30');
  w('Expiring in 31 to 60 days', b.within60, 'within60');
  w('Expiring in 61 to 90 days', b.within90, 'within90');
  const first = r.rows.find((x) => x.daysLeft >= 0);
  if (first)
    lines.push({
      text: `The next to expire is ${first.product} batch ${first.batchNo} on ${first.expiry} (${first.daysLeft} days), ${plain(Number(first.quantity))} units.`,
      figures: { nextDays: first.daysLeft, nextQuantity: Number(first.quantity) },
    });
  return { ...base, lines };
}

export interface LowStockLike {
  asOn: string;
  rows: { key: string; label: string; quantity: string; reorderLevel: string; shortfall: string }[];
}
export function factsLowStock(r: LowStockLike, keep?: string): ReportFacts {
  const rows = keep ? r.rows.filter((x) => x.key === keep) : r.rows;
  const lines: NonNullable<ReportFacts['lines']>[number][] = [];
  lines.push(
    keep
      ? { text: rows.length ? 'This product is at or below its reorder level.' : 'This product is above its reorder level.' }
      : { text: `${rows.length} products are at or below their reorder level.`, figures: { products: rows.length } },
  );
  rows.slice(0, 5).forEach((x, i) =>
    lines.push({
      text: `${x.label}: ${plain(Number(x.quantity))} on hand against a reorder level of ${plain(Number(x.reorderLevel))}.`,
      figures: { [`row${i + 1}Quantity`]: Number(x.quantity), [`row${i + 1}Level`]: Number(x.reorderLevel) },
    }),
  );
  return {
    title: 'Products below reorder level',
    from: r.asOn,
    to: r.asOn,
    groupBy: 'product',
    totalLabel: '',
    total: null,
    bills: null,
    previousChangePct: null,
    rows: [],
    truncated: false,
    summaryOnly: true,
    lines,
  };
}

export interface SlowLike {
  asOn: string;
  noSaleDays: number;
  rows: { key: string; label: string; quantity: string; value: string | null; lastSale: string | null }[];
}
export function factsSlow(r: SlowLike, keep?: string): ReportFacts {
  const rows = keep ? r.rows.filter((x) => x.key === keep) : r.rows;
  const lines: NonNullable<ReportFacts['lines']>[number][] = [];
  lines.push(
    keep
      ? {
          text: rows.length ? `This product has not sold in ${r.noSaleDays} days.` : `This product has sold in the last ${r.noSaleDays} days, or has no stock.`,
          figures: { noSaleDays: r.noSaleDays },
        }
      : { text: `${rows.length} products with stock have not sold in ${r.noSaleDays} days.`, figures: { products: rows.length, noSaleDays: r.noSaleDays } },
  );
  rows.slice(0, 5).forEach((x, i) =>
    lines.push({
      text: `${x.label}: ${plain(Number(x.quantity))} units${x.value !== null ? `, worth ${inr(Number(x.value))}` : ''}${x.lastSale ? `, last sold on ${x.lastSale}` : ', never sold'}.`,
      figures: { [`row${i + 1}Quantity`]: Number(x.quantity), ...(x.value !== null ? { [`row${i + 1}Value`]: Number(x.value) } : {}) },
    }),
  );
  return {
    title: 'Slow-moving stock',
    from: r.asOn,
    to: r.asOn,
    groupBy: 'product',
    totalLabel: '',
    total: null,
    bills: null,
    previousChangePct: null,
    rows: [],
    truncated: false,
    summaryOnly: true,
    lines,
  };
}

// ---- dashboard, tax, branch comparison -----------------------------------------------------------------------------------------------------------------------
export interface DashboardLike {
  from: string;
  to: string;
  tiles: { id: string; label: string; state: string; value: string | null; unit: 'money' | 'count' | 'percent'; changePct: string | null }[];
  topProducts: { label: string; netSales: string }[];
}
export function factsDashboard(r: DashboardLike): ReportFacts {
  const lines: NonNullable<ReportFacts['lines']>[number][] = [];
  for (const t of r.tiles) {
    if (t.value === null || t.state === 'INSUFFICIENT_DATA') {
      lines.push({ text: `${t.label}: not available.` });
      continue;
    }
    const v = Number(t.value);
    const shown = t.unit === 'money' ? inr(v) : t.unit === 'percent' ? `${plain(v)}%` : plain(v);
    const ch = t.changePct !== null ? ` (${Number(t.changePct) >= 0 ? 'up' : 'down'} ${Math.abs(Number(t.changePct))}% on the period before)` : '';
    lines.push({ text: `${t.label}: ${shown}${ch}.`, figures: { [t.id]: v, ...(t.changePct !== null ? { [`${t.id}ChangePct`]: Number(t.changePct) } : {}) } });
  }
  const top = r.topProducts[0];
  if (top) lines.push({ text: `The best-selling product was ${top.label} (${inr(Number(top.netSales))}).`, figures: { topProduct: Number(top.netSales) } });
  return {
    title: 'Business dashboard',
    from: r.from,
    to: r.to,
    groupBy: 'tile',
    totalLabel: '',
    total: null,
    bills: null,
    previousChangePct: null,
    rows: [],
    truncated: false,
    summaryOnly: true,
    lines,
  };
}

export interface TaxLike {
  from: string;
  to: string;
  totals: { outputTaxable: string; outputTax: string; inputTax: string; netPayable: string };
}
export function factsTax(r: TaxLike): ReportFacts {
  const t = r.totals;
  return {
    title: 'Tax summary',
    from: r.from,
    to: r.to,
    groupBy: 'rate',
    totalLabel: 'tax on sales',
    total: Number(t.outputTax),
    bills: null,
    previousChangePct: null,
    rows: [],
    truncated: false,
    lines: [
      {
        text: `Tax paid on purchases was ${inr(Number(t.inputTax))}, so the indicative net payable is ${inr(Number(t.netPayable))}. Blocked credit and returns are not taken into account.`,
        figures: { inputTax: Number(t.inputTax), netPayable: Number(t.netPayable) },
      },
    ],
  };
}

export interface BranchesLike {
  from: string;
  to: string;
  rows: { branch: string; netSales: string }[];
  totals: { netSales: string };
}
export function factsBranches(r: BranchesLike): ReportFacts {
  return {
    title: 'Branch comparison',
    from: r.from,
    to: r.to,
    groupBy: 'branch',
    totalLabel: 'net sales',
    total: num(r.totals.netSales),
    bills: null,
    previousChangePct: null,
    rows: r.rows.map((x) => ({ label: x.branch, value: Number(x.netSales), sharePct: null })),
    truncated: false,
  };
}
