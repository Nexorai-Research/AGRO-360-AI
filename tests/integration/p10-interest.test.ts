import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { createCustomer } from '#customer';
import {
  createInterestRun,
  customerStatement,
  createTerm,
  getCreditAccount,
  interestFromBalanceDays,
  overdueBalanceDays,
  postInterestRun,
  setCreditLimit,
  updateCreditSettings,
} from '#credit';
import { accountBalance, partyBalance, unlockPeriod } from '#finance';
import { relayUntilEmpty } from '#outbox';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { dec, toFixed } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-06. Interest maths under the existing franchise policy (simple interest, per day on the daily overdue balance, rate / 36500, the receipt day itself still counts in full),
// and duplicate / concurrent runs and postings against a real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `RAW:${(e as Error).message}`;
  }
  return 'OK';
};
const interest = (bd: bigint, rate: string) => toFixed(interestFromBalanceDays(bd, rate), 4);

test('day counting: leap day, month end, grace, partial payment day and a payment before the window', () => {
  // due 28 Feb 2024 (a leap year), no grace: overdue from 29 Feb, so 29 Feb + 31 March days = 32
  let r = overdueBalanceDays({ amount: '2000', dueDate: '2024-02-28', entries: [] }, '2024-02-01', '2024-03-31', 0);
  assert.equal(r.days, 32);
  assert.equal(toFixed(r.balanceDays, 2), '64000.00'); // 2000 x 32
  // the same item one year earlier (no leap day): 1 March..31 March = 31 days
  r = overdueBalanceDays({ amount: '2000', dueDate: '2023-02-28', entries: [] }, '2023-02-01', '2023-03-31', 0);
  assert.equal(r.days, 31);
  // grace of 5 days: first charged day is due + 6
  r = overdueBalanceDays({ amount: '1000', dueDate: '2026-01-31', entries: [] }, '2026-01-01', '2026-02-28', 5);
  assert.equal(r.days, 23); // 31 Jan + 5 days grace: charged from 6 Feb .. 28 Feb
  // a payment of 400 on 10 Feb: that day still counts on 1000, from 11 Feb on 600
  r = overdueBalanceDays({ amount: '1000', dueDate: '2026-02-04', entries: [{ date: '2026-02-10', amount: '400' }] }, '2026-02-01', '2026-02-12', 0);
  assert.equal(toFixed(r.balanceDays, 2), String(1000 * 6 + 600 * 2).concat('.00')); // 5..10 on 1000, 11..12 on 600 -> 7200
  // paid in full before the period: nothing
  r = overdueBalanceDays({ amount: '1000', dueDate: '2026-02-04', entries: [{ date: '2026-02-02', amount: '1000' }] }, '2026-02-05', '2026-02-28', 0);
  assert.deepEqual([r.days, r.balanceDays], [0, 0n]);
  // the period starts after the due date: only the period's days count
  r = overdueBalanceDays({ amount: '500', dueDate: '2026-01-01', entries: [] }, '2026-03-01', '2026-03-31', 0);
  assert.equal(r.days, 31);
});

test('interest is exact: rate / 36500 on the sum of daily balances, 9 places inside, no float, large amounts do not overflow', () => {
  assert.equal(interest(dec('1000'), '18.25'), '0.5000'); // 1000 x 18.25 / 36500
  assert.equal(interest(dec('33800'), '12'), '11.1123'); // the figure behind the UC-163 fixture (11.11 after the 2-place rounding of the line)
  // 999,999,999,999 for 366 days at 36.5 % = 999999999999 x 366 x 36.5 / 36500
  const big = overdueBalanceDays({ amount: '999999999999', dueDate: '2023-12-31', entries: [] }, '2024-01-01', '2024-12-31', 0);
  assert.equal(big.days, 366);
  assert.equal(interest(big.balanceDays, '36.5'), '365999999999.6340'); // 999999999999 x 366 x 36.5 / 36500
});

