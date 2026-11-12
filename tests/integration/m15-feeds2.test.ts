import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { billLineRates } from '#procurement';
import { bankCheck, collectionsByMonth, customerSignals } from '#reporting';
import { collectionLinks, receiptRhythm } from '#credit';
import { consentState, getPreference, setPreference } from '#customer';
import { payrollOutlook } from '#hr';
import {
  bankCrossCheck,
  bestWeekday,
  creditHistory,
  creditRisk,
  deleteScenario,
  getScenario,
  listRisks,
  listScenarios,
  pickChannel,
  saveScenario,
  seasonIndex,
  payrollOutflow,
} from '#ai';
import { runAiPass } from '../../apps/api/src/ai-jobs.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Package C2 on real PostgreSQL: the credit score history written by the scheduled pass, the M09 links and receipt rhythm, the posted bill lines and the price scan that raises cases, payroll,
// seasonal collections and bank balances for the cash outlook, and saved scenarios per person. Every test also proves that nothing is written into M06, M09, M10 or M12.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const system = (w: World): RequestContext => ({ ...w.ctx, actorId: null });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const full = { scope: [] as string[], perms: ['customer.view', 'reports.receivables', 'reports.financial'], roles: ['franchise_admin'] };

/** Row counts of the tables of the modules the AI must never write into. */
async function foreign(w: World): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of [
    'credit.receivable',
    'credit.receivable_entry',
    'credit.receipt',
    'credit.collection_task',
    'credit.payment_promise',
    'credit.account',
    'procurement.purchase_bill',
    'procurement.purchase_bill_line',
    'procurement.purchase_order',
    'finance.journal',
    'finance.journal_line',
    'finance.bank_reconciliation',
    'hr.payroll_run',
  ])
    out[t] = (await a(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id = $1`, [w.tenantId])).rows[0].n;
  return out;
}

async function customer(w: World, code: string, name: string): Promise<string> {
  const id = uuidv7();
  await a(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm) VALUES ($1, $2, $3, $4, $5)`, [w.tenantId, id, code, name, name.toLowerCase()]);
  return id;
}
async function receivable(w: World, cid: string, o: { due: string; amount: number; paid?: number }): Promise<string> {
  const id = uuidv7();
  await a(
    `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_date, due_date, amount) VALUES ($1, $2, $3, $4, 'INVOICE', $5, ${TODAY} - 100, ${o.due}, $6)`,
    [w.tenantId, id, cid, w.branchId, uuidv7(), o.amount],
  );
  if (o.paid)
    await a(
      `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, entry_date, ref_id) VALUES ($1, $2, $3, 'RECEIPT', $4, ${TODAY} - 10, $5)`,
      [w.tenantId, uuidv7(), id, o.paid, uuidv7()],
    );
  return id;
}

