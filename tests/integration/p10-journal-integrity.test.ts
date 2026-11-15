import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { postJournal, reverseJournal } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-02: the double-entry engine against a real PostgreSQL. Balanced, unbalanced, empty, duplicate, invalid-account, invalid-period, over-precise and concurrent submissions;
// immutability for the application role; atomic failure.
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
const jrnCount = async (w: World, sourceId: string) =>
  Number((await db.admin.query(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND source_id = $2`, [w.tenantId, sourceId])).rows[0].n);
const two = (a = '100', b = a) => [
  { accountCode: '1010', debit: a },
  { accountCode: '4910', credit: b },
];

test('unbalanced, empty and single-line journals are refused with a domain error and leave nothing behind', async () => {
  const w = await seedWorld(db, { code: 'p10a' });
  const s1 = uuidv7();
  assert.equal(
    await code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s1, purpose: 'X', lines: two('100', '99.9999') }))),
    'JOURNAL_UNBALANCED',
  );
  assert.equal(await code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s1, purpose: 'X', lines: [] }))), 'JOURNAL_UNBALANCED');
  assert.equal(
    await code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s1, purpose: 'X', lines: [{ accountCode: '1010', debit: '5' }] }))),
    'JOURNAL_UNBALANCED',
  );
  assert.equal(await jrnCount(w, s1), 0);
});

test('negative amounts, a line with both sides and a zero line are refused', async () => {
  const w = await seedWorld(db, { code: 'p10b' });
  const s = uuidv7();
  const post = (lines: { accountCode: string; debit?: string; credit?: string }[]) =>
    code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s, purpose: 'X', lines })));
  assert.notEqual(
    await post([
      { accountCode: '1010', debit: '-10' },
      { accountCode: '4910', credit: '-10' },
    ]),
    'OK',
  );
  assert.notEqual(
    await post([
      { accountCode: '1010', debit: '10', credit: '10' },
      { accountCode: '4910', credit: '10', debit: '10' },
    ]),
    'OK',
  );
  assert.notEqual(
    await post([
      { accountCode: '1010', debit: '0' },
      { accountCode: '4910', credit: '0' },
    ]),
    'OK',
  );
  assert.equal(await jrnCount(w, s), 0);
});

test('an amount finer than the ledger precision is refused, never rounded line by line into a different journal', async () => {
  const w = await seedWorld(db, { code: 'p10c' });
  const s = uuidv7();
  // raw sums balance (1.00005 = 0.50002 + 0.50003) but each line rounded to 4 places would give 1.0001 against 1.0000
  const c = await code(
    run(w, (tx) =>
      postJournal(tx, {
        journalDate: D,
        sourceType: 't',
        sourceId: s,
        purpose: 'X',
        lines: [
          { accountCode: '1010', debit: '1.00005' },
          { accountCode: '4910', credit: '0.50002' },
          { accountCode: '4910', credit: '0.50003' },
        ],
      }),
    ),
  );
  console.log('PRECISION_CODE', c);
  assert.notEqual(c, 'OK', 'a journal whose lines are rounded differently from what the caller sent must not post');
  assert.equal(await jrnCount(w, s), 0);
  const lines = await db.admin.query(
    `SELECT debit::text, credit::text FROM finance.journal_line WHERE tenant_id = $1 AND journal_id IN (SELECT id FROM finance.journal WHERE source_id = $2)`,
    [w.tenantId, s],
  );
  assert.equal(lines.rowCount, 0);
});

test('unknown and inactive accounts and a locked period are refused', async () => {
  const w = await seedWorld(db, { code: 'p10d' });
  const s = uuidv7();
  assert.equal(
    await code(
      run(w, (tx) =>
        postJournal(tx, {
          journalDate: D,
          sourceType: 't',
          sourceId: s,
          purpose: 'X',
          lines: [
            { accountCode: '9999', debit: '1' },
            { accountCode: '4910', credit: '1' },
          ],
        }),
      ),
    ),
    'ACCOUNT_NOT_FOUND',
  );
  await db.admin.query(`UPDATE finance.account SET active = false WHERE tenant_id = $1 AND code = '1010'`, [w.tenantId]);
  assert.equal(await code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s, purpose: 'X', lines: two() }))), 'ACCOUNT_NOT_FOUND');
  await db.admin.query(`UPDATE finance.account SET active = true WHERE tenant_id = $1 AND code = '1010'`, [w.tenantId]);
  await db.admin.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), lock_reason = 'closed for the audit test' WHERE tenant_id = $1 AND label = '2026-06'`,
    [w.tenantId],
  );
  assert.equal(await code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s, purpose: 'X', lines: two() }))), 'PERIOD_LOCKED');
  assert.equal(
    await code(run(w, (tx) => postJournal(tx, { journalDate: '2031-01-01', sourceType: 't', sourceId: s, purpose: 'X', lines: two() }))),
    'NO_FINANCIAL_YEAR',
  );
  assert.equal(await jrnCount(w, s), 0);
});