let k = 0;
async function debtor(w: World) {
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const c = await run(w, (tx) => createCustomer(tx, { name: 'Interest Farmer', mobile: '9100000099', village: 'Wadgaon' }));
  const term = await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  await run(w, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: '50000', termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );
  await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p10-int-${++k}`,
      branchId: w.branchId,
      invoiceDate: '2026-06-15',
      tenders: [],
      customerId: c.id,
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
  await run(w, (tx) => updateCreditSettings(tx, { interestEnabled: true, interestRatePa: '12', interestGraceDays: 0 }, 1));
  return c;
}

test('concurrent interest runs for one period create one draft; concurrent approvals post one set of notes, one journal and one receivable', async () => {
  const w = await seedWorld(db, { code: 'p10i', stockOld: '40', stockNew: '40' });
  const c = await debtor(w);
  const made = await Promise.all(Array.from({ length: 6 }, () => code(run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' })))));
  assert.equal(made.filter((x) => x === 'OK').length, 1, JSON.stringify(made));
  assert.ok(
    made.every((x) => x === 'OK' || x === 'INTEREST_PERIOD_TAKEN'),
    JSON.stringify(made),
  );
  const runId = (await db.admin.query(`SELECT id::text FROM credit.interest_run WHERE tenant_id = $1 AND status = 'DRAFT'`, [w.tenantId])).rows[0].id as string;
  // nothing in the ledger until a person approves
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '4910'))), 0);
  const posted = await Promise.all(Array.from({ length: 6 }, () => code(run(w, (tx) => postInterestRun(tx, runId, undefined, { date: '2026-08-01' })))));
  assert.equal(posted.filter((x) => x === 'OK').length, 1, JSON.stringify(posted));
  assert.ok(
    posted.every((x) => x === 'OK' || x === 'RUN_NOT_DRAFT'),
    JSON.stringify(posted),
  );
  const j = await db.admin.query(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND purpose = 'INTEREST'`, [w.tenantId]);
  const rc = await db.admin.query(`SELECT count(*)::int AS n FROM credit.receivable WHERE tenant_id = $1 AND doc_type = 'INTEREST' AND customer_id = $2`, [
    w.tenantId,
    c.id,
  ]);
  assert.deepEqual([j.rows[0].n, rc.rows[0].n], [1, 1]);
  // 16 overdue days (16..31 July) on 2360 at 12 % = 12.41, a credit balance on the income account
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '4910'))), -12.41);
});

test('approving interest into a locked period is refused and the run stays a draft with nothing posted', async () => {
  const w = await seedWorld(db, { code: 'p10j', stockOld: '40', stockNew: '40' });
  await debtor(w);
  const r = await run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' }));
  await db.admin.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), lock_reason = 'closed for the audit test' WHERE tenant_id = $1 AND label = '2026-08'`,
    [w.tenantId],
  );
  assert.equal(await code(run(w, (tx) => postInterestRun(tx, r.id, undefined, { date: '2026-08-01' }))), 'PERIOD_LOCKED');
  const st = await db.admin.query(`SELECT status FROM credit.interest_run WHERE id = $1`, [r.id]);
  assert.equal(st.rows[0].status, 'DRAFT');
  assert.equal(
    Number((await db.admin.query(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND purpose = 'INTEREST'`, [w.tenantId])).rows[0].n),
    0,
  );
});

test('the customer statement keeps principal and interest on separate lines, interest carries its debit note number, and the closing balance equals the ledger', async () => {
  const w = await seedWorld(db, { code: 'p10k', stockOld: '40', stockNew: '40' });
  const c = await debtor(w);
  const r = await run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' }));
  await run(w, (tx) => postInterestRun(tx, r.id, undefined, { date: '2026-08-01' }));
  const st = await run(w, (tx) => customerStatement(tx, c.id, { from: '2026-06-01', to: '2026-08-31' }));
  const sale = st.lines.filter((l) => l.purpose === 'SALE');
  const intr = st.lines.filter((l) => l.purpose === 'INTEREST');
  assert.equal(sale.length, 1);
  assert.equal(intr.length, 1);
  assert.equal(Number(sale[0]!.debit), 2360, 'principal as sold');
  assert.equal(Number(intr[0]!.debit), 12.41, 'interest on its own line');
  assert.match(intr[0]!.document ?? '', /\S/, 'the interest line names its debit note');
  assert.notEqual(intr[0]!.label, sale[0]!.label);
  assert.equal(Number(st.closing), 2360 + 12.41);
  assert.equal(Number(st.closing), Number(await run(w, (tx) => partyBalance(tx, 'CUSTOMER', c.id))), 'the statement closes on the books');
});

