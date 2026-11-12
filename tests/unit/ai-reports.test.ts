import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStrategy,
  checkFigures,
  draftReport,
  extractNames,
  filterSetFromMemory,
  healthScore,
  numbersIn,
  paragraphsOf,
  planFromFilterSet,
  planReport,
  planWithMemory,
  polishPrompt,
  readFilterSet,
  readMemory,
  resolveName,
  STRATEGY_METHOD,
} from '#ai';
import {
  factsBranches,
  factsCollections,
  factsDashboard,
  factsExpiry,
  factsLowStock,
  factsProfit,
  factsPurchases,
  factsSales,
  factsSlow,
  factsStock,
  factsTax,
} from '../../apps/api/src/ai-report-facts.ts';
import { investigation } from '../../apps/api/src/ai-investigation.ts';
import { strategyPeriods } from '../../apps/api/src/ai-reports-data.ts';

// UC-250, 379, 380, 268: the pure parts of the report assistant and of the strategy drafts. T is a fixed "today" so the periods are stable.
const T = '2026-11-12';
const text = (d: { paragraphs: string[] }): string => d.paragraphs.join('\n');
/** Every number in the draft must be one the source report has (or the count of its rows, said in `counts`): this is the "no number is invented" proof. */
function noInvented(d: { paragraphs: string[] }, source: unknown, counts: number[] = []): void {
  const c = checkFigures(text(d), [JSON.stringify(source), counts.join(' ')]);
  assert.deepEqual(c.unknown, [], `numbers not in the report: ${c.unknown.join(', ')}\n${text(d)}`);
}

// ---- the figure check --------------------------------------------------------------------------------------------------------------------------------------
test('numbersIn reads Indian grouping, rupee and percent signs and dates the same way the report writes them', () => {
  assert.deepEqual(numbersIn('Sales ₹1,23,456.50 across 12 bills, up 8.5%.'), ['123456.5', '12', '8.5']);
  assert.deepEqual(numbersIn('2026-11-01 to 2026-11-12.'), ['2026', '11', '1', '2026', '11', '12']);
  assert.deepEqual(numbersIn('no figures here'), []);
  assert.deepEqual(numbersIn('in 2026.'), ['2026']);
});
test('checkFigures accepts a rewording with the same numbers and refuses any number that is not in the report', () => {
  const report = ['Sales, 2026-11-01 to 2026-11-12: net sales ₹1,23,456 across 12 bills.'];
  assert.equal(checkFigures('Net sales were ₹1,23,456 from 12 bills between 2026-11-01 and 2026-11-12.', report).ok, true);
  const invented = checkFigures('Net sales were ₹1,23,456 from 12 bills, and should reach ₹1,50,000 next month.', report);
  assert.equal(invented.ok, false);
  assert.deepEqual(invented.unknown, ['150000']);
  assert.equal(checkFigures('Sales rose 5%.', report).ok, false, 'a percentage the report does not contain is an invented number');
  assert.equal(checkFigures('Sales were good.', report).ok, true, 'text with no numbers is fine');
});
test('the model prompt carries only the draft sentences and forbids new numbers; the answer is split into paragraphs', () => {
  const p = polishPrompt(['One.', 'Two.']);
  assert.match(p.system, /ONLY the numbers/);
  assert.equal(p.prompt, 'One.\n\nTwo.');
  assert.deepEqual(paragraphsOf('  First   line\nstill first.\n\nSecond.\n\n\n'), ['First line still first.', 'Second.']);
});

