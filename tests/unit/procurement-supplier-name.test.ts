import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSupplier } from '../../modules/procurement/src/domain/procurement.ts';

test('a supplier name cannot carry markup, on create or on change', () => {
  for (const mode of ['create', 'update'] as const)
    assert.throws(() => parseSupplier({ name: '<script>alert(1)</script>', stateCode: '27' }, mode), /cannot contain|VALIDATION|invalid/i);
});

test('ordinary punctuation in a supplier name is still taken', () => {
  for (const name of ['Shree Ganesh Agro & Sons (Pune)', "Kisan's Choice - Unit 2"])
    assert.equal(parseSupplier({ name, stateCode: '27' }, 'create').name, name);
});
