import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { receiveStock, skuActivityProbe } from '#inventory';
import { createLicence } from '#org';
import { changeStatus, updateProduct } from '#catalogue';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Sales (M07) and stock (M05) obey the product master (M04): lifecycle and sale flags, regulated licences, batch/expiry tracking, frozen base unit.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ACCESS = { canSeeCost: false, canRegulate: true };
const deps = { probe: skuActivityProbe, limit: { assertCanAdd: async () => {} } };
const cmd = (w: World, key: string): FinalizeInvoiceCommand => ({
  idempotencyKey: key,
  branchId: w.branchId,
  invoiceDate: '2026-06-15',
  tenderMode: 'CASH',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '250' }],
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const onHand = async (w: World) => Number((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance`))[0]!.n);

test('sales refuses inactive, banned, blocked and not-for-sale products with nothing consumed', async () => {
  const w = await seedWorld(db, { code: 'm4a' });
  const stock = await onHand(w);
  for (const [set, label] of [
    [`status = 'INACTIVE'`, 'inactive'],
    [`status = 'ACTIVE', banned = true`, 'banned'],
    [`banned = false, sale_blocked = true`, 'blocked'],
    [`sale_blocked = false, sellable = false`, 'not for sale'],
  ] as const) {
    await db.admin.query(`UPDATE catalogue.sku SET ${set} WHERE id = $1`, [w.skuId]);
    await refused(finalizeInvoice(db.app, w.ctx, cmd(w, `k-${label}`)), 'PRODUCT_NOT_SELLABLE');
  }
  assert.equal(await onHand(w), stock);
  assert.equal((await q(w, `SELECT 1 FROM sales.invoice`)).length, 0);
  await db.admin.query(`UPDATE catalogue.sku SET sellable = true WHERE id = $1`, [w.skuId]);
  await finalizeInvoice(db.app, w.ctx, cmd(w, 'k-ok')); // a normal product still sells
});

test('a regulated product needs a valid licence of its category at the branch', async () => {
  const w = await seedWorld(db, { code: 'm4b' });
  await db.admin.query(`UPDATE catalogue.sku SET regulated_type = 'PESTICIDE' WHERE id = $1`, [w.skuId]);
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'l-none')), 'LICENCE_INVALID');
  const lic = (over: Record<string, unknown>) => ({
    branchId: w.branchId,
    licenceType: 'PESTICIDE',
    number: `LIC-${uuidv7().slice(-6)}`,
    issuingAuthority: 'District Agriculture Office',
    validFrom: '2020-01-01',
    validTo: '2021-01-01',
    categories: ['PESTICIDE'],
    ...over,
  });
  await run(w, (tx) => createLicence(tx, lic({})));
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'l-expired')), 'LICENCE_INVALID');
  assert.equal((await q(w, `SELECT 1 FROM sales.invoice`)).length, 0);
  await run(w, (tx) => createLicence(tx, lic({ validFrom: '2026-01-01', validTo: '2030-01-01' })));
  const r = await finalizeInvoice(db.app, w.ctx, cmd(w, 'l-ok'));
  assert.equal(r.result.lineCount, 1);
});

test('receipt: batch-tracked product needs a batch, an expiring one an expiry date, GRN only for active purchasable products', async () => {
  const w = await seedWorld(db, { code: 'm4c' });
  const base = { warehouseId: w.warehouseId, skuId: w.skuId, qty: '2', unitCost: '100', movementType: 'GRN_RECEIPT' as const };
  await refused(
    run(w, (tx) => receiveStock(tx, base)),
    'BATCH_REQUIRED',
  );
  const nb = uuidv7();
  await db.admin.query(`INSERT INTO inventory.batch (tenant_id, id, sku_id, batch_no) VALUES ($1, $2, $3, 'NO-EXP')`, [w.tenantId, nb, w.skuId]);
  await refused(
    run(w, (tx) => receiveStock(tx, { ...base, batchId: nb })),
    'EXPIRY_REQUIRED',
  );
  await run(w, (tx) => receiveStock(tx, { ...base, batchId: w.batchNew }));
  await db.admin.query(`UPDATE catalogue.sku SET status = 'INACTIVE' WHERE id = $1`, [w.skuId]);
  await refused(
    run(w, (tx) => receiveStock(tx, { ...base, batchId: w.batchNew })),
    'PRODUCT_INACTIVE',
  );
  await run(w, (tx) => receiveStock(tx, { ...base, batchId: w.batchNew, movementType: 'SALE_RETURN_IN' })); // a customer return is still accepted
});

test('deactivate warns with stock per branch; base unit is frozen once stock has moved', async () => {
  const w = await seedWorld(db, { code: 'm4d' });
  const sku = await q(w, `SELECT version FROM catalogue.sku WHERE id = $1`, [w.skuId]);
  const stock = await run(w, (tx) => skuActivityProbe.stockByBranch(tx, w.skuId));
  assert.equal(stock.length, 1);
  assert.equal(stock[0]!.branchId, w.branchId);
  assert.equal(Number(stock[0]!.qty), 10);
  assert.equal(await run(w, (tx) => skuActivityProbe.hasMovements(tx, w.skuId)), true);

  await assert.rejects(
    run(w, (tx) => changeStatus(tx, deps, w.skuId, 'deactivate', {}, ACCESS)),
    (e: unknown) => e instanceof DomainError && e.code === 'STOCK_ON_HAND_WARNING' && Array.isArray(e.details?.stockByBranch),
  );
  const done = await run(w, (tx) => changeStatus(tx, deps, w.skuId, 'deactivate', { confirmStock: true }, ACCESS));
  assert.equal(done.status, 'INACTIVE');

  const other = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.uom (tenant_id, id, code, name) VALUES ($1, $2, 'BAG', 'Bag')`, [w.tenantId, other]);
  const v = (await q(w, `SELECT version FROM catalogue.sku WHERE id = $1`, [w.skuId]))[0]!.version as number;
  await db.admin.query(`UPDATE catalogue.sku SET status = 'ACTIVE' WHERE id = $1`, [w.skuId]);
  void sku;
  await refused(
    run(w, (tx) => updateProduct(tx, deps, w.skuId, { baseUomId: other }, v, ACCESS)),
    'UNIT_LOCKED',
  );
});
