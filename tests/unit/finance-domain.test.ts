import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import {
  assertBalanced,
  buildBalanceSheet,
  buildProfitLoss,
  buildTrialBalance,
  csvCell,
  defaultGroupFor,
  parseVoucher,
  toCsv,
} from '../../modules/finance/src/domain/finance.ts';
import {
  AUTO_ACCEPT_MIN,
  buildForecast,
  buildGenericCsv,
  buildTallyXml,
  buildVariance,
  buildWorkingCapital,
  duplicateKey,
  fyMonths,
  lineKeys,
  matchLines,
  nextOccurrence,
  parseCsvText,
  parseExpense,
  parseExport,
  parseStatement,
} from '../../modules/finance/src/domain/finance-b.ts';

// Pure M10 rules: no database. The same rules are exercised against PostgreSQL in tests/integration/m10-finance*.test.ts.
const A = '01930000-0000-7000-8000-0000000000a1';
const B = '01930000-0000-7000-8000-0000000000a2';

test('accounts of the default chart find their group by code range; other codes find none', () => {
  assert.equal(defaultGroupFor('1010')?.section, 'CASH_BANK');
  assert.equal(defaultGroupFor('1200')?.section, 'INVENTORY');
  assert.equal(defaultGroupFor('2100')?.section, 'PAYABLES');
  assert.equal(defaultGroupFor('5050')?.section, 'OPERATING_EXPENSES');
  assert.equal(defaultGroupFor('4900')?.section, 'OTHER_INCOME');
  assert.equal(defaultGroupFor('X-12'), null);
});

test('a voucher is parsed into the lines of its journal; an unbalanced one is refused with the figures', () => {
  const pay = parseVoucher('PAYMENT', {
    narration: 'Shop rent',
    paidFromAccountId: A,
    items: [
      { accountId: B, amount: '800' },
      { accountId: B, amount: '200.50' },
    ],
  });
  assert.deepEqual(
    pay.lines.map((l) => [l.debit, l.credit]),
    [
      ['800.00', '0.00'],
      ['200.50', '0.00'],
      ['0.00', '1000.50'],
    ],
  );
  assert.doesNotThrow(() => assertBalanced(pay.lines));
  const bad = parseVoucher('JOURNAL', {
    narration: 'x1y',
    lines: [
      { accountId: A, debit: '100' },
      { accountId: B, credit: '90' },
    ],
  });
  assert.throws(
    () => assertBalanced(bad.lines),
    (e: unknown) => e instanceof DomainError && e.code === 'JOURNAL_UNBALANCED' && /difference 10.00/.test(e.message),
  );
  assert.throws(
    () =>
      parseVoucher('JOURNAL', {
        narration: 'both sides',
        lines: [
          { accountId: A, debit: '1', credit: '1' },
          { accountId: B, credit: '1' },
        ],
      }),
    /either a debit or a credit/,
  );
  assert.throws(() => parseVoucher('CONTRA', { narration: 'same', fromAccountId: A, toAccountId: A, amount: '5' }), /different account/);
  assert.throws(
    () => parseVoucher('PAYMENT', { narration: 'extra field', paidFromAccountId: A, items: [{ accountId: B, amount: '1' }], rogue: 1 }),
    /not an accepted field/,
  );
});

test('reports: a trial balance balances, the profit and loss nets sales against cost and expense, and assets equal liabilities plus equity', () => {
  const row = (code: string, type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE', section: any, opening: string, debit: string, credit: string) => ({
    accountId: code,
    code,
    name: code,
    type,
    groupId: null,
    groupName: null,
    section,
    opening,
    debit,
    credit,
  });
  const rows = [
    row('1010', 'ASSET', 'CASH_BANK', '0', '13000', '500'),
    row('1200', 'ASSET', 'INVENTORY', '0', '0', '1800'),
    row('3010', 'EQUITY', 'EQUITY', '0', '0', '10000'),
    row('4010', 'INCOME', 'SALES', '0', '0', '3000'),
    row('5010', 'EXPENSE', 'COST_OF_SALES', '0', '1800', '0'),
    row('6010', 'EXPENSE', 'OPERATING_EXPENSES', '0', '500', '0'),
  ];
  // the set above balances (debits 15300 = credits 15300); take 100 off one debit and the builder says so
  assert.equal(buildTrialBalance(rows, false).balanced, true);
  assert.equal(
    buildTrialBalance(
      rows.map((r) => (r.code === '6010' ? { ...r, debit: '400' } : r)),
      false,
    ).balanced,
    false,
  );
  const pl = buildProfitLoss(rows);
  assert.deepEqual([pl.netSales, pl.costOfSales, pl.grossProfit, pl.operatingExpenses, pl.netProfit], ['3000.00', '1800.00', '1200.00', '500.00', '700.00']);
  const bs = buildBalanceSheet(
    [
      { accountId: 'c', code: '1010', name: 'Cash', type: 'ASSET', section: 'CASH_BANK', net: '12500.0000' },
      { accountId: 'i', code: '1200', name: 'Stock', type: 'ASSET', section: 'INVENTORY', net: '-1800.0000' },
      { accountId: 'e', code: '3010', name: 'Capital', type: 'EQUITY', section: 'EQUITY', net: '-10000.0000' },
    ],
    { current: '700.0000', earlier: '0.0000' },
  );
  assert.equal(bs.totalAssets, '10700.00');
  assert.equal(bs.balanced, true);
});

