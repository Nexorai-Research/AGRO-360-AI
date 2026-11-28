import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payrollOutflow } from '../../modules/ai/src/domain/cash-plus.ts';

// Regression for the cash-outlook integration test that failed on some days of the month. The rule itself is unchanged: the expected salary is paid on the LAST day of the expected month.
// With a fixed "today" (no clock), this shows why a fixture whose latest run is "20 days ago" fails from the 21st onwards, and why "last month's run" always lands inside 30 days.
const latest = { period: '', status: 'PAID', employees: 5, netTotal: 123456 };
const daysTo = (today: string, expectedPeriod: string) => payrollOutflow({ latest: { ...latest, period: 'x' }, expectedPeriod }, today).outflow!.inDays;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const ym = (d: Date) => iso(d).slice(0, 7);

test('the failing day: on 2026-11-27 a run of this month makes the next payment due on 2026-12-31, 34 days away, outside the 30-day horizon', () => {
  assert.equal(daysTo('2026-11-27', '2026-12'), 34);
});

test('a run of LAST month makes the payment due at the end of THIS month: within 30 days on every day of a year (fixed dates, no clock)', () => {
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 86_400_000) {
    const d = new Date(t);
    const n = daysTo(iso(d), ym(d));
    assert.ok(n >= 0 && n <= 30, `${iso(d)}: ${n} days`);
  }
});

test('the old fixture ("20 days ago") was inside the horizon only up to the 20th', () => {
  const out: string[] = [];
  for (let day = 1; day <= 30; day++) {
    const today = new Date(Date.UTC(2026, 10, day)); // November 2026
    const run = new Date(today.getTime() - 20 * 86_400_000);
    // the service's rule (modules/hr/src/application/ai-feeds.ts): the month after the latest run, never before the current month
    const next = (p: string) => {
      const [y, m] = p.split('-').map(Number) as [number, number];
      return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    };
    let expected = next(ym(run));
    if (expected < ym(today)) expected = ym(today);
    if (daysTo(iso(today), expected) > 30) out.push(iso(today).slice(8));
  }
  assert.deepEqual(out, ['21', '22', '23', '24', '25', '26', '27', '28', '29', '30']);
});
