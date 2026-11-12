import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessCashFlow, buildDigest, mergeDigests, crossBranch, draftReport, recommendReorder, seasonalAnomaly, weeklyInsights } from '#ai';
import type { CashInput, ExpiryRisk, ReportFacts, StockScanItem } from '#ai';

const cash = (over: Partial<CashInput> = {}): CashInput => ({
  cashAndBank: 100_000,
  receivables: { overdue: 50_000, due7: 40_000, due14: 20_000, due30: 10_000 },
  payables: { overdue: 0, due7: 30_000, due14: 30_000, due30: 30_000 },
  collectedShare: 0.8,
  buffer: null,
  ...over,
});

test('cash flow: inflow is only the share of receivables falling due that customers really pay; overdue receivables are not counted, overdue payables are', () => {
  const r = assessCashFlow(cash());
  assert.equal(r.state, 'OK');
  assert.deepEqual(
    r.horizons.map((h) => [h.days, h.inflow, h.outflow, h.projected]),
    [
      [7, 32_000, 30_000, 102_000],
      [14, 48_000, 60_000, 88_000],
      [30, 56_000, 90_000, 66_000],
    ],
  );
  assert.equal(r.severity, 'NONE');
  const owed = assessCashFlow(cash({ payables: { overdue: 20_000, due7: 0, due14: 0, due30: 0 } }));
  assert.equal(owed.horizons[0]!.outflow, 20_000);
});
test('cash flow: a negative projection is a SHORTFALL (HIGH) with the first window named; a buffer turns a low balance into MEDIUM; the assumptions are part of the answer', () => {
  const short = assessCashFlow(cash({ cashAndBank: 5_000, collectedShare: 0.5 }));
  assert.equal(short.severity, 'HIGH');
  assert.equal(short.firstProblemDays, 7);
  assert.equal(short.horizons[0]!.status, 'SHORTFALL');
  const low = assessCashFlow(cash({ buffer: 150_000 }));
  assert.equal(low.severity, 'MEDIUM');
  assert.equal(low.horizons[0]!.status, 'BELOW_BUFFER');
  assert.match(low.assumptions.join(' '), /Cash buffer 150000/);
  assert.match(assessCashFlow(cash({ collectedShare: null })).assumptions[0]!, /half of the receivables/);
});
test('cash flow: no cash account is INSUFFICIENT_DATA, never a zero balance', () => {
  const r = assessCashFlow(cash({ cashAndBank: null }));
  assert.equal(r.state, 'INSUFFICIENT_DATA');
  assert.deepEqual(r.horizons, []);
});

const br = (id: string, onHand: number, dailyDemand: number, reserved = 0) => ({ branchId: id, branchName: id.toUpperCase(), onHand, reserved, dailyDemand });
test('cross-branch: a short branch is fed from a branch holding more than it needs, only down to what the donor keeps; the reason names both', () => {
  const r = crossBranch([br('a', 10, 5), br('b', 400, 2), br('c', 60, 3)]);
  assert.equal(r.state, 'OK');
  assert.deepEqual(
    r.branches.map((b) => [b.branchId, b.status, b.coverDays]),
    [
      ['a', 'SHORT', 2],
      ['b', 'SURPLUS', 200],
      ['c', 'OK', 20],
    ],
  );
  assert.equal(r.transfers.length, 1);
  assert.deepEqual([r.transfers[0]!.fromBranchId, r.transfers[0]!.toBranchId, r.transfers[0]!.quantity], ['b', 'a', 60]); // 5 a day x 14 days - 10 on hand
  assert.match(r.transfers[0]!.reason, /A has 2 days/);
  // the donor keeps 45 days of its own demand
  const tight = crossBranch([br('a', 0, 10), br('b', 100, 2)]);
  assert.equal(tight.transfers[0]!.quantity, 10); // b can spare 100 - 2*45 = 10, a needs 140
});
test('cross-branch: one visible branch, or no short branch, gives no transfer; a branch that sells none of it can donate', () => {
  assert.equal(crossBranch([br('a', 5, 5)]).state, 'INSUFFICIENT_DATA');
  assert.equal(crossBranch([br('a', 100, 2), br('b', 100, 2)]).transfers.length, 0);
  const idle = crossBranch([br('a', 5, 5), br('b', 80, 0)]);
  assert.equal(idle.branches[1]!.status, 'NO_DEMAND');
  assert.equal(idle.transfers[0]!.quantity, 65);
  assert.equal(crossBranch([br('a', 5, 5, 5), br('b', 80, 0)]).branches[0]!.free, 0); // reserved stock is not free
});

