import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { changeStatus, getProduct, updateProduct } from '#catalogue';
import type { Access, CatalogueDeps } from '#catalogue';
import { checkBalanceIntegrity, productMovements, receiveStock, skuActivityProbe } from '#inventory';
import type { StockAccess } from '#inventory';
import { FULL_SALES_ACCESS, finalizeInvoice, getInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-01: what deactivating or archiving a product does to stock and to history, and which settings freeze once a product has moved. The catalogue is wired to the REAL stock probe of M05 here
// (the catalogue tests use a stub), so the warning lists what the ledger says is on the shelf.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const FULL: Access = { canSeeCost: true, canRegulate: true };
const ALL: StockAccess = { canSeeValue: true, scope: [] };
const deps: CatalogueDeps = { probe: skuActivityProbe, limit: { assertCanAdd: async () => undefined } };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
const code = async (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'OK',
    (e: unknown) => (e instanceof DomainError ? e.code : `other:${String(e)}`),
  );
let k = 0;
async function world(c: string): Promise<World> {
  const w = await seedWorld(db, { code: c, stockOld: '10', stockNew: '10' });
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
const sell = (w: World, skuId = w.skuId, qty = '1') =>
  finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p09-life-${++k}`,
      branchId: w.branchId,
      invoiceDate: D,
      tenderMode: 'CASH',
      lines: [{ skuId, warehouseId: w.warehouseId, qty, unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
const onHand = async (w: World, skuId = w.skuId) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE sku_id = $1`, [skuId]))[0]!.n);

test('archiving a product that has stock warns with the quantity the ledger shows, needs a confirmation, and leaves the stock, the ledger and the old invoices as they were', async () => {
  const w = await world('p9l1');
  const sold = await sell(w); // an invoice from before
  const invoice = (await run(w, (tx) => getInvoice(tx, sold.result.invoiceId))).lines[0]!;
  const stock = await onHand(w);
  assert.equal(stock, 19);

  const warn = await run(w, (tx) => changeStatus(tx, deps, w.skuId, 'archive', {}, FULL)).catch((e: DomainError) => e);
  assert.ok(warn instanceof DomainError && warn.code === 'STOCK_ON_HAND_WARNING', 'the first attempt only warns');
  const listed = (warn.details as { stockByBranch: { qty: string }[] }).stockByBranch;
  assert.equal(listed.length, 1);
  assert.equal(num(listed[0]!.qty), 19, 'the warning shows what is really on the shelf');
  assert.equal((await run(w, (tx) => getProduct(tx, w.skuId, FULL))).status, 'ACTIVE', 'nothing changed yet');

  const done = await run(w, (tx) => changeStatus(tx, deps, w.skuId, 'archive', { confirmStock: true, reason: 'discontinued by the company' }, FULL));
  assert.equal(done.status, 'ARCHIVED');
  assert.equal(await onHand(w), 19, 'archiving does not touch the stock');
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
  const ledger = await run(w, (tx) => productMovements(tx, ALL, w.skuId, {}));
  assert.ok(ledger.total >= 3, 'the movement history is still readable');
  const after = (await run(w, (tx) => getInvoice(tx, sold.result.invoiceId))).lines[0]!;
  assert.equal(after.skuName, invoice.skuName, 'the old invoice still reads as it did');
  assert.equal(num(after.unitPrice), 1000);
  assert.equal(after.hsnCode, invoice.hsnCode);

  // an archived product is not sold and not bought
  assert.equal(await code(sell(w)), 'PRODUCT_NOT_SELLABLE');
  assert.equal(
    await code(
      run(w, (tx) =>
        receiveStock(tx, {
          warehouseId: w.warehouseId,
          skuId: w.skuId,
          batchId: w.batchOld,
          qty: '1',
          unitCost: '100',
          movementType: 'GRN_RECEIPT',
          sourceType: 'p09.test',
          sourceId: uuidv7(),
          sourceLineId: uuidv7(),
        }),
      ),
    ),
    'PRODUCT_INACTIVE',
  );
  assert.equal(await onHand(w), 19, 'and the refused attempts changed nothing');

  // bringing it back
  const back = await run(w, (tx) => changeStatus(tx, deps, w.skuId, 'activate', {}, FULL));
  assert.equal(back.status, 'ACTIVE');
  assert.equal(await code(sell(w)), 'OK');
  assert.equal(await onHand(w), 18);
});

test('a deactivated product is hidden from sale but its stock can still be counted; deactivating twice is refused', async () => {
  const w = await world('p9l2');
  await run(w, (tx) => changeStatus(tx, deps, w.skuId, 'deactivate', { confirmStock: true, reason: 'seasonal' }, FULL));
  assert.equal(await code(sell(w)), 'PRODUCT_NOT_SELLABLE');
  assert.equal(await code(run(w, (tx) => changeStatus(tx, deps, w.skuId, 'deactivate', { confirmStock: true }, FULL))), 'INVALID_TRANSITION');
  assert.equal(await onHand(w), 20);
});

test('once a product has moved, its base unit is frozen, so no stored quantity can be reinterpreted', async () => {
  const w = await world('p9l3');
  const other = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.uom (tenant_id, id, code, name, "precision") VALUES ($1, $2, 'ALT', 'Alternative unit', 3)`, [w.tenantId, other]);
  const uom = [{ id: other }];
  const p = await run(w, (tx) => getProduct(tx, w.skuId, FULL));
  const r = await code(run(w, (tx) => updateProduct(tx, deps, w.skuId, { baseUomId: uom[0]!.id }, p.version, FULL)));
  assert.notEqual(r, 'OK', 'changing the base unit of a product that has stock movements must be refused');
  assert.ok(!r.startsWith('other:'), `refused by a domain rule, not by an accident: ${r}`);
});

test('each variant is its own product for stock: selling one never moves the stock of the other', async () => {
  const w = await world('p9l4');
  const sibling = uuidv7();
  await db.admin.query(
    `INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, batch_tracked, expiry_tracked) SELECT tenant_id, $2, 'VARIANT-5KG', 'Variant 5 kg', base_uom_id, false, false FROM catalogue.sku WHERE tenant_id = $1 AND id = $3`,
    [w.tenantId, sibling, w.skuId],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), sibling],
  );
  await run(w, (tx) =>
    receiveStock(tx, {
      warehouseId: w.warehouseId,
      skuId: sibling,
      qty: '7',
      unitCost: '50',
      movementType: 'ADJUST_PLUS',
      sourceType: 'p09.test',
      sourceId: uuidv7(),
      sourceLineId: uuidv7(),
    }),
  );
  const before = await onHand(w, w.skuId);
  await sell(w, sibling, '3');
  assert.equal(await onHand(w, sibling), 4);
  assert.equal(await onHand(w, w.skuId), before, 'the other variant is untouched');
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});
