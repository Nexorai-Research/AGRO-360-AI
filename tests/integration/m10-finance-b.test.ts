import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import {
  FULL_ACCESS,
  accountBalance,
  acceptSuggestion,
  acknowledgeException,
  approveBudget,
  approveCount,
  approveExpense,
  autoMatch,
  budgetVariance,
  cancelVoucher,
  cashFlowActual,
  clearException,
  closeYear,
  consolidation,
  countFund,
  createAccount,
  createBankAccount,
  createBudget,
  createEntryFromLine,
  createExpense,
  createFund,
  createIntercompany,
  createTemplate,
  createVoucher,
  expenseReport,
  generateRecurring,
  importStatement,
  listAccounts,
  listExceptions,
  listLines,
  listMappings,
  lockPeriod,
  payExpense,
  pettyExpense,
  postJournal,
  profitLoss,
  raiseException,
  reconciliationStatement,
  rejectExpense,
  replenishFund,
  resolveException,
  reverseExpense,
  runExport,
  saveMappings,
  signReconciliation,
  submitBudget,
  deleteBudget,
  submitExpense,
  deleteExpense,
  trialBalance,
  balanceSheet,
  unmatch,
  updateFinanceSettings,
  workingCapital,
  yearEndView,
  listFunds,
  saveOpening,
} from '#finance';
import { listFinancialYears, listPeriods } from '#org';
import type { AccountView, FinanceAccess } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M10 slice B against a real PostgreSQL: expenses and their approval, recurring templates, petty cash, bank statements and reconciliation, budgets, the exception queue, year-end closing,
// the accounting export, cash flow, working capital, consolidation and inter-branch transactions - every figure checked against the books.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ACCESS: FinanceAccess = { scope: [], perms: ['finance.voucher.restricted'] };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const D = '2026-06-15';
const cipher = { encrypt: (b: Uint8Array) => Buffer.concat([Buffer.from('enc:'), Buffer.from(b)]) };
type W = World & { acct: Map<string, AccountView> };

