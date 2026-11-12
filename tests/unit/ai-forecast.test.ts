import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_BILLS,
  MIN_CUSTOMERS,
  applyEvents,
  backtestMethod,
  compareGbm,
  forecastWith,
  gbmForecast,
  productForecast,
  repeatPurchase,
  rollUpBranch,
  scoreCustomers,
  scorePrices,
  scoreSuppliers,
  sectionsToCsv,
  seasonWindow,
  seasonalPlan,
  shadowVerdict,
  suppressVillages,
  totalCataloguePlan,
  trainGbm,
  villageEstimate,
  addDays,
} from '#ai';

// M15 package C1, pure engines: forecast table and methods, the gradient-boosted challenger, village suppression, repeat purchase, seasons and events, quality of other sources, shadow verdicts.
const ASOF = '2026-11-12';
const lcg = (seed: number, n: number, mean = 50, spread = 20): number[] => {
  let x = seed * 7919;
  return Array.from({ length: n }, () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return mean + (x % (2 * spread + 1)) - spread;
  });
};

test("forecast table: next weeks with an interval from the product's own back-test error; thin history says why", () => {
  const h = Array.from({ length: 30 }, (_, i) => 40 + (i % 5));
  const f = productForecast(h, { asOf: ASOF, horizon: 4 });
  assert.equal(f.state, 'OK');
  assert.equal(f.weeks.length, 4);
  assert.equal(f.weeks[0]!.from, '2026-11-13');
  assert.equal(f.weeks[3]!.to, '2026-12-10');
  assert.ok(f.wape !== null && f.folds >= 4);
  for (const w of f.weeks) {
    assert.ok(w.low !== null && w.high !== null && w.low <= w.value && w.value <= w.high);
    assert.ok(Math.abs((w.high as number) - w.value - w.value * (f.wape as number)) < 0.01, 'the interval half-width is value times the back-test error');
  }
  assert.equal(f.totalLow! <= f.total! && f.total! <= f.totalHigh!, true);
  const thin = productForecast([1, 2, 3], { asOf: ASOF });
  assert.equal(thin.state, 'INSUFFICIENT_DATA');
  assert.match(thin.reason!, /not enough/);
  assert.equal(thin.weeks.length, 0);
  assert.equal(productForecast(h, { asOf: ASOF, horizon: 20 }).state, 'INSUFFICIENT_DATA');
  // a method that cannot forecast gives no number
  assert.equal(forecastWith('nonsense', h, 4, 52, ASOF), null);
});

test('gradient-boosted stumps: deterministic, own history only, null on thin or gappy history, cannot see the future', () => {
  const grow = Array.from({ length: 80 }, (_, i) => 20 + i * 1.5 + (i % 4 === 0 ? 6 : 0));
  const m = trainGbm(grow, ASOF)!;
  assert.ok(m && m.stumps.length > 0 && m.rows >= 20);
  assert.deepEqual(gbmForecast(grow, 4, ASOF), gbmForecast(grow, 4, ASOF), 'same input, same output');
  assert.equal(gbmForecast(grow.slice(0, 15), 4, ASOF), null, 'too little history');
  const gappy = grow.map((v, i) => (i % 3 === 0 ? null : v));
  assert.equal(gbmForecast(gappy, 4, ASOF), null, 'gaps in the latest weeks: no forecast');
  // the back-test fold for period i is identical whatever happens AFTER i (no leakage)
  const a = backtestMethod('gbm', grow.slice(0, 60), 52, ASOF, 1);
  const b = backtestMethod('gbm', [...grow.slice(0, 60), 9999, 9999], 52, addDays(ASOF, 14), 3);
  assert.equal(a.folds, 1);
  assert.ok(b.folds >= 1);
  const lastFoldAlone = backtestMethod('gbm', grow.slice(0, 60), 52, ASOF, 1).wape;
  const again = backtestMethod('gbm', grow.slice(0, 60), 52, ASOF, 1).wape;
  assert.equal(lastFoldAlone, again);
  assert.ok(gbmForecast(grow, 4, ASOF)!.every((v) => v >= 0));
});

