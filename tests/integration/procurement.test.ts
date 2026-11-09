import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import {
  NO_ACCESS,
  NO_LIMITS,
  addBank,
  allocateAdvance,
  approveGrnException,
  approveOrder,
  cancelOrder,
  closeOrder,
  createBill,
  createGrn,
  createOrder,
  createPayment,
  createReturn,
  createSupplier,
  directPurchase,
  getBill,
  getGrn,
  getOrder,
  getSupplier,
  listBanks,
  listSuppliers,
  overrideVariance,
  payablesAging,
  payablesReconciliation,
  grniReport,
  pendingLines,
  postBill,
  priceHistory,
  purchaseRegister,
  receiveGrn,
  registerCsv,
  rejectOrder,
  reverseGrn,
  reviseOrder,
  sendOrder,
  setSupplierStatus,
  submitOrder,
  supplierLedger,
  updateOrder,
  updateSettings,
  verifyBank,
} from '#procurement';
import type { ProcurementDeps } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 against a real PostgreSQL: supplier master, order lifecycle, receipts, three-way match, returns, payments, ledger and registers - the numbers are checked against the books.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

interface PW extends World {
  quarantineId: string;
  supplierId: string;
  officer: string; // creates orders / receipts
  approver: string;
  accountant: string;
}
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) => withTenant(db.app, actor ? as(w, actor) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const supplierBal = (w: World, id: string) => run(w, (tx) => partyBalance(tx, 'SUPPLIER', id)).then(num);
const onHand = async (w: World, warehouseId: string) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [warehouseId]))[0]!.n);

