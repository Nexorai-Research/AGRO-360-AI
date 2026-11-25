import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withPlatform, withTenant } from '#kernel';
import {
  archiveView,
  auditReport,
  branchComparison,
  branchDashboard,
  collectionEfficiency,
  createView,
  customerAnalytics,
  getSeasonSettings,
  inventoryReport,
  listViews,
  lossReport,
  ownerDashboard,
  platformDashboard,
  profitability,
  purchaseAnalysis,
  runDefinition,
  runView,
  salesAnalysis,
  seasonalReport,
  staffProductivity,
  taxSummary,
  updateSeasonSettings,
  updateView,
} from '#reporting';
import type { ReportAccess } from '#reporting';
import { FULL_SALES_ACCESS, cancelInvoice, createSalesReturn, finalizeInvoice, getInvoice } from '#sales';
import type { FinalizeInvoiceCommand, SalesDeps } from '#sales';
import { accountBalance } from '#finance';
import { createCustomer } from '#customer';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M13 reports against a real PostgreSQL: every figure is reconciled to the books (D2906 AC-01), cancelled and returned documents are handled, cost is masked without reports.financial,
// branch scope and tenant isolation hold in SQL, saved views run under the viewer's permissions, and the dashboards agree with the reports they summarise.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const R = { from: '2026-06-01', to: '2026-06-30' };
const ALL = ['reports.sales', 'reports.financial', 'reports.purchase', 'reports.receivables', 'inventory.view', 'customer.view', 'inventory.value.view'];
const access = (over: Partial<ReportAccess> = {}): ReportAccess => ({ scope: [], perms: ALL, roles: ['franchise_admin'], userId: uuidv7(), ...over });
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const deps = (limits: Record<string, string> = {}): SalesDeps => ({ limit: async (_tx, _u, key) => limits[key] ?? null });
let k = 0;
const sale = (w: World, over: Partial<FinalizeInvoiceCommand> = {}, line: Partial<FinalizeInvoiceCommand['lines'][number]> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `m13-${++k}`,
  branchId: w.branchId,
  invoiceDate: D,
  tenders: [{ mode: 'CASH', amount: '20000' }],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000', ...line }],
  ...over,
});
const fin = async (w: World, cmd: FinalizeInvoiceCommand) => (await finalizeInvoice(db.app, w.ctx, cmd, FULL_SALES_ACCESS)).result;
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);

