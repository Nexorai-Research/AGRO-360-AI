import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { FULL_ACCESS, accountBalance, listJournals, partyBalance, postJournal, reverseJournalById, trialBalance } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 section 19: one franchise cannot read, post into, reverse or total another franchise's books; with no tenant context nothing is visible.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const D = '2026-06-15';
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `RAW:${(e as Error).message}`;
  }
  return 'OK';
};

test("journals, party balances, account balances and the trial balance of one franchise are invisible to another; posting with another franchise's account or reversing its journal fails", async () => {
  const a = await seedWorld(db, { code: 'p10xa' });
  const b = await seedWorld(db, { code: 'p10xb' });
  const customer = uuidv7();
  const sA = uuidv7();
  await run(a, (tx) =>
    postJournal(tx, {
      journalDate: D,
      sourceType: 'credit.receipt',
      sourceId: sA,
      purpose: 'SECRET',
      lines: [
        { accountCode: '1100', debit: '5000', partyType: 'CUSTOMER', partyId: customer },
        { accountCode: '4910', credit: '5000' },
      ],
    }),
  );
  const jA = (await db.admin.query(`SELECT id::text FROM finance.journal WHERE tenant_id = $1 AND source_id = $2`, [a.tenantId, sA])).rows[0].id as string;
  const accA = (await db.admin.query(`SELECT id::text FROM finance.account WHERE tenant_id = $1 AND code = '1010'`, [a.tenantId])).rows[0].id as string;

  assert.equal(Number(await run(b, (tx) => partyBalance(tx, 'CUSTOMER', customer))), 0);
  assert.equal(Number(await run(b, (tx) => accountBalance(tx, '1100'))), 0);
  assert.equal(Number(await run(a, (tx) => accountBalance(tx, '1100'))), 5000);
  const seen = await run(b, (tx) => tx.query(`SELECT count(*)::int AS n FROM finance.journal_line`));
  assert.equal(seen.rows[0]!.n, 0);
  const tb = await run(b, (tx) => trialBalance(tx, FULL_ACCESS, {}));
  assert.equal(JSON.stringify(tb).includes('5000'), false);
  const list = await run(b, (tx) => listJournals(tx, FULL_ACCESS, {} as never));
  assert.equal(JSON.stringify(list).includes(sA), false);
  // B cannot post using A's account id, nor reverse A's journal
  assert.equal(
    await code(
      run(b, (tx) =>
        postJournal(tx, {
          journalDate: D,
          sourceType: 't',
          sourceId: uuidv7(),
          purpose: 'X',
          lines: [
            { accountId: accA, debit: '1' },
            { accountCode: '4910', credit: '1' },
          ],
        }),
      ),
    ),
    'ACCOUNT_NOT_FOUND',
  );
  assert.equal(await code(run(b, (tx) => reverseJournalById(tx, jA, { reason: 'trying to reverse another franchise' }))), 'NOT_FOUND');
  // a forged tenant on a raw insert is refused by row-level security, and no context shows nothing
  const forged = await run(b, (tx) =>
    tx.query(
      `INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose) VALUES ($1, $2, $3::date, $4, 't', $5, 'F')`,
      [a.tenantId, uuidv7(), D, a.periodId, uuidv7()],
    ),
  ).then(
    () => 'OK',
    (e: Error) => e.message,
  );
  assert.match(forged, /row-level security|violates|NO_PERIOD/i); // refused by RLS or, first, by the period trigger that cannot see the other franchise
  const none = await withTenant(db.app, { ...a.ctx, tenantId: '00000000-0000-0000-0000-000000000000' } as RequestContext, (tx) =>
    tx.query(`SELECT count(*)::int AS n FROM finance.journal_line`),
  );
  assert.equal(none.rows[0]!.n, 0);
});
