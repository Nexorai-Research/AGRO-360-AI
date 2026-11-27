import { test } from 'node:test';
import assert from 'node:assert/strict';

// The figures of the Inventory, Purchases, Sales and Staff dashboards. Pure; the screens only paint what these say.
// @ts-expect-error plain browser module without types
const m = (await import('../../apps/web/src/dashboard-models.js')) as Record<string, (...a: any[]) => any>;

test('expiry: batches fall into 30-day windows, the soonest come first, and a cut-off list says so', () => {
  const r = m.expiryModel!({
    total: 5,
    items: [
      { daysToExpiry: 75, valueAtRisk: '0.2000' },
      { daysToExpiry: 30, valueAtRisk: '0.1000' },
      { daysToExpiry: 31, valueAtRisk: null },
    ],
  });
  assert.deepEqual(
    r.windows.map((w: any) => [w.count, w.value]),
    [
      [1, 0.1],
      [1, 0],
      [1, 0.2],
    ],
  );
  assert.equal(r.value, 0.3);
  assert.deepEqual(
    r.soonest.map((b: any) => b.daysToExpiry),
    [30, 31, 75],
  );
  assert.equal(r.partial, true);
});

test('stock value: a product held in two branches is one line', () => {
  assert.deepEqual(
    m.stockValueModel!({
      rows: [
        { skuName: 'Urea', value: '10.0000' },
        { skuName: 'DAP', value: '15.0000' },
        { skuName: 'Urea', value: '10.0000' },
      ],
    }),
    [
      { name: 'Urea', total: 20 },
      { name: 'DAP', total: 15 },
    ],
  );
});

test('payables: past due is everything but "not due"; an advance paid is shown apart', () => {
  const r = m.payablesModel!({
    totals: { NOT_DUE: '5.0000', '1-30': '7.0000', '90+': '3.0000' },
    rows: [{ supplierName: 'A', total: '15.0000', unallocatedAdvance: '4.0000' }],
  });
  assert.deepEqual([r.total, r.overdue, r.advance, r.supplierCount], [15, 10, 4, 1]);
});

test('sales: today is the last day of the report, a day without bills is zero, a day of returns draws no bar but counts', () => {
  const r = m.salesModel!(
    {
      to: '2026-03-02',
      rows: [
        { label: '2026-02-28', netSales: '300.00', bills: 3 },
        { label: '2026-03-02', netSales: '-50.00', bills: 0 },
      ],
    },
    { days: 3 },
  );
  assert.deepEqual(
    r.series.map((d: any) => [d.key, d.total]),
    [
      ['2026-02-28', 300],
      ['2026-03-01', 0],
      ['2026-03-02', 0],
    ],
  );
  assert.deepEqual([r.today, r.total, r.bills, r.avgBill], [-50, 250, 3, 83.33]);
});

test('tenders: cancelled bills are left out', () => {
  const r = m.tenderModel!([
    { status: 'FINALIZED', tenderMode: 'CASH', total: '70.0000' },
    { status: 'CANCELLED', tenderMode: 'CASH', total: '999.0000' },
    { status: 'FINALIZED', tenderMode: 'CREDIT', total: '100.0000' },
  ]);
  assert.equal(r.bills, 2);
  assert.deepEqual(r.modes, [
    { name: 'Credit (udhari)', total: 100 },
    { name: 'Cash', total: 70 },
  ]);
});

test('attendance: exited staff are not counted and no record means not marked', () => {
  const r = m.attendanceModel!(
    [
      { id: '1', status: 'ACTIVE', branchName: 'Main' },
      { id: '2', status: 'ON_LEAVE', branchName: 'Main' },
      { id: '3', status: 'EXITED', branchName: 'Main' },
    ],
    [{ employeeId: '1', status: 'PRESENT' }],
  );
  assert.deepEqual([r.active, r.present, r.notMarked], [2, 1, 1]);
  assert.deepEqual(r.byBranch, [{ name: 'Main', total: 2 }]);
});

test('payroll: drafts and reversed runs are not pay; months are added across branches', () => {
  const r = m.payrollModel!([
    { period: '2026-02', status: 'PAID', netTotal: '100.0000' },
    { period: '2026-02', status: 'APPROVED', netTotal: '50.0000' },
    { period: '2026-03', status: 'CALCULATED', netTotal: '10.0000' },
    { period: '2026-03', status: 'REVERSED', netTotal: '999.0000' },
    { period: '2026-04', status: 'DRAFT', netTotal: '999.0000' },
  ]);
  assert.deepEqual(r.latest, { period: '2026-03', total: 10 });
  assert.deepEqual(r.series[0], { period: '2026-02', total: 150 });
  assert.deepEqual([r.toApprove, r.toPay], [1, 1]);
});
