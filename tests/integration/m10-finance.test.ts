import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import {
  FULL_ACCESS,
  approveVoucher,
  balanceSheet,
  cashBook,
  cashDepositsOn,
  createAccount,
  createBankAccount,
  createCostCentre,
  createGroup,
  createVoucher,
  dayBook,
  generalLedger,
  getJournal,
  getOpening,
  listAccounts,
  listBankAccounts,
  listGroups,
  listJournals,
  periodsOverview,
  postJournal,
  postVoucher,
  profitLoss,
  profitLossByDimension,
  reverseJournalById,
  reverseVoucher,
  saveOpening,
  submitVoucher,
  trialBalance,
  unlockPeriod,
  lockPeriod,
  updateAccount,
  updateBankAccount,
  updateFinanceSettings,
  accountBalance,
} from '#finance';
import type { AccountView, FinanceAccess } from '#finance';
import { inventoryReconciliation } from '#inventory';
import { dayEndSummary } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M10 slice A against a real PostgreSQL: chart and groups, protected system accounts, vouchers (journal, payment, receipt, contra) with maker-checker, linked reversals, opening balances,
// bank accounts, period lock / reopen, and the financial reports - every figure checked against the books.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ACCESS: FinanceAccess = { scope: [], perms: ['finance.voucher.restricted'] };
const OPEN: FinanceAccess = { scope: [], perms: [] };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const ver = (w: World, id: string): Promise<number> =>
  run(w, (tx) => tx.query(`SELECT version FROM finance.account WHERE id = $1`, [id])).then((r) => r.rows[0]!.version as number);
const D = '2026-06-15';
const cipher = { encrypt: (b: Uint8Array) => Buffer.concat([Buffer.from('enc:'), Buffer.from(b)]) };

async function world(code: string): Promise<World & { acct: Map<string, AccountView> }> {
  const w = await seedWorld(db, { code });
  // the provisioned chart marks the sub-ledger control accounts; the minimal test world does not
  await db.admin.query(`UPDATE finance.account SET is_control = true WHERE tenant_id = $1 AND code IN ('1100','1200','2010')`, [w.tenantId]);
  const list = await run(w, (tx) => listAccounts(tx));
  return Object.assign(w, { acct: new Map(list.map((a) => [a.code, a])) });
}
const id = (w: { acct: Map<string, AccountView> }, code: string): string => w.acct.get(code)!.id;
async function addAccount(w: World & { acct: Map<string, AccountView> }, code: string, name: string, type: string): Promise<string> {
  const a = await run(w, (tx) => createAccount(tx, { code, name, type }));
  w.acct.set(code, a);
  return a.id;
}