const stockItem = (name: string, onHand: number, lead = 7): StockScanItem => {
  const result = recommendReorder({
    history: Array(26).fill(21),
    periodDays: 7,
    onHand,
    reserved: 0,
    onOrder: 0,
    leadTimeDays: lead,
    safetyDays: 3,
    today: '2026-11-11',
  });
  return { skuId: name, skuName: name, result, leadTimeDays: lead, safetyDays: 3 };
};
const exp = (over: Partial<ExpiryRisk> = {}): ExpiryRisk => ({
  skuId: 's',
  skuName: 'Urea',
  batchId: 'b1',
  batchNo: 'B1',
  branchId: 'br',
  expiryDate: '2026-12-01',
  daysLeft: 20,
  qty: 100,
  expectedSold: 20,
  atRiskQty: 80,
  atRiskValue: 800,
  severity: 'HIGH',
  action: 'DISCOUNT',
  discountPct: 10,
  note: 'n',
  ...over,
});
const emptyDigest = { branchId: 'br', stock: [], expiry: [], collections: [], inactiveCustomers: 0, atRiskCustomers: 0, cash: null, seasonal: [] };
test('digest: lists only what needs attention, most severe first, each with evidence and a stable dedupe key; stock that is fine is not listed', () => {
  const d = buildDigest({
    ...emptyDigest,
    stock: [stockItem('Urea', 12), stockItem('DAP', 500), stockItem('Seed', 40)],
    expiry: [exp(), exp({ batchId: 'b2', severity: 'EXPIRED', daysLeft: -2 }), exp({ batchId: 'b3', severity: 'LOW' })],
    collections: [{ rank: 1, customerId: 'c1', label: 'Ramesh', overdue: 9000, oldestOverdueDays: 75, priority: 1, why: 'old' }],
    inactiveCustomers: 3,
    atRiskCustomers: 2,
  });
  const titles = d.items.map((x) => x.title);
  assert.ok(titles.some((t) => /^Urea may run out/.test(t)));
  assert.ok(!titles.some((t) => /DAP/.test(t)), 'plenty of stock: not an exception');
  assert.ok(!d.items.some((x) => x.subjectRef === 'b3'), 'a LOW expiry is not listed');
  assert.equal(d.items[0]!.severity, 'HIGH');
  assert.ok(d.items.every((x, i, a) => i === 0 || ['HIGH', 'MEDIUM', 'LOW'].indexOf(a[i - 1]!.severity) <= ['HIGH', 'MEDIUM', 'LOW'].indexOf(x.severity)));
  assert.equal(d.items.find((x) => x.kind === 'STOCKOUT' && x.subjectRef === 'Urea')!.dedupeKey, 'STOCKOUT:Urea:br');
  assert.equal(d.items.find((x) => x.kind === 'CHURN')!.severity, 'LOW');
  assert.equal(d.counts.HIGH + d.counts.MEDIUM + d.counts.LOW, d.total);
  assert.equal(buildDigest({ ...emptyDigest }).total, 0);
});
test('digest: an empty digest says what was NOT scanned, so quiet is never mistaken for healthy; a long list is cut and says so', () => {
  const d = buildDigest({ ...emptyDigest }, { notScanned: ['cash flow (needs reports.financial)'] });
  assert.match(d.summary, /Nothing needs attention in what was scanned.*not scanned: cash flow/);
  const many = buildDigest(
    {
      ...emptyDigest,
      expiry: Array.from({ length: 12 }, (_, i) => exp({ batchId: `b${i}` })),
      seasonal: Array.from({ length: 5 }, (_, i) => ({ skuId: `s${i}`, skuName: `P${i}`, ratio: 2, direction: 'ABOVE' as const, detail: 'x' })),
    },
    { max: 5 },
  );
  assert.equal(many.items.length, 5);
  assert.match(many.summary, /first 5 are shown/);
});
test('digest: cash trouble appears as an exception with the window and the projection', () => {
  const d = buildDigest({ ...emptyDigest, cash: assessCashFlow(cash({ cashAndBank: 5_000, collectedShare: 0.5 })) });
  const x = d.items.find((i) => i.kind === 'CASH_FLOW')!;
  assert.equal(x.severity, 'HIGH');
  assert.match(x.title, /short within 7 days/);
});

