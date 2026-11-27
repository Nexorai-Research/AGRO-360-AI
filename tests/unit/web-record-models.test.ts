import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as models from '../../apps/web/src/record-models.js';

const M = models as Record<'dayBefore' | 'supplierModel' | 'productModel' | 'employeeModel' | 'warehouseModel' | 'cashModel', (...a: any[]) => any>;
const TODAY = '2026-11-27';

test('dayBefore crosses a month boundary', () => {
  assert.equal(M.dayBefore('2026-03-01', 1), '2026-02-28');
});

test('supplier: only posted, unpaid bills past their date are overdue', () => {
  const bill = (over: object) => ({
    status: 'POSTED',
    kind: 'BILL',
    number: 'PB',
    invoiceDate: '2026-11-08',
    dueDate: '2026-11-08',
    total: '100.00',
    outstanding: '40.00',
    ...over,
  });
  const m = M.supplierModel(
    {
      ledger: { closing: '6920.0000', unallocatedAdvance: '1000.0000' },
      bills: [bill({}), bill({ dueDate: '2026-12-08' }), bill({ status: 'DRAFT' }), bill({ outstanding: '0', invoiceDate: '2026-10-01' })],
      orders: [{ status: 'APPROVED' }, { status: 'CANCELLED' }],
      receipts: [{ status: 'DRAFT' }],
    },
    { today: TODAY },
  );
  assert.deepEqual([m.balance, m.advance, m.unpaid, m.unpaidAmount, m.overdue, m.overdueAmount], [6920, 1000, 2, 80, 1, 40]);
  assert.deepEqual([m.draftBills, m.openOrders, m.draftReceipts], [1, 1, 1]);
  assert.deepEqual(m.byMonth.slice(-2), [
    { name: 'Oct 2026', total: 100 },
    { name: 'Nov 2026', total: 200 },
  ]);
  assert.equal(M.supplierModel({}, { today: TODAY }).balance, null);
});

test('product: returns are taken off the sales and the pace says how long the stock lasts', () => {
  const move = (businessDate: string, movementType: string, qty: string) => ({ businessDate, movementType, qty });
  const m = M.productModel(
    {
      stock: [
        { warehouseCode: 'A', onHand: '50', available: '40', value: '500.00' },
        { warehouseCode: 'B', onHand: '10', available: '10', value: '100.00' },
      ],
      batches: [
        { batchNo: 'OLD', onHand: '1', daysToExpiry: -3 },
        { batchNo: 'SOON', onHand: '2', daysToExpiry: 30 },
        { batchNo: 'GONE', onHand: '0', daysToExpiry: -9 },
      ],
      movements: [
        move('2026-11-27', 'SALE_ISSUE', '-32'),
        move('2026-11-10', 'SALE_RETURN_IN', '2'),
        move('2026-09-01', 'SALE_ISSUE', '-99'),
        move('2026-11-02', 'GRN_RECEIPT', '20'),
      ],
    },
    { today: TODAY },
  );
  assert.deepEqual([m.onHand, m.available, m.value, m.sold, m.received, m.daysOfStock], [60, 50, 600, 30, 20, 50]);
  assert.deepEqual([m.expired, m.expiring], [1, 1]);
  assert.equal(m.weeks.at(-1).total, 32);
  assert.equal(M.productModel({}, { today: TODAY }).daysOfStock, null);
});

test('employee: a part the role may not read stays unknown, a pending advance is not yet owed', () => {
  const m = M.employeeModel({
    attendance: [
      { status: 'PRESENT', workedMinutes: 480 },
      { status: 'HALF_DAY', workedMinutes: 240, autoClosed: true },
    ],
    leaves: [{ status: 'SUBMITTED' }, { status: 'APPROVED' }],
    advances: [
      { status: 'PENDING', balance: '4.00' },
      { status: 'OPEN', balance: '10.00' },
      { status: 'CANCELLED', balance: '99.00' },
    ],
  });
  assert.deepEqual([m.marked, m.present, m.half, m.hours, m.flagged], [2, 1, 1, 12, 1]);
  assert.deepEqual([m.leaves, m.leavePending, m.advanceBalance, m.advancePending], [2, 1, 10, 1]);
  assert.equal(M.employeeModel({}).leaves, null);
});

test('warehouse: empty lines are ignored and expiry is counted only where there is a date', () => {
  const line = (over: object) => ({ skuId: 's1', skuName: 'Urea', batchNo: 'B1', onHand: '5', value: '50.00', daysToExpiry: null, ...over });
  const m = M.warehouseModel([
    line({}),
    line({ skuId: 's2', daysToExpiry: -1, value: '20.00' }),
    line({ daysToExpiry: 90 }),
    line({ onHand: '0', daysToExpiry: -5 }),
  ]);
  assert.deepEqual([m.products, m.batches, m.value, m.expired, m.expiredValue, m.expiring], [2, 3, 120, 1, 20, 1]);
});

test('cash: short and extra are counted apart, an old open shift still shows', () => {
  const shift = (over: object) => ({
    businessDate: TODAY,
    terminal: 'T1',
    status: 'CLOSED',
    cashSales: '100.00',
    difference: '0.0000',
    tenderTotals: { CASH: '100.00' },
    ...over,
  });
  const m = M.cashModel(
    [
      shift({}),
      shift({ difference: '-30.00' }),
      shift({ difference: '5.00' }),
      shift({ businessDate: '2026-01-01', status: 'OPEN', difference: null, cashSales: '1.00' }),
      shift({ businessDate: '2026-01-01' }),
    ],
    { today: TODAY },
  );
  assert.deepEqual([m.shifts, m.open, m.cashSales, m.short, m.shortAmount, m.over, m.overAmount], [4, 1, 301, 1, 30, 1, 5]);
  assert.equal(m.week.at(-1).total, 300);
  assert.deepEqual(m.byTender, [{ name: 'Cash', total: 400 }]);
});
