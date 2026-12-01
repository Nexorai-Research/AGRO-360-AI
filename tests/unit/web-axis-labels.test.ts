import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { axisLabelAt } from '../../apps/web/src/chart-model.js';

const labelled = (n: number, every: number) => [...Array(n).keys()].filter((i) => axisLabelAt(i, n, every));

test('the last day is labelled and no regular label sits next to it', () => {
  assert.deepEqual(labelled(30, 4), [0, 4, 8, 12, 16, 20, 24, 29]);
  assert.deepEqual(labelled(29, 4), [0, 4, 8, 12, 16, 20, 24, 28]);
  assert.deepEqual(labelled(5, 1), [0, 1, 2, 3, 4]);
});

test('a chart of one bar or equal bars is listed instead', async () => {
  // @ts-expect-error plain browser module without types
  const { barsTellNothing } = await import('../../apps/web/src/chart-model.js');
  assert.equal(barsTellNothing([{ total: 270 }]), true);
  assert.equal(barsTellNothing([{ total: 7920 }, { total: 7920 }, { total: 7920 }]), true);
  assert.equal(barsTellNothing([{ total: 55 }, { total: 1 }]), false);
  assert.equal(barsTellNothing([{ total: 5 }, { total: 0 }]), true);
});