/** One franchise: a branch in state 27, GST 18 % on the product, a brand and a category, 40 units in stock (cost 100 / 110), and a sales history. */
async function world(code: string) {
  const w = await seedWorld(db, { code, stockOld: '20', stockNew: '20' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const brand = uuidv7();
  const cat = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.brand (tenant_id, id, name) VALUES ($1, $2, 'GreenGrow')`, [w.tenantId, brand]);
  await db.admin.query(`INSERT INTO catalogue.category (tenant_id, id, name, level) VALUES ($1, $2, 'Fertilizers', 1)`, [w.tenantId, cat]);
  await db.admin.query(`UPDATE catalogue.sku SET brand_id = $2, category_id = $3, reorder_level = 100 WHERE id = $1`, [w.skuId, brand, cat]);
  return { w, brand, cat };
}

/** The common sales history: inv1 2 x 1000, inv2 3 x 90 (below the cost of 100), inv3 1 x 1000 with 10 % off, inv4 cancelled, one unit of inv1 returned. */
async function history(w: World) {
  const farmer = await run(w, (tx) => createCustomer(tx, { name: 'Ravi Patil', mobile: '9876500001', village: 'Wadgaon' }));
  const inv1 = await fin(w, sale(w, { customerId: farmer.id }, { qty: '2', unitPrice: '1000' }));
  await fin(w, sale(w, {}, { qty: '3', unitPrice: '90' }));
  await fin(w, sale(w, { customerId: farmer.id }, { qty: '1', unitPrice: '1000', discountPct: '10' }));
  const gone = await fin(w, sale(w, {}, { qty: '5', unitPrice: '1000' }));
  await run(w, (tx) => cancelInvoice(tx, gone.invoiceId, { reason: 'wrong customer entered' }));
  const line = (await run(w, (tx) => getInvoice(tx, inv1.invoiceId))).lines[0]!;
  await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: inv1.invoiceId, returnDate: D, reason: 'wrong pack', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps(),
    ),
  );
  return { farmer, inv1 };
}

test('sales analysis reconciles to the books: cancelled bills are out, returns net off, and the totals equal sales less sales returns in the ledger (AC-D2906-01)', async () => {
  const { w } = await world('m13a');
  await history(w);
  const r = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'product' }));
  // 2000 + 270 + 900 (10 % off 1000) - 1000 returned
  assert.equal(r.totals.netSales, '2170.00');
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0]!.netSales, '2170.00');
  assert.equal(r.totals.bills, 3, 'the cancelled bill is not counted');
  // the books: sales (4010) less returns (4020) less discounts (4030)
  const books = -(await bal(w, '4010')) - (await bal(w, '4020')) - Math.abs(await bal(w, '4030'));
  assert.equal(num(r.totals.netSales), books, 'the report equals the ledger');
  // margin = net sales - cost of what was sold (6 units x 100 less 1 returned at 100)
  assert.equal(r.totals.cost, '500.00');
  assert.equal(r.totals.margin, '1670.00');
  assert.equal(r.totals.marginPct, '77.0');
  assert.equal(r.previous.netSales, '0.00');
  assert.equal(r.previous.changePct, null, 'no earlier figure, no made-up percentage');
});

test('group by brand, category, village, cashier, day and month all answer; a second dimension splits the rows', async () => {
  const { w } = await world('m13b');
  await history(w);
  for (const g of ['product', 'brand', 'category', 'village', 'cashier', 'branch', 'customer', 'crop', 'day', 'month']) {
    const r = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: g }));
    assert.equal(r.totals.netSales, '2170.00', g);
    assert.equal(
      r.rows.reduce((s, x) => s + num(x.netSales), 0),
      2170,
      `${g} rows add up to the total`,
    );
  }
  const brand = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'brand' }));
  assert.equal(brand.rows[0]!.label, 'GreenGrow');
  const two = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'category', thenBy: 'month' }));
  assert.equal(two.rows[0]!.label2, '2026-06');
  const village = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'village' }));
  assert.deepEqual(village.rows.map((x) => x.label).sort(), ['Unknown', 'Wadgaon']);
  await refused(
    run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'password' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => salesAnalysis(tx, access(), { from: '2026-07-01', to: '2026-06-01' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => salesAnalysis(tx, access(), { from: '2026-02-30', to: '2026-03-01' })),
    'VALIDATION_FAILED',
  );
});

test('cost and margin are masked without reports.financial; named customers need customer.view; a branch-restricted user sees only their branches', async () => {
  const { w } = await world('m13c');
  await history(w);
  const noMargin = access({ perms: ['reports.sales'] });
  const r = await run(w, (tx) => salesAnalysis(tx, noMargin, { ...R, groupBy: 'product' }));
  assert.equal(r.totals.cost, null);
  assert.equal(r.totals.margin, null);
  assert.equal(r.rows[0]!.margin, null);
  const byCustomer = await run(w, (tx) => salesAnalysis(tx, noMargin, { ...R, groupBy: 'customer' }));
  assert.ok(!byCustomer.rows.some((x) => x.label.includes('Ravi')), 'the customer name is masked');
  assert.ok(byCustomer.rows.some((x) => x.label.startsWith('Customer ')));
  const named = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'customer' }));
  assert.ok(named.rows.some((x) => x.label === 'Ravi Patil'));
  const other = await run(w, (tx) => salesAnalysis(tx, access({ scope: [uuidv7()] }), { ...R, groupBy: 'product' }));
  assert.equal(other.rows.length, 0, 'a user restricted to another branch sees nothing');
  assert.equal(other.totals.netSales, '0.00');
  const mine = await run(w, (tx) => salesAnalysis(tx, access({ scope: [w.branchId] }), { ...R, groupBy: 'product' }));
  assert.equal(mine.totals.netSales, '2170.00');
  await refused(
    run(w, (tx) => salesAnalysis(tx, access({ scope: [w.branchId] }), { ...R, branchId: uuidv7() })),
    'NOT_FOUND',
  );
});

test('tenant isolation: another franchise reads none of these figures', async () => {
  const { w } = await world('m13d');
  await history(w);
  const { w: w2 } = await world('m13e');
  const r = await run(w2, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'product' }));
  assert.equal(r.totals.netSales, '0.00');
  assert.equal(r.rows.length, 0);
  assert.equal((await run(w2, (tx) => customerAnalytics(tx, access(), R))).summary.customers, 0);
});

test('profitability: batch and brand margin, products sold below cost and heavy discounting are flagged', async () => {
  const { w } = await world('m13f');
  await history(w);
  const p = await run(w, (tx) => profitability(tx, access(), { ...R, groupBy: 'product', discountPct: '5' }));
  assert.equal(p.totals.margin, '1670.00');
  assert.equal(p.leakage.belowCost.length, 1);
  assert.equal(num(p.leakage.belowCost[0]!.loss), -30, '3 units sold at 90 against a cost of 100');
  assert.equal(p.leakage.heavyDiscount.length, 1, 'the 10 % discount is above the 5 % threshold');
  assert.equal(p.leakage.returns.returnedValue, '1000.00');
  // the leak details: bills, the price and cost of one unit, and the discount bands (a line can be in a band and below cost too)
  assert.equal(p.leakage.belowCost[0]!.bills, 1);
  assert.equal(p.leakage.belowCost[0]!.unitPrice, '90.00');
  assert.equal(p.leakage.belowCost[0]!.unitCost, '100.00');
  const band = (k: string) => p.leakage.discountBands.find((b) => b.key === k)!;
  assert.equal(band('none').lines, 2, 'two lines had no discount');
  assert.equal(band('heavy').lines, 1, 'the 10 % line is heavy against the 5 % threshold given here');
  assert.equal(band('below').lines, 1);
  assert.equal(num(band('below').margin), -30);
  assert.ok(
    p.rows.every((r) => r.discountPct === null || Number(r.discountPct) >= 0),
    'each group carries its discount share',
  );
  const batch = await run(w, (tx) => profitability(tx, access(), { ...R, groupBy: 'batch' }));
  assert.ok(batch.rows[0]!.label.includes('B-OLD'), 'sold from the older batch first (FEFO)');
  assert.equal(
    batch.rows.reduce((s, x) => s + num(x.margin), 0),
    1670,
  );
  const brand = await run(w, (tx) => profitability(tx, access(), { ...R, groupBy: 'brand' }));
  assert.equal(brand.rows[0]!.label, 'GreenGrow');
});

test('inventory reports: stock agrees with the balances, expiry buckets, ageing, movement opening / in / out / closing, slow movers and low stock', async () => {
  const { w } = await world('m13g');
  await history(w);
  const onHand = num((await q(w, `SELECT sum(on_hand)::text AS n FROM inventory.stock_balance`))[0]!.n);
  const stockValue = num((await q(w, `SELECT sum(on_hand * avg_cost)::text AS n FROM inventory.stock_balance`))[0]!.n);
  const st = await run(w, (tx) => inventoryReport(tx, access(), { type: 'stock' }));
  assert.equal(num((st as any).rows[0].quantity), onHand);
  assert.equal(num((st as any).totals.value), stockValue);
  const masked = await run(w, (tx) => inventoryReport(tx, access({ perms: ['inventory.view'] }), { type: 'stock' }));
  assert.equal((masked as any).rows[0].value, null, 'value needs reports.financial or inventory.value.view');
  const ex = (await run(w, (tx) => inventoryReport(tx, access(), { type: 'expiry', days: 730 }))) as any;
  assert.equal(ex.rows.length, 2);
  assert.equal(ex.rows[0].batchNo, 'B-OLD', 'soonest expiry first');
  const age = (await run(w, (tx) => inventoryReport(tx, access(), { type: 'ageing' }))) as any;
  assert.equal(num(age.buckets.total), stockValue);
  const mv = (await run(w, (tx) => inventoryReport(tx, access(), { type: 'movement', from: '2025-06-01', to: '2029-05-31' }))) as any;
  assert.equal(num(mv.rows[0].closing), onHand, 'closing is the stock on hand');
  assert.equal(num(mv.rows[0].opening), 0);
  const low = (await run(w, (tx) => inventoryReport(tx, access(), { type: 'lowstock' }))) as any;
  assert.equal(low.rows.length, 1, 'reorder level 100 is above the stock');
  const slow = (await run(w, (tx) => inventoryReport(tx, access(), { type: 'slow', days: 7 }))) as any;
  assert.equal(slow.rows.length, 1, 'sold in June, nothing in the last 7 days');
  await refused(
    run(w, (tx) => inventoryReport(tx, access(), { type: 'secrets' })),
    'VALIDATION_FAILED',
  );
});

test('loss report: damage write-offs and loss adjustments are totalled, with supplier returns as recovery', async () => {
  const { w } = await world('m13h');
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date, reason_code)
     VALUES ($1, $2, $3, $4, $5, 'DAMAGE_WRITEOFF', -4, 100, 'writeoff', '2026-06-10', 'EXPIRED'), ($1, $6, $3, $4, $5, 'ADJUST_MINUS', -1, 100, 'adjustment', '2026-06-11', 'THEFT'),
            ($1, $7, $3, $4, $5, 'ADJUST_MINUS', -2, 100, 'adjustment', '2026-06-12', 'FOUND')`,
    [w.tenantId, uuidv7(), w.warehouseId, w.skuId, w.batchOld, uuidv7(), uuidv7()],
  );
  const l = await run(w, (tx) => lossReport(tx, access(), { ...R, groupBy: 'reason' }));
  assert.equal(l.totals.lossValue, '500.00', '4 expired + 1 stolen at 100; the FOUND adjustment is not a loss');
  assert.deepEqual(l.rows.map((x) => x.label).sort(), ['EXPIRED', 'THEFT']);
  assert.equal(l.totals.netLoss, '500.00');
  const byProduct = await run(w, (tx) => lossReport(tx, access(), { ...R, groupBy: 'product' }));
  assert.equal(byProduct.rows[0]!.quantity, '5.000');
});

