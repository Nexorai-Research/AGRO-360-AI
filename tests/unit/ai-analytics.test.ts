import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { cropHeatmap, parseExpansionInput, predictShortage, runExpansion, seasonOfMonth, sensitivity, shiftMonth, simulateExpansion, villageTrends } from '#ai';
import type { ExpansionInput } from '#ai';

// UC-G11 / G12 / G14: the pure maths with numbers worked out by hand.

// ---- G11 -------------------------------------------------------------------------------------------------------------------------------------------------------------
const trendInput = {
  asOfMonth: '2026-11',
  periodMonths: 3,
  periods: 2,
  totals: [
    { village: 'Rampur', value: 60000, customers: 6, bills: 12 },
    { village: 'Tiny', value: 9000, customers: 3, bills: 20 },
  ],
  byPeriod: [
    { village: 'Rampur', period: 0, value: 36000, customers: 6, bills: 8 },
    { village: 'Rampur', period: 1, value: 24000, customers: 5, bills: 4 },
    { village: 'tiny', period: 0, value: 9000, customers: 3, bills: 20 },
  ],
  byCategory: [
    { village: 'Rampur', category: 'Seed', month: '2026-07', value: 30000 },
    { village: 'Rampur', category: 'Fertiliser', month: '2026-11', value: 20000 },
    { village: 'Rampur', category: 'Seed', month: '2026-02', value: 10000 },
  ],
  credit: [{ village: 'Rampur', overdue: 6000 }],
};
test('G11 seasons and month arithmetic', () => {
  assert.equal(seasonOfMonth(7), 'KHARIF');
  assert.equal(seasonOfMonth(11), 'RABI');
  assert.equal(seasonOfMonth(2), 'RABI');
  assert.equal(seasonOfMonth(5), 'ZAID');
  assert.equal(shiftMonth('2026-01', -2), '2025-11');
});
test('G11 purchasing power per customer, credit adjustment, trend and demand shares', () => {
  const r = villageTrends(trendInput);
  assert.equal(r.state, 'OK');
  assert.equal(r.villages.length, 1);
  assert.equal(r.suppressedVillages, 1);
  const v = r.villages[0]!;
  assert.deepEqual(
    v.periods.map((p) => [p.label, p.perCustomer]),
    [
      ['2026-06 to 2026-08', 4800], // 24000 / 5
      ['2026-09 to 2026-11', 6000], // 36000 / 6
    ],
  );
  assert.equal(v.changePct, 25); // (6000 - 4800) / 4800
  assert.equal(v.trend, 'RISING');
  assert.equal(v.collectedRatio, 0.9); // 1 - 6000 / 60000
  assert.equal(v.adjustedPerCustomer, 5400); // 6000 x 0.9
  assert.deepEqual(
    v.demand.map((d) => [d.season, d.category, d.value, d.sharePct]),
    [
      ['KHARIF', 'Seed', 30000, 50],
      ['RABI', 'Fertiliser', 20000, 33.3],
      ['RABI', 'Seed', 10000, 16.7],
    ],
  );
  assert.ok(!JSON.stringify(r).includes('Tiny'), 'a suppressed village is not named');
});
test('G11 a village with sales in one period only has no trend, and all-small villages give INSUFFICIENT_DATA', () => {
  const one = villageTrends({ ...trendInput, byPeriod: [{ village: 'Rampur', period: 0, value: 36000, customers: 6, bills: 8 }] });
  assert.equal(one.villages[0]!.trend, 'INSUFFICIENT_DATA');
  assert.equal(one.villages[0]!.changePct, null);
  const none = villageTrends({ ...trendInput, totals: [{ village: 'Tiny', value: 9000, customers: 4, bills: 30 }] });
  assert.equal(none.state, 'INSUFFICIENT_DATA');
  assert.equal(none.villages.length, 0);
  assert.equal(none.suppressedVillages, 1);
});