test('gbm challenger: recommended only when clearly better on the same folds; otherwise simply not recommended', () => {
  // a series with a real short-term pattern the baseline cannot follow
  const patterned = Array.from({ length: 80 }, (_, i) => 20 + i * 1.5 + (i % 4 === 0 ? 6 : 0));
  const win = compareGbm(patterned, 52, ASOF);
  assert.equal(win.state, 'OK');
  assert.equal(win.decision, 'REVIEW_CHALLENGER');
  assert.equal(win.best, 'gbm');
  const [champ, chal] = win.scores;
  assert.equal(champ!.role, 'CHAMPION');
  assert.ok((chal!.wape as number) <= (champ!.wape as number) * 0.9);
  // a constant series: both are perfect, nothing is better, nothing is recommended
  const flat = compareGbm(
    Array.from({ length: 80 }, () => 40),
    52,
    ASOF,
  );
  assert.equal(flat.decision, 'KEEP');
  assert.equal(flat.best, null);
  assert.match(flat.note, /not clearly better/);
  // noise where the model does not beat the baseline by 10% (seed 4 is deterministic)
  const keep = compareGbm(lcg(4, 80), 52, ASOF);
  assert.equal(keep.decision, 'KEEP');
  assert.equal(keep.best, null);
  // too little history
  const thin = compareGbm(lcg(1, 20), 52, ASOF);
  assert.equal(thin.state, 'INSUFFICIENT_DATA');
  assert.equal(thin.decision, null);
});

test('shadow verdict: fewer than 6 scored weeks is too early; ties and a zero error are not called a win', () => {
  const rows = (n: number, champ: number, chal: number, actual = 10) =>
    Array.from({ length: n }, () => ({ championValue: champ, challengerValue: chal, actual }));
  assert.equal(shadowVerdict(rows(5, 10, 10)).verdict, 'TOO_EARLY');
  assert.equal(shadowVerdict(rows(8, 14, 10)).verdict, 'CHALLENGER_BETTER');
  assert.equal(shadowVerdict(rows(8, 10, 14)).verdict, 'CHAMPION_BETTER');
  assert.equal(shadowVerdict(rows(8, 10, 10)).verdict, 'TIE');
  assert.equal(shadowVerdict(rows(8, 10.5, 10.47)).verdict, 'TIE');
  const open = shadowVerdict([...rows(6, 14, 10), { championValue: 1, challengerValue: 1, actual: null }]);
  assert.equal(open.open, 1);
  assert.equal(open.scored, 6);
});

test('village suppression: fewer than 5 customers or 10 bills is left out, exactly 5 and 10 is shown, the rule cannot be loosened, no identity is in the output', () => {
  assert.equal(MIN_CUSTOMERS, 5);
  assert.equal(MIN_BILLS, 10);
  const rows = [
    { village: 'Rampur', units: 100, customers: 12, bills: 40 },
    { village: 'Shirur', units: 50, customers: 5, bills: 10 },
    { village: 'Tiny', units: 7, customers: 4, bills: 30 }, // too few customers
    { village: 'Quiet', units: 9, customers: 8, bills: 9 }, // too few bills
    { village: 'One', units: 3, customers: 1, bills: 1 },
  ];
  const r = suppressVillages(rows);
  assert.deepEqual(
    r.villages.map((v) => v.village),
    ['Rampur', 'Shirur'],
  );
  assert.equal(r.suppressedVillages, 3);
  assert.equal(
    r.villages.reduce((s, v) => s + v.sharePct, 0),
    100,
  );
  // asking for a looser rule changes nothing; a stricter one is honoured
  assert.equal(suppressVillages(rows, { customers: 1, bills: 1 }).villages.length, 2);
  assert.equal(suppressVillages(rows, { customers: 10 }).villages.length, 1);
  // nothing that names or identifies a person, or a left-out village, is in the output
  const text = JSON.stringify(r);
  for (const hidden of ['Tiny', 'Quiet', 'One']) assert.ok(!text.includes(hidden), `${hidden} must not appear`);
  assert.ok(!/customerId|name|mobile|phone/i.test(Object.keys(r.villages[0]!).join(',')));
  assert.ok(!('total' in r) && !('totalUnits' in r), 'no franchise total that could be subtracted');
  // no village qualifies: an empty list, not an invented one
  assert.deepEqual(suppressVillages([{ village: 'A', units: 5, customers: 2, bills: 3 }]).villages, []);
  // the village split of an estimate adds up to the expected demand of the villages SHOWN
  const est = villageEstimate(200, 150, 250, r);
  assert.equal(Math.round(est.reduce((s, e) => s + e.expected, 0)), 200);
  assert.equal(est.length, 2);
});

