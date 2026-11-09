import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecastDemand, scoreAnomalies, suggestWith, seasonalIndices } from '#ai';

const series = (years: number, f: (m: number) => number) => {
  const out = [];
  for (let y = 0; y < years; y++) for (let m = 1; m <= 12; m++) out.push({ month: `${2024 + y}-${String(m).padStart(2, '0')}`, qty: f(m) });
  return out;
};

test('no history gives no forecast', () => {
  assert.equal(forecastDemand([]).method, 'NONE');
  assert.equal(forecastDemand(series(1, () => 0)).forecast.length, 0);
});
test('under 24 months the forecast is flat and says so', () => {
  const f = forecastDemand(
    series(1, () => 100),
    3,
  );
  assert.equal(f.method, 'FLAT');
  assert.deepEqual(
    f.forecast.map((x) => x.qty),
    [100, 100, 100],
  );
  assert.equal(f.forecast[0]!.month, '2025-01');
});
test('two years of kharif peak: forecast follows the season', () => {
  const h = series(2, (m) => (m >= 6 && m <= 8 ? 300 : 100));
  const idx = seasonalIndices(h)!;
  assert.ok(idx[6]! > 1.5 && idx[0]! < 1);
  const f = forecastDemand(h, 12);
  assert.equal(f.method, 'SEASONAL');
  const jul = f.forecast.find((x) => x.month === '2026-07')!;
  const jan = f.forecast.find((x) => x.month === '2026-01')!;
  assert.ok(jul.qty > 2 * jan.qty);
  assert.ok(jul.low <= jul.qty && jul.qty <= jul.high);
});
test('horizon is validated', () => {
  assert.throws(
    () =>
      forecastDemand(
        series(1, () => 1),
        0,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      forecastDemand(
        series(1, () => 1),
        13,
      ),
    RangeError,
  );
});
test('anomaly: one spike is flagged, the rest are not', () => {
  const r = scoreAnomalies([10, 11, 9, 10, 12, 10, 500, 11]);
  assert.deepEqual(
    r.scored.filter((s) => s.anomalous).map((s) => s.index),
    [6],
  );
});
test('anomaly: constant series flags any different value', () => {
  const r = scoreAnomalies([5, 5, 5, 5, 9]);
  assert.deepEqual(
    r.scored.map((s) => s.anomalous),
    [false, false, false, false, true],
  );
  assert.deepEqual(scoreAnomalies([]).scored, []);
});
test('basket: suggests what is bought together, never what is in the cart', () => {
  const baskets = [['a', 'b'], ['a', 'b', 'c'], ['a', 'c'], ['b'], ['d'], ['a', 'b']];
  const s = suggestWith(baskets, ['a']);
  assert.ok(!s.some((x) => x.skuId === 'a'));
  assert.equal(s[0]!.skuId, 'c'); // rarer overall, so a higher lift than b
  assert.equal(s.find((x) => x.skuId === 'b')!.together, 3);
  assert.deepEqual(suggestWith(baskets, []), []);
  assert.deepEqual(suggestWith(baskets, ['zzz']), []);
});

import { scoreCredit } from '#ai';
test('credit: no history, clean payer and a late payer', () => {
  assert.equal(scoreCredit({ items: 0, billed: 0, paidOnTime: 0, paidLate: 0, overdueNow: 0, maxDaysOverdue: 0 }).band, 'NO_HISTORY');
  const good = scoreCredit({ items: 4, billed: 1000, paidOnTime: 1000, paidLate: 0, overdueNow: 0, maxDaysOverdue: 0 });
  assert.equal(good.band, 'LOW');
  assert.equal(good.score, 0);
  const bad = scoreCredit({ items: 4, billed: 1000, paidOnTime: 100, paidLate: 300, overdueNow: 600, maxDaysOverdue: 120 });
  assert.equal(bad.band, 'HIGH');
  assert.ok(bad.priority > 0 && bad.reasons.length >= 3);
});
