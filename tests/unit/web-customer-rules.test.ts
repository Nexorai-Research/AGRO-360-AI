import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { customerNameProblem } from '../../apps/web/src/customer-rules.js';

test('a customer name needs at least 3 letters', () => {
  assert.equal(customerNameProblem('as'), 'Enter the full name (at least 3 letters).');
  assert.equal(customerNameProblem('Ram'), '');
  assert.equal(customerNameProblem('Sita Bai'), '');
  assert.equal(customerNameProblem(''), '');
  assert.equal(customerNameProblem('Ram123'), 'Name can contain letters only.');
});
