import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { awardRfq, cancelRfq, closeRfq, compareRfq, createRfq, createSupplier, getOrder, getRfq, listRfqs, recordQuote, sendRfq } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 request for quotation, quote comparison and award (UC-G04, UC-G05) on real PostgreSQL.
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

async function setup(code: string) {
  const w = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  const sup = async (name: string) => (await run(w.ctx, (tx) => createSupplier(tx, { name, stateCode: '27', creditDays: 30 }))).id;
  const a = await sup('Alpha Agro');
  const b = await sup('Beta Agro');
  const c = await sup('Gamma Agro');
  return { w, a, b, c };
}

test('an RFQ is raised for several suppliers, sent, quoted (a re-quote replaces), compared with the lowest flagged, and closed', async () => {
  const { w, a, b, c } = await setup('rfq1');
  await refused(
    run(w.ctx, (tx) => createRfq(tx, { branchId: w.branchId, supplierIds: [a], lines: [{ skuId: w.skuId, qty: '10' }] })),
    'VALIDATION_FAILED',
  ); // two suppliers at least, otherwise nothing to compare
  await refused(
    run(w.ctx, (tx) => createRfq(tx, { branchId: w.branchId, supplierIds: [a, b], lines: [] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createRfq(tx, { branchId: w.branchId, supplierIds: [a, uuidv7()], lines: [{ skuId: w.skuId, qty: '10' }] })),
    'NOT_FOUND',
  );
  const r = await run(w.ctx, (tx) =>
    createRfq(tx, { branchId: w.branchId, supplierIds: [a, b, c], quoteBy: '2026-12-01', lines: [{ skuId: w.skuId, qty: '10' }] }),
  );
  assert.equal(r.status, 'DRAFT');
  assert.match(r.number, /^RFQ-/);
  const line = r.lines![0]!.id;
  await refused(
    run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: a, prices: [{ rfqLineId: line, unitPrice: '100' }] })),
    'INVALID_TRANSITION',
  ); // not sent yet
  assert.equal((await run(w.ctx, (tx) => sendRfq(tx, r.id))).status, 'SENT');
  await refused(
    run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: uuidv7(), prices: [{ rfqLineId: line, unitPrice: '100' }] })),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: a, prices: [{ rfqLineId: line, unitPrice: '10.12345' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => closeRfq(tx, r.id)),
    'NO_QUOTES',
  );
  await run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: a, deliveryDays: 5, prices: [{ rfqLineId: line, unitPrice: '120' }] }));
  await run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: b, deliveryDays: 9, paymentTerms: '45 days', prices: [{ rfqLineId: line, unitPrice: '100' }] }));
  await run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: a, deliveryDays: 4, prices: [{ rfqLineId: line, unitPrice: '110' }] })); // replaces the first
  const cmp = await run(w.ctx, (tx) => compareRfq(tx, r.id));
  assert.deepEqual(
    cmp.lines[0]!.quotes.map((q) => [q.supplierId, q.unitPrice, q.lowest]),
    [
      [b, '100.0000', true],
      [a, '110.0000', false],
    ],
  );
  assert.equal(cmp.lines[0]!.lowestSupplierId, b);
  const sc = cmp.suppliers.find((s) => s.supplierId === c)!;
  assert.deepEqual([sc.quoteId, sc.quotedLines, sc.coversAll], [null, 0, false], 'a supplier that has not quoted is shown');
  assert.equal(cmp.suppliers.find((s) => s.supplierId === a)!.total, '1100.00');
  assert.equal((await run(w.ctx, (tx) => closeRfq(tx, r.id))).status, 'CLOSED');
  await refused(
    run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: c, prices: [{ rfqLineId: line, unitPrice: '90' }] })),
    'INVALID_TRANSITION',
  ); // quoting has ended
  assert.equal((await run(w.ctx, (tx) => listRfqs(tx, { status: 'CLOSED' }))).length, 1);
});