// ---- G12 -------------------------------------------------------------------------------------------------------------------------------------------------------------
test('G12 heatmap leaves out villages under 5 customers and scales colour to the largest cell', () => {
  const h = cropHeatmap(
    [
      { village: 'Rampur', crop: 'Wheat', acres: 10, plans: 3 },
      { village: 'Rampur', crop: 'Gram', acres: 5, plans: 2 },
      { village: 'Tiny', crop: 'Wheat', acres: 2, plans: 1 },
    ],
    [
      { village: 'Rampur', customers: 6 },
      { village: 'Tiny', customers: 3 },
    ],
  );
  assert.equal(h.state, 'OK');
  assert.deepEqual(h.crops, ['Wheat', 'Gram']);
  assert.equal(h.rows.length, 1);
  assert.equal(h.suppressedVillages, 1);
  assert.deepEqual(
    h.rows[0]!.cells.map((c) => [c.crop, c.acres, c.intensity]),
    [
      ['Wheat', 10, 1],
      ['Gram', 5, 0.5],
    ],
  );
  assert.equal(h.rows[0]!.totalAcres, 15);
  assert.equal(cropHeatmap([{ village: 'Tiny', crop: 'Wheat', acres: 2, plans: 1 }], [{ village: 'Tiny', customers: 3 }]).state, 'INSUFFICIENT_DATA');
});
const factor = { crop: 'Wheat', skuId: 's1', stage: 'tillering', fromDas: 10, toDas: 29, unitsPerAcre: 4 };
const shortBase = {
  today: '2026-11-01',
  horizonDays: 30,
  leadDays: 7,
  plans: [{ branchId: 'b1', crop: 'wheat', sowing: '2026-10-25', acres: 10 }],
  factors: [factor],
  onHand: new Map([['b1|s1', 15]]),
  onOrder: new Map([['b1|s1', 10]]),
};
test('G12 shortage: demand = acres x factor, less stock and open orders', () => {
  // window 4 Nov to 23 Nov (20 days), need 10 x 4 = 40, all inside 30 days; 4 of the 20 days are in the first 7 days -> 8
  const r = predictShortage(shortBase);
  assert.equal(r.state, 'OK');
  const row = r.rows[0]!;
  assert.deepEqual([row.demand, row.demandInLead, row.gap, row.shortBeforeArrival, row.status, row.confidence], [40, 8, 15, 0, 'SHORT', 'LOW']);
  const none = predictShortage({ ...shortBase, onHand: new Map(), onOrder: new Map() }).rows[0]!;
  assert.deepEqual([none.gap, none.shortBeforeArrival], [40, 8]);
  const covered = predictShortage({ ...shortBase, onHand: new Map([['b1|s1', 50]]) }).rows[0]!;
  assert.deepEqual([covered.gap, covered.status], [-20, 'COVERED']);
});
test('G12 a window only partly inside the horizon counts its share; lead time is a what-if', () => {
  // horizon 10 days: 4 Nov to 10 Nov is 7 of 20 days -> 14
  assert.equal(predictShortage({ ...shortBase, horizonDays: 10 }).rows[0]!.demand, 14);
  // lead 0: nothing falls before a new order arrives
  assert.equal(predictShortage({ ...shortBase, leadDays: 0, onHand: new Map(), onOrder: new Map() }).rows[0]!.shortBeforeArrival, 0);
  // a plan whose window is over contributes nothing
  assert.equal(predictShortage({ ...shortBase, plans: [{ branchId: 'b1', crop: 'Wheat', sowing: '2026-08-01', acres: 10 }] }).state, 'INSUFFICIENT_DATA');
});
test('G12 no factors set and no plans are stated, not invented', () => {
  const nf = predictShortage({ ...shortBase, factors: [] });
  assert.equal(nf.state, 'NO_FACTORS');
  assert.equal(nf.rows.length, 0);
  assert.equal(predictShortage({ ...shortBase, plans: [] }).state, 'INSUFFICIENT_DATA');
  const many = predictShortage({ ...shortBase, plans: Array.from({ length: 10 }, () => ({ branchId: 'b1', crop: 'Wheat', sowing: '2026-10-25', acres: 1 })) });
  assert.equal(many.rows[0]!.confidence, 'HIGH');
});

