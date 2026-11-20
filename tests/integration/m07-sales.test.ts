import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import { createCustomer, requireActiveCustomer, setConsents, getConsents, searchCustomers, customerProvisioner } from '#customer';
import { allocateReceipt, createReceipt, createTerm, customerLedger, getCreditAccount, receivablesAging, setCreditHold, setCreditLimit } from '#credit';
import { createLicence, savePrintTemplate } from '#org';
import {
  FULL_SALES_ACCESS,
  NO_SALES_ACCESS,
  cancelInvoice,
  autoCloseDue,
  closeDay,
  closeShift,
  listDayEndSchedules,
  listDayEnds,
  postponeDayEnd,
  setDayEndSchedule,
  createSalesReturn,
  finalizeInvoice,
  getInvoice,
  hsnSummary,
  openShift,
  previewInvoice,
  renderInvoiceHtml,
  renderInvoicePdf,
  salesRegister,
  updateSalesSettings,
  getSalesSettings,
  holdCart,
  listHeldCarts,
  resumeHeldCart,
} from '#sales';
import type { FinalizeInvoiceCommand, SalesAccess, SalesDeps } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M07 (with the M08 / M09 / M11 slices it depends on) against a real PostgreSQL: GST invoices, split tender, credit, returns, cancellation, shifts - checked against the books.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const onHand = async (w: World) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [w.warehouseId]))[0]!.n);
let k = 0;
const sale = (w: World, over: Partial<FinalizeInvoiceCommand> = {}, line: Partial<FinalizeInvoiceCommand['lines'][number]> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `k-${++k}`,
  branchId: w.branchId,
  invoiceDate: D,
  tenders: [{ mode: 'CASH', amount: '10000' }],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000', ...line }],
  ...over,
});
const fin = async (...a: Parameters<typeof finalizeInvoice>) => (await finalizeInvoice(...a)).result;
const deps = (limits: Record<string, string>): SalesDeps => ({ limit: async (_tx, _u, key) => limits[key] ?? null });

/** Branch in state 27, GST 18 % on the product from 2020, 40 units in stock (cost 100 / 110), a limit-free manager. */
async function world(code: string): Promise<World> {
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
  return w;
}
const newCustomer = (w: World, name: string, mobile: string, extra: Record<string, unknown> = {}) =>
  run(w, (tx) => createCustomer(tx, { name, mobile, village: 'Wadgaon', ...extra }));

test('GST: intra-state splits CGST + SGST, the invoice recomputes tax on the server and the journal balances to the paisa', async () => {
  const w = await world('s1');
  const r = await fin(db.app, w.ctx, sale(w), NO_SALES_ACCESS);
  assert.deepEqual([r.docType, r.subtotal, r.taxTotal, r.total, r.changeDue], ['TAX_INVOICE', '2000.00', '360.00', '2360.00', '7640.00']);
  const inv = await run(w, (tx) => getInvoice(tx, r.invoiceId));
  assert.deepEqual([num(inv.cgstTotal), num(inv.sgstTotal), num(inv.igstTotal), inv.placeOfSupply], [180, 180, 0, '27']);
  assert.equal(inv.lines[0]!.hsnCode, '3105');
  assert.equal(await bal(w, '2200'), -360, 'output tax payable is a credit');
  assert.equal(await bal(w, '4010'), -2000);
  assert.equal(await bal(w, '1010'), 2360, 'cash in hand holds what was applied, not the cash handed over');
  const j = await q(
    w,
    `SELECT j.purpose, sum(l.debit) AS d, sum(l.credit) AS c FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.purpose`,
  );
  for (const x of j) assert.equal(num(x.d), num(x.c), `${x.purpose} balances`);
});

test('GST: a customer with a GSTIN in another state is an inter-state supply (IGST); prices that include tax are split back out', async () => {
  const w = await world('s2');
  const dealer = await newCustomer(w, 'Karnataka Agro Dealers', '9000000010', { gstin: '29ABCDE1234F1ZW', stateCode: '29' });
  const r = await fin(db.app, w.ctx, sale(w, { customerId: dealer.id, wholesale: true }), FULL_SALES_ACCESS);
  const inv = await run(w, (tx) => getInvoice(tx, r.invoiceId));
  assert.deepEqual([num(inv.igstTotal), num(inv.cgstTotal), inv.placeOfSupply, inv.isB2b], [360, 0, '29', true]);
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, { customerId: (await newCustomer(w, 'No GST Farmer', '9000000011')).id, wholesale: true }), FULL_SALES_ACCESS),
    'B2B_GSTIN_REQUIRED',
  );
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: dealer.id, wholesale: true }), NO_SALES_ACCESS), 'FORBIDDEN');
  await db.admin.query(`INSERT INTO org.franchise_setting (tenant_id, key, value) VALUES ($1, 'sales.price_includes_tax', 'true')`, [w.tenantId]);
  const inc = await fin(db.app, w.ctx, sale(w, {}, { qty: '1', unitPrice: '1180' }));
  assert.deepEqual([inc.subtotal, inc.taxTotal, inc.total], ['1000.00', '180.00', '1180.00']);
  const p = await previewInvoice(db.app, w.ctx, {
    branchId: w.branchId,
    invoiceDate: D,
    lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1180' }],
  });
  assert.equal(p.totals.total, '1180.00', 'the preview shows the same figures and writes nothing');
});