test('chart: groups, account placement, and the accounts the postings use are protected (UC-176)', async () => {
  const w = await world('f1');
  const groups = await run(w, (tx) => listGroups(tx));
  assert.deepEqual(
    groups.map((g) => g.code),
    ['1100', '1200', '1300', '1400', '2100', '2200', '3100', '4100', '4900', '5100', '6100'],
  );
  assert.ok(w.acct.get('1010')!.isSystem && w.acct.get('1010')!.cashBank === 'CASH' && w.acct.get('1020')!.cashBank === 'BANK');
  assert.equal(w.acct.get('1200')!.section, 'INVENTORY');
  assert.equal(w.acct.get('4010')!.section, 'SALES');
  // a franchise account takes the group of its range; a franchise group sits under a system group and inherits its section
  const rent = await run(w, (tx) => createAccount(tx, { code: '6010', name: 'Rent', type: 'EXPENSE' }));
  assert.equal(rent.section, 'OPERATING_EXPENSES');
  assert.equal(rent.isSystem, false);
  const sub = await run(w, (tx) => createGroup(tx, { code: 'TRAVEL', name: 'Travel', parentId: groups.find((g) => g.code === '6100')!.id }));
  assert.equal(sub.section, 'OPERATING_EXPENSES');
  const fuel = await run(w, (tx) => createAccount(tx, { code: '6050', name: 'Fuel', type: 'EXPENSE', groupId: sub.id }));
  assert.equal(fuel.groupName, 'Travel');
  await refused(
    run(w, (tx) => createAccount(tx, { code: '6055', name: 'Wrong group', type: 'ASSET', groupId: sub.id })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createAccount(tx, { code: '6010', name: 'Rent again', type: 'EXPENSE' })),
    'DUPLICATE',
  );
  // system accounts cannot be re-coded, re-typed or deactivated - by the service and by the database
  const cash = w.acct.get('1010')!;
  await refused(
    run(w, (tx) => updateAccount(tx, cash.id, { type: 'EXPENSE' }, cash.version)),
    'SYSTEM_ACCOUNT_PROTECTED',
  );
  await refused(
    run(w, (tx) => updateAccount(tx, cash.id, { active: false }, cash.version)),
    'SYSTEM_ACCOUNT_PROTECTED',
  );
  await assert.rejects(db.admin.query(`UPDATE finance.account SET code = '9999' WHERE id = $1`, [cash.id]), /SYSTEM_ACCOUNT_PROTECTED/);
  const renamed = await run(w, (tx) => updateAccount(tx, cash.id, { name: 'Cash in hand (till)' }, cash.version));
  assert.equal(renamed.name, 'Cash in hand (till)');
  await refused(
    run(w, (tx) => updateAccount(tx, cash.id, { name: 'stale' }, cash.version)),
    'STALE_VERSION',
  );
  // an account with postings keeps its code and type
  await run(w, (tx) =>
    postJournal(tx, {
      journalDate: D,
      sourceType: 't',
      sourceId: uuidv7(),
      purpose: 'T',
      lines: [
        { accountId: rent.id, debit: '10' },
        { accountId: cash.id, credit: '10' },
      ],
    }),
  );
  await assert.rejects(db.admin.query(`UPDATE finance.account SET type = 'ASSET' WHERE id = $1`, [rent.id]), /ACCOUNT_IN_USE/);
  await refused(
    run(w, async (tx) => updateAccount(tx, rent.id, { active: false }, await ver(w, rent.id))),
    'VALIDATION_FAILED',
  );
});

test('journal voucher: balanced, immutable once posted, period locked, never silent (UC-182)', async () => {
  const w = await world('f2');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const unbalanced = {
    voucherDate: D,
    narration: 'Rent for June',
    lines: [
      { accountId: rent, debit: '100' },
      { accountId: id(w, '1010'), credit: '90' },
    ],
  };
  await refused(
    run(w, (tx) => createVoucher(tx, ACCESS, 'JOURNAL', unbalanced)),
    'JOURNAL_UNBALANCED',
  );
  await refused(
    run(w, (tx) => createVoucher(tx, ACCESS, 'JOURNAL', { voucherDate: D, narration: 'one line', lines: [{ accountId: rent, debit: '100' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) =>
      createVoucher(tx, ACCESS, 'JOURNAL', {
        voucherDate: '2999-01-01',
        narration: 'future',
        lines: unbalanced.lines.map((l) => ({ ...l, credit: l.credit ? '100' : undefined })),
      }),
    ),
    'VALIDATION_FAILED',
  );
  const ok = {
    voucherDate: D,
    narration: 'Rent for June',
    lines: [
      { accountId: rent, debit: '100' },
      { accountId: id(w, '1010'), credit: '100' },
    ],
  };
  const draft = await run(w, (tx) => createVoucher(tx, ACCESS, 'JOURNAL', ok));
  assert.equal(draft.status, 'DRAFT');
  assert.match(draft.voucherNo, /^JV-\d{6}$/);
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '6010'))), 0, 'a draft posts nothing');
  const posted = await run(w, (tx) => postVoucher(tx, ACCESS, draft.id));
  assert.equal(posted.status, 'POSTED');
  assert.ok(posted.journalId);
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '6010'))), 100);
  // posted is immutable (service and database); posting twice is refused
  await refused(
    run(w, (tx) => postVoucher(tx, ACCESS, draft.id)),
    'INVALID_TRANSITION',
  );
  await assert.rejects(db.admin.query(`UPDATE finance.voucher SET narration = 'changed' WHERE id = $1`, [draft.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM finance.voucher_line WHERE voucher_id = $1`, [draft.id]), /IMMUTABLE_RECORD/);
  // control accounts need the special permission
  await refused(
    run(w, (tx) =>
      createVoucher(tx, OPEN, 'JOURNAL', {
        voucherDate: D,
        narration: 'bad',
        lines: [
          { accountId: id(w, '1100'), debit: '5' },
          { accountId: id(w, '1010'), credit: '5' },
        ],
      }),
    ),
    'CONTROL_ACCOUNT_RESTRICTED',
  );
  // a locked period refuses the posting (the draft can be made, the posting cannot)
  await db.admin.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), lock_reason = 'closed for the audit test' WHERE tenant_id = $1 AND label = '2026-06'`,
    [w.tenantId],
  );
  const late = await run(w, (tx) => createVoucher(tx, ACCESS, 'JOURNAL', { ...ok, narration: 'Rent late' }));
  await refused(
    run(w, (tx) => postVoucher(tx, ACCESS, late.id)),
    'PERIOD_LOCKED',
  );
});

