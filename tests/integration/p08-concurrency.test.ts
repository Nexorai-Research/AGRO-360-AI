import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import { createCustomer } from '#customer';
import { createReceipt, createTerm, customerOutstanding, getCreditAccount, setCreditLimit } from '#credit';
import { FULL_SALES_ACCESS, createSalesReturn, finalizeInvoice, getInvoice } from '#sales';
import type { FinalizeInvoiceCommand, SalesDeps } from '#sales';
import { NO_ACCESS, NO_LIMITS, approveOrder, createGrn, createOrder, createSupplier, receiveGrn, submitOrder } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 08 (section 11, concurrency): the core money and stock invariants under REAL parallel transactions on PostgreSQL.
// Each test fires several operations at once and checks the outcome against the books and the stock, not against a mock.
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
const num = (s: unknown): number => Number(s);
const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled').length;
const codes = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason?.code);
const deps: SalesDeps = { limit: async () => null };
let k = 0;
const sale = (w: World, over: Partial<FinalizeInvoiceCommand> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `p08-${++k}`,
  branchId: w.branchId,
  invoiceDate: D,
  tenders: [],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
  ...over,
}); // 2 x 1000 + 18 % GST = 2360 on credit

async function salesWorld(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '40', stockNew: '40' });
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
const onHand = async (w: World) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [w.warehouseId]))[0]!.n);

async function creditCustomer(w: World, mobile: string, limit: string) {
  const c = await run(w, (tx) => createCustomer(tx, { name: 'Parallel Farmer', mobile, village: 'Wadgaon' }));
  const term = await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  await run(w, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: limit, termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );
  return c;
}

test('simultaneous credit sales cannot jointly pass the credit limit: the customer ledger, the receivable and the stock agree', async () => {
  const w = await salesWorld('p8-lim');
  const c = await creditCustomer(w, '9200000001', '5000'); // room for two bills of 2360, not three
  const before = await onHand(w);
  const rs = await Promise.allSettled(Array.from({ length: 5 }, () => finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id }), FULL_SALES_ACCESS)));
  assert.equal(ok(rs), 2, `exactly two bills fit the limit; refusals: ${JSON.stringify(codes(rs))}`);
  assert.ok(
    codes(rs).every((x) => x === 'CREDIT_LIMIT_EXCEEDED'),
    `every refusal is the limit rule, got ${JSON.stringify(codes(rs))}`,
  );
  const outstanding = num(await run(w, (tx) => customerOutstanding(tx, c.id)));
  assert.equal(outstanding, 4720);
  assert.equal(num(await run(w, (tx) => partyBalance(tx, 'CUSTOMER', c.id))), 4720, 'sub-ledger = receivable');
  assert.equal(before - (await onHand(w)), 4, 'only the two accepted bills took stock (2 x 2); refused bills left none');
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM sales.invoice WHERE customer_id = $1`, [c.id]))[0]!.n, 2);
});

test('parallel retries of one idempotency key create one invoice, one journal and one stock deduction', async () => {
  const w = await salesWorld('p8-idem');
  const before = await onHand(w);
  const cmd = sale(w, { idempotencyKey: 'same-key', tenders: [{ mode: 'CASH', amount: '2360' }] });
  const rs = await Promise.allSettled(Array.from({ length: 6 }, () => finalizeInvoice(db.app, w.ctx, cmd, FULL_SALES_ACCESS)));
  const ids = new Set(
    rs.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<{ result: { invoiceId: string } }>).value.result.invoiceId),
  );
  assert.equal(ids.size, 1, 'every successful retry returns the same invoice');
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM sales.invoice`))[0]!.n, 1);
  assert.equal(before - (await onHand(w)), 2, 'stock left once');
  assert.equal(num(await run(w, (tx) => accountBalance(tx, '4010'))) !== 0, true, 'sales posted');
  const unbalanced = await q(
    w,
    `SELECT j.id FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit)`,
  );
  assert.equal(unbalanced.length, 0, 'every journal balances');
});

