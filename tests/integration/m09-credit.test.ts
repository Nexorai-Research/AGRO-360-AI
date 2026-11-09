import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, addDays, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import { createCustomer } from '#customer';
import { enqueueMessage } from '#comms';
import {
  addGuarantor,
  allocateReceipt,
  applyHoldRules,
  approveSettlement,
  approveWriteOff,
  bounceCheque,
  cancelInterestRun,
  chequeEvents,
  clearCheque,
  collectionEfficiency,
  createInterestRun,
  createPromise,
  createReceipt,
  createStatementLink,
  createTerm,
  customerLedger,
  customerOutstanding,
  customerStatement,
  depositCheque,
  draftMonthlyInterest,
  evaluatePromises,
  generateCollectionTasks,
  getCreditAccount,
  getInterestRun,
  getReceipt,
  holdHistory,
  holdRuleBreach,
  listCheques,
  listCollectionTasks,
  listGuarantors,
  listPromises,
  listWriteOffs,
  postInterestRun,
  proposeSettlement,
  proposeWriteOff,
  receivablesAging,
  recordTaskOutcome,
  reassignTask,
  receivablesReconciliation,
  recoverWriteOff,
  reminderLog,
  removeGuarantor,
  rejectWriteOff,
  renderStatementHtml,
  runCollectionsPass,
  runReminders,
  saveReminderRules,
  setCreditHold,
  setCreditLimit,
  sharedStatementHtml,
  unallocateReceipt,
  updateCreditSettings,
  waiveInterestLine,
} from '#credit';
import type { ReminderEnqueue } from '#credit';
import { FULL_SALES_ACCESS, cancelInvoice, finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M09 collections against a real PostgreSQL: take back an allocation, role and season limits, cheques, promises and follow-up tasks, hold rules, interest, write-off, settlement, guarantors,
// reminders and the statement. Every figure is checked against the books (party sub-ledger, receivables control, the P&L accounts).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15'; // the invoice date; Net 30 makes the due date 2026-07-15
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const owed = (w: World, id: string) => run(w, (tx) => partyBalance(tx, 'CUSTOMER', id)).then(num);
const outstanding = (w: World, id: string) => run(w, (tx) => customerOutstanding(tx, id)).then(num);
let k = 0;
const sale = (w: World, over: Partial<FinalizeInvoiceCommand> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `k-${++k}`,
  branchId: w.branchId,
  invoiceDate: D,
  tenders: [],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
  ...over,
}); // 2 x 1000 + 18 % GST = 2360 on credit
const fin = async (...a: Parameters<typeof finalizeInvoice>) => (await finalizeInvoice(...a)).result;

async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '40', stockNew: '40' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  // cheques go to the bank account; the consent purposes of the franchise exist (reminders are service messages)
  await db.admin.query(
    `INSERT INTO org.payment_mode (tenant_id, code, enabled, ledger_account_id) SELECT $1, 'CHEQUE', true, id FROM finance.account WHERE tenant_id = $1 AND code = '1020'`,
    [w.tenantId],
  );
  await db.admin.query(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  return w;
}
const newCustomer = (w: World, name: string, mobile: string) => run(w, (tx) => createCustomer(tx, { name, mobile, village: 'Wadgaon' }));
const net30 = (w: World) => run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
const setLimit = (w: World, id: string, body: Record<string, unknown>, canExceed = true, roleLimit: string | null = null) =>
  run(w, async (tx) => setCreditLimit(tx, id, body, (await getCreditAccount(tx, id)).version, { canExceedRoleLimit: canExceed, roleLimit }));
/** A customer with a limit and one credit invoice of 2360 dated `on` (due 30 days later). */
async function debtor(w: World, name: string, mobile: string, on = D, limit = '50000') {
  const c = await newCustomer(w, name, mobile);
  const term = (await run(w, (tx) => tx.query(`SELECT id FROM credit.term WHERE name_key = 'net 30'`))).rows[0] as { id: string } | undefined;
  await setLimit(w, c.id, { creditLimit: limit, termId: term?.id ?? (await net30(w)).id });
  const inv = await fin(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: on }), FULL_SALES_ACCESS);
  return { c, inv };
}
const receipt = (w: World, customerId: string, amount: string, date: string, mode = 'UPI', extra: Record<string, unknown> = {}) =>
  run(w, (tx) => createReceipt(tx, { customerId, branchId: w.branchId, receiptDate: date, modeCode: mode, amount, reference: 'R1', ...extra }));
const realToday = async (w: World): Promise<string> => (await q(w, `SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`))[0]!.d;