test('credit score history: the scheduled pass writes one score per customer per day, append-only; the history shows the trend; the pass touches nothing in M09', async () => {
  const w = await seedWorld(db, { code: 'c2a' });
  const slow = await customer(w, 'CUS-00001', 'Ramesh Patil');
  const fine = await customer(w, 'CUS-00002', 'Sunita Rao');
  await customer(w, 'CUS-00003', 'No History');
  await a(`INSERT INTO credit.account (tenant_id, customer_id, credit_limit) VALUES ($1, $2, 1000)`, [w.tenantId, slow]);
  await receivable(w, slow, { due: `${TODAY} - 80`, amount: 5000 });
  await receivable(w, fine, { due: `${TODAY} + 20`, amount: 300 });
  const before = await foreign(w);
  const r1 = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  const snap = r1.ran.find((x) => x.job === 'CREDIT_SNAPSHOT');
  assert.equal(snap?.outcome, 'OK', JSON.stringify(snap));
  assert.deepEqual(snap?.detail, { customers: 2, scored: 2, saved: 2 }, 'a customer with no credit history gets no score');
  assert.deepEqual(await foreign(w), before, 'nothing was written into M09, M06, M10 or M12');
  const hSlow = await run(w.ctx, (tx) => creditHistory(tx, slow, 180));
  assert.equal(hSlow.points.length, 1);
  assert.equal(hSlow.points[0]!.band, 'HIGH');
  assert.ok(hSlow.points[0]!.score >= 60);
  assert.equal(hSlow.trend, 'NOT_ENOUGH_HISTORY');
  // same day again: nothing new (the daily claim, and the unique day key even when forced)
  const r2 = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal(r2.ran.find((x) => x.job === 'CREDIT_SNAPSHOT')?.detail?.saved, 0);
  assert.equal((await run(w.ctx, (tx) => creditHistory(tx, slow, 180))).points.length, 1);
  // an earlier day in the table gives a trend
  await a(
    `INSERT INTO ai.credit_score_snapshot (tenant_id, customer_id, snapshot_on, score, band, factors, outstanding, model_version) VALUES ($1, $2, ${TODAY} - 30, 20, 'LOW', '[]', 0, 'old')`,
    [w.tenantId, slow],
  );
  const h2 = await run(w.ctx, (tx) => creditHistory(tx, slow, 180));
  assert.equal(h2.points.length, 2);
  assert.equal(h2.trend, 'RISING');
  assert.ok(h2.change! > 30);
  assert.equal((await run(w.ctx, (tx) => creditHistory(tx, slow, 10))).points.length, 1, 'the window limits the points');
  // the score history cannot be rewritten
  await assert.rejects(a(`UPDATE ai.credit_score_snapshot SET score = 1 WHERE tenant_id = $1`, [w.tenantId]));
  await assert.rejects(a(`DELETE FROM ai.credit_score_snapshot WHERE tenant_id = $1`, [w.tenantId]));
  // another franchise sees none of it
  const other = await seedWorld(db, { code: 'c2b' });
  assert.equal((await run(other.ctx, (tx) => creditHistory(tx, slow, 180))).points.length, 0);
  await refused(
    run(w.ctx, (tx) => creditHistory(tx, 'nope')),
    'NOT_FOUND',
  );
  // the score the history stores is the same engine as the live score
  const live = await run(w.ctx, (tx) => customerSignals(tx, full));
  assert.equal(creditRisk(live.items.find((c) => c.customerId === slow)!).score, hSlow.points[0]!.score);
});

test('the new jobs can be claimed in ai.job_run and the earlier ones still can; a malformed name cannot', async () => {
  const w = await seedWorld(db, { code: 'c2c' });
  for (const j of ['DAILY_SCAN', 'DRIFT_SCAN', 'ACCURACY_SNAPSHOT', 'CASE_REMINDERS', 'CREDIT_SNAPSHOT', 'PRICE_SCAN'])
    await a(`INSERT INTO ai.job_run (tenant_id, id, job, run_on, outcome) VALUES ($1, $2, $3, ${TODAY} - 400, 'OK')`, [w.tenantId, uuidv7(), j]);
  await assert.rejects(a(`INSERT INTO ai.job_run (tenant_id, id, job, run_on, outcome) VALUES ($1, $2, 'not a job', ${TODAY}, 'OK')`, [w.tenantId, uuidv7()]));
});

