import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance } from '#finance';
import {
  NO_ACCESS,
  NO_LIMITS,
  allocate,
  applyLandedCost,
  approveOrder,
  cancelLandedCost,
  createGrn,
  createLandedCost,
  createOrder,
  createScheme,
  createSupplier,
  entitlement,
  getLandedCost,
  getScheme,
  listLandedCosts,
  listSchemeClaims,
  listSchemes,
  raiseSchemeClaim,
  receiveGrn,
  rejectSchemeClaim,
  schemeFreeQtyFor,
  setSchemeStatus,
  settleSchemeClaim,
  submitOrder,
} from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 company schemes and claims (UC-106) and landed cost allocation (UC-107 / UC-305) on real PostgreSQL: entitlement from posted receipts, claims followed to settlement,
// charges spread over a receipt and capitalised into stock (ledger + books agree), the part already sold going to cost of goods sold, maker-checker on apply.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

interface PW extends World {
  quarantineId: string;
  supplierId: string;
  officer: string; // creates orders / receipts
  approver: string;
  accountant: string;
}
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) => withTenant(db.app, actor ? as(w, actor) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);

/** A franchise with stock-less SKU (batch + expiry tracked, GST 5 %), a quarantine warehouse, branch state 27 and one active supplier in state 27. */
async function world(code: string, opts: { supplierState?: string } = {}): Promise<PW> {
  const base = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  const w: PW = { ...base, quarantineId: uuidv7(), supplierId: '', officer: uuidv7(), approver: uuidv7(), accountant: uuidv7() };
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'QRN', 'Quarantine', 'QUARANTINE')`, [
    w.tenantId,
    w.quarantineId,
    w.branchId,
  ]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  const s = await run(
    w,
    (tx) =>
      createSupplier(tx, {
        name: 'Coromandel Agro Pvt Ltd',
        gstin: (opts.supplierState ?? '27') === '29' ? '29AAACC1234F1Z4' : '27AAACC1234F1Z8',
        stateCode: opts.supplierState ?? '27',
        creditDays: 30,
      }),
    w.officer,
  );
  w.supplierId = s.id;
  return w;
}
const order = (w: PW, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
  branchId: w.branchId,
  supplierId: w.supplierId,
  warehouseId: w.warehouseId,
  orderDate: '2026-06-01',
  lines: [{ skuId: w.skuId, qty: '10', rate: '1000', ...line }],
  ...over,
});
/** An APPROVED order (created by the officer, approved by another user). */
async function approvedOrder(w: PW, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) {
  const po = await run(w, (tx) => createOrder(tx, order(w, over, line)), w.officer);
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined), w.officer);
  return run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.approver);
}
const grnBody = (po: { id: string; lines: { id: string }[] }, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
  poId: po.id,
  receiptDate: '2026-06-10',
  lines: [{ poLineId: po.lines[0]!.id, receivedQty: '6', batchNo: 'BA1', mfgDate: '2026-06-01', expiryDate: '2028-06-01', ...line }],
  ...over,
});
async function receipt(w: PW, po: { id: string; lines: { id: string }[] }, over: Record<string, unknown> = {}, line: Record<string, unknown> = {}) {
  const g = await run(w, (tx) => createGrn(tx, grnBody(po, over, line)), w.officer);
  return run(w, (tx) => receiveGrn(tx, g.id), w.officer);
}

const dec = (s: string) => Number(s);
async function valueOf(w: World): Promise<number> {
  const r = await db.admin.query(`SELECT coalesce(sum(qty_base * coalesce(unit_cost, 0)), 0)::text AS v FROM inventory.stock_movement WHERE tenant_id = $1`, [
    w.tenantId,
  ]);
  return Number(Number(r.rows[0].v).toFixed(4));
}

test('allocation: by value, quantity or weight, the rounding remainder lands on the last line and the lines always add up to the charges', () => {
  const D = (s: string) => BigInt(Math.round(Number(s) * 1e9));
  const sum = (a: bigint[]) => a.reduce((x, y) => x + y, 0n);
  assert.deepEqual(
    allocate(D('100'), [D('1'), D('1'), D('1')]).map((x) => Number(x) / 1e9),
    [33.3333, 33.3333, 33.3334],
  );
  assert.equal(sum(allocate(D('420'), [D('6000'), D('2500'), D('1500')])), D('420'));
  assert.deepEqual(
    allocate(D('90'), [D('2'), 0n, D('1')]).map((x) => Number(x) / 1e9),
    [60, 0, 30],
    'a zero basis gets nothing',
  );
  assert.throws(() => allocate(D('10'), [0n, 0n]), /nothing to spread/);
});

test('landed cost: charges spread over the receipt, applied by someone else, capitalised into the batch cost with the ledger and the books in step', async () => {
  const w = await world('lc1');
  const po = await approvedOrder(w);
  const g = await receipt(w, po); // 6 accepted at 1000
  const before1200 = await bal(w, '1200');
  const valBefore = await valueOf(w);
  await refused(
    run(w, (tx) => createLandedCost(tx, { grnId: g.id, method: 'VALUE', charges: [{ kind: 'TEA', amount: '10' }] }), w.officer),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createLandedCost(tx, { grnId: g.id, method: 'VALUE', charges: [{ kind: 'FREIGHT', amount: '0' }] }), w.officer),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createLandedCost(tx, { grnId: g.id, method: 'WEIGHT', charges: [{ kind: 'FREIGHT', amount: '10' }] }), w.officer),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createLandedCost(tx, { grnId: uuidv7(), method: 'QTY', charges: [{ kind: 'FREIGHT', amount: '10' }] }), w.officer),
    'NOT_FOUND',
  );
  const draftGrn = await run(w, (tx) => createGrn(tx, grnBody(po, { receiptDate: '2026-06-11' }, { batchNo: 'BA2' })), w.officer);
  await refused(
    run(w, (tx) => createLandedCost(tx, { grnId: draftGrn.id, method: 'QTY', charges: [{ kind: 'FREIGHT', amount: '10' }] }), w.officer),
    'INVALID_STATE',
  );
  const lc = await run(
    w,
    (tx) =>
      createLandedCost(tx, {
        grnId: g.id,
        method: 'VALUE',
        charges: [
          { kind: 'FREIGHT', amount: '300' },
          { kind: 'LOADING', amount: '120.50', note: 'two labourers' },
        ],
      }),
    w.officer,
  );
  assert.equal(lc.status, 'DRAFT');
  assert.equal(lc.total, '420.5000');
  assert.equal(lc.lines![0]!.allocated, '420.5000');
  assert.equal(await valueOf(w), valBefore, 'a draft changes nothing');
  await refused(
    run(w, (tx) => applyLandedCost(tx, lc.id), w.officer),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const done = await run(w, (tx) => applyLandedCost(tx, lc.id), w.approver);
  assert.equal(done.status, 'APPLIED');
  assert.equal(done.capitalised, '420.5000');
  assert.equal(done.expensed, '0.0000');
  assert.equal(done.appliedBy, w.approver);
  assert.equal(await valueOf(w), Number((valBefore + 420.5).toFixed(4)), 'the stock ledger value rose by the charge');
  assert.equal(await bal(w, '1200'), before1200 + 420.5, 'and so did the inventory control account');
  const avg = (
    await q(w, `SELECT avg_cost::text AS a, on_hand::text AS h FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND on_hand > 0`, [
      w.warehouseId,
      w.skuId,
    ])
  )[0]!;
  assert.equal(dec(avg.h), 6, 'no quantity moved');
  assert.ok(Math.abs(dec(avg.a) - (1000 + 420.5 / 6)) < 0.0001, 'the average cost carries the charge');
  assert.equal((await run(w, (tx) => applyLandedCost(tx, lc.id), w.approver)).status, 'APPLIED', 'a repeated apply is safe');
  const j = await q(
    w,
    `SELECT sum(l.debit)::text AS d, sum(l.credit)::text AS c FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id WHERE j.source_id = $1`,
    [lc.id],
  );
  assert.equal(dec(j[0]!.d), 420.5);
  assert.equal(j[0]!.d, j[0]!.c, 'the journal balances');
  await refused(
    run(w, (tx) => cancelLandedCost(tx, lc.id), w.officer),
    'INVALID_TRANSITION',
  );
  assert.equal((await run(w, (tx) => listLandedCosts(tx, { grnId: g.id }))).length, 1);
});

test('landed cost: charges on goods already sold go to cost of goods sold, only the stock still here is capitalised; a draft can be cancelled', async () => {
  const w = await world('lc2');
  const po = await approvedOrder(w);
  const g = await receipt(w, po); // 6 accepted
  // 4 of the 6 have been sold: stock on hand is 2
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = 2 WHERE tenant_id = $1 AND warehouse_id = $2 AND sku_id = $3`, [
    w.tenantId,
    w.warehouseId,
    w.skuId,
  ]);
  const cogs0 = await bal(w, '5010');
  const lc = await run(w, (tx) => createLandedCost(tx, { grnId: g.id, method: 'QTY', charges: [{ kind: 'FREIGHT', amount: '600' }] }), w.officer);
  const done = await run(w, (tx) => applyLandedCost(tx, lc.id), w.approver);
  assert.equal(done.capitalised, '200.0000', '2 of 6 units are still in stock');
  assert.equal(done.expensed, '400.0000');
  assert.equal(await bal(w, '5010'), cogs0 + 400);
  const again = await run(w, (tx) => createLandedCost(tx, { grnId: g.id, method: 'QTY', charges: [{ kind: 'OTHER', amount: '50' }] }), w.officer);
  assert.equal((await run(w, (tx) => cancelLandedCost(tx, again.id), w.officer)).status, 'CANCELLED');
  await refused(
    run(w, (tx) => applyLandedCost(tx, again.id), w.approver),
    'INVALID_TRANSITION',
  );
});