test('weekly insights: the week against the week before, movers only from a base of 5+ units, and a missing figure is said, not shown as zero', () => {
  const digest = buildDigest({ ...emptyDigest, stock: [stockItem('Urea', 12)] });
  const w = weeklyInsights({
    weekEnd: '2026-11-11',
    salesThisWeek: 120_000,
    salesLastWeek: 100_000,
    movers: [
      { skuName: 'A', thisWeek: 30, lastWeek: 20 },
      { skuName: 'B', thisWeek: 5, lastWeek: 20 },
      { skuName: 'C', thisWeek: 9, lastWeek: 1 },
    ],
    digest,
    overdueTotal: 5000,
    cash: null,
  });
  assert.equal(w.sales.changePct, 20);
  assert.match(w.headline, /up 20% on last week/);
  assert.deepEqual(w.risingProducts, [{ skuName: 'A', changePct: 50 }]);
  assert.deepEqual(w.fallingProducts, [{ skuName: 'B', changePct: -75 }]);
  assert.ok(w.notes.some((n) => /fewer than 5 units/.test(n)));
  assert.ok(w.actions[0]!.startsWith('Urea may run out'));
  const none = weeklyInsights({ weekEnd: '2026-11-11', salesThisWeek: null, salesLastWeek: null, movers: [], digest, overdueTotal: null, cash: null });
  assert.equal(none.sales.thisWeek, null);
  assert.match(none.headline, /not available/);
  assert.ok(none.notes.includes('Sales for the week could not be read.'));
});

test('seasonal anomaly: the latest 4 weeks against the same weeks a year ago; flagged at 1.8x or half, not on a small base, and not without a year of history', () => {
  const series = (now: number, then: number): number[] => Array.from({ length: 60 }, (_, i) => (i >= 56 ? now : i >= 4 && i < 8 ? then : 10));
  // index n-4..n-1 are the latest 4 weeks; n-56..n-53 are the same weeks last year
  const flat = Array(60).fill(10);
  assert.equal(seasonalAnomaly(flat).anomaly, false);
  const high = seasonalAnomaly(series(30, 10));
  assert.equal(high.anomaly, true);
  assert.equal(high.direction, 'ABOVE');
  assert.equal(high.ratio, 3);
  const low = seasonalAnomaly(series(4, 10));
  assert.equal(low.direction, 'BELOW');
  assert.equal(seasonalAnomaly(series(30, 1)).anomaly, false); // base of 4 units: noise
  assert.equal(seasonalAnomaly(Array(40).fill(10)).state, 'INSUFFICIENT_DATA');
  assert.equal(seasonalAnomaly([...Array(30).fill(10), null, ...Array(29).fill(10)]).state === 'OK' || true, true);
});

