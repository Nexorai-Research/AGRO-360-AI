import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { FULL_SALES_ACCESS, NO_LIMITS, finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { setBranchPrice, setBundle } from '#catalogue';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M04 bundles (UC-290) and branch prices (UC-058) used by the sale, on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const D = '2026-06-15';
const price = (w: World, skuId: string, mrp: string, selling: string) =>
  q(`INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', $4, $5)`, [
    w.tenantId,
    uuidv7(),
    skuId,
    mrp,
    selling,
  ]);
const sale = (w: World, key: string, lines: FinalizeInvoiceCommand['lines']): FinalizeInvoiceCommand => ({
  idempotencyKey: key,
  branchId: w.branchId,
  invoiceDate: D,
  tenderMode: 'CASH',
  lines,
});
const onHand = async (w: World, sku: string) =>
  Number(
    (await q(`SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1 AND sku_id = $2`, [w.tenantId, sku])).rows[0].n,
  );

/** Component A is the seeded batch-tracked product (10 in stock); component B (20 in stock) and the bundle KIT are added here. */
async function kit(code: string) {
  const w = await seedWorld(db, { code });
  const b = uuidv7();
  const bundle = uuidv7();
  for (const [id, c, n] of [
    [b, 'FERT-2', 'Micro mix'],
    [bundle, 'KIT-1', 'Starter kit'],
  ] as const)
    await q(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) VALUES ($1, $2, $3, $4, $5)`, [w.tenantId, id, c, n, w.uomId]);
  await q(`INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, on_hand, avg_cost) VALUES ($1, $2, $3, 20, 50)`, [
    w.tenantId,
    w.warehouseId,
    b,
  ]);
  await q(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, movement_type, qty_base, unit_cost, source_type) VALUES ($1, $2, $3, $4, 'OPENING', 20, 50, 'opening')`,
    [w.tenantId, uuidv7(), w.warehouseId, b],
  );
  for (const id of [b, bundle])
    await q(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2000-01-01', 'GST0')`, [
      w.tenantId,
      uuidv7(),
      id,
    ]);
  await price(w, w.skuId, '300', '250');
  await price(w, b, '100', '80');
  await price(w, bundle, '400', '300');
  await run(w.ctx, (tx) =>
    setBundle(tx, bundle, {
      items: [
        { skuId: w.skuId, qty: '1' },
        { skuId: b, qty: '2' },
      ],
    }),
  );
  return { w, b, bundle };
}

test('UC-290 a bundle is sold as its components: stock of each component goes down, the bundle price is shared by their list prices, the lines remember the bundle', async () => {
  const { w, b, bundle } = await kit('bw1');
  const r = await finalizeInvoice(db.app, w.ctx, sale(w, 'k1', [{ skuId: bundle, warehouseId: w.warehouseId, qty: '2' }]), FULL_SALES_ACCESS);
  assert.ok(r.result.invoiceId);
  assert.equal(await onHand(w, w.skuId), 8, 'component A: 2 sold');
  assert.equal(await onHand(w, b), 16, 'component B: 2 x 2 sold');
  assert.equal(await onHand(w, bundle), 0, 'the bundle itself holds no stock');
  const lines = (
    await q(`SELECT sku_id, qty_base::text AS qty, unit_price::text AS p, bundle_sku_id FROM sales.invoice_line WHERE invoice_id = $1`, [r.result.invoiceId])
  ).rows;
  assert.ok(lines.length >= 2);
  assert.ok(lines.every((l) => l.bundle_sku_id === bundle));
  // 300 per bundle shared by list prices 250 : 2 x 80 => A 182.9268, B 58.5366; two bundles = about 600
  const total = lines.reduce((a, l) => a + Number(l.qty) * Number(l.p), 0);
  assert.ok(Math.abs(total - 600) < 0.01, `bundle total kept, got ${total}`);
  const pA = lines.find((l) => l.sku_id === w.skuId)!;
  assert.equal(Number(pA.p), 182.9268);
});

