import { test } from 'node:test';
import assert from 'node:assert/strict';

// The browser modules read `location` when they load; give them a stand-in so the pure helpers can be tested in Node.
(globalThis as { location?: unknown }).location = { origin: 'http://localhost', hash: '' };
// @ts-expect-error plain browser modules without types
const ui = (await import('../../apps/web/src/ui.js')) as {
  maskMobile: (v: string) => string;
  mobileProblem: (v: string, required?: boolean) => string | null;
  pageSlice: (items: number[], page: number, size: number) => { rows: number[]; page: number; pages: number; from: number; to: number; total: number };
  noFutureDate: (key: string) => boolean;
};
// @ts-expect-error plain browser modules without types
const lib = (await import('../../apps/web/src/customers-lib.js')) as {
  territoryOptions: (items: { id: string; name: string; status: string; customerCount?: number }[]) => { value: string; label: string }[];
  parsePlanLines: (t: string) => { description: string; qty: string; neededBy?: string }[];
  planLinesText: (l: { description: string; qty: string; neededBy?: string | null }[]) => string;
  addMonthsIso: (d: string, m: number) => string;
  splitInstallments: (total: string | number, count: number, first: string, every?: number) => { amount: string; promiseDate: string }[];
  shareOf: (outstanding: string | number, percent: number) => string;
};

test('mobile mask keeps what was typed (digits only, 10 of them) and drops a +91 or 0 only in front of a whole number', () => {
  assert.equal(ui.maskMobile('98 76-54abc3210999'), '9876543210');
  // a wrong number stays in the box, to be corrected; the message under it says what is wrong
  assert.equal(ui.maskMobile('12345'), '12345');
  assert.equal(ui.maskMobile('0123456789'), '0123456789');
  assert.equal(ui.maskMobile('+91'), '91');
  assert.equal(ui.maskMobile('+91 98765 43210'), '9876543210');
  assert.equal(ui.maskMobile('09876543210'), '9876543210');
  assert.equal(ui.maskMobile('9198765432'), '9198765432'); // a number that itself starts 91
  assert.equal(ui.maskMobile(''), '');
});

test('mobile problems are named: empty is fine unless required, wrong first digit, too short', () => {
  assert.equal(ui.mobileProblem('', false), null);
  assert.match(ui.mobileProblem('', true) ?? '', /10-digit/);
  assert.match(ui.mobileProblem('5123456789') ?? '', /starts with 6, 7, 8 or 9/);
  assert.match(ui.mobileProblem('98765') ?? '', /5 more digits/);
  assert.match(ui.mobileProblem('987654321') ?? '', /1 more digit needed/);
  assert.equal(ui.mobileProblem('9876543210'), null);
});

test('pageSlice: rows of a page, the numbers the pager prints, and a page number that is out of range is pulled back', () => {
  const items = Array.from({ length: 23 }, (_, i) => i + 1);
  const p0 = ui.pageSlice(items, 0, 10);
  assert.deepEqual([p0.from, p0.to, p0.total, p0.pages], [1, 10, 23, 3]);
  const p2 = ui.pageSlice(items, 2, 10);
  assert.deepEqual(p2.rows, [21, 22, 23]);
  assert.deepEqual([p2.from, p2.to], [21, 23]);
  assert.equal(ui.pageSlice(items, 9, 10).page, 2);
  assert.equal(ui.pageSlice(items, -3, 10).page, 0);
  const none = ui.pageSlice([], 0, 25);
  assert.deepEqual([none.from, none.to, none.pages], [0, 0, 1]);
});

test('date fields that describe the future are not locked; only events that already happened are', () => {
  for (const k of ['neededBy', 'promiseDate', 'expiresOn', 'followUpOn', 'chequeDate']) assert.equal(ui.noFutureDate(k), false, k);
  assert.equal(ui.noFutureDate('appliedOn'), true);
});

test('territory filter lists every territory (inactive ones marked, with counts) and the customers no territory covers', () => {
  const o = lib.territoryOptions([
    { id: 'b', name: 'Shirur', status: 'INACTIVE', customerCount: 2 },
    { id: 'a', name: 'Pandharpur', status: 'ACTIVE', customerCount: 7 },
    { id: 'c', name: 'QA-Haveli North', status: 'ACTIVE' },
  ]);
  assert.deepEqual(
    o.map((x) => x.label),
    ['Pandharpur · 7', 'QA-Haveli North', 'Shirur (inactive) · 2', 'No territory (village not assigned)'],
  );
  assert.equal(o.at(-1)?.value, 'none');
});

test('purchase plan lines: parsed one per line, and the errors name the line', () => {
  assert.deepEqual(lib.parsePlanLines('Urea | 10 | 2026-11-30\n\nDAP | 2.5'), [
    { description: 'Urea', qty: '10', neededBy: '2026-11-30' },
    { description: 'DAP', qty: '2.5' },
  ]);
  assert.throws(() => lib.parsePlanLines('Urea | 0'), /Line 1: the quantity/);
  assert.throws(() => lib.parsePlanLines('Urea | 5 | 30-11-2026'), /Line 1: the date/);
  assert.throws(() => lib.parsePlanLines('ok | 1\n | 2'), /Line 2: the item is missing/);
  assert.throws(() => lib.parsePlanLines('  \n'), /at least one item/);
  assert.equal(
    lib.planLinesText([
      { description: 'Urea', qty: '10', neededBy: '2026-11-30' },
      { description: 'DAP', qty: '2.5' },
    ]),
    'Urea | 10 | 2026-11-30\nDAP | 2.5',
  );
});

test('instalments: months keep the day where the month has it, the last instalment takes the rupees left over', () => {
  assert.equal(lib.addMonthsIso('2026-01-31', 1), '2026-02-28');
  assert.equal(lib.addMonthsIso('2026-11-15', 3), '2027-02-15');
  const s = lib.splitInstallments('1000.00', 3, '2026-12-01', 1);
  assert.deepEqual(s, [
    { amount: '333', promiseDate: '2026-12-01' },
    { amount: '333', promiseDate: '2027-01-01' },
    { amount: '334', promiseDate: '2027-02-01' },
  ]);
  assert.equal(
    s.reduce((t, x) => t + Number(x.amount), 0),
    1000,
  );
  assert.throws(() => lib.splitInstallments('100.50', 3, '2026-12-01'), /whole number/);
  assert.throws(() => lib.splitInstallments('2', 3, '2026-12-01'), /too small/);
  assert.throws(() => lib.splitInstallments('0', 3, '2026-12-01'), /amount/);
  assert.throws(() => lib.splitInstallments('100', 1, '2026-12-01'), /2 to 12/);
  assert.throws(() => lib.splitInstallments('100', 3, ''), /first instalment date/);
});

test('quick-fill shares of the outstanding amount', () => {
  assert.equal(lib.shareOf('1000', 25), '250');
  assert.equal(lib.shareOf('1000', 100), '1000');
  assert.equal(lib.shareOf('333.33', 50), '166');
  assert.equal(lib.shareOf('94.50', 100), '94', 'never more than is owed');
  assert.equal(lib.shareOf(0, 50), '');
});
