import assert from 'node:assert/strict';
import test from 'node:test';
import { dec } from '#kernel';
import { checkFormula, checkStructure, computeMonthly, evaluate, FormulaError, formulaRefs, parseFormula } from '../../modules/hr/src/domain/formula.ts';
import type { StructureLine } from '../../modules/hr/src/domain/formula.ts';
import { classifyDay, distanceMeters, eachDay, leaveDays, periodRange, rangesOverlap, weekdayOf } from '../../modules/hr/src/domain/hr.ts';

const ev = (src: string, vars: Record<string, string> = {}): string => {
  const v = evaluate(parseFormula(src), new Map(Object.entries(vars).map(([k, x]) => [k, dec(x)])));
  return (Number(v) / 1e9).toString();
};

test('formula: arithmetic, precedence, brackets, unary minus and the four functions', () => {
  assert.equal(ev('2 + 3 * 4'), '14');
  assert.equal(ev('(2 + 3) * 4'), '20');
  assert.equal(ev('-5 + 10'), '5');
  assert.equal(ev('BASIC * 40 / 100', { BASIC: '25000' }), '10000');
  assert.equal(ev('MIN(BASIC, 15000)', { BASIC: '25000' }), '15000');
  assert.equal(ev('MAX(1, 2, 3)'), '3');
  assert.equal(ev('ABS(-7.5)'), '7.5');
  assert.equal(ev('ROUND(10 / 3, 2)'), '3.33');
  assert.equal(ev('ROUND(2.5, 0)'), '3', 'half away from zero');
});

test('formula: exact decimals, no float drift', () => {
  assert.equal(ev('0.1 + 0.2'), '0.3');
  assert.equal(ev('1000.10 * 3'), '3000.3');
});

test('formula: code is never executed - anything outside the language is a parse error', () => {
  for (const bad of [
    'process.exit(1)',
    'constructor',
    'BASIC; 1',
    '1 + ',
    '(1',
    '1 2',
    'eval(1)',
    'a + 1',
    '`x`',
    'BASIC ** 2',
    '1 / (',
    'FOO(1)',
    'MIN(1)',
    'ROUND(1)',
    '',
  ]) {
    assert.throws(() => parseFormula(bad), FormulaError, `${bad} must be refused`);
  }
  assert.throws(() => parseFormula('1' + ' + 1'.repeat(200)), FormulaError, 'overlong formula is refused');
  assert.throws(() => parseFormula('('.repeat(40) + '1' + ')'.repeat(40)), FormulaError, 'deep nesting is refused');
  assert.throws(() => ev('1 / 0'), FormulaError);
  assert.throws(() => ev('BASIC + 1'), FormulaError, 'unknown reference has no value');
});

test('formula: references and validation against the known components', () => {
  assert.deepEqual([...formulaRefs(parseFormula('BASIC * 0.4 + MIN(DA, HRA))'.replace(/\)$/, '')))].sort(), ['BASIC', 'DA', 'HRA']);
  assert.equal(checkFormula('BASIC * 2', new Set(['BASIC'])), null);
  assert.match(checkFormula('BONUS * 2', new Set(['BASIC']))!, /not a salary component/);
  assert.match(checkFormula('BASIC * 2', new Set(['BASIC']), 'BASIC')!, /itself/);
  assert.match(checkFormula('BASIC *', new Set(['BASIC']))!, /ends too early/);
});

const L = (code: string, kind: 'EARNING' | 'DEDUCTION', calcType: 'FIXED' | 'PERCENT' | 'FORMULA', value: string, sort = 0): StructureLine => ({
  code,
  name: code,
  kind,
  calcType,
  value,
  prorate: kind === 'EARNING',
  sort,
});

test('structure: fixed, percent and formula lines are computed in dependency order', () => {
  const lines = [
    L('NET_DED', 'DEDUCTION', 'FORMULA', 'ROUND(GROSS_PART * 12 / 100, 2)', 4),
    L('HRA', 'EARNING', 'PERCENT', '40 of BASIC', 2),
    L('BASIC', 'EARNING', 'FIXED', '25000', 1),
    L('GROSS_PART', 'EARNING', 'FORMULA', 'BASIC + HRA', 3),
  ];
  const m = computeMonthly(lines);
  const by = Object.fromEntries(m.map((x) => [x.code, x.amount]));
  assert.deepEqual(by, { BASIC: '25000.00', HRA: '10000.00', GROSS_PART: '35000.00', NET_DED: '4200.00' });
  assert.deepEqual(
    m.map((x) => x.code),
    ['BASIC', 'HRA', 'GROSS_PART', 'NET_DED'],
    'listed in the sort order given',
  );
});

test('structure: a circle, an unknown reference and a bad value are reported by code', () => {
  assert.match(checkStructure([L('A', 'EARNING', 'FORMULA', 'B + 1'), L('B', 'EARNING', 'FORMULA', 'A + 1')])[0]!.message, /circle/);
  assert.match(checkStructure([L('A', 'EARNING', 'FORMULA', 'ZZ + 1')])[0]!.message, /not a salary component/);
  assert.match(checkStructure([L('A', 'EARNING', 'FIXED', 'abc')])[0]!.message, /not an amount/);
  assert.match(checkStructure([L('A', 'EARNING', 'PERCENT', '40 BASIC')])[0]!.message, /40 of BASIC/);
  assert.throws(() => computeMonthly([L('A', 'EARNING', 'FORMULA', 'A + 1')]), FormulaError);
});

test('dates: periods, weekdays and leave days skip the weekly off', () => {
  assert.deepEqual(periodRange('2026-02'), { from: '2026-02-01', to: '2026-02-28', days: 28 });
  assert.equal(periodRange('2028-02').days, 29);
  assert.throws(() => periodRange('2026-13'), RangeError);
  assert.equal(weekdayOf('2026-11-08'), 'SUN');
  assert.equal(eachDay('2026-11-01', '2026-11-03').length, 3);
  // 2026-11-02 is a Monday; Mon..Sun is 7 days of which Sunday is off
  assert.equal(leaveDays('2026-11-02', '2026-11-08', false, ['SUN']), 6);
  assert.equal(leaveDays('2026-11-02', '2026-11-02', true, ['SUN']), 0.5);
  assert.equal(leaveDays('2026-11-08', '2026-11-08', true, ['SUN']), 0);
  assert.throws(() => leaveDays('2026-11-02', '2026-11-03', true, []), RangeError);
  assert.equal(rangesOverlap('2026-11-01', '2026-11-05', '2026-11-05', '2026-11-09'), true);
  assert.equal(rangesOverlap('2026-11-01', '2026-11-04', '2026-11-05', '2026-11-09'), false);
});

test('attendance: worked minutes classify the day by the two thresholds; distance is in metres', () => {
  assert.equal(classifyDay(30, 240, 60), 'ABSENT');
  assert.equal(classifyDay(120, 240, 60), 'HALF_DAY');
  assert.equal(classifyDay(480, 240, 60), 'PRESENT');
  assert.equal(distanceMeters(18.5204, 73.8567, 18.5204, 73.8567), 0);
  const d = distanceMeters(18.5204, 73.8567, 18.5214, 73.8567);
  assert.ok(d > 100 && d < 120, `about 111 m, got ${d}`);
});
