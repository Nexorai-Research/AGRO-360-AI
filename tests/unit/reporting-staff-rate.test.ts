import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billsPerHour } from '../../modules/reporting/src/domain/metrics.ts';

test('bills per hour is shown only for a real shift', () => {
  assert.equal(billsPerHour(216, 0.01), null);
  assert.equal(billsPerHour(216, 0), null);
  assert.equal(billsPerHour(30, 8), '3.75');
  assert.equal(billsPerHour(10, 1), '10.00');
});
