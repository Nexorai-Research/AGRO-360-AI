import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { canTotal, isMoneyTitle, plainAmount, showAmount } from '../../apps/web/src/money-columns.js';

test('money columns are found by their heading, rates and counts are not money', () => {
  for (const t of ['Value', 'Total', 'Outstanding', '0-30', '180+', 'Not due']) assert.equal(isMoneyTitle(t), true, t);
  for (const t of ['Rate %', 'Qty', 'Days', 'Precision', 'Name']) assert.equal(isMoneyTitle(t), false, t);
  assert.equal(canTotal('Balance (Dr - Cr)'), false);
  assert.equal(canTotal('Average cost'), false);
  assert.equal(canTotal('Value'), true);
});

test('only plain money is rewritten, with the sign before the rupee', () => {
  assert.equal(plainAmount('1,23,456.50'), 123456.5);
  assert.equal(plainAmount('-80.00'), -80);
  assert.equal(plainAmount('₹100.00'), null);
  assert.equal(plainAmount('2026-11'), null);
  assert.equal(plainAmount('5.000'), null);
  assert.equal(showAmount(-80), '−₹80.00');
  assert.equal(showAmount(123456.5), '₹1,23,456.50');
});