test('the award is made by someone else, needs a reason for a dearer quote, and raises a draft purchase order at the quoted price', async () => {
  const { w, a, b } = await setup('rfq2');
  const r = await run(w.ctx, (tx) => createRfq(tx, { branchId: w.branchId, supplierIds: [a, b], lines: [{ skuId: w.skuId, qty: '10' }] }));
  const line = r.lines![0]!.id;
  await run(w.ctx, (tx) => sendRfq(tx, r.id));
  await run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: a, prices: [{ rfqLineId: line, unitPrice: '120' }] }));
  await run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: b, prices: [{ rfqLineId: line, unitPrice: '100' }] }));
  const body = (supplierId: string, reason?: string) => ({
    warehouseId: w.warehouseId,
    awards: [{ rfqLineId: line, supplierId, ...(reason ? { reason } : {}) }],
  });
  const approver = other(w);
  await refused(
    run(approver, (tx) => awardRfq(tx, r.id, body(b))),
    'INVALID_TRANSITION',
  ); // not closed yet
  await run(w.ctx, (tx) => closeRfq(tx, r.id));
  await refused(
    run(w.ctx, (tx) => awardRfq(tx, r.id, body(b))),
    'SELF_APPROVAL_FORBIDDEN',
  );
  await refused(
    run(approver, (tx) => awardRfq(tx, r.id, body(a))),
    'VALIDATION_FAILED',
  ); // dearer quote, no reason
  await refused(
    run(approver, (tx) => awardRfq(tx, r.id, { warehouseId: w.warehouseId, awards: [] })),
    'VALIDATION_FAILED',
  );
  const done = await run(approver, (tx) => awardRfq(tx, r.id, body(a, 'only Alpha delivers before sowing')));
  assert.equal(done.rfq.status, 'AWARDED');
  assert.equal(done.rfq.awardedBy, approver.actorId);
  assert.equal(done.orderIds.length, 1);
  const po = await run(approver, (tx) => getOrder(tx, done.orderIds[0]!));
  assert.equal(po.supplierId, a);
  assert.equal(po.status, 'DRAFT');
  assert.equal(Number(po.lines[0]!.rate), 120);
  assert.equal(
    (await run(approver, (tx) => awardRfq(tx, r.id, body(a, 'only Alpha delivers before sowing')))).orderIds[0],
    done.orderIds[0],
    'a repeat gives the same order',
  );
  const cmp = await run(w.ctx, (tx) => compareRfq(tx, r.id));
  assert.ok(cmp.lines[0]!.awardedQuoteId);
  await refused(
    run(w.ctx, (tx) => cancelRfq(tx, r.id)),
    'INVALID_TRANSITION',
  );
});

test('a cancelled RFQ takes no quotes; another franchise cannot see or award it', async () => {
  const { w, a, b } = await setup('rfq3');
  const o = await setup('rfq4');
  const r = await run(w.ctx, (tx) => createRfq(tx, { branchId: w.branchId, supplierIds: [a, b], lines: [{ skuId: w.skuId, qty: '3' }] }));
  await run(w.ctx, (tx) => sendRfq(tx, r.id));
  assert.equal((await run(w.ctx, (tx) => cancelRfq(tx, r.id))).status, 'CANCELLED');
  await refused(
    run(w.ctx, (tx) => recordQuote(tx, r.id, { supplierId: a, prices: [{ rfqLineId: r.lines![0]!.id, unitPrice: '5' }] })),
    'INVALID_TRANSITION',
  );
  await refused(
    run(o.w.ctx, (tx) => getRfq(tx, r.id)),
    'NOT_FOUND',
  );
  await refused(
    run(other(o.w), (tx) => awardRfq(tx, r.id, { warehouseId: o.w.warehouseId, awards: [] })),
    'NOT_FOUND',
  );
  assert.equal((await run(o.w.ctx, (tx) => listRfqs(tx, {}))).length, 0);
});