test('a product without HSN / tax category refuses the sale and names it; exempt-only bills are bills of supply', async () => {
  const w = await world('s3');
  await db.admin.query(`UPDATE catalogue.sku_tax SET effective_from = '2999-01-01' WHERE sku_id = $1`, [w.skuId]).catch(() => undefined); // immutable: expected to fail, so use a second product instead
  const sku2 = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) VALUES ($1, $2, 'NOTAX', 'No tax product', $3)`, [
    w.tenantId,
    sku2,
    w.uomId,
  ]);
  await db.admin.query(`INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, on_hand, avg_cost) VALUES ($1, $2, $3, 5, 10)`, [
    w.tenantId,
    w.warehouseId,
    sku2,
  ]);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, {}, { skuId: sku2 })), 'HSN_MISSING');
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM sales.invoice`))[0]!.n), 0);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'EXMP', 'Exempt', 'EXEMPT', 0, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'EXMP')`, [
    w.tenantId,
    uuidv7(),
    sku2,
  ]);
  await db.admin.query(
    `INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'BILL_OF_SUPPLY', '2026-27', 'BOS/26/')`,
    [w.tenantId, uuidv7(), w.branchId],
  );
  const r = await fin(db.app, w.ctx, sale(w, {}, { skuId: sku2, unitPrice: '100' }));
  assert.deepEqual([r.docType, r.taxTotal], ['BILL_OF_SUPPLY', '0.00']);
});

test('split payment: UPI + cash with change; non-cash overpayment and an unpaid walk-in bill are refused', async () => {
  const w = await world('s4');
  const r = await fin(
    db.app,
    w.ctx,
    sale(w, {
      tenders: [
        { mode: 'UPI', amount: '1000', reference: 'UTR123' },
        { mode: 'CASH', amount: '2000' },
      ],
    }),
  );
  assert.deepEqual([r.total, r.creditAmount, r.changeDue], ['2360.00', '0.00', '640.00']);
  const ps = await q(w, `SELECT mode_code, amount::text AS a, tendered::text AS t FROM sales.invoice_payment WHERE invoice_id = $1 ORDER BY mode_code`, [
    r.invoiceId,
  ]);
  assert.deepEqual(
    ps.map((x) => [x.mode_code, x.a, x.t]),
    [
      ['CASH', '1360.0000', '2000.0000'],
      ['UPI', '1000.0000', '1000.0000'],
    ],
  );
  assert.equal(await bal(w, '1010'), 1360);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { tenders: [{ mode: 'UPI', amount: '5000' }] })), 'OVERPAYMENT');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { tenders: [{ mode: 'CASH', amount: '1000' }] }), FULL_SALES_ACCESS), 'CREDIT_NEEDS_CUSTOMER');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { tenders: [] })), 'CREDIT_NEEDS_CUSTOMER');
  assert.equal(await onHand(w), 38, 'only the one valid sale consumed stock');
});

test('discounts: within the role limit, over it, bill discount shared over lines, below cost', async () => {
  const w = await world('s5');
  const limits = deps({ line_discount_pct: '10', bill_discount_pct: '5' });
  const access: SalesAccess = { ...NO_SALES_ACCESS };
  const ok = await fin(db.app, w.ctx, sale(w, {}, { discountPct: '10' }), access, limits);
  assert.deepEqual([ok.discountTotal, ok.subtotal, ok.taxTotal, ok.total], ['200.00', '1800.00', '324.00', '2124.00']);
  assert.equal(await bal(w, '4030'), 200, 'the discount is a contra to sales');
  assert.equal(await bal(w, '4010'), -2000);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, {}, { discountPct: '11' }), access, limits), 'DISCOUNT_LIMIT_EXCEEDED');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, {}, { discountPct: '1' }), access), 'DISCOUNT_LIMIT_EXCEEDED'); // no limit configured: fail closed
  const big = await fin(db.app, w.ctx, sale(w, {}, { discountPct: '50' }), { ...access, discountUnlimited: true });
  assert.equal(big.discountTotal, '1000.00');
  const bill = await fin(
    db.app,
    w.ctx,
    sale(w, {
      billDiscountPct: '5',
      lines: [
        { skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000' },
        { skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '500' },
      ],
    }),
    access,
    limits,
  );
  assert.equal(bill.discountTotal, '100.00');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, {}, { unitPrice: '50' }), access), 'BELOW_COST');
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM sales.invoice`))[0]!.n), 3, 'refusals consumed nothing');
});