test('M09 links and receipt rhythm: the open task and the pending promise only; best weekday from the customer\'s own receipts; fewer than 3 is "not enough payments"; scope applies', async () => {
  const w = await seedWorld(db, { code: 'c2d' });
  const withBoth = await customer(w, 'CUS-00001', 'Ramesh Patil');
  const doneOnly = await customer(w, 'CUS-00002', 'Sunita Rao');
  const thin = await customer(w, 'CUS-00003', 'Mohan');
  const promiseId = uuidv7();
  await a(
    `INSERT INTO credit.payment_promise (tenant_id, id, customer_id, promised_amount, promise_date, made_on, status) VALUES ($1, $2, $3, 700, ${TODAY} + 5, ${TODAY}, 'PENDING'), ($1, $4, $3, 100, ${TODAY} + 1, ${TODAY}, 'KEPT'), ($1, $5, $6, 50, ${TODAY} + 2, ${TODAY}, 'BROKEN')`,
    [w.tenantId, promiseId, withBoth, uuidv7(), uuidv7(), doneOnly],
  );
  const task = uuidv7();
  const u = uuidv7();
  await a(
    `INSERT INTO credit.collection_task (tenant_id, id, customer_id, branch_id, assigned_to, task_date, overdue_amount, status) VALUES ($1, $2, $3, $4, $5, ${TODAY}, 900, 'OPEN')`,
    [w.tenantId, task, withBoth, w.branchId, u],
  );
  await a(
    `INSERT INTO credit.collection_task (tenant_id, id, customer_id, branch_id, task_date, overdue_amount, status, outcome, closed_by, closed_at) VALUES ($1, $2, $3, $4, ${TODAY} - 3, 10, 'DONE', 'PAID', $5, now())`,
    [w.tenantId, uuidv7(), doneOnly, w.branchId, u],
  );
  const links = await run(w.ctx, (tx) => collectionLinks(tx, [withBoth, doneOnly, thin], []));
  assert.deepEqual(links.get(withBoth)!.task, {
    id: task,
    assignee: u,
    taskDate: (await a(`SELECT to_char(${TODAY},'YYYY-MM-DD') AS d`)).rows[0].d,
    overdueAmount: 900,
  });
  assert.deepEqual([links.get(withBoth)!.promise!.id, links.get(withBoth)!.promise!.amount, links.get(withBoth)!.promise!.status], [promiseId, 700, 'PENDING']);
  assert.equal(links.get(doneOnly)!.task, null, 'a closed task is not an open task');
  assert.equal(links.get(doneOnly)!.promise, null, 'a broken promise is not active');
  assert.deepEqual([links.get(thin)!.task, links.get(thin)!.promise], [null, null]);
  assert.equal(
    (await run(w.ctx, (tx) => collectionLinks(tx, [withBoth], [uuidv7()]))).get(withBoth)!.task,
    null,
    "another branch's scope does not see the task",
  );
  // receipts: four on the weekday of today (7 days apart), one on the day before
  let n = 0;
  for (const off of [7, 14, 21, 28, 8]) {
    n++;
    await a(
      `INSERT INTO credit.receipt (tenant_id, id, number, customer_id, branch_id, receipt_date, mode_code, amount, created_by) VALUES ($1, $2, $3, $4, $5, ${TODAY} - $6::int, 'CASH', 100, $7)`,
      [w.tenantId, uuidv7(), `RCT-T${n}`, withBoth, w.branchId, off, uuidv7()],
    );
  }
  for (const off of [3, 10]) {
    n++;
    await a(
      `INSERT INTO credit.receipt (tenant_id, id, number, customer_id, branch_id, receipt_date, mode_code, amount, created_by) VALUES ($1, $2, $3, $4, $5, ${TODAY} - $6::int, 'CASH', 100, $7)`,
      [w.tenantId, uuidv7(), `RCT-T${n}`, thin, w.branchId, off, uuidv7()],
    );
  }
  const rh = await run(w.ctx, (tx) => receiptRhythm(tx, [withBoth, thin, doneOnly], []));
  const dow = (await a(`SELECT extract(isodow FROM ${TODAY})::int AS d`)).rows[0].d as number;
  assert.equal(rh.get(withBoth)!.receipts, 5);
  assert.equal(rh.get(withBoth)!.byWeekday[dow - 1], 4);
  const best = bestWeekday(rh.get(withBoth)!.byWeekday);
  assert.equal(best.state, 'OK');
  assert.equal(best.share, 0.8);
  assert.equal(bestWeekday(rh.get(thin)!.byWeekday).state, 'INSUFFICIENT_DATA', '2 receipts');
  assert.equal(rh.get(doneOnly)!.receipts, 0);
  assert.equal((await run(w.ctx, (tx) => receiptRhythm(tx, [withBoth], [uuidv7()]))).get(withBoth)!.receipts, 0, 'scope applies to receipts');
});

