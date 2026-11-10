// M13 Reports & Analytics screen: dashboards (owner, branch), sales / purchase / inventory / profitability / collection / tax / loss / customer / staff / branch reports, seasonal comparison,
// saved custom reports and the audit trail report. Every report is one GET with filters; the server decides what this person may see (margin, named customers, branches), this file only draws
// what it is given. CSV download uses the same query with format=csv. Bars are <progress> elements (no inline styles, the page runs under a strict style policy).
import { api, apiBlob, apiText, qs } from '../api.js';
import { action, confirmDialog, downloadBlob, formDialog, h, table, toast } from '../ui.js';
import { facts, localDay, money, modal, plain, put, saveText, textOrNull } from './compliance-ui.js';
import { tabbed } from './crm-admin.js';
import { branchOptions } from './hr-ui.js';

const BOM = String.fromCharCode(0xfeff); // written as a code so no invisible character sits in the source
const dash = (v) => (v === null || v === undefined || v === '' ? '-' : v);
const m = (v) => (v === null || v === undefined || v === '' ? '-' : money(v));
const pc = (v) => (v === null || v === undefined || v === '' ? '-' : `${v}%`);
const n = (v) => (v === null || v === undefined || v === '' ? '-' : String(v));
const monthStart = () => `${localDay().slice(0, 7)}-01`;
const col = (title, fn) => ({ title, render: fn });
const money$ = (title, key) => col(title, (r) => h('span', { class: 'num' }, m(r[key])));
const text$ = (title, key) => col(title, (r) => dash(r[key]));
const pct$ = (title, key) => col(title, (r) => pc(r[key]));

/** Horizontal bars for the biggest rows. */
function bars(rows, label, value) {
  const vals = rows.map((r) => Math.max(0, Number(value(r)) || 0));
  const top = Math.max(...vals, 0);
  if (!rows.length || top === 0) return null;
  return h(
    'div',
    { class: 'bars', role: 'img', 'aria-label': 'Chart of the biggest rows' },
    ...rows
      .slice(0, 10)
      .map((r, i) =>
        h(
          'div',
          { class: 'bar-row' },
          h('span', { class: 'bar-label' }, String(label(r))),
          h('progress', { max: 100, value: Math.round((vals[i] / top) * 100) }),
          h('span', { class: 'bar-val num' }, m(value(r))),
        ),
      ),
  );
}
const notes = (list) => (list?.length ? h('ul', { class: 'muted' }, ...list.map((x) => h('li', {}, x))) : null);

/**
 * A report tab. cfg: path, csv (file name), groups (group-by options), range (default true), branch (default true), extra() (more query values), render(data) (the content).
 */
function reportTab(cfg) {
  return async () => {
    const branches = cfg.branch === false ? null : await branchOptions(true);
    const from = h('input', { type: 'date', value: cfg.from ?? monthStart(), 'aria-label': 'From' });
    const to = h('input', { type: 'date', value: localDay(), 'aria-label': 'To' });
    const branch = branches ? h('select', { 'aria-label': 'Branch' }, ...branches.map((o) => h('option', { value: o.value }, o.label))) : null;
    const group = cfg.groups
      ? h(
          'select',
          { 'aria-label': 'Group by' },
          ...cfg.groups.map((o) => h('option', { value: o.value, selected: o.value === cfg.groups[0].value || null }, o.label)),
        )
      : null;
    const body = h('div');
    const query = () => ({
      ...(cfg.range === false ? {} : { from: from.value, to: to.value }),
      branchId: branch?.value,
      [cfg.groupParam ?? 'groupBy']: group?.value,
      ...(cfg.extra?.() ?? {}),
    });
    const load = async () => {
      put(body, h('p', { class: 'muted' }, 'Loading...'));
      try {
        put(body, cfg.render(await api('GET', `${cfg.path}${qs(query())}`)));
      } catch (e) {
        put(body, h('p', { class: 'form-error' }, e.message));
      }
    };
    const csv = async () => {
      try {
        const text = await apiText(`${cfg.path}${qs({ ...query(), format: 'csv' })}`);
        saveText(`${cfg.csv}.csv`, 'text/csv;charset=utf-8', text.startsWith(BOM) ? text : `${BOM}${text}`);
      } catch (e) {
        toast(e.message, 'bad');
      }
    };
    const xlsx = async () => {
      try {
        downloadBlob(`${cfg.csv}.xlsx`, await apiBlob(`${cfg.path}${qs({ ...query(), format: 'xlsx' })}`));
      } catch (e) {
        toast(e.message, 'bad');
      }
    };
    const bar = h(
      'div',
      { class: 'toolbar' },
      cfg.range === false ? null : h('label', {}, 'From ', from),
      cfg.range === false ? null : h('label', {}, 'To ', to),
      branch ? h('label', {}, 'Branch ', branch) : null,
      group ? h('label', {}, 'Group by ', group) : null,
      ...(cfg.controls?.() ?? []),
      action('Show', load, { cls: 'btn primary small' }),
      cfg.csv ? action('Download CSV', csv) : null,
      cfg.csv ? action('Download Excel', xlsx) : null,
    );
    load();
    return h('div', {}, bar, body);
  };
}

const groupOpts = (...pairs) => pairs.map(([value, label]) => ({ value, label }));

