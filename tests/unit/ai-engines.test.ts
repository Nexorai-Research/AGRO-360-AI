import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ToolRegistry,
  compareMethods,
  planReport,
  parseChanges,
  runScenario,
  scoreDataQuality,
  suggestPrice,
  seasonalPlan,
  assessExpiry,
  churnRisk,
  collectionPriority,
  creditRisk,
  duplicateRefunds,
  scanSupplierPrices,
  baselineForecast,
  detectDrift,
  explainForecast,
  rollingBacktest,
  issueApproval,
  payloadHash,
  tierOfLevel,
  tierRule,
  validateArgs,
  verifyApproval,
  wape,
} from '#ai';
import type { ApprovalClaims, BatchExposure, ReorderInput, PriceInput, CustomerSignal, Expected, ToolDefinition } from '#ai';

const SECRET = 'x'.repeat(40);
const NOW = 1_800_000_000_000;
const payload = { sku: 'SKU-1', branch: 'B1', quantity: 120 };
const claims = (over: Partial<ApprovalClaims> = {}): ApprovalClaims => ({
  tenantId: 't1',
  actorId: 'u1',
  action: 'procurement.requisition.draft',
  targetId: 'SKU-1',
  payloadHash: payloadHash(payload),
  toolVersion: 1,
  policyVersion: 'p1',
  expiresAt: NOW + 60_000,
  nonce: 'n1',
  ...over,
});
const expected = (over: Partial<Expected> = {}): Expected => ({
  tenantId: 't1',
  actorId: 'u1',
  action: 'procurement.requisition.draft',
  targetId: 'SKU-1',
  payload,
  toolVersion: 1,
  policyVersion: 'p1',
  ...over,
});
const never = (): boolean => false;

test('risk: L0..L3 map onto T0..T3, T2 and T3 need approval, nothing is autonomous', () => {
  assert.equal(tierOfLevel('L2'), 'T2');
  assert.equal(tierRule('T1').needsApproval, false);
  assert.equal(tierRule('T2').needsApproval, true);
  assert.equal(tierRule('T3').needsQualifiedApprover, true);
  assert.equal(tierRule('PROHIBITED').executable, false);
});

test('approval: a valid token verifies and the hash ignores key order', () => {
  const token = issueApproval(SECRET, claims(), NOW);
  assert.equal(verifyApproval(SECRET, token, expected({ payload: { quantity: 120, branch: 'B1', sku: 'SKU-1' } }), NOW, never).nonce, 'n1');
});

test('approval: an edited payload, another tenant, actor, target or version is refused', () => {
  const token = issueApproval(SECRET, claims(), NOW);
  for (const e of [
    expected({ payload: { ...payload, quantity: 121 } }),
    expected({ tenantId: 't2' }),
    expected({ actorId: 'u2' }),
    expected({ targetId: 'SKU-2' }),
    expected({ toolVersion: 2 }),
    expected({ policyVersion: 'p2' }),
  ])
    assert.throws(() => verifyApproval(SECRET, token, e, NOW, never), /AI_APPROVAL_INVALID/);
});

test('approval: expired, replayed, tampered and wrong-secret tokens are refused', () => {
  const token = issueApproval(SECRET, claims(), NOW);
  assert.throws(() => verifyApproval(SECRET, token, expected(), NOW + 61_000, never), /expired/);
  assert.throws(() => verifyApproval(SECRET, token, expected(), NOW, (n) => n === 'n1'), /already used/);
  assert.throws(() => verifyApproval(SECRET, token + 'a', expected(), NOW, never), /bad signature/);
  assert.throws(() => verifyApproval('y'.repeat(40), token, expected(), NOW, never), /bad signature/);
  assert.throws(() => verifyApproval(SECRET, 'junk', expected(), NOW, never), /malformed/);
});

test('approval: lifetime is capped at 15 minutes and a short secret is refused', () => {
  assert.throws(() => issueApproval(SECRET, claims({ expiresAt: NOW + 16 * 60_000 }), NOW), /15 minutes/);
  assert.throws(() => issueApproval('short', claims(), NOW), /too short/);
});

