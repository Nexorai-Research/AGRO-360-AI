import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance } from '#finance';
import {
  NO_ACCESS,
  NO_LIMITS,
  approveOrder,
  createBill,
  createGrn,
  createOrder,
  createReturn,
  createReturnDraft,
  createSupplier,
  discardReturnDraft,
  getReturnDraft,
  listReturnDrafts,
  postBill,
  postReturnDraft,
  receiveGrn,
  submitOrder,
} from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 purchase return DRAFT (UC-263, UC-269) against a real PostgreSQL: a draft moves no stock and posts no journal; posting runs the real return; a decided draft never changes.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

interface PW extends World {
  supplierId: string;
  officer: string;
  approver: string;
  accountant: string;
}
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) => withTenant(db.app, actor ? as(w, actor) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const onHand = async (w: World) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [w.warehouseId]))[0]!.n);

async function world(code: string): Promise<PW> {
  const base = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  const w: PW = { ...base, supplierId: '', officer: uuidv7(), approver: uuidv7(), accountant: uuidv7() };
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  const s = await run(w, (tx) => createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }), w.officer);
  w.supplierId = s.id;
  return w;
}

/** A POSTED bill of 10 units at 1000 (GST 5 percent), the stock is in the warehouse. */
async function postedBill(w: PW, invoiceNo = 'RD-1', post = true) {
  const po = await run(
    w,
    (tx) =>
      createOrder(tx, {
        branchId: w.branchId,
        supplierId: w.supplierId,
        warehouseId: w.warehouseId,
        orderDate: '2026-06-01',
        lines: [{ skuId: w.skuId, qty: '10', rate: '1000' }],
      }),
    w.officer,
  );
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined), w.officer);
  const ap = await run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), w.approver);
  const g = await run(
    w,
    (tx) =>
      createGrn(tx, {
        poId: ap.id,
        receiptDate: '2026-06-10',
        lines: [{ poLineId: ap.lines[0]!.id, receivedQty: '10', batchNo: 'BA1', mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
      }),
    w.officer,
  );
  const rg = await run(w, (tx) => receiveGrn(tx, g.id), w.officer);
  const b = await run(
    w,
    (tx) =>
      createBill(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        supplierInvoiceNo: invoiceNo,
        invoiceDate: '2026-06-12',
        lines: [{ grnLineId: rg.lines[0]!.id, qty: '10', rate: '1000' }],
      }),
    w.officer,
  );
  return { open: b, posted: post ? await run(w, (tx) => postBill(tx, b.id), w.accountant) : b };
}
const body = (pb: { id: string; lines: { id: string }[] }, qty: string, over: Record<string, unknown> = {}) => ({
  billId: pb.id,
  returnDate: '2026-06-15',
  reason: 'EXPIRED',
  lines: [{ billLineId: pb.lines[0]!.id, qty }],
  ...over,
});

test('a draft moves no stock and posts no journal; posting it runs the real return (UC-263)', async () => {
  const w = await world('rd-post');
  const { posted: pb } = await postedBill(w);
  const stock0 = await onHand(w);
  const payable0 = await bal(w, '2010');
  const d = await run(w, (tx) => createReturnDraft(tx, body(pb, '4'), undefined, { source: 'AI', sourceRef: 'rec-1' }), w.officer);
  assert.equal(d.status, 'DRAFT');
  assert.equal(d.source, 'AI');
  assert.equal(num(d.lines[0]!.qty), 4);
  assert.equal(await onHand(w), stock0, 'a draft does not move stock');
  assert.equal(await bal(w, '2010'), payable0, 'a draft does not touch the books');
  assert.equal((await q(w, `SELECT 1 FROM procurement.purchase_return`)).length, 0, 'and there is no return or debit note yet');
  const done = await run(w, (tx) => postReturnDraft(tx, d.id, {}), w.accountant);
  assert.equal(done.draft.status, 'POSTED');
  assert.equal(done.draft.returnId, done.return.id);
  assert.equal(done.return.number, 'DN1/26/000001');
  assert.equal(await onHand(w), stock0 - 4, 'posting moves the stock out');
  assert.equal(await bal(w, '2010'), payable0 + 4200, 'and reduces what we owe');
  await refused(
    run(w, (tx) => postReturnDraft(tx, d.id, {})),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w, (tx) => discardReturnDraft(tx, d.id, { reason: 'too late' })),
    'INVALID_TRANSITION',
  );
});