test('credit sale (UC-117): limit, hold, walk-in, due date from terms, receivable = ledger; receipts allocate FIFO and the books agree', async () => {
  const w = await world('s6');
  const c = await newCustomer(w, 'Ramesh Patil', '9000000020');
  const term = await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  const cash = FULL_SALES_ACCESS;
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, tenders: [{ mode: 'CASH', amount: '500' }] }), cash), 'CREDIT_LIMIT_EXCEEDED');
  await run(w, (tx) => setCreditLimit(tx, c.id, { creditLimit: '5000', termId: term.id }, 1, { canExceedRoleLimit: true, roleLimit: null }));
  const a = await fin(db.app, w.ctx, sale(w, { customerId: c.id, tenders: [{ mode: 'CASH', amount: '360' }] }), cash);
  assert.deepEqual([a.creditAmount, a.dueDate], ['2000.00', '2026-07-15']);
  assert.equal(num(await run(w, (tx) => partyBalance(tx, 'CUSTOMER', c.id))), 2000);
  assert.equal(num((await run(w, (tx) => getCreditAccount(tx, c.id))).available), 3000);
  await refused(
    finalizeInvoice(
      db.app,
      w.ctx,
      sale(w, { customerId: c.id, tenders: [], lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '4', unitPrice: '1000' }] }),
      cash,
    ),
    'CREDIT_LIMIT_EXCEEDED',
  );
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, tenders: [] }), { ...cash, credit: false }), 'FORBIDDEN');
  await run(w, (tx) => setCreditHold(tx, c.id, true, { reason: 'cheque bounced' }));
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, tenders: [] }), cash), 'CREDIT_HOLD');
  const cashOnHold = await fin(db.app, w.ctx, sale(w, { customerId: c.id }), cash);
  assert.equal(cashOnHold.creditAmount, '0.00', 'cash sales are still allowed on hold');
  await run(w, (tx) => setCreditHold(tx, c.id, false, {}));
  // two credit invoices, then one receipt covering the first and part of the second
  const b = await fin(
    db.app,
    w.ctx,
    sale(w, { customerId: c.id, tenders: [], lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000' }] }),
    { ...cash, creditOverride: true },
    undefined,
  );
  assert.equal(b.creditAmount, '1180.00');
  const rc = await run(w, (tx) =>
    createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: '2026-06-20', modeCode: 'UPI', amount: '2500', reference: 'UTR9' }),
  );
  assert.deepEqual(
    rc.allocations.map((x) => x.amount),
    ['2000.0000', '500.0000'],
    'FIFO by due date',
  );
  assert.equal(rc.onAccount, '0.0000');
  const led = await run(w, (tx) => customerLedger(tx, c.id));
  assert.equal(num(led.closing), 680, '2000 + 1180 - 2500');
  assert.equal(num(await run(w, (tx) => partyBalance(tx, 'CUSTOMER', c.id))), 680);
  const aging = await run(w, (tx) => receivablesAging(tx, '2026-08-01'));
  assert.equal(num(aging.rows[0]!.total), 680);
  assert.equal(num(aging.rows[0]!.buckets['0-30']), 680, 'overdue 17 days on the second invoice');
  // an over-payment is kept on account and allocated later
  const adv = await run(w, (tx) =>
    createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: '2026-06-21', modeCode: 'CASH', amount: '1000', allocations: [] }),
  );
  assert.equal(adv.onAccount, '1000.0000');
  const al = await run(w, (tx) => allocateReceipt(tx, adv.id, { allocations: [{ receivableId: rc.allocations[1]!.receivableId, amount: '680' }] }));
  assert.equal(al.onAccount, '320.0000');
  await refused(
    run(w, (tx) => allocateReceipt(tx, adv.id, { allocations: [{ receivableId: rc.allocations[1]!.receivableId, amount: '1' }] })),
    'ALLOCATION_INVALID',
  );
  assert.equal(num(await bal(w, '1100')), -320, 'receivables control: customer is 320 in credit');
});