// ---- reports ------------------------------------------------------------------------------------------------------------------------------------------------------------
const salesTab = reportTab({
  path: '/reports/sales/analysis',
  csv: 'sales-analysis',
  groups: groupOpts(
    ['product', 'Product'],
    ['brand', 'Brand'],
    ['category', 'Category'],
    ['village', 'Village'],
    ['cashier', 'Cashier'],
    ['customer', 'Customer'],
    ['crop', 'Crop'],
    ['branch', 'Branch'],
    ['month', 'Month'],
    ['day', 'Day'],
  ),
  render: (d) => {
    const margin = d.totals.margin !== null;
    return h(
      'div',
      {},
      facts([
        ['Net sales', m(d.totals.netSales)],
        ['Bills', n(d.totals.bills)],
        ['Average bill', m(d.totals.avgBill)],
        ['Discount', `${m(d.totals.discount)} (${pc(d.totals.discountPct)})`],
        ...(margin ? [['Margin', `${m(d.totals.margin)} (${pc(d.totals.marginPct)})`]] : []),
        ['Previous period', `${m(d.previous.netSales)} (${d.previous.from} to ${d.previous.to}); change ${pc(d.previous.changePct)}`],
      ]),
      bars(
        d.rows,
        (r) => r.label,
        (r) => r.netSales,
      ),
      table(
        [
          col(plain(d.groupBy), (r) => r.label),
          text$('Quantity', 'quantity'),
          money$('Net sales', 'netSales'),
          money$('Discount', 'discount'),
          text$('Bills', 'bills'),
          money$('Average bill', 'avgBill'),
          pct$('Share', 'sharePct'),
          ...(margin ? [money$('Cost', 'cost'), money$('Margin', 'margin'), pct$('Margin %', 'marginPct')] : []),
        ],
        d.rows,
        'No sales in this period.',
        { tools: false },
      ),
      d.truncated ? h('p', { class: 'muted' }, 'Showing the biggest rows only; narrow the period or the branch to see the rest.') : null,
    );
  },
});

const purchaseTab = reportTab({
  path: '/reports/purchases/analysis',
  csv: 'purchase-analysis',
  groups: groupOpts(
    ['supplier', 'Supplier'],
    ['brand', 'Brand'],
    ['product', 'Product'],
    ['category', 'Category'],
    ['branch', 'Branch'],
    ['month', 'Month'],
    ['day', 'Day'],
  ),
  render: (d) =>
    h(
      'div',
      {},
      facts([
        ['Purchases', m(d.totals.value)],
        ['Bills', n(d.totals.bills)],
        ['Previous period', `${m(d.previous.value)}; change ${pc(d.previous.changePct)}`],
      ]),
      bars(
        d.rows,
        (r) => r.label,
        (r) => r.value,
      ),
      table(
        [
          col(plain(d.groupBy), (r) => r.label),
          text$('Quantity', 'quantity'),
          money$('Value', 'value'),
          money$('Tax', 'tax'),
          text$('Bills', 'bills'),
          money$('Average rate', 'avgRate'),
          pct$('Share', 'sharePct'),
        ],
        d.rows,
        'No purchases in this period.',
        {
          tools: false,
        },
      ),
      d.priceVariance.length
        ? h(
            'div',
            {},
            h('h3', {}, 'Price movement'),
            h('p', { class: 'muted' }, 'Products bought at different prices in this period, or billed above or below the order rate.'),
            table(
              [
                col('Product', (r) => r.label),
                money$('Lowest rate', 'minRate'),
                money$('Highest rate', 'maxRate'),
                money$('Average rate', 'avgRate'),
                money$('Order rate', 'avgOrderRate'),
                pct$('Spread', 'spreadPct'),
                money$('Billed variance', 'billedVariance'),
              ],
              d.priceVariance,
              '',
              { tools: false },
            ),
          )
        : null,
    ),
});