const readTool: ToolDefinition = {
  name: 'inventory.stock_position',
  version: 1,
  kind: 'READ',
  tier: 'T1',
  permission: 'inventory.stock.view',
  timeoutMs: 5000,
  input: { sku: { type: 'string', required: true, maxLength: 40 }, days: { type: 'integer', min: 1, max: 365 } },
};

test('tools: registry hides tools without permission, honours the kill switch and refuses duplicates', () => {
  const r = new ToolRegistry();
  r.register(readTool);
  assert.throws(() => r.register(readTool), /AI_TOOL_DUPLICATE/);
  assert.throws(() => r.get(readTool.name, []), /AI_TOOL_DENIED/);
  assert.equal(r.listFor(['inventory.stock.view']).length, 1);
  r.disable(readTool.name);
  assert.throws(() => r.get(readTool.name, ['inventory.stock.view']), /AI_TOOL_UNKNOWN/);
  assert.equal(r.listFor(['inventory.stock.view']).length, 0);
  r.enable(readTool.name);
  assert.equal(r.get(readTool.name, ['inventory.stock.view']).name, readTool.name);
});

test('tools: definitions follow the tier rules', () => {
  const r = new ToolRegistry();
  assert.throws(() => r.register({ ...readTool, name: 'a.b1', tier: 'PROHIBITED' }), /prohibited/);
  assert.throws(() => r.register({ ...readTool, name: 'a.b2', kind: 'DRAFT', tier: 'T1' }), /needs approval/);
  assert.throws(() => r.register({ ...readTool, name: 'a.b3', tier: 'T2' }), /READ tool cannot need approval/);
  assert.throws(() => r.register({ ...readTool, name: 'Bad Name' }), /name must be/);
  r.register({ ...readTool, name: 'procurement.requisition_draft', kind: 'DRAFT', tier: 'T2', permission: 'purchase.requisition.create' });
});

test('tools: arguments from the model are checked, unknown fields refused', () => {
  assert.deepEqual(validateArgs(readTool, { sku: 'S1', days: 30 }), { sku: 'S1', days: 30 });
  for (const bad of [
    null,
    [],
    'x',
    {},
    { sku: 'S1', extra: 1 },
    { sku: 5 },
    { sku: 'S1', days: 1.5 },
    { sku: 'S1', days: 0 },
    { sku: 'S1', days: 400 },
    { sku: 'x'.repeat(41) },
    { sku: 'S1', days: NaN },
  ])
    assert.throws(() => validateArgs(readTool, bad), /AI_ARGS_INVALID/);
});

test('forecast: too little or too gappy history says INSUFFICIENT_DATA, never a number', () => {
  const short = baselineForecast({ history: [1, 2, 3], horizon: 2, seasonLength: 12 });
  assert.equal(short.state, 'INSUFFICIENT_DATA');
  assert.deepEqual(short.values, []);
  const gappy = baselineForecast({ history: [1, null, null, null, 5, 6, 7, 8, 9, 10], horizon: 2, seasonLength: 12 });
  assert.match(gappy.reason ?? '', /missing/);
  assert.equal(baselineForecast({ history: Array(10).fill(1), horizon: 13, seasonLength: 12 }).state, 'INSUFFICIENT_DATA');
});

test('forecast: moving average below one season, seasonal naive from one season, missing period falls back', () => {
  const ma = baselineForecast({ history: [10, 10, 10, 10, 10, 10, 10, 20], horizon: 2, seasonLength: 12 });
  assert.equal(ma.method, 'moving_average');
  assert.deepEqual(ma.values, [12.5, 12.5]);
  const hist = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
  const sn = baselineForecast({ history: hist, horizon: 3, seasonLength: 12 });
  assert.equal(sn.method, 'seasonal_naive');
  assert.deepEqual(sn.values, [2, 3, 4]);
  const gap = baselineForecast({ history: [1, null, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], horizon: 1, seasonLength: 12 });
  assert.equal(gap.values[0], (10 + 11 + 12 + 13) / 4);
});

