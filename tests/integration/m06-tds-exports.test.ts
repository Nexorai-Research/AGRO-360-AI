import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import { createTdsSection, recordTdsForBill, tdsDueForBills, updateSettings as updateComplianceSettings } from '#compliance';
import { toXlsx } from '#reporting';
import {
  NO_ACCESS,
  NO_LIMITS,
  addBank,
  agingTable,
  approveOrder,
  createBill,
  createGrn,
  createOrder,
  createPayment,
  createSupplier,
  getPayment,
  ledgerTable,
  orderPrintHtml,
  payablesAging,
  postBill,
  purchaseRegister,
  receiveGrn,
  registerTable,
  retireBank,
  sendOrder,
  submitOrder,
  supplierLedger,
  verifyBank,
} from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 against a real PostgreSQL: TDS withheld when a bill is paid (UC-104 with UC-206), spreadsheet exports (UC-105, UC-110), the printable purchase order and the bank-change event (UC-097, UC-092).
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
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const supplierBal = (w: World, id: string) => run(w, (tx) => partyBalance(tx, 'SUPPLIER', id)).then(num);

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
async function postedBill(w: PW, no: string, qty: string, batch: string, date: string) {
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
}

test('UC-104 TDS: the share of the TDS for the bill is withheld on each payment, the rest on the final one; cash is the gross less TDS, TDS goes to its payable ledger, the books balance', async () => {
  const w = await world('t-tds');
  await run(w, (tx) => updateComplianceSettings(tx, { tdsEnabled: true }, 1));
  await run(w, (tx) =>
    createTdsSection(tx, {
      code: '194Q',
      kind: 'TDS',
      partyType: 'SUPPLIER',
      name: 'Purchase of goods',
      ratePct: '10',
      ratePctNoPan: '20',
      annualThreshold: '0',
      effectiveFrom: '2020-01-01',
    }),
  );
  const b = await postedBill(w, 'T-1', '10', 'TB1', '2026-06-01'); // 10,000 taxable + 500 GST
  assert.equal(num(b.total), 10500);
  const counted = await run(w, (tx) =>
    recordTdsForBill(tx, {
      id: b.id,
      number: b.number ?? 'B',
      supplierInvoiceNo: 'T-1',
      date: '2026-06-01',
      branchId: w.branchId,
      supplierId: w.supplierId,
      supplierName: 'Coromandel Agro Pvt Ltd',
      supplierGstin: '27AAACC1234F1Z8',
      supplierPan: null,
      tdsApplicable: true,
      intraState: true,
      taxable: '10000',
      cgst: '250',
      sgst: '250',
      igst: '0',
      total: '10500',
      lines: [],
    }),
  );
  assert.equal(num(counted[0]!.amount), 1000);
  assert.deepEqual(
    (await run(w, (tx) => tdsDueForBills(tx, [b.id]))).map((x) => num(x.amount)),
    [1000],
  );
  const pay = (amount: string, extra: Record<string, unknown> = {}) =>
    run(
      w,
      (tx) =>
        createPayment(
          tx,
          {
            supplierId: w.supplierId,
            branchId: w.branchId,
            paymentDate: '2026-07-05',
            modeCode: 'CASH',
            amount,
            allocations: [{ billId: b.id, amount }],
            ...extra,
          },
          undefined,
          tdsDueForBills,
        ),
      w.accountant,
    );
  const p1 = await pay('5250'); // half the bill: half the TDS
  assert.equal(num(p1.tdsWithheld), 500);
  assert.equal(num(p1.cashPaid), 4750);
  assert.equal(num(p1.allocations[0]!.tdsAmount), 500);
  assert.equal(await supplierBal(w, w.supplierId), 5250, 'the payable falls by the gross');
  assert.equal(await bal(w, '2270'), -500, 'TDS payable carries what was withheld');
  const p2 = await pay('5250'); // the final payment takes what is left of the TDS
  assert.equal(num(p2.tdsWithheld), 500);
  assert.equal(await supplierBal(w, w.supplierId), 0);
  assert.equal(await bal(w, '2270'), -1000, 'TDS withheld never exceeds what M11 computed for the bill');
  assert.equal((await run(w, (tx) => getPayment(tx, p2.id))).cashPaid, '4750.0000');
  const j = await q(
    w,
    `SELECT sum(l.debit)::text AS d, sum(l.credit)::text AS c FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id WHERE j.source_type = 'procurement.payment'`,
  );
  assert.equal(j[0]!.d, j[0]!.c, 'the payment journals balance');
  // an advance and a payment with no TDS port behave as before
  const adv = await run(
    w,
    (tx) =>
      createPayment(
        tx,
        { supplierId: w.supplierId, branchId: w.branchId, paymentDate: '2026-07-06', modeCode: 'CASH', amount: '100', allocations: [] },
        undefined,
        tdsDueForBills,
      ),
    w.accountant,
  );
  assert.equal(num(adv.tdsWithheld), 0);
  assert.equal(num(adv.advance), 100);
  // TDS switched off in compliance: nothing is withheld
  const w2 = await world('t-tds2');
  const b2 = await postedBill(w2, 'T-2', '4', 'TB2', '2026-06-01');
  const p = await run(
    w2,
    (tx) =>
      createPayment(
        tx,
        {
          supplierId: w2.supplierId,
          branchId: w2.branchId,
          paymentDate: '2026-07-05',
          modeCode: 'CASH',
          amount: '100',
          allocations: [{ billId: b2.id, amount: '100' }],
        },
        undefined,
        tdsDueForBills,
      ),
    w2.accountant,
  );
  assert.equal(num(p.tdsWithheld), 0);
});

