import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import {
  NO_ACCESS,
  NO_LIMITS,
  acknowledgeReturn,
  approveOrder,
  claimsAgeing,
  createBill,
  createGrn,
  createOrder,
  createReturn,
  createSupplier,
  disputeReturn,
  getClaim,
  linkReplacement,
  listClaims,
  postBill,
  raiseClaim,
  raiseClaimsForReceipt,
  receiptDiscrepancies,
  receiveGrn,
  renderDebitNoteHtml,
  renderRejectionNoteHtml,
  resolveClaim,
  returnLifecycle,
  sendClaim,
  settleReturn,
  submitOrder,
  writeOffClaim,
} from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 receipt claims (UC-311, UC-100, UC-296) and the debit note lifecycle (UC-103, UC-298) on real PostgreSQL.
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
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const num = (s: unknown): number => Number(s);
const bal = (w: World, code: string) => run(w, (tx) => accountBalance(tx, code)).then(num);
const supplierBal = (w: World, id: string) => run(w, (tx) => partyBalance(tx, 'SUPPLIER', id)).then(num);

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
  const g = await run(w, (tx) => createGrn(tx, grnBody(po, { rejectWarehouseId: w.quarantineId, ...over }, line)), w.officer);
  return run(w, (tx) => receiveGrn(tx, g.id), w.officer);
}

const bill = async (w: PW, g: { lines: { id: string }[] }, no: string) => {
  const b = await run(
    w,
    (tx) =>
      createBill(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        supplierInvoiceNo: no,
        invoiceDate: '2026-06-12',
        lines: [{ grnLineId: g.lines[0]!.id, qty: '10', rate: '1000' }],
      }),
    w.officer,
  );
  return run(w, (tx) => postBill(tx, b.id), w.accountant);
};

test('claims: raised from a receipt line within what was rejected, damaged or short; a second claim cannot exceed the rest; an unposted receipt has none', async () => {
  const w = await world('c1');
  const po = await approvedOrder(w, {}, { qty: '10' });
  const g = await receipt(w, po, {}, { receivedQty: '8', rejectedQty: '2', damagedQty: '1', rejectReason: 'DAMAGED' });
  const line = g.lines[0]!.id;
  const rej = await run(w, (tx) => raiseClaim(tx, { grnLineId: line, kind: 'REJECTED', qty: '1' }), w.officer);
  assert.deepEqual([rej.kind, rej.qty, rej.status, rej.number], ['REJECTED', '1.000000', 'OPEN', 'CLM-00001']);
  assert.equal(Number(rej.value), 1000, 'quantity x unit cost');
  await refused(
    run(w, (tx) => raiseClaim(tx, { grnLineId: line, kind: 'REJECTED', qty: '2' }), w.officer),
    'CLAIM_EXCEEDS_RECEIPT',
  );
  const rest = await run(w, (tx) => raiseClaim(tx, { grnLineId: line, kind: 'REJECTED' }), w.officer);
  assert.equal(rest.qty, '1.000000', 'without a quantity the remainder is claimed');
  await refused(
    run(w, (tx) => raiseClaim(tx, { grnLineId: line, kind: 'REJECTED' }), w.officer),
    'NOTHING_TO_CLAIM',
  );
  await refused(
    run(w, (tx) => raiseClaim(tx, { grnLineId: line, kind: 'EXCESS' }), w.officer),
    'NOTHING_TO_CLAIM',
  );
  await refused(
    run(w, (tx) => raiseClaim(tx, { grnLineId: line, kind: 'NOPE' }), w.officer),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => raiseClaim(tx, { grnLineId: uuidv7(), kind: 'SHORT' }), w.officer),
    'NOT_FOUND',
  );
  const draft = await run(w, (tx) => createGrn(tx, grnBody(po, { receiptDate: '2026-06-11' }, { batchNo: 'BA2' })), w.officer);
  await refused(
    run(w, (tx) => raiseClaim(tx, { grnLineId: draft.lines[0]!.id, kind: 'SHORT' }), w.officer),
    'GRN_NOT_POSTED',
  );
});

