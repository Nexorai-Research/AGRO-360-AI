import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { checkBatchDates, expiryFrom, lineTracking } from '../../apps/web/src/batch-dates.js';

const TODAY = '2026-12-01';
const tracked = lineTracking({ batchTracked: true, expiryTracked: true, shelfLifeMonths: null });
const shelf24 = lineTracking({ batchTracked: true, expiryTracked: true, shelfLifeMonths: 24 });

test('expiry from a manufacturing date and a shelf life, as the server works it out', () => {
  assert.equal(expiryFrom('2026-06-15', 24), '2028-06-15');
  assert.equal(expiryFrom('2026-01-31', 1), '2026-02-28', 'a shorter month ends on its last day');
  assert.equal(expiryFrom('2026-11-30', 3), '2027-02-28');
  assert.equal(expiryFrom('', 12), '');
  assert.equal(expiryFrom('2026-01-01', 0), '');
});

test('what a line needs follows the product', () => {
  assert.deepEqual(lineTracking(null), { batch: false, expiry: false, shelfLifeMonths: null, any: false });
  assert.deepEqual(lineTracking({ batchTracked: false, expiryTracked: false }), { batch: false, expiry: false, shelfLifeMonths: null, any: false });
  assert.equal(lineTracking({ batchTracked: false, expiryTracked: true }).batch, true, 'an expiring product is always batch tracked');
  assert.equal(shelf24.shelfLifeMonths, 24);
});

test('the dates are checked in words', () => {
  const at = { today: TODAY, receivedOn: TODAY, tracking: tracked };
  assert.match(checkBatchDates({}, at).problem, /batch number/);
  assert.match(checkBatchDates({ batchNo: 'B1' }, at).problem, /expiry date/);
  assert.match(checkBatchDates({ batchNo: 'B1', mfgDate: '2026-12-05', expiryDate: '2028-01-01' }, at).problem, /future/);
  assert.match(checkBatchDates({ batchNo: 'B1', mfgDate: '2026-06-01', expiryDate: '2026-05-01' }, at).problem, /after the manufacturing date/);
  assert.match(checkBatchDates({ batchNo: 'B1', expiryDate: '2026-11-30' }, at).problem, /already expired/);
  const fine = checkBatchDates({ batchNo: 'B1', mfgDate: '2026-06-01', expiryDate: '2028-06-01' }, at);
  assert.equal(fine.problem, '');
  assert.equal(fine.note, '18 months of life left.');
});

test('with a shelf life the manufacturing date is enough, and the worked-out expiry is shown', () => {
  const r = checkBatchDates({ batchNo: 'B1', mfgDate: '2026-06-15' }, { today: TODAY, receivedOn: TODAY, tracking: shelf24 });
  assert.equal(r.problem, '');
  assert.equal(r.workedExpiry, '2028-06-15');
  assert.match(r.note, /worked out from the shelf life: 2028-06-15/);
  assert.match(checkBatchDates({ batchNo: 'B1' }, { today: TODAY, tracking: shelf24 }).problem, /or the manufacturing date/);
});

test('a product with no batch asks for nothing, but typed dates are still checked', () => {
  const none = { today: TODAY, tracking: lineTracking({ batchTracked: false, expiryTracked: false }) };
  assert.deepEqual(checkBatchDates({}, none), { problem: '', note: '' });
  assert.match(checkBatchDates({ mfgDate: '2026-06-01', expiryDate: '2026-01-01' }, none).problem, /after the manufacturing date/);
});