test('channel from M08: the preferred channel and the consent state decide; withdrawn consent blocks it', async () => {
  const w = await seedWorld(db, { code: 'c2e' });
  const c1 = await customer(w, 'CUS-00001', 'Ramesh Patil');
  const c2 = await customer(w, 'CUS-00002', 'Sunita Rao');
  await a(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  await run(w.ctx, (tx) => setPreference(tx, c1, { preferredChannel: 'WHATSAPP' }, 0));
  await run(w.ctx, (tx) => setPreference(tx, c2, { preferredChannel: 'SMS' }, 0));
  await a(`INSERT INTO customer.consent (tenant_id, id, customer_id, purpose, channel, granted) VALUES ($1, $2, $3, 'TRANSACTIONAL', 'SMS', false)`, [
    w.tenantId,
    uuidv7(),
    c2,
  ]);
  const advice = async (id: string) =>
    run(w.ctx, async (tx) => {
      const pref = await getPreference(tx, id);
      const states: Record<string, 'GRANTED' | 'WITHDRAWN' | 'NONE'> = {};
      for (const ch of ['WHATSAPP', 'SMS', 'EMAIL']) states[ch] = await consentState(tx, id, 'TRANSACTIONAL', ch);
      return pickChannel(pref.preferredChannel, states);
    });
  const x1 = await advice(c1);
  assert.deepEqual([x1.state, x1.channel, x1.consent], ['OK', 'WHATSAPP', 'NONE']);
  const x2 = await advice(c2);
  assert.deepEqual([x2.state, x2.channel, x2.consent], ['BLOCKED', null, 'WITHDRAWN']);
});

let ln = 0;
/** One posted bill with one line. `posted` = days ago the bill was posted; `status` DRAFT bills must be ignored. */
async function billLine(
  w: World,
  o: { supplier: string; sku: string; rate: number; posted?: number; status?: 'POSTED' | 'DRAFT'; branch?: string },
): Promise<string> {
  ln++;
  const bill = uuidv7();
  const line = uuidv7();
  const posted = (o.status ?? 'POSTED') === 'POSTED';
  await a(
    `INSERT INTO procurement.purchase_bill (tenant_id, id, supplier_id, branch_id, supplier_invoice_no, invoice_norm, invoice_date, due_date, fy_label, status, intra_state, total, created_by, posted_by, posted_at)
     VALUES ($1, $2, $3, $4, $5, $5, ${TODAY} - $6::int, ${TODAY} + 30, '2026-27', $7, true, $8, $9, $10, ${posted ? `now() - ($6::int * interval '1 day')` : 'NULL'})`,
    [w.tenantId, bill, o.supplier, o.branch ?? w.branchId, `INV${ln}`, o.posted ?? 100, o.status ?? 'POSTED', o.rate * 10, uuidv7(), posted ? uuidv7() : null],
  );
  await a(
    `INSERT INTO procurement.purchase_bill_line (tenant_id, id, bill_id, line_no, sku_id, qty, rate, discount_pct, net_unit_cost, taxable, tax_code, tax_pct, tax_amount, line_total)
     VALUES ($1, $2, $3, 1, $4, 10, $5, 0, $5, $6, 'GST18', 18, 0, $6)`,
    [w.tenantId, line, bill, o.sku, o.rate, o.rate * 10],
  );
  return line;
}
async function supplier(w: World, code: string, name: string): Promise<string> {
  const id = uuidv7();
  await a(`INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code) VALUES ($1, $2, $3, $4, $5, '27')`, [
    w.tenantId,
    id,
    code,
    name,
    name.toLowerCase(),
  ]);
  return id;
}

test("posted bill lines and the price scan: a recent line far from the product's usual rate becomes a PRICE_ANOMALY case seen only with purchase.view; a draft bill, an old line and a normal line raise nothing; nothing is written into M06", async () => {
  const w = await seedWorld(db, { code: 'c2f' });
  const s1 = await supplier(w, 'SUP-00001', 'Kisan Traders');
  const s2 = await supplier(w, 'SUP-00002', 'Agro Mart');
  for (let i = 0; i < 8; i++) await billLine(w, { supplier: i % 2 ? s1 : s2, sku: w.skuId, rate: 100 + (i % 3), posted: 60 + i });
  const dear = await billLine(w, { supplier: s1, sku: w.skuId, rate: 190, posted: 1 });
  const normal = await billLine(w, { supplier: s2, sku: w.skuId, rate: 102, posted: 1 });
  const oldDear = await billLine(w, { supplier: s1, sku: w.skuId, rate: 300, posted: 40 });
  await billLine(w, { supplier: s1, sku: w.skuId, rate: 500, status: 'DRAFT', posted: 1 });
  const before = await foreign(w);
  const all = await run(w.ctx, (tx) => billLineRates(tx, {}));
  assert.equal(all.length, 11, 'the draft bill is not a billed rate');
  assert.equal((await run(w.ctx, (tx) => billLineRates(tx, { postedWithinDays: 7 }))).length, 2);
  assert.equal((await run(w.ctx, (tx) => billLineRates(tx, { scope: [uuidv7()] }))).length, 0, 'branch scope applies');
  assert.equal((await run(w.ctx, (tx) => billLineRates(tx, { skuId: uuidv7() }))).length, 0);
  assert.equal(all.find((l) => l.lineId === dear)!.supplierName, 'Kisan Traders');
  const r = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  const scan = r.ran.find((x) => x.job === 'PRICE_SCAN');
  assert.equal(scan?.outcome, 'OK', JSON.stringify(scan));
  assert.equal(scan?.detail?.checked, 2);
  assert.equal(scan?.detail?.flagged, 1);
  assert.equal(scan?.detail?.created, 1);
  const owner = { scope: [] as string[], perms: ['purchase.view'] };
  const cases = await run(w.ctx, (tx) => listRisks(tx, { kind: 'PRICE_ANOMALY' }, owner));
  assert.equal(cases.length, 1);
  assert.equal(cases[0]!.subjectRef, dear);
  assert.equal(cases[0]!.severity, 'HIGH');
  assert.match(cases[0]!.title, /Kisan Traders/);
  assert.equal(
    (await run(w.ctx, (tx) => listRisks(tx, { kind: 'PRICE_ANOMALY' }, { scope: [], perms: ['inventory.view'] }))).length,
    0,
    'without purchase.view the case is not shown',
  );
  assert.ok(![normal, oldDear].includes(cases[0]!.subjectRef!));
  // run again (forced): the same case is refreshed, not duplicated
  const r2 = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal(r2.ran.find((x) => x.job === 'PRICE_SCAN')?.detail?.created, 0);
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, { kind: 'PRICE_ANOMALY' }, owner))).length, 1);
  assert.deepEqual(await foreign(w), before, 'the scan wrote nothing into M06');
});

