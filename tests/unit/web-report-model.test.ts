import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const model = (await import('../../apps/web/src/report-model.js')) as {
  num: (v: unknown) => number;
  qty: (v: unknown) => string;
  rowMatches: (row: Record<string, unknown>, q: string) => boolean;
  lastDays: (to: string, count: number) => string[];
  tileKind: (t: { id: string; state: string }) => string;
  shares: (values: unknown[]) => number[];
  niceScale: (min: number, max: number, count?: number) => { lo: number; hi: number; ticks: number[] };
};
const { num, qty, rowMatches, lastDays, tileKind, shares } = model;

test('a figure from the server is a number: blank, missing and text count as zero', () => {
  assert.equal(num('280.00'), 280);
  assert.equal(num(null), 0);
  assert.equal(num(''), 0);
  assert.equal(num('abc'), 0);
  assert.equal(num(undefined), 0);
});

test('a quantity loses its trailing zeros and a missing one is a dash', () => {
  assert.equal(qty('5.000'), '5');
  assert.equal(qty('2.500'), '2.5');
  assert.equal(qty(null), '-');
});

test('search keeps the rows that contain every typed word, in any case, and no words keeps everything', () => {
  const row = { label: 'QA-Urea 46% 45kg', village: 'Rampur', topCategories: ['Fertiliser'], nested: { ignored: 'secret' } };
  assert.equal(rowMatches(row, ''), true);
  assert.equal(rowMatches(row, '  '), true);
  assert.equal(rowMatches(row, 'urea'), true);
  assert.equal(rowMatches(row, 'UREA rampur'), true);
  assert.equal(rowMatches(row, 'fertiliser'), true, 'a list of words is searched too');
  assert.equal(rowMatches(row, 'urea pune'), false, 'every word must match');
  assert.equal(rowMatches(row, 'secret'), false, 'a nested object is not searched');
});

test('the last days end on the given day, oldest first, one per day across a month end', () => {
  const days = lastDays('2026-03-02', 4);
  assert.deepEqual(days, ['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
  assert.equal(lastDays('2026-11-21', 14).length, 14);
  assert.equal(lastDays('2026-11-21', 14)[13], '2026-11-21');
});

test('a dashboard figure needs attention only when it is an alert with something in it', () => {
  assert.equal(tileKind({ id: 'expired_stock', state: 'OK' }), 'attention');
  assert.equal(tileKind({ id: 'net_sales', state: 'OK' }), 'activity');
  assert.equal(tileKind({ id: 'expired_stock', state: 'NO_ACTIVITY' }), 'quiet', 'an alert at zero is quiet');
  assert.equal(tileKind({ id: 'bills', state: 'INSUFFICIENT_DATA' }), 'quiet');
});

test('shares are percentages of the whole with one decimal; a negative value counts as nothing', () => {
  assert.deepEqual(shares(['280', '0']), [100, 0]);
  assert.deepEqual(shares([1, 1, 1]), [33.3, 33.3, 33.3]);
  assert.deepEqual(shares([50, -20, 50]), [50, 0, 50]);
  assert.deepEqual(shares([0, 0]), [0, 0]);
});

test('the chart axis runs in clean steps, with room below a negative bar and no awkward decimals', () => {
  // the Net payable drill-down: one bar at -2,829 (the chart adds some room beyond it first)
  const neg = model.niceScale(-2829 - 2829 * 0.16, 0);
  assert.deepEqual(neg.ticks, [-4000, -3000, -2000, -1000, 0]);
  assert.ok(neg.lo <= -2829, 'the lowest tick is at or below the lowest bar');
  const pos = model.niceScale(0, 14 + 14 * 0.16);
  assert.deepEqual(pos.ticks, [0, 5, 10, 15, 20]);
  const mixed = model.niceScale(-3281, 1392);
  assert.deepEqual(mixed.ticks, [-4000, -2000, 0, 2000]);
  for (const t of [...neg.ticks, ...pos.ticks, ...mixed.ticks]) assert.equal(Number.isInteger(t), true, `${t} is a whole number`);
  assert.deepEqual(model.niceScale(0, 0).ticks.includes(0), true, 'an all-zero axis still has a zero line');
});