test('receipt discrepancies and the raise-all workflow: rejected, damaged and short quantities each get one claim, repeating changes nothing, the rejection note prints', async () => {
  const w = await world('c2');
  const po = await approvedOrder(w, {}, { qty: '10' });
  const g = await receipt(w, po, {}, { receivedQty: '7', rejectedQty: '2', damagedQty: '1', rejectReason: 'QUALITY' });
  const d = await run(w, (tx) => receiptDiscrepancies(tx, g.id));
  assert.deepEqual([d.lines[0]!.short, d.lines[0]!.rejected, d.lines[0]!.damaged, d.lines[0]!.excess], ['3.000000', '2.000000', '1.000000', '0.000000']);
  const out = await run(w, (tx) => raiseClaimsForReceipt(tx, g.id), w.officer);
  assert.deepEqual(out.raised.map((c) => c.kind).sort(), ['DAMAGED', 'REJECTED', 'SHORT']);
  assert.equal((await run(w, (tx) => raiseClaimsForReceipt(tx, g.id), w.officer)).raised.length, 0, 'a second run opens nothing');
  assert.equal((await run(w, (tx) => receiptDiscrepancies(tx, g.id))).lines[0]!.claimed.SHORT, '3.000000');
  const html = await run(w, (tx) => renderRejectionNoteHtml(tx, g.id));
  assert.match(html, /Rejection note/);
  assert.match(html, /CLM-0000\d/);
  assert.match(html, /QUALITY/);
  assert.equal((await run(w, (tx) => listClaims(tx, { kind: 'SHORT' }))).length, 1);
});

test('claim workflow: send, resolve with a credit note, and a write-off needs someone else and a reason; resolved claims cannot be changed', async () => {
  const w = await world('c3');
  const po = await approvedOrder(w, {}, { qty: '10' });
  const g = await receipt(w, po, {}, { receivedQty: '10', rejectedQty: '4', damagedQty: '0', rejectReason: 'OTHER' });
  const c1 = await run(w, (tx) => raiseClaim(tx, { grnLineId: g.lines[0]!.id, kind: 'REJECTED', qty: '2' }), w.officer);
  const c2 = await run(w, (tx) => raiseClaim(tx, { grnLineId: g.lines[0]!.id, kind: 'REJECTED', qty: '2' }), w.officer);
  assert.equal((await run(w, (tx) => sendClaim(tx, c1.id), w.officer)).status, 'CLAIMED');
  await refused(
    run(w, (tx) => sendClaim(tx, c1.id), w.officer),
    'INVALID_STATE',
  );
  await refused(
    run(w, (tx) => resolveClaim(tx, c1.id, { resolution: 'CREDIT_NOTE' }), w.officer),
    'VALIDATION_FAILED',
  );
  const done = await run(w, (tx) => resolveClaim(tx, c1.id, { resolution: 'CREDIT_NOTE', amount: '2000', reference: 'CN-77' }), w.accountant);
  assert.deepEqual([done.status, done.resolution, done.resolvedAmount], ['RESOLVED', 'CREDIT_NOTE', '2000.0000']);
  await refused(
    run(w, (tx) => resolveClaim(tx, c1.id, { resolution: 'REPLACEMENT' }), w.accountant),
    'INVALID_STATE',
  );
  await refused(
    run(w, (tx) => writeOffClaim(tx, c2.id, { note: 'supplier refuses' }), w.officer),
    'SELF_APPROVAL',
  );
  await refused(
    run(w, (tx) => writeOffClaim(tx, c2.id, { note: 'x' }), w.approver),
    'VALIDATION_FAILED',
  );
  const off = await run(w, (tx) => writeOffClaim(tx, c2.id, { note: 'supplier refuses' }), w.approver);
  assert.deepEqual([off.status, off.decidedBy], ['WRITTEN_OFF', w.approver]);
  assert.equal(await bal(w, '2010'), 0, 'a claim moves no ledger');
  assert.equal((await run(w, (tx) => getClaim(tx, c2.id))).decisionNote, 'supplier refuses');
});

