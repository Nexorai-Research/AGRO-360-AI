import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAdjustment, computeSlip, incentiveFor, paidDays, payrollJournal, slabRate } from '../../modules/hr/src/domain/payroll.ts';
import type { CommissionFact } from '../../modules/hr/src/domain/payroll.ts';
import type { StructureLine } from '../../modules/hr/src/domain/formula.ts';

// Pure payroll rules (M12, UC-217 / 219 / 221): paid days, proration, the advance recovery floor, the one journal and commission. No database.
const line = (
  code: string,
  kind: 'EARNING' | 'DEDUCTION',
  calcType: 'FIXED' | 'PERCENT' | 'FORMULA',
  value: string,
  sort: number,
  prorate = true,
): StructureLine => ({
  code,
  name: code,
  kind,
  calcType,
  value,
  prorate,
  sort,
});
const STRUCT: StructureLine[] = [
  line('BASIC', 'EARNING', 'FIXED', '20000', 1),
  line('HRA', 'EARNING', 'PERCENT', '40 of BASIC', 2),
  line('PF', 'DEDUCTION', 'FORMULA', 'BASIC * 12 / 100', 3, false),
];
const days = (m: Record<string, 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE'>): Map<string, 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE'> =>
  new Map(Object.entries(m));
// June 2026: 30 days, Sundays 7, 14, 21, 28
const JUNE = { period: '2026-06', weeklyOff: ['SUN'], joinDate: '2020-01-01', exitDate: null as string | null };
const everyWorkingDay = (status: 'PRESENT' | 'ABSENT'): Record<string, 'PRESENT' | 'ABSENT'> => {
  const out: Record<string, 'PRESENT' | 'ABSENT'> = {};
  for (let d = 1; d <= 30; d++) {
    const iso = `2026-06-${String(d).padStart(2, '0')}`;
    if (![7, 14, 21, 28].includes(d)) out[iso] = status;
  }
  return out;
};

test('paid days: weekly offs are paid, absent and half days are not, a working day with no record is listed and unpaid', () => {
  const full = paidDays({ ...JUNE, attendance: days(everyWorkingDay('PRESENT')), leaves: [] });
  assert.equal(full.paidDays, '30.00');
  assert.equal(full.workingDays, 26);
  const att = everyWorkingDay('PRESENT');
  att['2026-06-02'] = 'ABSENT';
  att['2026-06-03'] = 'ABSENT';
  delete (att as Record<string, string>)['2026-06-04'];
  const m = new Map(Object.entries(att)) as Map<string, 'PRESENT' | 'ABSENT'>;
  m.set('2026-06-05', 'ABSENT');
  const half = paidDays({ ...JUNE, attendance: new Map([...m, ['2026-06-08', 'HALF_DAY' as const]]), leaves: [] });
  assert.equal(half.paidDays, '25.50'); // 30 - 3 absent - 1 missing - 0.5 half day
  assert.deepEqual(half.missingDays, ['2026-06-04']);
});

test('paid days: leave pays unless it is the unpaid part, and a joiner or leaver is paid only for the days employed', () => {
  const att = days(everyWorkingDay('PRESENT'));
  const paidLeave = paidDays({ ...JUNE, attendance: new Map(), leaves: [{ from: '2026-06-01', to: '2026-06-30', half: false, unpaidDays: 0 }] });
  assert.equal(paidLeave.paidDays, '30.00');
  const unpaid = paidDays({ ...JUNE, attendance: att, leaves: [{ from: '2026-06-22', to: '2026-06-24', half: false, unpaidDays: 2 }] });
  assert.equal(unpaid.paidDays, '28.00');
  const joiner = paidDays({ ...JUNE, joinDate: '2026-06-16', attendance: att, leaves: [] });
  assert.equal(joiner.employedDays, 15);
  assert.equal(joiner.paidDays, '15.00');
  const leaver = paidDays({ ...JUNE, exitDate: '2026-06-10', attendance: att, leaves: [] });
  assert.equal(leaver.employedDays, 10);
  assert.equal(paidDays({ ...JUNE, joinDate: '2026-07-01', attendance: att, leaves: [] }).paidDays, '0.00');
});

test('slip: components prorate by paid days, a deduction can stay whole, the incentive is added and the net adds up', () => {
  const s = computeSlip({ period: '2026-06', lines: STRUCT, paidDays: '15.00', incentive: '500', advances: [], netPayFloor: '0' });
  assert.deepEqual(
    s.earnings.map((e) => `${e.code} ${e.amount}`),
    ['BASIC 10000.00', 'HRA 4000.00'],
  );
  assert.deepEqual(
    s.deductions.map((e) => `${e.code} ${e.amount}`),
    ['PF 2400.00'],
  ); // PF is not prorated
  assert.equal(s.gross, '14500.00');
  assert.equal(s.net, '12100.00');
  const whole = computeSlip({ period: '2026-06', lines: STRUCT, paidDays: '30.00', incentive: '0', advances: [], netPayFloor: '0' });
  assert.equal(whole.gross, '28000.00');
  assert.equal(whole.net, '25600.00');
});

test('advances: the instalment is recovered, limited by what is left and never takes net pay below the floor; the rest is deferred with a warning', () => {
  const base = { period: '2026-06', lines: STRUCT, paidDays: '30.00', incentive: '0', netPayFloor: '0' };
  const normal = computeSlip({ ...base, advances: [{ advanceId: 'a1', advanceNo: 'ADV-1', due: '3000', outstanding: '10000' }] });
  assert.equal(normal.advanceRecovery, '3000.00');
  assert.equal(normal.net, '22600.00');
  const last = computeSlip({ ...base, advances: [{ advanceId: 'a1', advanceNo: 'ADV-1', due: '3000', outstanding: '1200' }] });
  assert.equal(last.advanceRecovery, '1200.00');
  const floor = computeSlip({ ...base, netPayFloor: '24000', advances: [{ advanceId: 'a1', advanceNo: 'ADV-1', due: '3000', outstanding: '10000' }] });
  assert.equal(floor.advanceRecovery, '1600.00'); // 25600 - 24000
  assert.equal(floor.net, '24000.00');
  assert.equal(floor.deferredAdvance, '1400.00');
  assert.ok(floor.warnings.some((w) => w.code === 'ADVANCE_DEFERRED'));
  const two = computeSlip({
    ...base,
    netPayFloor: '24000',
    advances: [
      { advanceId: 'a1', advanceNo: 'ADV-1', due: '1000', outstanding: '5000' },
      { advanceId: 'a2', advanceNo: 'ADV-2', due: '1000', outstanding: '5000' },
    ],
  });
  assert.deepEqual(
    two.advances.map((x) => x.amount),
    ['1000.00', '600.00'],
  );
  const neg = computeSlip({ ...base, lines: [line('BASIC', 'EARNING', 'FIXED', '1000', 1), line('FINE', 'DEDUCTION', 'FIXED', '5000', 2)], advances: [] });
  assert.ok(neg.warnings.some((w) => w.code === 'NEGATIVE_NET'));
  assert.equal(neg.net, '-4000.00');
});

test('the journal balances for every branch, including a positive and a negative adjustment', () => {
  const slips = [
    { branchId: 'b1', gross: '28000.00', totalDeductions: '3360.00', advanceRecovery: '3000.00', adjustment: '0.00', net: '21640.00' },
    { branchId: 'b1', gross: '10000.00', totalDeductions: '0.00', advanceRecovery: '0.00', adjustment: '500.00', net: '10500.00' },
    { branchId: 'b2', gross: '12000.00', totalDeductions: '1000.00', advanceRecovery: '0.00', adjustment: '-200.00', net: '10800.00' },
  ];
  const lines = payrollJournal(slips);
  for (const b of ['b1', 'b2']) {
    const mine = lines.filter((l) => l.branchId === b);
    const dr = mine.reduce((s, l) => s + Number(l.debit ?? 0), 0);
    const cr = mine.reduce((s, l) => s + Number(l.credit ?? 0), 0);
    assert.equal(dr.toFixed(2), cr.toFixed(2), b);
  }
  assert.equal(lines.find((l) => l.branchId === 'b1' && l.account === 'EXPENSE')?.debit, '38500.00');
  assert.equal(lines.find((l) => l.branchId === 'b2' && l.account === 'DEDUCTIONS')?.credit, '1200.00');
  assert.equal(applyAdjustment({ gross: '1000', totalDeductions: '100', advanceRecovery: '50' }, '-25').net, '825.00');
});

test('incentive: sales less returns of the period times the rate, a slab by the net base, collections separately, never below zero', () => {
  const f = (kind: CommissionFact['kind'], amount: string, docNo: string, categoryId: string | null = null): CommissionFact => ({
    employeeId: 'e1',
    kind,
    amount,
    date: '2026-06-10',
    docNo,
    categoryId,
  });
  const facts = [
    f('SALE', '100000', 'INV-1', 'seed'),
    f('SALE', '50000', 'INV-2', 'pest'),
    f('RETURN', '10000', 'CN-1', 'seed'),
    f('COLLECTION', '70000', 'RCT-1'),
  ];
  const all = incentiveFor({ basis: 'SALES', categoryId: null, ratePct: '2', slabs: [] }, facts);
  assert.equal(all.netBase, '140000.00');
  assert.equal(all.amount, '2800.00');
  assert.deepEqual(all.detail.map((d) => d.docNo).sort(), ['CN-1', 'INV-1', 'INV-2']);
  const cat = incentiveFor({ basis: 'SALES', categoryId: 'seed', ratePct: '5', slabs: [] }, facts);
  assert.equal(cat.netBase, '90000.00');
  assert.equal(cat.amount, '4500.00');
  const slabs = [
    { from: '0', to: '100000', ratePct: '1' },
    { from: '100000', to: null, ratePct: '3' },
  ];
  assert.equal(slabRate(slabs, '99999.99'), '1');
  assert.equal(slabRate(slabs, '100000'), '3');
  assert.equal(incentiveFor({ basis: 'SALES', categoryId: null, ratePct: null, slabs }, facts).amount, '4200.00');
  assert.equal(incentiveFor({ basis: 'COLLECTION', categoryId: null, ratePct: '1.5', slabs: [] }, facts).amount, '1050.00');
  assert.equal(incentiveFor({ basis: 'SALES', categoryId: null, ratePct: '2', slabs: [] }, [f('RETURN', '500', 'CN-9')]).amount, '0.00');
});