// ---- drafts for every report: each figure is the report's own ------------------------------------------------------------------------------------------------
test('sales and purchases drafts are unchanged and carry only report numbers; a product or customer filter keeps just that row', () => {
  const sales = {
    from: '2026-11-01',
    to: '2026-11-12',
    groupBy: 'product',
    truncated: false,
    totals: { netSales: '123456.50', bills: 12 },
    previous: { changePct: '8.5' },
    rows: [
      { key: 'p1', label: 'Urea 45kg', quantity: '40', netSales: '60000.00', bills: 6, sharePct: '48.6' },
      { key: 'p2', label: 'DAP', quantity: '10', netSales: '30000.00', bills: 3, sharePct: '24.3' },
    ],
  };
  const d = draftReport(factsSales(sales));
  assert.match(d.paragraphs[0]!, /net sales ₹1,23,456.5 across 12 bills\. That is up 8.5%/);
  noInvented(d, sales);
  const one = draftReport(factsSales(sales, { id: 'p1', kind: 'product' }));
  assert.match(one.title, /Urea 45kg/);
  assert.match(text(one), /₹60,000/);
  assert.doesNotMatch(text(one), /DAP/);
  noInvented(one, sales);
  const none = draftReport(factsSales(sales, { id: 'p9', kind: 'product' }));
  assert.match(text(none), /no sales of it/);
  // customers are masked in the draft when the caller has no customer.view
  const byCustomer = {
    ...sales,
    groupBy: 'customer',
    rows: [{ key: '0189abcd-0000-7000-8000-00000000f00d', label: 'Ramesh Patil', quantity: '1', netSales: '500.00', bills: 1, sharePct: '100' }],
  };
  assert.doesNotMatch(text(draftReport(factsSales(byCustomer, undefined, true))), /Ramesh/);
  assert.match(text(draftReport(factsSales(byCustomer, undefined, false))), /Ramesh Patil/);
  const purchases = {
    from: '2026-11-01',
    to: '2026-11-12',
    groupBy: 'supplier',
    truncated: false,
    totals: { value: '90000.00', bills: 4 },
    rows: [{ key: 's1', label: 'Agro Supplies', value: '90000.00', sharePct: '100' }],
  };
  noInvented(draftReport(factsPurchases(purchases)), purchases);
});
test('profit, collections, stock, expiry, low stock, slow stock, dashboard, tax and branch drafts use only the report figures', () => {
  const profit = {
    from: '2026-11-01',
    to: '2026-11-12',
    groupBy: 'product',
    truncated: false,
    rows: [
      { key: 'p1', label: 'Urea', netSales: '60000.00', cost: '48000.00', margin: '12000.00', marginPct: '20.0' },
      { key: 'p2', label: 'DAP', netSales: '30000.00', cost: '29000.00', margin: '1000.00', marginPct: '3.3' },
    ],
    totals: { netSales: '90000.00', cost: '77000.00', margin: '13000.00', marginPct: '14.4' },
    leakage: { belowCost: [{}, {}], heavyDiscount: [], returns: { returnedValue: '500.00', marginLost: '120.00' } },
  };
  const dp = draftReport(factsProfit(profit));
  assert.match(text(dp), /margin ₹13,000/);
  assert.match(text(dp), /2 products were sold below cost/);
  assert.match(text(dp), /20% margin/, 'a row percentage says what it is');
  assert.doesNotMatch(text(dp), /make up/, 'the share-of-total sentence is not written for a margin percentage');
  noInvented(dp, profit, [2]);
  assert.match(text(draftReport(factsProfit(profit, { id: 'p2', kind: 'product' }))), /DAP/);

  const coll = {
    from: '2026-10-13',
    to: '2026-11-12',
    groupBy: 'branch',
    truncated: false,
    rows: [{ key: 'b1', label: 'Pune', due: '200000.00', collected: '150000.00', efficiencyPct: '75.0' }],
    totals: { due: '200000.00', collected: '150000.00', efficiencyPct: '75.0' },
    ageing: { over90: '12000.00' },
  };
  const dc = draftReport(factsCollections(coll));
  assert.match(text(dc), /efficiency was 75(\.0)?%/);
  noInvented(dc, coll);

  const stockVal = { asOn: T, groupBy: 'product', rows: [{ key: 'p1', label: 'Urea', quantity: '100', value: '50000.00' }], totals: { value: '50000.00' } };
  noInvented(draftReport(factsStock(stockVal)), stockVal);
  const stockNoVal = { asOn: T, groupBy: 'product', rows: [{ key: 'p1', label: 'Urea', quantity: '100', value: null }], totals: { value: null } };
  const dn = draftReport(factsStock(stockNoVal));
  assert.doesNotMatch(text(dn), /₹/, 'without value access no money figure appears');
  noInvented(dn, stockNoVal, [1]);

  const expiry = {
    asOn: T,
    withinDays: 90,
    rows: [{ skuId: 's1', product: 'Pesticide X', batchNo: 'B7', expiry: '2026-12-01', daysLeft: 19, quantity: '30' }],
    buckets: {
      expired: { batches: 1, value: '900.00' },
      within30: { batches: 2, value: '1800.00' },
      within60: { batches: 0, value: '0.00' },
      within90: { batches: 0, value: '0.00' },
    },
  };
  noInvented(draftReport(factsExpiry(expiry)), expiry, [31, 61]); // 31 and 61 are the fixed bucket boundaries written in the sentences
  assert.match(text(draftReport(factsExpiry(expiry, 's1'))), /Pesticide X batch B7 expires on 2026-12-01 \(19 days\)/);
  assert.match(text(draftReport(factsExpiry(expiry, 's2'))), /No batch of this product/);

  const low = { asOn: T, rows: [{ key: 'p1', label: 'Seed Y', quantity: '4', reorderLevel: '10', shortfall: '6.000' }] };
  noInvented(draftReport(factsLowStock(low)), low, [1]);
  const slow = { asOn: T, noSaleDays: 90, rows: [{ key: 'p1', label: 'Old stock', quantity: '25', value: '5000.00', lastSale: '2026-06-01' }] };
  noInvented(draftReport(factsSlow(slow)), slow, [1]);
  assert.match(text(draftReport(factsSlow(slow, 'zzz'))), /has sold in the last 90 days, or has no stock/);

  const dash = {
    from: '2026-11-01',
    to: '2026-11-12',
    tiles: [
      { id: 'sales', label: 'Net sales', state: 'OK', value: '123456.50', unit: 'money' as const, changePct: '8.5' },
      { id: 'low', label: 'Low-stock products', state: 'OK', value: '3', unit: 'count' as const, changePct: null },
      { id: 'cash', label: 'Cash and bank', state: 'INSUFFICIENT_DATA', value: null, unit: 'money' as const, changePct: null },
    ],
    topProducts: [{ label: 'Urea', netSales: '60000.00' }],
  };
  const dd = draftReport(factsDashboard(dash));
  assert.match(text(dd), /Cash and bank: not available/);
  noInvented(dd, dash);

  const tax = {
    from: '2026-11-01',
    to: '2026-11-12',
    totals: { outputTaxable: '100000.00', outputTax: '12000.00', inputTax: '9000.00', netPayable: '3000.00' },
  };
  noInvented(draftReport(factsTax(tax)), tax);
  const br = {
    from: '2026-11-01',
    to: '2026-11-12',
    rows: [
      { branch: 'Pune', netSales: '80000.00' },
      { branch: 'Nashik', netSales: '40000.00' },
    ],
    totals: { netSales: '120000.00' },
  };
  noInvented(draftReport(factsBranches(br)), br);
});

