import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toFixed } from '#kernel';
import { afterQuietHours, interestFromBalanceDays, overdueBalanceDays, promiseState, renderReminder } from '#credit';

// M09 collections: the pure rules (interest, promise state, quiet hours, reminder text). No database.

test('interest: charged after the due date plus grace, on the balance at the start of the day, exactly', () => {
  const item = { amount: '2360', dueDate: '2026-07-15', entries: [{ date: '2026-07-20', amount: '360' }] };
  const r = overdueBalanceDays(item, '2026-07-01', '2026-07-31', 0);
  // 16 overdue days (16th..31st): the 20th still counts the full balance, the payment stops interest from the 21st
  assert.equal(r.days, 16);
  assert.equal(toFixed(r.balanceDays, 4), '33800.0000');
  assert.equal(toFixed(interestFromBalanceDays(r.balanceDays, '12'), 2), '11.11');
  // five grace days move the first charged day to the 21st
  const g = overdueBalanceDays(item, '2026-07-01', '2026-07-31', 5);
  assert.equal(g.days, 11);
  assert.equal(toFixed(g.balanceDays, 4), '22000.0000');
  // nothing is charged for days before the period, nor after it
  assert.equal(overdueBalanceDays(item, '2026-08-01', '2026-08-31', 0).days, 31);
  assert.equal(overdueBalanceDays(item, '2026-06-01', '2026-07-15', 0).days, 0);
  // an allocation taken back (negative entry) raises the balance again from the next day
  const back = {
    amount: '1000',
    dueDate: '2026-07-01',
    entries: [
      { date: '2026-07-05', amount: '1000' },
      { date: '2026-07-10', amount: '-400' },
    ],
  };
  const b = overdueBalanceDays(back, '2026-07-01', '2026-07-12', 0);
  assert.equal(b.days, 6, 'July 2-5 on the full 1000, July 6-10 fully paid (not charged), July 11-12 on the 400 that came back');
  assert.equal(toFixed(b.balanceDays, 4), '4800.0000');
  // a fully paid item charges nothing
  assert.deepEqual(
    overdueBalanceDays({ amount: '100', dueDate: '2026-07-01', entries: [{ date: '2026-07-02', amount: '100' }] }, '2026-07-03', '2026-07-31', 0),
    { days: 0, balanceDays: 0n },
  );
});

test('interest rounding: half a paisa goes up, once per customer line, never per day', () => {
  // 1000.00 x 10 % for 1 day = 0.27397... ; 365 days of 1000 at 10 % = exactly 100.00
  const day = overdueBalanceDays({ amount: '1000', dueDate: '2026-01-01', entries: [] }, '2026-01-02', '2026-01-02', 0);
  assert.equal(toFixed(interestFromBalanceDays(day.balanceDays, '10'), 4), '0.2740');
  const year = overdueBalanceDays({ amount: '1000', dueDate: '2026-01-01', entries: [] }, '2026-01-02', '2027-01-01', 0);
  assert.equal(year.days, 365);
  assert.equal(toFixed(interestFromBalanceDays(year.balanceDays, '10'), 2), '100.00');
  assert.equal(toFixed(interestFromBalanceDays(1005n * 10n ** 9n, '0.0001'), 4), '0.0000');
});

test('promise to pay: kept at once, pending until the date has passed, then partly kept or broken', () => {
  assert.equal(promiseState('1000', '1000', '2026-09-10', '2026-09-05'), 'KEPT');
  assert.equal(promiseState('1000', '1200', '2026-09-10', '2026-09-20'), 'KEPT');
  assert.equal(promiseState('1000', '400', '2026-09-10', '2026-09-10'), 'PENDING', 'the promised day itself is still open');
  assert.equal(promiseState('1000', '0', '2026-09-10', '2026-09-10'), 'PENDING');
  assert.equal(promiseState('1000', '400', '2026-09-10', '2026-09-11'), 'PARTIAL');
  assert.equal(promiseState('1000', '0', '2026-09-10', '2026-09-11'), 'BROKEN', 'flagged the next day');
  assert.equal(promiseState('1000.00', '999.9999', '2026-09-10', '2026-09-11'), 'PARTIAL');
});

test('quiet hours: nothing between 9 PM and 8 AM India time; the message waits for 8 AM', () => {
  const at = (iso: string) => afterQuietHours(new Date(iso)).toISOString();
  assert.equal(at('2026-07-12T06:00:00Z'), '2026-07-12T06:00:00.000Z', '11:30 IST is fine');
  assert.equal(at('2026-07-12T02:30:00Z'), '2026-07-12T02:30:00.000Z', '08:00 IST sharp is allowed');
  assert.equal(at('2026-07-12T02:29:00Z'), '2026-07-12T02:30:00.000Z', '07:59 IST waits for 08:00');
  assert.equal(at('2026-07-12T15:29:00Z'), '2026-07-12T15:29:00.000Z', '20:59 IST is allowed');
  assert.equal(at('2026-07-12T15:30:00Z'), '2026-07-13T02:30:00.000Z', '21:00 IST waits for the next morning');
  assert.equal(at('2026-07-12T20:00:00Z'), '2026-07-13T02:30:00.000Z', 'just after midnight IST');
  assert.equal(at('2026-07-12T19:00:00Z'), '2026-07-13T02:30:00.000Z', '00:30 IST waits until 08:00 the same IST day');
});

test('reminder text: placeholders are filled; an unknown one stays visible', () => {
  const v = { name: 'Sita', amount: 'Rs. 2360.00', dueDate: '15-07-2026', invoice: 'INV/1' };
  assert.equal(renderReminder('Dear {name}, {amount} for {invoice} due {due_date}.', v), 'Dear Sita, Rs. 2360.00 for INV/1 due 15-07-2026.');
  assert.equal(renderReminder('Hi {nmae}', v), 'Hi {nmae}');
  assert.equal(renderReminder('{name} {name}', v), 'Sita Sita');
});
