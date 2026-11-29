import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterHours, creditExtension, refundPatterns, stockAdjustmentPatterns, unusualDiscounts } from '#ai';
import type { AdjustmentRow, InvoiceRow, TxRefundRow } from '#ai';

const inv = (i: number, over: Partial<InvoiceRow> = {}): InvoiceRow => ({
  id: `i${i}`,
  number: `INV-${i}`,
  branchId: 'b1',
  at: '2026-11-10T08:00:00.000Z',
  hour: 13,
  by: 'u1',
  byName: 'Asha',
  customerId: null,
  gross: 1000,
  discountTotal: 20,
  discountPct: 2,
  total: 980,
  creditAmount: 0,
  ...over,
});
const many = (n: number, over: (i: number) => Partial<InvoiceRow> = () => ({})): InvoiceRow[] => Array.from({ length: n }, (_, i) => inv(i, over(i)));

test('discount: one invoice far above the usual is flagged with the usual level; thin data and ordinary variation give nothing', () => {
  const rows = many(40, (i) => ({ discountPct: 2 + (i % 3) * 0.5, discountTotal: 20 + (i % 3) * 5 }));
  rows.push(inv(99, { number: 'INV-99', discountPct: 35, discountTotal: 350, by: 'u2', byName: 'Ravi' }));
  const f = unusualDiscounts(rows);
  const one = f.find((x) => x.rule === 'DISCOUNT_INVOICE')!;
  assert.equal(one.subjectRef, 'i99');
  assert.equal(one.severity, 'HIGH'); // 35% is three times the 10% floor
  assert.match(one.title, /Invoice INV-99: 35% discount \(usual 2\.5%\)/);
  assert.match(one.detail, /Ravi gave 350/);
  assert.equal(one.dedupeKey, 'DISC_INV:i99');
  assert.equal(unusualDiscounts(many(10, () => ({ discountPct: 30 }))).length, 0, 'under 20 invoices: no idea of the usual');
  assert.equal(unusualDiscounts(many(40, (i) => ({ discountPct: 2 + (i % 4) * 0.5 }))).length, 0);
});
test("discount: a cashier whose average is double the shop's over 10+ invoices is named once, as a pattern not proof", () => {
  const rows = [...many(30, () => ({ discountPct: 2, by: 'u1' })), ...many(12, (i) => ({ id: `r${i}`, discountPct: 8, by: 'u2', byName: 'Ravi' }))];
  const f = unusualDiscounts(rows).filter((x) => x.rule === 'DISCOUNT_CASHIER');
  assert.equal(f.length, 1);
  assert.equal(f[0]!.subjectRef, 'u2');
  assert.match(f[0]!.detail, /not proof/);
});

test("after hours: bills and refunds outside the shop hours are one finding per person per day, with the hours used; the hours are the franchise's own", () => {
  const night = [
    inv(1, { hour: 23, at: '2026-11-10T17:40:00.000Z' }),
    inv(2, { hour: 23, at: '2026-11-10T17:50:00.000Z', total: 60000 }),
    inv(3, { hour: 13 }),
  ];
  const f = afterHours(night, []);
  assert.equal(f.length, 1);
  assert.equal(f[0]!.severity, 'MEDIUM'); // 60,000 in total
  assert.match(f[0]!.title, /Asha: 2 bills or refunds outside 7:00-21:00 on 2026-11-10/); // 23:40 IST is still the 10th... (17:40Z = 23:10 IST)
  assert.equal(afterHours(night, [], { open: 6, close: 24 }).length, 0, 'a shop open until midnight has no after-hours bills');
  assert.equal(afterHours([inv(1, { hour: 6 })], [], { open: 7, close: 21 }).length, 1);
  assert.equal(afterHours([inv(1, { hour: 21 })], []).length, 1, 'the closing hour itself is outside');
  assert.equal(afterHours([inv(1, { hour: 20 })], []).length, 0);
  const refund: TxRefundRow = {
    id: 'r1',
    number: 'SR-1',
    branchId: 'b1',
    invoiceId: 'i1',
    customerId: 'c1',
    at: '2026-11-10T17:40:00.000Z',
    hour: 23,
    by: 'u1',
    byName: 'Asha',
    total: 500,
    mode: 'CASH',
  };
  assert.equal(afterHours(night, [refund])[0]!.facts.count, 3, 'a late refund counts with the late bills');
});

const ref = (i: number, over: Partial<TxRefundRow> = {}): TxRefundRow => ({
  id: `r${i}`,
  number: `SR-${i}`,
  branchId: 'b1',
  invoiceId: `i${i}`,
  customerId: `c${i}`,
  at: `2026-11-10T0${i % 9}:00:00.000Z`,
  hour: 12,
  by: 'u1',
  byName: 'Asha',
  total: 500,
  mode: 'CASH',
  ...over,
});
test('refunds: the same customer and amount twice in a day is HIGH; a person with far more refunds than the others is named; few people or few refunds say nothing', () => {
  const dup = refundPatterns([
    ref(1, { customerId: 'c9', id: 'ra', number: 'SR-A', at: '2026-11-10T04:00:00.000Z' }),
    ref(2, { customerId: 'c9', id: 'rb', number: 'SR-B', at: '2026-11-10T09:00:00.000Z' }),
  ]);
  assert.equal(dup.length, 1);
  assert.equal(dup[0]!.rule, 'REFUND_DUPLICATE');
  assert.match(dup[0]!.title, /SR-B repeats SR-A: 500 twice/);
  const heavy = [
    ...Array.from({ length: 8 }, (_, i) => ref(i + 10, { by: 'u2', byName: 'Ravi', customerId: `x${i}`, total: 100 + i })),
    ref(30, { by: 'u1', customerId: 'y1', total: 701 }),
    ref(31, { by: 'u3', byName: 'Meena', customerId: 'y2', total: 702 }),
    ref(32, { by: 'u3', byName: 'Meena', customerId: 'y3', total: 703 }),
  ];
  const f = refundPatterns(heavy).filter((x) => x.rule === 'REFUND_CASHIER');
  assert.equal(f.length, 1);
  assert.equal(f[0]!.subjectRef, 'u2');
  assert.equal(refundPatterns(heavy.filter((r) => r.by !== 'u3')).filter((x) => x.rule === 'REFUND_CASHIER').length, 0, 'two people: no norm');
  assert.equal(refundPatterns([]).length, 0);
});