test('forecast: WAPE is undefined (null), not zero, when actuals are all zero', () => {
  assert.equal(wape([0, 0], [1, 1]), null);
  assert.equal(wape([10, 10], [8, 12]), 0.2);
  assert.equal(wape([1], [1, 2]), null);
});

test('accuracy: a steady series is back-tested with WAPE 0; too short a series is INSUFFICIENT_DATA', () => {
  const steady = rollingBacktest(Array(30).fill(10), 52);
  assert.equal(steady.state, 'OK');
  assert.equal(steady.wape, 0);
  assert.equal(steady.bias, 0);
  assert.equal(steady.folds, 8);
  assert.equal(rollingBacktest(Array(9).fill(10), 52).state, 'INSUFFICIENT_DATA');
  assert.equal(rollingBacktest([...Array(20).fill(null), 1, 2, 3], 52).state, 'INSUFFICIENT_DATA');
});

test('accuracy: all-zero actuals give an undefined (null) WAPE, never 0', () => {
  const a = rollingBacktest(Array(30).fill(0), 52);
  assert.equal(a.wape, null);
  assert.equal(a.beatsNaive, null);
});

test('drift: a level shift makes recent error clearly worse and asks for a review; a steady series does not', () => {
  const stable = detectDrift(Array(40).fill(10), 52);
  assert.equal(stable.drifted, false);
  assert.equal(stable.action, 'NONE');
  const shifted = detectDrift([...Array(36).fill(10), ...Array(4).fill(40)], 52);
  assert.equal(shifted.state, 'OK');
  assert.equal(shifted.drifted, true);
  assert.equal(shifted.action, 'REVIEW_MODEL');
  assert.equal(detectDrift(Array(10).fill(10), 52).state, 'INSUFFICIENT_DATA');
});

test('explanation: names the method, the cover, the stock and the trend, and warns about gaps', () => {
  const e = explainForecast({
    method: 'moving_average',
    history: [null, 5, 5, 5, 5, 10, 10, 10, 10],
    periodDays: 7,
    dailyDemand: 1.4,
    onHand: 5,
    onOrder: 0,
    leadTimeDays: 7,
    safetyDays: 3,
  });
  assert.match(e.drivers.find((d) => d.name === 'trend')!.detail, /100% higher/);
  assert.match(e.drivers.find((d) => d.name === 'cover needed')!.detail, /7 days lead time/);
  assert.ok(e.caveats.some((c) => /skipped/.test(c)));
});

const pt = (rate: number, i: number) => ({ at: `2026-0${1 + (i % 9)}-01`, supplierId: 's1', rate, ref: `po${i}` });
test('anomaly: a purchase rate far from the usual is flagged with the reason; normal variation is not; thin history gives no signal', () => {
  const rates = [100, 102, 98, 101, 99, 100, 103, 97, 180];
  const scan = scanSupplierPrices(rates.map(pt));
  assert.equal(scan.state, 'OK');
  assert.equal(scan.signals.length, 1);
  assert.equal(scan.signals[0]!.ref, 'po8');
  assert.equal(scan.signals[0]!.severity, 'HIGH');
  assert.match(scan.signals[0]!.reason, /above/);
  assert.equal(scanSupplierPrices([100, 101, 99, 100, 102, 98, 104].map(pt)).signals.length, 0);
  assert.equal(scanSupplierPrices([100, 100, 100].map(pt)).state, 'INSUFFICIENT_DATA');
  assert.equal(scanSupplierPrices([100, 100, 100, 100, 100, 100, 130].map(pt)).signals.length, 1); // flat history: percentage rule only
});