async function world(code: string): Promise<W> {
  const w = await seedWorld(db, { code });
  await db.admin.query(`UPDATE finance.account SET is_control = true WHERE tenant_id = $1 AND code IN ('1100','1200','2010')`, [w.tenantId]);
  const list = await run(w, (tx) => listAccounts(tx));
  return Object.assign(w, { acct: new Map(list.map((a) => [a.code, a])) });
}
const id = (w: W, code: string): string => w.acct.get(code)!.id;
async function addAccount(w: W, code: string, name: string, type: string): Promise<string> {
  const a = await run(w, (tx) => createAccount(tx, { code, name, type }));
  w.acct.set(code, a);
  return a.id;
}
const bal = (w: W, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const settingsVersion = (w: W) => run(w, (tx) => tx.query(`SELECT coalesce(max(version), 1) AS v FROM finance.setting`)).then((r) => r.rows[0]!.v as number);
const setSettings = async (w: W, patch: Record<string, unknown>) => run(w, async (tx) => updateFinanceSettings(tx, patch, await settingsVersionTx(tx)));
const settingsVersionTx = async (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) =>
  ((await tx.query(`SELECT version FROM finance.setting`)).rows[0]?.version as number | undefined) ?? 1;
void settingsVersion;
const journalLines = (w: W, purpose: string, sourceId: string) =>
  run(w, (tx) =>
    tx.query(
      `SELECT a.code, jl.debit::text AS d, jl.credit::text AS c FROM finance.journal j JOIN finance.journal_line jl ON jl.tenant_id = j.tenant_id AND jl.journal_id = j.id
         JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id WHERE j.purpose = $1 AND j.source_id = $2 ORDER BY a.code`,
      [purpose, sourceId],
    ),
  ).then((r) => r.rows.map((x) => `${x.code}:${num(x.d) ? `Dr ${num(x.d)}` : `Cr ${num(x.c)}`}`));

test('expenses: category must be an expense account, duplicates need confirming, approval above the franchise amount by a different person, tax only when claimable (UC-185, 367)', async () => {
  const w = await world('b1');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const maker = w.ctx.actorId as string;
  const checker = uuidv7();
  await refused(
    run(w, (tx) => createExpense(tx, ACCESS, { expenseDate: D, accountId: id(w, '1010'), payee: 'Landlord', amount: '100' })),
    'VALIDATION_FAILED',
  );
  await setSettings(w, { attachmentRequiredAbove: '5000' });
  await refused(
    run(w, (tx) => createExpense(tx, ACCESS, { expenseDate: D, accountId: rent, payee: 'Landlord', amount: '6000' })),
    'VALIDATION_FAILED',
  );
  const e1 = await run(w, (tx) =>
    createExpense(tx, ACCESS, {
      expenseDate: D,
      accountId: rent,
      payee: 'Shop Landlord',
      amount: '1000',
      taxAmount: '180',
      inputTaxEligible: true,
      documentNo: 'R-1',
    }),
  );
  assert.match(e1.expenseNo, /^EX-\d{6}$/);
  const dup = await refused(
    run(w, (tx) =>
      createExpense(tx, ACCESS, {
        expenseDate: D,
        accountId: rent,
        payee: 'shop  landlord',
        amount: '1000',
        taxAmount: '180',
        inputTaxEligible: true,
        documentNo: 'r-1',
      }),
    ),
    'DUPLICATE_WARNING',
  );
  void dup;
  const e1b = await run(w, (tx) =>
    createExpense(tx, ACCESS, {
      expenseDate: D,
      accountId: rent,
      payee: 'shop  landlord',
      amount: '1000',
      taxAmount: '180',
      inputTaxEligible: true,
      documentNo: 'r-1',
      confirmDuplicate: true,
    }),
  );
  assert.ok(e1b.warnings?.length);
  await run(w, (tx) => rejectExpenseSafe(tx, e1b.id));
  // no approval amount: submitting approves by rule, paying posts Dr expense + Dr input tax, Cr bank
  const sub = await run(w, (tx) => submitExpense(tx, e1.id));
  assert.equal(sub.status, 'APPROVED');
  await refused(
    run(w, (tx) => payExpense(tx, ACCESS, e1.id, { paymentAccountId: rent })),
    'VALIDATION_FAILED',
  );
  const paid = await run(w, (tx) => payExpense(tx, ACCESS, e1.id, { paymentAccountId: id(w, '1020'), paidOn: D }));
  assert.equal(paid.status, 'PAID');
  assert.deepEqual(await journalLines(w, 'EXPENSE_PAYMENT', e1.id), ['1020:Cr 1180', '1300:Dr 180', '6010:Dr 1000']);
  // tax that is not claimable is part of the expense
  const e2 = await run(w, (tx) =>
    createExpense(tx, ACCESS, { expenseDate: D, accountId: rent, payee: 'Tea stall', amount: '100', taxAmount: '5', documentNo: 'T-1' }),
  );
  await run(w, (tx) => submitExpense(tx, e2.id));
  await run(w, (tx) => payExpense(tx, ACCESS, e2.id, { paymentAccountId: id(w, '1010'), paidOn: D }));
  assert.deepEqual(await journalLines(w, 'EXPENSE_PAYMENT', e2.id), ['1010:Cr 105', '6010:Dr 105']);
  // above the franchise amount: someone else approves
  await setSettings(w, { expenseApprovalAmount: '500' });
  const e3 = await run(w, (tx) => createExpense(tx, ACCESS, { expenseDate: D, accountId: rent, payee: 'Electrician', amount: '900', documentNo: 'E-1' }));
  assert.equal((await run(w, (tx) => submitExpense(tx, e3.id))).status, 'SUBMITTED');
  await refused(
    run(w, (tx) => approveExpense(tx, e3.id), maker),
    'SELF_APPROVAL_FORBIDDEN',
  );
  await refused(
    run(w, (tx) => payExpense(tx, ACCESS, e3.id, { paymentAccountId: id(w, '1010') })),
    'INVALID_TRANSITION',
  );
  assert.equal((await run(w, (tx) => approveExpense(tx, e3.id), checker)).approvedBy, checker);
  await assert.rejects(db.admin.query(`UPDATE finance.expense SET approved_by = created_by WHERE id = $1`, [e3.id]), /expense_checker_is_other/);
  const e4 = await run(w, (tx) => createExpense(tx, ACCESS, { expenseDate: D, accountId: rent, payee: 'Painter', amount: '800', documentNo: 'P-1' }));
  await run(w, (tx) => submitExpense(tx, e4.id));
  await refused(
    run(w, (tx) => rejectExpense(tx, e4.id, { note: '' }), checker),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w, (tx) => rejectExpense(tx, e4.id, { note: 'no bill attached' }), checker)).status, 'REJECTED');
  // reversal of a paid expense: linked mirror, once
  const rev = await run(w, (tx) => reverseExpense(tx, e2.id, { reason: 'paid twice by mistake', date: D }));
  assert.equal(rev.status, 'REVERSED');
  await refused(
    run(w, (tx) => reverseExpense(tx, e2.id, { reason: 'again and again' })),
    'ALREADY_REVERSED',
  );
  const rep = await run(w, (tx) => expenseReport(tx, FULL_ACCESS, { from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(rep.rows.find((r) => r.code === '6010')!.amount, '1000.00', 'only what reached the books, and not the reversed one');
  assert.equal(await bal(w, '6010'), 1000 + 0, 'books agree: rent 1000 (the reversed expense nets to zero)');
});
const rejectExpenseSafe = async (tx: Parameters<Parameters<typeof withTenant>[2]>[0], expenseId: string) => {
  await tx.query(`UPDATE finance.expense SET status = 'REJECTED' WHERE id = $1`, [expenseId]); // tidy the duplicate that was recorded on purpose
};

test('accrual basis: approval books Dr expense Cr 2600, payment clears 2600; recurring templates make one draft per month', async () => {
  const w = await world('b2');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  await setSettings(w, { expenseBasis: 'ACCRUAL' });
  const e = await run(w, (tx) => createExpense(tx, ACCESS, { expenseDate: D, accountId: rent, payee: 'Landlord', amount: '2000', documentNo: 'A-1' }));
  await run(w, (tx) => submitExpense(tx, e.id));
  assert.deepEqual(await journalLines(w, 'EXPENSE_ACCRUAL', e.id), ['2600:Cr 2000', '6010:Dr 2000']);
  assert.equal(await bal(w, '2600'), -2000);
  await run(w, (tx) => payExpense(tx, ACCESS, e.id, { paymentAccountId: id(w, '1020'), paidOn: D }));
  assert.equal(await bal(w, '2600'), 0, 'the accrual is cleared by the payment');
  assert.equal(await bal(w, '6010'), 2000, 'the expense is booked once');
  await run(w, (tx) => reverseExpense(tx, e.id, { reason: 'cancelled by the landlord', date: D }));
  assert.equal(await bal(w, '6010'), 0);
  assert.equal(await bal(w, '2600'), 0);
  // templates
  const t = await run(w, (tx) =>
    createTemplate(tx, ACCESS, { name: 'Shop rent', accountId: rent, payee: 'Landlord', amount: '7000', dayOfMonth: 5, startDate: '2026-04-01' }),
  );
  assert.equal(t.nextDate, '2026-04-05');
  const first = await run(w, (tx) => generateRecurring(tx, '2026-06-30'));
  assert.equal(first.created, 3, 'April, May and June');
  assert.equal((await run(w, (tx) => generateRecurring(tx, '2026-06-30'))).created, 0, 'a second run makes nothing');
  assert.equal((await run(w, (tx) => tx.query(`SELECT count(*)::int AS n FROM finance.expense WHERE template_id = $1`, [t.id]))).rows[0]!.n, 3);
  assert.equal(
    (await run(w, (tx) => tx.query(`SELECT to_char(next_date,'YYYY-MM-DD') AS d FROM finance.expense_template WHERE id = $1`, [t.id]))).rows[0]!.d,
    '2026-07-05',
  );
});

test('petty cash: float per branch, expenses blocked beyond the box, replenishment tops up, a count difference needs a second person (UC-198)', async () => {
  const w = await world('b3');
  const rent = await addAccount(w, '6030', 'Transport', 'EXPENSE');
  const checker = uuidv7();
  const f = await run(w, (tx) => createFund(tx, ACCESS, { branchId: w.branchId, floatAmount: '1000', custodian: 'Ravi' }));
  assert.match(f.ledgerCode, /^10[6-9]\d$/);
  await refused(
    run(w, (tx) => createFund(tx, ACCESS, { branchId: w.branchId, floatAmount: '500', custodian: 'Other' })),
    'DUPLICATE',
  );
  await refused(
    run(w, (tx) => pettyExpense(tx, ACCESS, f.id, { accountId: rent, amount: '10', narration: 'Auto fare', date: D })),
    'VALIDATION_FAILED',
  );
  const rep = await run(w, (tx) => replenishFund(tx, ACCESS, f.id, { fromAccountId: id(w, '1020'), date: D }));
  assert.equal(rep.total, '1000.0000');
  await run(w, (tx) => pettyExpense(tx, ACCESS, f.id, { accountId: rent, amount: '350', narration: 'Auto fare for delivery', date: D, slipRef: 'SLIP-9' }));
  await refused(
    run(w, (tx) => pettyExpense(tx, ACCESS, f.id, { accountId: rent, amount: '700', narration: 'Too much', date: D })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w, (tx) => listFunds(tx, ACCESS)))[0]!.balance, '650.00');
  assert.equal((await run(w, (tx) => listFunds(tx, ACCESS)))[0]!.toReplenish, '350.00');
  await run(w, (tx) => replenishFund(tx, ACCESS, f.id, { fromAccountId: id(w, '1020'), date: D }));
  assert.equal((await run(w, (tx) => listFunds(tx, ACCESS)))[0]!.balance, '1000.00', 'topped up to the float');
  await refused(
    run(w, (tx) => replenishFund(tx, ACCESS, f.id, { fromAccountId: id(w, '1020'), date: D })),
    'VALIDATION_FAILED',
  );
  // a count that agrees posts nothing; a shortage waits for another person and then goes to Cash short / over
  const ok = await run(w, (tx) => countFund(tx, ACCESS, f.id, { countedAmount: '1000', date: D }));
  assert.equal(ok.status, 'MATCHED');
  const short = await run(w, (tx) => countFund(tx, ACCESS, f.id, { countedAmount: '960', date: D, note: 'a slip is missing' }));
  assert.deepEqual([short.status, short.difference], ['PENDING_APPROVAL', '-40.0000']);
  assert.equal(await bal(w, '6910'), 0, 'nothing is posted before approval');
  await refused(
    run(w, (tx) => approveCount(tx, ACCESS, short.id)),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const done = await run(w, (tx) => approveCount(tx, ACCESS, short.id), checker);
  assert.equal(done.status, 'POSTED');
  assert.equal(await bal(w, '6910'), 40);
  assert.equal((await run(w, (tx) => listFunds(tx, ACCESS)))[0]!.balance, '960.00', 'the box now agrees with the cash counted');
});

test('bank reconciliation: import, automatic matching by reference and by amount and date, a suggestion that needs a person, charges and interest from the statement, duplicates, lock (UC-187, 358, 359)', async () => {
  const w = await world('b4');
  const stores = await addAccount(w, '6040', 'Utilities', 'EXPENSE');
  const bank = await run(w, (tx) =>
    createBankAccount(tx, ACCESS, cipher, { bankName: 'HDFC Bank', ifsc: 'HDFC0000123', holderName: 'Demo Agro', accountNumber: '50100234567890' }),
  );
  const mk = (kind: 'PAYMENT' | 'RECEIPT', date: string, narration: string, amount: string) =>
    run(w, (tx) =>
      createVoucher(tx, ACCESS, kind, {
        voucherDate: date,
        narration,
        ...(kind === 'PAYMENT' ? { paidFromAccountId: bank.accountId } : { receivedIntoAccountId: bank.accountId }),
        items: [{ accountId: kind === 'PAYMENT' ? stores : id(w, '4900'), amount }],
        postNow: true,
      }),
    );
  await mk('RECEIPT', '2026-06-01', 'Opening deposit', '10000');
  const rent = await mk('PAYMENT', '2026-06-15', 'Shop rent', '1200');
  await mk('RECEIPT', '2026-06-15', 'Scrap sale', '500');
  await mk('PAYMENT', '2026-06-17', 'Cheque stores purchase', '300');
  const csv =
    'Date,Narration,Reference,Withdrawal,Deposit,Balance\n' +
    '01/06/2026,Opening deposit,,,10000.00,10000.00\n' +
    `15/06/2026,RTGS rent,${rent.voucherNo},"1,200.00",,8800.00\n` +
    '16/06/2026,NEFT scrap,,,500.00,9300.00\n' +
    '20/06/2026,Interest credited,,,45.00,9345.00\n' +
    '21/06/2026,Bank charges,,10.00,,9335.00\n' +
    '22/06/2026,Cheque for stores,,300.00,,9035.00\n';
  const mapping = { date: 'Date', narration: 'Narration', reference: 'Reference', withdrawal: 'Withdrawal', deposit: 'Deposit', balance: 'Balance' };
  const imp = await run(w, (tx) => importStatement(tx, ACCESS, { bankAccountId: bank.id, fileName: 'june.csv', csv, mapping }));
  assert.deepEqual([imp.imported, imp.skippedDuplicates], [6, 0]);
  assert.equal(imp.autoMatched, 3, 'opening deposit and scrap by amount and date, rent by reference');
  assert.equal(imp.suggested, 1, 'the cheque is only a suggestion (narration)');
  assert.equal(imp.unmatched, 2, 'interest and charges exist only on the statement');
  await refused(
    run(w, (tx) => importStatement(tx, ACCESS, { bankAccountId: bank.id, fileName: 'june-again.csv', csv, mapping })),
    'DUPLICATE',
  );
  // a later file that overlaps: the lines already imported are skipped by their hash
  const csv2 = csv.replace('9035.00\n', '9035.00\n25/06/2026,NEFT in,,,100.00,9135.00\n');
  const imp2 = await run(w, (tx) => importStatement(tx, ACCESS, { bankAccountId: bank.id, fileName: 'june-more.csv', csv: csv2, mapping }));
  assert.deepEqual([imp2.imported, imp2.skippedDuplicates], [1, 6]);
  await refused(
    run(w, (tx) =>
      importStatement(tx, ACCESS, {
        bankAccountId: bank.id,
        fileName: 'bad.csv',
        csv: 'Date,Withdrawal,Deposit\nxx,1,\n',
        mapping: { date: 'Date', withdrawal: 'Withdrawal', deposit: 'Deposit' },
      }),
    ),
    'VALIDATION_FAILED',
  );
  const lines = await run(w, (tx) => listLines(tx, ACCESS, { bankAccountId: bank.id }));
  const line = (n: string) => lines.find((l) => l.narration === n)!;
  assert.equal(line('RTGS rent').status, 'MATCHED');
  assert.equal(line('RTGS rent').rule, 'REFERENCE');
  assert.equal(line('Cheque for stores').status, 'SUGGESTED');
  // a suggestion is accepted by a person; interest and charges become vouchers and are matched at once
  assert.equal((await run(w, (tx) => acceptSuggestion(tx, ACCESS, line('Cheque for stores').id))).status, 'MATCHED');
  const inter = await run(w, (tx) => createEntryFromLine(tx, ACCESS, line('Interest credited').id, { kind: 'INTEREST', accountId: id(w, '4900') }));
  assert.equal(inter.status, 'MATCHED');
  await refused(
    run(w, (tx) => createEntryFromLine(tx, ACCESS, line('Bank charges').id, { kind: 'INTEREST', accountId: id(w, '4900') })),
    'VALIDATION_FAILED',
  );
  await run(w, (tx) => createEntryFromLine(tx, ACCESS, line('Bank charges').id, { kind: 'CHARGE', accountId: stores }));
  assert.equal(await bal(w, '4900'), -(10000 + 500 + 45), 'deposits, the scrap sale and the interest are all credited to other income');
  // reconciliation: statement 9035 as on 22 June against the books; the 25 June line is after the date
  const st = await run(w, (tx) => reconciliationStatement(tx, ACCESS, bank.id, '2026-06-22', '9035.00'));
  assert.equal(st.bookBalance, '9035.00');
  assert.deepEqual([st.difference, st.reconciled, st.unmatchedBank.length], ['0.00', true, 0]);
  const wrong = await run(w, (tx) => reconciliationStatement(tx, ACCESS, bank.id, '2026-06-22', '9000.00'));
  assert.equal(wrong.reconciled, false);
  const refusedSign = await run(w, (tx) => signReconciliation(tx, ACCESS, bank.id, { asOn: '2026-06-22', statementBalance: '9000.00' }));
  assert.equal(refusedSign.signed, null);
  assert.match(refusedSign.refused ?? '', /differs/);
  assert.equal((await run(w, (tx) => listExceptions(tx, { code: 'EX-12' }))).length, 1, 'a difference goes to the exception queue');
  const signed = await run(w, (tx) => signReconciliation(tx, ACCESS, bank.id, { asOn: '2026-06-22', statementBalance: '9035.00' }));
  assert.ok(signed.signed);
  assert.equal((await run(w, (tx) => listExceptions(tx, { code: 'EX-12', status: 'RESOLVED' }))).length, 1, 'and closes itself when it agrees');
  assert.equal((await run(w, (tx) => listLines(tx, ACCESS, { bankAccountId: bank.id, status: 'RECONCILED' }))).length, 6);
  // a matched line cannot be taken back once its month is locked
  const fresh = await run(w, (tx) => listLines(tx, ACCESS, { bankAccountId: bank.id, status: 'UNMATCHED' }));
  assert.equal(fresh.length, 1, 'only the 25 June line is still open');
  const jan = await run(w, (tx) => autoMatch(tx, ACCESS, bank.id));
  assert.equal(jan.unmatched, 1);
});

test('matched entries are locked from unmatching after the period closes (UC-187)', async () => {
  const w = await world('b4b');
  const bank = await run(w, (tx) =>
    createBankAccount(tx, ACCESS, cipher, { bankName: 'SBI', ifsc: 'SBIN0001234', holderName: 'Demo Agro', accountNumber: '90100234567890' }),
  );
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'RECEIPT', {
      voucherDate: '2026-05-10',
      narration: 'Customer cheque',
      receivedIntoAccountId: bank.accountId,
      items: [{ accountId: id(w, '4900'), amount: '250' }],
      postNow: true,
    }),
  );
  const mapping = { date: 'Date', narration: 'Narration', amount: 'Amount' };
  await run(w, (tx) =>
    importStatement(tx, ACCESS, { bankAccountId: bank.id, fileName: 'may.csv', csv: 'Date,Narration,Amount\n2026-05-10,CHQ DEP,250.00\n', mapping }),
  );
  const l = (await run(w, (tx) => listLines(tx, ACCESS, { bankAccountId: bank.id })))[0]!;
  assert.equal(l.status, 'MATCHED');
  const periods = await run(w, async (tx) => listPeriods(tx, (await listFinancialYears(tx))[0]!.id));
  await run(w, (tx) => lockPeriod(tx, periods.find((p) => p.label === '2026-05')!.id, { reason: 'May closed after the GST return' }));
  await refused(
    run(w, (tx) => unmatch(tx, ACCESS, l.id)),
    'PERIOD_LOCKED',
  );
});

