import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { codeToWords } from '../../apps/web/src/code-text.js';

test('stored codes read as words in lists', () => {
  assert.equal(codeToWords('Status', 'PART_RECEIVED'), 'Part received');
  assert.equal(codeToWords('Outcome', 'COMPLETED'), 'Completed');
  assert.equal(codeToWords('Method', 'manual'), 'Manual');
  assert.equal(codeToWords('Type', 'cash flow'), 'Cash flow');
});

test('identifiers and ordinary text are left alone', () => {
  assert.equal(codeToWords('Code', 'FERT_BAG'), 'FERT_BAG');
  assert.equal(codeToWords('Batch', 'DB_041'), 'DB_041');
  assert.equal(codeToWords('Name', 'manual'), 'manual');
  assert.equal(codeToWords('Village', 'sangola'), 'sangola');
  assert.equal(codeToWords('Status', 'Active'), 'Active');
});
