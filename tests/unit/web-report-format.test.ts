import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const model = (await import('../../apps/web/src/report-model.js')) as {
  rupee: (v: unknown) => string;
  ratePct: (v: unknown) => string;
  activeFilters: (search: string, filters: { label: string; value: string; text: string }[]) => string[];
};
const { rupee, ratePct, activeFilters } = model;

test('report money has the rupee sign, Indian grouping, two decimals and the minus first', () => {
  assert.equal(rupee('280'), '₹280.00');
  assert.equal(rupee('-100003711'), '-₹10,00,03,711.00');
  assert.equal(rupee(0), '₹0.00');
});

test('a missing figure stays a dash, never a zero', () => {
  for (const v of [null, undefined, '', 'abc']) assert.equal(rupee(v), '-');
  assert.equal(ratePct(null), '-');
});

test('a tax rate loses its padding zeros', () => {
  assert.equal(ratePct('5.0000'), '5%');
  assert.equal(ratePct('18.0000'), '18%');
  assert.equal(ratePct('2.5000'), '2.5%');
  assert.equal(ratePct('0'), '0%');
});

test('the active filters are listed in words, and nothing chosen lists nothing', () => {
  assert.deepEqual(
    activeFilters(' urea ', [
      { label: 'Margin', value: 'low', text: 'Under 10%' },
      { label: 'Net sales', value: '', text: 'Net sales' },
    ]),
    ['Search: urea', 'Margin: Under 10%'],
  );
  assert.deepEqual(activeFilters('', [{ label: 'Margin', value: '', text: 'Margin' }]), []);
});

test('a money figure below zero needs attention even when its card has no alert rule', async () => {
  // @ts-expect-error plain browser module without types
  const { tileKind } = (await import('../../apps/web/src/report-model.js')) as { tileKind: (t: Record<string, unknown>) => string };
  assert.equal(tileKind({ id: 'cash_position', state: 'OK', unit: 'money', value: '-100003711' }), 'attention');
  assert.equal(tileKind({ id: 'cash_position', state: 'OK', unit: 'money', value: '74783' }), 'activity');
});

test('the sales trend has every day of a short range and every month of a long one, quiet ones as zero', async () => {
  // @ts-expect-error plain browser module without types
  const { trendPoints } = (await import('../../apps/web/src/report-model.js')) as {
    trendPoints: (rows: Record<string, unknown>[], from: string, to: string, key: string) => { label: string; value: number }[];
  };
  assert.deepEqual(trendPoints([{ label: '2026-11-02', netSales: '280.00' }], '2026-11-01', '2026-11-03', 'netSales'), [
    { label: '11-01', value: 0 },
    { label: '11-02', value: 280 },
    { label: '11-03', value: 0 },
  ]);
  assert.deepEqual(trendPoints([{ label: '2026-10', bills: 4 }], '2026-09-15', '2026-11-10', 'bills'), [
    { label: '2026-09', value: 0 },
    { label: '2026-10', value: 4 },
    { label: '2026-11', value: 0 },
  ]);
});