test('maker-checker: above the approval amount a different person approves (UC-182)', async () => {
  const w = await world('f3');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  await run(w, (tx) => updateFinanceSettings(tx, { journalApprovalAmount: '1000' }, 1));
  const big = {
    voucherDate: D,
    narration: 'Annual rent',
    lines: [
      { accountId: rent, debit: '5000' },
      { accountId: id(w, '1010'), credit: '5000' },
    ],
  };
  const maker = w.ctx.actorId as string;
  const checker = uuidv7();
  const v = await run(w, (tx) => createVoucher(tx, ACCESS, 'JOURNAL', big));
  assert.equal(v.needsApproval, true);
  await refused(
    run(w, (tx) => postVoucher(tx, ACCESS, v.id)),
    'APPROVAL_REQUIRED',
  );
  const sub = await run(w, (tx) => submitVoucher(tx, v.id));
  assert.equal(sub.status, 'PENDING_APPROVAL');
  await refused(
    run(w, (tx) => approveVoucher(tx, ACCESS, v.id), maker),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const done = await run(w, (tx) => approveVoucher(tx, ACCESS, v.id), checker);
  assert.equal(done.status, 'POSTED');
  assert.equal(done.approvedBy, checker);
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '6010'))), 5000);
  // the database refuses a voucher "approved" by its own creator
  await assert.rejects(
    db.admin.query(`UPDATE finance.voucher SET approved_by = created_by WHERE id = $1`, [v.id]),
    /IMMUTABLE_RECORD|voucher_checker_is_other/,
  );
  // a small voucher needs no approval and cannot be submitted
  const small = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'JOURNAL', {
      voucherDate: D,
      narration: 'Small',
      lines: [
        { accountId: rent, debit: '10' },
        { accountId: id(w, '1010'), credit: '10' },
      ],
    }),
  );
  await refused(
    run(w, (tx) => submitVoucher(tx, small.id)),
    'INVALID_TRANSITION',
  );
});

