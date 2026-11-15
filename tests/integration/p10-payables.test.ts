import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { partyBalance } from '#finance';
import { allocateAdvance, createPayment, createSupplier, directPurchase, payablesReconciliation } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-04: supplier payments under concurrency, duplicate supplier invoices, and the payables control account, on a real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-12';
interface SW extends World {
  supplierId: string;
  officer: string;
}
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
const owed = (w: SW) => run(w, (tx) => partyBalance(tx, 'SUPPLIER', w.supplierId)).then(num);
const unbalanced = (w: World) =>
  q(w, `SELECT j.id FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit)`);

async function world(code: string): Promise<SW> {
  const base = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  const w: SW = { ...base, supplierId: '', officer: uuidv7() };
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
/** A posted bill of 10 x 1000 + 5 % GST = 10500 (taxable 10000, CGST 250, SGST 250). */
const bill = (w: SW, no: string) =>
  run(
    w,
    (tx) =>
      directPurchase(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        warehouseId: w.warehouseId,
        supplierInvoiceNo: no,
        invoiceDate: D,
        lines: [{ skuId: w.skuId, qty: '10', rate: '1000', batchNo: `B-${no}`, mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
      }),
    w.officer,
  );
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `RAW:${(e as Error).message}`;
  }
  return 'OK';
};
const pay = (w: SW, amount: string, over: Record<string, unknown> = {}) =>
  run(
    w,
    (tx) => createPayment(tx, { supplierId: w.supplierId, branchId: w.branchId, paymentDate: D, modeCode: 'CASH', amount, reference: 'P', ...over }),
    w.officer,
  );
const allocatedTotal = async (w: SW) => num((await q(w, `SELECT coalesce(sum(amount),0)::text AS t FROM procurement.payment_allocation`))[0]!.t);

test('parallel payments of the whole bill never allocate more than the bill: the sub-ledger, control account and bill agree', async () => {
  const w = await world('p10s1');
  await bill(w, 'INV-1'); // 10500
  const rs = await Promise.all(Array.from({ length: 5 }, () => code(pay(w, '10500'))));
  assert.equal(await allocatedTotal(w), 10500, JSON.stringify(rs));
  // a payment that found nothing open is kept as an advance (never as an allocation beyond the bill)
  const paid = num((await q(w, `SELECT coalesce(sum(amount),0)::text AS t FROM procurement.supplier_payment`))[0]!.t);
  assert.equal(await owed(w), 10500 - paid, 'supplier balance = bill - everything paid (an advance shows as a debit balance)');
  const rec = await run(w, (tx) => payablesReconciliation(tx, { asOf: D }));
  assert.equal(rec.reconciled, true, JSON.stringify(rec));
  assert.deepEqual(await unbalanced(w), []);
});

test('parallel part payments on one bill with named allocations: the total allocated never passes the bill', async () => {
  const w = await world('p10s2');
  const b = await bill(w, 'INV-2'); // 10500
  const rs = await Promise.all(Array.from({ length: 4 }, () => code(pay(w, '6000', { allocations: [{ billId: b.id, amount: '6000' }] }))));
  assert.equal(rs.filter((x) => x === 'OK').length, 1, JSON.stringify(rs)); // 6000 fits once; a second 6000 would exceed 10500
  assert.ok(
    rs.every((x) => x === 'OK' || x === 'PAYMENT_EXCEEDS_OUTSTANDING'),
    JSON.stringify(rs),
  );
  assert.equal(await allocatedTotal(w), 6000);
});

test('parallel allocation of one advance never uses it twice', async () => {
  const w = await world('p10s3');
  const adv = await pay(w, '4000', { allocations: [] }); // an advance
  const b = await bill(w, 'INV-3');
  const rs = await Promise.all(
    Array.from({ length: 5 }, () => code(run(w, (tx) => allocateAdvance(tx, adv.id, { allocations: [{ billId: b.id, amount: '4000' }] }), w.officer))),
  );
  assert.equal(rs.filter((x) => x === 'OK').length, 1, JSON.stringify(rs));
  assert.equal(await allocatedTotal(w), 4000);
});

test('the same supplier invoice number cannot be booked twice, also in parallel', async () => {
  const w = await world('p10s4');
  const rs = await Promise.all(Array.from({ length: 4 }, () => code(bill(w, 'INV-DUP'))));
  assert.equal(rs.filter((x) => x === 'OK').length, 1, JSON.stringify(rs));
  assert.equal(Number((await q(w, `SELECT count(*)::int AS n FROM procurement.purchase_bill WHERE supplier_invoice_no = 'INV-DUP'`))[0]!.n), 1);
});

test('retention: the lines of a posted bill cannot be deleted or edited by the application role', async () => {
  const w = await world('p10s5');
  const b = await bill(w, 'INV-RET');
  const n = async () => num((await q(w, `SELECT count(*)::text AS n FROM procurement.purchase_bill_line WHERE bill_id = $1`, [b.id]))[0]!.n);
  const before = await n();
  assert.ok(before >= 1);
  for (const sql of [
    `DELETE FROM procurement.purchase_bill_line WHERE bill_id = '${b.id}'`,
    `UPDATE procurement.purchase_bill_line SET qty = 1 WHERE bill_id = '${b.id}'`,
  ]) {
    const msg = await run(w, (tx) => tx.query(sql), w.officer).then(
      () => 'OK',
      (e: Error) => e.message,
    );
    assert.notEqual(msg, 'OK', sql);
  }
  assert.equal(await n(), before);
});