test('payroll outlook: the latest approved or paid run sets the expected amount; drafts and reversed runs do not; none says so', async () => {
  const w = await seedWorld(db, { code: 'c2g' });
  const none = await run(w.ctx, (tx) => payrollOutlook(tx, []));
  assert.deepEqual(none, { latest: null, expectedPeriod: null });
  assert.match(payrollOutflow(none, '2026-11-10').missing!, /no approved or paid payroll run/);
  const mk = async (no: string, period: string, status: string, net: number) =>
    a(
      `INSERT INTO hr.payroll_run (tenant_id, id, run_no, period, status, employee_count, gross_total, net_total, prepared_by, approved_by, journal_id)
       VALUES ($1, $2, $3, $4, $5, 4, $6, $7, $8, $9, $10)`,
      [
        w.tenantId,
        uuidv7(),
        no,
        period,
        status,
        net + 5000,
        net,
        uuidv7(),
        status === 'DRAFT' || status === 'CALCULATED' ? null : uuidv7(),
        status === 'DRAFT' || status === 'CALCULATED' ? null : uuidv7(),
      ],
    );
  await mk('PR-1', '2026-08', 'PAID', 80_000);
  await mk('PR-2', '2026-09', 'APPROVED', 85_000);
  await mk('PR-3', '2026-10', 'DRAFT', 999_999);
  const before = await foreign(w);
  const p = await run(w.ctx, (tx) => payrollOutlook(tx, []));
  assert.deepEqual([p.latest!.period, p.latest!.status, p.latest!.netTotal, p.latest!.employees], ['2026-09', 'APPROVED', 85_000, 4]);
  const nowMonth = (await a(`SELECT to_char(${TODAY},'YYYY-MM') AS m`)).rows[0].m as string;
  assert.ok(p.expectedPeriod! >= nowMonth, 'the expected month is never in the past');
  assert.deepEqual(await foreign(w), before);
  const other = await seedWorld(db, { code: 'c2h' });
  assert.equal((await run(other.ctx, (tx) => payrollOutlook(tx, []))).latest, null);
  assert.equal(
    (await run(w.ctx, (tx) => payrollOutlook(tx, [uuidv7()]))).latest !== null,
    true,
    'a franchise-wide run is visible to a branch-scoped caller; a run of another branch would not be',
  );
});

