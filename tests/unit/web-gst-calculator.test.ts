import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module
import { calcGst } from '../../apps/web/src/gst-calc.js';

test('add GST: 1000 at 5% is exactly 50.00 and 1050.00', () => {
  assert.deepEqual(calcGst('1000', '5', 'add'), { gst: 50, net: 1000, total: 1050 });
});

test('remove GST: 1180 including 18% is 1000.00 before GST and 180.00 GST', () => {
  assert.deepEqual(calcGst('1180', '18', 'remove'), { gst: 180, net: 1000, total: 1180 });
});

test('rounding is to the paisa, half up, and the parts always add up', () => {
  const add = calcGst('0.05', '5', 'add'); // 0.0025 -> 0.00
  assert.equal(add.gst + add.net, add.total);
  const r = calcGst('99.99', '12', 'remove');
  assert.equal(Math.round((r.net + r.gst) * 100), 9999);
  assert.deepEqual(calcGst('10.10', '0.25', 'add'), { gst: 0.03, net: 10.1, total: 10.13 });
});

test('custom rates with decimals and a 0% rate', () => {
  assert.deepEqual(calcGst('200', '7.5', 'add'), { gst: 15, net: 200, total: 215 });
  assert.deepEqual(calcGst('500', '0', 'remove'), { gst: 0, net: 500, total: 500 });
});

test('empty and invalid input is refused, never calculated', () => {
  assert.deepEqual(calcGst('', '5', 'add'), { empty: true });
  assert.deepEqual(calcGst('100', '', 'add'), { empty: true });
  assert.equal(calcGst('-5', '5', 'add').error, 'amount');
  assert.equal(calcGst('1e3', '5', 'add').error, 'amount');
  assert.equal(calcGst('10.123', '5', 'add').error, 'amount');
  assert.equal(calcGst('1000000000000', '5', 'add').error, 'amount');
  assert.equal(calcGst('100', '101', 'add').error, 'rate');
  assert.equal(calcGst('100', 'abc', 'add').error, 'rate');
});