test('unallocate and re-allocate (UC-165): nothing is edited, the books agree at every step, an invoice can be cancelled once its receipt is taken back', async () => {
  const w = await world('c1');
  const { c, inv: a } = await debtor(w, 'Ganesh Jadhav', '9100000001');
  const b = await fin(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: '2026-06-20' }), FULL_SALES_ACCESS);
  const rc = await receipt(w, c.id, '3000', '2026-06-25');
  assert.deepEqual(
    rc.allocations.map((x) => x.amount),
    ['2360.0000', '640.0000'],
    'FIFO by due date',
  );
  const entries = async () => num((await q(w, `SELECT count(*)::int AS n FROM credit.receivable_entry`))[0]!.n);
  const before = await entries();

  // take back only what was put on the second invoice
  const second = rc.allocations[1]!.receivableId;
  await refused(
    run(w, (tx) => unallocateReceipt(tx, rc.id, { allocations: [{ receivableId: second, amount: '640.01' }] })),
    'UNALLOCATE_EXCEEDS_ALLOCATION',
  );
  await refused(
    run(w, (tx) => unallocateReceipt(tx, rc.id, { allocations: [{ receivableId: uuidv7(), amount: '1' }] })),
    'UNALLOCATE_EXCEEDS_ALLOCATION',
  );
  const part = await run(w, (tx) => unallocateReceipt(tx, rc.id, { allocations: [{ receivableId: second, amount: '640' }] }));
  assert.deepEqual([part.onAccount, part.allocations.length], ['640.0000', 1]);
  assert.equal(await entries(), before + 1, 'a new (negative) entry, no row was changed');
  assert.equal(await outstanding(w, c.id), 2360);
  assert.equal(await owed(w, c.id), 1720, 'ledger = receivables - advance on account (4720 - 3000)');
  assert.equal(await bal(w, '1100'), 1720);
  // M10 D2708 section 7: the receivable sub-ledger (open items less money on account) is exactly the control account
  const rr = await run(w, (tx) => receivablesReconciliation(tx, { asOn: '2026-06-30' }));
  assert.deepEqual([rr.subLedger, rr.glBalance, rr.variance, rr.reconciled], ['1720.00', '1720.00', '0.00', true]);

  // a new allocation puts it back
  const again = await run(w, (tx) => allocateReceipt(tx, rc.id, { allocations: [{ receivableId: second, amount: '640' }] }));
  assert.deepEqual([again.onAccount, again.allocated], ['0.0000', '3000.0000']);

  // while the receipt is allocated the first invoice cannot be cancelled; after taking everything back it can
  await refused(
    run(w, (tx) => cancelInvoice(tx, a.invoiceId, { reason: 'entered twice by mistake' })),
    'RECEIPTS_ALLOCATED',
  );
  const all = await run(w, (tx) => unallocateReceipt(tx, rc.id, {}));
  assert.deepEqual([all.onAccount, all.allocations.length], ['3000.0000', 0]);
  await refused(
    run(w, (tx) => unallocateReceipt(tx, rc.id, {})),
    'NOTHING_TO_UNALLOCATE',
  );
  await run(w, (tx) => cancelInvoice(tx, a.invoiceId, { reason: 'entered twice by mistake' }));
  assert.equal(await outstanding(w, c.id), 2360, 'only the second invoice is left');
  assert.equal(await owed(w, c.id), -640, '2360 owed - 3000 held on account');
  const re = await run(w, (tx) => allocateReceipt(tx, rc.id, { allocations: [{ receivableId: second, amount: '2360' }] }));
  assert.equal(re.onAccount, '640.0000');
  assert.equal(await outstanding(w, c.id), 0);
  assert.equal(await owed(w, c.id), -640);
  void b;

  // the history is protected by the database: no edit, no delete
  await assert.rejects(db.admin.query(`UPDATE credit.receivable_entry SET amount = amount`), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM credit.receivable_entry`), /IMMUTABLE_RECORD/);
  // and an item can never be taken back for more than the receipt gave it (backed by the trigger, not only the service)
  await assert.rejects(
    db.admin.query(
      `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, ref_id, entry_date) VALUES ($1, $2, $3, 'UNALLOCATE', -5000, $4, '2026-07-01')`,
      [w.tenantId, uuidv7(), second, rc.id],
    ),
    /UNALLOCATE_EXCEEDS_ALLOCATION/,
  );
});

test('credit limit (UC-161): above the approver role limit needs approval; the season limit holds and is overridden only with a reason', async () => {
  const w = await world('c2');
  const term = await net30(w);
  const c = await newCustomer(w, 'Limit Farmer', '9100000002');
  await refused(setLimit(w, c.id, { creditLimit: '50000' }, false, '20000'), 'APPROVAL_REQUIRED');
  const ok = await setLimit(w, c.id, { creditLimit: '20000', termId: term.id }, false, '20000');
  assert.equal(num(ok.creditLimit), 20000, 'a limit equal to the role limit is allowed');
  await setLimit(w, c.id, { creditLimit: '50000' }, true, '20000'); // the unlimited right
  await setLimit(w, c.id, { creditLimit: '50000' }, false, null); // no role limit configured: nothing is capped
  const h = await q(w, `SELECT old_limit, new_limit, changed_by FROM credit.limit_history WHERE customer_id = $1 ORDER BY changed_at, id`, [c.id]);
  assert.deepEqual(
    h.map((x) => num(x.new_limit)),
    [20000, 50000, 50000],
  );
  assert.equal(h[0]!.changed_by, w.ctx.actorId, 'the change is logged with who made it');

  // season limit 2000 against a 2360 invoice (kharif 2026)
  const s = await newCustomer(w, 'Season Farmer', '9100000003');
  await setLimit(w, s.id, { creditLimit: '20000', seasonLimit: '3000', termId: term.id });
  assert.equal(
    (await fin(db.app, w.ctx, sale(w, { customerId: s.id }), FULL_SALES_ACCESS)).creditAmount,
    '2360.00',
    'the first kharif invoice fits the season limit',
  );
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: s.id }), FULL_SALES_ACCESS), 'SEASON_LIMIT_EXCEEDED');
  const o = await fin(db.app, w.ctx, sale(w, { customerId: s.id, creditOverrideReason: 'festival offer' }), { ...FULL_SALES_ACCESS, creditOverride: true });
  assert.equal(o.creditAmount, '2360.00');
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM shared.audit_event WHERE action = 'credit.limit.override'`))[0]!.n, 1, 'the override is audited');
  // a sale of the previous (zaid) season does not count against the kharif limit
  const zaid = await fin(db.app, w.ctx, sale(w, { customerId: s.id, invoiceDate: '2026-05-10' }), FULL_SALES_ACCESS);
  assert.equal(zaid.creditAmount, '2360.00');
});