const INVENTORY_TYPES = groupOpts(
  ['stock', 'Stock on hand'],
  ['expiry', 'Expiry'],
  ['ageing', 'Stock ageing'],
  ['movement', 'Opening / in / out / closing'],
  ['slow', 'Slow moving'],
  ['lowstock', 'Low stock'],
);
const inventoryTab = async () => {
  const type = h('select', { 'aria-label': 'Report' }, ...INVENTORY_TYPES.map((o) => h('option', { value: o.value }, o.label)));
  const holder = h('div');
  const draw = async () => {
    const t = type.value;
    const cols = {
      stock: (d) => [
        col(plain(d.groupBy), (r) => r.label),
        text$('On hand', 'quantity'),
        text$('Reserved', 'reserved'),
        text$('Available', 'available'),
        text$('Batches', 'batches'),
        money$('Value', 'value'),
      ],
      expiry: () => [
        col('Product', (r) => r.product),
        text$('Batch', 'batchNo'),
        text$('Branch', 'branch'),
        text$('Expiry', 'expiry'),
        text$('Days left', 'daysLeft'),
        text$('Quantity', 'quantity'),
        money$('Value', 'value'),
      ],
      ageing: () => [
        col('Product', (r) => r.label),
        text$('Quantity', 'quantity'),
        money$('Up to 30 days', 'upTo30'),
        money$('31-60', 'd31to60'),
        money$('61-90', 'd61to90'),
        money$('91-180', 'd91to180'),
        money$('Over 180', 'over180'),
        money$('Total', 'total'),
      ],
      movement: () => [
        col(plain('item'), (r) => r.label),
        text$('Opening', 'opening'),
        text$('In', 'in'),
        text$('Out', 'out'),
        text$('Closing', 'closing'),
        money$('Closing value', 'closingValue'),
      ],
      slow: () => [col('Product', (r) => r.label), text$('Quantity', 'quantity'), money$('Value', 'value'), text$('Last sold', 'lastSale')],
      lowstock: () => [col('Product', (r) => r.label), text$('On hand', 'quantity'), text$('Reorder level', 'reorderLevel'), text$('Short by', 'shortfall')],
    };
    const tab = reportTab({
      path: `/reports/inventory/${t}`,
      csv: `inventory-${t}`,
      range: t === 'movement',
      from: `${localDay().slice(0, 4)}-01-01`,
      groups:
        t === 'stock'
          ? groupOpts(['product', 'Product'], ['category', 'Category'], ['brand', 'Brand'], ['branch', 'Branch'], ['warehouse', 'Warehouse'])
          : t === 'movement'
            ? groupOpts(['product', 'Product'], ['category', 'Category'], ['brand', 'Brand'], ['branch', 'Branch'])
            : null,
      extra: () => ({ days: t === 'expiry' ? '90' : t === 'slow' ? '90' : undefined }),
      render: (d) =>
        h(
          'div',
          {},
          t === 'expiry'
            ? facts([
                ['Already expired', `${d.buckets.expired.batches} batches, ${m(d.buckets.expired.value)}`],
                ['Within 30 days', `${d.buckets.within30.batches} batches, ${m(d.buckets.within30.value)}`],
                ['31 to 60 days', `${d.buckets.within60.batches} batches, ${m(d.buckets.within60.value)}`],
                ['61 to 90 days', `${d.buckets.within90.batches} batches, ${m(d.buckets.within90.value)}`],
              ])
            : t === 'ageing' && d.buckets
              ? facts([
                  ['Total stock value', m(d.buckets.total)],
                  ['Over 180 days old', m(d.buckets.over180)],
                ])
              : t === 'stock'
                ? facts([['Stock value', m(d.totals.value)]])
                : null,
          table(cols[t](d), d.rows, 'Nothing to show.', { tools: false }),
        ),
    });
    put(holder, await tab());
  };
  type.addEventListener('change', draw);
  await draw();
  return h('div', {}, h('div', { class: 'toolbar' }, h('label', {}, 'Report ', type)), holder);
};

const profitTab = reportTab({
  path: '/reports/profitability',
  csv: 'profitability',
  groups: groupOpts(['product', 'Product'], ['brand', 'Brand'], ['category', 'Category'], ['batch', 'Batch']),
  render: (d) =>
    h(
      'div',
      {},
      facts([
        ['Net sales', m(d.totals.netSales)],
        ['Cost of goods sold', m(d.totals.cost)],
        ['Margin', `${m(d.totals.margin)} (${pc(d.totals.marginPct)})`],
        ['Returned', `${m(d.leakage.returns.returnedValue)}, margin lost ${m(d.leakage.returns.marginLost)}`],
      ]),
      bars(
        d.rows,
        (r) => r.label,
        (r) => r.margin,
      ),
      table(
        [
          col(plain(d.groupBy), (r) => r.label),
          text$('Quantity', 'quantity'),
          money$('Net sales', 'netSales'),
          money$('Cost', 'cost'),
          money$('Margin', 'margin'),
          pct$('Margin %', 'marginPct'),
          money$('Discount', 'discount'),
        ],
        d.rows,
        'No sales in this period.',
        {
          tools: false,
        },
      ),
      h('h3', {}, 'Where profit leaks'),
      h('h4', {}, 'Sold below cost'),
      table(
        [col('Product', (r) => r.label), text$('Quantity', 'quantity'), money$('Sold for', 'netSales'), money$('Cost', 'cost'), money$('Loss', 'loss')],
        d.leakage.belowCost,
        'Nothing was sold below cost.',
        { tools: false },
      ),
      h('h4', {}, `Heavy discounts (${d.leakage.discountThresholdPct}% or more on a line)`),
      table(
        [
          col('Product', (r) => r.label),
          text$('Lines', 'lines'),
          money$('Discount given', 'discount'),
          pct$('Average discount', 'discountPct'),
          pct$('Highest', 'maxPct'),
        ],
        d.leakage.heavyDiscount,
        'No heavy discounts.',
        { tools: false },
      ),
    ),
});