test('anomaly: a refund repeated for the same customer and amount within a day is flagged, a different amount or a later day is not', () => {
  const rows = [
    { id: 'r1', customerId: 'c1', amount: 500, at: '2026-06-01T10:00:00Z' },
    { id: 'r2', customerId: 'c1', amount: 500, at: '2026-06-01T15:00:00Z' },
    { id: 'r3', customerId: 'c1', amount: 450, at: '2026-06-01T16:00:00Z' },
    { id: 'r4', customerId: 'c1', amount: 500, at: '2026-06-03T10:00:00Z' },
    { id: 'r5', customerId: 'c2', amount: 500, at: '2026-06-01T11:00:00Z' },
  ];
  assert.deepEqual(
    duplicateRefunds(rows).map((x) => [x.id, x.duplicateOf]),
    [['r2', 'r1']],
  );
});

const cust = (over: Partial<CustomerSignal> = {}): CustomerSignal => ({
  customerId: 'c1',
  label: 'Ramesh',
  creditLimit: 10000,
  outstanding: 0,
  overdue: 0,
  oldestOverdueDays: 0,
  settledDocs: 3,
  avgDaysLate: 0,
  daysSincePurchase: 10,
  purchases90: 4,
  purchasesPrev90: 4,
  spend90: 4000,
  spendPrev90: 4000,
  onHold: false,
  ...over,
});
test('credit risk: a reliable customer is LOW, a late, overdue, near-limit one is HIGH with the reasons listed, and no history gives no score', () => {
  assert.equal(creditRisk(cust()).band, 'LOW');
  const bad = creditRisk(cust({ outstanding: 9500, overdue: 8000, oldestOverdueDays: 75, avgDaysLate: 25 }));
  assert.equal(bad.band, 'HIGH');
  assert.ok(bad.factors.length >= 3);
  assert.equal(
    bad.factors.reduce((s, f) => s + f.points, 0),
    bad.score,
  );
  const none = creditRisk(cust({ settledDocs: 0, outstanding: 0 }));
  assert.equal(none.state, 'INSUFFICIENT_DATA');
  assert.equal(none.score, null);
});

test('collection priority: bigger and older overdue come first, nothing overdue is not listed, ranks are 1..n', () => {
  const list = [
    cust({ customerId: 'a', overdue: 1000, oldestOverdueDays: 10 }),
    cust({ customerId: 'b', overdue: 1000, oldestOverdueDays: 120 }),
    cust({ customerId: 'c' }),
    cust({ customerId: 'd', overdue: 5000, oldestOverdueDays: 5 }),
  ];
  const r = collectionPriority(list);
  assert.deepEqual(
    r.map((x) => [x.rank, x.customerId]),
    [
      [1, 'd'],
      [2, 'b'],
      [3, 'a'],
    ],
  );
});

test('churn: no purchase for 90 days is INACTIVE, halved spend is AT_RISK, no purchases at all is unknown, never churned', () => {
  assert.equal(churnRisk(cust({ daysSincePurchase: 120, purchases90: 0 })).state, 'INACTIVE');
  assert.equal(churnRisk(cust({ spend90: 1500, spendPrev90: 4000 })).state, 'AT_RISK');
  assert.equal(churnRisk(cust()).state, 'ACTIVE');
  assert.equal(churnRisk(cust({ daysSincePurchase: null, purchases90: 0, purchasesPrev90: 0 })).state, 'NEW_OR_UNKNOWN');
});