test('cheques (UC-171): post-dated register, deposit not before the date, clearing, and a bounce that reverses the receipt, reopens the dues, charges the customer and holds the account', async () => {
  const w = await world('c3');
  const { c } = await debtor(w, 'Cheque Customer', '9100000004');
  await receipt(w, c.id, '1000', '2026-06-20', 'CHEQUE', { chequeNo: 'C100', chequeBank: 'SBI', chequeDate: '2026-08-01' });
  const r2 = await receipt(w, c.id, '1360', '2026-06-22', 'CHEQUE', { chequeNo: 'C200', chequeBank: 'HDFC', chequeDate: '2026-06-22' });
  assert.equal(await outstanding(w, c.id), 0);
  const reg = await run(w, (tx) => listCheques(tx, {}));
  assert.deepEqual(
    reg.map((x) => [x.chequeNo, x.status, x.postDated]),
    [
      ['C200', 'RECEIVED', false],
      ['C100', 'RECEIVED', true],
    ],
  );
  assert.deepEqual(
    (await run(w, (tx) => listCheques(tx, { postDated: true }))).map((x) => x.chequeNo),
    ['C100'],
    'the PDC register',
  );
  const c1 = reg.find((x) => x.chequeNo === 'C100')!;
  const c2 = reg.find((x) => x.chequeNo === 'C200')!;

  await refused(
    run(w, (tx) => depositCheque(tx, c1.id, { date: '2026-07-15' })),
    'CHEQUE_NOT_DUE',
  );
  await refused(
    run(w, (tx) => clearCheque(tx, c1.id, {})),
    'CHEQUE_INVALID_STATE',
  );
  await run(w, (tx) => depositCheque(tx, c1.id, { date: '2026-08-02' }));
  await refused(
    run(w, (tx) => depositCheque(tx, c1.id, { date: '2026-08-03' })),
    'CHEQUE_INVALID_STATE',
  );
  const cleared = await run(w, (tx) => clearCheque(tx, c1.id, { date: '2026-08-05' }));
  assert.deepEqual([cleared.status, cleared.clearedOn], ['CLEARED', '2026-08-05']);
  await refused(
    run(w, (tx) => bounceCheque(tx, c1.id, { reason: 'late' })),
    'CHEQUE_INVALID_STATE',
  );

  // the second cheque bounces: a reason is required, a bounce charge and a hold are the franchise's settings
  await run(w, (tx) => updateCreditSettings(tx, { holdOnBounce: true, bounceCharge: '250' }, 1));
  await run(w, (tx) => depositCheque(tx, c2.id, { date: '2026-06-23' }));
  await refused(
    run(w, (tx) => bounceCheque(tx, c2.id, {})),
    'VALIDATION_FAILED',
  );
  const bounced = await run(w, (tx) => bounceCheque(tx, c2.id, { reason: 'funds insufficient', date: '2026-06-30' }));
  assert.deepEqual([bounced.status, bounced.bounceCharge, bounced.bouncedOn], ['BOUNCED', '250.0000', '2026-06-30']);
  const rc2 = await run(w, (tx) => getReceipt(tx, r2.id));
  assert.deepEqual([rc2.status, rc2.onAccount, rc2.allocations.length], ['VOID', '0.0000', 0]);
  assert.equal(await outstanding(w, c.id), 1610, '1360 reopened + 250 charge');
  assert.equal(await owed(w, c.id), 1610, 'the ledger agrees: the reversal restored the customer balance');
  assert.equal(await bal(w, '1020'), 1000, 'only the cleared cheque is left in the bank');
  assert.equal(await bal(w, '4900'), -250);
  assert.equal(await bal(w, '1100'), 1610);
  await refused(
    run(w, (tx) => allocateReceipt(tx, r2.id, {})),
    'RECEIPT_VOID',
  );
  await refused(
    run(w, (tx) => unallocateReceipt(tx, r2.id, {})),
    'RECEIPT_VOID',
  );
  assert.deepEqual(
    (await run(w, (tx) => chequeEvents(tx, c2.id))).map((x) => x.event),
    ['RECEIVED', 'DEPOSITED', 'BOUNCED'],
  );
  const acct = await run(w, (tx) => getCreditAccount(tx, c.id));
  assert.equal(acct.hold, true, 'bounced cheque puts the customer on hold when the franchise chose so');
  assert.equal((await run(w, (tx) => holdHistory(tx, c.id)))[0]!.source, 'CHEQUE_BOUNCE');
  const aging = await run(w, (tx) => receivablesAging(tx, '2026-09-01'));
  assert.equal(num(aging.rows[0]!.total), 1610);
  assert.equal(num(aging.rows[0]!.onAccount), 0, 'a bounced receipt is not an advance');
  // the bounce is also seen as of an earlier date: before the bounce the dues were settled
  assert.equal((await run(w, (tx) => receivablesAging(tx, '2026-06-25'))).rows.length, 0);
});

