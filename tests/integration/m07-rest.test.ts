import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { createCustomer } from '#customer';
import { createTerm, getCreditAccount, setCreditLimit } from '#credit';
import { addCropMap } from '#catalogue';
import {
  FULL_SALES_ACCESS,
  NO_LIMITS,
  NO_SALES_ACCESS,
  activatePromotion,
  advancesOf,
  convertToInvoice,
  createPromotion,
  createSalesOrder,
  createSalesReturn,
  crossSell,
  endPromotion,
  evaluatePromotions,
  finalizeInvoice,
  listPromotions,
  subsidizedSales,
  takeAdvance,
} from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M07: advance against a booking (UC-124), promotional schemes (UC-115), subsidized sale record (UC-130), cross-sell (UC-140), returns on a closed day (UC-132).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const other = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const D = '2026-06-15';
let k = 0;

async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '20', stockNew: '20' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', '1200', '1000')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  for (const t of ['SALES_ORDER', 'CHALLAN', 'QUOTATION'])
    await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4, '2026-27', $5)`, [
      w.tenantId,
      uuidv7(),
      w.branchId,
      t,
      `${t.slice(0, 3)}/`,
    ]);
  return w;
}

test('UC-124 an advance is taken on an open order, cannot pass the order total, and settles the invoice when the order is invoiced', async () => {
  const w = await world('a1');
  const c = await run(w.ctx, (tx) => createCustomer(tx, { name: 'Shinde Agro', mobile: '9000000901', village: 'Wadgaon' }));
  const term = await run(w.ctx, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  await run(w.ctx, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: '100000', termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );
  const walkIn = await run(w.ctx, (tx) =>
    createSalesOrder(tx, { branchId: w.branchId, partyName: 'Walk In', lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1' }] }),
  );
  await refused(
    run(w.ctx, (tx) => takeAdvance(tx, walkIn.id, { amount: '100', modeCode: 'CASH' })),
    'VALIDATION_FAILED',
  ); // no registered customer
  const o = await run(w.ctx, (tx) =>
    createSalesOrder(tx, { branchId: w.branchId, customerId: c.id, lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '3' }] }),
  );
  assert.equal(o.total, '3000.00');
  await refused(
    run(w.ctx, (tx) => takeAdvance(tx, o.id, { amount: '0', modeCode: 'CASH' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => takeAdvance(tx, o.id, { amount: '3000.01', modeCode: 'CASH' })),
    'ADVANCE_EXCEEDS_ORDER',
  );
  const a = await run(w.ctx, (tx) => takeAdvance(tx, o.id, { amount: '1000', modeCode: 'CASH' }));
  assert.equal(Number(a.onAccount), 1000, 'kept on the customer account, not allocated');
  const s = await run(w.ctx, (tx) => advancesOf(tx, o.id));
  assert.deepEqual([s.items.length, s.total, s.balanceDue], [1, '1000.00', '2000.00']);
  await refused(
    run(w.ctx, (tx) => takeAdvance(tx, o.id, { amount: '2500', modeCode: 'CASH' })),
    'ADVANCE_EXCEEDS_ORDER',
  );
  const r = await run(w.ctx, (tx) => convertToInvoice(tx, o.id, 'ORDER', `adv-${++k}`, { tenders: [{ mode: 'CASH', amount: '500' }] }, FULL_SALES_ACCESS));
  const left = await db.admin.query(
    `SELECT v.amount::text AS amount, coalesce((SELECT sum(e.amount) FROM credit.receivable_entry e WHERE e.receivable_id = v.id), 0)::text AS settled FROM credit.receivable v WHERE v.doc_id = $1`,
    [r.invoice.invoiceId],
  );
  assert.equal(Number(left.rows[0].amount) - Number(left.rows[0].settled), 1500, 'the credit rest 2500 less the advance of 1000');
  assert.equal(Number((await run(w.ctx, (tx) => advancesOf(tx, o.id))).items[0]!.onAccount), 0);
  await refused(
    run(w.ctx, (tx) => takeAdvance(tx, o.id, { amount: '10', modeCode: 'CASH' })),
    'INVALID_TRANSITION',
  ); // the order is invoiced
});

test('UC-115 a scheme is made by one person and activated by another; the best applicable one is offered, the next one is hinted, an ended or out-of-date one is not', async () => {
  const w = await world('p1');
  const body = {
    code: 'KHARIF10',
    name: 'Kharif 10% off',
    skuId: w.skuId,
    kind: 'PERCENT_OFF',
    value: '10',
    minQty: '5',
    validFrom: '2026-06-01',
    validTo: '2026-07-31',
  };
  await refused(
    run(w.ctx, (tx) => createPromotion(tx, { ...body, value: '150' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createPromotion(tx, { ...body, validTo: '2026-05-01' })),
    'VALIDATION_FAILED',
  );
  const p = await run(w.ctx, (tx) => createPromotion(tx, body));
  await refused(
    run(w.ctx, (tx) => createPromotion(tx, body)),
    'DUPLICATE',
  );
  const bulk = await run(w.ctx, (tx) => createPromotion(tx, { ...body, code: 'BULK50', name: 'Rs 50 off', kind: 'AMOUNT_OFF', value: '150', minQty: '10' }));
  const cart = (qty: string) => ({ date: D, lines: [{ skuId: w.skuId, qty }] });
  assert.equal((await run(w.ctx, (tx) => evaluatePromotions(tx, cart('6')))).applied.length, 0, 'a draft offers nothing');
  await refused(
    run(w.ctx, (tx) => activatePromotion(tx, p.id)),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const boss = other(w);
  await run(boss, (tx) => activatePromotion(tx, p.id));
  await run(boss, (tx) => activatePromotion(tx, bulk.id));
  const at6 = await run(w.ctx, (tx) => evaluatePromotions(tx, cart('6')));
  assert.deepEqual([at6.applied[0]!.code, at6.applied[0]!.discountPct], ['KHARIF10', '10.0000']);
  assert.equal(at6.upcoming[0]!.code, 'BULK50', 'add more to get the bigger saving');
  assert.equal(at6.upcoming[0]!.nextOffer!.needMoreQty, '4');
  const at10 = await run(w.ctx, (tx) => evaluatePromotions(tx, cart('10')));
  assert.equal(at10.applied[0]!.code, 'BULK50', 'the larger saving wins (150 > 100 per unit)');
  assert.equal((await run(w.ctx, (tx) => evaluatePromotions(tx, cart('4')))).applied.length, 0, 'below every minimum');
  assert.equal(
    (await run(w.ctx, (tx) => evaluatePromotions(tx, { date: '2026-09-01', lines: [{ skuId: w.skuId, qty: '10' }] }))).applied.length,
    0,
    'outside the dates',
  );
  await run(boss, (tx) => endPromotion(tx, bulk.id));
  assert.equal((await run(w.ctx, (tx) => evaluatePromotions(tx, cart('10')))).applied[0]!.code, 'KHARIF10');
  assert.equal((await run(w.ctx, (tx) => listPromotions(tx, 'ACTIVE'))).length, 1);
  await refused(
    run(w.ctx, (tx) => evaluatePromotions(tx, { date: 'today', lines: [] })),
    'VALIDATION_FAILED',
  );
});

test('UC-130 the subsidized sale record lists every sale line of a subsidized product with the farmer reference, per farmer totals, for the period and branch scope only', async () => {
  const w = await world('s1');
  const v = (await db.admin.query(`SELECT version FROM catalogue.sku WHERE id = $1`, [w.skuId])).rows[0].version;
  void v;
  await db.admin.query(`UPDATE catalogue.sku SET is_subsidized = true, requires_farmer_id = true, mrp_controlled = true WHERE id = $1`, [w.skuId]);
  const sale = (key: string, farmerRef: string, qty: string) =>
    finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: key,
        branchId: w.branchId,
        invoiceDate: D,
        tenderMode: 'CASH',
        farmerRef,
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty }],
      },
      FULL_SALES_ACCESS,
    );
  await sale('sub-1', 'FARMER-A', '2');
  await sale('sub-2', 'FARMER-A', '1');
  await sale('sub-3', 'FARMER-B', '4');
  const rep = await run(w.ctx, (tx) => subsidizedSales(tx, { from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(rep.rows.length, 3);
  const a = rep.perFarmer.find((f) => f.farmerRef === 'FARMER-A')!;
  assert.deepEqual([a.qty, Number(a.total)], ['3', 3 * Number(rep.rows[0]!.unitPrice)]);
  assert.equal((await run(w.ctx, (tx) => subsidizedSales(tx, { from: '2026-07-01', to: '2026-07-31' }))).rows.length, 0);
  assert.equal(
    (await run(w.ctx, (tx) => subsidizedSales(tx, { from: '2026-06-01', to: '2026-06-30', scope: [uuidv7()] }))).rows.length,
    0,
    'another branch scope',
  );
  await refused(
    run(w.ctx, (tx) => subsidizedSales(tx, { from: '2026-06-30', to: '2026-06-01' })),
    'VALIDATION_FAILED',
  );
  const o = await world('s2');
  assert.equal((await run(o.ctx, (tx) => subsidizedSales(tx, { from: '2026-06-01', to: '2026-06-30' }))).rows.length, 0, 'another franchise sees nothing');
});

test('UC-140 products used on the same crop as the cart are suggested, best match first, in-stock only at a branch; the cart items are never suggested', async () => {
  const w = await world('x1');
  const mk = async (code: string) => {
    const id = uuidv7();
    await db.admin
      .query(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) SELECT tenant_id, $2, $3, $3, base_uom_id FROM catalogue.sku WHERE id = $1`, [
        w.skuId,
        id,
        code,
      ])
      .catch(() => undefined);
    return id;
  };
  const a = await mk('FUNGI-1');
  const b = await mk('INSECT-1');
  const have = (await db.admin.query(`SELECT count(*)::int AS n FROM catalogue.sku WHERE id = ANY($1::uuid[])`, [[a, b]])).rows[0].n;
  assert.equal(have, 2, 'the two extra products exist');
  {
    for (const [s, crop] of [
      [w.skuId, 'Cotton'],
      [a, 'Cotton'],
      [b, 'Cotton'],
      [b, 'Soybean'],
      [w.skuId, 'Soybean'],
    ] as const)
      await db.admin.query(
        `INSERT INTO catalogue.sku_crop_map (tenant_id, id, sku_id, crop, target, target_kind, dose_qty, dose_unit) VALUES ($1, $2, $3, $4, 'Pest', 'PEST', 10, 'ml')`,
        [w.tenantId, uuidv7(), s, crop],
      );
    const r = await run(w.ctx, (tx) => crossSell(tx, { skuIds: [w.skuId] }));
    assert.deepEqual(
      r.map((x) => [x.skuCode, x.score]),
      [
        ['INSECT-1', 2],
        ['FUNGI-1', 1],
      ],
    );
    assert.ok(!r.some((x) => x.skuId === w.skuId));
    assert.equal((await run(w.ctx, (tx) => crossSell(tx, { skuIds: [w.skuId], branchId: w.branchId }))).length, 0, 'no stock of those at the branch');
  }
  await refused(
    run(w.ctx, (tx) => crossSell(tx, { skuIds: [] })),
    'VALIDATION_FAILED',
  );
  void addCropMap;
});

