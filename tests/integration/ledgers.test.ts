import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { withTenant, uuidv7, writeAudit } from '#kernel';
import { postJournal } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

let db: TestDb;
let W: World;
let Locked: World;
before(async () => {
  db = await createTestDb();
  W = await seedWorld(db, { code: 'led' });
  Locked = await seedWorld(db, { code: 'lck', periodStatus: 'LOCKED' });
});
after(async () => {
  await db.drop();
});

const sample = (date = '2026-06-15') => ({
  journalDate: date,
  sourceType: 'test',
  sourceId: uuidv7(),
  purpose: 'T',
  lines: [
    { accountCode: '1010', debit: '100.0000' },
    { accountCode: '4010', credit: '100.0000' },
  ],
});

test('INV-03: a balanced journal posts', async () => {
  const r = await withTenant(db.app, W.ctx, (tx) => postJournal(tx, sample()));
  assert.match(r.journalId, /^[0-9a-f-]{36}$/);
});

test('INV-03: an unbalanced journal is rejected before and AT COMMIT by the database even if the application is bypassed', async () => {
  await assert.rejects(
    withTenant(db.app, W.ctx, (tx) =>
      postJournal(tx, {
        ...sample(),
        lines: [
          { accountCode: '1010', debit: '100' },
          { accountCode: '4010', credit: '90' },
        ],
      }),
    ),
    /JOURNAL_UNBALANCED/,
  );
  // bypass the application port entirely: raw SQL inserting an unbalanced journal must still fail at commit
  const jid = uuidv7();
  await assert.rejects(
    withTenant(db.app, W.ctx, async (tx) => {
      await tx.query(
        `INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose) VALUES (shared.current_tenant(), $1, '2026-06-15', $2, 'raw', $3, 'RAW')`,
        [jid, W.periodId, uuidv7()],
      );
      const acct = (await tx.query<{ id: string }>(`SELECT id::text FROM finance.account WHERE code = '1010'`)).rows[0]!.id;
      await tx.query(`INSERT INTO finance.journal_line (tenant_id, id, journal_id, account_id, debit) VALUES (shared.current_tenant(), $1, $2, $3, 50)`, [
        uuidv7(),
        jid,
        acct,
      ]);
    }),
    /JOURNAL_(TOO_FEW_LINES|UNBALANCED)/,
  );
});

test('INV-09: posting into a LOCKED period is rejected', async () => {
  await assert.rejects(
    withTenant(db.app, Locked.ctx, (tx) => postJournal(tx, sample())),
    /PERIOD_LOCKED/,
  );
});

test('NO_FINANCIAL_YEAR: a date outside every configured financial year (M03) is rejected', async () => {
  await assert.rejects(
    withTenant(db.app, W.ctx, (tx) => postJournal(tx, sample('2031-01-01'))),
    /NO_FINANCIAL_YEAR/,
  );
});

test('INV-03: one journal per (source, purpose) — double posting is blocked', async () => {
  const s = sample();
  await withTenant(db.app, W.ctx, (tx) => postJournal(tx, s));
  await assert.rejects(
    withTenant(db.app, W.ctx, (tx) => postJournal(tx, s)),
    /DUPLICATE|unique/i,
  );
});

test('INV-02/03: ledgers are append-only — app role lacks UPDATE/DELETE, and triggers block even the superuser', async () => {
  await assert.rejects(
    withTenant(db.app, W.ctx, (tx) => tx.query(`UPDATE finance.journal_line SET debit = debit + 1`)),
    /permission denied/i,
  );
  await assert.rejects(
    withTenant(db.app, W.ctx, (tx) => tx.query(`DELETE FROM inventory.stock_movement`)),
    /permission denied/i,
  );
  await assert.rejects(db.admin.query(`UPDATE inventory.stock_movement SET qty_base = qty_base + 1`), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM finance.journal`), /IMMUTABLE_RECORD/);
  // row-level triggers only fire when a row exists, so create an audit event first
  await withTenant(db.app, W.ctx, (tx) => writeAudit(tx, { action: 'test.audit', targetType: 'test' }));
  await assert.rejects(db.admin.query(`UPDATE shared.audit_event SET action = 'x'`), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM shared.audit_event`), /IMMUTABLE_RECORD/);
});

test('negative stock is blocked by database CHECK constraints (ADR-A7 default)', async () => {
  await assert.rejects(
    withTenant(db.app, W.ctx, (tx) => tx.query(`UPDATE inventory.stock_balance SET on_hand = -1 WHERE batch_id = $1`, [W.batchOld])),
    /stock_non_negative|reserved_valid/i,
  );
});