const collectionTab = reportTab({
  path: '/reports/collections/efficiency',
  csv: 'collection-efficiency',
  groups: groupOpts(['branch', 'Branch'], ['village', 'Village'], ['customer', 'Customer']),
  render: (d) =>
    h(
      'div',
      {},
      facts([
        ['Due', m(d.totals.due)],
        ['Collected', m(d.totals.collected)],
        ['Efficiency', pc(d.totals.efficiencyPct)],
        ['Written off / settled / credited', m(d.totals.adjusted)],
        ['Not yet due', m(d.ageing.notDue)],
        ['1-30 days late', m(d.ageing.days1to30)],
        ['31-60 days late', m(d.ageing.days31to60)],
        ['61-90 days late', m(d.ageing.days61to90)],
        ['Over 90 days late', m(d.ageing.over90)],
        ...(d.promises
          ? [
              [
                'Promises kept',
                `${d.promises.kept} of ${d.promises.kept + d.promises.partial + d.promises.broken} judged (${pc(d.promises.keptRatePct)}); ${d.promises.pending} still pending`,
              ],
            ]
          : []),
      ]),
      table(
        [
          col(plain(d.groupBy), (r) => r.label),
          money$('Due', 'due'),
          money$('Collected', 'collected'),
          money$('Adjusted', 'adjusted'),
          pct$('Efficiency', 'efficiencyPct'),
          money$('Still owed', 'outstanding'),
          text$('Documents', 'documents'),
        ],
        d.rows,
        'Nothing was due in this period.',
        {
          tools: false,
        },
      ),
      notes(d.notes),
    ),
});

const taxTab = reportTab({
  path: '/reports/tax/summary',
  csv: 'tax-summary',
  render: (d) =>
    h(
      'div',
      {},
      facts([
        ['Output tax (sales)', m(d.totals.outputTax)],
        ['Input tax (purchases)', m(d.totals.inputTax)],
        ['Net payable (indicative)', m(d.totals.netPayable)],
      ]),
      h('h3', {}, 'Sales by tax rate'),
      table(
        [
          col('Rate', (r) => `${r.ratePct}%`),
          money$('Taxable value', 'taxable'),
          money$('CGST', 'cgst'),
          money$('SGST', 'sgst'),
          money$('IGST', 'igst'),
          money$('Tax', 'tax'),
        ],
        d.output,
        'No sales in this period.',
        { tools: false },
      ),
      h('h3', {}, 'Purchases by tax rate'),
      table([col('Rate', (r) => `${r.ratePct}%`), money$('Taxable value', 'taxable'), money$('Tax', 'tax')], d.input, 'No purchases in this period.', {
        tools: false,
      }),
      h('h3', {}, 'Month by month'),
      table([text$('Month', 'month'), money$('Output tax', 'outputTax'), money$('Input tax', 'inputTax'), money$('Net payable', 'netPayable')], d.months, '', {
        tools: false,
      }),
      notes(d.notes),
    ),
});

const lossTab = reportTab({
  path: '/reports/losses',
  csv: 'loss-report',
  groups: groupOpts(['product', 'Product'], ['brand', 'Brand'], ['category', 'Category'], ['branch', 'Branch'], ['reason', 'Reason'], ['month', 'Month']),
  render: (d) =>
    h(
      'div',
      {},
      facts([
        ['Loss value', m(d.totals.lossValue)],
        ['Quantity lost', n(d.totals.lossQuantity)],
        ['Returned to suppliers', m(d.totals.returnedToSuppliers)],
        ['Net loss', m(d.totals.netLoss)],
        ['Loss as % of cost sold', pc(d.totals.lossPctOfCostSold)],
      ]),
      bars(
        d.rows,
        (r) => r.label,
        (r) => r.value,
      ),
      table(
        [
          col(plain(d.groupBy), (r) => r.label),
          text$('Quantity', 'quantity'),
          money$('Loss value', 'value'),
          text$('Movements', 'movements'),
          pct$('Share', 'sharePct'),
        ],
        d.rows,
        'No expiry or damage losses in this period.',
        { tools: false },
      ),
      notes(d.notes),
    ),
});

const customerTab = reportTab({
  path: '/reports/customers/analytics',
  csv: 'customer-analytics',
  from: new Date(Date.now() - 89 * 86400000).toISOString().slice(0, 10),
  render: (d) =>
    h(
      'div',
      {},
      d.masked ? h('p', { class: 'muted' }, 'Customer names are hidden for your role.') : null,
      facts([
        ['Customers who bought', n(d.summary.customers)],
        ['New customers', `${n(d.summary.newCustomers)} (${pc(d.summary.newSharePct)})`],
        ['Returning customers', n(d.summary.returningCustomers)],
        ['Bills per customer', n(d.summary.avgBillsPerCustomer)],
        ['Spend per customer', m(d.summary.avgSpendPerCustomer)],
        ['Average bill', m(d.summary.avgBillValue)],
        ['Walk-in sales (no customer)', m(d.summary.walkInSales)],
        ['Top 5 customers take', pc(d.concentration.top5SharePct)],
        ['Top 10 customers take', pc(d.concentration.top10SharePct)],
      ]),
      h('h3', {}, 'Biggest customers'),
      table(
        [
          text$('Customer', 'label'),
          text$('Village', 'village'),
          money$('Spend', 'spend'),
          text$('Bills', 'bills'),
          money$('Average bill', 'avgBill'),
          money$('Lifetime spend', 'lifetimeSpend'),
          text$('First bought', 'firstPurchase'),
          text$('Last bought', 'lastPurchase'),
          col('Buys mostly', (r) => (r.topCategories ?? []).join(', ')),
        ],
        d.top,
        'No customer purchases in this period.',
        { tools: false },
      ),
      h('h3', {}, 'By village'),
      table([text$('Village', 'label'), text$('Customers', 'customers'), money$('Net sales', 'netSales'), pct$('Share', 'sharePct')], d.villages, '', {
        tools: false,
      }),
      h('h3', {}, 'By crop'),
      table([text$('Crop', 'label'), money$('Net sales', 'netSales')], d.crops, 'No crop was recorded on the bills.', { tools: false }),
    ),
});