test('ageing: only open and sent claims count, by supplier and days since raised; a franchise sees only its own and a missing claim is not found', async () => {
  const a = await world('c4');
  const b = await world('c5');
  const po = await approvedOrder(a, {}, { qty: '10' });
  const g = await receipt(a, po, {}, { receivedQty: '10', rejectedQty: '3', rejectReason: 'DAMAGED' });
  const x = await run(a, (tx) => raiseClaim(tx, { grnLineId: g.lines[0]!.id, kind: 'REJECTED', qty: '1' }), a.officer);
  const y = await run(a, (tx) => raiseClaim(tx, { grnLineId: g.lines[0]!.id, kind: 'REJECTED', qty: '1' }), a.officer);
  await run(a, (tx) => raiseClaim(tx, { grnLineId: g.lines[0]!.id, kind: 'REJECTED', qty: '1' }), a.officer);
  await db.admin.query(`UPDATE procurement.receipt_claim SET raised_at = now() - interval '20 days' WHERE id = $1`, [x.id]);
  await db.admin.query(`UPDATE procurement.receipt_claim SET raised_at = now() - interval '40 days' WHERE id = $1`, [y.id]);
  const ag = await run(a, (tx) => claimsAgeing(tx));
  assert.equal(ag.rows.length, 1);
  assert.equal(ag.rows[0]!.count, 3);
  assert.deepEqual([ag.rows[0]!.buckets['0-7'].count, ag.rows[0]!.buckets['16-30'].count, ag.rows[0]!.buckets['31+'].count], [1, 1, 1]);
  await run(a, (tx) => resolveClaim(tx, y.id, { resolution: 'ACCEPTED_BY_SUPPLIER' }), a.accountant);
  assert.equal((await run(a, (tx) => claimsAgeing(tx))).rows[0]!.count, 2, 'a resolved claim leaves the ageing');
  assert.equal((await run(b, (tx) => listClaims(tx))).length, 0);
  await refused(
    run(b, (tx) => getClaim(tx, x.id)),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => resolveClaim(tx, x.id, { resolution: 'ACCEPTED_BY_SUPPLIER' })),
    'NOT_FOUND',
  );
  assert.equal((await run(b, (tx) => claimsAgeing(tx))).rows.length, 0);
});

async function returned(w: PW, no: string, qty: string) {
  const po = await approvedOrder(w);
  const g = await receipt(w, po, {}, { receivedQty: '10' });
  const pb = await bill(w, g, no);
  return run(
    w,
    (tx) => createReturn(tx, { billId: pb.id, returnDate: '2026-06-15', reason: 'DEFECTIVE', lines: [{ billLineId: pb.lines[0]!.id, qty }] }),
    w.accountant,
  );
}

