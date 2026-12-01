import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as model from '../../apps/web/src/invoice-board-model.js';

const M = model as Record<
  'payState' | 'figures' | 'monthWindows' | 'change' | 'matching' | 'ordered' | 'pageNumbers' | 'initials' | 'paidWords',
  (...a: any[]) => any
>;

const bill = (number: string, total: string, creditAmount = '0', status = 'FINALIZED', customerName: string | null = null) => ({
  number,
  total,
  creditAmount,
  status,
  customerName,
  tenderMode: 'CASH',
  invoiceDate: '2026-11-01',
});

test('paid, part credit and full credit are told apart', () => {
  assert.deepEqual([M.payState(bill('1', '100')), M.payState(bill('2', '100', '40')), M.payState(bill('3', '100', '100'))], ['PAID', 'PART', 'CREDIT']);
});

test('a cancelled bill adds nothing to the amount', () => {
  const f = M.figures([bill('1', '100.10'), bill('2', '200.20', '50'), bill('3', '999', '0', 'CANCELLED')]);
  assert.deepEqual(f, { bills: 2, amount: 300.3, paid: 1, credit: 1, cancelled: 1 });
});

test('the month before is compared over the same days, and a short month ends on its last day', () => {
  assert.deepEqual(M.monthWindows('2026-03-31'), {
    now: { from: '2026-03-01', to: '2026-03-31' },
    before: { from: '2026-02-01', to: '2026-02-28' },
  });
  assert.equal(M.monthWindows('2026-01-15').before.to, '2025-12-15');
});

test('no change figure without something before', () => {
  assert.equal(M.change(5, 0), null);
  assert.equal(M.change(115, 100), 15);
  assert.equal(M.change(90, 100), -10);
});

test('search and filters narrow the list', () => {
  const rows = [bill('INV-1', '10', '0', 'FINALIZED', 'Ramesh'), bill('INV-2', '10', '10'), bill('INV-3', '10', '10', 'CANCELLED')];
  assert.deepEqual(
    M.matching(rows, { q: 'rame' }).map((r: any) => r.number),
    ['INV-1'],
  );
  assert.deepEqual(
    M.matching(rows, { q: 'walk', pay: 'CREDIT' }).map((r: any) => r.number),
    ['INV-2'],
  );
  assert.equal(M.matching(rows, {}).length, 3);
});

test('sorting compares amounts as numbers and numbers in text naturally', () => {
  const rows = [bill('INV-10', '9'), bill('INV-2', '100')];
  assert.deepEqual(
    M.ordered(rows, 'number', 1).map((r: any) => r.number),
    ['INV-2', 'INV-10'],
  );
  assert.deepEqual(
    M.ordered(rows, 'total', 1).map((r: any) => r.number),
    ['INV-10', 'INV-2'],
  );
});

test('page numbers leave gaps in a long list', () => {
  assert.deepEqual(M.pageNumbers(0, 1), [0]);
  assert.deepEqual(M.pageNumbers(0, 54), [0, 1, null, 53]);
  assert.deepEqual(M.pageNumbers(10, 54), [0, null, 9, 10, 11, null, 53]);
});

test('initials of a name', () => {
  assert.equal(M.initials('ramesh kumar patil'), 'RK');
  assert.equal(M.initials(''), '');
});

test('paidWords: each way the bill was paid, then credit; the summary only when the ways are not known', () => {
  assert.deepEqual(M.paidWords({ payModes: ['CASH'], creditAmount: '123', tenderMode: 'MIXED' }), ['Cash', 'Credit']);
  assert.deepEqual(M.paidWords({ payModes: ['CASH', 'UPI_MANUAL'], creditAmount: '0', tenderMode: 'MIXED' }), ['Cash', 'UPI']);
  assert.deepEqual(M.paidWords({ payModes: [], creditAmount: '600', tenderMode: 'CREDIT' }), ['Credit']);
  assert.deepEqual(M.paidWords({ tenderMode: 'MIXED', creditAmount: '0' }), ['Split']);
  assert.deepEqual(M.paidWords({ tenderMode: 'UPI_MANUAL', creditAmount: '0' }), ['UPI']);
});