test('payment, receipt and contra vouchers post the right lines; cash limit warns; contra only between cash and bank (UC-183, UC-184)', async () => {
  const w = await world('f4');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const misc = await addAccount(w, '4950', 'Miscellaneous income', 'INCOME');
  await run(w, (tx) => updateFinanceSettings(tx, { cashPaymentLimit: '500' }, 1));
  const pay = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'PAYMENT', {
      voucherDate: D,
      narration: 'Shop rent',
      paidFromAccountId: id(w, '1010'),
      items: [{ accountId: rent, amount: '800' }],
      postNow: true,
    }),
  );
  assert.equal(pay.status, 'POSTED');
  assert.ok(pay.warnings?.[0]?.includes('cash payment limit'), 'a cash payment above the limit carries a warning');
  const rec = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'RECEIPT', {
      voucherDate: D,
      narration: 'Scrap sale',
      receivedIntoAccountId: id(w, '1020'),
      items: [{ accountId: misc, amount: '300' }],
      postNow: true,
    }),
  );
  assert.equal(rec.status, 'POSTED');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '1010'))), -800);
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '1020'))), 300);
  // a payment cannot come from a non cash / bank ledger
  await refused(
    run(w, (tx) =>
      createVoucher(tx, ACCESS, 'PAYMENT', { voucherDate: D, narration: 'x', paidFromAccountId: rent, items: [{ accountId: misc, amount: '1' }] }),
    ),
    'VALIDATION_FAILED',
  );
  const contra = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'CONTRA', {
      voucherDate: D,
      narration: 'Deposit',
      branchId: w.branchId,
      fromAccountId: id(w, '1010'),
      toAccountId: id(w, '1020'),
      amount: '200',
      postNow: true,
    }),
  );
  assert.equal(contra.status, 'POSTED');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '1010'))), -1000);
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '1020'))), 500);
  await refused(
    run(w, (tx) => createVoucher(tx, ACCESS, 'CONTRA', { voucherDate: D, narration: 'bad', fromAccountId: id(w, '1010'), toAccountId: rent, amount: '5' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) =>
      createVoucher(tx, ACCESS, 'CONTRA', { voucherDate: D, narration: 'same', fromAccountId: id(w, '1010'), toAccountId: id(w, '1010'), amount: '5' }),
    ),
    'VALIDATION_FAILED',
  );
  // the cash deposit shows up for the day-end closing (M07 UC-132)
  const dep = await run(w, (tx) => cashDepositsOn(tx, { branchId: w.branchId, date: D }));
  assert.deepEqual(dep, { count: 1, amount: '200.0000' });
});

test('reversal: a linked mirror journal, once only, and documents of other modules are reversed from the document (UC-197)', async () => {
  const w = await world('f5');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const v = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'JOURNAL', {
      voucherDate: D,
      narration: 'Rent',
      lines: [
        { accountId: rent, debit: '100' },
        { accountId: id(w, '1010'), credit: '100' },
      ],
      postNow: true,
    }),
  );
  await refused(
    run(w, (tx) => reverseVoucher(tx, v.id, { reason: 'x' })),
    'VALIDATION_FAILED',
  );
  const rev = await run(w, (tx) => reverseVoucher(tx, v.id, { reason: 'posted to the wrong account', date: '2026-06-20' }));
  assert.equal(rev.status, 'REVERSED');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '6010'))), 0, 'net effect is zero');
  const [original, mirror] = await Promise.all([
    run(w, (tx) => getJournal(tx, ACCESS, v.journalId!)),
    run(w, (tx) => getJournal(tx, ACCESS, rev.reversalJournalId!)),
  ]);
  assert.equal(mirror.reversesId, original.id, 'the reversal points at the original');
  assert.equal((await run(w, (tx) => getJournal(tx, ACCESS, original.id))).reversedById, mirror.id, 'both are visible, the original says who reversed it');
  await refused(
    run(w, (tx) => reverseVoucher(tx, v.id, { reason: 'trying a second time' })),
    'ALREADY_REVERSED',
  );
  await refused(
    run(w, (tx) => reverseJournalById(tx, mirror.id, { reason: 'reverse the reversal' })),
    'INVALID_TRANSITION',
  );
  await assert.rejects(
    db.admin.query(
      `INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose, reverses_id) SELECT tenant_id, gen_random_uuid(), journal_date, period_id, 'x', gen_random_uuid(), 'X', $1 FROM finance.journal WHERE id = $1`,
      [original.id],
    ),
    /journal_reversed_once/,
    'the database allows one reversal per journal',
  );
  // a journal made by another module is not reversed on its own
  const other = await run(w, async (tx) => {
    const sourceId = uuidv7();
    await postJournal(tx, {
      journalDate: D,
      sourceType: 'sales.invoice',
      sourceId,
      purpose: 'SALE',
      lines: [
        { accountId: id(w, '1010'), debit: '50' },
        { accountId: id(w, '4010'), credit: '50' },
      ],
    });
    return (await listJournals(tx, FULL_ACCESS, { sourceType: 'sales.invoice', sourceId }))[0]!;
  });
  await refused(
    run(w, (tx) => reverseJournalById(tx, other.id, { reason: 'wrong invoice' })),
    'REVERSE_VIA_SOURCE',
  );
});