test('UC-132 a return dated on a closed business day is refused without the right', async () => {
  const w = await world('d1');
  const inv = await finalizeInvoice(
    db.app,
    w.ctx,
    { idempotencyKey: 'ret-1', branchId: w.branchId, invoiceDate: D, tenderMode: 'CASH', lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2' }] },
    FULL_SALES_ACCESS,
  );
  const line = (await db.admin.query(`SELECT id FROM sales.invoice_line WHERE invoice_id = $1`, [inv.result.invoiceId])).rows[0].id;
  await db.admin
    .query(`INSERT INTO sales.day_end (tenant_id, id, branch_id, business_date, closed_by, summary) VALUES ($1, $2, $3, $4::date, $5, '{}'::jsonb)`, [
      w.tenantId,
      uuidv7(),
      w.branchId,
      D,
      uuidv7(),
    ])
    .catch(async () => {
      const cols = (
        await db.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'day_end' AND table_schema = 'sales'`)
      ).rows.map((r) => r.column_name);
      throw new Error(`day_end columns: ${cols.join(',')}`);
    });
  const body = { invoiceId: inv.result.invoiceId, returnDate: D, reason: 'unused', refundMode: 'CASH', lines: [{ invoiceLineId: line, qty: '1' }] };
  await refused(
    run(w.ctx, (tx) => createSalesReturn(tx, body, undefined, NO_SALES_ACCESS, NO_LIMITS)),
    'DAY_CLOSED',
  );
  assert.ok((await run(w.ctx, (tx) => createSalesReturn(tx, body, undefined, { ...FULL_SALES_ACCESS, backdateClosedDay: true }, NO_LIMITS))).id);
});
