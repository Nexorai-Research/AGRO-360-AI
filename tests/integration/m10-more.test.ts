import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  cashByBranch,
  createVoucher,
  ensureStructure,
  getVoucher,
  listPostingRules,
  postGatewayFee,
  postIneligibleInputTax,
  postJournal,
  renderVoucherHtml,
  setPostingRule,
} from '#finance';
import type { FinanceAccess } from '#finance';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M10 on real PostgreSQL: posting rules (UC-178), ineligible input tax to expense (UC-179), gateway fees (UC-180), cash per branch (UC-177), printable voucher (UC-183).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, w.ctx as RequestContext, fn);
const ALL: FinanceAccess = { scope: [], perms: [] };
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const accountId = async (w: World, code: string) =>
  (await db.admin.query(`SELECT id::text FROM finance.account WHERE tenant_id = $1 AND code = $2`, [w.tenantId, code])).rows[0]?.id as string;
const balance = async (w: World, code: string) =>
  Number(
    (
      await db.admin.query(
        `SELECT coalesce(sum(l.debit - l.credit),0)::text AS v FROM finance.journal_line l JOIN finance.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE l.tenant_id = $1 AND a.code = $2`,
        [w.tenantId, code],
      )
    ).rows[0].v,
  );
async function setup(code: string): Promise<World> {
  const w = await seedWorld(db, { code });
  await run(w, (tx) => ensureStructure(tx));
  return w;
}
/** Input tax on a purchase: Dr 1300, Cr 1020 (bank). */
const inputTax = (w: World, amt: string) =>
  run(w, async (tx) =>
    postJournal(tx, {
      journalDate: '2026-06-10',
      sourceType: 'test.purchase',
      sourceId: uuidv7(),
      purpose: 'T',
      lines: [
        { accountCode: '1300', debit: amt },
        { accountCode: '1020', credit: amt },
      ],
    }),
  );