test('debit note lifecycle: issued, acknowledged or disputed, settled by a credit note; a lower credit puts the difference back on the payable as price variance', async () => {
  const w = await world('c6');
  const r = await returned(w, 'DN-1', '4'); // 4 x 1000 + 5 % = 4200
  assert.equal(r.total, '4200.0000');
  assert.equal((await run(w, (tx) => returnLifecycle(tx, r.id))).state, 'ISSUED');
  assert.equal(await supplierBal(w, w.supplierId), 6300);
  const dis = await run(w, (tx) => disputeReturn(tx, r.id, { note: 'goods were fine' }), w.officer);
  assert.deepEqual([dis.state, dis.disputeNote], ['DISPUTED', 'goods were fine']);
  await refused(
    run(w, (tx) => disputeReturn(tx, r.id, { note: 'again' }), w.officer),
    'INVALID_STATE',
  );
  const ack = await run(w, (tx) => acknowledgeReturn(tx, r.id, { supplierRef: 'SUP-REF-9' }), w.officer);
  assert.deepEqual([ack.state, ack.supplierRef, ack.disputeNote], ['ACKNOWLEDGED', 'SUP-REF-9', null]);
  await refused(
    run(w, (tx) => settleReturn(tx, r.id, { mode: 'CREDIT_NOTE', creditNoteNo: 'CN-1', creditNoteDate: '2026-06-20', creditAmount: '5000' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => settleReturn(tx, r.id, { mode: 'CREDIT_NOTE', creditNoteNo: 'CN-1', creditNoteDate: '2026-06-10', creditAmount: '4000' })),
    'VALIDATION_FAILED',
  );
  const done = await run(
    w,
    (tx) => settleReturn(tx, r.id, { mode: 'CREDIT_NOTE', creditNoteNo: 'CN-1', creditNoteDate: '2026-06-20', creditAmount: '4000' }),
    w.accountant,
  );
  assert.deepEqual([done.state, done.creditAmount, done.priceDifference, done.creditNoteNo], ['SETTLED', '4000.0000', '200.0000', 'CN-1']);
  assert.equal(await supplierBal(w, w.supplierId), 6500, 'the supplier credited 200 less, so we owe 200 more');
  assert.equal(await bal(w, '5040'), 200 - 0, 'the difference is a price variance');
  await refused(
    run(w, (tx) => settleReturn(tx, r.id, { mode: 'CREDIT_NOTE', creditNoteNo: 'CN-2', creditNoteDate: '2026-06-21', creditAmount: '4200' })),
    'INVALID_STATE',
  );
  await refused(
    run(w, (tx) => acknowledgeReturn(tx, r.id, {})),
    'INVALID_STATE',
  );
  const html = await run(w, (tx) => renderDebitNoteHtml(tx, r.id));
  assert.match(html, /Debit note DN1\/26\/000001/);
  assert.match(html, /SETTLED/);
  const full = await returned(w, 'DN-2', '2');
  const exact = await run(
    w,
    (tx) => settleReturn(tx, full.id, { mode: 'CREDIT_NOTE', creditNoteNo: 'CN-3', creditNoteDate: '2026-06-22', creditAmount: Number(full.total).toFixed(2) }),
    w.accountant,
  );
  assert.equal(exact.priceDifference, '0.0000');
  assert.equal(await bal(w, '5040'), 200, 'no difference, nothing posted');
});

test('replacement: the debit note waits until later receipts from the same supplier cover the returned quantity; over-covering and another supplier are refused', async () => {
  const w = await world('c7');
  const r = await returned(w, 'DN-3', '4');
  const rep = await run(w, (tx) => settleReturn(tx, r.id, { mode: 'REPLACEMENT' }), w.officer);
  assert.deepEqual([rep.state, rep.replacementDue, rep.mode], ['AWAITING_REPLACEMENT', '4.000000', 'REPLACEMENT']);
  const po2 = await approvedOrder(w);
  const g2 = await receipt(w, po2, {}, { receivedQty: '10', batchNo: 'BR1' });
  const half = await run(w, (tx) => linkReplacement(tx, r.id, { grnId: g2.id, qty: '3' }), w.officer);
  assert.deepEqual([half.state, half.replacementReceived], ['AWAITING_REPLACEMENT', '3.000000']);
  await refused(
    run(w, (tx) => linkReplacement(tx, r.id, { grnId: g2.id, qty: '2' }), w.officer),
    'REPLACEMENT_EXCEEDS_DUE',
  );
  await refused(
    run(w, (tx) => linkReplacement(tx, r.id, { grnId: uuidv7(), qty: '1' }), w.officer),
    'NOT_FOUND',
  );
  const po3 = await approvedOrder(w);
  const g3 = await receipt(w, po3, {}, { receivedQty: '10', batchNo: 'BR2' });
  const full = await run(w, (tx) => linkReplacement(tx, r.id, { grnId: g3.id, qty: '1' }), w.officer);
  assert.equal(full.state, 'SETTLED');
  assert.equal(full.replacements.length, 2);
  await refused(
    run(w, (tx) => linkReplacement(tx, r.id, { grnId: g3.id, qty: '1' }), w.officer),
    'INVALID_STATE',
  );
  const other = await world('c8');
  await refused(
    run(other, (tx) => returnLifecycle(tx, r.id)),
    'NOT_FOUND',
  );
});