const bx = (over: Partial<BatchExposure> = {}): BatchExposure => ({
  skuId: 's1',
  skuName: 'Urea',
  batchId: 'b1',
  batchNo: 'B1',
  branchId: 'br1',
  expiryDate: '2026-12-31',
  daysLeft: 40,
  status: 'ACTIVE',
  qty: 100,
  unitCost: 10,
  dailyDemand: 1,
  ...over,
});
test('expiry: FEFO spreads demand over batches in expiry order; what cannot be sold before the date is at risk', () => {
  const r = assessExpiry([bx({ batchId: 'late', daysLeft: 100, qty: 80 }), bx({ batchId: 'early', daysLeft: 40, qty: 100 })]);
  const early = r.find((x) => x.batchId === 'early')!;
  const late = r.find((x) => x.batchId === 'late')!;
  assert.equal(early.expectedSold, 40); // 1 a day for 40 days
  assert.equal(early.atRiskQty, 60);
  assert.equal(early.atRiskValue, 600);
  assert.equal(late.expectedSold, 60); // 100 days of demand less the 40 taken by the earlier batch
  assert.equal(late.atRiskQty, 20);
});
test('expiry: expired stock is never sold and goes to a person; a discount is capped without a known margin and never goes below cost', () => {
  const [ex] = assessExpiry([bx({ daysLeft: -3 })]);
  assert.equal(ex!.severity, 'EXPIRED');
  assert.equal(ex!.action, 'WRITE_OFF_REVIEW');
  assert.equal(ex!.discountPct, null);
  const unknown = assessExpiry([bx({ daysLeft: 20, dailyDemand: 0 })])[0]!;
  assert.equal(unknown.action, 'DISCOUNT');
  assert.equal(unknown.discountPct, 10);
  assert.match(unknown.note, /not known/);
  const thin = assessExpiry([bx({ daysLeft: 20, dailyDemand: 0 })], { marginPct: () => 6 })[0]!;
  assert.equal(thin.discountPct, 6);
  const none = assessExpiry([bx({ daysLeft: 20, dailyDemand: 0 })], { marginPct: () => 0 })[0]!;
  assert.equal(none.discountPct, null);
  assert.equal(none.action, 'RETURN_OR_TRANSFER');
  assert.equal(assessExpiry([bx({ daysLeft: 120, dailyDemand: 0 })])[0]!.action, 'RETURN_OR_TRANSFER');
  assert.equal(assessExpiry([bx({ daysLeft: 40, dailyDemand: 5 })])[0]!.severity, 'NONE');
});
test('expiry: cost is null (value unknown) when the caller may not see cost', () => {
  assert.equal(assessExpiry([bx({ unitCost: null, daysLeft: 20, dailyDemand: 0 })])[0]!.atRiskValue, null);
});

test('seasonal plan: repeats last year, scales by this year against last year, covers stock and open orders, gives a back-test range and an order-by date', () => {
  // 60 weeks: weeks 8..15 ahead are a peak of 100 a week last year; this year runs at double the same recent weeks
  const history: number[] = Array(60).fill(10);
  for (let k = 8; k < 16; k++) history[60 - 52 + k] = 100;
  for (let k = 52; k < 60; k++) history[k] = 20; // latest 8 weeks vs the same 8 weeks a year ago (10) = 2x
  const p = seasonalPlan({ history, startInWeeks: 8, weeks: 8, onHand: 300, onOrder: 100, leadTimeDays: 14, today: '2026-06-01' });
  assert.equal(p.state, 'OK');
  assert.equal(p.lastYearUnits, 800);
  assert.equal(p.growth, 2);
  assert.equal(p.expected, 1600);
  assert.equal(p.toBuy, 1200);
  assert.equal(p.windowFrom, '2026-07-28');
  assert.equal(p.orderBy, '2026-07-14');
  assert.ok(p.low! < p.expected! && p.high! > p.expected!);
});
test('seasonal plan: under a year of history, a gap in last year, or a window past one year gives INSUFFICIENT_DATA', () => {
  const base = { startInWeeks: 0, weeks: 4, onHand: 0, onOrder: 0, leadTimeDays: 7, today: '2026-06-01' };
  assert.equal(seasonalPlan({ ...base, history: Array(40).fill(5) }).state, 'INSUFFICIENT_DATA');
  assert.match(seasonalPlan({ ...base, history: Array.from({ length: 60 }, (_, i) => (i === 10 ? null : 5)) }).reason ?? '', /gap/);
  assert.equal(seasonalPlan({ ...base, history: Array(60).fill(5), startInWeeks: 50, weeks: 4 }).state, 'INSUFFICIENT_DATA');
});

