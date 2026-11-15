import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { FULL_ACCESS, balanceSheet, lockPeriod, postJournal, profitLoss, trialBalance } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-10: closing a period must not race with a posting that is already in flight. A posting that has passed the period check must be complete before the lock takes effect, and a
// posting that starts after the lock must be refused; otherwise a journal could appear in a period reported as closed.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const D = '2026-06-15';
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `RAW:${(e as Error).message}`;
  }
  return 'OK';
};
const lines = (a = '10') => [
  { accountCode: '1010', debit: a },
  { accountCode: '4910', credit: a },
];

test('locking a period waits for a posting already in flight and then refuses later ones: no journal can commit into a locked period', async () => {
  const w = await seedWorld(db, { code: 'p10p' });
  const periodId = (await db.admin.query(`SELECT id::text FROM org.accounting_period WHERE tenant_id = $1 AND label = '2026-06'`, [w.tenantId])).rows[0]
    .id as string;
  let posted!: () => void;
  const hasPosted = new Promise<void>((r) => (posted = r));
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const s1 = uuidv7();
  const inFlight = run(w, async (tx) => {
    await postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s1, purpose: 'INFLIGHT', lines: lines() });
    posted();
    await hold; // the posting transaction is still open
  });
  await hasPosted;
  let lockDone = false;
  const locking = run(w, (tx) => lockPeriod(tx, periodId, { reason: 'month end close for June' })).then(() => (lockDone = true));
  await sleep(500);
  const finishedEarly = lockDone;
  release(); // always release, so a failed assertion cannot leave a transaction open
  await inFlight;
  await locking;
  assert.equal(finishedEarly, false, 'the lock must wait for the open posting, not slip in before it commits');
  assert.equal(lockDone, true);
  // the in-flight journal made it into the period before it closed; a later one is refused
  assert.equal(
    Number((await db.admin.query(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND source_id = $2`, [w.tenantId, s1])).rows[0].n),
    1,
  );
  assert.equal(
    await code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: uuidv7(), purpose: 'LATE', lines: lines() }))),
    'PERIOD_LOCKED',
  );
});

test('parallel close attempts lock the period once; the others are refused', async () => {
  const w = await seedWorld(db, { code: 'p10q' });
  const periodId = (await db.admin.query(`SELECT id::text FROM org.accounting_period WHERE tenant_id = $1 AND label = '2026-06'`, [w.tenantId])).rows[0]
    .id as string;
  const r = await Promise.all(Array.from({ length: 5 }, () => code(run(w, (tx) => lockPeriod(tx, periodId, { reason: 'month end close for June' })))));
  assert.equal(r.filter((x) => x === 'OK').length, 1, JSON.stringify(r));
  assert.ok(
    r.every((x) => x === 'OK' || x === 'INVALID_TRANSITION'),
    JSON.stringify(r),
  );
});

test('the reports of a closed period are the same before and after the close and after later postings', async () => {
  const w = await seedWorld(db, { code: 'p10r' });
  const periodId = (await db.admin.query(`SELECT id::text FROM org.accounting_period WHERE tenant_id = $1 AND label = '2026-06'`, [w.tenantId])).rows[0]
    .id as string;
  for (const [i, amt] of ['1200', '350.50', '99.99'].entries())
    await run(w, (tx) => postJournal(tx, { journalDate: `2026-06-${10 + i}`, sourceType: 't', sourceId: uuidv7(), purpose: 'J', lines: lines(amt) }));
  const snap = async () =>
    JSON.stringify(
      await run(w, async (tx) => ({
        tb: await trialBalance(tx, FULL_ACCESS, { to: '2026-06-30' }),
        pl: await profitLoss(tx, FULL_ACCESS, { from: '2026-06-01', to: '2026-06-30' }),
        bs: await balanceSheet(tx, FULL_ACCESS, { asOn: '2026-06-30' }),
      })),
    );
  const before = await snap();
  await run(w, (tx) => lockPeriod(tx, periodId, { reason: 'month end close for June' }));
  assert.equal(await snap(), before, 'closing changes nothing in the figures');
  // a July posting and a refused back-dated June posting leave the June figures alone
  await run(w, (tx) => postJournal(tx, { journalDate: '2026-07-05', sourceType: 't', sourceId: uuidv7(), purpose: 'JULY', lines: lines('5000') }));
  assert.equal(
    await code(run(w, (tx) => postJournal(tx, { journalDate: '2026-06-20', sourceType: 't', sourceId: uuidv7(), purpose: 'BACK', lines: lines('1') }))),
    'PERIOD_LOCKED',
  );
  assert.equal(await snap(), before, 'June reproduces exactly after later activity');
});
