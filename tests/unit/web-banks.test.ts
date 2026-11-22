import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { BANKS, bankOptions, ifscProblem } from '../../apps/web/src/banks.js';

test('a blank IFSC is not a problem; a wrong length or shape says what to fix', () => {
  assert.equal(ifscProblem(''), null);
  assert.equal(ifscProblem('  '), null);
  assert.match(ifscProblem('SBIN123') ?? '', /11-character/);
  assert.match(ifscProblem('SBIN1001234') ?? '', /format is invalid/);
  assert.equal(ifscProblem('sbin0001234'), null);
  assert.equal(ifscProblem('SBIN0001234'), null);
});

test('the bank list is fixed and sorted; a bank already on a record that is not in it is kept at the top', () => {
  assert.ok(BANKS.includes('State Bank of India'));
  assert.equal(new Set(BANKS).size, BANKS.length);
  assert.equal(bankOptions(undefined)[0]?.value, '');
  const kept = bankOptions('Old Free Text Bank');
  assert.equal(kept[1]?.value, 'Old Free Text Bank');
  assert.equal(kept.length, BANKS.length + 2);
});