test('budgets: approved by a different person, frozen once approved, variance against the books (UC-366)', async () => {
  const w = await world('b5');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const checker = uuidv7();
  const lines = [
    { accountId: rent, month: '2026-06-01', amount: '500' },
    { accountId: rent, month: '2026-07-01', amount: '500' },
    { accountId: id(w, '4010'), month: '2026-06-01', amount: '5000' },
  ];
  await refused(
    run(w, (tx) => createBudget(tx, { name: 'FY budget', fyLabel: '2026-27', lines: [{ accountId: id(w, '1010'), month: '2026-06-01', amount: '1' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createBudget(tx, { name: 'Wrong month', fyLabel: '2026-27', lines: [{ accountId: rent, month: '2025-06-01', amount: '1' }] })),
    'VALIDATION_FAILED',
  );
  const b = await run(w, (tx) => createBudget(tx, { name: 'FY 2026-27 budget', fyLabel: '2026-27', lines }));
  assert.deepEqual([b.version, b.status, b.lineCount, b.total], [1, 'DRAFT', 3, '6000.0000']);
  await refused(
    run(w, (tx) => createBudget(tx, { name: 'Second draft', fyLabel: '2026-27', lines })),
    'DUPLICATE',
  );
  await refused(
    run(w, (tx) => approveBudget(tx, b.id), checker),
    'INVALID_TRANSITION',
  );
  await run(w, (tx) => submitBudget(tx, b.id));
  await refused(
    run(w, (tx) => approveBudget(tx, b.id)),
    'SELF_APPROVAL_FORBIDDEN',
  );
  assert.equal((await run(w, (tx) => approveBudget(tx, b.id), checker)).status, 'APPROVED');
  await assert.rejects(db.admin.query(`UPDATE finance.budget_line SET amount = 1 WHERE budget_id = $1`, [b.id]), /IMMUTABLE_RECORD/);
  // actuals: rent 600 against 500 (unfavourable), sales 6000 against 5000 (favourable)
  await run(w, (tx) =>
    postJournal(tx, {
      journalDate: '2026-06-10',
      sourceType: 't',
      sourceId: uuidv7(),
      purpose: 'T',
      lines: [
        { accountId: rent, debit: '600' },
        { accountId: id(w, '1010'), credit: '600' },
      ],
    }),
  );
  await run(w, (tx) =>
    postJournal(tx, {
      journalDate: '2026-06-12',
      sourceType: 't',
      sourceId: uuidv7(),
      purpose: 'T2',
      lines: [
        { accountId: id(w, '1010'), debit: '6000' },
        { accountId: id(w, '4010'), credit: '6000' },
      ],
    }),
  );
  const v = await run(w, (tx) => budgetVariance(tx, FULL_ACCESS, { fyLabel: '2026-27', from: '2026-06-01', to: '2026-06-30' }));
  const rentRow = v.rows.find((r) => r.code === '6010')!;
  const salesRow = v.rows.find((r) => r.code === '4010')!;
  assert.deepEqual([rentRow.budget, rentRow.actual, rentRow.variance], ['500.00', '600.00', '-100.00']);
  assert.deepEqual([salesRow.budget, salesRow.actual, salesRow.variance, salesRow.variancePct], ['5000.00', '6000.00', '1000.00', '20.0']);
});

test('exception queue: one open item per cause, a written resolution to close it, closes itself when the check agrees (UC-368)', async () => {
  const w = await world('b6');
  const checker = uuidv7();
  assert.equal(await run(w, (tx) => raiseException(tx, { code: 'EX-03', dedupeKey: 'recon:receivables', detail: { difference: '10.00' } })), true);
  assert.equal(
    await run(w, (tx) => raiseException(tx, { code: 'EX-03', dedupeKey: 'recon:receivables', detail: { difference: '12.00' } })),
    false,
    'the same cause is not raised twice',
  );
  const items = await run(w, (tx) => listExceptions(tx, { status: 'OPEN' }));
  assert.equal(items.length, 1);
  assert.equal(items[0]!.detail.difference, '12.00', 'the open item shows the latest figures');
  assert.match(items[0]!.exceptionNo, /^XC-\d{6}$/);
  assert.equal((await run(w, (tx) => acknowledgeException(tx, items[0]!.id), checker)).status, 'ACKNOWLEDGED');
  await refused(
    run(w, (tx) => resolveException(tx, items[0]!.id, { resolution: 'ok' })),
    'VALIDATION_FAILED',
  );
  assert.equal(
    (await run(w, (tx) => resolveException(tx, items[0]!.id, { resolution: 'Receipt R-12 was allocated twice; reversed and re-entered' }), checker)).status,
    'RESOLVED',
  );
  await refused(
    run(w, (tx) => resolveException(tx, items[0]!.id, { resolution: 'closing it again' })),
    'INVALID_TRANSITION',
  );
  assert.equal(
    await run(w, (tx) => raiseException(tx, { code: 'EX-03', dedupeKey: 'recon:receivables', detail: {} })),
    true,
    'a new cause after a resolution is a new item',
  );
  assert.equal(await run(w, (tx) => clearException(tx, 'recon:receivables')), 1);
  await assert.rejects(
    db.admin.query(`UPDATE finance.exception_item SET status = 'RESOLVED', resolution = '' WHERE tenant_id = $1`, [w.tenantId]),
    /exception_resolved_has_note/,
  );
});

test('year-end closing: checks first, one closing journal to retained earnings, the year and its months locked, the next year ready, closing is idempotent (UC-196)', async () => {
  const w = await world('b7');
  const fy = (await run(w, (tx) => listFinancialYears(tx)))[0]!;
  await run(w, (tx) => saveOpening(tx, ACCESS, { asOn: '2026-04-01', lines: [{ accountId: id(w, '1010'), debit: '5000' }] }));
  const sale = (date: string, amount: string, cost: string) =>
    run(w, async (tx) => {
      await postJournal(tx, {
        journalDate: date,
        sourceType: 'sales.invoice',
        sourceId: uuidv7(),
        purpose: 'SALE',
        lines: [
          { accountId: id(w, '1010'), debit: amount, branchId: w.branchId },
          { accountId: id(w, '4010'), credit: amount, branchId: w.branchId },
        ],
      });
      await postJournal(tx, {
        journalDate: date,
        sourceType: 'sales.invoice',
        sourceId: uuidv7(),
        purpose: 'COGS',
        lines: [
          { accountId: id(w, '5010'), debit: cost, branchId: w.branchId },
          { accountId: id(w, '1200'), credit: cost, branchId: w.branchId },
        ],
      });
    });
  await sale('2026-06-15', '3000', '1800');
  await sale('2027-02-10', '2000', '1100');
  // a draft voucher in the year blocks the close
  const draft = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'JOURNAL', {
      voucherDate: D,
      narration: 'Left as a draft',
      lines: [
        { accountId: id(w, '1010'), debit: '1' },
        { accountId: id(w, '4900'), credit: '1' },
      ],
    }),
  );
  const before = await run(w, (tx) => yearEndView(tx, fy.id));
  assert.equal(before.canClose, false);
  assert.equal(before.checks.find((c) => c.key === 'no_drafts')!.ok, false);
  await refused(
    run(w, (tx) => closeYear(tx, fy.id, { reason: 'closing the year for the audit' })),
    'YEAR_END_CHECKS',
  );
  await run(w, (tx) => cancelVoucher(tx, draft.id));
  const ready = await run(w, (tx) => yearEndView(tx, fy.id));
  assert.equal(ready.canClose, true);
  const done = await run(w, (tx) => closeYear(tx, fy.id, { reason: 'closing the year for the audit' }));
  assert.equal(done.closed?.netProfit, '2100.0000', 'sales 5000 less cost of sales 2900');
  assert.equal(done.closed?.nextFyLabel, '2027-28');
  assert.equal(done.status, 'LOCKED');
  // the closing journal moved the profit to retained earnings; income and expense are zero after it
  assert.equal(await bal(w, '3900'), -2100);
  assert.equal(await bal(w, '4010'), 0);
  assert.equal(await bal(w, '5010'), 0);
  // reports: the profit and loss of the closed year still shows its profit, the balance sheet balances with the profit in equity, the books balance
  const pl = await run(w, (tx) => profitLoss(tx, FULL_ACCESS, { from: fy.startDate, to: fy.endDate }));
  assert.equal(pl.current.netProfit, '2100.00', 'the closing entry is left out of the profit and loss of the year it closes');
  const bs = await run(w, (tx) => balanceSheet(tx, FULL_ACCESS, { asOn: fy.endDate }));
  assert.equal(bs.balanced, true);
  assert.equal(bs.currentYearProfit, '0.00', 'nothing is left unclosed');
  assert.equal((await run(w, (tx) => trialBalance(tx, FULL_ACCESS, { asOn: fy.endDate }))).balanced, true);
  // the year and every month are locked, the next year exists, and a second close finds the first
  assert.equal(
    (await run(w, (tx) => listFinancialYears(tx))).some((y) => y.label === '2027-28'),
    true,
  );
  const again = await run(w, (tx) => closeYear(tx, fy.id, { reason: 'closing the year again' }));
  assert.equal(again.closed?.journalId, done.closed?.journalId, 'idempotent');
  assert.equal(
    (await db.admin.query(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND purpose = 'YEAR_END_CLOSE'`, [w.tenantId])).rows[0].n,
    1,
  );
  await refused(
    run(w, (tx) =>
      createVoucher(tx, ACCESS, 'JOURNAL', {
        voucherDate: D,
        narration: 'Into a closed year',
        lines: [
          { accountId: id(w, '1010'), debit: '1' },
          { accountId: id(w, '4900'), credit: '1' },
        ],
        postNow: true,
      }),
    ),
    'PERIOD_LOCKED',
  );
});

test('accounting export: account mapping, generic CSV and Tally XML, the same period exports once, unmapped accounts are listed (UC-200, 369)', async () => {
  const w = await world('b8');
  await run(w, (tx) =>
    postJournal(tx, {
      journalDate: D,
      sourceType: 'sales.invoice',
      sourceId: uuidv7(),
      purpose: 'SALE',
      lines: [
        { accountId: id(w, '1010'), debit: '118' },
        { accountId: id(w, '4010'), credit: '118' },
      ],
    }),
  );
  const first = await run(w, (tx) => runExport(tx, { format: 'GENERIC', from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(first.replay, false);
  assert.equal(first.rowCount, 2);
  assert.match(first.content, /^Date,Voucher,Type,Ledger,Debit,Credit,Narration/);
  assert.ok(first.content.includes('Sales'));
  const replay = await run(w, (tx) => runExport(tx, { format: 'GENERIC', from: '2026-06-01', to: '2026-06-30' }));
  assert.deepEqual([replay.replay, replay.id, replay.checksum], [true, first.id, first.checksum], 'replay creates one export');
  await run(w, (tx) =>
    saveMappings(tx, {
      items: [
        { accountId: id(w, '1010'), externalCode: 'CASH-01', externalName: 'Cash-in-Hand' },
        { accountId: id(w, '4010'), externalCode: 'SAL-01', externalName: 'Sales Account' },
      ],
    }),
  );
  assert.equal((await run(w, (tx) => listMappings(tx))).find((m) => m.code === '4010')!.externalName, 'Sales Account');
  const tally = await run(w, (tx) => runExport(tx, { format: 'TALLY', from: '2026-06-01', to: '2026-06-30' }));
  assert.match(tally.content, /<LEDGERNAME>Cash-in-Hand<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE><AMOUNT>-118.00<\/AMOUNT>/);
  assert.deepEqual(tally.unmappedAccounts, []);
  assert.equal(tally.contentType.startsWith('application/xml'), true);
  const csv2 = await run(w, (tx) => runExport(tx, { format: 'GENERIC', from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(csv2.replay, false, 'the mapping changed the content, so it is a new export');
  await refused(
    run(w, (tx) => runExport(tx, { format: 'TALLY', from: '2026-06-30', to: '2026-06-01' })),
    'VALIDATION_FAILED',
  );
});

test('cash flow, working capital, consolidation and inter-branch transactions tie to the books (UC-361, 362, 363, 370)', async () => {
  const w = await world('b9');
  const branch2 = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second branch')`, [w.tenantId, branch2]);
  await run(w, (tx) => saveOpening(tx, ACCESS, { asOn: '2026-04-01', lines: [{ accountId: id(w, '1010'), debit: '10000' }] }));
  await run(w, (tx) =>
    postJournal(tx, {
      journalDate: D,
      sourceType: 'sales.invoice',
      sourceId: uuidv7(),
      purpose: 'SALE',
      lines: [
        { accountId: id(w, '1010'), debit: '3000', branchId: w.branchId },
        { accountId: id(w, '4010'), credit: '3000', branchId: w.branchId },
      ],
    }),
  );
  await run(w, (tx) =>
    postJournal(tx, {
      journalDate: D,
      sourceType: 'sales.invoice',
      sourceId: uuidv7(),
      purpose: 'COGS',
      lines: [
        { accountId: id(w, '5010'), debit: '1800', branchId: w.branchId },
        { accountId: id(w, '1200'), credit: '1800', branchId: w.branchId },
      ],
    }),
  );
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'PAYMENT', {
      voucherDate: D,
      narration: 'Shop rent',
      branchId: w.branchId,
      paidFromAccountId: id(w, '1010'),
      items: [{ accountId: rent, amount: '400' }],
      postNow: true,
    }),
  );
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'CONTRA', {
      voucherDate: D,
      narration: 'Deposit',
      branchId: w.branchId,
      fromAccountId: id(w, '1010'),
      toAccountId: id(w, '1020'),
      amount: '1000',
      postNow: true,
    }),
  );
  const cf = await run(w, (tx) => cashFlowActual(tx, FULL_ACCESS, { from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(cf.opening, '10000.00');
  const byKey = Object.fromEntries(cf.categories.map((c) => [c.key, c]));
  assert.equal(byKey.SALES!.inflow, '3000.00');
  assert.equal(byKey.OPERATING_EXPENSES!.outflow, '400.00');
  assert.equal(byKey.TRANSFER!.net, '0.00', 'a move between cash and bank nets to zero');
  assert.equal(cf.closing, '12600.00', '10000 + 3000 - 400');
  assert.equal(num(cf.closing), (await bal(w, '1010')) + (await bal(w, '1020')), 'closing cash flow = the cash and bank ledgers');
  const wc = await run(w, (tx) => workingCapital(tx, FULL_ACCESS, { asOn: '2026-06-30', days: 90 }));
  assert.equal(wc.workingCapital, '10800.00', 'cash and bank 12600 + stock -1800 (the seeded stock is not journalled) less nothing owed');
  assert.equal(wc.currentLiabilities, '0.00');
  // inter-branch: both sides in one journal; the consolidated books show neither
  const ic = await run(w, (tx) =>
    createIntercompany(tx, ACCESS, {
      fromBranch: w.branchId,
      toBranch: branch2,
      amount: '2000',
      description: 'Cash sent to the second branch',
      date: D,
      cashAccountId: id(w, '1010'),
    }),
  );
  assert.match(ic.txnNo, /^IC-\d{6}$/);
  assert.equal(await bal(w, '1610'), 2000);
  assert.equal(await bal(w, '2610'), -2000);
  await refused(
    run(w, (tx) =>
      createIntercompany(tx, ACCESS, { fromBranch: w.branchId, toBranch: w.branchId, amount: '5', description: 'same branch', cashAccountId: id(w, '1010') }),
    ),
    'VALIDATION_FAILED',
  );
  const con = await run(w, (tx) => consolidation(tx, FULL_ACCESS, { asOn: '2026-06-30' }));
  assert.equal(con.eliminated, true, 'what one branch is owed is what the other owes');
  const b1 = con.columns.find((c) => c.branchId === w.branchId)!;
  const b2 = con.columns.find((c) => c.branchId === branch2)!;
  assert.deepEqual([b1.interBranchReceivable, b2.interBranchPayable], ['2000.00', '2000.00']);
  assert.equal(b1.profit, '800.00', 'branch profit: sales 3000, cost 1800, rent 400');
  const sumAssets = con.columns.reduce((s, c) => s + num(c.assets), 0);
  assert.equal(num(con.consolidated.assets), sumAssets - 2000, 'the inter-branch receivable is eliminated from consolidated assets');
});

test('budgets: a draft can be deleted with its lines; a submitted or approved budget cannot', async () => {
  const w = await world('b20');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const lines = [{ accountId: rent, month: '2026-06-01', amount: '500' }];
  const draft = await run(w, (tx) => createBudget(tx, { name: 'Draft budget', fyLabel: '2026-27', lines }));
  await run(w, (tx) => deleteBudget(tx, draft.id));
  await refused(
    run(w, (tx) => deleteBudget(tx, draft.id)),
    'NOT_FOUND',
  );
  assert.equal(Number((await db.admin.query(`SELECT count(*)::int n FROM finance.budget_line WHERE budget_id = $1`, [draft.id])).rows[0]!.n), 0);
  // the year is free again: a new draft can be made
  const again = await run(w, (tx) => createBudget(tx, { name: 'Draft budget 2', fyLabel: '2026-27', lines }));
  await run(w, (tx) => submitBudget(tx, again.id));
  await refused(
    run(w, (tx) => deleteBudget(tx, again.id)),
    'INVALID_TRANSITION',
  );
});

test('expenses: a draft can be deleted; a submitted expense cannot', async () => {
  const w = await world('b21');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const a = await run(w, (tx) => createExpense(tx, ACCESS, { expenseDate: D, accountId: rent, payee: 'Landlord', amount: '100' }));
  await run(w, (tx) => deleteExpense(tx, a.id));
  await refused(
    run(w, (tx) => deleteExpense(tx, a.id)),
    'NOT_FOUND',
  );
  const b = await run(w, (tx) => createExpense(tx, ACCESS, { expenseDate: D, accountId: rent, payee: 'Landlord two', amount: '100' }));
  await run(w, (tx) => submitExpense(tx, b.id));
  await refused(
    run(w, (tx) => deleteExpense(tx, b.id)),
    'INVALID_TRANSITION',
  );
});