test('purchase analysis: bills by supplier and brand, returns net off, and the price paid is compared with the order rate', async () => {
  const { w, brand } = await world('m13i');
  const sup = uuidv7();
  await db.admin.query(
    `INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code) VALUES ($1, $2, 'SUP-00001', 'Kisan Traders', 'kisan traders', '27')`,
    [w.tenantId, sup],
  );
  const bill = uuidv7();
  await db.admin.query(
    `INSERT INTO procurement.purchase_bill (tenant_id, id, kind, number, supplier_id, branch_id, supplier_invoice_no, invoice_norm, invoice_date, due_date, fy_label, status, match_status, intra_state, subtotal, tax_total, cgst, sgst, igst, total, posted_at, created_by)
     VALUES ($1, $2, 'DIRECT', 'PB/1', $3, $4, 'INV-1', 'inv1', '2026-06-05', '2026-07-05', '2026-27', 'POSTED', 'MATCHED', true, 1000, 180, 90, 90, 0, 1180, now(), $5)`,
    [w.tenantId, bill, sup, w.branchId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO procurement.purchase_bill_line (tenant_id, id, bill_id, line_no, sku_id, qty, rate, discount_pct, net_unit_cost, taxable, tax_code, tax_pct, tax_amount, line_total, po_rate)
     VALUES ($1, $2, $3, 1, $4, 10, 100, 0, 100, 1000, 'GST18', 18, 180, 1180, 95)`,
    [w.tenantId, uuidv7(), bill, w.skuId],
  );
  void brand;
  const p = await run(w, (tx) => purchaseAnalysis(tx, access(), { ...R, groupBy: 'supplier' }));
  assert.equal(p.totals.value, '1000.00');
  assert.equal(p.rows[0]!.label, 'Kisan Traders');
  assert.equal(p.rows[0]!.avgRate, '100.0000');
  const byBrand = await run(w, (tx) => purchaseAnalysis(tx, access(), { ...R, groupBy: 'brand' }));
  assert.equal(byBrand.rows[0]!.label, 'GreenGrow');
  const t = await run(w, (tx) => taxSummary(tx, access(), R));
  assert.equal(t.totals.inputTax, '180.00');
  assert.equal(t.totals.inputTaxable, '1000.00');
});

test('tax summary: output tax by rate agrees with the tax payable account net of returns, and net payable takes the input tax off', async () => {
  const { w } = await world('m13j');
  await history(w);
  const t = await run(w, (tx) => taxSummary(tx, access(), R));
  assert.equal(t.output.length, 1);
  assert.equal(num(t.output[0]!.ratePct), 18);
  assert.equal(num(t.totals.outputTaxable), 2170);
  assert.equal(num(t.totals.outputTax), 390.6, '18 % of 2170');
  assert.equal(num(t.totals.outputTax), -(await bal(w, '2200')), 'the report equals the output tax payable in the ledger');
  assert.equal(num(t.totals.netPayable), num(t.totals.outputTax));
  assert.equal(num(t.output[0]!.cgst), num(t.output[0]!.sgst));
  assert.equal(t.months[0]!.month, '2026-06');
});

test('collection efficiency: collected over due, adjustments kept apart, ageing buckets and promise fulfilment', async () => {
  const { w } = await world('m13k');
  const c1 = (await run(w, (tx) => createCustomer(tx, { name: 'Credit Farmer', mobile: '9876500002', village: 'Khed' }))).id;
  const rec = uuidv7();
  await db.admin.query(
    `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_number, doc_date, due_date, amount) VALUES ($1, $2, $3, $4, 'OPENING', $5, 'OB-1', '2026-05-01', '2026-06-10', 1000)`,
    [w.tenantId, rec, c1, w.branchId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, entry_date, ref_id) VALUES ($1, $2, $3, 'RECEIPT', 400, '2026-06-20', $4)`,
    [w.tenantId, uuidv7(), rec, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, entry_date, ref_id) VALUES ($1, $2, $3, 'WRITE_OFF', 100, '2026-06-25', $4)`,
    [w.tenantId, uuidv7(), rec, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO credit.payment_promise (tenant_id, id, customer_id, promised_amount, promise_date, made_on, status, received_amount) VALUES ($1, $2, $3, 400, '2026-06-20', '2026-06-12', 'KEPT', 400)`,
    [w.tenantId, uuidv7(), c1],
  );
  const e = await run(w, (tx) => collectionEfficiency(tx, access(), { ...R, groupBy: 'branch' }));
  assert.equal(e.totals.due, '1000.00');
  assert.equal(e.totals.collected, '400.00');
  assert.equal(e.totals.adjusted, '100.00');
  assert.equal(e.totals.efficiencyPct, '40.0');
  assert.equal(e.rows[0]!.outstanding, '500.00');
  assert.equal(e.promises?.keptRatePct, '100.0');
  const next = await run(w, (tx) => collectionEfficiency(tx, access(), { from: '2026-07-01', to: '2026-07-31', groupBy: 'village' }));
  assert.equal(next.totals.due, '500.00', 'what is still unpaid is due again');
  assert.equal(next.totals.collected, '0.00');
  assert.equal(next.rows[0]!.label, 'Khed');
  const restricted = await run(w, (tx) => collectionEfficiency(tx, access({ scope: [w.branchId] }), R));
  assert.equal(restricted.promises, null, 'promises belong to a customer, not a branch');
  assert.ok(num(e.ageing.over90) + num(e.ageing.days31to60) + num(e.ageing.days61to90) + num(e.ageing.days1to30) >= 500);
});