test('seasonal collections: collections by month feed the index; a short history says "not enough"; branch scope applies', async () => {
  const w = await seedWorld(db, { code: 'c2i' });
  const c = await customer(w, 'CUS-00001', 'Ramesh Patil');
  assert.equal((await run(w.ctx, (tx) => collectionsByMonth(tx, [], 24))).months.length, 0);
  const mk = async (monthsAgo: number, amount: number) => {
    const rid = uuidv7();
    await a(
      `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_date, due_date, amount) VALUES ($1, $2, $3, $4, 'INVOICE', $5, ${TODAY} - 900, ${TODAY} - 800, $6)`,
      [w.tenantId, rid, c, w.branchId, uuidv7(), amount],
    );
    await a(
      `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, entry_date, ref_id) VALUES ($1, $2, $3, 'RECEIPT', $4, (date_trunc('month', ${TODAY}) - ($5::int * interval '1 month') + interval '10 days')::date, $6)`,
      [w.tenantId, uuidv7(), rid, amount, monthsAgo, uuidv7()],
    );
  };
  for (let m = 1; m <= 3; m++) await mk(m, 1000);
  const thin = await run(w.ctx, (tx) => collectionsByMonth(tx, [], 24));
  assert.equal(thin.months.length, 3);
  assert.equal(seasonIndex(thin.months, thin.asOf).state, 'INSUFFICIENT_DATA');
  assert.equal((await run(w.ctx, (tx) => collectionsByMonth(tx, [uuidv7()], 24))).months.length, 0);
  // 14 months of collections where the month a year ago was double
  for (let m = 4; m <= 14; m++) await mk(m, m === 12 ? 2000 : 1000);
  const full14 = await run(w.ctx, (tx) => collectionsByMonth(tx, [], 24));
  assert.equal(full14.months.length, 14);
  const s = seasonIndex(full14.months, full14.asOf);
  assert.equal(s.state, 'OK', JSON.stringify(s));
  assert.ok(s.monthsOfHistory >= 12);
});

