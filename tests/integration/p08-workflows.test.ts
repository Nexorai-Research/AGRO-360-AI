import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import { createCustomer, creditPoints, getLoyalty } from '#customer';
import { createAdjustment, createReceipt, createTerm, customerOutstanding, getCreditAccount, setCreditLimit } from '#credit';
import { FULL_SALES_ACCESS, cancelInvoice, createSalesReturn, finalizeInvoice, getInvoice } from '#sales';
import type { FinalizeInvoiceCommand, SalesAccess, SalesDeps } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 08, owner-approved work: UC-117 overdue check with a two-step override, UC-135 loyalty redemption (points as a tender, contra-revenue accounting) and UC-356 customer
// credit / debit adjustments. Real PostgreSQL; every figure is checked against the books (party sub-ledger and control accounts).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15'; // Net 30 -> due 2026-07-15
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const owed = (w: World, id: string) => run(w, (tx) => partyBalance(tx, 'CUSTOMER', id)).then(num);
const deps: SalesDeps = { limit: async () => null };
let k = 0;
const sale = (w: World, over: Partial<FinalizeInvoiceCommand> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `p8w-${++k}`,
  branchId: w.branchId,
  invoiceDate: D,
  tenders: [],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
  ...over,
}); // 2 x 1000 + 18 % GST = 2360
const fin = async (w: World, c: FinalizeInvoiceCommand, a: SalesAccess = FULL_SALES_ACCESS) => (await finalizeInvoice(db.app, w.ctx, c, a)).result;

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
  return w;
}
const setting = (w: World, key: string, value: string) =>
  db.admin.query(`INSERT INTO org.franchise_setting (tenant_id, key, value) VALUES ($1, $2, $3)`, [w.tenantId, key, value]);
async function customer(w: World, mobile: string, limit = '50000') {
  const c = await run(w, (tx) => createCustomer(tx, { name: `Test Farmer ${mobile}`, mobile, village: 'Wadgaon' }));
  const term =
    (await q(w, `SELECT id FROM credit.term WHERE name_key = 'net 30'`))[0] ??
    (await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 })));
  await run(w, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: limit, termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );
  return c;
}
const points = (w: World, id: string) => run(w, (tx) => getLoyalty(tx, id)).then((l) => l.points);
const unbalanced = (w: World) =>
  q(w, `SELECT j.id FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit)`);

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
test('UC-117 overdue: no new credit while an item is overdue; a permitted user needs a reason AND a second confirmation; cash sales are not affected', async () => {
  const w = await world('p8-od');
  const c = await customer(w, '9300000001');
  await fin(w, sale(w, { customerId: c.id })); // due 2026-07-15
  const later = '2026-08-01';
  const noOverride = { ...FULL_SALES_ACCESS, creditOverride: false };
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: later }), noOverride), 'CREDIT_OVERDUE');
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: later, creditOverrideReason: 'known good payer' }), noOverride),
    'CREDIT_OVERDUE',
  );
  // the refusal reads in plain words (a rounded amount, no internal permission code) and carries the figures so a screen can say it its own way
  const said = await finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: later }), noOverride).catch((e: unknown) => e as DomainError);
  assert.ok(said instanceof DomainError && said.code === 'CREDIT_OVERDUE');
  assert.match(said.message, /has \d+\.\d{2} overdue, the oldest for \d+ days/);
  assert.ok(!/\.\d{4}(?!\d)/.test(said.message) && !said.message.includes('sales.credit.override'), 'no four-decimal amount and no internal permission name');
  assert.ok(typeof said.details?.amount === 'string' && typeof said.details?.days === 'number', 'the amount and the age travel as details');
  // permitted + reason, but nobody confirmed yet: the caller must ask once and resend
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: later, creditOverrideReason: 'known good payer' }), FULL_SALES_ACCESS),
    'CREDIT_OVERDUE_CONFIRM_REQUIRED',
  );
  assert.equal(
    (await q(w, `SELECT count(*)::int AS n FROM sales.invoice WHERE customer_id = $1`, [c.id]))[0]!.n,
    1,
    'nothing was sold by the refused attempts',
  );
  // a cash sale to the same customer is fine
  await fin(w, sale(w, { customerId: c.id, invoiceDate: later, tenders: [{ mode: 'CASH', amount: '2360' }] }));
  // confirmed: sold, and audited
  const ok = await fin(w, sale(w, { customerId: c.id, invoiceDate: later, creditOverrideReason: 'known good payer', confirmOverdue: true }));
  assert.ok(ok.invoiceId);
  const a = await q(w, `SELECT detail FROM shared.audit_event WHERE action = 'credit.overdue.override'`);
  assert.equal(a.length, 1);
  // before the due date nothing is overdue: a normal credit sale needs no override
  const c2 = await customer(w, '9300000002');
  await fin(w, sale(w, { customerId: c2.id }), { ...FULL_SALES_ACCESS, creditOverride: false });
});

