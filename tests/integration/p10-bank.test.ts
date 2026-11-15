import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { createBankAccount, createVoucher, importStatement, listAccounts, listLines, matchManually, unmatch } from '#finance';
import type { FinanceAccess } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-08: a book entry is matched to one statement line only, also when two people match at once; unmatched lines stay visible; every match and unmatch is audited. No bank is contacted:
// the statement is a CSV file the test writes.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const ACCESS: FinanceAccess = { scope: [], perms: ['finance.voucher.restricted'] };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const cipher = { encrypt: (b: Uint8Array) => Buffer.concat([Buffer.from('enc:'), Buffer.from(b)]) };
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `RAW:${(e as Error).message}`;
  }
  return 'OK';
};

test('two statement lines of the same amount cannot both take one book entry, also in parallel; the loser stays unmatched and visible', async () => {
  const w = await seedWorld(db, { code: 'p10b' });
  await db.admin.query(`UPDATE finance.account SET is_control = true WHERE tenant_id = $1 AND code IN ('1100','1200','2010')`, [w.tenantId]);
  const accts = new Map((await run(w, (tx) => listAccounts(tx))).map((a) => [a.code, a]));
  const bank = await run(w, (tx) =>
    createBankAccount(tx, ACCESS, cipher, { bankName: 'HDFC Bank', ifsc: 'HDFC0000123', holderName: 'Demo Agro', accountNumber: '50100234567890' }),
  );
  // one receipt of 500 in the books ...
  await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'RECEIPT', {
      voucherDate: '2026-06-15',
      narration: 'Scrap sale',
      receivedIntoAccountId: bank.accountId,
      items: [{ accountId: accts.get('4900')!.id, amount: '500' }],
      postNow: true,
    }),
  );
  // ... and TWO statement lines of 500 on other days (so the automatic same-date rule does not take them)
  const csv = 'Date,Narration,Reference,Withdrawal,Deposit,Balance\n20/06/2026,NEFT one,,,500.00,500.00\n21/06/2026,NEFT two,,,500.00,1000.00\n';
  const mapping = { date: 'Date', narration: 'Narration', reference: 'Reference', withdrawal: 'Withdrawal', deposit: 'Deposit', balance: 'Balance' };
  const imp = await run(w, (tx) => importStatement(tx, ACCESS, { bankAccountId: bank.id, fileName: 'june.csv', csv, mapping }));
  assert.equal(imp.imported, 2);
  const lines = await run(w, (tx) => listLines(tx, ACCESS, { bankAccountId: bank.id }));
  const open = lines.filter((l) => l.status !== 'MATCHED');
  assert.equal(open.length, 2, 'nothing was matched automatically');
  const entry = (
    await db.admin.query(`SELECT jl.id::text FROM finance.journal_line jl WHERE jl.tenant_id = $1 AND jl.account_id = $2 AND jl.debit = 500`, [
      w.tenantId,
      bank.accountId,
    ])
  ).rows[0]!.id as string;
  const r = await Promise.all(open.map((l) => code(run(w, (tx) => matchManually(tx, ACCESS, l.id, { journalLineId: entry })))));
  assert.equal(r.filter((x) => x === 'OK').length, 1, JSON.stringify(r));
  assert.ok(
    r.every((x) => x === 'OK' || !x.startsWith('RAW:')),
    `the loser must get a clear domain error, not a raw database error: ${JSON.stringify(r)}`,
  );
  const after = await run(w, (tx) => listLines(tx, ACCESS, { bankAccountId: bank.id }));
  assert.equal(after.filter((l) => l.status === 'MATCHED').length, 1);
  assert.equal(after.filter((l) => l.status !== 'MATCHED').length, 1, 'the unmatched line stays visible');
  // the match is audited, and taking it back is too
  const matched = after.find((l) => l.status === 'MATCHED')!;
  await run(w, (tx) => unmatch(tx, ACCESS, matched.id));
  const audits = (
    await db.admin.query(`SELECT action FROM shared.audit_event WHERE tenant_id = $1 AND action LIKE 'finance.bankrec.%' ORDER BY at`, [w.tenantId])
  ).rows.map((x) => x.action as string);
  assert.ok(audits.includes('finance.bankrec.match') && audits.includes('finance.bankrec.unmatch'), JSON.stringify(audits));
});
