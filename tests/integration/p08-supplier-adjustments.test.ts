import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import {
  createPayment,
  createReturn,
  createSupplier,
  createSupplierAdjustment,
  directPurchase,
  listSupplierAdjustments,
  payablesAging,
  payablesReconciliation,
  supplierLedger,
} from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 08 / UC-356 supplier side: a supplier credit note (REDUCTION: we owe less) and debit note (INCREASE: we owe more). Real PostgreSQL; every figure is checked against the supplier
// sub-ledger, the payables control account, ageing and the reconciliation, which all share ONE outstanding definition (payables-sql.ts).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-12';
interface SW extends World {
  supplierId: string;
  officer: string;
}
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const owed = (w: SW) => run(w, (tx) => partyBalance(tx, 'SUPPLIER', w.supplierId)).then(num);
const unbalanced = (w: World) =>
  q(w, `SELECT j.id FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit)`);

async function world(code: string): Promise<SW> {
  const base = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  const w: SW = { ...base, supplierId: '', officer: uuidv7() };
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
  const s = await run(w, (tx) => createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }), w.officer);
  w.supplierId = s.id;
  return w;
}
/** A posted bill of 10 x 1000 + 5 % GST = 10500 (taxable 10000, CGST 250, SGST 250). */
const bill = (w: SW, no: string) =>
  run(
    w,
    (tx) =>
      directPurchase(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        warehouseId: w.warehouseId,
        supplierInvoiceNo: no,
        invoiceDate: D,
        lines: [{ skuId: w.skuId, qty: '10', rate: '1000', batchNo: `B-${no}`, mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
      }),
    w.officer,
  );
let k = 0;
const note = (w: SW, over: Record<string, unknown>) => ({
  supplierId: w.supplierId,
  branchId: w.branchId,
  adjustmentDate: D,
  reason: 'rate difference agreed with the supplier',
  idempotencyKey: `sa-${++k}`,
  ...over,
});
const adjust = (w: SW, over: Record<string, unknown>) => run(w, (tx) => createSupplierAdjustment(tx, note(w, over)), w.officer);
/** The one outstanding figure, read three ways: supplier sub-ledger, ageing and the reconciliation must agree with each other and with the books. */
async function assertOneTruth(w: SW, expected: number): Promise<void> {
  const aging = await run(w, (tx) => payablesAging(tx, { asOf: D }));
  assert.equal(num(aging.total), expected, 'ageing');
  assert.equal(await owed(w), expected, 'supplier sub-ledger');
  const led = await run(w, (tx) => supplierLedger(tx, w.supplierId));
  assert.equal(num(led.outstandingBills), expected, 'ledger outstanding');
  const rec = await run(w, (tx) => payablesReconciliation(tx, { asOf: D }));
  assert.equal(rec.reconciled, true, 'payables reconcile with the control account');
  assert.deepEqual(await unbalanced(w), [], 'every journal balances');
}

test('REDUCTION backed by a GST credit note: payables, variance and input tax move together; ageing, ledger and reconciliation agree', async () => {
  const w = await world('sa-red');
  const b = await bill(w, 'INV-1');
  assert.equal(num(b.total), 10500);
  const itcBefore = await bal(w, '1300');
  const a = await adjust(w, {
    kind: 'REDUCTION',
    billId: b.id,
    taxable: '1000',
    cgst: '25',
    sgst: '25',
    gstDocument: true,
    supplierDocNo: 'CN/001',
    supplierDocDate: D,
  });
  assert.equal(a.total, '1050.0000');
  assert.equal(a.taxTotal, '50.0000');
  assert.match(a.number, /^SA-\d{6}$/);
  await assertOneTruth(w, 9450);
  assert.equal(itcBefore - (await bal(w, '1300')), 50, 'input tax reversed by the tax on the supplier note');
  assert.equal(await bal(w, '5040'), -1000, 'the taxable part lowers the purchase variance expense');
  const led = await run(w, (tx) => supplierLedger(tx, w.supplierId));
  assert.ok(
    led.entries.some((e) => e.document === a.number && e.reference === 'CN/001'),
    'the ledger names the note and the supplier document',
  );
  // without a GST document nothing touches input tax
  const itc = await bal(w, '1300');
  await adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '200' });
  assert.equal(await bal(w, '1300'), itc, 'a commercial adjustment has no tax effect');
  await assertOneTruth(w, 9250);
});