test('a CSV cell that starts like a formula is neutralised, plain numbers are left alone', () => {
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('-12.50'), '-12.50');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(toCsv(['a'], [['@x']]), "a\r\n'@x\r\n");
});

test('bank statement CSV: quoted cells, DD/MM/YYYY dates, thousands separators, signed or split amounts, bad rows reported with their row number', () => {
  const csv =
    'Date,Narration,Chq No,Withdrawal,Deposit,Balance\r\n05/11/2026,"UPI, rent",1234,"1,200.00",,48800.00\r\n06-11-2026,Cash deposit,,,5000,53800\r\nxx,bad,,,10,\r\n';
  const r = parseStatement(csv, {
    date: 'Date',
    narration: 'Narration',
    reference: 'Chq No',
    withdrawal: 'Withdrawal',
    deposit: 'Deposit',
    balance: 'Balance',
  });
  assert.equal(r.lines.length, 2);
  assert.deepEqual(r.lines[0], {
    lineNo: 1,
    date: '2026-11-05',
    narration: 'UPI, rent',
    reference: '1234',
    withdrawal: '1200.00',
    deposit: '0.00',
    balance: '48800.00',
  });
  assert.equal(r.lines[1]!.deposit, '5000.00');
  assert.deepEqual(r.errors, [{ row: 4, message: 'the date is not DD/MM/YYYY or YYYY-MM-DD' }]);
  const signed = parseStatement('Date,Particulars,Amount\n2026-11-01,Interest,-45.5\n2026-11-02,NEFT in,900', {
    date: 'Date',
    narration: 'Particulars',
    amount: 'Amount',
  });
  assert.deepEqual([signed.lines[0]!.withdrawal, signed.lines[1]!.deposit], ['45.50', '900.00']);
  assert.match(parseStatement('A,B\n1,2', { date: 'Date', amount: 'B' }).errors[0]!.message, /column "Date"/);
  assert.deepEqual(parseCsvText('a,"b\nc",d\n'), [['a', 'b\nc', 'd']]);
});

test('identical lines of one file keep their order in the key, so two equal withdrawals are two lines but a re-import is the same lines', () => {
  const l = (n: number) => ({ lineNo: n, date: '2026-11-05', narration: 'ATM', reference: null, withdrawal: '100.00', deposit: '0.00', balance: null });
  const keys = lineKeys([l(1), l(2)]);
  assert.notEqual(keys[0], keys[1]);
  assert.deepEqual(lineKeys([l(1), l(2)]), keys);
});

test('matching follows S03 section 3: reference first, then amount and date; a fuzzy narration is only a suggestion; a tie is never accepted by itself', () => {
  const entry = (id: string, date: string, dir: 'IN' | 'OUT', amount: string, narration: string, voucherNo: string | null = null) => ({
    journalLineId: id,
    date,
    direction: dir,
    amount,
    narration,
    voucherNo,
  });
  const bank = (id: string, date: string, dir: 'IN' | 'OUT', amount: string, narration: string, reference: string | null = null) => ({
    id,
    date,
    direction: dir,
    amount,
    narration,
    reference,
  });
  const entries = [
    entry('e1', '2026-11-05', 'OUT', '1200.00', 'Shop rent', 'PV-000001'),
    entry('e2', '2026-11-05', 'OUT', '1200.00', 'Electricity'),
    entry('e3', '2026-11-06', 'IN', '500.00', 'Scrap sale'),
    entry('e4', '2026-11-20', 'IN', '77.00', 'Payment from Ramesh Patil for urea'),
  ];
  const r = matchLines(
    [
      bank('b1', '2026-11-05', 'OUT', '1200.00', 'RTGS', 'PV-000001'),
      bank('b2', '2026-11-08', 'IN', '500.00', 'NEFT'),
      bank('b3', '2026-12-01', 'IN', '77.00', 'Ramesh Patil urea payment'),
      bank('b4', '2026-11-05', 'OUT', '999.00', 'nothing like it'),
    ],
    entries,
  );
  const by = Object.fromEntries(r.map((x) => [x.lineId, x]));
  assert.deepEqual([by.b1!.rule, by.b1!.entryId, by.b1!.auto], ['REFERENCE', 'e1', true]);
  assert.equal(by.b2!.rule, 'AMOUNT_DATE');
  assert.equal(by.b2!.confidence, 85, 'two days apart: not good enough to accept by itself');
  assert.equal(by.b2!.auto, false);
  assert.deepEqual([by.b3!.rule, by.b3!.auto], ['NARRATION', false]);
  assert.ok(by.b3!.confidence < AUTO_ACCEPT_MIN);
  assert.equal(by.b4, undefined, 'no entry with that amount: stays unmatched');
  // two equally close entries: suggested, not accepted
  const tie = matchLines(
    [bank('t', '2026-11-05', 'OUT', '50.00', 'x')],
    [entry('a', '2026-11-05', 'OUT', '50.00', 'one'), entry('b', '2026-11-05', 'OUT', '50.00', 'two')],
  );
  assert.equal(tie[0]!.auto, false);
});

