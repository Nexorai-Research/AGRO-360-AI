import { test } from 'node:test';
import assert from 'node:assert/strict';

// UC-250: the bars of the plain-words report chart. Pure; the screen only paints what this says.
// @ts-expect-error plain browser module without types
const { barChartModel } = (await import('../../apps/web/src/chart-model.js')) as {
  barChartModel: (
    rows: unknown,
    opts?: { max?: number },
  ) => {
    bars: { label: string; fullLabel: string; value: number; negative: boolean; start: number; length: number; sharePct: number | null }[];
    hasNegative: boolean;
    omitted: number;
    drawable: boolean;
    reason: string | null;
    domain: { min: number; max: number };
  };
};

test('bars share one scale from zero: a bar twice as long is twice the value, in the order the report gave', () => {
  const m = barChartModel([
    { label: 'Urea', value: 1000, sharePct: 50 },
    { label: 'DAP', value: 500, sharePct: 25 },
    { label: 'Seed', value: 500, sharePct: 25 },
  ]);
  assert.equal(m.drawable, true);
  assert.deepEqual(
    m.bars.map((b) => b.label),
    ['Urea', 'DAP', 'Seed'],
  );
  assert.equal(m.bars[0]!.start, 0);
  assert.equal(m.bars[0]!.length, 1);
  assert.equal(m.bars[1]!.length, 0.5);
  assert.equal(m.hasNegative, false);
  assert.equal(m.bars[0]!.sharePct, 50);
});

test('a negative value points left of the zero line and is never hidden; the scale covers both sides', () => {
  const m = barChartModel([
    { label: 'Pune', value: 300 },
    { label: 'Nashik', value: -100 },
  ]);
  assert.equal(m.hasNegative, true);
  assert.deepEqual(m.domain, { min: -100, max: 300 });
  const [pos, neg] = m.bars as [(typeof m.bars)[number], (typeof m.bars)[number]];
  assert.equal(pos.start, 0.25); // zero sits a quarter of the way along
  assert.equal(pos.length, 0.75);
  assert.equal(neg.negative, true);
  assert.equal(neg.start, 0);
  assert.equal(neg.length, 0.25);
  assert.ok(Math.abs(pos.start + pos.length - 1) < 1e-9 && Math.abs(neg.start + neg.length - 0.25) < 1e-9);
});

test('nothing is drawn, and the reason is said, for no rows, one row, all zeros and non-numbers; non-numeric rows are dropped', () => {
  for (const rows of [
    [],
    null,
    undefined,
    [{ label: 'a', value: 5 }],
    [
      { label: 'a', value: 0 },
      { label: 'b', value: 0 },
    ],
    [
      { label: 'a', value: 'x' },
      { label: 'b', value: NaN },
    ],
  ]) {
    const m = barChartModel(rows);
    assert.equal(m.drawable, false);
    assert.ok(m.reason && m.reason.length > 5);
    assert.deepEqual(m.bars, []);
  }
  const m = barChartModel([
    { label: 'a', value: 4 },
    { label: 'b', value: 'x' },
    { label: 'c', value: 2 },
  ]);
  assert.deepEqual(
    m.bars.map((b) => b.label),
    ['a', 'c'],
  );
});

test('only the first bars are drawn and the rest are counted; a long or blank label is shortened but kept in full', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ label: `Item ${i + 1}`, value: 100 - i }));
  const m = barChartModel(rows);
  assert.equal(m.bars.length, 12);
  assert.equal(m.omitted, 3);
  assert.equal(barChartModel(rows, { max: 5 }).bars.length, 5);
  const long = 'A very long product name that does not fit in the label column';
  const s = barChartModel([
    { label: long, value: 3 },
    { label: '  ', value: 1 },
  ]);
  assert.ok(s.bars[0]!.label.length <= 28 && s.bars[0]!.label.endsWith('…'));
  assert.equal(s.bars[0]!.fullLabel, long);
  assert.equal(s.bars[1]!.label, '(blank)');
});