const adj = (i: number, over: Partial<AdjustmentRow> = {}): AdjustmentRow => ({
  id: `a${i}`,
  number: `ADJ-${i}`,
  branchId: 'b1',
  reason: 'DAMAGE',
  value: 1000,
  date: `2026-11-0${(i % 9) + 1}`,
  createdAt: '2026-11-01T00:00:00Z',
  createdBy: `u${i}`,
  createdByName: `P${i}`,
  ...over,
});
test('stock adjustments: one far above the usual, three by one person in a week, repeated theft or leakage; values hidden means no value rule', () => {
  const rows = [adj(1), adj(2), adj(3), adj(4), adj(5), adj(6, { value: 12000, number: 'ADJ-BIG' })];
  const big = stockAdjustmentPatterns(rows).filter((x) => x.rule === 'ADJUSTMENT_LARGE');
  assert.equal(big.length, 1);
  assert.equal(big[0]!.severity, 'HIGH'); // twelve times the usual
  assert.match(big[0]!.title, /ADJ-BIG: 12000 \(usual 1000\)/);
  assert.equal(stockAdjustmentPatterns(rows.map((r) => ({ ...r, value: null }))).filter((x) => x.rule === 'ADJUSTMENT_LARGE').length, 0);
  const three = ['2026-11-02', '2026-11-04', '2026-11-07'].map((d, i) => adj(20 + i, { createdBy: 'u9', createdByName: 'Ravi', date: d, value: 900 }));
  const p = stockAdjustmentPatterns(three).filter((x) => x.rule === 'ADJUSTMENT_PERSON');
  assert.equal(p.length, 1);
  assert.match(p[0]!.title, /Ravi raised 3 stock adjustments within 5 days/);
  assert.match(p[0]!.detail, /approved by a different person/);
  assert.equal(
    stockAdjustmentPatterns(['2026-11-02', '2026-11-04', '2026-11-20'].map((d, i) => adj(30 + i, { createdBy: 'u9', date: d }))).filter(
      (x) => x.rule === 'ADJUSTMENT_PERSON',
    ).length,
    0,
    'spread over weeks',
  );
  const theft = [
    adj(40, { createdBy: 'u8', reason: 'THEFT', createdByName: 'Meena' }),
    adj(41, { createdBy: 'u8', reason: 'LEAKAGE', createdByName: 'Meena', date: '2026-11-25' }),
  ];
  const t = stockAdjustmentPatterns(theft).filter((x) => x.rule === 'ADJUSTMENT_REASON');
  assert.equal(t.length, 1);
  assert.equal(t[0]!.severity, 'MEDIUM');
});

test('credit extension: over the limit is HIGH, no limit and an old overdue bill are named, an invoice three times the usual is flagged, no credit given means nothing', () => {
  const c = (over: object) => ({ customerId: 'c1', label: 'Ramesh', creditLimit: 10_000, outstanding: 4000, oldestOverdueDays: 10, ...over });
  const credit = (i: number, amt: number): InvoiceRow => inv(i, { customerId: 'c1', creditAmount: amt, total: amt });
  assert.equal(creditExtension([c({})], [credit(1, 1000)]).length, 0, 'within the limit and recent: nothing');
  const over = creditExtension([c({ outstanding: 12_000 })], [credit(1, 1000)]);
  assert.deepEqual(
    over.map((x) => [x.rule, x.severity]),
    [['CREDIT_OVER_LIMIT', 'HIGH']],
  );
  assert.match(over[0]!.title, /Ramesh: owes 12000 against a limit of 10000/);
  assert.equal(over[0]!.kind, 'CREDIT_EXTENSION');
  assert.match(creditExtension([c({ creditLimit: 0, outstanding: 500 })], [credit(1, 500)])[0]!.title, /no credit limit set/);
  assert.equal(creditExtension([c({ oldestOverdueDays: 120 })], [credit(1, 500)])[0]!.rule, 'CREDIT_OVERDUE');
  const spike = creditExtension([c({})], [credit(1, 500), credit(2, 600), credit(3, 550), credit(4, 2400)]);
  assert.equal(spike.length, 1);
  assert.equal(spike[0]!.rule, 'CREDIT_UNUSUAL');
  assert.equal(
    creditExtension([c({ outstanding: 99_999 })], []).length,
    0,
    'no credit given recently: a high balance is a collections matter, not a credit extension',
  );
  assert.equal(creditExtension([c({ outstanding: 99_999 })], [inv(1, { customerId: 'c1', creditAmount: 0 })]).length, 0);
});

test('a finding names the person and never shows an internal user id', async () => {
  const { nm } = await import('../../modules/ai/src/domain/transactions.ts');
  assert.equal(nm('Asha Owner', 'bb275962-6f8a-4f2f-bef7-6a72fea441c5'), 'Asha Owner');
  assert.equal(nm(null, 'bb275962-6f8a-4f2f-bef7-6a72fea441c5'), 'a staff member');
});