test('promise to pay (UC-170) and follow-up tasks (UC-169): kept, partly kept, broken; one task per overdue customer, assigned, closed with an outcome, efficiency from outcomes', async () => {
  const w = await world('c4');
  const p1 = await debtor(w, 'Partial Payer', '9100000011');
  const p2 = await debtor(w, 'Keeps Word', '9100000012');
  const p3 = await debtor(w, 'Breaks Word', '9100000013');
  const p4 = await debtor(w, 'Waiting Promise', '9100000014');
  const on = '2026-09-01';
  const promise = (id: string, amount: string, date: string, onDate = on) => run(w, (tx) => createPromise(tx, id, { amount, promiseDate: date }, null, onDate));
  await refused(promise(p1.c.id, '1000', on), 'VALIDATION_FAILED'); // not in the future
  const first = await promise(p1.c.id, '5000', '2026-09-10');
  const replaced = await promise(p1.c.id, '1000', '2026-09-10');
  assert.equal(
    (await run(w, (tx) => listPromises(tx, { customerId: p1.c.id }))).find((x) => x.id === first.id)!.status,
    'CANCELLED',
    'a new promise replaces the pending one',
  );
  await promise(p2.c.id, '500', '2026-09-10');
  await promise(p3.c.id, '1500', '2026-09-10');
  await promise(p4.c.id, '1000', '2026-09-20', '2026-09-12');
  assert.deepEqual((await run(w, (tx) => evaluatePromises(tx, '2026-09-05'))).pending, 4);

  await receipt(w, p1.c.id, '400', '2026-09-03'); // 400 of 1000
  await receipt(w, p2.c.id, '600', '2026-09-02'); // 600 >= 500
  await receipt(w, p3.c.id, '100', '2026-08-30'); // paid before the promise was made: does not count towards it
  const kept = await run(w, (tx) => evaluatePromises(tx, '2026-09-03'));
  assert.deepEqual([kept.kept, kept.pending], [1, 3], 'kept as soon as enough came in');
  const next = await run(w, (tx) => evaluatePromises(tx, '2026-09-11')); // the day after the date
  assert.deepEqual([next.partial, next.broken, next.pending], [1, 1, 1]);
  const states = Object.fromEntries(
    (await run(w, (tx) => listPromises(tx, {}))).filter((x) => x.status !== 'CANCELLED').map((x) => [x.customerName, [x.status, x.receivedAmount]]),
  );
  assert.deepEqual(states['Partial Payer'], ['PARTIAL', '400.0000']);
  assert.deepEqual(states['Keeps Word'], ['KEPT', '600.0000']);
  assert.deepEqual(states['Breaks Word'], ['BROKEN', '0.0000']);
  assert.equal(
    (await q(w, `SELECT count(*)::int AS n FROM shared.outbox_message WHERE event_type = 'PromiseBroken'`))[0]!.n,
    2,
    'the broken (and partly kept) promises are announced for the follow-up',
  );
  assert.equal((await run(w, (tx) => evaluatePromises(tx, '2026-09-11'))).broken, 0, 'running it again changes nothing');
  void replaced;

  // tasks: everyone with something overdue, except the customer whose promise has not come due yet
  const day = '2026-09-12';
  const gen = await run(w, (tx) => generateCollectionTasks(tx, day));
  assert.deepEqual(gen, { created: 3, updated: 0, closed: 0 });
  assert.deepEqual(await run(w, (tx) => generateCollectionTasks(tx, day)), { created: 0, updated: 3, closed: 0 }, 'idempotent');
  const tasks = await run(w, (tx) => listCollectionTasks(tx, { status: 'OPEN' }));
  assert.equal(tasks.length, 3);
  assert.ok(
    tasks.every((t) => t.oldestDays === 59 && t.assignedTo === null),
    'oldest due 2026-07-15; nobody is the officer yet: the branch manager list',
  );
  assert.equal(tasks.find((t) => t.customerName === 'Keeps Word')!.overdueAmount, '1760.0000');
  assert.equal((await run(w, (tx) => listCollectionTasks(tx, { unassigned: true }))).length, 3);

  // a village with an officer: the next refresh assigns by territory
  const officer = uuidv7();
  const vil = uuidv7();
  const ter = uuidv7();
  await db.admin.query(`INSERT INTO customer.village (tenant_id, id, state_code, district, taluka, name) VALUES ($1,$2,'27','Pune','Haveli','Wadgaon')`, [
    w.tenantId,
    vil,
  ]);
  await db.admin.query(`INSERT INTO customer.territory (tenant_id, id, name, name_key) VALUES ($1,$2,'North','north')`, [w.tenantId, ter]);
  await db.admin.query(`INSERT INTO customer.territory_village (tenant_id, territory_id, village_id) VALUES ($1,$2,$3)`, [w.tenantId, ter, vil]);
  await db.admin.query(`INSERT INTO customer.territory_assignment (tenant_id, id, territory_id, user_id) VALUES ($1,$2,$3,$4)`, [
    w.tenantId,
    uuidv7(),
    ter,
    officer,
  ]);
  await db.admin.query(`UPDATE customer.customer SET village_id = $2 WHERE tenant_id = $1 AND name = 'Breaks Word'`, [w.tenantId, vil]);
  await run(w, (tx) => generateCollectionTasks(tx, day));
  const mine = await run(w, (tx) => listCollectionTasks(tx, { assignedTo: officer }));
  assert.deepEqual(
    mine.map((t) => t.customerName),
    ['Breaks Word'],
    "the officer of the customer's village gets the task",
  );

  // outcomes: required, a dispute needs a note, someone else's task is invisible to an officer, a promise outcome records the promise
  const t = mine[0]!;
  const him = { userId: officer, all: false };
  await refused(
    run(w, (tx) => recordTaskOutcome(tx, t.id, {}, him)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => recordTaskOutcome(tx, t.id, { outcome: 'DISPUTE' }, him)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => recordTaskOutcome(tx, t.id, { outcome: 'PROMISE', promiseAmount: '500' }, him)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => recordTaskOutcome(tx, t.id, { outcome: 'NOT_REACHABLE' }, { userId: uuidv7(), all: false })),
    'NOT_FOUND',
  );
  const done = await run(w, (tx) => recordTaskOutcome(tx, t.id, { outcome: 'NOT_REACHABLE', note: 'phone switched off' }, him));
  assert.deepEqual([done.status, done.outcome], ['DONE', 'NOT_REACHABLE']);
  await refused(
    run(w, (tx) => recordTaskOutcome(tx, t.id, { outcome: 'PAID' }, him)),
    'TASK_CLOSED',
  );
  const other = (await run(w, (tx) => listCollectionTasks(tx, { status: 'OPEN' })))[0]!;
  const future = addDays(await realToday(w), 10);
  const withPromise = await run(w, (tx) =>
    recordTaskOutcome(
      tx,
      other.id,
      { outcome: 'PROMISE', promiseAmount: '500', promiseDate: future, note: 'after the sale of onions' },
      { userId: uuidv7(), all: true },
    ),
  );
  assert.ok(withPromise.promiseId, 'the promise is recorded with the task');
  await refused(
    run(w, (tx) => reassignTask(tx, other.id, { assignedTo: null })),
    'TASK_CLOSED',
  );
  const still = (await run(w, (tx) => listCollectionTasks(tx, { status: 'OPEN' })))[0]!;
  const moved = await run(w, (tx) => reassignTask(tx, still.id, { assignedTo: officer }));
  assert.equal(moved.assignedTo, officer, 'the branch manager hands a task to an officer');
  await refused(
    run(w, (tx) => reassignTask(tx, still.id, {})),
    'VALIDATION_FAILED',
  );

  // paying everything overdue closes the task by itself; the efficiency report counts the outcomes
  await receipt(w, p2.c.id, '1760', '2026-09-13');
  const after = await run(w, (tx) => generateCollectionTasks(tx, '2026-09-14'));
  assert.ok(after.closed >= 1);
  const eff = await run(w, async (tx) => collectionEfficiency(tx, { from: '2026-01-01', to: addDays(await realToday(w), 1) }));
  const total = eff.rows.reduce((a, r) => ({ done: a.done + r.done, paid: a.paid + r.paid, promise: a.promise + r.promise, nr: a.nr + r.notReachable }), {
    done: 0,
    paid: 0,
    promise: 0,
    nr: 0,
  });
  assert.ok(total.nr >= 1 && total.promise >= 1 && total.paid >= 1, JSON.stringify(eff.rows));
  const row = eff.rows.find((r) => r.assignedTo === officer)!;
  // the officer closed one task as not reachable and one task paid in full while assigned: 2 done, 1 of 2 resolved
  assert.deepEqual([row.done, row.notReachable, row.paid, row.resolutionRate], [2, 1, 1, '50.0']);
});