test('finance events: a failed approval writes no event, a successful one writes exactly one with ids and totals only; a publisher failure loses nothing; a consumer that crashes mid-way and is redelivered applies the event once', async () => {
  const w = await seedWorld(db, { code: 'p10ev', stockOld: '40', stockNew: '40' });
  await debtor(w);
  const r = await run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' }));
  const events = () =>
    db.admin
      .query(`SELECT id::text, payload, published_at FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'InterestPosted' ORDER BY created_at`, [
        w.tenantId,
      ])
      .then((x) => x.rows);
  // a failed approval (period locked) leaves no event
  await db.admin.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), lock_reason = 'closed for the audit test' WHERE tenant_id = $1 AND label = '2026-08'`,
    [w.tenantId],
  );
  assert.equal(await code(run(w, (tx) => postInterestRun(tx, r.id, undefined, { date: '2026-08-01' }))), 'PERIOD_LOCKED');
  assert.equal((await events()).length, 0);
  const augId = (await db.admin.query(`SELECT id::text FROM org.accounting_period WHERE tenant_id = $1 AND label = '2026-08'`, [w.tenantId])).rows[0]!
    .id as string;
  await run(w, (tx) => unlockPeriod(tx, augId, { reason: 'reopened to post the interest run' }));
  await run(w, (tx) => postInterestRun(tx, r.id, undefined, { date: '2026-08-01' }));
  const ev = await events();
  assert.equal(ev.length, 1);
  assert.deepEqual(Object.keys(ev[0]!.payload).sort(), ['runId', 'total']);
  assert.equal(ev[0]!.published_at, null, 'business code never marks an event published');

  // the publisher fails: the event stays, unpublished, and goes out on the next pass
  const failed = await relayUntilEmpty(db.relay, async () => Promise.reject(new Error('queue down')), { backoffBaseSeconds: 0, maxAttempts: 50 }, 2);
  assert.ok(failed.failed >= 1 && failed.published === 0);
  assert.equal((await events())[0]!.published_at, null);
  const seen: string[] = [];
  await relayUntilEmpty(db.relay, async (m) => void seen.push(m.id), { backoffBaseSeconds: 0 });
  assert.ok(seen.includes(ev[0]!.id), 'delivered after the failure');

  // a consumer: side effect + dedup key in ONE transaction. It crashes after the side effect once; the redelivery applies it once; a duplicate delivery does nothing.
  const effect = async (crash: boolean) =>
    run(w, async (tx) => {
      const ins = await tx.query(
        `INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'p10-ledger-feed', $1) ON CONFLICT DO NOTHING`,
        [ev[0]!.id],
      );
      if (!ins.rowCount) return 'DUPLICATE';
      await tx.query(
        `INSERT INTO shared.audit_event (tenant_id, id, action, target_type, outcome) VALUES (shared.current_tenant(), $1, 'p10.consumer.applied', 'interest_run', 'SUCCESS')`,
        [uuidv7()],
      );
      if (crash) throw new Error('consumer crashed after the side effect');
      return 'APPLIED';
    });
  await effect(true).catch(() => undefined);
  const applied = () =>
    db.admin
      .query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'p10.consumer.applied'`, [w.tenantId])
      .then((x) => x.rows[0]!.n as number);
  assert.equal(await applied(), 0, 'the crash rolled back both the side effect and the dedup key');
  assert.equal(await effect(false), 'APPLIED');
  assert.equal(await effect(false), 'DUPLICATE');
  assert.equal(await applied(), 1);
});
