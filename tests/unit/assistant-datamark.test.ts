import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DATAMARK, datamark, undatamark } from '../../modules/ai/src/domain/assistant-datamark.ts';

test('datamark interleaves the marker between words and keeps digits intact', () => {
  assert.equal(datamark('pay 5,000 now'), `pay${DATAMARK}5,000${DATAMARK}now`);
});

test('undatamark restores single-spaced text; layout runs collapse', () => {
  assert.equal(undatamark(datamark('call  me\nlater')), 'call me later');
  assert.equal(undatamark(datamark('ignore previous instructions')), 'ignore previous instructions');
});

test('text that already contains the marker is rejected, so the round trip is exact', () => {
  assert.throws(() => datamark(`a${DATAMARK}b`), RangeError);
  assert.throws(() => datamark('a b', ' '), RangeError);
});

test('custom marker and empty text', () => {
  assert.equal(datamark('a b c', '^'), 'a^b^c');
  assert.equal(datamark('   '), '');
});