// ---- planner: new reports ----------------------------------------------------------------------------------------------------------------------------------------
test('dashboard, tax and branch comparison are planned with the permission they need', () => {
  const d = planReport('show me the dashboard for this month', T);
  assert.equal(d.report, 'dashboard');
  assert.equal(d.permission, 'reports.sales');
  const t = planReport('gst summary for last month', T);
  assert.equal(t.report, 'tax');
  assert.equal(t.permission, 'reports.financial');
  assert.equal(t.params.from, '2026-10-01');
  const b = planReport('compare branches for this quarter', T);
  assert.equal(b.report, 'branches');
  assert.equal(b.path, '/reports/branches/comparison?from=2026-10-01&to=2026-11-12');
  assert.equal(planReport('sales by branch last month', T).report, 'sales', '"by branch" is a grouping of sales, not the comparison');
});

// ---- names and follow-ups ---------------------------------------------------------------------------------------------------------------------------------------
test('names after branch / product / customer are found; period and grouping words are not mistaken for names', () => {
  assert.deepEqual(extractNames('sales for branch Pune East last month'), [{ kind: 'branch', text: 'Pune East' }]);
  assert.deepEqual(extractNames('sales in the Nashik branch this week'), [{ kind: 'branch', text: 'Nashik' }]);
  assert.deepEqual(extractNames('profit on product "Urea 45kg" this year'), [{ kind: 'product', text: 'Urea 45kg' }]);
  assert.deepEqual(extractNames('sales to customer Ramesh Patil last 30 days'), [{ kind: 'customer', text: 'Ramesh Patil' }]);
  assert.deepEqual(extractNames('sales by branch last month'), []);
  assert.deepEqual(extractNames('customer wise collections'), []);
  assert.deepEqual(extractNames('top 5 products sold in the last 30 days'), []);
  assert.deepEqual(extractNames('sales of product Urea and customer Patil'), [
    { kind: 'product', text: 'Urea' },
    { kind: 'customer', text: 'Patil' },
  ]);
});
test('a name resolves to one id; several matches ask which; none says so', () => {
  const list = [
    { id: '1', label: 'Pune East' },
    { id: '2', label: 'Pune West' },
    { id: '3', label: 'Nashik' },
  ];
  assert.deepEqual(resolveName('nashik', list), { state: 'RESOLVED', id: '3', label: 'Nashik' });
  assert.deepEqual(resolveName('pune east', list), { state: 'RESOLVED', id: '1', label: 'Pune East' });
  const amb = resolveName('Pune', list);
  assert.equal(amb.state, 'AMBIGUOUS');
  assert.deepEqual(amb.state === 'AMBIGUOUS' ? amb.candidates.map((c) => c.id) : [], ['1', '2']);
  assert.equal(resolveName('Mumbai', list).state, 'NOT_FOUND');
  assert.equal(resolveName('  ', list).state, 'NOT_FOUND');
  assert.deepEqual(
    resolveName('Urea', [
      { id: 'a', label: 'Urea', hint: 'U-1' },
      { id: 'b', label: 'Urea', hint: 'U-2' },
    ]).state,
    'AMBIGUOUS',
  );
});
test('the memory a client sends back is cleaned: an unknown report, bad dates, foreign group-bys and non-ids are dropped', () => {
  assert.equal(readMemory(null), null);
  assert.equal(readMemory({ report: 'drop table' }), null);
  const m = readMemory({
    report: 'sales',
    params: { from: '2026-11-01', to: 'tomorrow', groupBy: 'supplier', limit: '5', evil: '1; DROP' },
    filters: { branchId: '0189abcd-0000-7000-8000-000000000001', productId: 'not-an-id' },
  });
  assert.deepEqual(m, { report: 'sales', params: { from: '2026-11-01', limit: '5' }, filters: { branchId: '0189abcd-0000-7000-8000-000000000001' } });
});
test('a follow-up changes the previous report; a question with its own topic is a new question', () => {
  const prev = readMemory({ report: 'sales', params: { from: '2026-11-01', to: '2026-11-12', groupBy: 'product', limit: '10' }, filters: {} })!;
  const a = planWithMemory('and for last month?', T, prev);
  assert.equal(a.followUp, true);
  assert.equal(a.plan.report, 'sales');
  assert.equal(a.plan.params.from, '2026-10-01');
  assert.equal(a.plan.params.groupBy, 'product', 'what was not named is kept');
  const b = planWithMemory('by village', T, prev);
  assert.equal(b.followUp, true);
  assert.equal(b.plan.params.groupBy, 'village');
  assert.equal(b.plan.params.from, '2026-11-01');
  assert.equal(planWithMemory('top 3', T, prev).plan.params.limit, '3');
  assert.equal(planWithMemory('purchases last month', T, prev).plan.report, 'purchases');
  assert.equal(planWithMemory('purchases last month', T, prev).followUp, false);
  // nothing recognisable to change: asked, not guessed
  const c = planWithMemory('and?', T, prev);
  assert.equal(c.plan.state, 'NEEDS_CLARIFICATION');
  assert.equal(planWithMemory('hello there', T, prev).plan.state, 'UNSUPPORTED');
  // no memory, no follow-up
  assert.equal(planWithMemory('and for last month?', T, null).plan.state, 'UNSUPPORTED');
  // a write request is never turned into a follow-up
  assert.equal(planWithMemory('delete it for last month', T, prev).plan.state, 'UNSUPPORTED');
  // a grouping the old report does not have is not accepted
  assert.equal(planWithMemory('by supplier', T, prev).plan.params.groupBy ?? 'product', 'product');
});