const staffTab = reportTab({
  path: '/reports/staff/productivity',
  csv: 'staff-productivity',
  render: (d) =>
    h(
      'div',
      {},
      table(
        [
          text$('Staff', 'name'),
          text$('Bills', 'bills'),
          money$('Net sales', 'netSales'),
          money$('Average bill', 'avgBill'),
          money$('Discount', 'discount'),
          pct$('Discount %', 'discountPct'),
          text$('Returns', 'returns'),
          text$('Voided bills', 'voids'),
          text$('Shift hours', 'shiftHours'),
          text$('Bills per hour', 'billsPerHour'),
        ],
        d.rows,
        'No bills in this period.',
        { tools: false },
      ),
      notes(d.notes),
    ),
});

const branchTab = reportTab({
  path: '/reports/branches/comparison',
  csv: 'branch-comparison',
  branch: false,
  render: (d) =>
    h(
      'div',
      {},
      facts([
        ['Net sales, all branches', m(d.totals.netSales)],
        ['Purchases', m(d.totals.purchases)],
        ['Receivables', m(d.totals.receivables)],
        ['Collections', m(d.totals.collections)],
        ['Expenses', m(d.totals.expenses)],
      ]),
      bars(
        d.rows,
        (r) => r.branch,
        (r) => r.netSales,
      ),
      table(
        [
          text$('#', 'rank'),
          text$('Branch', 'branch'),
          money$('Net sales', 'netSales'),
          text$('Bills', 'bills'),
          pct$('Margin %', 'marginPct'),
          pct$('Discount %', 'discountPct'),
          pct$('Returns %', 'returnPct'),
          money$('Purchases', 'purchases'),
          money$('Stock value', 'stockValue'),
          text$('Stock turns', 'stockTurns'),
          money$('Receivables', 'receivables'),
          money$('Overdue', 'overdue'),
          text$('Receivable days', 'receivableDays'),
          money$('Collections', 'collections'),
          money$('Expenses', 'expenses'),
        ],
        d.rows,
        'No branches.',
        { tools: false },
      ),
      notes(d.notes),
    ),
});

const auditTab = reportTab({
  path: '/reports/audit',
  csv: 'audit-trail',
  branch: false,
  from: localDay(),
  controls: () => [],
  extra: () => ({ limit: '500' }),
  render: (d) =>
    h(
      'div',
      {},
      table(
        [
          col('When', (r) => new Date(r.at).toLocaleString()),
          text$('Who', 'actorName'),
          text$('Action', 'action'),
          text$('Record type', 'targetType'),
          text$('Outcome', 'outcome'),
        ],
        d.items,
        'No events in this period.',
        {
          tools: false,
        },
      ),
      d.truncated ? h('p', { class: 'muted' }, 'Showing the latest 500 events; narrow the dates to see others.') : null,
      d.summary.length
        ? h(
            'div',
            {},
            h('h3', {}, 'Events by area'),
            table([text$('Area', 'area'), text$('Events', 'events'), text$('Failed', 'failed')], d.summary, '', { tools: false }),
          )
        : null,
      notes(d.notes),
    ),
});

// ---- seasonal comparison and seasons ------------------------------------------------------------------------------------------------------------------------
const seasonsText = (list) => list.map((s) => `${s.code}, ${s.name}, ${s.startMonth}, ${s.endMonth}`).join('\n');
const parseSeasons = (t) =>
  String(t)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [code, name, a, b] = l.split(',').map((x) => x.trim());
      return { code: (code ?? '').toUpperCase(), name, startMonth: Number(a), endMonth: Number(b) };
    });

const seasonalTab = async (ctx) => {
  const settings = await api('GET', '/reports/seasons');
  const tab = reportTab({
    path: '/reports/seasonal',
    groupParam: 'by', // this report names its grouping `by`
    csv: 'seasonal-comparison',
    range: false,
    groups: groupOpts(['category', 'Category'], ['product', 'Product'], ['brand', 'Brand'], ['crop', 'Crop']),
    controls: () => [],
    extra: () => ({ years: '3' }),
    render: (d) =>
      h(
        'div',
        {},
        d.seasonSettings.assumption
          ? h('p', { class: 'muted' }, 'These season months are the standard default (Kharif Jun-Oct, Rabi Nov-Mar, Zaid Apr-May). Set your own below.')
          : null,
        ...d.seasons.map((s) =>
          h(
            'div',
            {},
            h('h3', {}, `${s.name}${s.isCurrent ? ' (now)' : ''}`),
            facts(s.totals.map((t) => [String(t.year), m(t.value)]).concat(s.changePct !== null ? [['Change on the year before', pc(s.changePct)]] : [])),
            table(
              [text$('Item', 'key'), col('By year', (r) => r.years.map((y) => `${y.year}: ${m(y.value)}`).join('   ')), pct$('Change', 'changePct')],
              s.rows,
              'No sales in this season yet.',
              { tools: false },
            ),
          ),
        ),
      ),
  });
  const edit = () =>
    formDialog({
      title: 'Season months',
      intro: 'One season per line: code, name, first month (1-12), last month (1-12). A season may run over the year end, for example Rabi: 11 to 3.',
      fields: [{ name: 'text', label: 'Seasons', type: 'textarea', required: true, value: seasonsText(settings.seasons) }],
      submit: async (v) => {
        await api('PUT', '/reports/seasons', { body: { seasons: parseSeasons(v.text) }, version: settings.version });
        toast('Seasons saved');
      },
    }).then((x) => x && ctx.refresh?.());
  return h('div', {}, ctx.perms.includes('reports.financial') ? h('div', { class: 'toolbar' }, action('Change season months', edit)) : null, await tab());
};