test('opening balances: one journal, the difference to 3020, locked after a period closes (UC-177)', async () => {
  const w = await world('f6');
  const bank = id(w, '1020');
  const cash = id(w, '1010');
  const capital = await addAccount(w, '3010', 'Owner capital', 'EQUITY');
  await refused(
    run(w, (tx) => saveOpening(tx, ACCESS, { asOn: '2026-03-31', lines: [{ accountId: id(w, '1100'), debit: '10' }] })),
    'CONTROL_ACCOUNT_RESTRICTED',
  );
  const open = await run(w, (tx) =>
    saveOpening(tx, ACCESS, {
      asOn: '2026-04-01',
      lines: [
        { accountId: cash, debit: '5000' },
        { accountId: bank, debit: '20000' },
        { accountId: capital, credit: '20000' },
      ],
    }),
  );
  assert.equal(open.status, 'POSTED');
  const plug = open.lines!.find((l) => l.accountCode === '3020')!;
  assert.equal(Number(plug.credit), 5000, 'the difference lands on Opening balance equity');
  const tb = await run(w, (tx) => trialBalance(tx, ACCESS, { asOn: '2026-04-01' }));
  assert.equal(tb.balanced, true);
  assert.equal(tb.totals.debit, tb.totals.credit);
  await refused(
    run(w, (tx) => saveOpening(tx, ACCESS, { asOn: '2026-04-01', lines: [{ accountId: cash, debit: '1' }] })),
    'DUPLICATE',
  );
  // reversing is allowed until a period is closed, then it is locked
  await db.admin.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), lock_reason = 'closed after first month' WHERE tenant_id = $1 AND label = '2026-04'`,
    [w.tenantId],
  );
  assert.equal((await run(w, (tx) => getOpening(tx))).locked, true);
  await refused(
    run(w, (tx) => reverseVoucher(tx, open.id, { reason: 'wrong figures entered' })),
    'OPENING_LOCKED',
  );
});

test('bank accounts: encrypted number, masked view, own ledger, duplicates refused, deactivate only at zero (UC-186)', async () => {
  const w = await world('f7');
  const body = { bankName: 'State Bank of India', ifsc: 'SBIN0001234', holderName: 'Demo Agro Traders', accountNumber: '12 3456-7890', upiVpa: 'demo@sbi' };
  await refused(
    run(w, (tx) => createBankAccount(tx, OPEN, null, body)),
    'BANK_NOT_CONFIGURED',
  );
  await refused(
    run(w, (tx) => createBankAccount(tx, OPEN, cipher, { ...body, ifsc: 'BAD' })),
    'VALIDATION_FAILED',
  );
  const b = await run(w, (tx) => createBankAccount(tx, OPEN, cipher, body));
  assert.equal(b.accountNumberMasked, 'XXXXXX7890');
  assert.equal(JSON.stringify(b).includes('1234567890'), false, 'the number never leaves the database in clear');
  assert.equal(b.ledgerCode, '1021');
  const stored = (await db.admin.query(`SELECT account_no_enc FROM finance.bank_account WHERE id = $1`, [b.id])).rows[0].account_no_enc as Buffer;
  assert.equal(stored.toString().startsWith('enc:'), true);
  await refused(
    run(w, (tx) => createBankAccount(tx, OPEN, cipher, body)),
    'DUPLICATE',
  );
  const ledger = (await run(w, (tx) => listAccounts(tx, { cashBank: true }))).find((a) => a.id === b.accountId)!;
  assert.equal(ledger.cashBank, 'BANK');
  // money in the bank ledger blocks deactivation until it is moved out
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'CONTRA', {
      voucherDate: D,
      narration: 'Deposit',
      fromAccountId: id(w, '1010'),
      toAccountId: b.accountId,
      amount: '100',
      postNow: true,
    }),
  );
  await refused(
    run(w, (tx) => updateBankAccount(tx, OPEN, b.id, { active: false }, b.version)),
    'VALIDATION_FAILED',
  );
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'CONTRA', {
      voucherDate: D,
      narration: 'Withdraw',
      fromAccountId: b.accountId,
      toAccountId: id(w, '1010'),
      amount: '100',
      postNow: true,
    }),
  );
  const off = await run(w, (tx) => updateBankAccount(tx, OPEN, b.id, { active: false }, b.version));
  assert.equal(off.active, false);
  assert.equal((await run(w, (tx) => listBankAccounts(tx, OPEN, { active: true }))).length, 0);
});

test('reports tie to the books: trial balance, P&L, balance sheet, ledger, cash book, day book, branch P&L (UC-188..193, 199)', async () => {
  const w = await world('f8');
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  const capital = await addAccount(w, '3010', 'Owner capital', 'EQUITY');
  const cc = await run(w, (tx) => createCostCentre(tx, { code: 'VAN1', name: 'Delivery van' }));
  await run(w, (tx) =>
    saveOpening(tx, ACCESS, {
      asOn: '2026-04-01',
      lines: [
        { accountId: id(w, '1010'), debit: '10000' },
        { accountId: capital, credit: '10000' },
      ],
    }),
  );
  // a sale (module-made journal), an expense at the branch and one on a cost centre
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
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'PAYMENT', {
      voucherDate: D,
      narration: 'Branch rent',
      branchId: w.branchId,
      paidFromAccountId: id(w, '1010'),
      items: [{ accountId: rent, amount: '400' }],
      postNow: true,
    }),
  );
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'PAYMENT', {
      voucherDate: D,
      narration: 'Van fuel',
      paidFromAccountId: id(w, '1010'),
      items: [{ accountId: rent, amount: '100', costCentreId: cc.id }],
      postNow: true,
    }),
  );

  const tb = await run(w, (tx) => trialBalance(tx, FULL_ACCESS, { asOn: '2026-06-30' }));
  assert.equal(tb.balanced, true);
  assert.equal(tb.totals.closingDr, tb.totals.closingCr);
  assert.ok(tb.groups.length >= 5, 'accounts come grouped');
  const tbCash = tb.rows.find((r) => r.code === '1010')!;

  const gl = await run(w, (tx) => generalLedger(tx, FULL_ACCESS, { accountId: id(w, '1010'), from: '2026-04-01', to: '2026-06-30' }));
  assert.equal(Number(gl.closing), Number(tbCash.closingDr), 'ledger closing = trial balance');
  assert.equal(Number(gl.entries.at(-1)!.running), Number(gl.closing));
  assert.equal(Number(gl.closing), 10000 + 3000 - 400 - 100);

  const pl = await run(w, (tx) => profitLoss(tx, FULL_ACCESS, { from: '2026-04-01', to: '2026-06-30' }));
  assert.equal(pl.current.netSales, '3000.00');
  assert.equal(pl.current.costOfSales, '1800.00');
  assert.equal(pl.current.grossProfit, '1200.00');
  assert.equal(pl.current.operatingExpenses, '500.00');
  assert.equal(pl.current.netProfit, '700.00');
  const cmp = await run(w, (tx) => profitLoss(tx, FULL_ACCESS, { from: '2026-06-01', to: '2026-06-30', compare: true }));
  assert.equal(cmp.previous?.from, '2026-05-02', 'the same number of days (30) before the period');
  assert.equal(cmp.previous?.netProfit, '0.00');

  const bs = await run(w, (tx) => balanceSheet(tx, FULL_ACCESS, { asOn: '2026-06-30' }));
  assert.equal(bs.balanced, true, 'assets = liabilities + equity');
  assert.equal(bs.currentYearProfit, '700.00', 'the profit of the year is inside equity');
  assert.equal(Number(bs.totalAssets), 10000 + 3000 - 500 - 1800 + 0 - 0, 'cash 12500 less stock 1800');
  assert.equal(Number(bs.totalAssets), Number(bs.totalLiabilities) + Number(bs.totalEquity));

  const book = await run(w, (tx) => cashBook(tx, FULL_ACCESS, 'CASH', { from: '2026-06-10', to: '2026-06-20', detail: true }));
  const cashRow = book.accounts.find((a) => a.code === '1010')!;
  assert.equal(Number(cashRow.closing), Number(gl.closing), 'cash book closing = ledger balance');
  assert.equal(Number(cashRow.opening), 10000);
  assert.equal(cashRow.days.length, 1);
  assert.ok(cashRow.entries!.length >= 3);

  const day = await run(w, (tx) => dayBook(tx, FULL_ACCESS, { from: D, to: D }));
  assert.equal(day.balanced, true);
  assert.equal(day.totals.debit, day.totals.credit);
  assert.ok(day.journals.some((j) => j.voucherNo?.startsWith('PV-')));

  const byBranch = await run(w, (tx) => profitLossByDimension(tx, FULL_ACCESS, { from: '2026-04-01', to: '2026-06-30' }));
  assert.equal(byBranch.sumOfColumnsEqualsConsolidated, true, 'branches add up to the consolidated figure');
  assert.ok(
    byBranch.columns.some((c) => c.key === null && c.name === 'Unallocated'),
    'what has no branch is shown apart',
  );
  const byCc = await run(w, (tx) => profitLossByDimension(tx, FULL_ACCESS, { from: '2026-04-01', to: '2026-06-30', dimension: 'cost_centre' }));
  assert.equal(byCc.columns.find((c) => c.name === 'Delivery van')?.pl.operatingExpenses, '100.00');

  // a restricted user only sees their own branch, in SQL
  const scoped: FinanceAccess = { scope: [w.branchId], perms: [] };
  const tbScoped = await run(w, (tx) => trialBalance(tx, scoped, { asOn: '2026-06-30' }));
  assert.equal(Number(tbScoped.rows.find((r) => r.code === '4010')!.closingCr), 3000);
  assert.equal(
    tbScoped.rows.find((r) => r.code === '3010'),
    undefined,
    'lines without a branch are not theirs',
  );
  const foreign = uuidv7();
  await refused(
    run(w, (tx) => trialBalance(tx, { scope: [foreign], perms: [] }, { asOn: '2026-06-30', branchId: w.branchId })),
    'FORBIDDEN',
  );
});

test('periods: lock, reopen only the latest with a reason, the database refuses any other way (UC-195)', async () => {
  const w = await world('f9');
  const periods = (await run(w, (tx) => periodsOverview(tx)))[0]!.periods;
  const apr = periods.find((p) => p.label === '2026-04')!;
  const may = periods.find((p) => p.label === '2026-05')!;
  await run(w, (tx) => lockPeriod(tx, apr.id, { reason: 'April closed after GST return' }));
  await run(w, (tx) => lockPeriod(tx, may.id, { reason: 'May closed after GST return' }));
  const view = (await run(w, (tx) => periodsOverview(tx)))[0]!.periods;
  assert.equal(view.find((p) => p.label === '2026-05')!.canReopen, true);
  assert.equal(view.find((p) => p.label === '2026-04')!.canReopen, false, 'only the latest locked period can be reopened');
  await refused(
    run(w, (tx) => unlockPeriod(tx, apr.id, { reason: 'need to change April' })),
    'UNLOCK_NOT_LATEST',
  );
  await refused(
    run(w, (tx) => unlockPeriod(tx, may.id, { reason: 'short' })),
    'VALIDATION_FAILED',
  );
  await assert.rejects(
    db.admin.query(`UPDATE org.accounting_period SET status = 'OPEN', locked_at = NULL, lock_reason = NULL WHERE id = $1`, [may.id]),
    /IMMUTABLE_RECORD/,
  );
  const back = await run(w, (tx) => unlockPeriod(tx, may.id, { reason: 'a correcting entry is needed in May' }));
  assert.equal(back.status, 'OPEN');
  // postings into May work again, April stays locked
  const rent = await addAccount(w, '6010', 'Rent', 'EXPENSE');
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'JOURNAL', {
      voucherDate: '2026-05-10',
      narration: 'Correction',
      lines: [
        { accountId: rent, debit: '5' },
        { accountId: id(w, '1010'), credit: '5' },
      ],
      postNow: true,
    }),
  );
  await refused(
    run(w, (tx) =>
      createVoucher(tx, ACCESS, 'JOURNAL', {
        voucherDate: '2026-04-10',
        narration: 'Too late',
        lines: [
          { accountId: rent, debit: '5' },
          { accountId: id(w, '1010'), credit: '5' },
        ],
        postNow: true,
      }),
    ),
    'PERIOD_LOCKED',
  );
  const audit = await db.admin.query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'org.period.unlock'`, [w.tenantId]);
  assert.equal(audit.rows[0].n, 1, 'the unlock is audited with its reason');
});