test('UC-135 redemption: points pay part of a bill at the franchise point value, within the cap, as contra revenue; the books balance', async () => {
  const w = await world('p8-redeem');
  await setting(w, 'sales.loyalty_redeem_enabled', 'true');
  await setting(w, 'sales.loyalty_point_value_paise', '50'); // 1 point = 50 paise
  const c = await customer(w, '9300000003');
  await run(w, (tx) => creditPoints(tx, c.id, 2000, 'test grant', null));
  // 1000 points x 0.50 = 500; cap 50 % of 2360 = 1180
  const inv = await fin(w, sale(w, { customerId: c.id, redeemPoints: 1000, tenders: [{ mode: 'CASH', amount: '1860' }] }));
  assert.equal(inv.creditAmount, '0.00');
  assert.equal(await points(w, c.id), 1000, 'points were spent');
  const row = (await q(w, `SELECT loyalty_points, loyalty_amount::text AS a FROM sales.invoice WHERE id = $1`, [inv.invoiceId]))[0]!;
  assert.equal(row.loyalty_points, 1000);
  assert.equal(num(row.a), 500);
  assert.equal(await bal(w, '4030'), 500, 'redemption is a reduction of revenue (contra 4030)');
  assert.deepEqual(await unbalanced(w), []);
  // a later change of the point value never touches an invoice already made
  await db.admin.query(`UPDATE org.franchise_setting SET value = '100' WHERE tenant_id = $1 AND key = 'sales.loyalty_point_value_paise'`, [w.tenantId]);
  assert.equal(num((await q(w, `SELECT loyalty_amount::text AS a FROM sales.invoice WHERE id = $1`, [inv.invoiceId]))[0]!.a), 500);
  // 1300 points x 1.00 = 1300 > cap 1180
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, redeemPoints: 1300, tenders: [{ mode: 'CASH', amount: '1060' }] }), FULL_SALES_ACCESS),
    'REDEEM_EXCEEDS_LIMIT',
  );
  // more points than the customer has
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, redeemPoints: 1100, tenders: [{ mode: 'CASH', amount: '1260' }] }), FULL_SALES_ACCESS),
    'INSUFFICIENT_POINTS',
  );
  assert.equal(await points(w, c.id), 1000, 'a refused sale spends no points (rolled back)');
  // a walk-in sale has no points
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, { redeemPoints: 10, tenders: [{ mode: 'CASH', amount: '2360' }] }), FULL_SALES_ACCESS),
    'CREDIT_NEEDS_CUSTOMER',
  );
});

test('UC-135 redemption is off unless the franchise switches it on', async () => {
  const w = await world('p8-redeem-off');
  const c = await customer(w, '9300000004');
  await run(w, (tx) => creditPoints(tx, c.id, 100, 'test grant', null));
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, { customerId: c.id, redeemPoints: 10, tenders: [{ mode: 'CASH', amount: '2350' }] }), FULL_SALES_ACCESS),
    'REDEMPTION_DISABLED',
  );
});

test('UC-135 cancellation gives the points back; a return gives back the share of points, never cash for them; shares add up exactly', async () => {
  const w = await world('p8-redeem-undo');
  await setting(w, 'sales.loyalty_redeem_enabled', 'true');
  const c = await customer(w, '9300000005');
  await run(w, (tx) => creditPoints(tx, c.id, 1000, 'test grant', null));
  // cancel
  const a = await fin(w, sale(w, { customerId: c.id, redeemPoints: 400, tenders: [{ mode: 'CASH', amount: '1960' }] }));
  assert.equal(await points(w, c.id), 600);
  await run(w, (tx) => cancelInvoice(tx, a.invoiceId, { reason: 'wrong customer' }));
  assert.equal(await points(w, c.id), 1000, 'points restored by a new ledger row');
  assert.equal(await bal(w, '4030'), 0, 'the contra revenue was reversed with the sale');
  // return: 2 units sold, 400 points = Rs 400 paid with points, 1960 in cash
  const b = await fin(w, sale(w, { customerId: c.id, redeemPoints: 400, tenders: [{ mode: 'CASH', amount: '1960' }] }));
  const line = (await run(w, (tx) => getInvoice(tx, b.invoiceId))).lines[0]!;
  const ret = (qty: string) =>
    run(w, (tx) =>
      createSalesReturn(
        tx,
        { invoiceId: b.invoiceId, returnDate: D, reason: 'not needed', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty }] },
        undefined,
        FULL_SALES_ACCESS,
        deps,
      ),
    );
  const cashBefore = await bal(w, '1010');
  await ret('1'); // half: 1180 of the bill, of which 200 was paid in points
  assert.equal(await points(w, c.id), 600 + 200, 'half the points came back');
  assert.equal(cashBefore - (await bal(w, '1010')), 980, 'cash refund = 1180 - 200 points');
  await ret('1'); // the rest: the remainder, so the shares add up to exactly 400 / 400 points
  const s = (
    await q(w, `SELECT sum(loyalty_points)::int AS p, sum(loyalty_amount)::text AS a FROM sales.sales_return WHERE invoice_id = $1`, [b.invoiceId])
  )[0]!;
  assert.equal(s.p, 400);
  assert.equal(num(s.a), 400);
  assert.equal(await points(w, c.id), 1000);
  assert.deepEqual(await unbalanced(w), []);
});

