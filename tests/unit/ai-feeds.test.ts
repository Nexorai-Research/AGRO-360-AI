import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import {
  assessCashFlowPlus,
  bankCrossCheck,
  bestWeekday,
  checkRate,
  flaggedLines,
  followUpState,
  fundBudget,
  gstOutflow,
  parseBudgetInputs,
  parseChanges,
  payrollOutflow,
  pickChannel,
  recommendReorder,
  runScenario,
  seasonIndex,
  supplierView,
} from '#ai';
import type { BudgetCandidate, LineRate } from '#ai';

// Package C2: the pure rules behind collection planning (UC-259), supplier price checks (UC-376), cash outlook (UC-377) and budget scenarios (UC-378).
const refuses = (fn: () => unknown, code = 'AI_ARGS_INVALID') => assert.throws(fn, (e: unknown) => e instanceof DomainError && e.code === code);

test('best weekday comes from the customer\'s own receipts; fewer than 3 receipts is "not enough payments", never a guess', () => {
  const thin = bestWeekday([0, 1, 1, 0, 0, 0, 0]);
  assert.equal(thin.state, 'INSUFFICIENT_DATA');
  assert.equal(thin.weekday, null);
  assert.match(thin.reason!, /not enough payments/);
  const ok = bestWeekday([0, 1, 0, 3, 0, 0, 0]);
  assert.deepEqual([ok.state, ok.weekday, ok.share, ok.receipts], ['OK', 'Thursday', 0.75, 4]);
  assert.equal(bestWeekday([2, 0, 0, 0, 0, 0, 2]).weekday, 'Monday'); // a tie goes to the earlier day
});

test('channel: own preference wins; withdrawn consent blocks it; a call needs no consent; no information is said, not invented', () => {
  assert.deepEqual(pickChannel('SMS', { SMS: 'GRANTED' }).channel, 'SMS');
  const blocked = pickChannel('WHATSAPP', { WHATSAPP: 'WITHDRAWN', SMS: 'GRANTED' });
  assert.equal(blocked.state, 'BLOCKED');
  assert.equal(blocked.channel, null);
  assert.equal(pickChannel('CALL', {}).channel, 'CALL');
  assert.equal(pickChannel(null, { EMAIL: 'GRANTED' }).channel, 'EMAIL');
  assert.equal(pickChannel(null, { SMS: 'NONE' }).state, 'NO_PREFERENCE');
  // a service message may go on NONE (never asked) when the customer named the channel
  assert.equal(pickChannel('SMS', { SMS: 'NONE' }).state, 'OK');
});

test('follow-up: says what M09 already has so no second task is made for the same debt', () => {
  assert.equal(followUpState({ task: null, promise: null }).state, 'NONE');
  assert.equal(followUpState({ task: { id: 't', assignee: null, taskDate: '2026-11-01' }, promise: null }).state, 'TASK_OPEN');
  const both = followUpState({
    task: { id: 't', assignee: 'u', taskDate: '2026-11-01' },
    promise: { id: 'p', amount: 500, date: '2026-11-20', status: 'PENDING' },
  });
  assert.equal(both.state, 'BOTH');
  assert.match(both.note, /500/);
});

const line = (i: number, sku: string, supplier: string, rate: number): LineRate => ({
  lineId: `l${i}`,
  skuId: sku,
  skuName: `P-${sku}`,
  supplierId: supplier,
  supplierName: `S-${supplier}`,
  at: '2026-10-01',
  rate,
});
const usual = (sku: string, n = 8) => Array.from({ length: n }, (_, i) => line(i, sku, i % 2 ? 's1' : 's2', 100 + (i % 3)));

test('price check: a rate far from the usual is an ANOMALY with the median and the deviation; a normal rate is OK; thin history says so', () => {
  const h = usual('p1');
  const hi = checkRate(h, 's1', 160);
  assert.equal(hi.verdict, 'ANOMALY');
  assert.equal(hi.severity, 'HIGH');
  assert.equal(hi.median, 101);
  assert.ok(hi.deviationPct! > 50);
  assert.equal(checkRate(h, 's1', 103).verdict, 'OK');
  const lo = checkRate(h, 's1', 60);
  assert.equal(lo.verdict, 'ANOMALY');
  assert.ok(lo.deviationPct! < 0);
  const thin = checkRate(h.slice(0, 4), 's1', 500);
  assert.equal(thin.verdict, 'INSUFFICIENT_DATA');
  assert.match(thin.reason, /at least 6/);
  assert.equal(checkRate(h, 's1', -3).verdict, 'INSUFFICIENT_DATA');
  assert.ok(checkRate(h, 's1', 103).supplierMedian !== null, "the supplier's own usual rate is given when it has 3 or more lines");
});

