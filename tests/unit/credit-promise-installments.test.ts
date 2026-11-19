import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePromise } from '../../modules/credit/src/domain/collections.ts';

test('a promise to pay is still one amount and one date', () => {
  const p = parsePromise({ amount: '5000', promiseDate: '2027-03-01' });
  assert.equal(p.installments, null);
  assert.equal(p.remindDaysBefore, null);
});

test('a promise can be a schedule of instalments that add up to the amount, in rising order, ending on the promised date', () => {
  const p = parsePromise({
    amount: '1000.00',
    promiseDate: '2027-02-01',
    remindDaysBefore: 3,
    installments: [
      { amount: '333.33', promiseDate: '2026-12-01' },
      { amount: '333.33', promiseDate: '2027-01-01' },
      { amount: '333.34', promiseDate: '2027-02-01' },
    ],
  });
  assert.equal(p.installments?.length, 3);
  assert.equal(p.remindDaysBefore, 3);
});

test('instalments that do not add up, are out of order, or do not end on the promised date are refused', () => {
  const base = { amount: '1000.00', promiseDate: '2027-02-01' };
  assert.throws(
    () =>
      parsePromise({
        ...base,
        installments: [
          { amount: '500', promiseDate: '2026-12-01' },
          { amount: '400', promiseDate: '2027-02-01' },
        ],
      }),
    /add up/,
  );
  assert.throws(
    () =>
      parsePromise({
        ...base,
        installments: [
          { amount: '500', promiseDate: '2027-02-01' },
          { amount: '500', promiseDate: '2026-12-01' },
        ],
      }),
    /rising order/,
  );
  assert.throws(
    () =>
      parsePromise({
        ...base,
        installments: [
          { amount: '500', promiseDate: '2026-12-01' },
          { amount: '500', promiseDate: '2027-03-01' },
        ],
      }),
    /last instalment date/,
  );
  assert.throws(() => parsePromise({ ...base, installments: [{ amount: '1000', promiseDate: '2027-02-01' }] }), /at least 2/);
  assert.throws(() => parsePromise({ ...base, remindDaysBefore: 99 }), /remindDaysBefore/);
});