// ---- G14 -------------------------------------------------------------------------------------------------------------------------------------------------------------
const exp: ExpansionInput = {
  investment: 100000,
  monthlyFixedCost: 20000,
  matureMonthlySales: 100000,
  rampPct: [20, 40, 60, 80, 100],
  grossMarginPct: 30,
  workingCapitalDays: 30,
};
test('G14 projection by hand: break-even month 4, cash still short at month 24', () => {
  const r = runExpansion(exp);
  assert.equal(r.months.length, 24);
  const m = r.months;
  // month 1: sales 20000, gross 6000, operating -14000, working capital 20000, cash -14000 - 20000 = -34000, cumulative -134000
  assert.deepEqual(
    [m[0]!.sales, m[0]!.grossProfit, m[0]!.operatingProfit, m[0]!.workingCapital, m[0]!.cashFlow, m[0]!.cumulativeCash],
    [20000, 6000, -14000, 20000, -34000, -134000],
  );
  assert.equal(m[2]!.operatingProfit, -2000);
  assert.equal(m[3]!.operatingProfit, 4000);
  assert.equal(m[4]!.cashFlow, -10000);
  assert.equal(m[4]!.cumulativeCash, -210000);
  assert.equal(m[5]!.cashFlow, 10000); // working capital no longer grows
  assert.equal(r.breakEvenMonth, 4);
  assert.equal(r.paybackMonth, null); // -210000 + 10000 x (m - 5) reaches 0 in month 26
  assert.equal(r.cumulativeCash24, -20000);
  assert.equal(r.peakFunding, 210000);
  assert.equal(r.totalSales, 2200000);
});
test('G14 payback inside 24 months, and a last ramp value repeats', () => {
  const r = runExpansion({ ...exp, investment: 50000, rampPct: [100], workingCapitalDays: 0 });
  // operating 30000 - 20000 = 10000 a month from month 1; -50000 + 10000 x m reaches 0 in month 5
  assert.equal(r.breakEvenMonth, 1);
  assert.equal(r.paybackMonth, 5);
  assert.equal(r.months[23]!.sales, 100000);
});
test('G14 sensitivity moves each driver 20% on its own', () => {
  const s = sensitivity(exp);
  assert.equal(s.length, 8);
  const get = (label: string) => s.find((x) => x.label === label)!;
  assert.equal(get('Mature sales -20%').breakEvenMonth, 5); // 80000 x 30% = 24000 at full ramp, 64000 x 30% = 19200 < 20000 in month 4
  assert.equal(get('Mature sales +20%').breakEvenMonth, 3); // 72000 x 30% = 21600
  assert.equal(get('Gross margin -20%').breakEvenMonth, 5);
  assert.ok(get('Investment -20%').cumulativeCash24 > get('Investment +20%').cumulativeCash24);
});
test('G14 result is labelled a simulation, and inputs are checked', () => {
  const r = simulateExpansion(exp, 'ENTERED');
  assert.match(r.label, /not a forecast/i);
  assert.ok(r.notes.some((n) => /not a forecast/i.test(n)));
  assert.equal(simulateExpansion(exp, 'ENTERED').fingerprint, r.fingerprint);
  assert.notEqual(simulateExpansion({ ...exp, investment: 1 }, 'ENTERED').fingerprint, r.fingerprint);
  assert.throws(
    () => parseExpansionInput({ ...exp, rampPct: [] }),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
  assert.throws(() => parseExpansionInput({ ...exp, investment: -1 }), /investment/);
  assert.throws(() => parseExpansionInput({ ...exp, grossMarginPct: 'x' }), /grossMarginPct/);
  assert.deepEqual(parseExpansionInput({ ...exp }), exp);
});