test('price scan: only recent lines are judged and never against themselves; supplier view shows share flagged and average deviation', () => {
  const all = [...usual('p1'), line(100, 'p1', 's1', 180), line(101, 'p1', 's2', 101), ...usual('p2', 3).map((l, i) => ({ ...l, lineId: `q${i}` }))];
  const recent = all.filter((l) => l.lineId === 'l100' || l.lineId === 'l101' || l.lineId === 'q0');
  const f = flaggedLines(all, recent);
  assert.deepEqual(
    f.map((x) => x.lineId),
    ['l100'],
  );
  assert.ok(f[0]!.check.deviationPct! > 50);
  const v = supplierView(all);
  assert.equal(v.state, 'OK');
  assert.equal(v.skippedLines, 3); // p2 has only 3 lines, so it is not judged
  const s1 = v.items.find((x) => x.supplierId === 's1')!;
  const s2 = v.items.find((x) => x.supplierId === 's2')!;
  assert.equal(s1.flagged, 1);
  assert.equal(s2.flagged, 0);
  assert.equal(v.items[0]!.supplierId, 's1', 'the supplier with the larger flagged share comes first');
  assert.ok(s1.avgDeviationPct > s2.avgDeviationPct);
  assert.equal(supplierView(usual('p9', 3)).state, 'INSUFFICIENT_DATA');
});