test('credit hold (UC-172): the overdue rule holds the customer, cash still sells, release over the rule needs the override and a reason, and the history shows it all', async () => {
  const w = await world('c5');
  const { c } = await debtor(w, 'Overdue Dealer', '9100000021');
  // the rule is configuration: off until the franchise sets it
  assert.deepEqual(await run(w, (tx) => applyHoldRules(tx, '2026-09-01')), []);
  await refused(
    run(w, (tx) => updateCreditSettings(tx, { autoHoldEnabled: true }, 1)),
    'VALIDATION_FAILED',
  );
  const s = await run(w, (tx) => updateCreditSettings(tx, { autoHoldEnabled: true, holdOverdueDays: 30 }, 1));
  assert.deepEqual([s.autoHoldEnabled, s.holdOverdueDays, s.version], [true, 30, 2]);
  await refused(
    run(w, (tx) => updateCreditSettings(tx, { holdOverdueDays: 40 }, 1)),
    'STALE_VERSION',
  );
  assert.match((await run(w, (tx) => holdRuleBreach(tx, c.id, '2026-09-01')))!, /overdue for 48 days/);
  assert.equal(await run(w, (tx) => holdRuleBreach(tx, c.id, '2026-08-01')), null, '17 days is within the rule');
  assert.deepEqual(await run(w, (tx) => applyHoldRules(tx, '2026-08-01')), []);
  assert.deepEqual(await run(w, (tx) => applyHoldRules(tx, '2026-09-01')), [c.id]);
  assert.deepEqual(await run(w, (tx) => applyHoldRules(tx, '2026-09-02')), [], 'already held');
  const held = await run(w, (tx) => getCreditAccount(tx, c.id));
  assert.equal(held.hold, true);
  assert.match(held.holdReason!, /^Automatic: /);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id }), FULL_SALES_ACCESS), 'CREDIT_HOLD');
  const cash = await fin(db.app, w.ctx, sale(w, { customerId: c.id, tenders: [{ mode: 'CASH', amount: '2360' }] }), FULL_SALES_ACCESS);
  assert.equal(cash.creditAmount, '0.00', 'cash sales are still allowed');

  await refused(
    run(w, (tx) => setCreditHold(tx, c.id, false, { reason: 'paid by phone' })),
    'HOLD_RULE_BREACHED',
  );
  await refused(
    run(w, (tx) => setCreditHold(tx, c.id, false, {}, { canOverride: true })),
    'VALIDATION_FAILED',
  );
  const rel = await run(w, (tx) => setCreditHold(tx, c.id, false, { reason: 'owner agreed a payment plan' }, { canOverride: true }));
  assert.equal(rel.hold, false);
  const h = await run(w, (tx) => holdHistory(tx, c.id));
  assert.deepEqual(
    h.map((x) => [x.action, x.source]),
    [
      ['RELEASE', 'OVERRIDE'],
      ['HOLD', 'AUTO'],
    ],
  );
  assert.equal(h[0]!.reason, 'owner agreed a payment plan');
  assert.deepEqual(await run(w, (tx) => applyHoldRules(tx, '2026-09-03')), [], 'an approved release is not undone by the next run');
  const ok = await fin(db.app, w.ctx, sale(w, { customerId: c.id }), FULL_SALES_ACCESS);
  assert.equal(ok.creditAmount, '2360.00');

  // a manual hold and release of a customer who is within the rule
  const d = await newCustomer(w, 'Clean Payer', '9100000022');
  await refused(
    run(w, (tx) => setCreditHold(tx, d.id, true, {})),
    'VALIDATION_FAILED',
  );
  await run(w, (tx) => setCreditHold(tx, d.id, true, { reason: 'asked by the owner' }));
  await run(w, (tx) => setCreditHold(tx, d.id, false, { reason: 'cleared' }));
  assert.deepEqual(
    (await run(w, (tx) => holdHistory(tx, d.id))).map((x) => [x.action, x.source]),
    [
      ['RELEASE', 'MANUAL'],
      ['HOLD', 'MANUAL'],
    ],
  );
});