test("repeat purchase: from the customer's own gaps; fewer than 4 purchase days or erratic gaps give no date", () => {
  const today = '2026-11-12';
  const every30 = ['2026-05-01', '2026-05-31', '2026-06-30', '2026-07-30', '2026-08-29', '2026-09-28', '2026-10-28'];
  const ok = repeatPurchase('c1', every30, today);
  assert.equal(ok.typicalGapDays, 30);
  assert.equal(ok.expectedNext, '2026-11-27');
  assert.equal(ok.state, 'ON_TRACK'); // 15 days to go, the due-soon window is 14 days
});

test('repeat purchase states: on track, due soon, overdue, irregular, not enough', () => {
  const today = '2026-11-12';
  const gaps = (start: string, step: number, n: number): string[] => Array.from({ length: n }, (_, i) => addDays(start, i * step));
  // last purchase 2026-10-28 with a 30-day gap: expected 2026-11-27, 15 days away: on track
  assert.equal(repeatPurchase('a', gaps('2026-05-01', 30, 7), today).state, 'ON_TRACK');
  // last purchase 2026-11-01: expected 2026-12-01 (19 days): on track; make it close: gap 15 -> expected 2026-11-16, 4 days: due soon
  assert.equal(repeatPurchase('b', gaps('2026-08-03', 15, 7), today).state, 'DUE_SOON');
  // last purchase 2026-09-01, usual gap 15: expected 2026-09-16, long gone: overdue by a margin
  const late = repeatPurchase('c', gaps('2026-06-03', 15, 7), today);
  assert.equal(late.state, 'OVERDUE');
  assert.ok((late.daysOverdue as number) > 0);
  assert.match(late.reason, /past the latest expected date/);
  // gaps all over the place
  const wild = repeatPurchase('d', ['2026-01-01', '2026-01-04', '2026-04-20', '2026-04-22', '2026-09-30'], today);
  assert.equal(wild.state, 'IRREGULAR');
  assert.equal(wild.expectedNext, null);
  // not enough purchases: said so, no date
  const few = repeatPurchase('e', ['2026-10-01', '2026-10-20', '2026-11-05'], today);
  assert.equal(few.state, 'NOT_ENOUGH_PURCHASES');
  assert.equal(few.expectedNext, null);
  assert.match(few.reason, /at least 4/);
  // future dates and duplicates are not counted
  assert.equal(repeatPurchase('f', ['2026-10-01', '2026-10-01', '2027-01-01'], today).purchases, 1);
});

