import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const hr = (await import('../../apps/web/src/hr-model.js')) as {
  advanceSchedule: (a: unknown, n: unknown, i: unknown) => { count: number; each: string; last: string } | null;
  scheduleText: (a: unknown, n: unknown, i: unknown, money: (v: string) => string) => string;
  advanceTotals: (rows: Record<string, unknown>[]) => { given: number; recovered: number; balance: number; waiting: number };
  leaveByType: (types: Record<string, unknown>[], rows: Record<string, unknown>[]) => Record<string, unknown>[];
};
// @ts-expect-error plain browser module without types
const toast = (await import('../../apps/web/src/toast-time.js')) as { errorToastMs: (m: string) => number };
const money = (v: string): string => `₹${v}`;

test('the instalments add up to the advance: the last one takes the rounding', () => {
  assert.deepEqual(hr.advanceSchedule('5.00', 3, '1.67'), { count: 3, each: '1.67', last: '1.66' });
  assert.deepEqual(hr.advanceSchedule('1111.00', 3, '370.34'), { count: 3, each: '370.34', last: '370.32' });
  assert.equal(hr.scheduleText('5.00', 3, '1.67', money), '2 × ₹1.67, then ₹1.66');
  assert.equal(hr.scheduleText('300.00', 3, '100.00', money), '3 × ₹100.00');
});

test('an advance that runs out early never shows a negative last instalment', () => {
  assert.deepEqual(hr.advanceSchedule('0.05', 10, '0.01'), { count: 5, each: '0.01', last: '0.01' });
  assert.equal(hr.advanceSchedule('0', 3, '1'), null);
});

test('advance totals leave out requests not paid yet and cancelled ones', () => {
  const rows = [
    { status: 'OPEN', amount: '5.00', recovered: '0', balance: '5.00' },
    { status: 'CLOSED', amount: '10.00', recovered: '10.00', balance: '0.00' },
    { status: 'PENDING', amount: '99.00', recovered: '0', balance: '99.00' },
    { status: 'CANCELLED', amount: '7.00', recovered: '0', balance: '7.00' },
  ];
  assert.deepEqual(hr.advanceTotals(rows), { given: 15, recovered: 10, balance: 5, waiting: 1 });
});

test('every leave type is listed with what was taken and applied for in the period, zeros included', () => {
  const rows = [{ byType: { a: { approved: 1, pending: 0 } } }, { byType: { a: { approved: 0.5, pending: 2 } } }];
  const out = hr.leaveByType(
    [
      { id: 'a', name: 'Casual', paid: true, yearlyQuota: '12' },
      { id: 'b', name: 'Sick', paid: false, yearlyQuota: '6' },
    ],
    rows,
  );
  assert.deepEqual(out, [
    { id: 'a', name: 'Casual', paid: true, quota: 12, taken: 1.5, applied: 2 },
    { id: 'b', name: 'Sick', paid: false, quota: 6, taken: 0, applied: 0 },
  ]);
});

test('a short error leaves quickly, a long instruction stays longer, never for a minute', () => {
  assert.ok(toast.errorToastMs('your login is not linked to an employee record') < 10_000);
  assert.ok(toast.errorToastMs('x'.repeat(230)) > 15_000);
  assert.equal(toast.errorToastMs('x'.repeat(2000)), 20_000);
});
