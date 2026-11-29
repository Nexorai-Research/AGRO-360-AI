// M13 metric registry (D2906 section 3-4). One governed definition for every number shown to a user, so dashboards, reports, exports and AI use the same figure.
// The formulas are the INITIAL catalogue from D2906 and still need Finance sign-off (D2906-OD-01): `signedOff` is false for all of them on purpose.
export interface MetricDefinition {
  id: string;
  name: string;
  definition: string;
  formula: string;
  grain: string;
  source: string;
  filters: string;
  timeBasis: string;
  dimensions: readonly string[];
  /** Permission code that gates the metric (a margin or cost figure needs `reports.financial`; see M13-OD-03). */
  permission: string;
  owner: string;
  version: number;
  reconcilesTo: string;
  limitations: string;
  signedOff: boolean;
}

type Seed = Omit<MetricDefinition, 'owner' | 'version' | 'signedOff'>;
const seed = (m: Seed): MetricDefinition => ({ ...m, owner: 'Finance owner', version: 1, signedOff: false });

const COMMON_DIMS = ['day', 'month', 'financial_year', 'branch'] as const;

export const METRICS: readonly MetricDefinition[] = [
  seed({
    id: 'net_sales',
    name: 'Net sales',
    definition: 'Taxable value of finalized invoices minus returns and credit notes.',
    formula: 'sum(finalized invoice taxable value) - sum(sales return taxable value)',
    grain: 'invoice line',
    source: 'sales.invoice_line, sales.sales_return',
    filters: 'Excludes cancelled invoices.',
    timeBasis: 'invoice date (return date for returns)',
    dimensions: [...COMMON_DIMS, 'product', 'category', 'brand', 'customer', 'village', 'cashier', 'payment_mode'],
    permission: 'reports.sales',
    reconcilesTo: 'Sales and sales-return ledger accounts',
    limitations: 'Tax-inclusive prices are converted to taxable value by the M11 engine; rounding follows the invoice.',
  }),
  seed({
    id: 'gross_margin',
    name: 'Gross margin',
    definition: 'Net sales minus the cost of goods issued.',
    formula: 'net_sales - sum(invoice line cost at issue)',
    grain: 'invoice line',
    source: 'sales.invoice_line (cost stamped at issue), inventory.stock_movement',
    filters: 'Excludes cancelled invoices.',
    timeBasis: 'invoice date',
    dimensions: [...COMMON_DIMS, 'product', 'category', 'brand', 'batch'],
    permission: 'reports.financial',
    reconcilesTo: 'Sales minus COGS accounts',
    limitations: 'Weighted-average cost only; FIFO layers are not built (M05).',
  }),
  seed({
    id: 'units_sold',
    name: 'Units sold',
    definition: 'Base-unit quantity issued on sales, net of returns.',
    formula: 'sum(SALE_ISSUE qty in base unit) - sum(returned qty)',
    grain: 'stock movement',
    source: 'inventory.stock_movement',
    filters: 'Movement type SALE_ISSUE and its return reversals.',
    timeBasis: 'movement business date',
    dimensions: [...COMMON_DIMS, 'warehouse', 'product', 'category', 'brand'],
    permission: 'reports.sales',
    reconcilesTo: 'Stock ledger',
    limitations: 'Different units of measure are compared only after conversion to the base unit.',
  }),
  seed({
    id: 'stock_value',
    name: 'Stock value',
    definition: 'Quantity on hand multiplied by average cost at a date.',
    formula: 'sum(qty x weighted average cost) as on date',
    grain: 'product x warehouse',
    source: 'inventory valuation',
    filters: 'Zero-quantity rows are left out.',
    timeBasis: 'as-on date',
    dimensions: ['day', 'branch', 'warehouse', 'product', 'category', 'brand', 'batch'],
    permission: 'reports.financial',
    reconcilesTo: 'Inventory control account',
    limitations: 'Cost is permission-gated; the figure is hidden from users without it.',
  }),
  seed({
    id: 'low_stock_count',
    name: 'Low-stock count',
    definition: 'Number of products whose available quantity is at or below the reorder level.',
    formula: 'count(sku where available <= reorder level)',
    grain: 'product x branch',
    source: 'inventory balance and reorder rules',
    filters: 'Active products with a reorder rule.',
    timeBasis: 'now',
    dimensions: ['branch', 'warehouse', 'category'],
    permission: 'reports.sales',
    reconcilesTo: 'Low-stock alert list',
    limitations: 'Products without a reorder rule are not counted.',
  }),
  seed({
    id: 'expiry_exposure',
    name: 'Expiry exposure',
    definition: 'Value of stock that expires within 30, 60 or 90 days.',
    formula: 'sum(batch qty x cost) where expiry <= today + N days',
    grain: 'batch',
    source: 'inventory batch, balance and cost',
    filters: 'Positive balance, not already expired for the 30/60/90 buckets.',
    timeBasis: 'now',
    dimensions: ['branch', 'warehouse', 'product', 'category', 'brand', 'bucket'],
    permission: 'reports.financial',
    reconcilesTo: 'Stock value',
    limitations: 'Already-expired stock is reported separately.',
  }),
  seed({
    id: 'receivables_outstanding',
    name: 'Receivables outstanding',
    definition: 'Open customer invoice balances, with ageing buckets.',
    formula: 'sum(receivable - settlements) as on date, bucketed by days past due',
    grain: 'receivable item',
    source: 'credit.receivable, credit.receivable_entry',
    filters: 'Items up to the as-on date; settlements up to the as-on date.',
    timeBasis: 'as-on date',
    dimensions: ['day', 'branch', 'customer', 'village', 'bucket'],
    permission: 'reports.receivables',
    reconcilesTo: 'Receivable control account',
    limitations: 'On-account receipts are shown separately from item balances.',
  }),
  seed({
    id: 'collection_efficiency',
    name: 'Collection efficiency',
    definition: 'Share of what was due that was actually collected in the period.',
    formula: 'collected / due in period',
    grain: 'period x branch',
    source: 'credit receipts and receivables',
    filters: 'Receipts allocated to items due in the period.',
    timeBasis: 'receipt date',
    dimensions: ['month', 'branch', 'field_officer', 'village'],
    permission: 'reports.receivables',
    reconcilesTo: 'Receivables movement',
    limitations: 'The M09 task-outcome rate (resolution rate) is a different measure and is labelled as such.',
  }),
  seed({
    id: 'purchases',
    name: 'Purchases',
    definition: 'Value of purchase bills that passed the three-way match.',
    formula: 'sum(matched bill value)',
    grain: 'bill',
    source: 'procurement bills',
    filters: 'Matched or approved variance bills only.',
    timeBasis: 'bill date',
    dimensions: [...COMMON_DIMS, 'supplier', 'brand', 'product'],
    permission: 'reports.purchase',
    reconcilesTo: 'Purchases / payables accounts',
    limitations: 'Goods received but not billed (GRNI) is a separate report.',
  }),
  seed({
    id: 'cash_position',
    name: 'Cash position',
    definition: 'Cash and bank balances.',
    formula: 'sum(balance of cash and bank accounts)',
    grain: 'account',
    source: 'finance journals',
    filters: 'Posted journals up to the date.',
    timeBasis: 'posting date',
    dimensions: ['day', 'branch', 'account'],
    permission: 'reports.financial',
    reconcilesTo: 'Cash and bank accounts',
    limitations: 'Bank statement differences are handled by reconciliation (M10).',
  }),
  seed({
    id: 'discount_rate',
    name: 'Discount percent',
    definition: 'Discount given as a share of gross sales; override rate is overrides over invoices.',
    formula: 'discount / gross sales; overrides / invoices',
    grain: 'invoice line',
    source: 'sales.invoice_line, audit',
    filters: 'Excludes cancelled invoices.',
    timeBasis: 'invoice date',
    dimensions: [...COMMON_DIMS, 'cashier', 'product'],
    permission: 'reports.sales',
    reconcilesTo: 'Discount ledger account',
    limitations: 'Override counts need the audit feed (M02).',
  }),
  seed({
    id: 'return_rate',
    name: 'Return rate',
    definition: 'Value returned as a share of value sold.',
    formula: 'returned value / sold value',
    grain: 'invoice',
    source: 'sales.sales_return, sales.invoice',
    filters: 'Excludes cancelled invoices.',
    timeBasis: 'return date over sale date in the same period',
    dimensions: [...COMMON_DIMS, 'product', 'customer'],
    permission: 'reports.sales',
    reconcilesTo: 'Sales-return account',
    limitations: 'A return in a later period than its sale is counted in the later period.',
  }),
  seed({
    id: 'product_profitability',
    name: 'Product profitability',
    definition: 'Gross margin by product, brand or batch.',
    formula: 'gross_margin grouped by product / brand / batch',
    grain: 'invoice line',
    source: 'sales.invoice_line and cost layers',
    filters: 'Excludes cancelled invoices.',
    timeBasis: 'invoice date',
    dimensions: ['month', 'branch', 'product', 'category', 'brand', 'batch'],
    permission: 'reports.financial',
    reconcilesTo: 'Total gross margin',
    limitations: 'Batch-level margin needs the batch on the invoice line (M07).',
  }),
];

export function metricById(id: string): MetricDefinition | null {
  return METRICS.find((m) => m.id === id) ?? null;
}
/** Metrics a person may see: those whose permission they hold. Cost and margin never leak to a user without `reports.financial` (D2906 section 6). */
export function visibleMetrics(permissions: readonly string[]): MetricDefinition[] {
  const has = new Set(permissions);
  return METRICS.filter((m) => has.has(m.permission));
}

/** Bills per shift hour, or null when the shift time is too short to say anything (a few minutes of shift against a day of bills gave 21,600 an hour). */
export const MIN_SHIFT_HOURS_FOR_RATE = 1;
export function billsPerHour(bills: number, shiftHours: number): string | null {
  return shiftHours >= MIN_SHIFT_HOURS_FOR_RATE ? (bills / shiftHours).toFixed(2) : null;
}
