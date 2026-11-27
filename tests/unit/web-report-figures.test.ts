import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as model from '../../apps/web/src/report-model.js';

const M = model as Record<'figureSize' | 'biggestEntries', (...a: any[]) => any>;

test('a long or negative card figure is set smaller so it stays on one line', () => {
  assert.equal(M.figureSize('216'), '');
  assert.equal(M.figureSize('₹48,712.00'), '');
  assert.equal(M.figureSize('₹1,44,208.00'), 'long');
  assert.equal(M.figureSize('-₹10,00,03,711.00'), 'xlong');
  assert.equal(M.figureSize(undefined), '');
});

test('the largest entries of all cash and bank accounts come first, money in or out', () => {
  const entry = (date: string, debit: string, credit: string, over: object = {}) => ({
    date,
    debit,
    credit,
    narration: null,
    voucherNo: null,
    purpose: 'SALE',
    ...over,
  });
  const rows = M.biggestEntries(
    [
      { name: 'Cash', entries: [entry('2026-11-02', '100.0000', '0.0000'), entry('2026-11-03', '0.0000', '900.0000', { narration: 'Rent' })] },
      { name: 'Bank', entries: [entry('2026-11-04', '500.0000', '0.0000', { voucherNo: 'PV-1' })] },
      { name: 'Empty' },
    ],
    2,
  );
  assert.deepEqual(rows, [
    { account: 'Cash', date: '2026-11-03', what: 'Rent', in: 0, out: 900 },
    { account: 'Bank', date: '2026-11-04', what: 'PV-1', in: 500, out: 0 },
  ]);
  assert.equal(M.biggestEntries([{ name: 'Cash', entries: [entry('2026-11-02', '1', '0')] }])[0].what, 'sale');
});