/** A franchise with stock-less SKU (batch + expiry tracked, GST 5 %), a quarantine warehouse, branch state 27 and one active supplier in state 27. */
async function world(code: string, opts: { supplierState?: string } = {}): Promise<PW> {
  const base = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  const w: PW = { ...base, quarantineId: uuidv7(), supplierId: '', officer: uuidv7(), approver: uuidv7(), accountant: uuidv7() };
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'QRN', 'Quarantine', 'QUARANTINE')`, [
    w.tenantId,
    w.quarantineId,
    w.branchId,
  ]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  const s = await run(
    w,
    (tx) =>
      createSupplier(tx, {
        name: 'Coromandel Agro Pvt Ltd',
        gstin: (opts.supplierState ?? '27') === '29' ? '29AAACC1234F1Z4' : '27AAACC1234F1Z8',
        stateCode: opts.supplierState ?? '27',
        creditDays: 30,
      }),
    w.officer,
  );
  w.supplierId = s.id;
  return w;
}
const order = (w: PW, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
  branchId: w.branchId,
  supplierId: w.supplierId,
  warehouseId: w.warehouseId,
  orderDate: '2026-06-01',
  lines: [{ skuId: w.skuId, qty: '10', rate: '1000', ...line }],
  ...over,
});
/** An APPROVED order (created by the officer, approved by another user). */
async function approvedOrder(w: PW, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) {
  const po = await run(w, (tx) => createOrder(tx, order(w, over, line)), w.officer);
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined), w.officer);
  return run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.approver);
}
const grnBody = (po: { id: string; lines: { id: string }[] }, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
  poId: po.id,
  receiptDate: '2026-06-10',
  lines: [{ poLineId: po.lines[0]!.id, receivedQty: '6', batchNo: 'BA1', mfgDate: '2026-06-01', expiryDate: '2028-06-01', ...line }],
  ...over,
});
async function receipt(w: PW, po: { id: string; lines: { id: string }[] }, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) {
  const g = await run(w, (tx) => createGrn(tx, grnBody(po, over, line)), w.officer);
  return run(w, (tx) => receiveGrn(tx, g.id), w.officer);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
test('supplier master: GSTIN must match the state, duplicates warn until confirmed, opening balance posts a journal and the ledger starts there (UC-091)', async () => {
  const w = await world('p-sup');
  await refused(
    run(w, (tx) => createSupplier(tx, { name: 'Wrong State Traders', gstin: '29AAACC1234F1Z4', stateCode: '27' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createSupplier(tx, { name: 'Bad GSTIN', gstin: 'NOTAGSTIN', stateCode: '27' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27' })),
    'DUPLICATE_WARNING',
  );
  const dup = await run(w, (tx) => createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', confirmDuplicate: true }));
  assert.match(dup.code, /^SUP-\d{5}$/);
  const unreg = await run(w, (tx) => createSupplier(tx, { name: 'Local Wholesaler', stateCode: '27', type: 'WHOLESALER' }));
  assert.equal(unreg.gstin, null, 'an unregistered supplier is allowed (UC-091)');

  const withOpening = await run(w, (tx) =>
    createSupplier(tx, {
      name: 'Opening Co',
      stateCode: '27',
      creditDays: 15,
      openingBalance: '25000',
      openingBalanceDate: '2026-04-01',
      openingBranchId: w.branchId,
    }),
  );
  assert.equal(await supplierBal(w, withOpening.id), 25000);
  assert.equal(await bal(w, '2010'), -25000 - 0, 'payables credited by the opening balance');
  const led = await run(w, (tx) => supplierLedger(tx, withOpening.id));
  assert.equal(led.entries.length, 1);
  assert.equal(led.entries[0]!.document, 'Opening balance');
  assert.equal(num(led.closing), 25000);
  assert.equal(num(led.outstandingBills), 25000, 'ledger balance equals the outstanding on the supplier');
  await refused(
    run(w, (tx) => createSupplier(tx, { name: 'Needs Branch', stateCode: '27', openingBalance: '100' })),
    'VALIDATION_FAILED',
  );

  const blocked = await run(w, (tx) => setSupplierStatus(tx, unreg.id, { status: 'BLOCKED', reason: 'quality complaints' }));
  assert.equal(blocked.status, 'BLOCKED');
  await refused(
    run(w, (tx) => createOrder(tx, order(w, { supplierId: unreg.id }))),
    'SUPPLIER_BLOCKED',
  );
  assert.equal((await run(w, (tx) => listSuppliers(tx, { q: 'opening' }))).length, 1);
  assert.equal((await run(w, (tx) => getSupplier(tx, withOpening.id))).creditDays, 15);
});

test('supplier bank accounts: masked, IFSC checked, verified by a different user, and only a verified account can be paid (UC-092)', async () => {
  const w = await world('p-bank');
  await refused(
    run(w, (tx) => addBank(tx, w.supplierId, { accountName: 'Coromandel', accountNo: '1234567890', ifsc: 'HDFC1234567' }, NO_ACCESS)),
    'VALIDATION_FAILED',
  );
  const b = await run(w, (tx) => addBank(tx, w.supplierId, { accountName: 'Coromandel', accountNo: '1234567890', ifsc: 'HDFC0001234' }, NO_ACCESS), w.officer);
  assert.equal(b.status, 'PENDING');
  assert.equal(b.accountNo, '******7890', 'masked unless the reader has purchase.supplier.bank.view');
  const full = await run(w, (tx) => listBanks(tx, w.supplierId, { ...NO_ACCESS, canSeeBank: true }));
  assert.equal(full[0]!.accountNo, '1234567890');
  await refused(
    run(w, (tx) => verifyBank(tx, w.supplierId, b.id, NO_ACCESS), w.officer),
    'SELF_APPROVAL',
  );
  await refused(
    run(w, (tx) =>
      createPayment(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        paymentDate: '2026-06-20',
        modeCode: 'CASH',
        amount: '100',
        bankId: b.id,
        allocations: [],
      }),
    ),
    'BANK_NOT_VERIFIED',
  );
  const v = await run(w, (tx) => verifyBank(tx, w.supplierId, b.id, NO_ACCESS), w.accountant);
  assert.equal(v.status, 'VERIFIED');
  const ev = await q(w, `SELECT event_type FROM shared.outbox_message WHERE event_type = 'SupplierBankChanged'`);
  assert.equal(ev.length, 2, 'adding and verifying an account each tell the franchise admin (M14 consumes the event)');
  const ok = await run(w, (tx) =>
    createPayment(tx, {
      supplierId: w.supplierId,
      branchId: w.branchId,
      paymentDate: '2026-06-20',
      modeCode: 'CASH',
      amount: '100',
      bankId: b.id,
      allocations: [],
    }),
  );
  assert.equal(num(ok.advance), 100);
});

test('purchase order: GST split by state, maker-checker approval bound to the content, number on approval, revision keeps receipts (UC-095/096)', async () => {
  const w = await world('p-po');
  const po = await run(w, (tx) => createOrder(tx, order(w)), w.officer);
  assert.equal(po.status, 'DRAFT');
  assert.equal(po.number, null);
  assert.deepEqual(
    [po.subtotal, po.cgst, po.sgst, po.igst, po.total].map(num),
    [10000, 250, 250, 0, 10500],
    'intra-state: CGST + SGST, totals equal a manual calculation',
  );
  assert.equal(po.lines[0]!.taxCode, 'GST5');

  const inter = await world('p-po-inter', { supplierState: '29' });
  const ipo = await run(inter, (tx) => createOrder(tx, order(inter)), inter.officer);
  assert.deepEqual([ipo.cgst, ipo.sgst, ipo.igst, ipo.total].map(num), [0, 0, 500, 10500], 'inter-state purchase uses IGST');

  // validation and boundaries
  await refused(
    run(w, (tx) => createOrder(tx, order(w, {}, { rate: '-1' }))),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createOrder(tx, order(w, {}, { qty: '0' }))),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createOrder(tx, order(w, { warehouseId: w.quarantineId }))),
    'WAREHOUSE_NOT_SELLABLE',
  );
  await refused(
    run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.approver),
    'PO_INVALID_TRANSITION',
  );

  // editing a draft re-prices from scratch
  const edited = await run(
    w,
    (tx) => updateOrder(tx, po.id, { lines: [{ skuId: w.skuId, qty: '10', rate: '1000', discountPct: '10' }] }, po.version),
    w.officer,
  );
  assert.deepEqual([edited.subtotal, edited.total].map(num), [9000, 9450]);
  await refused(
    run(w, (tx) => updateOrder(tx, po.id, { notes: 'x' }, 1), w.officer),
    'STALE_VERSION',
  );

  const sub = await run(w, (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined), w.officer);
  assert.equal(sub.status, 'SUBMITTED', 'no limit configured: every order needs an approver');
  await refused(
    run(w, (tx) => updateOrder(tx, po.id, { notes: 'late' }, undefined), w.officer),
    'PO_INVALID_TRANSITION',
  );
  await refused(
    run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.officer),
    'PO_SELF_APPROVAL',
  );
  // a tamper after submit invalidates the approval (payload hash)
  await db.admin.query(`UPDATE procurement.purchase_order_line SET rate = 1 WHERE po_id = $1`, [po.id]);
  await refused(
    run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.approver),
    'PO_APPROVAL_STALE',
  );
  await db.admin.query(`UPDATE procurement.purchase_order_line SET rate = 1000 WHERE po_id = $1`, [po.id]);

  const limited: ProcurementDeps = { approvalLimit: async (_tx, uid) => (uid === w.approver ? '5000' : null) };
  await refused(
    run(w, (tx) => approveOrder(tx, limited, NO_ACCESS, po.id, {}, undefined), w.approver),
    'PO_APPROVAL_LIMIT',
  );
  const approved = await run(w, (tx) => approveOrder(tx, limited, { ...NO_ACCESS, canApproveUnlimited: true }, po.id, {}, undefined), w.approver);
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.number, 'PO1/26/000001');
  await refused(
    run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.approver),
    'PO_INVALID_TRANSITION',
  );

  // send: only approved orders; the log is kept on the order
  const sent = await run(w, (tx) => sendOrder(tx, po.id, { channel: 'WHATSAPP' }), w.officer);
  assert.equal(sent.status, 'SENT');
  assert.equal(sent.sends[0]!.status, 'QUEUED');
  const draft = await run(w, (tx) => createOrder(tx, order(w)), w.officer);
  await refused(
    run(w, (tx) => sendOrder(tx, draft.id, { channel: 'EMAIL' }), w.officer),
    'PO_NOT_APPROVED',
  );

  // in-limit auto-approval, reject and cancel
  const small = await run(w, (tx) => createOrder(tx, order(w, {}, { qty: '1' })), w.officer);
  const auto = await run(w, (tx) => submitOrder(tx, { approvalLimit: async () => '20000' }, small.id, undefined), w.officer);
  assert.equal(auto.status, 'APPROVED');
  assert.equal(auto.autoApproved, true);
  assert.equal(auto.number, 'PO1/26/000002');
  const rej = await run(w, (tx) => createOrder(tx, order(w)), w.officer);
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, rej.id, undefined), w.officer);
  await refused(
    run(w, (tx) => rejectOrder(tx, rej.id, { reason: 'no' }, undefined), w.approver),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w, (tx) => rejectOrder(tx, rej.id, { reason: 'price too high' }, undefined), w.approver)).status, 'REJECTED');
  assert.equal((await run(w, (tx) => cancelOrder(tx, rej.id, { reason: 'dropped' }, undefined), w.officer)).status, 'CANCELLED');
  await refused(
    run(w, (tx) => cancelOrder(tx, rej.id, { reason: 'again please' }, undefined), w.officer),
    'PO_INVALID_TRANSITION',
  );
});

test('goods receipt: partial receipts with a QC split, batch and expiry rules, over-receipt exception by a different user, pending report (UC-098/099/100)', async () => {
  const w = await world('p-grn');
  const po = await approvedOrder(w);
  // missing batch / past expiry are refused and nothing is posted
  const noBatch = await run(w, (tx) => createGrn(tx, grnBody(po, {}, { batchNo: null, expiryDate: null, mfgDate: null })), w.officer);
  await refused(
    run(w, (tx) => receiveGrn(tx, noBatch.id), w.officer),
    'GRN_BATCH_REQUIRED',
  );
  const expired = await run(w, (tx) => createGrn(tx, grnBody(po, {}, { expiryDate: '2026-06-01' })), w.officer);
  await refused(
    run(w, (tx) => receiveGrn(tx, expired.id), w.officer),
    'GRN_EXPIRY_INVALID',
  );
  const noExpiry = await run(w, (tx) => createGrn(tx, grnBody(po, {}, { expiryDate: null })), w.officer);
  await refused(
    run(w, (tx) => receiveGrn(tx, noExpiry.id), w.officer),
    'GRN_EXPIRY_REQUIRED',
  );
  assert.equal(await onHand(w, w.warehouseId), 0);
  // rejected goods need a reason, a non-sellable warehouse and an identity that adds up
  await refused(
    run(w, (tx) => createGrn(tx, grnBody(po, {}, { rejectedQty: '1' }))),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createGrn(tx, grnBody(po, { rejectWarehouseId: w.warehouseId }, { rejectedQty: '1', rejectReason: 'DAMAGED' }))),
    'WAREHOUSE_SELLABLE',
  );
  await refused(
    run(w, (tx) => createGrn(tx, grnBody(po, { rejectWarehouseId: w.quarantineId }, { rejectedQty: '1', acceptedQty: '4', rejectReason: 'DAMAGED' }))),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createGrn(tx, grnBody(po, {}, { unitCost: '1' }))),
    'VALIDATION_FAILED',
  );

  // first receipt: 6 received, 1 damaged, 5 accepted
  const g1 = await run(w, (tx) => createGrn(tx, grnBody(po, { rejectWarehouseId: w.quarantineId }, { rejectedQty: '1', rejectReason: 'DAMAGED' })), w.officer);
  assert.equal(num(g1.lines[0]!.acceptedQty), 5);
  const r1 = await run(w, (tx) => receiveGrn(tx, g1.id), w.officer);
  assert.equal(r1.status, 'RECEIVED');
  assert.equal(r1.number, 'GRN1/26/000001');
  assert.equal(num(r1.value), 5000);
  assert.equal(await onHand(w, w.warehouseId), 5, 'only the accepted quantity enters sellable stock (UC-100)');
  assert.equal(await onHand(w, w.quarantineId), 1);
  assert.equal(await bal(w, '1200'), 5000);
  assert.equal(await bal(w, '2100'), -5000, 'GRNI accrual at the PO rate (UC-098)');
  // M10 D2708 section 7: the list of unbilled receipts is exactly the GRNI account (UC-179 acceptance)
  const grni1 = await run(w, (tx) => grniReport(tx, { asOf: '2026-06-30' }));
  assert.deepEqual([grni1.rows.length, grni1.total, grni1.reconciled], [1, '5000.00', true]);
  assert.equal((await run(w, (tx) => getOrder(tx, po.id))).status, 'PART_RECEIVED');
  const pending = await run(w, (tx) => pendingLines(tx));
  assert.equal(num(pending[0]!.pending), 5, 'pending report is accurate (UC-099)');
  await run(w, (tx) => receiveGrn(tx, g1.id), w.officer).then(
    () => assert.fail('a posted receipt cannot be posted twice'),
    (e) => assert.equal((e as DomainError).code, 'GRN_INVALID_STATE'),
  );
  assert.equal(await onHand(w, w.warehouseId), 5);

  // over-receipt beyond tolerance (default 0 %) needs a different user
  const over = await run(w, (tx) => createGrn(tx, grnBody(po, {}, { receivedQty: '6', batchNo: 'BA2' })), w.officer);
  await refused(
    run(w, (tx) => receiveGrn(tx, over.id), w.officer),
    'GRN_OVER_RECEIPT',
  );
  await refused(
    run(w, (tx) => approveGrnException(tx, over.id, { reason: 'supplier sent extra' }), w.officer),
    'GRN_SELF_APPROVAL',
  );
  await run(w, (tx) => approveGrnException(tx, over.id, { reason: 'supplier sent extra' }), w.approver);
  const ovr = await run(w, (tx) => receiveGrn(tx, over.id), w.officer);
  assert.equal(ovr.status, 'RECEIVED');
  assert.equal((await run(w, (tx) => getOrder(tx, po.id))).status, 'RECEIVED');
  await refused(
    run(w, (tx) => createGrn(tx, grnBody(po))),
    'GRN_PO_CLOSED',
  );
  // same batch number with a different expiry is a conflict, not a silent second batch
  const po2 = await approvedOrder(w);
  const clash = await run(w, (tx) => createGrn(tx, grnBody(po2, {}, { expiryDate: '2029-01-01' })), w.officer);
  await refused(
    run(w, (tx) => receiveGrn(tx, clash.id), w.officer),
    'BATCH_EXPIRY_CONFLICT',
  );

  // tolerance is configuration
  await run(w, (tx) => updateSettings(tx, { receiptTolerancePct: '10' }, 1));
  const tol = await run(w, (tx) => createGrn(tx, grnBody(po2, {}, { receivedQty: '10.5', batchNo: 'BA3' })), w.officer);
  assert.equal((await run(w, (tx) => receiveGrn(tx, tol.id), w.officer)).status, 'RECEIVED', '5 % over is inside the 10 % tolerance');

  // closing the balance with a reason (UC-099)
  const po3 = await approvedOrder(w);
  await refused(
    run(w, (tx) => closeOrder(tx, po3.id, { reason: 'supplier cancelled' }, undefined), w.officer),
    'PO_NOTHING_RECEIVED',
  );
  await receipt(w, po3, {}, { batchNo: 'BA4' });
  const closed = await run(w, (tx) => closeOrder(tx, po3.id, { reason: 'supplier cannot deliver the rest' }, undefined), w.officer);
  assert.equal(closed.status, 'CLOSED');
  assert.equal(num(closed.lines[0]!.pendingQty), 0);
  await refused(
    run(w, (tx) => cancelOrder(tx, po3.id, { reason: 'too late now' }, undefined), w.officer),
    'PO_INVALID_TRANSITION',
  );
});

test('unit conversion on receipt: quantity entered in another unit is stored in the base unit (UC-051)', async () => {
  const w = await world('p-uom');
  const bag = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.uom (tenant_id, id, code, name, "precision") VALUES ($1, $2, 'BAG', 'Bag', 0)`, [w.tenantId, bag]);
  await db.admin.query(`INSERT INTO catalogue.sku_uom (tenant_id, id, sku_id, uom_id, factor, valid_from) VALUES ($1, $2, $3, $4, 50, '2020-01-01')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
    bag,
  ]);
  const po = await run(w, (tx) => createOrder(tx, order(w, {}, { qty: '2', uomId: bag, rate: '20' })), w.officer);
  assert.equal(num(po.lines[0]!.qty), 100, '2 bags of 50 kg order 100 kg; the rate is per kg');
  assert.equal(num(po.subtotal), 2000);
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined), w.officer);
  const ap = await run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.approver);
  const g = await run(
    w,
    (tx) =>
      createGrn(tx, {
        poId: ap.id,
        receiptDate: '2026-06-10',
        lines: [{ poLineId: ap.lines[0]!.id, uomId: bag, receivedQty: '2', batchNo: 'BG1', expiryDate: '2028-01-01' }],
      }),
    w.officer,
  );
  assert.equal(num(g.lines[0]!.receivedQty), 100);
  await run(w, (tx) => receiveGrn(tx, g.id), w.officer);
  assert.equal(await onHand(w, w.warehouseId), 100);
  await refused(
    run(w, (tx) => createOrder(tx, order(w, {}, { qty: '1.5', uomId: bag }))),
    'QUANTITY_PRECISION',
  );
});

test('bill: three-way match, duplicate invoice blocked, variance needs another user, posting books GRNI release, input GST, variance and the supplier (UC-101/297)', async () => {
  const w = await world('p-bill');
  const po = await approvedOrder(w);
  const g = await receipt(w, po, { rejectWarehouseId: w.quarantineId }, { rejectedQty: '1', rejectReason: 'DAMAGED' });
  const gl = g.lines[0]!.id;
  const bill = (no: string, rate = '1000', qty = '5', over: Record<string, unknown> = {}) => ({
    supplierId: w.supplierId,
    branchId: w.branchId,
    supplierInvoiceNo: no,
    invoiceDate: '2026-06-12',
    lines: [{ grnLineId: gl, qty, rate }],
    ...over,
  });

  // over-billing is BLOCKED and cannot be overridden
  const over = await run(w, (tx) => createBill(tx, bill('INV-OVER', '1000', '6')), w.officer);
  assert.equal(over.matchStatus, 'BLOCKED');
  await refused(
    run(w, (tx) => overrideVariance(tx, over.id, { reason: 'please accept it' }), w.accountant),
    'BILL_BLOCKED',
  );
  await refused(
    run(w, (tx) => postBill(tx, over.id), w.accountant),
    'BILL_BLOCKED',
  );
  await run(w, (tx) => tx.query(`DELETE FROM procurement.purchase_bill_line WHERE bill_id = $1`, [over.id]));
  await db.admin.query(`DELETE FROM procurement.purchase_bill_line WHERE bill_id = $1`, [over.id]);
  await db.admin.query(`DELETE FROM procurement.purchase_bill WHERE id = $1`, [over.id]);

  // a rate above the order is a VARIANCE: another user must accept it
  const v = await run(w, (tx) => createBill(tx, bill('INV/100', '1100')), w.officer);
  assert.equal(v.matchStatus, 'VARIANCE');
  assert.equal(num(v.varianceTotal), 500);
  await refused(
    run(w, (tx) => postBill(tx, v.id), w.officer),
    'BILL_VARIANCE_UNAPPROVED',
  );
  await refused(
    run(w, (tx) => overrideVariance(tx, v.id, { reason: 'supplier price list' }), w.officer),
    'SELF_APPROVAL',
  );
  await run(w, (tx) => overrideVariance(tx, v.id, { reason: 'supplier price list updated' }), w.accountant);
  // duplicate supplier invoice number (same supplier, same financial year, normalised) is blocked
  await refused(
    run(w, (tx) => createBill(tx, bill('inv 100')), w.officer),
    'DUPLICATE_INVOICE',
  );
  const pv = await run(w, (tx) => postBill(tx, v.id), w.accountant);
  assert.equal(pv.status, 'POSTED');
  assert.equal(pv.number, 'PB1/26/000001');
  assert.deepEqual([pv.subtotal, pv.cgst, pv.sgst, pv.total, pv.varianceTotal].map(num), [5500, 137.5, 137.5, 5775, 500]);
  assert.equal(await bal(w, '2100'), 0, 'the GRNI accrual of the receipt is fully released');
  const grni2 = await run(w, (tx) => grniReport(tx, { asOf: '2026-06-30' }));
  assert.deepEqual([grni2.rows.length, grni2.total, grni2.reconciled], [0, '0.00', true], 'a billed receipt leaves the GRNI report');
  const pay = await run(w, (tx) => payablesReconciliation(tx, { asOf: '2026-06-30' }));
  assert.deepEqual(
    [pay.subLedger, pay.glBalance, pay.variance, pay.reconciled],
    ['5775.00', '5775.00', '0.00', true],
    'supplier ledger = accounts payable control (EX-03)',
  );
  assert.equal(await bal(w, '5040'), 500, 'the rate difference is purchase price variance');
  assert.equal(await bal(w, '1300'), 275, 'input GST');
  assert.equal(await bal(w, '2010'), -5775);
  assert.equal(await supplierBal(w, w.supplierId), 5775);
  // posted bills are immutable (database trigger) and the receipt can no longer be reversed
  await assert.rejects(db.admin.query(`UPDATE procurement.purchase_bill SET total = 1 WHERE id = $1`, [v.id]), /IMMUTABLE_RECORD/);
  await refused(
    run(w, (tx) => reverseGrn(tx, g.id, { reason: 'wrong delivery' })),
    'GRN_BILLED',
  );
  // everything accepted is billed: nothing left to bill
  const again = await run(w, (tx) => createBill(tx, bill('INV-2', '1000', '1')), w.officer);
  assert.equal(again.matchStatus, 'BLOCKED');
  // price history comes from posted bills only (UC-108)
  const h = await run(w, (tx) => priceHistory(tx, w.skuId));
  assert.equal(h.last?.rate && num(h.last.rate), 1100);
  const none = await run(w, (tx) => priceHistory(tx, uuidv7()));
  assert.equal(none.last, null);
  assert.deepEqual(none.history, [], 'no history shows nothing, not a made-up price');
});

test('tolerance: a small rate difference inside the franchise tolerance matches, and the difference is still posted to variance', async () => {
  const w = await world('p-tol');
  await run(w, (tx) => updateSettings(tx, { priceTolerancePct: '2' }, 1));
  const po = await approvedOrder(w);
  const g = await receipt(w, po, {}, { receivedQty: '10' });
  const b = await run(
    w,
    (tx) =>
      createBill(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        supplierInvoiceNo: 'T-1',
        invoiceDate: '2026-06-12',
        lines: [{ grnLineId: g.lines[0]!.id, qty: '10', rate: '1010' }],
      }),
    w.officer,
  );
  assert.equal(b.matchStatus, 'MATCHED');
  const p = await run(w, (tx) => postBill(tx, b.id), w.accountant);
  assert.equal(num(p.varianceTotal), 100);
  assert.equal(await bal(w, '5040'), 100);
});

test('purchase return and debit note: cap by billed quantity, stock out at cost, payable and input GST reduced (UC-103/298)', async () => {
  const w = await world('p-ret');
  const po = await approvedOrder(w);
  const g = await receipt(w, po, {}, { receivedQty: '10' });
  const b = await run(
    w,
    (tx) =>
      createBill(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        supplierInvoiceNo: 'R-1',
        invoiceDate: '2026-06-12',
        lines: [{ grnLineId: g.lines[0]!.id, qty: '10', rate: '1000' }],
      }),
    w.officer,
  );
  await refused(
    run(w, (tx) => createReturn(tx, { billId: b.id, returnDate: '2026-06-15', reason: 'DEFECTIVE', lines: [{ billLineId: b.lines[0]!.id, qty: '1' }] })),
    'BILL_NOT_POSTED',
  );
  const pb = await run(w, (tx) => postBill(tx, b.id), w.accountant);
  assert.equal(num(pb.total), 10500);
  const r = await run(
    w,
    (tx) => createReturn(tx, { billId: pb.id, returnDate: '2026-06-15', reason: 'EXPIRED', lines: [{ billLineId: pb.lines[0]!.id, qty: '4' }] }),
    w.accountant,
  );
  assert.equal(r.number, 'DN1/26/000001');
  assert.deepEqual([r.taxable, r.taxTotal, r.total, r.stockValue].map(num), [4000, 200, 4200, 4000]);
  assert.equal(await onHand(w, w.warehouseId), 6, 'stock leaves at cost');
  assert.equal(await supplierBal(w, w.supplierId), 6300, 'the debit note reduces what we owe');
  assert.equal(await bal(w, '1300'), 300, 'input GST reversed in proportion');
  assert.equal(await bal(w, '1200'), 6000);
  const mv = await q(w, `SELECT movement_type FROM inventory.stock_movement WHERE movement_type = 'PURCHASE_RETURN_OUT'`);
  assert.equal(mv.length, 1);
  await refused(
    run(w, (tx) => createReturn(tx, { billId: pb.id, returnDate: '2026-06-16', reason: 'EXCESS', lines: [{ billLineId: pb.lines[0]!.id, qty: '7' }] })),
    'RETURN_EXCEEDS_BILLED',
  );
  assert.equal(await onHand(w, w.warehouseId), 6, 'a refused return moves nothing');
  const after = await run(w, (tx) => getBill(tx, pb.id));
  assert.equal(num(after.outstanding), 6300);
  assert.equal(num(after.lines[0]!.returnedQty), 4);
});

test('payments: FIFO allocation, bill status, advance and its later allocation, ledger equals the books, ageing (UC-104/105)', async () => {
  const w = await world('p-pay');
  const mk = async (no: string, qty: string, batch: string, date: string) => {
    const po = await approvedOrder(w, {}, { qty });
    const g = await receipt(w, po, {}, { receivedQty: qty, batchNo: batch });
    const b = await run(
      w,
      (tx) =>
        createBill(tx, {
          supplierId: w.supplierId,
          branchId: w.branchId,
          supplierInvoiceNo: no,
          invoiceDate: date,
          lines: [{ grnLineId: g.lines[0]!.id, qty, rate: '1000' }],
        }),
      w.officer,
    );
    return run(w, (tx) => postBill(tx, b.id), w.accountant);
  };
  const b1 = await mk('P-1', '10', 'PB1', '2026-06-01'); // 10,500 due 2026-07-01
  const b2 = await mk('P-2', '4', 'PB2', '2026-06-20'); // 4,200 due 2026-07-20
  assert.equal(b1.dueDate, '2026-07-01', 'due date = invoice date + the supplier credit days');
  assert.equal(await supplierBal(w, w.supplierId), 14700);

  await refused(
    run(w, (tx) => createPayment(tx, { supplierId: w.supplierId, branchId: w.branchId, paymentDate: '2026-07-05', modeCode: 'CREDIT', amount: '10' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) =>
      createPayment(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        paymentDate: '2026-07-05',
        modeCode: 'CASH',
        amount: '100',
        allocations: [{ billId: b1.id, amount: '20000' }],
      }),
    ),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) =>
      createPayment(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        paymentDate: '2026-07-05',
        modeCode: 'CASH',
        amount: '20000',
        allocations: [{ billId: b1.id, amount: '20000' }],
      }),
    ),
    'PAYMENT_EXCEEDS_OUTSTANDING',
  );
  assert.equal(await supplierBal(w, w.supplierId), 14700, 'a refused payment posts nothing');

  // ageing before payment: b1 is 4 days overdue, b2 not yet due
  const ag = await run(w, (tx) => payablesAging(tx, { asOf: '2026-07-05' }));
  assert.equal(num(ag.totals['1-30']), 10500);
  assert.equal(num(ag.totals.NOT_DUE), 4200);
  assert.equal(num(ag.total), 14700);

  const p1 = await run(
    w,
    (tx) =>
      createPayment(tx, { supplierId: w.supplierId, branchId: w.branchId, paymentDate: '2026-07-05', modeCode: 'CASH', amount: '12000', reference: 'CHQ-9' }),
    w.accountant,
  );
  assert.equal(p1.number, 'PAY1/26/000001');
  assert.deepEqual(
    p1.allocations.map((a) => [a.invoiceNo, num(a.amount)]),
    [
      ['P-1', 10500],
      ['P-2', 1500],
    ],
    'FIFO: oldest due first',
  );
  assert.equal((await run(w, (tx) => getBill(tx, b1.id))).paymentStatus, 'PAID');
  assert.equal((await run(w, (tx) => getBill(tx, b2.id))).paymentStatus, 'PART_PAID');
  assert.equal(await bal(w, '1010'), -12000, 'the cash ledger of the M03 payment mode is credited');

  // advance: more than is owed
  const p2 = await run(
    w,
    (tx) => createPayment(tx, { supplierId: w.supplierId, branchId: w.branchId, paymentDate: '2026-07-06', modeCode: 'CASH', amount: '5000' }),
    w.accountant,
  );
  assert.equal(num(p2.advance), 2300, 'what no bill can take stays as an advance');
  assert.equal(await supplierBal(w, w.supplierId), 14700 - 12000 - 5000);
  const led = await run(w, (tx) => supplierLedger(tx, w.supplierId));
  assert.equal(num(led.closing), -2300, 'ledger closing equals the supplier account balance');
  assert.equal(num(led.unallocatedAdvance), 2300);
  assert.equal(num(led.outstandingBills), 0);
  assert.equal(led.entries.length, 4);
  assert.equal(num(led.entries[3]!.balance), -2300);

  // a new bill takes the advance
  const b3 = await mk('P-3', '3', 'PB3', '2026-07-10');
  const taken = await run(w, (tx) => allocateAdvance(tx, p2.id, { allocations: [{ billId: b3.id, amount: '2100' }] }), w.accountant);
  assert.equal(num(taken.advance), 200);
  await refused(
    run(w, (tx) => allocateAdvance(tx, p2.id, { allocations: [{ billId: b3.id, amount: '500' }] }), w.accountant),
    'ALLOCATION_EXCEEDS_PAYMENT',
  );
  assert.equal(num((await run(w, (tx) => getBill(tx, b3.id))).outstanding), 1050, 'the advance paid 2,100 of the 3,150 bill');
});

test('purchase register ties to the books: taxable + GST of bills less debit notes equals the input-tax ledger; CSV export is formula-safe (UC-110)', async () => {
  const w = await world('p-reg');
  const po = await approvedOrder(w);
  const g = await receipt(w, po, {}, { receivedQty: '10' });
  const b = await run(
    w,
    (tx) =>
      createBill(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        supplierInvoiceNo: 'REG-1',
        invoiceDate: '2026-06-12',
        lines: [{ grnLineId: g.lines[0]!.id, qty: '10', rate: '1000' }],
      }),
    w.officer,
  );
  const pb = await run(w, (tx) => postBill(tx, b.id), w.accountant);
  await run(
    w,
    (tx) => createReturn(tx, { billId: pb.id, returnDate: '2026-06-15', reason: 'DEFECTIVE', lines: [{ billLineId: pb.lines[0]!.id, qty: '2' }] }),
    w.accountant,
  );
  const reg = await run(w, (tx) => purchaseRegister(tx, { from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(reg.rows.length, 2);
  assert.deepEqual([reg.totals.taxable, reg.totals.cgst, reg.totals.sgst, reg.totals.igst, reg.totals.total].map(num), [8000, 200, 200, 0, 8400]);
  assert.equal(num(reg.totals.cgst) + num(reg.totals.sgst) + num(reg.totals.igst), await bal(w, '1300'), 'register GST equals the input GST ledger');
  assert.equal(num(reg.totals.taxable), await bal(w, '1200'), 'register taxable equals the stock ledger when nothing is sold');
  assert.equal(reg.rows[1]!.type, 'DEBIT_NOTE');
  assert.equal(num(reg.rows[1]!.total), -2100);
  const csv = registerCsv(reg);
  assert.match(csv, /^Type,Date,Number/);
  await db.admin.query(`UPDATE procurement.supplier SET name = '=HYPERLINK("http://evil")' WHERE id = $1`, [w.supplierId]);
  const csv2 = registerCsv(await run(w, (tx) => purchaseRegister(tx, {})));
  assert.ok(!/(^|,)=HYPERLINK/.test(csv2), 'a cell starting with = is neutralised');
});

test('direct purchase: one posting creates stock, batch and the accounting; same result as order + receipt + bill; switchable off (UC-102)', async () => {
  const w = await world('p-dir');
  const body = (no: string) => ({
    supplierId: w.supplierId,
    branchId: w.branchId,
    warehouseId: w.warehouseId,
    supplierInvoiceNo: no,
    invoiceDate: '2026-06-12',
    lines: [{ skuId: w.skuId, qty: '10', rate: '1000', batchNo: 'DP1', mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
  });
  const d = await run(w, (tx) => directPurchase(tx, body('LOC-1')), w.officer);
  assert.equal(d.status, 'POSTED');
  assert.equal(d.kind, 'DIRECT');
  assert.equal(num(d.total), 10500);
  assert.equal(await onHand(w, w.warehouseId), 10);
  const direct = { inv: await bal(w, '1200'), gst: await bal(w, '1300'), ap: await bal(w, '2010'), grni: await bal(w, '2100') };
  // the same purchase through order + receipt + bill leaves the same ledger movements
  const w2 = await world('p-dir2');
  const po = await approvedOrder(w2);
  const g = await receipt(w2, po, {}, { receivedQty: '10' });
  const b = await run(
    w2,
    (tx) =>
      createBill(tx, {
        supplierId: w2.supplierId,
        branchId: w2.branchId,
        supplierInvoiceNo: 'LOC-1',
        invoiceDate: '2026-06-12',
        lines: [{ grnLineId: g.lines[0]!.id, qty: '10', rate: '1000' }],
      }),
    w2.officer,
  );
  await run(w2, (tx) => postBill(tx, b.id), w2.accountant);
  assert.deepEqual({ inv: await bal(w2, '1200'), gst: await bal(w2, '1300'), ap: await bal(w2, '2010'), grni: await bal(w2, '2100') }, direct);
  await refused(
    run(w, (tx) => directPurchase(tx, body('LOC-1')), w.officer),
    'DUPLICATE_INVOICE',
  );
  await run(w, (tx) => updateSettings(tx, { allowDirectPurchase: false }, 1));
  await refused(
    run(w, (tx) => directPurchase(tx, body('LOC-2')), w.officer),
    'DIRECT_PURCHASE_DISABLED',
  );
  await refused(
    run(w, (tx) =>
      createGrn(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        warehouseId: w.warehouseId,
        receiptDate: '2026-06-12',
        lines: [{ skuId: w.skuId, receivedQty: '1', unitCost: '5', batchNo: 'X', expiryDate: '2028-01-01' }],
      }),
    ),
    'PO_REQUIRED',
  );
});

test('order revision: receipts continue against the last approved revision; the new revision carries what was received (D2703 section 4)', async () => {
  const w = await world('p-rev');
  const po = await approvedOrder(w);
  await receipt(w, po, {}, { receivedQty: '4' });
  const rev = await run(w, (tx) => reviseOrder(tx, po.id), w.officer);
  assert.equal(rev.revision, 2);
  assert.equal(rev.status, 'DRAFT');
  assert.equal(rev.number, po.number);
  await refused(
    run(w, (tx) => reviseOrder(tx, po.id), w.officer),
    'PO_REVISION_OPEN',
  );
  await receipt(w, po, {}, { receivedQty: '3', batchNo: 'BA9' }); // a receipt lands on revision 1 while revision 2 is a draft
  // quantities may not drop below what was received on the order - checked when the revision is approved, because receipts can still land until then
  await run(w, (tx) => updateOrder(tx, rev.id, { lines: [{ lineId: rev.lines[0]!.id, skuId: w.skuId, qty: '5', rate: '1000' }] }, undefined), w.officer);
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, rev.id, undefined), w.officer);
  await refused(
    run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, rev.id, {}, undefined), w.approver),
    'PO_QTY_BELOW_RECEIVED',
  );
  await run(w, (tx) => rejectOrder(tx, rev.id, { reason: 'quantity too low' }, undefined), w.approver);
  const rev3 = await run(w, (tx) => reviseOrder(tx, po.id), w.officer);
  assert.equal(rev3.revision, 3, 'a rejected revision keeps its number');
  await run(w, (tx) => updateOrder(tx, rev3.id, { lines: [{ lineId: rev3.lines[0]!.id, skuId: w.skuId, qty: '12', rate: '900' }] }, undefined), w.officer);
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, rev3.id, undefined), w.officer);
  const ap = await run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, rev3.id, {}, undefined), w.approver);
  assert.equal(ap.status, 'PART_RECEIVED');
  assert.equal(num(ap.lines[0]!.receivedQty), 7, 'receipts since the draft are carried over');
  assert.equal(num(ap.lines[0]!.pendingQty), 5);
  assert.equal(ap.number, po.number, 'the number is shared by all revisions');
  assert.equal((await run(w, (tx) => getOrder(tx, po.id))).status, 'SUPERSEDED');
  const g = await receipt(w, ap, {}, { receivedQty: '5', batchNo: 'BA10' });
  assert.equal(num(g.lines[0]!.unitCost), 900, 'the new revision price applies to new receipts');
  assert.equal((await run(w, (tx) => getOrder(tx, ap.id))).status, 'RECEIVED');
});

test('receipt reversal: stock and accrual are reversed while unbilled and unsold; sold stock needs a purchase return instead (D2704 section 10)', async () => {
  const w = await world('p-rvs');
  const po = await approvedOrder(w);
  const g = await receipt(w, po, {}, { receivedQty: '10' });
  assert.equal(await onHand(w, w.warehouseId), 10);
  // part of the stock is gone (sold): reversal is blocked and nothing moves
  await db.admin.query(
    `UPDATE inventory.stock_balance SET on_hand = 8 WHERE tenant_id = $1 AND warehouse_id = $2 AND batch_id IN (SELECT id FROM inventory.batch WHERE batch_no = 'BA1')`,
    [w.tenantId, w.warehouseId],
  );
  await refused(
    run(w, (tx) => reverseGrn(tx, g.id, { reason: 'wrong delivery note' })),
    'GRN_REVERSAL_BLOCKED',
  );
  await db.admin.query(
    `UPDATE inventory.stock_balance SET on_hand = 10 WHERE tenant_id = $1 AND warehouse_id = $2 AND batch_id IN (SELECT id FROM inventory.batch WHERE batch_no = 'BA1')`,
    [w.tenantId, w.warehouseId],
  );
  const r = await run(w, (tx) => reverseGrn(tx, g.id, { reason: 'wrong delivery note' }));
  assert.equal(r.status, 'REVERSED');
  assert.equal(await onHand(w, w.warehouseId), 0);
  assert.equal(await bal(w, '1200'), 0);
  assert.equal(await bal(w, '2100'), 0);
  const o = await run(w, (tx) => getOrder(tx, po.id));
  assert.equal(o.status, 'APPROVED');
  assert.equal(num(o.lines[0]!.receivedQty), 0, 'the order is open again');
  assert.equal((await run(w, (tx) => getGrn(tx, g.id))).status, 'REVERSED');
});

test('tenant isolation: another franchise sees none of the suppliers, orders, bills or ledgers', async () => {
  const a = await world('p-iso-a');
  const b = await world('p-iso-b');
  const po = await approvedOrder(a);
  assert.equal(
    (await run(b, (tx) => listSuppliers(tx))).some((s) => s.id === a.supplierId),
    false,
  );
  await refused(
    run(b, (tx) => getSupplier(tx, a.supplierId)),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => getOrder(tx, po.id)),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => supplierLedger(tx, a.supplierId)),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => createOrder(tx, order(b, { supplierId: a.supplierId }))),
    'NOT_FOUND',
  );
  // branch scope: a branch-restricted user outside the branch gets "not found", never "forbidden"
  await refused(
    run(a, (tx) => getOrder(tx, po.id, [uuidv7()])),
    'NOT_FOUND',
  );
});