test('UC-179 ineligible input tax moves from input tax receivable to expense, once per source, never above what is receivable', async () => {
  const w = await setup('mo1');
  await run(w, (tx) => import('#finance').then((m) => m.ensureAccount(tx, '1300')));
  await inputTax(w, '500');
  await refused(
    run(w, (tx) => postIneligibleInputTax(tx, ALL, { amount: '50', reason: 'x' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => postIneligibleInputTax(tx, ALL, { amount: '900', reason: 'blocked credit' })),
    'EXCEEDS_INPUT_TAX',
  );
  const src = uuidv7();
  const a = await run(w, (tx) => postIneligibleInputTax(tx, ALL, { amount: '120.50', reason: 'blocked credit on a motor vehicle', sourceId: src }));
  const b = await run(w, (tx) => postIneligibleInputTax(tx, ALL, { amount: '120.50', reason: 'blocked credit on a motor vehicle', sourceId: src }));
  assert.equal(a.journalId, b.journalId, 'a repeat posts nothing new');
  assert.equal(await balance(w, '1300'), 379.5);
  assert.equal(await balance(w, '6920'), 120.5);
});

test('UC-178 a posting rule is effective-dated and append-only; the posting uses the account the rule names on the date', async () => {
  const w = await setup('mo2');
  await run(w, (tx) => import('#finance').then((m) => m.ensureAccount(tx, '1300')));
  await db.admin.query(
    `INSERT INTO finance.account (tenant_id, id, code, name, type, is_control, group_id, is_system) SELECT $1, $2, '6940', 'Blocked credit expense', 'EXPENSE', false, group_id, false FROM finance.account WHERE tenant_id = $1 AND code = '6900' LIMIT 1`,
    [w.tenantId, uuidv7()],
  );
  assert.equal((await run(w, (tx) => listPostingRules(tx))).defaults.INELIGIBLE_INPUT_TAX_EXPENSE, '6920');
  await refused(
    run(w, (tx) => setPostingRule(tx, { ruleKey: 'NOPE', accountCode: '6940', effectiveFrom: '2026-06-15' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => setPostingRule(tx, { ruleKey: 'INELIGIBLE_INPUT_TAX_EXPENSE', accountCode: '1020', effectiveFrom: '2026-06-15' })),
    'VALIDATION_FAILED',
  ); // must be an expense account
  await refused(
    run(w, (tx) => setPostingRule(tx, { ruleKey: 'INELIGIBLE_INPUT_TAX_EXPENSE', accountCode: '6999', effectiveFrom: '2026-06-15' })),
    'ACCOUNT_NOT_FOUND',
  );
  await run(w, (tx) => setPostingRule(tx, { ruleKey: 'INELIGIBLE_INPUT_TAX_EXPENSE', accountCode: '6940', effectiveFrom: '2026-06-15' }));
  await refused(
    run(w, (tx) => setPostingRule(tx, { ruleKey: 'INELIGIBLE_INPUT_TAX_EXPENSE', accountCode: '6940', effectiveFrom: '2026-06-15' })),
    'DUPLICATE',
  );
  await assert.rejects(
    db.admin.query(`UPDATE finance.posting_rule SET account_code = '6920' WHERE tenant_id = $1`, [w.tenantId]),
    /IMMUTABLE_RECORD|immutable/i,
  );
  await inputTax(w, '300');
  const early = await run(w, (tx) => postIneligibleInputTax(tx, ALL, { amount: '10', reason: 'before the rule', date: '2026-06-12' }));
  assert.equal(early.expenseCode, '6920', 'the default applies before the rule starts');
  const late = await run(w, (tx) => postIneligibleInputTax(tx, ALL, { amount: '20', reason: 'after the rule', date: '2026-06-20' }));
  assert.equal(late.expenseCode, '6940');
  assert.equal(await balance(w, '6940'), 20);
});

test('UC-180 a gateway fee debits the fee expense and the GST on it and credits the bank; a repeat posts once; cash is refused', async () => {
  const w = await setup('mo3');
  const bank = await accountId(w, '1020');
  const cash = await accountId(w, '1010');
  await refused(
    run(w, (tx) => postGatewayFee(tx, ALL, { accountId: cash, fee: '10' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => postGatewayFee(tx, ALL, { accountId: bank, fee: '-1' })),
    'VALIDATION_FAILED',
  );
  const src = uuidv7();
  const a = await run(w, (tx) => postGatewayFee(tx, ALL, { accountId: bank, fee: '100', gst: '18', reference: 'settlement 77', sourceId: src }));
  assert.equal(a.total, '118.00');
  const b = await run(w, (tx) => postGatewayFee(tx, ALL, { accountId: bank, fee: '100', gst: '18', sourceId: src }));
  assert.equal(a.journalId, b.journalId);
  assert.equal(await balance(w, '6930'), 100);
  assert.equal(await balance(w, '1300'), 18);
  assert.equal(await balance(w, '1020'), -118);
});

test('UC-177 cash is shown per branch, a branch-limited user sees only theirs, and the branches add up to the cash ledger', async () => {
  const w = await setup('mo4');
  const other = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name, state_code) VALUES ($1, $2, 'B2', 'Second branch', '27')`, [w.tenantId, other]);
  const put = (branchId: string, amt: string) =>
    run(w, (tx) =>
      postJournal(tx, {
        journalDate: '2026-06-10',
        sourceType: 'test.cash',
        sourceId: uuidv7(),
        purpose: 'T',
        lines: [
          { accountCode: '1010', debit: amt, branchId },
          { accountCode: '1020', credit: amt, branchId },
        ],
      }),
    );
  await put(w.branchId, '1000');
  await put(other, '250.50');
  const all = await run(w, (tx) => cashByBranch(tx, ALL, {}));
  assert.equal(all.branches.length, 2);
  assert.equal(all.branches.find((x) => x.branchId === other)!.cash, '250.50');
  assert.equal(all.total, '1250.50');
  assert.equal(String(await balance(w, '1010')), '1250.5');
  const mine = await run(w, (tx) => cashByBranch(tx, { scope: [w.branchId], perms: [] }, {}));
  assert.deepEqual(
    mine.branches.map((x) => x.branchId),
    [w.branchId],
  );
  const past = await run(w, (tx) => cashByBranch(tx, ALL, { asOn: '2026-06-01' }));
  assert.equal(past.total, '0.00');
  await refused(
    run(w, (tx) => cashByBranch(tx, ALL, { asOn: '2099-01-01' })),
    'VALIDATION_FAILED',
  );
});

test('UC-183 the printable voucher shows the lines and total, escapes text, and another franchise cannot read it', async () => {
  const w = await setup('mo5');
  const other = await setup('mo6');
  const exp = await accountId(w, '6900');
  const cash = await accountId(w, '1010');
  const v = await run(w, (tx) =>
    createVoucher(tx, ALL, 'PAYMENT', {
      voucherDate: '2026-06-10',
      narration: 'Office <b>tea</b> & snacks',
      paidFromAccountId: cash,
      items: [{ accountId: exp, amount: '75' }],
      postNow: true,
    }),
  );
  const html = renderVoucherHtml(await run(w, (tx) => getVoucher(tx, v.id)));
  assert.match(html, /Payment Voucher/);
  assert.match(html, /Office &lt;b&gt;tea&lt;\/b&gt; &amp; snacks/);
  assert.match(html, /75/);
  assert.doesNotMatch(html, /<b>tea<\/b>/);
  await refused(
    run(other, (tx) => getVoucher(tx, v.id)),
    'NOT_FOUND',
  );
});