const pi = (over: Partial<PriceInput> = {}): PriceInput => ({
  price: 120,
  mrp: 150,
  cost: 100,
  locked: false,
  floorMarginPct: 10,
  units4w: 20,
  unitsPrev4w: 20,
  onHand: 50,
  ...over,
});
test('pricing: a fixed-price product is never changed, and no cost means no margin judgement', () => {
  assert.equal(suggestPrice(pi({ locked: true })).reason, 'LOCKED');
  assert.equal(suggestPrice(pi({ locked: true })).suggestedPrice, null);
  assert.equal(suggestPrice(pi({ cost: null })).state, 'INSUFFICIENT_DATA');
});
test('pricing: above the MRP is brought to the MRP; below the floor margin is raised to the lowest price that meets it, never past the MRP', () => {
  const over = suggestPrice(pi({ price: 160 }));
  assert.equal(over.reason, 'ABOVE_MRP');
  assert.equal(over.suggestedPrice, 150);
  assert.equal(over.mustFix, true);
  const low = suggestPrice(pi({ price: 105 })); // floor 10% on price: 100 / 0.9 = 111.12
  assert.equal(low.reason, 'BELOW_FLOOR');
  assert.equal(low.floorPrice, 111.12);
  assert.equal(low.suggestedPrice, 111.12);
  assert.ok(low.suggestedMarginPct! >= 10);
  const stuck = suggestPrice(pi({ price: 105, cost: 140, mrp: 150 }));
  assert.equal(stuck.reason, 'CANNOT_REACH_FLOOR');
  assert.equal(stuck.suggestedPrice, 150);
});
test('pricing: demand nudges are small, stay within the MRP and the floor, and need enough sales to mean something; the default floor is cost and is stated', () => {
  const up = suggestPrice(pi({ units4w: 40, unitsPrev4w: 20 }));
  assert.equal(up.reason, 'STRONG_DEMAND');
  assert.equal(up.suggestedPrice, 122.4);
  assert.equal(suggestPrice(pi({ units4w: 40, unitsPrev4w: 20, price: 149 })).reason, 'NO_CHANGE'); // +2% would pass the MRP
  assert.equal(suggestPrice(pi({ units4w: 3, unitsPrev4w: 4 })).reason, 'NO_CHANGE'); // too few sales
  const slow = suggestPrice(pi({ units4w: 5, unitsPrev4w: 20 }));
  assert.equal(slow.reason, 'SLOW_MOVING');
  assert.equal(slow.suggestedPrice, 116.4);
  assert.equal(suggestPrice(pi({ units4w: 5, unitsPrev4w: 20, price: 112 })).suggestedPrice, 111.12); // cut stops at the floor
  const nofloor = suggestPrice(pi({ floorMarginPct: null, price: 99 }));
  assert.equal(nofloor.reason, 'BELOW_FLOOR');
  assert.match(nofloor.assumptions[0]!, /No floor margin is set/);
});

const baseInput = (over: Partial<ReorderInput> = {}): ReorderInput => ({
  history: Array(26).fill(21),
  periodDays: 7,
  onHand: 50,
  reserved: 0,
  onOrder: 0,
  leadTimeDays: 7,
  safetyDays: 3,
  today: '2026-06-01',
  ...over,
});
test('scenario: lead time up and demand up bring the stock-out date forward and raise the need; the baseline is untouched; the same question gives the same fingerprint', () => {
  const a = runScenario(baseInput(), { leadTimeDeltaDays: 7, demandChangePct: 50 });
  assert.equal(a.baseline.dailyDemand, 3);
  assert.equal(a.scenario.dailyDemand, 4.5);
  assert.ok(a.scenario.neededQuantity > a.baseline.neededQuantity);
  assert.ok(a.scenario.stockoutDate! < a.baseline.stockoutDate!);
  assert.equal(a.writes, 'NONE');
  assert.equal(runScenario(baseInput(), { leadTimeDeltaDays: 7, demandChangePct: 50 }).fingerprint, a.fingerprint);
  assert.notEqual(runScenario(baseInput(), { leadTimeDeltaDays: 8, demandChangePct: 50 }).fingerprint, a.fingerprint);
});
test('scenario: a purchase is added to the cover once it arrives and the remaining shortfall is shown; a stock-out before arrival is called out', () => {
  const s = runScenario(baseInput({ onHand: 10 }), { purchaseQty: 60, leadTimeDeltaDays: 0 });
  assert.equal(s.withPurchase!.arrivesOn, '2026-06-08');
  assert.equal(s.withPurchase!.daysOfCover, Math.round(((10 + 60) / 3) * 1000) / 1000);
  assert.equal(s.withPurchase!.stillShort, 0);
  assert.ok(s.assumptions.some((x) => /runs out before the purchase arrives/.test(x)));
  assert.equal(runScenario(baseInput({ onHand: 10 }), { purchaseQty: 5 }).withPurchase!.stillShort, 15);
});
test('scenario: unsupported variables, out-of-range values and empty changes are refused, not ignored', () => {
  for (const bad of [{ pricePct: 5 }, { demandChangePct: 1000 }, { leadTimeDeltaDays: 'x' }, {}, null, []])
    assert.throws(() => parseChanges(bad), /AI_ARGS_INVALID/);
  assert.deepEqual(parseChanges({ demandChangePct: -20 }), { demandChangePct: -20 });
});
test('scenario: thin history says INSUFFICIENT_DATA in both runs instead of a number', () => {
  const s = runScenario(baseInput({ history: [1, 2, 3] }), { demandChangePct: 10 });
  assert.equal(s.scenario.state, 'INSUFFICIENT_DATA');
  assert.equal(s.withPurchase, null);
});