test('customer analytics: new vs returning, spend, concentration and PII masking', async () => {
  const { w } = await world('m13l');
  await history(w);
  const c = await run(w, (tx) => customerAnalytics(tx, access(), R));
  assert.equal(c.summary.customers, 1);
  assert.equal(c.summary.newCustomers, 1, 'the first purchase was in this period');
  assert.equal(c.summary.walkInSales, '270.00');
  assert.equal(c.top[0]!.label, 'Ravi Patil');
  assert.equal(c.top[0]!.sharePct, '100.0');
  assert.equal(c.concentration.top5SharePct, '100.0');
  assert.deepEqual(c.top[0]!.topCategories, ['Fertilizers']);
  const later = await run(w, (tx) => customerAnalytics(tx, access(), { from: '2026-07-01', to: '2026-07-31' }));
  assert.equal(later.summary.customers, 0);
  const masked = await run(w, (tx) => customerAnalytics(tx, access({ perms: ['reports.sales'] }), R));
  assert.equal(masked.masked, true);
  assert.equal(masked.top[0]!.customerId, null);
  assert.ok(masked.top[0]!.label.startsWith('Customer '));
});

test('staff productivity and cross-branch comparison', async () => {
  const { w } = await world('m13m');
  await history(w);
  const s = await run(w, (tx) => staffProductivity(tx, access(), R));
  assert.equal(s.rows.length >= 1, true);
  assert.equal(
    s.rows.reduce((t, x) => t + x.bills, 0),
    3,
  );
  assert.equal(
    s.rows.reduce((t, x) => t + x.voids, 0),
    1,
    'the cancelled bill is a void',
  );
  assert.equal(s.rows[0]!.avgBillingMinutes, null, 'the draft-start time is not stored, so no made-up figure');
  assert.ok(s.notes.length > 0);
  const b = await run(w, (tx) => branchComparison(tx, access(), R));
  assert.equal(b.rows.length, 1);
  assert.equal(b.rows[0]!.rank, 1);
  assert.equal(b.rows[0]!.netSales, '2170.00');
  assert.equal(b.totals.netSales, '2170.00');
  assert.equal(b.rows[0]!.marginPct, '77.0');
  const noCost = await run(w, (tx) => branchComparison(tx, access({ perms: ['reports.sales'] }), R));
  assert.equal(noCost.rows[0]!.margin, null);
  assert.equal(noCost.rows[0]!.stockValue, null);
});

