import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { createBankAccount, createVoucher, listAccounts, lockPeriod, reverseVoucher, unlockPeriod } from '#finance';
import type { FinanceAccess } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-12: the audit trail of financial actions. Append-only for the application role, a content hash that can be recomputed, the actor on every financial action, source and
// author on every journal, and no full bank account number in the audit trail, the journals or the outbox. The trail is hashed per row, NOT chained (migration 0001 says chaining is scheduled);
// that limit is reported, not hidden.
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
const ACCOUNT_NO = '50100234567890';

test('financial actions leave audit rows with the actor; the trail cannot be changed; the row hash recomputes; journals name their source and author; no bank number leaks', async () => {
  const w = await seedWorld(db, { code: 'p10au' });
  await db.admin.query(`UPDATE finance.account SET is_control = true WHERE tenant_id = $1 AND code IN ('1100','1200','2010')`, [w.tenantId]);
  const accts = new Map((await run(w, (tx) => listAccounts(tx))).map((a) => [a.code, a]));
  const bank = await run(w, (tx) =>
    createBankAccount(tx, ACCESS, cipher, { bankName: 'HDFC Bank', ifsc: 'HDFC0000123', holderName: 'Demo Agro', accountNumber: ACCOUNT_NO }),
  );
  const v = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'RECEIPT', {
      voucherDate: '2026-06-15',
      narration: 'Scrap sale',
      receivedIntoAccountId: bank.accountId,
      items: [{ accountId: accts.get('4900')!.id, amount: '500' }],
      postNow: true,
    }),
  );
  await run(w, (tx) => reverseVoucher(tx, v.id, { reason: 'entered on the wrong day' }));
  const periodId = (await db.admin.query(`SELECT id::text FROM org.accounting_period WHERE tenant_id = $1 AND label = '2026-06'`, [w.tenantId])).rows[0]!
    .id as string;
  await run(w, (tx) => lockPeriod(tx, periodId, { reason: 'month end close for June' }));
  await run(w, (tx) => unlockPeriod(tx, periodId, { reason: 'a correcting entry is needed in June' }));

  const rows = (
    await db.admin.query(`SELECT action, actor_id::text, row_hash IS NOT NULL AS hashed FROM shared.audit_event WHERE tenant_id = $1`, [w.tenantId])
  ).rows;
  const byAction = new Map(rows.map((r) => [r.action as string, r]));
  for (const a of ['org.period.lock', 'org.period.unlock']) {
    assert.ok(byAction.has(a), `${a} is audited`);
    assert.equal(byAction.get(a)!.actor_id, w.ctx.actorId, `${a} names the actor`);
    assert.equal(byAction.get(a)!.hashed, true);
  }
  assert.ok(
    rows.some((r) => String(r.action).startsWith('finance.voucher')),
    'voucher actions are audited',
  );

  // append-only for the application role (it has no UPDATE, DELETE or TRUNCATE), and the trigger refuses even a privileged role
  for (const sql of [`UPDATE shared.audit_event SET action = 'x'`, `DELETE FROM shared.audit_event`, `TRUNCATE shared.audit_event`]) {
    const msg = await run(w, (tx) => tx.query(sql)).then(
      () => 'OK',
      (e: Error) => e.message,
    );
    assert.notEqual(msg, 'OK', sql);
  }
  for (const sql of [`UPDATE shared.audit_event SET action = 'x'`, `DELETE FROM shared.audit_event`]) {
    const msg = await db.admin.query(sql).then(
      () => 'OK',
      (e: Error) => e.message,
    );
    assert.notEqual(msg, 'OK', `even the owner: ${sql}`);
  }
  // the stored hash equals a fresh computation over the row
  const bad = await db.admin.query(
    `SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND row_hash IS DISTINCT FROM sha256(convert_to(
       coalesce(tenant_id::text,'') || '|' || id::text || '|' || coalesce(actor_id::text,'') || '|' || action || '|' || target_type || '|' || coalesce(target_id::text,'') || '|' || outcome || '|' || coalesce(detail::text,'') || '|' || at::text, 'UTF8'))`,
    [w.tenantId],
  );
  assert.equal(bad.rows[0]!.n, 0, 'every audit row hash recomputes');

  // every journal has a source, a purpose and an author
  const loose = await db.admin.query(
    `SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND (source_type IS NULL OR source_id IS NULL OR purpose IS NULL OR created_by IS NULL)`,
    [w.tenantId],
  );
  assert.equal(loose.rows[0]!.n, 0);
  const journals = (await db.admin.query(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1`, [w.tenantId])).rows[0]!.n as number;
  assert.ok(journals >= 2, 'the voucher and its reversal are journals');

  // the full account number is in none of the audit rows, journals, vouchers or outbox events
  for (const [table, col] of [
    ['shared.audit_event', 'detail::text'],
    ['finance.journal', 'narration'],
    ['shared.outbox_message', 'payload::text'],
  ] as const) {
    const leak = await db.admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1 AND coalesce(${col}, '') LIKE $2`, [
      w.tenantId,
      `%${ACCOUNT_NO}%`,
    ]);
    assert.equal(leak.rows[0]!.n, 0, `${table} holds no full bank account number`);
  }
  void uuidv7;
});

test('retention: a posted voucher and its lines cannot be deleted or edited by the application role (no purge reaches accounting records)', async () => {
  const w = await seedWorld(db, { code: 'p10rt' });
  await db.admin.query(`UPDATE finance.account SET is_control = true WHERE tenant_id = $1 AND code IN ('1100','1200','2010')`, [w.tenantId]);
  const accts = new Map((await run(w, (tx) => listAccounts(tx))).map((a) => [a.code, a]));
  const bank = await run(w, (tx) =>
    createBankAccount(tx, ACCESS, cipher, { bankName: 'HDFC Bank', ifsc: 'HDFC0000123', holderName: 'Demo Agro', accountNumber: '50100234567891' }),
  );
  const v = await run(w, (tx) =>
    createVoucher(tx, ACCESS, 'RECEIPT', {
      voucherDate: '2026-06-15',
      narration: 'Scrap sale',
      receivedIntoAccountId: bank.accountId,
      items: [{ accountId: accts.get('4900')!.id, amount: '500' }],
      postNow: true,
    }),
  );
  const before = async () =>
    JSON.stringify([
      (await db.admin.query(`SELECT count(*)::int AS n FROM finance.voucher WHERE tenant_id = $1`, [w.tenantId])).rows[0]!.n,
      (await db.admin.query(`SELECT count(*)::int AS n FROM finance.voucher_line WHERE tenant_id = $1`, [w.tenantId])).rows[0]!.n,
    ]);
  const snap = await before();
  for (const sql of [
    `DELETE FROM finance.voucher_line WHERE voucher_id = '${v.id}'`,
    `DELETE FROM finance.voucher WHERE id = '${v.id}'`,
    `UPDATE finance.voucher SET narration = 'changed' WHERE id = '${v.id}'`,
    `UPDATE finance.voucher_line SET amount = 1 WHERE voucher_id = '${v.id}'`,
  ]) {
    const msg = await run(w, (tx) => tx.query(sql)).then(
      () => 'OK',
      (e: Error) => e.message,
    );
    assert.notEqual(msg, 'OK', sql);
  }
  assert.equal(await before(), snap, 'the posted voucher is untouched');
});