test('data quality: clean history is GOOD; short, gappy, stale, spiky or inconsistent data lowers the score with the reason', () => {
  const good = scoreDataQuality({ history: Array(52).fill(10), onHand: 5, reserved: 0 });
  assert.equal(good.band, 'GOOD');
  assert.equal(good.usableForForecast, true);
  const short = scoreDataQuality({ history: [5, 5, 5], onHand: 5, reserved: 0 });
  assert.equal(short.usableForForecast, false);
  assert.ok(short.issues.some((i) => i.code === 'SHORT_HISTORY'));
  const stale = scoreDataQuality({ history: [...Array(30).fill(10), 0, 0, 0, 0, 0, 0], onHand: 5, reserved: 0 });
  assert.ok(stale.issues.some((i) => i.code === 'STALE'));
  const spiky = scoreDataQuality({ history: [...Array(30).fill(10), 200], onHand: 5, reserved: 0 });
  assert.ok(spiky.issues.some((i) => i.code === 'SPIKES'));
  const bad = scoreDataQuality({ history: Array(30).fill(10), onHand: 5, reserved: 9 });
  assert.equal(bad.usableForForecast, false);
  assert.equal(bad.score, 70);
  const gappy = scoreDataQuality({ history: Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? null : 10)), onHand: 5, reserved: 0 });
  assert.equal(gappy.usableForForecast, false);
  assert.equal(scoreDataQuality({ history: Array(30).fill(0), onHand: 0, reserved: 0 }).issues[0]!.code, 'ALL_ZERO');
});

