import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance, partyBalance } from '#finance';
import { checkBalanceIntegrity, issueForSale } from '#inventory';
import { createReturn, createSupplier, directPurchase, payablesReconciliation, supplierLedger } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-06 / section 13: purchase returns under real parallel transactions. A return takes stock out and lowers what the supplier is owed in ONE transaction, so the stock
// ledger, the supplier sub-ledger and the payables control account must agree whatever the interleaving.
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
const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled').length;
const codes = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason?.code);
const onHand = async (w: World) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [w.warehouseId]))[0]!.n);

/** A supplier and a posted direct purchase of 10 x 1000 + 5 % GST = 10500, so the stock is 10 and the payable is 10500. */
async function world(code: string) {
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
  w.supplierId = (
    await run(w, (tx) => createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }), w.officer)
  ).id;
  const pb = await run(
    w,
    (tx) =>
      directPurchase(tx, {
        supplierId: w.supplierId,
        branchId: w.branchId,
        warehouseId: w.warehouseId,
        supplierInvoiceNo: `INV-${code}`,
        invoiceDate: D,
        lines: [{ skuId: w.skuId, qty: '10', rate: '1000', batchNo: `B-${code}`, mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
      }),
    w.officer,
  );
  return { w, pb };
}
const ret = (w: SW, pb: Awaited<ReturnType<typeof world>>['pb'], qty: string) =>
  run(w, (tx) => createReturn(tx, { billId: pb.id, returnDate: '2026-06-15', reason: 'DEFECTIVE', lines: [{ billLineId: pb.lines[0]!.id, qty }] }), w.officer);
const unbalanced = (w: World) =>
  q(w, `SELECT j.id FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit)`);

test('five parallel purchase returns of 4 from a bill of 10: exactly two are accepted, and stock, supplier balance and books agree', async () => {
  const { w, pb } = await world('p9r1');
  assert.equal(await onHand(w), 10);
  const rs = await Promise.allSettled(Array.from({ length: 5 }, () => ret(w, pb, '4')));
  assert.equal(ok(rs), 2, `only 8 of 10 can go back in fours; refusals: ${JSON.stringify(codes(rs))}`);
  assert.ok(
    codes(rs).every((c) => c === 'RETURN_EXCEEDS_BILLED'),
    `refusals are the returnable-quantity rule, got ${JSON.stringify(codes(rs))}`,
  );
  assert.equal(await onHand(w), 2, 'stock left = bought - returned');
  const returned = num((await q(w, `SELECT coalesce(sum(total),0)::text AS n FROM procurement.purchase_return`))[0]!.n);
  assert.equal(returned, 8400, '8 units at 1000 + 5 % GST, taken once each');
  assert.equal(num(await run(w, (tx) => partyBalance(tx, 'SUPPLIER', w.supplierId))), 10500 - 8400, 'what we still owe the supplier');
  assert.equal(-num(await run(w, (tx) => accountBalance(tx, '2010'))), 10500 - 8400, 'payables control account (a credit balance) = sub-ledger');
  const recon = await run(w, (tx) => payablesReconciliation(tx, { asOf: '2026-06-30' }));
  assert.equal(recon.reconciled, true, 'payables reconciliation: sub-ledger equals the control account');
  assert.equal(num(recon.variance), 0);
  // a back-dated report agrees with the ledger of that date too: on the bill date the returns (dated later) do not count yet
  const before = await run(w, (tx) => payablesReconciliation(tx, { asOf: D }));
  assert.equal(before.reconciled, true, 'as of the bill date: sub-ledger and control account both show the full bill');
  assert.equal(num(before.subLedger), 10500);
  assert.equal(num(before.glBalance), 10500);
  const ledger = await run(w, (tx) => supplierLedger(tx, w.supplierId, {}));
  assert.ok(ledger, 'the supplier ledger can still be read');
  assert.deepEqual(await unbalanced(w), []);
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('a purchase return and a sale race for the same stock: together they never take more than exists', async () => {
  const { w, pb } = await world('p9r2');
  const sell = () =>
    run(w, (tx) =>
      issueForSale(tx, {
        lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '7' }],
        sourceType: 'p09',
        sourceId: uuidv7(),
        asOf: '2026-06-15',
      }),
    );
  const rs = await Promise.allSettled([ret(w, pb, '7'), sell(), ret(w, pb, '7'), sell()]);
  assert.equal(ok(rs), 1, `10 units cover one operation of 7; refusals: ${JSON.stringify(codes(rs))}`);
  assert.ok(
    codes(rs).every((c) => c === 'STOCK_INSUFFICIENT' || c === 'RETURN_EXCEEDS_BILLED'),
    `got ${JSON.stringify(codes(rs))}`,
  );
  assert.equal(await onHand(w), 3);
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM inventory.stock_balance WHERE on_hand < 0`))[0]!.n), 0);
  assert.deepEqual(await unbalanced(w), []);
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});