test('UC-105 / UC-110 exports: the ledger, ageing and register tables carry the report figures and open as a real XLSX; the print page and the send log are made for the order (UC-097)', async () => {
  const w = await world('t-exp');
  const b = await postedBill(w, 'E-1', '10', 'EB1', '2026-06-01');
  await run(
    w,
    (tx) =>
      createPayment(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        paymentDate: '2026-07-05',
        modeCode: 'CASH',
        amount: '2000',
        allocations: [{ billId: b.id, amount: '2000' }],
      }),
    w.accountant,
  );
  const led = await run(w, (tx) => supplierLedger(tx, w.supplierId));
  const lt = ledgerTable(led);
  assert.equal(lt.rows.at(-1)!.balance, led.closing);
  assert.equal(lt.rows.length, led.entries.length + 2, 'opening and closing lines are added');
  const ag = await run(w, (tx) => payablesAging(tx, { asOf: '2026-07-05' }));
  const at = agingTable(ag);
  assert.equal(at.rows.at(-1)!.total, ag.total);
  const reg = await run(w, (tx) => purchaseRegister(tx, { from: '2026-06-01', to: '2026-06-30' }));
  const rt = registerTable(reg);
  assert.equal(rt.rows.at(-1)!.total, reg.totals.total);
  for (const t of [lt, at, rt]) {
    const x = toXlsx(t.columns, t.rows, t.name);
    assert.equal(x.subarray(0, 2).toString(), 'PK', `${t.name} is a zip (xlsx) file`);
    assert.ok(x.length > 500);
  }

  // UC-097: printable order, escaped, and the DOWNLOAD channel is logged as downloaded
  await db.admin.query(
    `INSERT INTO org.franchise_profile (tenant_id, legal_name, trade_name, state_code) VALUES ($1, 'Krishi Seva LLP', 'Krishi Seva', '27')`,
    [w.tenantId],
  );
  const po = await approvedOrder(w, { notes: '<script>alert(1)</script>' });
  const html = await run(w, (tx) => orderPrintHtml(tx, po.id));
  assert.match(html, new RegExp(po.number!));
  assert.match(html, /Coromandel Agro Pvt Ltd/);
  assert.match(html, /Krishi Seva/);
  assert.doesNotMatch(html, /<script>/, 'free text is escaped');
  assert.match(html, /&lt;script&gt;/);
  const sent = await run(w, (tx) => sendOrder(tx, po.id, { channel: 'DOWNLOAD' }), w.officer);
  assert.equal(sent.sends[0]!.status, 'DOWNLOADED');

  // UC-092: retiring a bank account also tells the franchise admin (event for M14)
  const bk = await run(w, (tx) => addBank(tx, w.supplierId, { accountName: 'Coromandel', accountNo: '1234567890', ifsc: 'HDFC0001234' }, NO_ACCESS), w.officer);
  await run(w, (tx) => verifyBank(tx, w.supplierId, bk.id, NO_ACCESS), w.accountant);
  await run(w, (tx) => retireBank(tx, w.supplierId, bk.id, NO_ACCESS), w.accountant);
  const ev = await q(w, `SELECT payload->>'change' AS c FROM shared.outbox_message WHERE event_type = 'SupplierBankChanged' ORDER BY id`);
  assert.deepEqual(
    ev.map((e) => e.c),
    ['ADDED', 'VERIFIED', 'RETIRED'],
  );
});