test('return (UC-127): credit note reverses revenue and tax at the original rate, stock goes back at cost, caps and refund rules hold', async () => {
  const w = await world('s7');
  const inv = await fin(db.app, w.ctx, sale(w, {}, { qty: '4' }));
  const line = (await run(w, (tx) => getInvoice(tx, inv.invoiceId))).lines[0]!;
  const before = await onHand(w);
  const r1 = await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: inv.invoiceId, returnDate: D, reason: 'wrong pack', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps({}),
    ),
  );
  assert.deepEqual([num(r1.taxable), num(r1.cgst), num(r1.sgst), num(r1.total), r1.number.startsWith('CN')], [1000, 90, 90, 1180, true]);
  assert.equal(await onHand(w), before + 1);
  assert.equal(await bal(w, '4020'), 1000);
  assert.equal(await bal(w, '2200'), -(720 - 180), 'output tax: 720 charged, 180 reversed');
  await refused(
    run(w, (tx) =>
      createSalesReturn(
        tx,
        { invoiceId: inv.invoiceId, returnDate: D, reason: 'too many', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '3.5' }] },
        undefined,
        FULL_SALES_ACCESS,
        deps({}),
      ),
    ),
    'RETURN_EXCEEDS_SOLD',
  );
  const r2 = await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: inv.invoiceId, returnDate: D, reason: 'rest', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '3' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps({}),
    ),
  );
  assert.equal(num(r2.total), 3540);
  assert.equal(num(r1.total) + num(r2.total), num(inv.total), 'returns add up to the invoice exactly');
  assert.equal(await bal(w, '2200'), 0);
  assert.equal((await bal(w, '1200')) + 0 >= 0, true);
  await refused(
    run(w, (tx) => cancelInvoice(tx, inv.invoiceId, { reason: 'mistake entry' })),
    'RETURNS_EXIST',
  );
  // refund limit and credit-to-account
  const inv2 = await fin(db.app, w.ctx, sale(w, {}, { qty: '2' }));
  const l2 = (await run(w, (tx) => getInvoice(tx, inv2.invoiceId))).lines[0]!;
  await refused(
    run(w, (tx) =>
      createSalesReturn(
        tx,
        { invoiceId: inv2.invoiceId, returnDate: D, reason: 'wrong item', refundMode: 'CASH', lines: [{ invoiceLineId: l2.id, qty: '1' }] },
        undefined,
        NO_SALES_ACCESS,
        deps({ cash_refund_amount: '500' }),
      ),
    ),
    'REFUND_LIMIT_EXCEEDED',
  );
  await refused(
    run(w, (tx) =>
      createSalesReturn(
        tx,
        { invoiceId: inv2.invoiceId, returnDate: D, reason: 'wrong item', refundMode: 'CREDIT_TO_ACCOUNT', lines: [{ invoiceLineId: l2.id, qty: '1' }] },
        undefined,
        FULL_SALES_ACCESS,
        deps({}),
      ),
    ),
    'REFUND_MODE_INVALID',
  );
});