test('landed cost: another franchise cannot see or apply it', async () => {
  const a = await world('lc3');
  const b = await world('lc4');
  const g = await receipt(a, await approvedOrder(a));
  const lc = await run(a, (tx) => createLandedCost(tx, { grnId: g.id, method: 'QTY', charges: [{ kind: 'FREIGHT', amount: '10' }] }), a.officer);
  await refused(
    run(b, (tx) => getLandedCost(tx, lc.id)),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => applyLandedCost(tx, lc.id), b.approver),
    'NOT_FOUND',
  );
  assert.equal((await run(b, (tx) => listLandedCosts(tx, {}))).length, 0);
});

test('entitlement: the highest slab reached, once or for every full multiple', () => {
  const slabs = [
    { minQty: '100', freeQty: '10' },
    { minQty: '200', freeQty: '25' },
  ];
  assert.equal(entitlement(slabs, '99', false).entitled, '0.000000');
  assert.equal(entitlement(slabs, '150', false).entitled, '10.000000');
  assert.equal(entitlement(slabs, '250', false).entitled, '25.000000');
  assert.equal(entitlement([{ minQty: '100', freeQty: '10' }], '250', true).entitled, '20.000000');
});

test('scheme: slabs earn free quantity from posted receipts in the period; the shortfall is claimed and followed to settlement or rejection', async () => {
  const w = await world('sc1');
  await refused(
    run(w, (tx) =>
      createScheme(tx, {
        code: 'BAD',
        name: 'Bad slabs',
        supplierId: w.supplierId,
        skuId: w.skuId,
        validFrom: '2026-06-01',
        validTo: '2026-06-30',
        slabs: [
          { minQty: '100', freeQty: '10' },
          { minQty: '200', freeQty: '5' },
        ],
      }),
    ),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) =>
      createScheme(tx, {
        code: 'BAD2',
        name: 'Backwards',
        supplierId: w.supplierId,
        skuId: w.skuId,
        validFrom: '2026-06-30',
        validTo: '2026-06-01',
        slabs: [{ minQty: '100', freeQty: '10' }],
      }),
    ),
    'VALIDATION_FAILED',
  );
  const s = await run(w, (tx) =>
    createScheme(tx, {
      code: 'KHARIF-26',
      name: 'Kharif 2026 volume scheme',
      supplierId: w.supplierId,
      skuId: w.skuId,
      validFrom: '2026-06-01',
      validTo: '2026-06-30',
      slabs: [
        { minQty: '100', freeQty: '10' },
        { minQty: '200', freeQty: '25' },
      ],
    }),
  );
  assert.equal(s.slabs.length, 2);
  await refused(
    run(w, (tx) =>
      createScheme(tx, {
        code: 'KHARIF-26',
        name: 'Same code',
        supplierId: w.supplierId,
        skuId: w.skuId,
        validFrom: '2027-01-01',
        validTo: '2027-01-31',
        slabs: [{ minQty: '1', freeQty: '1' }],
      }),
    ),
    'DUPLICATE',
  );
  await refused(
    run(w, (tx) =>
      createScheme(tx, {
        code: 'OVERLAP',
        name: 'Overlapping scheme',
        supplierId: w.supplierId,
        skuId: w.skuId,
        validFrom: '2026-06-15',
        validTo: '2026-07-15',
        slabs: [{ minQty: '1', freeQty: '1' }],
      }),
    ),
    'SCHEME_OVERLAP',
  );
  // nothing bought yet
  assert.equal((await run(w, (tx) => getScheme(tx, s.id))).standing!.claimableQty, '0.000000');
  await refused(
    run(w, (tx) => raiseSchemeClaim(tx, s.id, {}), w.officer),
    'NOTHING_TO_CLAIM',
  );
  // 100 bought on 10 June with 4 given free; another 100 bought in July is outside the period
  const po1 = await approvedOrder(w, {}, { qty: '100' });
  await receipt(w, po1, {}, { receivedQty: '100', freeQty: '4' });
  const po2 = await approvedOrder(w, {}, { qty: '100' });
  await receipt(w, po2, { receiptDate: '2026-07-05' }, { receivedQty: '100', batchNo: 'BA2' });
  const st = (await run(w, (tx) => getScheme(tx, s.id))).standing!;
  assert.deepEqual([st.purchasedQty, st.entitledQty, st.receivedFreeQty, st.claimableQty], ['100.000000', '10.000000', '4.000000', '6.000000']);
  const hint = await run(w, (tx) => schemeFreeQtyFor(tx, { supplierId: w.supplierId, skuId: w.skuId, qty: '100', onDate: '2026-06-20' }));
  assert.equal(hint.additionalFreeQty, '15.000000', 'buying 100 more reaches the 200 slab: 25 - 10');
  assert.equal(
    (await run(w, (tx) => schemeFreeQtyFor(tx, { supplierId: w.supplierId, skuId: w.skuId, qty: '100', onDate: '2026-08-20' }))).schemeId,
    null,
    'no scheme after the period',
  );
  await refused(
    run(w, (tx) => raiseSchemeClaim(tx, s.id, { qty: '7' }), w.officer),
    'CLAIM_EXCEEDS_SHORTFALL',
  );
  const c1 = await run(w, (tx) => raiseSchemeClaim(tx, s.id, { qty: '4', note: 'free goods short' }), w.officer);
  assert.equal(c1.status, 'OPEN');
  assert.equal(c1.value, '4000.00', 'valued at the latest purchase cost: 4 x 1000');
  const c2 = await run(w, (tx) => raiseSchemeClaim(tx, s.id, {}), w.officer);
  assert.equal(c2.claimQty, '2.000000', 'the rest of the shortfall');
  await refused(
    run(w, (tx) => raiseSchemeClaim(tx, s.id, {}), w.officer),
    'NOTHING_TO_CLAIM',
  );
  await refused(
    run(w, (tx) => settleSchemeClaim(tx, c1.id, { settledQty: '4' }), w.officer),
    'VALIDATION_FAILED',
  );
  const settled = await run(w, (tx) => settleSchemeClaim(tx, c1.id, { settledQty: '4', note: 'credit note CN-17 received' }), w.officer);
  assert.deepEqual([settled.status, settled.settledQty], ['SETTLED', '4.000000']);
  await refused(
    run(w, (tx) => settleSchemeClaim(tx, c1.id, { note: 'again' }), w.officer),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w, (tx) => rejectSchemeClaim(tx, c2.id, 'x'), w.officer),
    'VALIDATION_FAILED',
  );
  const rej = await run(w, (tx) => rejectSchemeClaim(tx, c2.id, 'supplier says the scheme ended'), w.officer);
  assert.equal(rej.status, 'REJECTED');
  assert.equal((await run(w, (tx) => getScheme(tx, s.id))).standing!.claimableQty, '2.000000', 'a rejected claim frees its quantity again');
  assert.equal((await run(w, (tx) => listSchemeClaims(tx, { status: 'OPEN' }))).length, 0);
  assert.equal((await run(w, (tx) => listSchemeClaims(tx, { supplierId: w.supplierId }))).length, 2);
  // switching off
  assert.equal((await run(w, (tx) => setSchemeStatus(tx, s.id, 'INACTIVE'))).status, 'INACTIVE');
  assert.equal((await run(w, (tx) => listSchemes(tx, { status: 'ACTIVE' }))).length, 0);
});

test('scheme: another franchise sees none of it', async () => {
  const a = await world('sc2');
  const b = await world('sc3');
  const s = await run(a, (tx) =>
    createScheme(tx, {
      code: 'ISO',
      name: 'Isolation scheme',
      supplierId: a.supplierId,
      skuId: a.skuId,
      validFrom: '2026-06-01',
      validTo: '2026-06-30',
      slabs: [{ minQty: '10', freeQty: '1' }],
    }),
  );
  await refused(
    run(b, (tx) => getScheme(tx, s.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(b, (tx) => listSchemes(tx, {}))).length, 0);
  await refused(
    run(b, (tx) => raiseSchemeClaim(tx, s.id, {}), b.officer),
    'NOT_FOUND',
  );
});