test('overdue interest (UC-163): exact for a fixture, a draft until a person posts it, waiver, once per period, ledger only after approval, interest-first allocation', async () => {
  const w = await world('c6');
  const { c } = await debtor(w, 'Interest Customer', '9100000031');
  await refused(
    run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' })),
    'INTEREST_NOT_ENABLED',
  );
  await refused(
    run(w, (tx) => updateCreditSettings(tx, { interestEnabled: true }, 1)),
    'VALIDATION_FAILED',
  ); // a rate is needed
  await run(w, (tx) => updateCreditSettings(tx, { interestEnabled: true, interestRatePa: '12', interestGraceDays: 0 }, 1));
  await receipt(w, c.id, '360', '2026-07-20'); // 2360 until the 20th, 2000 from the 21st
  const r = await run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' }));
  // July 16..31 = 16 days: 5 days on 2360 and 11 days on 2000 = 33800 x 12 % / 365 = 11.11
  assert.deepEqual([r.status, r.periodFrom, r.total, r.lines.length], ['DRAFT', '2026-07-01', '11.1100', 1]);
  assert.equal(r.lines[0]!.amount, '11.1100');
  assert.equal(r.lines[0]!.detail[0]!.days, 16);
  assert.equal(await owed(w, c.id), 2000, 'a draft is not in the ledger');
  assert.equal(await bal(w, '4910'), 0);
  await refused(
    run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' })),
    'INTEREST_PERIOD_TAKEN',
  );

  // waive it: nothing left to post; cancel the run and draft it again
  const waived = await run(w, (tx) => waiveInterestLine(tx, r.id, r.lines[0]!.id, { reason: 'customer is a relative of the owner' }));
  assert.deepEqual([waived.total, waived.lines[0]!.status], ['0.0000', 'WAIVED']);
  await refused(
    run(w, (tx) => postInterestRun(tx, r.id, undefined, { date: '2026-08-01' })),
    'NOTHING_TO_CHARGE',
  );
  assert.equal((await run(w, (tx) => cancelInterestRun(tx, r.id, { reason: 'redo' }))).status, 'CANCELLED');
  const again = await run(w, (tx) => createInterestRun(tx, { periodTo: '2026-07-31' }));
  assert.equal(again.lines[0]!.amount, '11.1100');

  await refused(
    withTenant(db.app, { ...w.ctx, actorId: null } as unknown as RequestContext, (tx) => postInterestRun(tx, again.id, undefined, { date: '2026-08-01' })),
    'FORBIDDEN',
  );
  const posted = await run(w, (tx) => postInterestRun(tx, again.id, undefined, { date: '2026-08-01' }));
  assert.equal(posted.status, 'POSTED');
  assert.match(posted.lines[0]!.debitNoteNo!, /^DN1\/26\//, 'a debit note number from the series');
  assert.equal(await owed(w, c.id), 2011.11);
  assert.equal(await outstanding(w, c.id), 2011.11, 'the interest is an open item like an invoice');
  assert.equal(await bal(w, '4910'), -11.11);
  assert.equal(await bal(w, '1100'), 2011.11);
  await refused(
    run(w, (tx) => postInterestRun(tx, again.id, undefined, { date: '2026-08-01' })),
    'RUN_NOT_DRAFT',
  );
  await refused(
    run(w, (tx) => waiveInterestLine(tx, again.id, again.lines[0]!.id, { reason: 'too late now' })),
    'RUN_NOT_DRAFT',
  );

  // August: interest only on the invoice (2000 for 31 days), never on interest
  const aug = await run(w, (tx) => createInterestRun(tx, { periodTo: '2026-08-31' }));
  assert.deepEqual([aug.periodFrom, aug.lines[0]!.amount, aug.lines[0]!.detail.length], ['2026-08-01', '20.3800', 1]);
  await run(w, (tx) => cancelInterestRun(tx, aug.id, { reason: 'review later' }));

  // with "interest first" a receipt pays the interest note before the older invoice
  await run(w, (tx) => updateCreditSettings(tx, { interestFirst: true }, 2));
  const rc = await receipt(w, c.id, '100', '2026-09-01');
  assert.equal(rc.allocations.find((x) => x.docNumber === posted.lines[0]!.debitNoteNo)!.amount, '11.1100', 'the whole interest note is paid first');
  assert.equal(rc.allocations.find((x) => x.docNumber !== posted.lines[0]!.debitNoteNo)!.amount, '88.8900', 'what is left goes to the invoice');

  // the month-end job drafts last month's interest once, for review, and never posts it
  const job1 = await run(w, (tx) => draftMonthlyInterest(tx, '2026-10-05'));
  assert.deepEqual([job1!.status, job1!.periodTo], ['DRAFT', '2026-09-30']);
  assert.equal(await run(w, (tx) => draftMonthlyInterest(tx, '2026-10-06')), null, 'once');
  assert.equal(await getInterestRunStatus(w, job1!.id), 'DRAFT');
});
const getInterestRunStatus = (w: World, id: string) => run(w, (tx) => getInterestRun(tx, id)).then((r) => r.status);

test('write-off (UC-173): two people, evidence, GL and receivables agree, the customer is held, a recovery is income and the report lists it', async () => {
  const w = await world('c7');
  const { c } = await debtor(w, 'Bad Debtor', '9100000041');
  await fin(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: '2026-06-20' }), FULL_SALES_ACCESS);
  const proposer = w.ctx.actorId!;
  const approver = uuidv7();
  await refused(
    run(w, (tx) => proposeWriteOff(tx, { customerId: c.id, amount: '3000', reason: 'untraceable', evidence: 'short' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => proposeWriteOff(tx, { customerId: c.id, amount: '99999', reason: 'untraceable', evidence: 'visited three times, phone is off' })),
    'WRITE_OFF_EXCEEDS_DUE',
  );
  const wo = await run(w, (tx) =>
    proposeWriteOff(tx, { customerId: c.id, amount: '3000', reason: 'untraceable', evidence: 'visited three times, phone is off' }),
  );
  assert.deepEqual([wo.status, wo.number, wo.items.map((x) => x.amount)], ['PROPOSED', 'WO-000001', ['2360.0000', '640.0000']]);
  assert.equal(await owed(w, c.id), 4720, 'nothing is posted by a proposal');
  await refused(
    run(w, (tx) => approveWriteOff(tx, wo.id, { date: '2026-09-01' })),
    'WRITE_OFF_SELF_APPROVAL',
  );
  await assert.rejects(
    db.admin.query(`UPDATE credit.write_off SET status = 'APPROVED', decided_by = proposed_by, decided_at = now() WHERE id = $1`, [wo.id]),
    /writeoff_two_person/,
    'the database says so too',
  );

  const ok = await run(w, (tx) => approveWriteOff(tx, wo.id, { date: '2026-09-01' }), approver);
  assert.deepEqual([ok.status, ok.decidedBy], ['APPROVED', approver]);
  assert.equal(await outstanding(w, c.id), 1720);
  assert.equal(await owed(w, c.id), 1720);
  assert.equal(await bal(w, '5050'), 3000, 'Dr Bad debts');
  assert.equal(await bal(w, '1100'), 1720);
  const aging = await run(w, (tx) => receivablesAging(tx, '2026-09-01'));
  assert.equal(num(aging.totals['91-180']) + num(aging.totals['61-90']) + num(aging.totals['31-60']) + num(aging.totals['0-30']), 1720);
  assert.equal((await run(w, (tx) => getCreditAccount(tx, c.id))).hold, true, 'the customer stays flagged');
  assert.equal((await run(w, (tx) => holdHistory(tx, c.id)))[0]!.source, 'WRITE_OFF');
  await refused(
    run(w, (tx) => approveWriteOff(tx, wo.id, {}), approver),
    'WRITE_OFF_NOT_PROPOSED',
  );

  // recovery after the write-off is income, not a receipt against the customer
  await refused(
    run(w, (tx) => recoverWriteOff(tx, wo.id, { amount: '3000.01', modeCode: 'UPI', recoveryDate: '2026-09-10' })),
    'NOTHING_RECOVERABLE',
  );
  const rec = await run(w, (tx) => recoverWriteOff(tx, wo.id, { amount: '1000', modeCode: 'UPI', recoveryDate: '2026-09-10', reference: 'UTR55' }));
  assert.equal(rec.recovered, '1000.0000');
  assert.equal(await bal(w, '4920'), -1000, 'Cr Bad debts recovered');
  assert.equal(await owed(w, c.id), 1720, 'the customer ledger does not move');
  await run(w, (tx) => recoverWriteOff(tx, wo.id, { amount: '2000', modeCode: 'UPI', recoveryDate: '2026-09-11' }));
  await refused(
    run(w, (tx) => recoverWriteOff(tx, wo.id, { amount: '0.01', modeCode: 'UPI', recoveryDate: '2026-09-12' })),
    'NOTHING_RECOVERABLE',
  );

  // a rejected proposal changes nothing
  const second = await run(w, (tx) =>
    proposeWriteOff(tx, { customerId: c.id, amount: '500', reason: 'disputed', evidence: 'customer claims the goods were returned' }),
  );
  await refused(
    run(w, (tx) => rejectWriteOff(tx, second.id, { note: 'no' })),
    'WRITE_OFF_SELF_APPROVAL',
  );
  assert.equal((await run(w, (tx) => rejectWriteOff(tx, second.id, { note: 'collect first' }), approver)).status, 'REJECTED');
  assert.equal(await outstanding(w, c.id), 1720);
  const report = await run(w, (tx) => listWriteOffs(tx, {}));
  assert.deepEqual(report.totals, { proposed: '0.0000', approved: '3000.0000', recovered: '3000.0000' });
  assert.equal(report.items.length, 2);
  void proposer;
});

test('settlement discount (UC-175) and guarantors (UC-174): approval by someone else, a limit that needs the franchise admin, the balance becomes zero; the guarantor warning', async () => {
  const w = await world('c8');
  const { c } = await debtor(w, 'Settling Customer', '9100000051');
  const approver = uuidv7();
  await receipt(w, c.id, '2000', '2026-07-01');
  const nodue = await newCustomer(w, 'No Dues', '9100000052');
  await refused(
    run(w, (tx) => proposeSettlement(tx, { customerId: nodue.id, reason: 'x y z' })),
    'NOTHING_TO_SETTLE',
  );
  const st = await run(w, (tx) => proposeSettlement(tx, { customerId: c.id, reason: 'negotiated closing of the account' }));
  assert.deepEqual([st.status, st.discount, st.number], ['PENDING', '360.0000', 'SD-000001']);
  assert.equal(await owed(w, c.id), 360, 'not posted before approval');
  await refused(
    run(w, (tx) => approveSettlement(tx, st.id, {}, { unlimited: false })),
    'SETTLEMENT_SELF_APPROVAL',
  );
  await run(w, (tx) => updateCreditSettings(tx, { settlementLimit: '100' }, 1));
  await refused(
    run(w, (tx) => approveSettlement(tx, st.id, { date: '2026-08-01' }, { unlimited: false }), approver),
    'SETTLEMENT_LIMIT',
  );
  const ok = await run(w, (tx) => approveSettlement(tx, st.id, { date: '2026-08-01' }, { unlimited: true }), approver);
  assert.equal(ok.status, 'APPROVED');
  assert.equal(await outstanding(w, c.id), 0);
  assert.equal(await owed(w, c.id), 0, 'the account balance becomes zero');
  assert.equal(await bal(w, '4040'), 360);
  assert.equal(num((await run(w, (tx) => customerLedger(tx, c.id))).closing), 0);
  assert.equal((await run(w, (tx) => receivablesAging(tx, '2026-09-01'))).rows.length, 0);
  await refused(
    run(w, (tx) => approveSettlement(tx, st.id, {}, { unlimited: true }), approver),
    'SETTLEMENT_NOT_PENDING',
  );

  // the dues change after the settlement was recorded: it must be recorded again
  const d = await debtor(w, 'Changing Customer', '9100000053');
  const st2 = await run(w, (tx) => proposeSettlement(tx, { customerId: d.c.id, reason: 'negotiated closing again' }));
  await receipt(w, d.c.id, '100', '2026-07-02');
  await refused(
    run(w, (tx) => approveSettlement(tx, st2.id, {}, { unlimited: true }), approver),
    'SETTLEMENT_STALE',
  );

  // guarantors
  const g = await debtor(w, 'Guarantor Overdue', '9100000054');
  await refused(
    run(w, (tx) => addGuarantor(tx, c.id, { relationship: 'neighbour', name: 'No Mobile' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => addGuarantor(tx, c.id, { guarantorCustomerId: c.id, relationship: 'self' })),
    'VALIDATION_FAILED',
  );
  const plain = await run(w, (tx) => addGuarantor(tx, c.id, { relationship: 'neighbour', name: 'Sunil Kale', mobile: '9876543210', documentRef: 'KYC-77' }));
  assert.deepEqual([plain.items.length, plain.warnings.length], [1, 0]);
  const both = await run(w, (tx) => addGuarantor(tx, c.id, { guarantorCustomerId: g.c.id, relationship: 'brother', limitCovered: '25000' }));
  assert.equal(both.items.length, 2);
  assert.deepEqual(both.warnings, ['Guarantor Guarantor Overdue has 2360.00 overdue'], "the guarantor's own overdue warns");
  const gone = await run(w, (tx) => removeGuarantor(tx, c.id, both.items.find((x) => x.guarantorCustomerId)!.id));
  assert.deepEqual([gone.items.length, gone.warnings.length], [1, 0]);
  assert.equal((await run(w, (tx) => listGuarantors(tx, c.id))).items[0]!.mobile, '9876543210');
});

test('reminders (UC-168) and statement (UC-166): rules by days from the due date, once each, quiet hours, a promise holds them back, the log; statement in the customer language that ties to the books, with a secure link', async () => {
  const w = await world('c9');
  const mk = async (name: string, mobile: string, language?: string) => {
    const d = await debtor(w, name, mobile);
    if (language) await db.admin.query(`UPDATE customer.customer SET language = $2 WHERE id = $1`, [d.c.id, language]);
    return d.c;
  };
  const a = await mk('Sita & Sons', '9100000061', 'hi');
  const b = await mk('Promise Keeper', '9100000062');
  await run(w, (tx) => createPromise(tx, b.id, { amount: '1000', promiseDate: '2026-07-30' }, null, '2026-07-01'));
  const saved = await run(w, (tx) =>
    saveReminderRules(tx, {
      rules: [
        {
          name: '3 days before',
          offsetDays: -3,
          channel: 'SMS',
          bodyEn: 'Dear {name}, Rs {amount} for {invoice} falls due on {due_date}. Thank you.',
          bodyHi: 'प्रिय {name}, {invoice} का {amount} {due_date} को देय है।',
        },
        {
          name: '7 days after',
          offsetDays: 7,
          channel: 'WHATSAPP',
          bodyEn: 'Dear {name}, Rs {amount} for {invoice} was due on {due_date}. Please pay at your convenience.',
        },
      ],
    }),
  );
  assert.equal(saved.length, 2);
  const enqueue: ReminderEnqueue = (m) => run(w, (tx) => enqueueMessage(tx, { ...m, purpose: 'TRANSACTIONAL', sourceType: 'credit.receivable' }));
  const day1 = new Date('2026-07-12T06:00:00Z'); // 11:30 IST, three days before the due date 07-15
  assert.deepEqual(await run(w, (tx) => runReminders(tx, enqueue, day1)), { queued: 1, suppressed: 1 }, 'the customer with a promise to pay is not reminded');
  assert.deepEqual(await run(w, (tx) => runReminders(tx, enqueue, day1)), { queued: 0, suppressed: 0 }, 'once per rule and item');
  const msg = (await q(w, `SELECT body, language, status, channel, not_before FROM comms.message WHERE customer_id = $1`, [a.id]))[0]!;
  assert.deepEqual([msg.status, msg.language, msg.channel], ['QUEUED', 'hi', 'SMS']);
  assert.match(msg.body, /प्रिय Sita & Sons, .* का Rs\. 2360\.00 15-07-2026 को देय है/);
  const sup = (await run(w, (tx) => reminderLog(tx, {}))).find((x) => x.customerId === b.id)!;
  assert.deepEqual([sup.status, sup.reason], ['SUPPRESSED', 'PROMISE_TO_PAY']);
  // 7 days after the due date, at 22:00 India time: the message waits for 8 AM
  const late = new Date('2026-07-22T16:30:00Z');
  const r2 = await run(w, (tx) => runReminders(tx, enqueue, late));
  assert.deepEqual(r2, { queued: 1, suppressed: 1 }, 'the promise (to 07-30) still holds the second customer back');
  const lateMsg = (
    await q(
      w,
      `SELECT to_char(not_before AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS nb, channel FROM comms.message WHERE customer_id = $1 AND channel = 'WHATSAPP'`,
      [a.id],
    )
  )[0]!;
  assert.deepEqual([lateMsg.nb, lateMsg.channel], ['2026-07-23T02:30', 'WHATSAPP'], 'quiet hours: 8 AM India time the next morning');
  const log = await run(w, (tx) => reminderLog(tx, {}));
  assert.deepEqual(log.map((x) => x.status).sort(), ['QUEUED', 'QUEUED', 'SUPPRESSED', 'SUPPRESSED']);
  assert.ok(
    log.every((x) => x.docNumber),
    'every line says which document it was about',
  );
});

test('statement (UC-166): in the customer language, tied to the books, escaped, with a secure link that expires', async () => {
  const w = await world('c10');
  const { c, inv } = await debtor(w, 'Sita <Bai> & Sons', '9100000071');
  await db.admin.query(`UPDATE customer.customer SET language = 'mr' WHERE id = $1`, [c.id]);
  await receipt(w, c.id, '1000', '2026-06-25');
  const all = await run(w, (tx) => customerStatement(tx, c.id));
  assert.equal(all.language, 'mr');
  assert.deepEqual(
    all.lines.map((l) => [l.label, l.document ? 'doc' : '']),
    [
      ['उधारीवर खरेदी', 'doc'],
      ['पैसे मिळाले', 'doc'],
    ],
  );
  assert.equal(all.lines[0]!.document, inv.number);
  assert.equal(num(all.closing), await outstanding(w, c.id), 'closing balance equals the receivable sub-ledger');
  const range = await run(w, (tx) => customerStatement(tx, c.id, { from: '2026-06-20', language: 'en' }));
  assert.deepEqual([range.opening === '2360.000000000' || num(range.opening) === 2360, range.lines.length, num(range.closing)], [true, 1, 1360]);
  const html = await run(w, (tx) => renderStatementHtml(tx, c.id, { language: 'hi' }));
  assert.match(html, /खाता विवरण/);
  assert.match(html, /Sita &lt;Bai&gt; &amp; Sons/, 'the name is escaped');
  assert.ok(!html.includes('<Bai>'));
  const link = await run(w, (tx) => createStatementLink(tx, c.id, { ttlDays: 7 }));
  assert.equal(link.language, 'mr');
  assert.match(await sharedStatementHtml(db.app, link.token), /खाते विवरण/);
  await refused(sharedStatementHtml(db.app, `${link.token}x`), 'NOT_FOUND');
  await refused(sharedStatementHtml(db.app, 'nonsense'), 'NOT_FOUND');
  await db.admin.query(`UPDATE credit.statement_link SET expires_at = now() - interval '1 minute'`);
  await refused(sharedStatementHtml(db.app, link.token), 'NOT_FOUND');
  // only the hash is stored
  assert.ok(!(await q(w, `SELECT token_hash FROM credit.statement_link`))[0]!.token_hash.includes(link.token.split('.')[1]!));
});

test('the daily collections pass: promises, hold rule, tasks, interest draft and reminders in one go - and a second run changes nothing', async () => {
  const w = await world('c11');
  const { c } = await debtor(w, 'Pass Customer', '9100000081');
  await run(w, (tx) => updateCreditSettings(tx, { autoHoldEnabled: true, holdOverdueDays: 10, interestEnabled: true, interestRatePa: '18' }, 1));
  await run(w, (tx) => saveReminderRules(tx, { rules: [{ name: 'on due', offsetDays: 0, channel: 'SMS', bodyEn: 'Dear {name}, Rs {amount} is due.' }] }));
  const enqueue: ReminderEnqueue = (m) => run(w, (tx) => enqueueMessage(tx, { ...m, purpose: 'TRANSACTIONAL', sourceType: 'credit.receivable' }));
  // as the scheduler runs it: no signed-in person
  const asSystem = { ...w.ctx, actorId: null } as unknown as RequestContext;
  const one = await withTenant(db.app, asSystem, (tx) => runCollectionsPass(tx, enqueue, new Date()));
  assert.equal(one.held, 1);
  assert.equal(one.tasks.created, 1);
  assert.ok(one.interestDraft, 'last month interest was drafted for review');
  const acct = await run(w, (tx) => getCreditAccount(tx, c.id));
  assert.equal(acct.hold, true);
  const two = await withTenant(db.app, asSystem, (tx) => runCollectionsPass(tx, enqueue, new Date()));
  assert.deepEqual([two.held, two.tasks.created, two.interestDraft, two.reminders.queued], [0, 0, null, 0]);
  assert.equal(await bal(w, '4910'), 0, 'the job never posts interest');
});