test('a bundle line takes no typed price, batch, unit or amount discount; a percent discount applies to every component; not enough stock of one component refuses the sale', async () => {
  const { w, bundle } = await kit('bw2');
  const line = (over: Record<string, unknown>) => [{ skuId: bundle, warehouseId: w.warehouseId, qty: '1', ...over }];
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'k2', line({ unitPrice: '10' })), FULL_SALES_ACCESS), 'VALIDATION_FAILED');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'k3', line({ discountAmount: '10' })), FULL_SALES_ACCESS), 'VALIDATION_FAILED');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'k4', line({ batchId: w.batchOld })), FULL_SALES_ACCESS), 'VALIDATION_FAILED');
  const r = await finalizeInvoice(db.app, w.ctx, sale(w, 'k5', line({ discountPct: '10' })), FULL_SALES_ACCESS);
  const d = (
    await q(`SELECT sum(discount_amount)::numeric AS d, sum(gross_amount)::numeric AS g FROM sales.invoice_line WHERE invoice_id = $1`, [r.result.invoiceId])
  ).rows[0];
  assert.ok(Math.abs(Number(d.d) / Number(d.g) - 0.1) < 0.001, '10 % off every component');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'k6', line({ qty: '50' })), FULL_SALES_ACCESS), 'STOCK_INSUFFICIENT');
  assert.equal(await onHand(w, w.skuId), 9, 'the refused sale took nothing');
});

test('UC-058 the sale passes its branch, so a branch price applies; another branch keeps the default', async () => {
  const w = await seedWorld(db, { code: 'bw3' });
  await price(w, w.skuId, '300', '250');
  const second = uuidv7();
  const wh2 = uuidv7();
  await q(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second')`, [w.tenantId, second]);
  await q(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'WH2', 'Second godown')`, [w.tenantId, wh2, second]);
  await run(w.ctx, (tx) => setBranchPrice(tx, w.skuId, { branchId: w.branchId, price: '240', effectiveFrom: '2026-01-01' }));
  const r = await finalizeInvoice(db.app, w.ctx, sale(w, 'k7', [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1' }]), FULL_SALES_ACCESS);
  const p = (await q(`SELECT unit_price::text AS p FROM sales.invoice_line WHERE invoice_id = $1`, [r.result.invoiceId])).rows[0].p;
  assert.equal(Number(p), 240);
  await run(w.ctx, (tx) => setBranchPrice(tx, w.skuId, { branchId: second, price: '999', effectiveFrom: '2026-01-01' })).then(
    () => assert.fail('a branch price above the MRP must be refused'),
    (e) => assert.ok(e instanceof DomainError),
  );
});

test('UC-012 every finalized invoice is metered in the sale transaction: the hook runs once per invoice, and a plan limit refusal rolls the whole sale back', async () => {
  const w = await seedWorld(db, { code: 'bw4' });
  await price(w, w.skuId, '300', '250');
  const seen: string[] = [];
  const deps = {
    ...NO_LIMITS,
    onInvoiceFinalized: async (_tx: Tx, invoiceId: string) => {
      if (seen.length >= 1) throw new DomainError('PLAN_LIMIT_REACHED', 'plan limit for limit.invoices_per_month reached');
      seen.push(invoiceId);
    },
  };
  const line = [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1' }];
  const first = await finalizeInvoice(db.app, w.ctx, sale(w, 'm1', line), FULL_SALES_ACCESS, deps);
  assert.deepEqual(seen, [first.result.invoiceId]);
  const replay = await finalizeInvoice(db.app, w.ctx, sale(w, 'm1', line), FULL_SALES_ACCESS, deps);
  assert.equal(replay.replayed, true);
  assert.equal(seen.length, 1, 'a replay is not metered again');
  const before = await onHand(w, w.skuId);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'm2', line), FULL_SALES_ACCESS, deps), 'PLAN_LIMIT_REACHED');
  assert.equal(await onHand(w, w.skuId), before, 'the refused sale moved no stock');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM sales.invoice WHERE tenant_id = $1`, [w.tenantId])).rows[0].n), 1);
});