test('Tally XML and generic CSV: debits are negative deemed-positive entries, text is escaped, replaying gives the same bytes', () => {
  const v = [
    {
      date: '2026-11-05',
      number: 'PV-000001',
      type: 'Payment',
      narration: 'Rent & <deposit>',
      entries: [
        { ledger: 'Rent', debit: '800.00', credit: '0.00' },
        { ledger: 'Cash "A"', debit: '0.00', credit: '800.00' },
      ],
    },
  ];
  const xml = buildTallyXml('Demo & Co', v);
  assert.match(xml, /<SVCURRENTCOMPANY>Demo &amp; Co<\/SVCURRENTCOMPANY>/);
  assert.match(xml, /<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-800.00<\/AMOUNT>/);
  assert.match(xml, /<NARRATION>Rent &amp; &lt;deposit&gt;<\/NARRATION>/);
  assert.match(xml, /Cash &quot;A&quot;/);
  assert.equal(buildTallyXml('Demo & Co', v), xml);
  const g = buildGenericCsv(v);
  assert.equal(g.rows.length, 2);
  assert.equal(g.head[0], 'Date');
});

test('financial year months run April to March; a recurring day moves to the next month when it has passed', () => {
  const m = fyMonths('2026-27');
  assert.deepEqual([m[0], m[8], m[11]], ['2026-04-01', '2026-12-01', '2027-03-01']);
  assert.equal(nextOccurrence('2026-11-09', 5), '2026-12-05');
  assert.equal(nextOccurrence('2026-11-09', 25), '2026-11-25');
  assert.equal(nextOccurrence('2026-12-30', 3), '2027-01-03');
});

test('an expense carries its tax only when claimable, and a repeated payee, amount, date and document is the same key', () => {
  assert.throws(() => parseExpense({ accountId: A, payee: 'Landlord', amount: '1000', inputTaxEligible: true }), /enter the tax amount/);
  const e = parseExpense({ accountId: A, payee: '  Shop   Owner ', amount: '1000', taxAmount: '180', inputTaxEligible: true });
  assert.equal(e.inputTaxEligible, true);
  const k1 = duplicateKey({ payee: 'Shop  Owner', amount: '1000', expenseDate: '2026-11-05', documentNo: 'B-1' });
  const k2 = duplicateKey({ payee: 'shop owner', amount: '1000.00', expenseDate: '2026-11-05', documentNo: 'b-1' });
  assert.equal(k1, k2);
});

test('budget variance is favourable when income beats the budget and expense stays under it; working capital ratios and the forecast arithmetic are exact', () => {
  const v = buildVariance([
    { accountId: '1', code: '4010', name: 'Sales', type: 'INCOME', budget: '1000.00', actual: '1250.00' },
    { accountId: '2', code: '6010', name: 'Rent', type: 'EXPENSE', budget: '500.00', actual: '600.00' },
  ]);
  assert.deepEqual([v[0]!.variance, v[0]!.variancePct, v[1]!.variance, v[1]!.variancePct], ['250.00', '25.0', '-100.00', '-20.0']);
  const wc = buildWorkingCapital({
    cash: '1000',
    receivables: '4000',
    inventory: '5000',
    otherCurrent: '0',
    payables: '2000',
    otherCurrentLiabilities: '500',
    sales: '9000',
    costOfSales: '6000',
    periodDays: 90,
  });
  assert.deepEqual(
    [wc.currentAssets, wc.currentLiabilities, wc.workingCapital, wc.currentRatio, wc.quickRatio],
    ['10000.00', '2500.00', '7500.00', '4.00', '2.00'],
  );
  assert.deepEqual([wc.receivableDays, wc.inventoryDays, wc.payableDays, wc.cashConversionDays], ['40.0', '75.0', '30.0', '85.0']);
  assert.equal(
    buildWorkingCapital({
      cash: '0',
      receivables: '0',
      inventory: '0',
      otherCurrent: '0',
      payables: '0',
      otherCurrentLiabilities: '0',
      sales: '0',
      costOfSales: '0',
      periodDays: 90,
    }).currentRatio,
    null,
  );
  const f = buildForecast({ openingCash: '10000', receivablesDue: '4000', billsDue: '2500', recurringExpenses: '1500', days: 90 });
  assert.equal(f.closing, '10000.00');
  assert.ok(
    f.lines.every((l) => l.source && l.assumption),
    'every line says where it comes from and what it assumes',
  );
});

test('an export cannot end in the future, and cannot start after it ends', () => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(parseExport({ format: 'GENERIC', from: '2026-04-01', to: day(0) }), { format: 'GENERIC', from: '2026-04-01', to: day(0) });
  assert.throws(() => parseExport({ format: 'GENERIC', from: '2026-04-01', to: day(30) }), DomainError);
  assert.throws(() => parseExport({ format: 'TALLY', from: day(0), to: '2026-04-01' }), DomainError);
});