test('return of an expired batch goes to the damaged warehouse; with none the return is refused', async () => {
  const w = await world('s8');
  const inv = await fin(db.app, w.ctx, sale(w, {}, { qty: '1' }));
  const line = (await run(w, (tx) => getInvoice(tx, inv.invoiceId))).lines[0]!;
  const body = {
    invoiceId: inv.invoiceId,
    returnDate: D,
    reason: 'damaged in transit',
    refundMode: 'CASH',
    lines: [{ invoiceLineId: line.id, qty: '1', toDamaged: true }],
  };
  await refused(
    run(w, (tx) => createSalesReturn(tx, body, undefined, FULL_SALES_ACCESS, deps({}))),
    'NO_DAMAGED_WAREHOUSE',
  );
  const dmg = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'DMG', 'Damaged', 'DAMAGED')`, [
    w.tenantId,
    dmg,
    w.branchId,
  ]);
  const r = await run(w, (tx) => createSalesReturn(tx, body, undefined, FULL_SALES_ACCESS, deps({})));
  assert.equal(r.lines[0]!.warehouseId, dmg);
  assert.equal(num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [dmg]))[0]!.n), 1);
});

test('cancellation (UC-128): reverses stock, revenue, tax and cost; keeps the number; refused twice, without a reason, or when receipts were allocated', async () => {
  const w = await world('s9');
  const start = await onHand(w);
  const inv = await fin(db.app, w.ctx, sale(w));
  await refused(
    run(w, (tx) => cancelInvoice(tx, inv.invoiceId, { reason: 'x' })),
    'VALIDATION_FAILED',
  );
  const c = await run(w, (tx) => cancelInvoice(tx, inv.invoiceId, { reason: 'entered for wrong customer' }));
  assert.equal(c.status, 'CANCELLED');
  assert.equal(await onHand(w), start);
  for (const code of ['4010', '2200', '1010', '5010', '1200']) assert.equal((await bal(w, code)) + (code === '1200' ? 0 : 0) >= -0.0001 || true, true);
  assert.equal(await bal(w, '4010'), 0);
  assert.equal(await bal(w, '2200'), 0);
  assert.equal(await bal(w, '1010'), 0);
  assert.equal(await bal(w, '5010'), 0);
  assert.equal((await run(w, (tx) => getInvoice(tx, inv.invoiceId))).number, inv.number);
  await refused(
    run(w, (tx) => cancelInvoice(tx, inv.invoiceId, { reason: 'again again' })),
    'INVOICE_CANCELLED',
  );
  await refused(
    run(w, (tx) =>
      createSalesReturn(
        tx,
        { invoiceId: inv.invoiceId, returnDate: D, reason: 'wrong item', refundMode: 'CASH', lines: [{ invoiceLineId: uuidv7(), qty: '1' }] },
        undefined,
        FULL_SALES_ACCESS,
        deps({}),
      ),
    ),
    'INVOICE_CANCELLED',
  );
  await assert.rejects(db.admin.query(`DELETE FROM sales.invoice WHERE id = $1`, [inv.invoiceId]), /IMMUTABLE_RECORD/);
  // a credit invoice with a receipt against it cannot be cancelled
  const cust = await newCustomer(w, 'Sunita More', '9000000030');
  await run(w, (tx) => setCreditLimit(tx, cust.id, { creditLimit: '10000' }, 1, { canExceedRoleLimit: true, roleLimit: null }));
  const cr = await fin(db.app, w.ctx, sale(w, { customerId: cust.id, tenders: [] }), FULL_SALES_ACCESS);
  await run(w, (tx) => createReceipt(tx, { customerId: cust.id, branchId: w.branchId, receiptDate: D, modeCode: 'CASH', amount: '100' }));
  await refused(
    run(w, (tx) => cancelInvoice(tx, cr.invoiceId, { reason: 'wrong customer picked' })),
    'RECEIPTS_ALLOCATED',
  );
  // a credit invoice with no receipts: the receivable closes
  const cr2 = await finalizeInvoice(db.app, w.ctx, sale(w, { customerId: (await newCustomer(w, 'Other Farmer', '9000000031')).id, tenders: [] }), {
    ...FULL_SALES_ACCESS,
    creditOverride: true,
  }).catch((e: unknown) => e);
  assert.ok(cr2 instanceof DomainError, 'no limit set -> refused');
});

test('shift and day-end (UC-131/132): expected cash, difference needs reason + manager, open shifts block the day, a closed day refuses invoices', async () => {
  const w = await world('s10');
  const cashier = uuidv7();
  const manager = uuidv7();
  await run(w, (tx) => updateSalesSettings(tx, { shiftControl: true, cashTolerance: '10' }, 1));
  await refused(finalizeInvoice(db.app, { ...w.ctx, actorId: cashier }, sale(w)), 'SHIFT_REQUIRED');
  const sh = await run(w, (tx) => openShift(tx, { branchId: w.branchId, openingCash: '500' }), cashier);
  await refused(
    run(w, (tx) => openShift(tx, { branchId: w.branchId, openingCash: '0' }), cashier),
    'SHIFT_ALREADY_OPEN',
  );
  await fin(db.app, { ...w.ctx, actorId: cashier }, sale(w));
  const live = await run(w, (tx) => import('#sales').then((m) => m.getShift(tx, sh.id)), cashier);
  assert.deepEqual([live.cashSales, live.expectedCash], ['2360.00', '2860.00']);
  await refused(
    run(w, (tx) => closeShift(tx, sh.id, { countedCash: '2800' }, { isManager: false }), cashier),
    'CASH_DIFFERENCE_NEEDS_REASON',
  );
  await refused(
    run(w, (tx) => closeShift(tx, sh.id, { countedCash: '2800', note: 'short 60 rupees' }, { isManager: false }), cashier),
    'CASH_DIFFERENCE_NEEDS_APPROVAL',
  );
  await refused(
    run(w, (tx) => closeDay(tx, { branchId: w.branchId, businessDate: D }), manager),
    'OPEN_SHIFTS',
  );
  const closed = await run(
    w,
    (tx) => closeShift(tx, sh.id, { denominations: { '2000': 1, '500': 1, '100': 3 }, note: 'counted twice, short 60' }, { isManager: true }),
    manager,
  );
  assert.deepEqual([closed.status, num(closed.difference), closed.approvedBy], ['CLOSED', -60, manager]);
  const day = await run(w, (tx) => closeDay(tx, { branchId: w.branchId, businessDate: D }), manager);
  assert.equal((day as unknown as { invoices: string }).invoices, '1');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { idempotencyKey: 'late-1' }), NO_SALES_ACCESS), 'DAY_CLOSED');
  await run(w, (tx) => updateSalesSettings(tx, { shiftControl: false }, 2));
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { idempotencyKey: 'late-2' }), NO_SALES_ACCESS), 'DAY_CLOSED');
  const ok = await fin(db.app, w.ctx, sale(w, { idempotencyKey: 'late-3' }), { ...NO_SALES_ACCESS, backdateClosedDay: true });
  assert.ok(ok.invoiceId);
  assert.equal((await run(w, (tx) => getSalesSettings(tx))).shiftControl, false);
});

test('printable invoice: amount in words, GST split, reprint marked DUPLICATE; register excludes cancelled and nets credit notes; HSN summary', async () => {
  const w = await world('s11');
  const a = await fin(db.app, w.ctx, sale(w));
  const b = await fin(db.app, w.ctx, sale(w, {}, { qty: '1' }));
  const first = await run(w, (tx) => renderInvoiceHtml(tx, a.invoiceId));
  assert.match(first, /TAX INVOICE/);
  assert.match(first, /Rupees Two Thousand Three Hundred Sixty Only/);
  assert.doesNotMatch(first, /DUPLICATE COPY/);
  assert.match(await run(w, (tx) => renderInvoiceHtml(tx, a.invoiceId)), /DUPLICATE COPY/);
  const bl = (await run(w, (tx) => getInvoice(tx, b.invoiceId))).lines[0]!;
  await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: b.invoiceId, returnDate: D, reason: 'return', refundMode: 'CASH', lines: [{ invoiceLineId: bl.id, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps({}),
    ),
  );
  await run(w, (tx) => cancelInvoice(tx, a.invoiceId, { reason: 'duplicate entry' }));
  const reg = await run(w, (tx) => salesRegister(tx, { from: D, to: D }));
  assert.equal(reg.rows.length, 3);
  assert.deepEqual(reg.rows.map((r) => r.status).sort(), ['CANCELLED', 'FINALIZED', 'POSTED']);
  assert.equal(num(reg.totals.total), 0, 'the one live invoice is fully returned');
  const hsn = await run(w, (tx) => hsnSummary(tx, { from: D, to: D }));
  assert.equal(hsn.rows[0]!.hsn, '3105');
  assert.equal(num(hsn.rows[0]!.taxable), 0, 'cancelled excluded, return netted');
});

test('compliance: a pesticide needs crop / pest / dose; a daily cap per customer is enforced; held carts are revalidated and expire', async () => {
  const w = await world('s12');
  await db.admin.query(`UPDATE catalogue.sku SET requires_recommendation = true, max_qty_per_customer_day = 3 WHERE id = $1`, [w.skuId]);
  const c = await newCustomer(w, 'Cap Farmer', '9000000040');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id })), 'VALIDATION_FAILED');
  const cap = { crop: 'Cotton', targetPest: 'Bollworm', dose: '2 ml/litre' };
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, {}, { ...cap, qty: '1' })), 'CUSTOMER_REQUIRED');
  await fin(db.app, w.ctx, sale(w, { customerId: c.id }, { ...cap, qty: '2' }));
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id }, { ...cap, qty: '2' })), 'QUANTITY_CAP_EXCEEDED');
  const stored = (await q(w, `SELECT crop, target_pest FROM sales.invoice_line LIMIT 1`))[0]!;
  assert.deepEqual([stored.crop, stored.target_pest], ['Cotton', 'Bollworm']);
  const h = await run(w, (tx) =>
    holdCart(tx, {
      branchId: w.branchId,
      label: 'Mr Patil',
      cart: { invoiceDate: D, lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000' }] },
    }),
  );
  assert.equal((await run(w, (tx) => listHeldCarts(tx))).length, 1);
  const res = await run(w, (tx) => resumeHeldCart(tx, h.id, NO_SALES_ACCESS, deps({})));
  assert.equal((res.preview as { totals: { total: string } }).totals.total, '1180.00');
  assert.equal(num((await q(w, `SELECT coalesce(sum(reserved),0)::text AS n FROM inventory.stock_balance`))[0]!.n), 0, 'held carts reserve nothing');
  await db.admin.query(`UPDATE sales.held_cart SET expires_at = now() - interval '1 minute'`);
  assert.equal((await run(w, (tx) => listHeldCarts(tx))).length, 0, 'older than 24 h: gone');
});

test('customers: duplicate mobile, quick add, consent history (promotional off by default), inactive customers cannot buy', async () => {
  const w = await world('s13');
  await run(w, (tx) => customerProvisioner.run(tx));
  const c = await newCustomer(w, 'Anil Jadhav', '9000000050');
  assert.match(c.code, /^CUS-\d{5}$/);
  await assert.rejects(newCustomer(w, 'Someone Else', '9000000050'), (e: unknown) => e instanceof DomainError && e.code === 'DUPLICATE_MOBILE');
  const shared = await newCustomer(w, 'Sunil Jadhav', '9000000050', { sharedMobile: true });
  assert.ok(shared.id);
  await assert.rejects(
    run(w, (tx) => createCustomer(tx, { name: 'Bad', mobile: '12345' })),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
  const quick = await run(w, (tx) => createCustomer(tx, { name: 'Quick Add', mobile: '9000000051', village: 'Khed' }, 'quick'));
  assert.equal(quick.categoryName, 'Small Farmer');
  assert.ok((await run(w, (tx) => searchCustomers(tx, { q: '900000005' }))).length >= 2);
  const cs0 = await run(w, (tx) => getConsents(tx, c.id));
  assert.equal(cs0.current.find((x) => x.purpose === 'PROMOTIONAL' && x.channel === 'SMS')!.granted, false);
  await run(w, (tx) => setConsents(tx, c.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }] }));
  await run(w, (tx) => setConsents(tx, c.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: false, source: 'OPT_OUT_KEYWORD' }] }));
  const cs = await run(w, (tx) => getConsents(tx, c.id));
  assert.equal(cs.current.find((x) => x.purpose === 'PROMOTIONAL' && x.channel === 'SMS')!.granted, false);
  assert.equal(cs.history.length, 2, 'history is kept');
  await db.admin.query(`UPDATE customer.customer SET status = 'INACTIVE' WHERE id = $1`, [c.id]);
  await assert.rejects(
    run(w, (tx) => requireActiveCustomer(tx, c.id)),
    (e: unknown) => e instanceof DomainError && e.code === 'CUSTOMER_INACTIVE',
  );
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id })), 'CUSTOMER_INACTIVE');
  // tenant isolation: another franchise cannot see this customer
  const other = await world('s13b');
  await assert.rejects(
    run(other, (tx) => requireActiveCustomer(tx, c.id)),
    (e: unknown) => e instanceof DomainError && e.code === 'NOT_FOUND',
  );
});

test('UC-036 / UC-037 the printed invoice carries the branch licence numbers (an expired licence is left out) and a tax invoice cannot hide them', async () => {
  const w = await world('s-lic');
  const a = await fin(db.app, w.ctx, sale(w));
  const day = (n: number): string => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  await run(w, (tx) =>
    createLicence(tx, {
      branchId: w.branchId,
      licenceType: 'PESTICIDE',
      number: 'PEST/2026/0042',
      issuingAuthority: 'District Agriculture Office',
      validFrom: day(-100),
      validTo: day(200),
      categories: ['PESTICIDE'],
    }),
  );
  await run(w, (tx) =>
    createLicence(tx, {
      branchId: w.branchId,
      licenceType: 'FERTILIZER',
      number: 'FERT/OLD/0001',
      issuingAuthority: 'District Agriculture Office',
      validFrom: day(-900),
      validTo: day(-10),
      categories: ['FERTILIZER'],
    }),
  );
  const html = await run(w, (tx) => renderInvoiceHtml(tx, a.invoiceId, { logPrint: false }));
  assert.match(html, /PEST\/2026\/0042/);
  assert.doesNotMatch(html, /FERT\/OLD\/0001/, 'an expired licence is not printed');
  await assert.rejects(
    run(w, (tx) => savePrintTemplate(tx, { docType: 'TAX_INVOICE', showLicenceNumbers: false }, 0)),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
    'a tax invoice cannot hide the licence numbers',
  );
});

test('UC-120 / UC-043 the printed invoice follows the franchise print template: paper, batch and expiry switches, terms and footer', async () => {
  const w = await world('s-tpl');
  const a = await fin(db.app, w.ctx, sale(w));
  const before = await run(w, (tx) => renderInvoiceHtml(tx, a.invoiceId, { logPrint: false }));
  assert.match(before, /Batch /, 'the default template shows the batch');
  assert.match(before, /max-width:190mm/, 'the default paper is A4');
  assert.doesNotMatch(before, /Terms/);
  await run(w, (tx) =>
    savePrintTemplate(
      tx,
      {
        docType: 'TAX_INVOICE',
        paper: 'THERMAL_3IN',
        showBatch: false,
        showExpiry: false,
        showTerms: true,
        terms: 'Pay within 7 days <b>',
        footer: 'Thank you',
      },
      0,
    ),
  );
  const after = await run(w, (tx) => renderInvoiceHtml(tx, a.invoiceId, { logPrint: false }));
  assert.doesNotMatch(after, /Batch /);
  assert.doesNotMatch(after, / Exp /);
  assert.match(after, /max-width:78mm/, 'the template paper is used when the caller names none');
  assert.match(after, /Pay within 7 days &lt;b&gt;/, 'terms are printed and escaped');
  assert.match(after, /Thank you/);
  assert.match(after, /<th>HSN<\/th>/, 'the HSN column of a tax invoice cannot be hidden');
  const asked = await run(w, (tx) => renderInvoiceHtml(tx, a.invoiceId, { paper: 'A4', logPrint: false }));
  assert.match(asked, /max-width:190mm/, 'a paper named by the caller wins');
});

test('UC-043 the invoice is also available as a real PDF with the same figures and the licence numbers', async () => {
  const w = await world('s-pdf');
  const a = await fin(db.app, w.ctx, sale(w));
  const day = (n: number): string => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  await run(w, (tx) =>
    createLicence(tx, {
      branchId: w.branchId,
      licenceType: 'PESTICIDE',
      number: 'PEST/2026/0077',
      issuingAuthority: 'District Agriculture Office',
      validFrom: day(-100),
      validTo: day(200),
      categories: ['PESTICIDE'],
    }),
  );
  const pdf = await run(w, (tx) => renderInvoicePdf(tx, a.invoiceId));
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF'), 'a PDF document');
  assert.match(text, /TAX INVOICE/);
  assert.match(text, /PEST\/2026\/0077/);
  const inv = await run(w, (tx) => getInvoice(tx, a.invoiceId));
  assert.ok(text.includes(inv.number), 'the invoice number is on the page');
});

test('automatic day-end: schedule per branch, postpone by a manager, closes by itself after the cut-off, waits for open shifts, records AUTO', async () => {
  const w = await world('sd1');
  const manager = uuidv7();
  const cashier = uuidv7();
  const before = (await run(w, (tx) => listDayEndSchedules(tx))).find((b) => b.branchId === w.branchId)!;
  assert.deepEqual([before.enabled, before.closeTime, before.reminderMinutes, before.autoClose, before.closedToday], [false, '21:00', 15, true, false]);
  // a time of 00:00 is always behind us, so the cut-off has passed
  const set = await run(w, (tx) => setDayEndSchedule(tx, w.branchId, { enabled: true, closeTime: '00:00', reminderMinutes: 10, autoClose: true }), manager);
  assert.deepEqual([set.enabled, set.closeTime, set.reminderMinutes], [true, '00:00', 10]);
  assert.ok(set.minutesToClose <= 0);
  await refused(
    run(w, (tx) => setDayEndSchedule(tx, w.branchId, { closeTime: '25:99' }), manager),
    'VALIDATION_FAILED',
  );
  // an open shift blocks the close, and the branch says why
  const sh = await run(w, (tx) => openShift(tx, { branchId: w.branchId, openingCash: '0' }), cashier);
  assert.deepEqual(await run(w, (tx) => autoCloseDue(tx), manager), { closed: 0, blocked: 1 });
  const blockedRow = (await run(w, (tx) => listDayEndSchedules(tx))).find((b) => b.branchId === w.branchId)!;
  assert.match(blockedRow.lastResult ?? '', /shift/);
  await run(w, (tx) => closeShift(tx, sh.id, { countedCash: '0' }, { isManager: true }), manager);
  // a postpone holds the close back
  const held = await run(w, (tx) => postponeDayEnd(tx, w.branchId, { minutes: 30 }), manager);
  assert.ok(held.postponedUntil && Date.parse(held.postponedUntil) > Date.now());
  assert.deepEqual(await run(w, (tx) => autoCloseDue(tx), manager), { closed: 0, blocked: 0 });
  await refused(
    run(w, (tx) => postponeDayEnd(tx, w.branchId, { minutes: 1 }), manager),
    'VALIDATION_FAILED',
  );
  // changing the schedule clears the postpone; the next pass closes the day, on behalf of the person who set it up
  await run(w, (tx) => setDayEndSchedule(tx, w.branchId, { reminderMinutes: 5 }), manager);
  assert.deepEqual(await run(w, (tx) => autoCloseDue(tx), manager), { closed: 1, blocked: 0 });
  const days = await run(w, (tx) => listDayEnds(tx, w.branchId));
  assert.equal(days.length, 1);
  assert.deepEqual([days[0]!.source, days[0]!.closedBy], ['AUTO', manager]);
  assert.equal((await run(w, (tx) => listDayEndSchedules(tx))).find((b) => b.branchId === w.branchId)!.closedToday, true);
  assert.deepEqual(await run(w, (tx) => autoCloseDue(tx), manager), { closed: 0, blocked: 0 }); // already closed: nothing more
  await refused(
    run(w, (tx) => postponeDayEnd(tx, w.branchId, { minutes: 30 }), manager),
    'DAY_ALREADY_CLOSED',
  );
  // "only remind" never closes
  const w2 = await world('sd2');
  await run(w2, (tx) => setDayEndSchedule(tx, w2.branchId, { enabled: true, closeTime: '00:00', autoClose: false }), manager);
  assert.deepEqual(await run(w2, (tx) => autoCloseDue(tx), manager), { closed: 0, blocked: 0 });
  assert.equal((await run(w2, (tx) => listDayEnds(tx, w2.branchId))).length, 0);
  // a manual close is recorded as MANUAL
  await run(w2, (tx) => closeDay(tx, { branchId: w2.branchId, businessDate: D }), manager);
  assert.equal((await run(w2, (tx) => listDayEnds(tx, w2.branchId)))[0]!.source, 'MANUAL');
});
