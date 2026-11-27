import { test } from 'node:test';
import assert from 'node:assert/strict';

// The Collections dashboard figures (UC-167 / UC-230). Pure; the screen only paints what this says.
// @ts-expect-error plain browser module without types
const { duesModel, promiseModel, villageModel } = (await import('../../apps/web/src/collections-model.js')) as {
  duesModel: (aging: unknown, opts?: { top?: number }) => Record<string, any>;
  promiseModel: (items: unknown, asOn: string) => { today: number; late: number };
  villageModel: (report: unknown, opts?: { top?: number }) => { villages: { name: string; total: number }[]; omitted: number };
};

const row = (customerName: string, buckets: Record<string, string>, total: string, onAccount = '0.0000') => ({
  customerId: customerName,
  customerName,
  buckets,
  total,
  onAccount,
});

test('dues: overdue is everything past its date, customers are ranked by what they owe, an advance is not taken off', () => {
  const m = duesModel({
    totals: { NOT_DUE: '100.1000', '0-30': '200.2000', '180+': '0.1000' },
    rows: [
      row('Asha', { NOT_DUE: '100.1000' }, '100.1000'),
      row('Bala', { '0-30': '200.2000', '180+': '0.1000' }, '200.3000'),
      row('Chitra', {}, '0.0000', '50.0000'),
    ],
  });
  assert.equal(m.total, 300.4);
  assert.equal(m.overdue, 200.3);
  assert.equal(m.overduePct, 67);
  assert.equal(m.advance, 50);
  assert.equal(m.debtorCount, 2, 'a customer with only an advance owes nothing');
  assert.equal(m.overdueCount, 1);
  assert.deepEqual(
    m.debtors.map((d: { name: string; overdue: number; oldest: string | null }) => [d.name, d.overdue, d.oldest]),
    [
      ['Bala', 200.3, 'Over 180 days'],
      ['Asha', 0, null],
    ],
  );
});

test('dues: nothing owed gives zeroes, not a division by zero', () => {
  const m = duesModel({ totals: {}, rows: [] });
  assert.deepEqual([m.total, m.overdue, m.overduePct, m.debtorCount, m.debtors.length], [0, 0, 0, 0, 0]);
  assert.equal(m.buckets.length, 6);
});

test('villages: only those with money open, largest first, and the ones left out are counted', () => {
  const m = villageModel(
    {
      rows: [
        { label: 'Wadi', outstanding: '10.00' },
        { label: 'Paid Up', outstanding: '0.00' },
        { label: 'Shirur', outstanding: '90.00' },
        { label: '', outstanding: '5.00' },
      ],
    },
    { top: 2 },
  );
  assert.deepEqual(
    m.villages.map((v) => v.name),
    ['Shirur', 'Wadi'],
  );
  assert.equal(m.omitted, 1);
});

test('promises: only pending ones, today apart from those whose date has passed', () => {
  const items = [
    { status: 'PENDING', promiseDate: '2026-11-27' },
    { status: 'PENDING', promiseDate: '2026-11-20' },
    { status: 'PENDING', promiseDate: '2026-11-30' },
    { status: 'KEPT', promiseDate: '2026-11-20' },
  ];
  assert.deepEqual(promiseModel(items, '2026-11-27'), { today: 1, late: 1 });
});