test('the quantity counts posted returns and open drafts; discarding frees it (UC-263)', async () => {
  const w = await world('rd-qty');
  const { posted: pb } = await postedBill(w);
  const d1 = await run(w, (tx) => createReturnDraft(tx, body(pb, '6')));
  await refused(
    run(w, (tx) => createReturnDraft(tx, body(pb, '5'))),
    'RETURN_EXCEEDS_BILLED',
  );
  await run(w, (tx) => discardReturnDraft(tx, d1.id, { reason: 'supplier will collect' }));
  const d2 = await run(w, (tx) => createReturnDraft(tx, body(pb, '5')));
  await run(w, (tx) => createReturn(tx, body(pb, '3')));
  await refused(
    run(w, (tx) => createReturnDraft(tx, body(pb, '3'))),
    'RETURN_EXCEEDS_BILLED',
  );
  // 10 billed - 3 returned leaves 7, and the draft of 5 still fits when it is posted
  const done = await run(w, (tx) => postReturnDraft(tx, d2.id, {}));
  assert.equal(done.draft.status, 'POSTED');
});

test('a bill that is not posted, a foreign line, an early date and a branch outside the scope are refused (UC-263)', async () => {
  const w = await world('rd-refuse');
  const { open } = await postedBill(w, 'RD-OPEN', false);
  await refused(
    run(w, (tx) => createReturnDraft(tx, body(open, '1'))),
    'BILL_NOT_POSTED',
  );
  const pb = await run(w, (tx) => postBill(tx, open.id), w.accountant);
  await refused(
    run(w, (tx) => createReturnDraft(tx, { ...body(pb, '1'), lines: [{ billLineId: uuidv7(), qty: '1' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createReturnDraft(tx, body(pb, '1', { returnDate: '2026-06-01' }))),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => createReturnDraft(tx, body(pb, '1'), [uuidv7()])),
    'NOT_FOUND',
  );
  const d = await run(w, (tx) => createReturnDraft(tx, body(pb, '1')));
  await refused(
    run(w, (tx) => getReturnDraft(tx, d.id, [uuidv7()])),
    'NOT_FOUND',
  );
  await refused(
    run(w, (tx) => discardReturnDraft(tx, d.id, {})),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w, (tx) => listReturnDrafts(tx, { status: 'DRAFT' }))).length, 1);
});

test('posting fails as a whole when a rule fails now and the draft stays a draft; a decided draft cannot be changed in the database (UC-263)', async () => {
  const w = await world('rd-fail');
  const { posted: pb } = await postedBill(w);
  const d = await run(w, (tx) => createReturnDraft(tx, body(pb, '8')));
  // the period or the stock changes meanwhile: a return date in the future of the draft is refused by the real return
  await refused(
    run(w, (tx) => postReturnDraft(tx, d.id, { returnDate: '2999-01-01' })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w, (tx) => getReturnDraft(tx, d.id))).status, 'DRAFT', 'a failed post leaves the draft as it was');
  assert.equal((await q(w, `SELECT 1 FROM procurement.purchase_return`)).length, 0);
  const x = await run(w, (tx) => discardReturnDraft(tx, d.id, { reason: 'stock sold meanwhile' }));
  assert.equal(x.status, 'DISCARDED');
  await assert.rejects(db.admin.query(`UPDATE procurement.purchase_return_draft SET reason = 'RECALL' WHERE id = $1`, [d.id]), /IMMUTABLE/);
  await assert.rejects(db.admin.query(`DELETE FROM procurement.purchase_return_draft WHERE id = $1`, [d.id]), /IMMUTABLE/);
  await assert.rejects(db.admin.query(`UPDATE procurement.purchase_return_draft_line SET qty = 1 WHERE draft_id = $1`, [d.id]));
});