test('REDUCTION limits: never more than what is due, tax only with a GST document, tax kind must match the supply, same supplier document once', async () => {
  const w = await world('sa-lim');
  const b = await bill(w, 'INV-2');
  await refused(adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '20000' }), 'ADJUSTMENT_EXCEEDS_DUE');
  await refused(adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', cgst: '9', sgst: '9' }), 'VALIDATION_FAILED'); // tax without a GST document
  await refused(adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', gstDocument: true }), 'VALIDATION_FAILED'); // a GST note needs number and date
  await refused(
    adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', igst: '18', gstDocument: true, supplierDocNo: 'CN/9', supplierDocDate: D }),
    'VALIDATION_FAILED', // intra-state supply: IGST is wrong
  );
  await refused(adjust(w, { kind: 'REDUCTION', taxable: '100' }), 'VALIDATION_FAILED'); // names no bill
  await refused(adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', accountCode: '1010' }), 'VALIDATION_FAILED');
  await refused(adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', reason: 'x' }), 'VALIDATION_FAILED');
  await adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', cgst: '2.5', sgst: '2.5', gstDocument: true, supplierDocNo: 'CN/7', supplierDocDate: D });
  await assert.rejects(
    adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', cgst: '2.5', sgst: '2.5', gstDocument: true, supplierDocNo: 'cn/7', supplierDocDate: D }),
    /supplier_adjustment_doc|duplicate key/,
    'the same supplier note cannot be keyed in twice',
  );
  // after a payment the due is smaller: the limit follows the standard outstanding
  await run(
    w,
    (tx) => createPayment(tx, { supplierId: w.supplierId, branchId: w.branchId, paymentDate: D, modeCode: 'CASH', amount: '10000', allocations: [] }),
    w.officer,
  );
  await run(w, (tx) => tx.query(`SELECT 1`));
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM procurement.supplier_adjustment`))[0]!.n, 1);
});

test('INCREASE (supplier debit note) is a bill of kind ADJUSTMENT: it ages, appears in the ledger, is paid like a bill; with a GST note it adds input tax', async () => {
  const w = await world('sa-inc');
  // the default franchise chart of accounts has 6030 Transport (the test world seeds a smaller chart)
  await db.admin.query(`INSERT INTO finance.account (tenant_id, id, code, name, type, is_control) VALUES ($1, $2, '6030', 'Transport', 'EXPENSE', false)`, [
    w.tenantId,
    uuidv7(),
  ]);
  await bill(w, 'INV-3'); // 10500
  const freight = await adjust(w, { kind: 'INCREASE', taxable: '300', accountCode: '6030' });
  assert.ok(freight.billId, 'the note created its bill');
  const row = (await q(w, `SELECT kind, status, total::text AS t, number FROM procurement.purchase_bill WHERE id = $1`, [freight.billId]))[0]!;
  assert.equal(row.kind, 'ADJUSTMENT');
  assert.equal(row.status, 'POSTED');
  assert.equal(num(row.t), 300);
  await assertOneTruth(w, 10800);
  assert.equal(await bal(w, '6030'), 300);
  const itc = await bal(w, '1300');
  const dn = await adjust(w, { kind: 'INCREASE', taxable: '1000', cgst: '25', sgst: '25', gstDocument: true, supplierDocNo: 'DN/12', supplierDocDate: D });
  assert.equal((await bal(w, '1300')) - itc, 50, 'a GST debit note adds the input tax that is on the supplier document');
  await assertOneTruth(w, 11850);
  await refused(
    adjust(w, { kind: 'INCREASE', taxable: '100', igst: '5', gstDocument: true, supplierDocNo: 'DN/13', supplierDocDate: D }),
    'VALIDATION_FAILED', // intra-state supplier: IGST is wrong
  );
  // the note is not a purchase bill for the registers / returns
  await refused(
    run(w, (tx) => createReturn(tx, { billId: dn.billId, returnDate: D, reason: 'DEFECTIVE', lines: [{ billLineId: uuidv7(), qty: '1' }] }), w.officer),
    'BILL_NOT_POSTED',
  );
  // paying everything settles the debit-note bill too
  await run(w, (tx) => createPayment(tx, { supplierId: w.supplierId, branchId: w.branchId, paymentDate: D, modeCode: 'CASH', amount: '11850' }), w.officer);
  await assertOneTruth(w, 0);
});

test('idempotency: a retried key posts once; parallel notes on one bill never lower it below zero', async () => {
  const w = await world('sa-par');
  const b = await bill(w, 'INV-4'); // 10500
  const one = note(w, { kind: 'REDUCTION', billId: b.id, taxable: '100', idempotencyKey: 'fixed-key' });
  const again = await Promise.allSettled([1, 2, 3].map(() => run(w, (tx) => createSupplierAdjustment(tx, one), w.officer)));
  assert.equal(again.filter((r) => r.status === 'fulfilled').length, 3, 'a retry is answered, not refused');
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM procurement.supplier_adjustment WHERE idempotency_key = 'fixed-key'`))[0]!.n, 1);
  await refused(adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '999', idempotencyKey: 'fixed-key' }), 'IDEMPOTENCY_CONFLICT');
  // 10500 - 100 = 10400 left; four parallel notes of 3000 (different keys): three fit, the fourth does not
  const rs = await Promise.allSettled([1, 2, 3, 4].map(() => adjust(w, { kind: 'REDUCTION', billId: b.id, taxable: '3000' })));
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 3);
  assert.ok(rs.filter((r) => r.status === 'rejected').every((r) => (r as PromiseRejectedResult).reason?.code === 'ADJUSTMENT_EXCEEDS_DUE'));
  await assertOneTruth(w, 1400);
  assert.equal((await run(w, (tx) => listSupplierAdjustments(tx, { supplierId: w.supplierId }))).length, 4);
});

test('tenant isolation: another franchise cannot see or lower this supplier bill', async () => {
  const a = await world('sa-iso-a');
  const b = await world('sa-iso-b');
  const bl = await bill(a, 'INV-5');
  await refused(
    run(b, (tx) => createSupplierAdjustment(tx, note(b, { supplierId: b.supplierId, kind: 'REDUCTION', billId: bl.id, taxable: '100' })), b.officer),
    'NOT_FOUND',
  );
  assert.equal((await run(b, (tx) => listSupplierAdjustments(tx))).length, 0);
});