test('tenant isolation: another franchise sees none of these accounts, vouchers or journals', async () => {
  const a = await world('f10a');
  const b = await world('f10b');
  const rent = await addAccount(a, '6010', 'Rent', 'EXPENSE');
  const v = await run(a, (tx) =>
    createVoucher(tx, ACCESS, 'JOURNAL', {
      voucherDate: D,
      narration: 'Rent',
      lines: [
        { accountId: rent, debit: '9' },
        { accountId: id(a, '1010'), credit: '9' },
      ],
      postNow: true,
    }),
  );
  assert.equal(
    (await run(b, (tx) => listAccounts(tx))).some((x) => x.id === rent),
    false,
  );
  await refused(
    run(b, (tx) => reverseVoucher(tx, v.id, { reason: 'not my voucher at all' })),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => getJournal(tx, FULL_ACCESS, v.journalId!)),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) =>
      createVoucher(tx, ACCESS, 'JOURNAL', {
        voucherDate: D,
        narration: 'foreign account',
        lines: [
          { accountId: rent, debit: '1' },
          { accountId: id(b, '1010'), credit: '1' },
        ],
      }),
    ),
    'ACCOUNT_NOT_FOUND',
  );
});

test('leftovers of earlier modules: stock valuation against account 1200 (M05 UC-090) and cash deposited in the day-end summary (M07 UC-132)', async () => {
  const w = await world('f11');
  const inv = { canSeeValue: true, scope: [] as string[] };
  // the seeded stock (5 x 100 + 5 x 110) has no journal yet: the report shows the whole value as the difference, and posts nothing
  const before = await run(w, (tx) => inventoryReconciliation(tx, inv, {}));
  assert.deepEqual([before.valuation, before.glBalance, before.variance, before.reconciled], ['1050.00', '0.00', '1050.00', false]);
  assert.equal(before.rows[0]!.branchName, 'Main branch');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '1200'))), 0, 'no balancing plug is ever posted');
  // the opening-stock journal (what UC-066 posts) closes the gap
  await run(w, (tx) =>
    postJournal(tx, {
      journalDate: '2026-04-01',
      sourceType: 'inventory.opening',
      sourceId: uuidv7(),
      purpose: 'OPENING',
      lines: [
        { accountId: id(w, '1200'), debit: '1050', branchId: w.branchId },
        { accountId: id(w, '3020'), credit: '1050', branchId: w.branchId },
      ],
    }),
  );
  const after = await run(w, (tx) => inventoryReconciliation(tx, inv, {}));
  assert.deepEqual([after.variance, after.reconciled], ['0.00', true]);

  // a cash deposit made with a contra voucher shows on the day-end summary of the branch
  const day = '2026-06-16';
  const none = await run(w, (tx) => dayEndSummary(tx, w.branchId, day));
  assert.deepEqual([none.cashDeposited, none.cashDeposits], ['0', '0']);
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'CONTRA', {
      voucherDate: day,
      narration: 'Evening cash deposit',
      branchId: w.branchId,
      fromAccountId: id(w, '1010'),
      toAccountId: id(w, '1020'),
      amount: '4000',
      sourceType: 'sales.shift',
      sourceId: uuidv7(),
      postNow: true,
    }),
  );
  const some = await run(w, (tx) => dayEndSummary(tx, w.branchId, day));
  assert.deepEqual([some.cashDeposited, some.cashDeposits], ['4000.0000', '1']);
});