test('a journal for one source and purpose posts once: 12 parallel submissions leave exactly one journal and the others fail cleanly', async () => {
  const w = await seedWorld(db, { code: 'p10e' });
  const s = uuidv7();
  const results = await Promise.all(
    Array.from({ length: 12 }, () =>
      code(run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s, purpose: 'DUP', lines: two('250') }))),
    ),
  );
  console.log('DUP_CODES', JSON.stringify([...new Set(results)]));
  assert.equal(results.filter((r) => r === 'OK').length, 1, JSON.stringify(results));
  assert.equal(await jrnCount(w, s), 1);
  const l = await db.admin.query(
    `SELECT count(*)::int AS n FROM finance.journal_line WHERE tenant_id = $1 AND journal_id IN (SELECT id FROM finance.journal WHERE source_id = $2)`,
    [w.tenantId, s],
  );
  assert.equal(l.rows[0].n, 2);
});

test('a posted journal cannot be changed or deleted by the application role, and a raw unbalanced insert fails at commit', async () => {
  const w = await seedWorld(db, { code: 'p10f' });
  const s = uuidv7();
  await run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s, purpose: 'IMM', lines: two('75') }));
  const attempts = [
    `UPDATE finance.journal SET narration = 'edited' WHERE source_id = '${s}'`,
    `DELETE FROM finance.journal WHERE source_id = '${s}'`,
    `UPDATE finance.journal_line SET debit = 1 WHERE debit = 75`,
    `DELETE FROM finance.journal_line WHERE debit = 75`,
    `TRUNCATE finance.journal_line`,
  ];
  for (const sql of attempts) {
    const msg = await run(w, (tx) => tx.query(sql)).then(
      () => 'OK',
      (e: Error) => e.message,
    );
    assert.notEqual(msg, 'OK', sql);
  }
  assert.equal(await jrnCount(w, s), 1);
  // raw insert of a one-sided journal, committed through the application role
  const jid = uuidv7();
  const raw = await run(w, async (tx) => {
    const p = await tx.query(`SELECT id::text FROM finance.fiscal_period LIMIT 1`);
    await tx.query(
      `INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose) VALUES (shared.current_tenant(), $1, $2::date, $3, 't', $4, 'RAW')`,
      [jid, D, p.rows[0]!.id, uuidv7()],
    );
    const a = await tx.query(`SELECT id::text FROM finance.account WHERE code = '1010'`);
    await tx.query(
      `INSERT INTO finance.journal_line (tenant_id, id, journal_id, account_id, debit, credit) VALUES (shared.current_tenant(), $1, $2, $3, 10, 0)`,
      [uuidv7(), jid, a.rows[0]!.id],
    );
  }).then(
    () => 'OK',
    (e: Error) => e.message,
  );
  assert.match(raw, /JOURNAL_/);
  assert.equal(Number((await db.admin.query(`SELECT count(*)::int AS n FROM finance.journal WHERE id = $1`, [jid])).rows[0].n), 0);
});

test('a failure after the journal was written rolls the whole transaction back (no partial journal)', async () => {
  const w = await seedWorld(db, { code: 'p10g' });
  const s = uuidv7();
  await run(w, async (tx) => {
    await postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s, purpose: 'ATOM', lines: two('10') });
    throw new Error('boom after posting');
  }).catch(() => undefined);
  assert.equal(await jrnCount(w, s), 0);
});

test('a reversal is a linked, swapped journal posted once; the original stays and a second reversal is refused', async () => {
  const w = await seedWorld(db, { code: 'p10h' });
  const s = uuidv7();
  await run(w, (tx) => postJournal(tx, { journalDate: D, sourceType: 't', sourceId: s, purpose: 'ORIG', lines: two('40') }));
  const r1 = await run(w, (tx) => reverseJournal(tx, { sourceType: 't', sourceId: s, purpose: 'ORIG', reversePurpose: 'REV', journalDate: D }));
  assert.ok(r1);
  // one reversal per journal (database unique index on reverses_id)
  assert.notEqual(
    await code(run(w, (tx) => reverseJournal(tx, { sourceType: 't', sourceId: s, purpose: 'ORIG', reversePurpose: 'REV2', journalDate: D }))),
    'OK',
  );
  const sum = await db.admin.query(
    `SELECT sum(debit)::text AS d, sum(credit)::text AS c, count(*)::int AS n FROM finance.journal_line WHERE tenant_id = $1 AND journal_id IN (SELECT id FROM finance.journal WHERE source_id = $2)`,
    [w.tenantId, s],
  );
  assert.equal(sum.rows[0].n, 4);
  assert.equal(Number(sum.rows[0].d), Number(sum.rows[0].c));
});