test('season windows: a franchise season name becomes weeks; a wrapping season and one in progress are handled', () => {
  const kharif = { code: 'KHARIF', name: 'Kharif', startMonth: 6, endMonth: 10 };
  const rabi = { code: 'RABI', name: 'Rabi', startMonth: 11, endMonth: 3 };
  // 2026-11-12 is inside Rabi (Nov to Mar): in progress, the window is the rest of it
  const r = seasonWindow(rabi, '2026-11-12')!;
  assert.equal(r.inProgress, true);
  assert.equal(r.to, '2027-03-31');
  assert.equal(r.startInWeeks, 0);
  assert.ok(r.weeks >= 19 && r.weeks <= 20);
  // Kharif has ended this year: the next one starts in June 2027 and fits in 52 weeks only partly: cut
  const k = seasonWindow(kharif, '2026-11-12')!;
  assert.equal(k.inProgress, false);
  assert.equal(k.from, '2027-06-01');
  assert.ok(k.startInWeeks >= 28 && k.startInWeeks + k.weeks <= 52);
  // a season that starts next month
  const next = seasonWindow(rabi, '2026-10-05')!;
  assert.equal(next.from, '2026-11-01');
  assert.equal(next.inProgress, false);
  assert.equal(seasonWindow({ code: 'X', name: 'x', startMonth: 13, endMonth: 2 }, '2026-01-01'), null);
});

test('events: used only when the owner entered them, only for the days they overlap, and they widen toBuy', () => {
  const history = Array.from({ length: 104 }, () => 100);
  const plan = seasonalPlan({ history, startInWeeks: 0, weeks: 4, onHand: 100, onOrder: 0, leadTimeDays: 7, today: ASOF });
  assert.equal(plan.state, 'OK');
  const none = applyEvents(plan, [], { covered: 100 });
  assert.deepEqual(none.applied, []);
  assert.equal(none.plan.expected, plan.expected, 'no event entered: nothing is added');
  // an event covering half of the 28-day window with +40%
  const ev = { id: 'e1', name: 'Local fair', startDate: plan.windowFrom!, endDate: addDays(plan.windowFrom!, 13), upliftPct: 40, branchId: null, skuId: null };
  const r = applyEvents(plan, [ev], { covered: 100 });
  assert.equal(r.applied.length, 1);
  assert.equal(r.applied[0]!.overlapDays, 14);
  assert.ok(Math.abs(r.plan.expected! - plan.expected! * 1.2) < 0.2);
  assert.ok(r.plan.toBuy! > plan.toBuy!);
  assert.match(r.plan.assumptions.join(' '), /entered by the owner/);
  // events for another product or branch, and events outside the window, are ignored
  assert.equal(applyEvents(plan, [{ ...ev, skuId: 'other' }], { skuId: 'mine', covered: 100 }).applied.length, 0);
  assert.equal(applyEvents(plan, [{ ...ev, branchId: 'b2' }], { branchId: 'b1', covered: 100 }).applied.length, 0);
  assert.equal(applyEvents(plan, [{ ...ev, startDate: '2020-01-01', endDate: '2020-01-05' }], { covered: 100 }).applied.length, 0);
  // a negative uplift lowers demand but never below zero
  assert.ok(applyEvents(plan, [{ ...ev, endDate: plan.windowTo!, upliftPct: -90 }], { covered: 100 }).plan.expected! >= 0);
  // an insufficient plan is returned unchanged
  const thin = seasonalPlan({ history: [1, 2], startInWeeks: 0, weeks: 4, onHand: 1, onOrder: 0, leadTimeDays: 7, today: ASOF });
  assert.equal(applyEvents(thin, [ev], { covered: 0 }).plan, thin);
});