// ---- saved filter sets -----------------------------------------------------------------------------------------------------------------------------------------
test('a filter set keeps ids, a grouping and a period only; it becomes the same plan again and "last N days" stays relative', () => {
  const id = '0189abcd-0000-7000-8000-000000000001';
  const ok = readFilterSet({ report: 'sales', groupBy: 'village', limit: 5, period: { lastDays: 30 }, branchId: id });
  assert.deepEqual(ok, { report: 'sales', groupBy: 'village', limit: 5, period: { lastDays: 30 }, branchId: id });
  const plan = planFromFilterSet(ok as never, T)!;
  assert.equal(plan.params.from, '2026-10-14');
  assert.equal(plan.params.to, T);
  assert.equal(plan.params.groupBy, 'village');
  assert.equal(plan.params.limit, '5');
  assert.equal(readFilterSet({ report: 'nope' }), 'filters.report: not a known report');
  assert.match(String(readFilterSet({ report: 'sales', groupBy: 'supplier' })), /groupBy/);
  assert.match(String(readFilterSet({ report: 'sales', limit: 5000 })), /limit/);
  assert.match(String(readFilterSet({ report: 'sales', period: { from: '2026-12-01', to: '2026-11-01' } })), /period/);
  assert.match(String(readFilterSet({ report: 'sales', branchId: 'x' })), /branchId/);
  assert.match(String(readFilterSet({ report: 'branches', branchId: id })), /no branch filter/);
  assert.match(String(readFilterSet({ report: 'expiry', customerId: id })), /no customer filter/);
  const m = readMemory({ report: 'sales', params: { from: '2026-11-06', to: T, groupBy: 'product' }, filters: { productId: id } })!;
  assert.deepEqual(filterSetFromMemory(m, T), { report: 'sales', groupBy: 'product', period: { lastDays: 7 }, productId: id });
  const old = readMemory({ report: 'sales', params: { from: '2026-10-01', to: '2026-10-31' }, filters: {} })!;
  assert.deepEqual(filterSetFromMemory(old, T).period, { from: '2026-10-01', to: '2026-10-31' });
});