test('UC-356 credit adjustment lowers the dues (oldest first), debit adjustment raises them; sub-ledger and receivables control agree; a retry posts once', async () => {
  const w = await world('p8-adj');
  const c = await customer(w, '9300000006');
  await fin(w, sale(w, { customerId: c.id })); // 2360 due
  const base = { customerId: c.id, branchId: w.branchId, reason: 'goodwill after quality complaint', adjustmentDate: D };
  const credit = await run(w, (tx) => createAdjustment(tx, { ...base, kind: 'CREDIT', amount: '360', idempotencyKey: 'adj-1' }));
  assert.equal(credit.items.length, 1);
  assert.equal(num(await run(w, (tx) => customerOutstanding(tx, c.id))), 2000);
  assert.equal(await owed(w, c.id), 2000);
  assert.equal(await bal(w, '1100'), 2000, 'receivables control moved with the party ledger');
  assert.equal(await bal(w, '4030'), 360);
  // retry of the same key: same document, nothing posted twice
  const again = await run(w, (tx) => createAdjustment(tx, { ...base, kind: 'CREDIT', amount: '360', idempotencyKey: 'adj-1' }));
  assert.equal(again.id, credit.id);
  assert.equal(again.replayed, true);
  assert.equal(await owed(w, c.id), 2000);
  await refused(
    run(w, (tx) => createAdjustment(tx, { ...base, kind: 'CREDIT', amount: '999', idempotencyKey: 'adj-1' })),
    'IDEMPOTENCY_CONFLICT',
  );
  // debit: a late-payment charge the customer now owes
  const debit = await run(w, (tx) => createAdjustment(tx, { ...base, kind: 'DEBIT', amount: '150', idempotencyKey: 'adj-2', reason: 'return freight charge' }));
  assert.equal(debit.items.length, 0);
  assert.equal(num(await run(w, (tx) => customerOutstanding(tx, c.id))), 2150);
  assert.equal(await owed(w, c.id), 2150);
  assert.equal(await bal(w, '1100'), 2150);
  assert.equal(await bal(w, '4900'), -150, 'income is a credit balance');
  // limits of the operation
  await refused(
    run(w, (tx) => createAdjustment(tx, { ...base, kind: 'CREDIT', amount: '99999', idempotencyKey: 'adj-3' })),
    'ADJUSTMENT_EXCEEDS_DUE',
  );
  await refused(
    run(w, (tx) => createAdjustment(tx, { ...base, kind: 'CREDIT', amount: '10', reason: 'x', idempotencyKey: 'adj-4' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createAdjustment(tx, { ...base, kind: 'CREDIT', amount: '10', accountCode: '1100', idempotencyKey: 'adj-5' })),
    'VALIDATION_FAILED',
  );
  assert.deepEqual(await unbalanced(w), []);
  // a receipt still settles what is left (the adjustment did not break allocation)
  await run(w, (tx) => createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: D, modeCode: 'UPI', amount: '2150', reference: 'U9' }));
  assert.equal(num(await run(w, (tx) => customerOutstanding(tx, c.id))), 0);
  assert.equal(await owed(w, c.id), 0);
});

test('UC-356 parallel adjustments with different keys never settle more than is due; parallel retries of one key post once', async () => {
  const w = await world('p8-adj-par');
  const c = await customer(w, '9300000007');
  await fin(w, sale(w, { customerId: c.id })); // 2360
  const mk = (key: string, amount = '1000') =>
    run(w, (tx) =>
      createAdjustment(tx, {
        customerId: c.id,
        branchId: w.branchId,
        kind: 'CREDIT',
        amount,
        reason: 'parallel test',
        adjustmentDate: D,
        idempotencyKey: key,
      }),
    );
  const rs = await Promise.allSettled([mk('a'), mk('b'), mk('c'), mk('d')]);
  assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 2, '2360 allows two adjustments of 1000, not three');
  assert.equal(num(await run(w, (tx) => customerOutstanding(tx, c.id))), 360);
  assert.equal(await owed(w, c.id), 360);
  const same = await Promise.allSettled([mk('z', '100'), mk('z', '100'), mk('z', '100')]);
  assert.equal(same.filter((r) => r.status === 'fulfilled').length, 3, 'a retry is answered, not refused');
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM credit.adjustment WHERE idempotency_key = 'z'`))[0]!.n, 1);
});
