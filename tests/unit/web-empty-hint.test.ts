import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { createLabel, hintText } from '../../apps/web/src/empty-hint.js';

test('an empty list points at the nearest create button', () => {
  assert.equal(createLabel(['Columns', 'Add seed lot', 'Download CSV']), 'Add seed lot');
  assert.equal(createLabel(['View', 'Download CSV']), '');
  assert.equal(hintText('Open recall'), ' Press "Open recall" to add the first one.');
  assert.equal(hintText(''), '');
});