// ---- strategy and roadmap ----------------------------------------------------------------------------------------------------------------------------------------
const input = (o: Partial<Parameters<typeof buildStrategy>[0]> = {}): Parameters<typeof buildStrategy>[0] => ({
  kind: 'MONTHLY',
  periodLabel: '2026-10',
  asOf: T,
  salesCurrent: 120000,
  salesPrevious: 100000,
  marginPctCurrent: 18,
  marginPctPrevious: 20,
  lowStockProducts: 12,
  stockValue: 500000,
  slowStockValue: 150000,
  expiringValue: 10000,
  collectionEfficiencyPct: 55,
  overdueTotal: 80000,
  ...o,
});
test('the monthly strategy is a DRAFT built by rules: findings with their numbers, targets with their formula', () => {
  const s = buildStrategy(input());
  assert.equal(s.state, 'OK');
  assert.equal(s.status, 'DRAFT');
  assert.equal(s.methodVersion, STRATEGY_METHOD.version);
  assert.match(s.notice, /DRAFT/);
  const by = Object.fromEntries(s.findings.map((f) => [f.area, f]));
  assert.equal(by.GROWTH!.status, 'GOOD');
  assert.equal(by.GROWTH!.basis.growthPct, 20);
  assert.equal(by.MARGIN!.status, 'ACT', 'margin fell 2 points');
  assert.equal(by.STOCK!.status, 'ACT');
  assert.equal(by.COLLECTIONS!.status, 'ACT');
  const sales = s.targets.find((t) => t.name.startsWith('Sales target'))!;
  // growth 20% is capped at 10, half of it is 5%: 120000 * 1.05
  assert.equal(sales.value, 126000);
  assert.match(sales.formula, /half of the growth/);
  assert.equal(s.targets.find((t) => t.name === 'Margin floor')!.value, 20);
  assert.equal(s.targets.find((t) => t.name.startsWith('Collection'))!.value, 80);
  assert.equal(s.roadmap, null);
  assert.deepEqual(s.notAvailable, []);
});
test('falling sales plan no growth; a missing part is said and its rule skipped; nothing readable is INSUFFICIENT_DATA', () => {
  const down = buildStrategy(input({ salesCurrent: 80000, salesPrevious: 100000 }));
  assert.equal(down.findings.find((f) => f.area === 'GROWTH')!.status, 'ACT');
  assert.equal(down.targets.find((t) => t.name.startsWith('Sales target'))!.value, 80000);
  const part = buildStrategy(input({ salesCurrent: null, salesPrevious: null, marginPctCurrent: null, marginPctPrevious: null }));
  assert.deepEqual(part.notAvailable, ['sales (needs reports.sales)', 'margin (needs reports.financial)']);
  assert.ok(!part.findings.some((f) => f.area === 'GROWTH' || f.area === 'MARGIN'));
  assert.ok(!part.targets.some((t) => t.name.startsWith('Sales target')), 'no sales figure, no sales target');
  const first = buildStrategy(input({ salesPrevious: 0 }));
  assert.equal(first.findings.find((f) => f.area === 'GROWTH')!.status, 'WATCH');
  assert.ok(!first.targets.some((t) => t.name.startsWith('Sales target')));
  const nothing = buildStrategy(input({ salesCurrent: null, lowStockProducts: null, collectionEfficiencyPct: null }));
  assert.equal(nothing.state, 'INSUFFICIENT_DATA');
  assert.match(nothing.reason ?? '', /nothing to base/);
});
test('the quarterly roadmap ranks the focus areas and splits the sales target into three months that add up', () => {
  const s = buildStrategy(input({ kind: 'QUARTERLY', periodLabel: '2026-Q3', salesCurrent: 301000, salesPrevious: 300000 }));
  assert.ok(s.roadmap);
  assert.equal(s.roadmap!.milestones.length, 3);
  const target = s.targets.find((t) => t.name.startsWith('Sales target'))!.value;
  assert.equal(
    s.roadmap!.milestones.reduce((a, m) => a + m.salesTarget, 0),
    target,
  );
  assert.ok(s.roadmap!.focus.length >= 1 && s.roadmap!.focus.length <= 4);
  assert.ok(s.roadmap!.focus.every((f) => s.findings.find((x) => x.area === f.area)!.status !== 'GOOD'));
  assert.equal(s.roadmap!.focus[0]!.area, 'MARGIN', 'the first action item in the fixed order (growth was flat, so it is only watched)');
});
test('the periods analysed are the last two full months or quarters', () => {
  assert.deepEqual(strategyPeriods('MONTHLY', '2026-11-12'), {
    current: { from: '2026-10-01', to: '2026-10-31' },
    previous: { from: '2026-09-01', to: '2026-09-30' },
    label: '2026-10',
  });
  assert.deepEqual(strategyPeriods('QUARTERLY', '2026-11-12'), {
    current: { from: '2026-07-01', to: '2026-09-30' },
    previous: { from: '2026-04-01', to: '2026-06-30' },
    label: '2026-Q3',
  });
  assert.deepEqual(strategyPeriods('MONTHLY', '2026-01-05').current, { from: '2025-12-01', to: '2025-12-31' });
  assert.equal(strategyPeriods('QUARTERLY', '2026-02-01').label, '2025-Q4');
});