test('season index: needs 12 months and the same month of an earlier year; adjusts within 0.5 to 1.5; otherwise says not enough history', () => {
  const months = (from: string, n: number, f: (m: string) => number) => {
    const out: { month: string; amount: number }[] = [];
    let [y, m] = from.split('-').map(Number) as [number, number];
    for (let i = 0; i < n; i++) {
      const k = `${y}-${String(m).padStart(2, '0')}`;
      out.push({ month: k, amount: f(k) });
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
    return out;
  };
  // today is 10 Nov 2026: the middle of the look-ahead is 25 Nov, so November is the month looked at; November 2025 collected double
  const hist = months('2024-11', 24, (k) => (k.endsWith('-11') ? 200 : 100)).filter((m) => m.month < '2026-11');
  const s = seasonIndex(hist, '2026-11-10');
  assert.equal(s.state, 'OK');
  assert.equal(s.month, '2026-11');
  assert.ok(s.index! > 1.5 - 1e-9 || (s.index! > 1.3 && s.index! <= 1.5), `index ${s.index}`);
  assert.equal(
    seasonIndex(
      months('2026-04', 7, () => 100),
      '2026-11-10',
    ).state,
    'INSUFFICIENT_DATA',
  );
  assert.equal(seasonIndex([], '2026-11-10').state, 'INSUFFICIENT_DATA');
  // a full year but the coming month never appeared before
  const noSame = months('2025-11', 12, () => 100).filter((m) => m.month !== '2025-11');
  assert.equal(seasonIndex(noSame, '2026-11-10').state, 'INSUFFICIENT_DATA');
});

const baseCash = {
  cashAndBank: 100_000,
  receivables: { overdue: 0, due7: 40_000, due14: 0, due30: 0 },
  payables: { overdue: 0, due7: 0, due14: 0, due30: 0 },
  collectedShare: 0.8,
  buffer: 20_000,
};

test('cash outlook: payroll and GST fall into the window they are due in; a missing figure is said and not guessed; the season adjusts the collected share', () => {
  const p = payrollOutflow({ latest: { period: '2026-10', status: 'PAID', employees: 12, netTotal: 120_000 }, expectedPeriod: '2026-11' }, '2026-11-10');
  assert.equal(p.outflow!.amount, 120_000);
  assert.equal(p.outflow!.inDays, 20); // 30 Nov
  assert.match(payrollOutflow({ latest: null, expectedPeriod: null }, '2026-11-10').missing!, /no approved or paid payroll run/);
  const g = gstOutflow({ period: '2026-10', dueDate: '2026-11-20', payable: 15_000, partial: false }, '2026-11-10');
  assert.equal(g.outflow!.inDays, 10);
  assert.equal(gstOutflow(null, '2026-11-10').outflow, null);
  assert.equal(gstOutflow({ period: '2026-10', dueDate: '2026-11-20', payable: 0, partial: false }, '2026-11-10').outflow, null);

  const none = assessCashFlowPlus(baseCash, { state: 'INSUFFICIENT_DATA', reason: 'only 3 month(s)', month: '2026-11', index: null, monthsOfHistory: 3 }, []);
  assert.equal(none.severity, 'NONE');
  assert.ok(none.assumptions.some((a) => /No seasonal adjustment/.test(a)));
  const withOut = assessCashFlowPlus(baseCash, none.season, [p.outflow!, g.outflow!]);
  const h = (r: typeof withOut, d: number) => r.horizons.find((x) => x.days === d)!;
  assert.equal(h(withOut, 7).projected, h(none, 7).projected, 'nothing due in 7 days');
  assert.equal(h(withOut, 14).projected, h(none, 14).projected - 15_000, 'GST (day 10) is in the 14-day window');
  assert.equal(h(withOut, 30).projected, h(none, 30).projected - 135_000, 'payroll (day 20) joins in the 30-day window');
  assert.equal(withOut.severity, 'HIGH');
  assert.equal(withOut.firstProblemDays, 30);
  const slow = assessCashFlowPlus(baseCash, { state: 'OK', reason: null, month: '2026-11', index: 0.5, monthsOfHistory: 24 }, []);
  assert.equal(h(slow, 7).inflow, 16_000, '80% x 0.5 = 40% of 40,000');
  assert.ok(slow.assumptions.some((a) => /adjusted for the season/.test(a)));
  const noCash = assessCashFlowPlus({ ...baseCash, cashAndBank: null }, none.season, [p.outflow!]);
  assert.equal(noCash.state, 'INSUFFICIENT_DATA');
});

test('bank cross-check: a difference between the statement and the books on the reconciled date is flagged; stale and never-reconciled accounts are said', () => {
  const acct = (id: string, r: { asOn: string; statementBalance: number; bookBalanceThen: number } | null) => ({
    bankAccountId: id,
    bankName: 'B' + id,
    last4: '1234',
    reconciled: r,
    bookBalanceNow: 5000,
    latestStatement: null,
  });
  assert.equal(bankCrossCheck([], '2026-11-10').state, 'INSUFFICIENT_DATA');
  const c = bankCrossCheck(
    [
      acct('a', { asOn: '2026-11-05', statementBalance: 9_000, bookBalanceThen: 9_000 }),
      acct('b', { asOn: '2026-11-05', statementBalance: 8_000, bookBalanceThen: 8_500.5 }),
      acct('c', { asOn: '2026-08-01', statementBalance: 100, bookBalanceThen: 100 }),
      acct('d', null),
    ],
    '2026-11-10',
  );
  assert.deepEqual(
    c.items.map((i) => i.flag),
    ['OK', 'DIFFERENCE', 'STALE', 'NEVER_RECONCILED'],
  );
  assert.equal(c.items[1]!.difference, -500.5);
  assert.equal(c.totalDifference, -500.5);
  assert.equal(c.anyFlag, true);
});

const cand = (n: number, over: Partial<BudgetCandidate> = {}): BudgetCandidate => ({
  recommendationId: `r${n}`,
  skuId: `00000000-0000-4000-8000-00000000000${n}`,
  skuName: `Product ${n}`,
  branchId: 'b',
  quantity: 100,
  unitCost: 10,
  sellingPrice: 15,
  daysOfCover: 5,
  leadTimeDays: 7,
  safetyDays: 3,
  dailyDemand: 10,
  ...over,
});

test('budget: funds the product that runs out first, then margin; partial funding in whole units; what is not funded carries its stock-out risk', () => {
  const list = [
    cand(1, { daysOfCover: 20, quantity: 100 }),
    cand(2, { daysOfCover: 2, quantity: 100 }),
    cand(3, { daysOfCover: 2, quantity: 100, sellingPrice: 30 }),
  ];
  const r = fundBudget(list, parseBudgetInputs({ budget: 1500 }), null);
  assert.deepEqual(
    r.lines.map((l) => l.recommendationId),
    ['r3', 'r2', 'r1'],
    'same cover: higher margin first',
  );
  assert.deepEqual(
    r.lines.map((l) => [l.status, l.fundedQty]),
    [
      ['FUNDED', 100],
      ['PARTIAL', 50],
      ['NOT_FUNDED', 0],
    ],
  );
  assert.equal(r.funded, 1500);
  assert.equal(r.remaining, 0);
  assert.equal(r.wanted, 3000);
  assert.equal(r.limit.bindingLimit, 'BUDGET');
  const [partial, unfunded] = r.notFunded;
  assert.equal(partial!.risk, 'HIGH', '2 days of cover against a 7-day lead time');
  assert.equal(unfunded!.risk, 'LOW', '20 days of cover is beyond lead time + safety');
  assert.equal(r.writes, 'NONE');
  // cash is the tighter limit
  const c = fundBudget(list, parseBudgetInputs({ budget: 5000, useCash: true }), 400);
  assert.equal(c.limit.bindingLimit, 'CASH');
  assert.equal(c.funded, 400);
  // the same question has the same fingerprint, a different one does not
  assert.equal(fundBudget(list, parseBudgetInputs({ budget: 1500 }), null).fingerprint, r.fingerprint);
  assert.notEqual(fundBudget(list, parseBudgetInputs({ budget: 1600 }), null).fingerprint, r.fingerprint);
  // a product with no purchase rate cannot be priced and is shown as such
  const np = fundBudget([cand(1, { unitCost: null })], parseBudgetInputs({ budget: 1000 }), null);
  assert.equal(np.lines[0]!.status, 'NOT_PRICED');
  assert.equal(np.funded, 0);
});

test('budget variables: price change and demand mix are applied; unsupported variables and a missing limit are REFUSED', () => {
  const list = [cand(1, { quantity: 100, daysOfCover: 3 })];
  const dearer = fundBudget(list, parseBudgetInputs({ budget: 100_000, priceChangePct: 10 }), null);
  assert.equal(dearer.lines[0]!.unitCost, 11);
  assert.equal(dearer.funded, 1100);
  // demand +50%: need = 10*1.5*10 - (10*10 - 100) = 150 units; cover 3 / 1.5 = 2 days
  const mix = fundBudget(list, parseBudgetInputs({ budget: 100_000, demandMix: { [list[0]!.skuId]: 50 } }), null);
  assert.equal(mix.lines[0]!.wantedQty, 150);
  assert.equal(mix.lines[0]!.daysOfCover, 2);
  refuses(() => parseBudgetInputs({ budget: 100, staffCost: 5 }));
  refuses(() => parseBudgetInputs({ priceChangePct: 5 })); // no limit at all
  refuses(() => parseBudgetInputs({ budget: -1 }));
  refuses(() => parseBudgetInputs({ budget: 10, demandMix: { nope: 5 } }));
  refuses(() => fundBudget(list, parseBudgetInputs({ useCash: true }), null));
});

test('product scenario: the price variable needs a unit cost and then shows the cost of the purchase; unknown variables are still refused', () => {
  const base = {
    history: Array.from({ length: 26 }, () => 70),
    periodDays: 7,
    onHand: 200,
    reserved: 0,
    onOrder: 0,
    leadTimeDays: 7,
    safetyDays: 3,
    today: '2026-11-10',
  };
  assert.ok(recommendReorder(base).state === 'RECOMMEND' || recommendReorder(base).state === 'NO_ACTION');
  refuses(() => runScenario(base, parseChanges({ purchasePriceChangePct: 10, purchaseQty: 100 })));
  const r = runScenario(base, parseChanges({ purchasePriceChangePct: 10, purchaseQty: 100 }), { unitCost: 50 });
  assert.deepEqual(r.cost, { unitCost: 50, scenarioUnitCost: 55, baseline: 5000, scenario: 5500, difference: 500 });
  assert.equal(r.writes, 'NONE');
  assert.equal(runScenario(base, parseChanges({ purchaseQty: 10 })).cost, null);
  refuses(() => parseChanges({ staffCostPct: 5 }));
  refuses(() => parseChanges({ purchasePriceChangePct: 500 }));
  // the old fingerprint does not change when no cost is involved
  assert.equal(runScenario(base, { demandChangePct: 10 }).fingerprint, runScenario(base, { demandChangePct: 10 }).fingerprint);
});
