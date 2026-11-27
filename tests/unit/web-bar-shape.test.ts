import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as shape from '../../apps/web/src/bar-shape.js';

const R = shape as Record<'byRank' | 'isSequence', (...a: any[]) => any>;
const S = shape as Record<'barShare' | 'figureRoom', (...a: any[]) => number>;

test('the longest bar is full, others in proportion, a loss by its size', () => {
  assert.equal(S.barShare(4.2, 4.2), 1);
  assert.equal(S.barShare(2, 4), 0.5);
  assert.equal(S.barShare(-1, 4), 0.25);
});

test('zero draws no bar and a tiny value still shows', () => {
  assert.equal(S.barShare(0, 10), 0);
  assert.equal(S.barShare(5, 0), 0);
  assert.equal(S.barShare(1, 100000), 0.02);
});

test('room is kept for the longest figure', () => {
  assert.equal(S.figureRoom(['₹5.00', '-₹1,49,208.00']), '-₹1,49,208.00'.length + 2);
  assert.equal(S.figureRoom([]), 3);
});

test('the biggest comes first at step 0, equals share a colour, nothing has none', () => {
  const got = R.byRank([10, 30, 20, 20, 0], (v: number) => v);
  assert.deepEqual(
    got.map((x: any) => x.row),
    [30, 20, 20, 10, 0],
  );
  assert.deepEqual(
    got.map((x: any) => x.step),
    [0, 1 / 8, 1 / 8, 2 / 8, null],
  );
});

test('many rows still get their own colour, within the same range', () => {
  const steps = R.byRank(
    [...Array(30).keys()].map((n) => n + 1),
    (v: number) => v,
  ).map((x: any) => x.step);
  assert.equal(new Set(steps).size, 30);
  assert.deepEqual([steps[0], steps.at(-1)], [0, 1]);
});

test('the order follows the figures given, and the list passed in is left alone', () => {
  const rows = [
    { n: 'a', v: 1 },
    { n: 'b', v: 2 },
  ];
  assert.equal(R.byRank(rows, (r: any) => r.v)[0].row.n, 'b');
  assert.equal(rows[0]!.n, 'a');
});

test('days, months, hours and age bands are not ranked; names are', () => {
  for (const labels of [
    ['2026-11-25', '2026-11-26'],
    ['21/11', '22/11'],
    ['Nov 2026', 'Dec 2026'],
    ['09:00', '10:00'],
    ['Not due', '1–30 days', '31–60 days'],
    ['2024-25', '2025-26'],
  ])
    assert.equal(R.isSequence(labels), true, labels.join());
  for (const labels of [
    ['Demo Product 007', 'NPK 10-26-26 50kg'],
    ['Cash', 'UPI', 'Card'],
    ['Mayur Traders', 'Marathe Agro'],
  ])
    assert.equal(R.isSequence(labels), false, labels.join());
});