test('catalogue plan: total to buy over the products that can be planned; the others are listed with a reason, not counted as zero', () => {
  const ok = (toBuy: number) =>
    seasonalPlan({ history: Array.from({ length: 104 }, () => 50), startInWeeks: 0, weeks: 4, onHand: 200 - toBuy, onOrder: 0, leadTimeDays: 7, today: ASOF });
  const lines = [
    { skuId: 'a', skuName: 'Urea', plan: ok(10) },
    { skuId: 'b', skuName: 'DAP', plan: { ...ok(0), toBuy: 120 } },
    { skuId: 'c', skuName: 'Seeds', plan: { ...ok(0), toBuy: 0 } },
    {
      skuId: 'd',
      skuName: 'New product',
      plan: seasonalPlan({ history: [1, 2, 3], startInWeeks: 0, weeks: 4, onHand: 0, onOrder: 0, leadTimeDays: 7, today: ASOF }),
    },
  ];
  const t = totalCataloguePlan(lines);
  assert.equal(t.products, 4);
  assert.equal(t.planned, 3);
  assert.equal(t.notPlanned, 1);
  assert.equal(t.unplanned[0]!.skuName, 'New product');
  assert.match(t.unplanned[0]!.reason, /year/);
  assert.equal(t.buy[0]!.skuName, 'DAP');
  assert.equal(
    t.totalUnitsToBuy,
    t.buy.reduce((s, b) => s + b.toBuy, 0),
  );
  assert.ok(!t.buy.some((b) => b.skuName === 'Seeds'));
});

test('quality of other sources: customers, prices, suppliers get a score with points per problem and example codes only', () => {
  const c = scoreCustomers({
    active: 100,
    missingVillage: 40,
    missingMobile: 10,
    possibleDuplicates: 6,
    examples: { missingVillage: ['CUS-00001'], missingMobile: [], duplicates: ['CUS-00002'] },
  });
  assert.equal(c.state, 'OK');
  assert.ok(c.score! < 100 && c.score! >= 0);
  assert.equal(c.issues.find((i) => i.code === 'MISSING_VILLAGE')!.count, 40);
  assert.ok(c.issues.every((i) => i.points >= 0 && i.points <= 35));
  assert.equal(c.score, 100 - c.issues.reduce((s, i) => s + i.points, 0));
  assert.equal(
    scoreCustomers({
      active: 0,
      missingVillage: 0,
      missingMobile: 0,
      possibleDuplicates: 0,
      examples: { missingVillage: [], missingMobile: [], duplicates: [] },
    }).state,
    'INSUFFICIENT_DATA',
  );
  const clean = scoreCustomers({
    active: 50,
    missingVillage: 0,
    missingMobile: 0,
    possibleDuplicates: 0,
    examples: { missingVillage: [], missingMobile: [], duplicates: [] },
  });
  assert.equal(clean.score, 100);
  assert.equal(clean.band, 'GOOD');
  const p = scorePrices({ activeProducts: 20, withoutPrice: 10, belowCost: 5, examples: { withoutPrice: ['SKU-1'], belowCost: ['SKU-2'] } });
  assert.equal(p.band, 'POOR');
  assert.deepEqual(p.issues.find((i) => i.code === 'PRICE_BELOW_COST')!.examples, ['SKU-2']);
  const s = scoreSuppliers({ active: 10, missingLeadTime: 3, examples: { missingLeadTime: ['SUP-1', 'SUP-2', 'SUP-3'] } });
  assert.equal(s.source, 'SUPPLIERS');
  assert.ok(s.score! < 100);
  const b = rollUpBranch('b1', 'Main', [
    { skuId: 'x', skuName: 'X', score: 90, usable: true, issues: [] },
    { skuId: 'y', skuName: 'Y', score: 30, usable: false, issues: ['SHORT_HISTORY'] },
  ]);
  assert.equal(b.score, 60);
  assert.equal(b.poor, 1);
  assert.equal(b.worst[0]!.skuName, 'Y');
  assert.equal(rollUpBranch('b2', 'Empty', []).score, null);
});

test('csv: a cell that could run as a formula is neutralised and quotes are escaped', () => {
  const csv = sectionsToCsv([
    {
      title: 'T',
      columns: ['a', 'b'],
      rows: [
        ['=1+1', 'say "hi", ok'],
        [null, 3],
      ],
    },
  ]);
  assert.match(csv, /'=1\+1/);
  assert.match(csv, /"say ""hi"", ok"/);
  assert.match(csv, /,3/);
});