// ---- custom reports (saved views) ----------------------------------------------------------------------------------------------------------------------------
const OPS = groupOpts(
  ['eq', 'equals'],
  ['ne', 'is not'],
  ['gt', 'more than'],
  ['gte', 'at least'],
  ['lt', 'less than'],
  ['lte', 'at most'],
  ['contains', 'contains'],
);

function showResult(title, r, csvUrl) {
  const cols = r.columns.map((c) => text$(c.label, c.key));
  const body = h(
    'div',
    {},
    table(cols, r.rows, 'No rows.', { tools: false }),
    r.truncated ? h('p', { class: 'muted' }, 'Showing the first rows only.') : null,
    csvUrl
      ? action('Download CSV', async () => {
          const text = await apiText(csvUrl);
          saveText('custom-report.csv', 'text/csv;charset=utf-8', text.startsWith(BOM) ? text : `${BOM}${text}`);
        })
      : null,
  );
  modal(title, body);
}

async function builder(datasets, existing) {
  const first = existing?.definition?.dataset ?? datasets[0].id;
  return formDialog({
    title: existing ? 'Change custom report' : 'New custom report',
    intro: 'Pick what to see. Nothing here is typed as a query; the server only accepts the listed fields.',
    fields: [
      { name: 'name', label: 'Name', required: true, value: existing?.name },
      { name: 'dataset', label: 'Data', type: 'select', required: true, value: first, options: datasets.map((d) => ({ value: d.id, label: d.label })) },
      {
        name: 'columns',
        label: 'Columns (hold Ctrl to pick several; they apply to the data chosen above)',
        type: 'select',
        multiple: true,
        required: true,
        value: (existing?.definition?.columns ?? []).map((c) => `${first}:${c}`),
        options: datasets.flatMap((d) => d.fields.map((f) => ({ value: `${d.id}:${f.key}`, label: `${d.label} - ${f.label}` }))),
      },
      {
        name: 'groupBy',
        label: 'Add up by (optional)',
        type: 'select',
        multiple: true,
        value: (existing?.definition?.groupBy ?? []).map((c) => `${first}:${c}`),
        options: datasets.flatMap((d) =>
          d.fields.filter((f) => !d.measures.includes(f.key)).map((f) => ({ value: `${d.id}:${f.key}`, label: `${d.label} - ${f.label}` })),
        ),
      },
      {
        name: 'filterField',
        label: 'Only rows where (field)',
        type: 'select',
        options: [
          { value: '', label: '(no filter)' },
          ...datasets.flatMap((d) => d.fields.map((f) => ({ value: `${d.id}:${f.key}`, label: `${d.label} - ${f.label}` }))),
        ],
      },
      { name: 'filterOp', label: 'Condition', type: 'select', value: 'eq', options: OPS },
      { name: 'filterValue', label: 'Value (dates as YYYY-MM-DD)' },
      { name: 'limit', label: 'Most rows', type: 'number', value: existing?.definition?.limit ?? 500 },
      { name: 'shared', label: 'Share with roles (role keys, comma separated, optional)', value: (existing?.sharedRoles ?? []).join(', ') },
    ],
    submit: async (v) => {
      const dsId = String(v.dataset);
      const pick = (list) =>
        (Array.isArray(list) ? list : list ? [list] : []).filter((x) => String(x).startsWith(`${dsId}:`)).map((x) => String(x).split(':')[1]);
      const filter =
        textOrNull(v.filterValue) && String(v.filterField).startsWith(`${dsId}:`)
          ? [
              {
                field: String(v.filterField).split(':')[1],
                op: v.filterOp,
                value: isNaN(Number(v.filterValue)) || v.filterOp === 'contains' ? v.filterValue : Number(v.filterValue),
              },
            ]
          : [];
      const definition = {
        dataset: dsId,
        columns: pick(v.columns),
        ...(pick(v.groupBy).length ? { groupBy: pick(v.groupBy) } : {}),
        ...(filter.length ? { filters: filter } : {}),
        limit: Number(v.limit) || 500,
      };
      const sharedRoles = String(v.shared ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      if (existing) await api('PATCH', `/reports/views/${existing.id}`, { body: { name: v.name, definition, sharedRoles }, version: existing.version });
      else await api('POST', '/reports/views', { body: { name: v.name, definition, sharedRoles } });
      toast('Saved');
    },
  });
}

const customTab = async (ctx, show) => {
  const [{ datasets }, { items }] = await Promise.all([api('GET', '/reports/custom/datasets'), api('GET', '/reports/views')]);
  const run = async (v) => showResult(v.name, await api('POST', `/reports/views/${v.id}/run`), `/reports/views/${v.id}/run`);
  return h(
    'div',
    {},
    h(
      'p',
      { class: 'muted' },
      'Build your own report from sales, purchases, stock or receivables. It always runs with your own permissions and branches, even when someone shares it with you.',
    ),
    h(
      'div',
      { class: 'toolbar' },
      action('New custom report', () => builder(datasets).then((x) => x && show()), { cls: 'btn primary small' }),
    ),
    table(
      [
        text$('Name', 'name'),
        col('Data', (r) => plain(r.dataset)),
        col('Owner', (r) => (r.mine ? 'You' : 'Shared with you')),
        col('', (r) =>
          h(
            'span',
            { class: 'row-actions' },
            action('Run', () => run(r)),
            r.mine ? action('Change', () => builder(datasets, r).then((x) => x && show())) : null,
            r.mine
              ? action('Delete', async () => {
                  if (await confirmDialog('Delete this report?', `"${r.name}" will no longer be available.`, 'Delete')) {
                    await api('DELETE', `/reports/views/${r.id}`);
                    toast('Deleted');
                    show();
                  }
                })
              : null,
          ),
        ),
      ],
      items,
      'No custom reports yet.',
      { tools: false },
    ),
  );
};

// ---- dashboards ---------------------------------------------------------------------------------------------------------------------------------------------------------
function tileValue(t) {
  if (t.state === 'INSUFFICIENT_DATA') return 'Insufficient data';
  if (t.unit === 'percent') return pc(t.value);
  if (t.unit === 'count') return n(t.value);
  return m(t.value);
}
function tiles(list, open) {
  return h(
    'div',
    { class: 'tiles' },
    ...list.map((t) =>
      h(
        'button',
        { type: 'button', class: `tile ${t.state === 'INSUFFICIENT_DATA' ? 'tile-off' : ''}`, onClick: () => open?.(t.link), title: t.hint ?? t.label },
        h('span', { class: 'tile-label' }, t.label),
        h('span', { class: 'tile-value num' }, tileValue(t)),
        t.changePct !== null && t.changePct !== undefined
          ? h('span', { class: Number(t.changePct) >= 0 ? 'tile-up' : 'tile-down' }, `${Number(t.changePct) >= 0 ? '+' : ''}${t.changePct}% vs before`)
          : null,
        t.hint ? h('span', { class: 'muted' }, t.hint) : null,
      ),
    ),
  );
}
const TAB_OF = [
  ['sales/analysis', 'sales'],
  ['purchases/analysis', 'purchases'],
  ['inventory/', 'inventory'],
  ['profitability', 'profit'],
  ['collections/', 'collections'],
  ['branches/', 'branches'],
  ['staff/', 'staff'],
];

const ownerTab = (ctx, show) => async () => {
  const period = h(
    'select',
    { 'aria-label': 'Period' },
    ...groupOpts(['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['quarter', 'This quarter'], ['year', 'This year']).map((o) =>
      h('option', { value: o.value, selected: o.value === 'month' || null }, o.label),
    ),
  );
  const body = h('div');
  const open = (link) => {
    const k = TAB_OF.find(([p]) => String(link).includes(p))?.[1];
    if (k) {
      sessionStorage.setItem('agro360.tab.reports', k);
      show();
    }
  };
  const load = async () => {
    put(body, h('p', { class: 'muted' }, 'Loading...'));
    try {
      const d = await api('GET', `/reports/dashboard/owner${qs({ period: period.value })}`);
      put(
        body,
        h('p', { class: 'muted' }, `${d.from} to ${d.to}. Updated ${new Date(d.asOf).toLocaleTimeString()}.`),
        tiles(d.tiles, open),
        d.seasonToDate
          ? h(
              'p',
              {},
              `${d.seasonToDate.name} so far: ${m(d.seasonToDate.netSales)} against ${m(d.seasonToDate.sameStretchLastYear)} at the same point last year (${pc(d.seasonToDate.changePct)})${d.seasonToDate.assumption ? '. Standard season months are used.' : '.'}`,
            )
          : null,
        d.trend.length
          ? h(
              'div',
              {},
              h('h3', {}, 'Last 14 days'),
              bars(
                d.trend,
                (r) => r.day,
                (r) => r.netSales,
              ),
            )
          : null,
        d.topProducts.length
          ? h('div', {}, h('h3', {}, 'Top products'), table([text$('Product', 'label'), money$('Net sales', 'netSales')], d.topProducts, '', { tools: false }))
          : null,
        d.topCustomers.length
          ? h(
              'div',
              {},
              h('h3', {}, 'Top customers'),
              table([text$('Customer', 'label'), money$('Net sales', 'netSales')], d.topCustomers, '', { tools: false }),
            )
          : null,
        d.branches.length
          ? h('div', {}, h('h3', {}, 'Branches'), table([text$('Branch', 'label'), money$('Net sales', 'netSales')], d.branches, '', { tools: false }))
          : null,
      );
    } catch (e) {
      put(body, h('p', { class: 'form-error' }, e.message));
    }
  };
  period.addEventListener('change', load);
  load();
  return h('div', {}, h('div', { class: 'toolbar' }, h('label', {}, 'Period ', period), action('Refresh', load)), body);
};

const branchDashTab = () => async () => {
  const branches = await branchOptions();
  const sel = h('select', { 'aria-label': 'Branch' }, ...branches.map((o) => h('option', { value: o.value }, o.label)));
  const body = h('div');
  const load = async () => {
    put(body, h('p', { class: 'muted' }, 'Loading...'));
    try {
      const d = await api('GET', `/reports/dashboard/branch${qs({ branchId: sel.value })}`);
      put(
        body,
        h('p', { class: 'muted' }, `${d.branch.name}, ${d.date}. Updated ${new Date(d.asOf).toLocaleTimeString()}.`),
        tiles(d.tiles),
        d.salesByHour.some((x) => x.bills > 0)
          ? h(
              'div',
              {},
              h('h3', {}, 'Sales by hour'),
              bars(
                d.salesByHour.filter((x) => x.bills > 0),
                (r) => `${String(r.hour).padStart(2, '0')}:00`,
                (r) => r.total,
              ),
            )
          : null,
        d.topProducts.length
          ? h(
              'div',
              {},
              h('h3', {}, "Today's top products"),
              table([text$('Product', 'label'), text$('Quantity', 'quantity'), money$('Net sales', 'netSales')], d.topProducts, '', { tools: false }),
            )
          : null,
        notes(d.notes),
      );
    } catch (e) {
      put(body, h('p', { class: 'form-error' }, e.message));
    }
  };
  sel.addEventListener('change', load);
  load();
  return h('div', {}, h('div', { class: 'toolbar' }, h('label', {}, 'Branch ', sel), action('Refresh', load)), body);
};

export async function reportsPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const sales = can('reports.sales');
  const fin = can('reports.financial');
  return tabbed(
    ctx,
    'reports',
    'Reports & analytics',
    'Dashboards and reports from the same governed figures. Every report can be downloaded as CSV or Excel.',
    [
      ['owner', 'Owner dashboard', sales, (s) => ownerTab(ctx, s)()],
      ['branchdash', 'Branch dashboard', sales, () => branchDashTab()()],
      ['sales', 'Sales', sales, () => salesTab()],
      ['purchases', 'Purchases', can('reports.purchase'), () => purchaseTab()],
      ['inventory', 'Inventory', can('inventory.view'), () => inventoryTab()],
      ['profit', 'Profitability', fin, () => profitTab()],
      ['collections', 'Collections', can('reports.receivables'), () => collectionTab()],
      ['tax', 'Tax summary', fin, () => taxTab()],
      ['losses', 'Expiry & damage', fin, () => lossTab()],
      ['customers', 'Customers', sales, () => customerTab()],
      ['staff', 'Staff', sales, () => staffTab()],
      ['branches', 'Branches', fin, () => branchTab()],
      ['seasonal', 'Seasons', sales, (s) => seasonalTab({ ...ctx, refresh: s })],
      ['custom', 'Custom reports', sales, (s) => customTab(ctx, s)],
      ['audit', 'Audit trail', can('identity.security.manage'), () => auditTab()],
    ],
  );
}

// ---- platform dashboard (UC-225) -----------------------------------------------------------------------------------------------------------------------------
export async function platformDashboardPage(ctx) {
  const body = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
  ctx.mount(
    h(
      'div',
      { class: 'page' },
      h('header', { class: 'page-head' }, h('h1', {}, 'Platform dashboard'), h('p', { class: 'muted' }, 'Franchises, plans and usage across the platform.')),
      body,
    ),
  );
  try {
    const d = await api('GET', '/platform/dashboard');
    put(
      body,
      h(
        'div',
        { class: 'tiles' },
        ...[
          ['Franchises', d.franchises.total],
          ['Active', d.franchises.active],
          ['Suspended', d.franchises.suspended],
          ['Being set up', d.franchises.draft],
          ['New this month', d.growth.newThisMonth],
          ['New last month', d.growth.newLastMonth],
        ].map(([label, v]) => h('div', { class: 'tile' }, h('span', { class: 'tile-label' }, label), h('span', { class: 'tile-value num' }, String(v)))),
      ),
      h('h3', {}, 'Plans in use'),
      table([text$('Plan', 'plan'), text$('Franchises', 'franchises')], d.plans, 'No active franchises.', { tools: false }),
      h('h3', {}, 'Usage this month'),
      table(
        [col('Measure', (r) => plain(String(r.metric).replace('limit.', ''))), text$('Total', 'total'), text$('Franchises', 'franchises')],
        d.usageThisMonth,
        'No usage recorded yet.',
        { tools: false },
      ),
      h('h3', {}, 'Set-up problems'),
      table(
        [text$('Franchise', 'name'), text$('Code', 'code'), text$('Failed steps', 'failedSteps'), text$('Last error', 'lastError')],
        d.provisioningFailures,
        'No franchise has a set-up problem.',
        { tools: false },
      ),
      h('h3', {}, 'Newest franchises'),
      table(
        [text$('Code', 'code'), text$('Name', 'name'), col('Status', (r) => plain(r.status)), col('Created', (r) => r.createdAt.slice(0, 10))],
        d.recentFranchises,
        '',
        { tools: false },
      ),
      ...d.unavailable.map((u) => h('p', { class: 'muted' }, `${u.label}: not available. ${u.reason}`)),
    );
  } catch (e) {
    put(body, h('p', { class: 'form-error' }, e.message));
  }
}