test('parallel returns of one invoice never return more than was sold, and the credit note value adds up to the invoice', async () => {
  const w = await salesWorld('p8-ret');
  const inv = (await finalizeInvoice(db.app, w.ctx, sale(w, { tenders: [{ mode: 'CASH', amount: '2360' }] }), FULL_SALES_ACCESS)).result;
  const line = (await run(w, (tx) => getInvoice(tx, inv.invoiceId))).lines[0]!;
  const before = await onHand(w);
  const one = () =>
    run(w, (tx) =>
      createSalesReturn(
        tx,
        { invoiceId: inv.invoiceId, returnDate: D, reason: 'wrong item', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '1' }] },
        undefined,
        FULL_SALES_ACCESS,
        deps,
      ),
    );
  const rs = await Promise.allSettled([one(), one(), one(), one()]);
  assert.equal(ok(rs), 2, `sold 2: exactly two returns of 1 succeed; refusals: ${JSON.stringify(codes(rs))}`);
  assert.ok(codes(rs).every((x) => x === 'RETURN_EXCEEDS_SOLD'));
  assert.equal((await onHand(w)) - before, 2, 'stock returned once per accepted return');
  const total = num((await q(w, `SELECT coalesce(sum(total),0)::text AS t FROM sales.sales_return WHERE invoice_id = $1`, [inv.invoiceId]))[0]!.t);
  assert.equal(total, 2360, 'returns add up to the invoice to the paisa');
});

test('parallel customer receipts: allocations never exceed what is due; the rest stays as an advance; the books agree', async () => {
  const w = await salesWorld('p8-rcpt');
  const c = await creditCustomer(w, '9200000002', '50000');
  await finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id }), FULL_SALES_ACCESS); // owes 2360
  const pay = () =>
    run(w, (tx) => createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: D, modeCode: 'UPI', amount: '2000', reference: 'U1' }));
  const rs = await Promise.allSettled([pay(), pay(), pay()]);
  assert.equal(ok(rs), 3, 'three receipts are three real payments');
  const allocated = num((await q(w, `SELECT coalesce(sum(amount),0)::text AS t FROM credit.receivable_entry WHERE kind = 'RECEIPT'`))[0]!.t);
  assert.equal(allocated, 2360, 'exactly the invoice is settled, never more');
  assert.equal(num(await run(w, (tx) => customerOutstanding(tx, c.id))), 0);
  // 3 x 2000 received, 2360 settled: 3640 is an on-account advance, so the customer sub-ledger is -3640
  assert.equal(num(await run(w, (tx) => partyBalance(tx, 'CUSTOMER', c.id))), -3640);
});

test('parallel goods receipts against one order never receive more than ordered; stock equals the accepted receipts', async () => {
  const base = await seedWorld(db, { code: 'p8-grn', stockOld: '0', stockNew: '0' });
  const w = { ...base, officer: uuidv7(), approver: uuidv7() };
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  const sup = await run(w, (tx) => createSupplier(tx, { name: 'Parallel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }), w.officer);
  const po0 = await run(
    w,
    (tx) =>
      createOrder(tx, {
        branchId: w.branchId,
        supplierId: sup.id,
        warehouseId: w.warehouseId,
        orderDate: '2026-06-01',
        lines: [{ skuId: w.skuId, qty: '10', rate: '1000' }],
      }),
    w.officer,
  );
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po0.id, undefined), w.officer);
  const po = await run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po0.id, {}, undefined), w.approver);
  const body = (batch: string) => ({
    poId: po.id,
    receiptDate: '2026-06-10',
    lines: [{ poLineId: po.lines[0]!.id, receivedQty: '6', batchNo: batch, mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
  });
  // two drafts of 6 against an order of 10 (tolerance is zero by default): only one can be posted
  const g1 = await run(w, (tx) => createGrn(tx, body('PA1')), w.officer);
  const g2 = await run(w, (tx) => createGrn(tx, body('PA2')), w.officer);
  const rs = await Promise.allSettled([run(w, (tx) => receiveGrn(tx, g1.id), w.officer), run(w, (tx) => receiveGrn(tx, g2.id), w.officer)]);
  assert.equal(ok(rs), 1, `one receipt posts, the other is refused: ${JSON.stringify(codes(rs))}`);
  assert.equal(await onHand(w as World), 6, 'stock = the one accepted receipt');
  const received = num(
    (await q(w, `SELECT coalesce(sum(received_qty),0)::text AS t FROM procurement.purchase_order_line WHERE po_id = $1`, [po.id]))[0]?.t ?? 0,
  );
  assert.ok(received <= 10, `received ${received} of 10 ordered`);
});