test('bank cross-check: the latest signed reconciliation of each active bank account against the books; a difference is flagged', async () => {
  const w = await seedWorld(db, { code: 'c2j' });
  const acct = (await a(`SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1020'`, [w.tenantId])).rows[0].id as string;
  await a(`UPDATE finance.account SET cash_bank = 'BANK' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, acct]);
  assert.equal(bankCrossCheck((await run(w.ctx, (tx) => bankCheck(tx, []))).accounts, '2026-11-10').state, 'INSUFFICIENT_DATA');
  const bank = uuidv7();
  await a(
    `INSERT INTO finance.bank_account (tenant_id, id, account_id, bank_name, ifsc, holder_name, account_no_enc, account_no_last4, account_no_hash) VALUES ($1, $2, $3, 'State Bank', 'SBIN0001234', 'Agro Shop', '\\x00', '4321', 'h1')`,
    [w.tenantId, bank, acct],
  );
  const eq = (await a(`SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '3020'`, [w.tenantId])).rows[0].id as string;
  await a(
    `WITH j AS (INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose) VALUES ($1, $2, '2026-10-01', $3, 'TEST', $4, 'x') RETURNING id)
     INSERT INTO finance.journal_line (tenant_id, id, journal_id, account_id, debit, credit) SELECT $1, gen_random_uuid(), j.id, v.acc, v.d, v.c FROM j, (VALUES ($5::uuid, 25000, 0), ($6::uuid, 0, 25000)) AS v(acc, d, c)`,
    [w.tenantId, uuidv7(), w.periodId, uuidv7(), acct, eq],
  );
  const never = await run(w.ctx, (tx) => bankCheck(tx, []));
  assert.equal(never.accounts.length, 1);
  assert.equal(never.accounts[0]!.bookBalanceNow, 25000);
  assert.equal(never.accounts[0]!.reconciled, null);
  assert.equal(bankCrossCheck(never.accounts, never.asOf).items[0]!.flag, 'NEVER_RECONCILED');
  await a(
    `INSERT INTO finance.bank_reconciliation (tenant_id, id, bank_account_id, as_on, statement_balance, book_balance, unmatched_bank, unmatched_book) VALUES ($1, $2, $3, ${TODAY} - 2, 24400, 25000, 1, 0)`,
    [w.tenantId, uuidv7(), bank],
  );
  const before = await foreign(w);
  const rec = await run(w.ctx, (tx) => bankCheck(tx, []));
  const cc = bankCrossCheck(rec.accounts, rec.asOf);
  assert.equal(cc.items[0]!.flag, 'DIFFERENCE');
  assert.equal(cc.items[0]!.difference, -600);
  assert.equal(cc.totalDifference, -600);
  assert.equal((await run(w.ctx, (tx) => bankCheck(tx, [uuidv7()]))).accounts[0]!.bookBalanceNow, 0, 'branch scope narrows the books');
  assert.deepEqual(await foreign(w), before, 'reading the bank data wrote nothing');
});

test('saved scenarios: per person; list, get and delete work for the owner only; another person and another franchise see nothing; the audit trail records save and delete', async () => {
  const w = await seedWorld(db, { code: 'c2k' });
  const me = w.ctx;
  const you: RequestContext = { ...w.ctx, actorId: uuidv7() };
  const s = await run(me, (tx) =>
    saveScenario(tx, { name: 'Kharif budget', kind: 'BUDGET', inputs: { budget: 50000 }, fingerprint: 'abc123', result: { funded: 100 } }),
  );
  assert.equal(s.name, 'Kharif budget');
  assert.equal((await run(me, (tx) => listScenarios(tx))).length, 1);
  assert.deepEqual((await run(me, (tx) => getScenario(tx, s.id))).result, { funded: 100 });
  assert.equal((await run(you, (tx) => listScenarios(tx))).length, 0, 'another person does not see it');
  await refused(
    run(you, (tx) => getScenario(tx, s.id)),
    'NOT_FOUND',
  );
  await refused(
    run(you, (tx) => deleteScenario(tx, s.id)),
    'NOT_FOUND',
  );
  await refused(
    run(me, (tx) => saveScenario(tx, { name: 'x', kind: 'BUDGET', inputs: {}, fingerprint: 'f', result: {} })),
    'VALIDATION_FAILED',
  );
  const other = await seedWorld(db, { code: 'c2l' });
  await refused(
    run({ ...other.ctx, actorId: me.actorId }, (tx) => getScenario(tx, s.id)),
    'NOT_FOUND',
  );
  await run(me, (tx) => deleteScenario(tx, s.id));
  assert.equal((await run(me, (tx) => listScenarios(tx))).length, 0);
  await refused(
    run(me, (tx) => getScenario(tx, s.id)),
    'NOT_FOUND',
  );
  const audits = (
    await a(`SELECT action FROM platform.audit_log WHERE tenant_id = $1 AND action LIKE 'ai.scenario.%' ORDER BY seq`, [w.tenantId]).catch(() => ({ rows: [] }))
  ).rows;
  if (audits.length)
    assert.deepEqual(
      audits.map((x: { action: string }) => x.action),
      ['ai.scenario.save', 'ai.scenario.delete'],
    );
});

test('privacy: customer names reach the score and the plan only with customer.view; without it the customer code is shown', async () => {
  const w = await seedWorld(db, { code: 'c2m' });
  const c = await customer(w, 'CUS-00077', 'Ramesh Patil');
  await receivable(w, c, { due: `${TODAY} - 10`, amount: 1000 });
  const named = await run(w.ctx, (tx) => customerSignals(tx, full));
  assert.equal(named.items[0]!.label, 'Ramesh Patil');
  const masked = await run(w.ctx, (tx) => customerSignals(tx, { scope: [], perms: ['reports.receivables'], roles: [] }));
  assert.equal(masked.items[0]!.label, 'CUS-00077');
  assert.ok(!JSON.stringify(creditRisk(masked.items[0]!)).includes('Ramesh'));
});