const T = '2026-11-11'; // a Wednesday
test('report planner: English, Hindi and Marathi questions map to a governed report with the period and grouping they name', () => {
  const a = planReport('show me sales by village for last month', T);
  assert.equal(a.state, 'MATCHED');
  assert.equal(a.path, '/reports/sales/analysis?from=2026-10-01&to=2026-10-31&groupBy=village');
  assert.equal(a.permission, 'reports.sales');
  assert.ok(a.understood.some((x) => /Period: last month/.test(x)));
  assert.equal(planReport('top 5 products sold in the last 30 days', T).params.limit, '5');
  assert.equal(planReport('top 5 products sold in the last 30 days', T).params.from, '2026-10-13');
  assert.equal(planReport('is mahine ki bikri', T).params.from, '2026-11-01');
  assert.equal(planReport('पिछले महीने की बिक्री', T).params.to, '2026-10-31');
  assert.equal(planReport('purchases per month this year', T).params.groupBy, 'month');
  assert.equal(planReport('supplier wise purchase', T).params.groupBy, 'supplier');
  assert.equal(planReport('udhari recovery by village', T).report, 'collections');
  assert.equal(planReport('which products are expiring', T).path, '/reports/inventory/expiry');
  assert.equal(planReport('low stock items', T).report, 'lowstock'); // "low stock" beats "stock"
  assert.equal(planReport('profit by category', T).permission, 'reports.financial');
});
test('report planner: a missing period is said out loud, not hidden', () => {
  const p = planReport('sales by product', T);
  assert.equal(p.params.from, '2026-11-01');
  assert.ok(p.understood.some((x) => /no period was named/.test(x)));
  assert.ok(p.understood.some((x) => /Grouped by: product/.test(x)));
});
test('report planner: writes, unknown topics and ambiguous questions are never guessed; the menu of governed reports is offered', () => {
  const w = planReport('delete all sales invoices', T);
  assert.equal(w.state, 'UNSUPPORTED');
  assert.equal(w.path, null);
  assert.ok(w.options.length >= 6);
  assert.equal(planReport('what is the weather like', T).state, 'UNSUPPORTED');
  assert.equal(planReport('x', T).state, 'UNSUPPORTED');
  assert.equal(planReport('sales and purchases'.padEnd(10), T).state, 'NEEDS_CLARIFICATION');
  const inj = planReport('sales; DROP TABLE sales.invoice; --', T);
  assert.ok(inj.path === null || !/DROP/i.test(inj.path)); // the question text never reaches the path
});

test('champion-challenger: methods are scored on the same folds; a clearly better challenger is only sent for review, a tie keeps the baseline', () => {
  // a series that jumps once to a new level: "same as last period" adapts at once, the 4-period average lags
  const jump = [...Array(14).fill(10), ...Array(14).fill(50)];
  const c = compareMethods(jump, 52, 14);
  assert.equal(c.state, 'OK');
  assert.ok(
    c.scores.every((s) => s.folds === c.folds),
    'every method is tested on the same folds',
  );
  assert.equal(c.scores.find((s) => s.role === 'CHAMPION')!.id, 'baseline');
  const steady = compareMethods(Array(30).fill(10), 52);
  assert.equal(steady.decision, 'KEEP'); // all equal: nothing is clearly better
  const noisy = compareMethods(
    Array.from({ length: 40 }, (_, i) => (i % 2 ? 30 : 10)),
    52,
  );
  assert.ok(noisy.decision === 'KEEP' || noisy.decision === 'REVIEW_CHALLENGER');
  assert.match(noisy.note, /person decides|baseline stays/);
});
test('champion-challenger: too little clean history, or a gap inside it, is INSUFFICIENT_DATA; all-zero sales cannot separate the methods', () => {
  assert.equal(compareMethods([1, 2, 3, 4, 5], 52).state, 'INSUFFICIENT_DATA');
  assert.equal(compareMethods([null, null, ...Array(10).fill(5)], 52).state, 'INSUFFICIENT_DATA');
  const zero = compareMethods(Array(30).fill(0), 52);
  assert.equal(zero.state, 'OK');
  assert.equal(zero.best, null);
  assert.equal(zero.decision, 'KEEP');
});

test('champion-challenger: on a steadily rising series the 4-period average lags, so "same as last period" is sent for review with the reason', () => {
  const rising = Array.from({ length: 40 }, (_, i) => 100 + i * 5);
  const c = compareMethods(rising, 52);
  assert.equal(c.decision, 'REVIEW_CHALLENGER');
  assert.equal(c.best, 'naive');
  assert.ok(c.scores.find((s) => s.id === 'naive')!.wape! < c.scores.find((s) => s.id === 'baseline')!.wape! * 0.9);
  assert.match(c.note, /more accurate than the baseline/);
});

test('amounts in a digest sentence carry the rupee sign and Indian grouping', async () => {
  const { inr } = await import('../../modules/ai/src/domain/digest.ts');
  assert.equal(inr(-321217), '−₹3,21,217');
  assert.equal(inr('396000'), '₹3,96,000');
  assert.equal(inr(0), '₹0');
});