test('branch comparison: expenses are approved and paid ones, with the tax that cannot be claimed back, and an expense with no branch is shown on its own row and counted in the total', async () => {
  const { w } = await world('m13x');
  const account = (await q(w, `SELECT id::text AS id FROM finance.account ORDER BY code LIMIT 1`))[0]!.id as string; // any ledger account of this franchise serves as the expense category
  const expense = async (over: { amount: string; tax?: string; eligible?: boolean; status: string; date?: string; branch?: string | null }, i: number) =>
    db.admin.query(
      `INSERT INTO finance.expense (tenant_id, id, expense_no, expense_date, branch_id, account_id, payee, amount, tax_amount, input_tax_eligible, status, dup_key, payment_journal_id)
       VALUES ($1, $2, $3, $4::date, $5, $6, 'Test payee', $7::numeric, $8::numeric, $9, $10, $11, CASE WHEN $10 = 'PAID' THEN $2::uuid END)`,
      [
        w.tenantId,
        uuidv7(),
        `EXP-T${i}`,
        over.date ?? '2026-06-10',
        over.branch === undefined ? w.branchId : over.branch,
        account,
        over.amount,
        over.tax ?? '0',
        over.eligible ?? false,
        over.status,
        `dup-${i}`,
      ],
    );
  await expense({ amount: '100', tax: '18', eligible: false, status: 'APPROVED' }, 1); // 118: the tax is part of the cost
  await expense({ amount: '200', tax: '36', eligible: true, status: 'PAID' }, 2); // 200: the tax is claimed back
  await expense({ amount: '50', status: 'APPROVED', branch: null }, 3); // belongs to no branch
  await expense({ amount: '999', status: 'DRAFT' }, 4); // not approved yet
  await expense({ amount: '999', status: 'REVERSED' }, 5);
  await expense({ amount: '999', status: 'APPROVED', date: '2026-07-02' }, 6); // another month
  const b = await run(w, (tx) => branchComparison(tx, access(), R));
  const own = b.rows.find((x) => x.branchId === w.branchId)!;
  assert.equal(own.expenses, '318.00');
  const none = b.rows.find((x) => x.branchId === null)!;
  assert.equal(none.expenses, '50.00');
  assert.equal(none.rank, null, 'the row without a branch is not ranked');
  assert.equal(b.totals.expenses, '368.00', 'the total counts every approved and paid expense');
  assert.ok(b.notes.some((n) => n.includes('not assigned to a branch')));
  const limited = await run(w, (tx) => branchComparison(tx, access({ scope: [w.branchId] }), R));
  assert.equal(limited.rows.length, 1, 'a person limited to a branch does not see the unassigned row');
  assert.equal(limited.totals.expenses, '318.00');
  const quiet = await run(w, (tx) => branchComparison(tx, access(), { from: '2026-01-01', to: '2026-01-31' }));
  assert.equal(quiet.totals.expenses, '0.00', 'a month without expenses is a clean zero');
  assert.ok(quiet.rows.every((x) => x.branchId !== null));
});