// ---- health score -------------------------------------------------------------------------------------------------------------------------------------------------
test('the health score is the sum of six named, explained components out of 100', () => {
  const h = healthScore({
    products: 20,
    stockoutRisk: 2,
    batches: 40,
    expiredOrSoon: 4,
    collectionEfficiencyPct: 80,
    forecastWape: 0.2,
    dataQualityAvg: 90,
    openHigh: 1,
    openMedium: 2,
  });
  assert.equal(h.components.length, 6);
  assert.deepEqual(
    h.components.map((c) => c.key),
    ['STOCK_AVAILABILITY', 'EXPIRY_EXPOSURE', 'COLLECTIONS', 'FORECAST_ACCURACY', 'DATA_QUALITY', 'OPEN_RISKS'],
  );
  assert.equal(
    h.components.reduce((s, c) => s + c.max, 0),
    100,
  );
  const pts = Object.fromEntries(h.components.map((c) => [c.key, c.points]));
  assert.deepEqual(pts, { STOCK_AVAILABILITY: 18, EXPIRY_EXPOSURE: 13.5, COLLECTIONS: 16, FORECAST_ACCURACY: 12, DATA_QUALITY: 13.5, OPEN_RISKS: 10 });
  assert.equal(h.earned, 83);
  assert.equal(h.score, 83);
  assert.equal(h.band, 'HEALTHY');
  assert.equal(h.complete, true);
  assert.ok(h.components.every((c) => c.explanation.length > 10));
});
test('a part that cannot be measured is said and left out of the score, not counted as zero or as full marks', () => {
  const h = healthScore({
    products: null,
    stockoutRisk: null,
    batches: null,
    expiredOrSoon: null,
    collectionEfficiencyPct: 50,
    forecastWape: null,
    dataQualityAvg: null,
    openHigh: 0,
    openMedium: 0,
  });
  assert.equal(h.complete, false);
  assert.equal(h.measuredMax, 35);
  assert.equal(h.score, Math.round(((10 + 15) / 35) * 100));
  assert.equal(h.components.filter((c) => !c.available).length, 4);
  const none = healthScore({
    products: null,
    stockoutRisk: null,
    batches: null,
    expiredOrSoon: null,
    collectionEfficiencyPct: null,
    forecastWape: null,
    dataQualityAvg: null,
    openHigh: 0,
    openMedium: 0,
  });
  assert.equal(none.measuredMax, 15, 'the open-risk count is always known');
  const worst = healthScore({
    products: 10,
    stockoutRisk: 10,
    batches: 10,
    expiredOrSoon: 10,
    collectionEfficiencyPct: 0,
    forecastWape: 1.5,
    dataQualityAvg: 0,
    openHigh: 9,
    openMedium: 9,
  });
  assert.equal(worst.score, 0);
  assert.equal(worst.band, 'AT_RISK');
});