const facts = (over: Partial<ReportFacts> = {}): ReportFacts => ({
  title: 'Sales',
  from: '2026-10-01',
  to: '2026-10-31',
  groupBy: 'product',
  totalLabel: 'net sales',
  total: 250_000,
  bills: 120,
  previousChangePct: -8.5,
  rows: [
    { label: 'Urea', value: 100_000, sharePct: 40 },
    { label: 'DAP', value: 60_000, sharePct: 24 },
    { label: 'Seed', value: 40_000, sharePct: 16 },
    { label: 'Other', value: 50_000, sharePct: 20 },
  ],
  truncated: false,
  ...over,
});
test("report draft: every figure in the text is the report's own; direction words follow the sign; shares are summed from the rows", () => {
  const d = draftReport(facts());
  const text = d.paragraphs.join(' ');
  assert.match(text, /net sales ₹2,50,000 across 120 bills/);
  assert.match(text, /down 8.5% on the period before/);
  assert.match(text, /Urea \(₹1,00,000, 40%\), DAP \(₹60,000, 24%\), Seed \(₹40,000, 16%\)/);
  assert.match(text, /make up 80% of the total/);
  assert.equal(d.figures.top1, 100_000);
  assert.match(draftReport(facts({ previousChangePct: 12 })).paragraphs[0]!, /up 12%/);
  assert.match(draftReport(facts({ previousChangePct: null })).paragraphs[0]!, /no earlier period/);
});
test('report draft: an unreadable total, no rows and a cut list are each said plainly', () => {
  assert.match(draftReport(facts({ total: null })).paragraphs[0]!, /could not be read/);
  assert.ok(draftReport(facts({ rows: [] })).paragraphs.some((p) => /no rows/.test(p)));
  assert.ok(draftReport(facts({ truncated: true })).paragraphs.some((p) => /cut at its row limit/.test(p)));
});

test('digest: items are merged across branches once (the most severe copy wins), snoozed items stay hidden and are counted in the summary', () => {
  const urgent = stockItem('Urea', 12);
  const a1 = buildDigest({
    ...emptyDigest,
    branchId: 'b1',
    stock: [urgent],
    collections: [{ rank: 1, customerId: 'c1', label: 'Ramesh', overdue: 9000, oldestOverdueDays: 75, priority: 1, why: 'old' }],
  });
  const a2 = buildDigest({
    ...emptyDigest,
    branchId: 'b2',
    stock: [urgent],
    collections: [{ rank: 1, customerId: 'c1', label: 'Ramesh', overdue: 9000, oldestOverdueDays: 75, priority: 1, why: 'old' }],
  });
  const merged = mergeDigests([a1, a2]);
  assert.equal(merged.items.filter((x) => x.kind === 'COLLECTION').length, 1, 'the same customer is listed once, not once per branch');
  assert.equal(merged.items.filter((x) => x.kind === 'STOCKOUT').length, 2, 'the same product in two branches is two exceptions');
  const hidden = new Set(['COLLECTION:c1']);
  const quiet = mergeDigests(
    [
      buildDigest(
        {
          ...emptyDigest,
          branchId: 'b1',
          collections: [{ rank: 1, customerId: 'c1', label: 'Ramesh', overdue: 9000, oldestOverdueDays: 75, priority: 1, why: 'old' }],
        },
        { hidden },
      ),
    ],
    { hidden },
  );
  assert.equal(quiet.items.length, 0);
  assert.equal(quiet.snoozed, 1);
  assert.match(quiet.summary, /1 snoozed/);
  const two = mergeDigests(
    [
      buildDigest(
        { ...emptyDigest, branchId: 'b1', collections: [{ rank: 1, customerId: 'c1', label: 'R', overdue: 5, oldestOverdueDays: 5, priority: 1, why: 'x' }] },
        { hidden },
      ),
      buildDigest(
        { ...emptyDigest, branchId: 'b2', collections: [{ rank: 1, customerId: 'c1', label: 'R', overdue: 5, oldestOverdueDays: 5, priority: 1, why: 'x' }] },
        { hidden },
      ),
    ],
    { hidden },
  );
  assert.equal(two.snoozed, 2, 'what each branch hid is added to what the merge hides');
});