test('audit trail report: filters, summary by area, and an empty result is an honest empty list', async () => {
  const { w } = await world('m13n');
  await history(w);
  await db.admin
    .query(
      `INSERT INTO shared.audit_event (tenant_id, id, actor_id, action, target_type, outcome, at) VALUES ($1, $2, $3, 'identity.role.update', 'identity.role', 'SUCCESS', now())`,
      [w.tenantId, uuidv7(), uuidv7()],
    )
    .catch(() => undefined);
  const day = (await q(w, `SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d`))[0]!.d as string;
  const a = await run(w, (tx) => auditReport(tx, { from: day, to: day }));
  assert.ok(Array.isArray(a.items));
  const none = await run(w, (tx) => auditReport(tx, { from: day, to: day, action: 'no.such.action' }));
  assert.equal(none.items.length, 0);
  await refused(
    run(w, (tx) => auditReport(tx, { actor: 'not-an-id' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => auditReport(tx, { action: "x'; drop table" })),
    'VALIDATION_FAILED',
  );
});

test('seasons: the default is flagged as an assumption, a franchise can set its own, a clash is refused, and the same season is compared across years', async () => {
  const { w } = await world('m13o');
  const d = await run(w, (tx) => getSeasonSettings(tx));
  assert.equal(d.assumption, true);
  assert.equal(d.version, 1);
  await refused(
    run(w, (tx) =>
      updateSeasonSettings(
        tx,
        {
          seasons: [
            { code: 'A', name: 'A one', startMonth: 1, endMonth: 6 },
            { code: 'B', name: 'B one', startMonth: 6, endMonth: 8 },
          ],
        },
        1,
      ),
    ),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => updateSeasonSettings(tx, { seasons: [{ code: 'KHARIF', name: 'Kharif', startMonth: 6, endMonth: 10 }] }, 5)),
    'STALE_VERSION',
  );
  const set = await run(w, (tx) =>
    updateSeasonSettings(
      tx,
      {
        seasons: [
          { code: 'KHARIF', name: 'Kharif', startMonth: 6, endMonth: 10 },
          { code: 'RABI', name: 'Rabi', startMonth: 11, endMonth: 3 },
        ],
      },
      1,
    ),
  );
  assert.equal(set.custom, true);
  assert.equal(set.version, 2);
  await refused(
    run(w, (tx) => updateSeasonSettings(tx, { seasons: [{ code: 'KHARIF', name: 'Kharif', startMonth: 6, endMonth: 10 }] }, 1)),
    'STALE_VERSION',
  );
  await history(w);
  const yearsBack = (await q(w, `SELECT extract(year FROM now())::int AS y`))[0]!.y as number;
  assert.ok(yearsBack >= 2026);
  const s = await run(w, (tx) => seasonalReport(tx, access(), { source: 'sales', by: 'category', years: 3 }));
  assert.equal(s.seasons.length, 2);
  const kharif = s.seasons.find((x) => x.code === 'KHARIF')!;
  assert.equal(kharif.totals.find((t) => t.year === 2026)?.value, 2170, 'June 2026 sales fall in Kharif 2026');
  assert.equal(s.seasons.find((x) => x.code === 'RABI')!.totals.length, 0);
  await refused(
    run(w, (tx) => seasonalReport(tx, access(), { season: 'ZAID' })),
    'VALIDATION_FAILED',
  );
  const p = await run(w, (tx) => seasonalReport(tx, access(), { source: 'purchases', by: 'supplier' }));
  assert.equal(p.source, 'purchases');
});

test("saved views: validated, compiled to parameterized SQL, owned and shared by role, run under the viewer's permissions", async () => {
  const { w } = await world('m13p');
  await history(w);
  const owner = access({ userId: uuidv7() });
  const def = {
    dataset: 'sales_lines',
    columns: ['product', 'quantity', 'value', 'margin'],
    groupBy: ['product'],
    filters: [{ field: 'date', op: 'gte', value: '2026-06-01' }],
    sort: [{ field: 'value', dir: 'desc' }],
    limit: 50,
  };
  const v = await run(w, (tx) => createView(tx, owner, { name: 'Margin by product', definition: def, sharedRoles: ['branch_manager'] }));
  assert.equal(v.mine, true);
  const out = await run(w, (tx) => runView(tx, owner, v.id));
  assert.equal(out.rows.length, 1);
  assert.equal(num(out.rows[0]!.value), 2170);
  assert.equal(num(out.rows[0]!.margin), 1670);
  await refused(
    run(w, (tx) => createView(tx, owner, { name: 'margin by product', definition: def })),
    'DUPLICATE',
  );
  // a manager the view is shared with can see it, but a margin column needs reports.financial, so it fails for them rather than leaking
  const mgr = access({ userId: uuidv7(), roles: ['branch_manager'], perms: ['reports.sales'] });
  assert.equal((await run(w, (tx) => listViews(tx, mgr))).length, 1);
  await refused(
    run(w, (tx) => runView(tx, mgr, v.id)),
    'VALIDATION_FAILED',
  );
  // a stranger sees nothing
  const stranger = access({ userId: uuidv7(), roles: ['cashier'] });
  assert.equal((await run(w, (tx) => listViews(tx, stranger))).length, 0);
  await refused(
    run(w, (tx) => runView(tx, stranger, v.id)),
    'NOT_FOUND',
  );
  await refused(
    run(w, (tx) => updateView(tx, mgr, v.id, { name: 'hijack' }, 1)),
    'FORBIDDEN',
  );
  // injection through values is parameterized, through field names is refused by the whitelist
  const inj = await run(w, (tx) =>
    runDefinition(tx, owner, {
      dataset: 'sales_lines',
      columns: ['product'],
      filters: [{ field: 'product', op: 'contains', value: "x'; DROP TABLE sales.invoice; --" }],
    }),
  );
  assert.equal(inj.rows.length, 0);
  await refused(
    run(w, (tx) => runDefinition(tx, owner, { dataset: 'sales_lines', columns: ['product; DROP TABLE sales.invoice'] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => runDefinition(tx, owner, { dataset: 'sales_lines', columns: ['product'], sort: [{ field: 'value', dir: 'asc' }] })),
    'VALIDATION_FAILED',
  );
  const stock = await run(w, (tx) => runDefinition(tx, owner, { dataset: 'stock', columns: ['product', 'quantity'], groupBy: ['product'] }));
  assert.equal(stock.rows.length, 1);
  const upd = await run(w, (tx) => updateView(tx, owner, v.id, { name: 'Margin by product v2' }, 1));
  assert.equal(upd.version, 2);
  await refused(
    run(w, (tx) => updateView(tx, owner, v.id, { name: 'again' }, 1)),
    'STALE_VERSION',
  );
  await run(w, (tx) => archiveView(tx, owner, v.id));
  assert.equal((await run(w, (tx) => listViews(tx, owner))).length, 0);
  const scoped = await run(w, (tx) => runDefinition(tx, access({ scope: [uuidv7()] }), { dataset: 'sales_lines', columns: ['product'] }));
  assert.equal(scoped.rows.length, 0, 'branch scope applies to a custom view too');
});

test('dashboards: tiles equal the reports, tiles the user may not see are left out, no data is "insufficient data", and the branch dashboard needs a branch', async () => {
  const { w } = await world('m13q');
  await history(w);
  const d = await run(w, (tx) => ownerDashboard(tx, access(), { ...R }));
  const tile = (id: string) => d.tiles.find((t) => t.id === id)!;
  assert.equal(tile('net_sales').value, '2170.00');
  assert.equal(tile('net_sales').state, 'OK');
  assert.equal(tile('bills').value, '3');
  assert.equal(tile('gross_margin').value, '1670.00');
  assert.equal(tile('low_stock_count').value, '1');
  assert.equal(tile('receivables_outstanding').state, 'NO_ACTIVITY', 'a real zero is not "insufficient data"');
  assert.equal(tile('cash_position').state, 'INSUFFICIENT_DATA', 'no cash or bank account is set up');
  assert.equal(tile('cash_position').value, null);
  assert.equal(d.topProducts[0]!.netSales, '2170.00');
  assert.ok(d.asOf);
  const limited = await run(w, (tx) => ownerDashboard(tx, access({ perms: ['reports.sales'] }), { ...R }));
  assert.ok(!limited.tiles.some((t) => t.id === 'gross_margin' || t.id === 'stock_value'), 'cost tiles are left out, not blanked');
  assert.ok(limited.tiles.some((t) => t.id === 'net_sales'));
  const today = await run(w, (tx) => ownerDashboard(tx, access(), { period: 'week' }));
  assert.equal(tile('net_sales').value === '2170.00', true);
  assert.equal(today.tiles.find((t) => t.id === 'net_sales')!.state, 'NO_ACTIVITY', 'nothing sold this week in the test data');
  await refused(
    run(w, (tx) => ownerDashboard(tx, access(), { period: 'decade' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => branchDashboard(tx, access(), {})),
    'VALIDATION_FAILED',
  );
  const b = await run(w, (tx) => branchDashboard(tx, access({ scope: [w.branchId] }), {}));
  assert.equal(b.branch.id, w.branchId);
  assert.equal(b.salesByHour.length, 24);
  assert.equal(b.tiles.find((t) => t.id === 'deliveries_pending')!.state, 'NO_ACTIVITY', 'no dispatched challan is a real zero');
  await refused(
    run(w, (tx) => branchDashboard(tx, access({ scope: [w.branchId] }), { branchId: uuidv7() })),
    'NOT_FOUND',
  );
});

test('platform dashboard: franchise counts and usage across the platform, from platform tables only', async () => {
  await world('m13r');
  const p = await withPlatform(db.platform, { actorId: uuidv7(), correlationId: 'm13' }, (tx) => platformDashboard(tx));
  assert.ok(p.franchises.total >= 1);
  assert.ok(p.franchises.active >= 1);
  assert.ok(Array.isArray(p.plans));
  assert.ok(p.unavailable.length >= 1, 'AI cost is stated as unavailable, not invented');
});

test('the sales projection never disagrees with the live lines: late bills, cancellations, returns and today are all picked up', async () => {
  const { w } = await world('m13s');
  const { inv1 } = await history(w);
  const total = async () => (await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'day' }))).totals.netSales;
  const live = async () =>
    (await q(w, `SELECT round(coalesce(sum(value),0),2)::text AS v FROM reporting.ds_sales_lines WHERE "date" BETWEEN '2026-06-01' AND '2026-06-30'`))[0]!
      .v as string;
  assert.equal(await total(), '2170.00');
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM reporting.sales_day`))[0]!.n) > 0, true, 'closed days are now in the projection');
  assert.equal(await total(), await live());
  // a bill entered late for a day that is already in the projection
  await fin(w, sale(w, {}, { qty: '1', unitPrice: '500' }));
  assert.equal(await total(), '2670.00');
  assert.equal(await total(), await live());
  // a cancellation of a closed day
  const extra = await fin(w, sale(w, {}, { qty: '1', unitPrice: '300' }));
  assert.equal(await total(), '2970.00');
  await run(w, (tx) => cancelInvoice(tx, extra.invoiceId, { reason: 'duplicate bill' }));
  assert.equal(await total(), '2670.00');
  // a return booked later against a closed day
  const line = (await run(w, (tx) => getInvoice(tx, inv1.invoiceId))).lines[0]!;
  await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: inv1.invoiceId, returnDate: D, reason: 'second return', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps(),
    ),
  );
  assert.equal(await total(), '1670.00');
  assert.equal(await total(), await live());
  // bills per product are exact from the projection; branch / day bill counts come from the customer projection
  const byProduct = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'product' }));
  assert.equal(byProduct.rows[0]!.bills, 4);
  assert.equal(byProduct.totals.bills, 4);
  const byBrand = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'brand' }));
  assert.equal(byBrand.rows[0]!.bills, null, 'a bill can hold several brands, so no count is invented');
  const byDay = await run(w, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'day' }));
  assert.equal(byDay.rows[0]!.bills, 4);
  // today is read live
  const day = (await q(w, `SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d`))[0]!.d as string;
  await fin(w, sale(w, { invoiceDate: day }, { qty: '1', unitPrice: '700' }));
  const t = await run(w, (tx) => salesAnalysis(tx, access(), { from: day, to: day, groupBy: 'product' }));
  assert.equal(t.totals.netSales, '700.00');
  assert.equal(t.totals.bills, 1);
  const dash = await run(w, (tx) => ownerDashboard(tx, access(), { period: 'today' }));
  assert.equal(dash.tiles.find((x) => x.id === 'net_sales')!.value, '700.00');
  // another franchise's projection is empty
  const { w: w2 } = await world('m13t');
  assert.equal((await run(w2, (tx) => salesAnalysis(tx, access(), { ...R, groupBy: 'day' }))).totals.netSales, '0.00');
});