// ---- stock investigation sentences ----------------------------------------------------------------------------------------------------------------------------
test('the stock investigation states what came in and went out from the ledger rows, and does not guess a cause', () => {
  const row = (date: string, type: string, qty: string, run: string, extra: Record<string, unknown> = {}) => ({
    businessDate: date,
    movementType: type,
    skuName: 'Urea 45kg',
    qty,
    runningBalance: run,
    sourceType: 'invoice',
    sourceId: 'inv-1',
    reasonCode: null,
    reversalOfId: null,
    ...extra,
  });
  const rows = [
    row('2026-11-10', 'SALE_ISSUE', '-20.000', '80.000'),
    row('2026-11-05', 'DAMAGE_WRITEOFF', '-5.000', '100.000'),
    row('2026-11-01', 'GRN_RECEIPT', '50.000', '105.000'),
  ];
  const r = investigation(rows, 3, '80.000', 30, '2026-10-14', T);
  assert.equal(r.complete, true);
  assert.equal(r.openingStock, 55);
  assert.equal(r.closingStock, 80);
  assert.deepEqual(r.byType, [
    { type: 'GRN_RECEIPT', count: 1, qty: 50 },
    { type: 'SALE_ISSUE', count: 1, qty: -20 },
    { type: 'DAMAGE_WRITEOFF', count: 1, qty: -5 },
  ]);
  assert.match(r.explanation[0]!, /went from 55 to 80/);
  assert.ok(r.explanation.some((s) => /^20 left: sold/.test(s)));
  assert.ok(r.explanation.some((s) => /^5 left: written off as damaged or expired/.test(s)));
  assert.ok(r.explanation.some((s) => /^50 came in: received from suppliers/.test(s)));
  assert.equal(r.recent[0]!.document!.type, 'invoice');
  // more movements than were read: the start is not worked out
  const part = investigation(rows, 450, '80.000', 30, '2026-10-14', T);
  assert.equal(part.complete, false);
  assert.equal(part.openingStock, null);
  assert.match(part.explanation[0]!, /only the newest 3 are read/);
  const empty = investigation([], 0, '12.000', 30, '2026-10-14', T);
  assert.match(empty.explanation[0]!, /no stock movements/);
  assert.equal(empty.currentBalance, 12);
});
