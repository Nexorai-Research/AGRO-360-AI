import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { checkBalanceIntegrity, createTransfer, getReservation, issueForSale, productMovements, receiveStock, reserveStock, runStockJobs } from '#inventory';
import type { StockAccess } from '#inventory';
import { FULL_SALES_ACCESS, createSalesReturn, finalizeInvoice, getInvoice } from '#sales';
import type { SalesDeps } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-01 / 03 / section 14: the stock ledger is append-only and rebuilds every balance; a posted invoice keeps its own price, tax and HSN; and another franchise, a missing tenant context
// and a background job of another franchise reach nothing. Real PostgreSQL, through the forced-RLS application role.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const ALL: StockAccess = { canSeeValue: true, scope: [] };
const deps: SalesDeps = { limit: async () => null };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
const refused = (p: Promise<unknown>, codes: string[]) =>
  assert.rejects(p, (e: unknown) => e instanceof DomainError && codes.includes(e.code), `expected ${codes}`);
let k = 0;
async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '20', stockNew: '20' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'TRANSFER', '2026-27', 'TRA/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);
  return w;
}
const sell = async (w: World, qty = '2') => {
  const r = await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p09-int-${++k}`,
      branchId: w.branchId,
      invoiceDate: D,
      tenders: [{ mode: 'CASH', amount: String(Number(qty) * 1180) }],
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty, unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
  return r.result.invoiceId;
};

test('the stock ledger rebuilds every balance after mixed activity, at batch, product, warehouse and organisation level; each row has a source; rows cannot be changed', async () => {
  const w = await world('p9i1');
  const shelf = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'SHELF', 'SHELF', 'STORE_SHELF')`, [
    w.tenantId,
    shelf,
    w.branchId,
  ]);
  const inv = await sell(w, '3');
  const line = (await run(w, (tx) => getInvoice(tx, inv))).lines[0]!;
  await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: inv, returnDate: D, reason: 'wrong item', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps,
    ),
  );
  await run(w, (tx) =>
    createTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: shelf, transferDate: D, lines: [{ skuId: w.skuId, qty: '7' }] }),
  );
  await sell(w, '2');

  // batch level (the integrity check compares every balance row with the sum of its ledger rows)
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
  // product, warehouse and organisation level, rebuilt from the ledger alone
  const fromLedger = await q(
    w,
    `SELECT warehouse_id::text AS wh, sku_id::text AS sku, sum(qty_base)::text AS n FROM inventory.stock_movement GROUP BY warehouse_id, sku_id ORDER BY 1, 2`,
  );
  const fromBalance = await q(
    w,
    `SELECT warehouse_id::text AS wh, sku_id::text AS sku, sum(on_hand)::text AS n FROM inventory.stock_balance GROUP BY warehouse_id, sku_id ORDER BY 1, 2`,
  );
  assert.deepEqual(
    fromBalance.map((r) => [r.wh, r.sku, num(r.n)]),
    fromLedger.map((r) => [r.wh, r.sku, num(r.n)]),
    'warehouse and product totals equal the ledger',
  );
  const orgLedger = num((await q(w, `SELECT sum(qty_base)::text AS n FROM inventory.stock_movement`))[0]!.n);
  const orgBalance = num((await q(w, `SELECT sum(on_hand)::text AS n FROM inventory.stock_balance`))[0]!.n);
  assert.equal(orgBalance, orgLedger);
  assert.equal(orgLedger, 40 - 3 + 1 - 2, 'opening 40, sold 3, 1 returned, sold 2; the transfer moves stock between warehouses and changes no total');

  // traceability: every movement except the opening balance names the document that caused it
  const orphan = num(
    (await q(w, `SELECT count(*)::text AS n FROM inventory.stock_movement WHERE movement_type <> 'OPENING' AND (source_type IS NULL OR source_id IS NULL)`))[0]!
      .n,
  );
  assert.equal(orphan, 0, 'no movement without a source');
  // a transfer is a pair that nets to zero
  const pair = await q(
    w,
    `SELECT movement_type, sum(qty_base)::text AS n FROM inventory.stock_movement WHERE source_type = 'stock_transfer' GROUP BY movement_type ORDER BY 1`,
  );
  assert.deepEqual(
    pair.map((r) => [r.movement_type, num(r.n)]),
    [
      ['TRANSFER_IN', 7],
      ['TRANSFER_OUT', -7],
    ],
  );

  // append-only: the application role cannot change or remove a row, and a trigger stops even a direct statement
  await assert.rejects(
    run(w, (tx) => tx.query(`UPDATE inventory.stock_movement SET qty_base = qty_base + 1`)),
    /./,
  );
  await assert.rejects(
    run(w, (tx) => tx.query(`DELETE FROM inventory.stock_movement`)),
    /./,
  );
  await assert.rejects(
    db.admin.query(`UPDATE inventory.stock_movement SET qty_base = qty_base + 1 WHERE tenant_id = $1`, [w.tenantId]),
    /./,
    'a trigger blocks even the administrator',
  );
});

test('the same source line cannot post twice: a repeated receipt of one line is refused by the database and the stock is unchanged', async () => {
  const w = await world('p9i2');
  const src = {
    warehouseId: w.warehouseId,
    skuId: w.skuId,
    batchId: w.batchOld,
    qty: '5',
    unitCost: '100',
    movementType: 'GRN_RECEIPT' as const,
    sourceType: 'p09.test',
    sourceId: uuidv7(),
    sourceLineId: uuidv7(),
  };
  await run(w, (tx) => receiveStock(tx, src));
  const before = num((await q(w, `SELECT sum(on_hand)::text AS n FROM inventory.stock_balance`))[0]!.n);
  await assert.rejects(
    run(w, (tx) => receiveStock(tx, src)),
    /./,
    'the second posting of the same line fails',
  );
  assert.equal(num((await q(w, `SELECT sum(on_hand)::text AS n FROM inventory.stock_balance`))[0]!.n), before);
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('a posted invoice keeps the price, tax and HSN it was sold with when the tax rate and the product change later', async () => {
  const w = await world('p9i3');
  const inv = await sell(w, '1');
  const before = (await run(w, (tx) => getInvoice(tx, inv))).lines[0]!;
  assert.equal(num(before.unitPrice), 1000, 'the line carries the price it was sold at (so the comparison below is not empty)');
  assert.equal(before.hsnCode, '3105');
  assert.equal(num(before.ratePct), 18);
  await db.admin.query(`UPDATE org.tax_rate SET rate_pct = 28 WHERE tenant_id = $1 AND code = 'GST18'`, [w.tenantId]).catch(() => undefined); // may be locked: either way the invoice must not move
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2026-07-01', 'GST18', '9999')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  await db.admin.query(`UPDATE catalogue.sku SET name = 'Renamed Product' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  const after = (await run(w, (tx) => getInvoice(tx, inv))).lines[0]!;
  const keep = (l: Record<string, any>) => ({ unitPrice: l.unitPrice, ratePct: l.ratePct, hsnCode: l.hsnCode, taxCode: l.taxCode, total: l.total });
  assert.deepEqual(keep(after), keep(before), 'price, tax rate, tax code, HSN and total of a posted line do not move');
});

test("another franchise, a missing tenant context and another franchise's background job reach none of this franchise's stock, invoices or reservations", async () => {
  const a = await world('p9i4a');
  const b = await world('p9i4b');
  const inv = await sell(a, '1');
  await refused(
    run(b, (tx) => getInvoice(tx, inv)),
    ['NOT_FOUND'],
  );
  const moves = await run(b, (tx) => productMovements(tx, ALL, a.skuId, {})).catch((e: unknown) => (e instanceof DomainError ? e.code : 'other'));
  assert.ok(
    moves === 'NOT_FOUND' || (typeof moves === 'object' && moves !== null && JSON.stringify(moves).includes(a.warehouseId) === false),
    'no movement of the other franchise is visible',
  );
  await refused(
    run(b, (tx) =>
      issueForSale(tx, { lines: [{ lineId: uuidv7(), warehouseId: a.warehouseId, skuId: a.skuId, qty: '1' }], sourceType: 'p09', sourceId: uuidv7(), asOf: D }),
    ),
    ['NOT_FOUND', 'STOCK_INSUFFICIENT', 'WAREHOUSE_NOT_FOUND', 'VALIDATION_FAILED'],
  );
  // no tenant context at all: the application role sees nothing
  for (const t of ['inventory.stock_movement', 'inventory.stock_balance', 'sales.invoice', 'procurement.purchase_order', 'inventory.stock_reservation']) {
    assert.equal((await db.app.query(`SELECT 1 FROM ${t}`)).rowCount, 0, `${t}: no tenant context returns no rows`);
  }
  // a malformed tenant in the context is refused, not treated as "all tenants"
  await assert.rejects(
    withTenant(db.app, { ...a.ctx, tenantId: 'not-a-tenant' } as unknown as RequestContext, (tx) => tx.query(`SELECT 1 FROM inventory.stock_movement`)),
    /./,
  );
  // the expiry job of franchise B must not touch the reservation of franchise A
  const r = await run(a, (tx) => reserveStock(tx, ALL, { warehouseId: a.warehouseId, skuId: a.skuId, qty: '2', expiresInHours: 1 }));
  await db.admin.query(`UPDATE inventory.stock_reservation SET expires_at = now() - interval '1 minute' WHERE id = $1`, [r.id]);
  await run(b, (tx) => runStockJobs(tx));
  assert.equal((await run(a, (tx) => getReservation(tx, ALL, r.id))).status, 'ACTIVE', "B's job did not expire A's reservation");
  await run(a, (tx) => runStockJobs(tx));
  assert.equal((await run(a, (tx) => getReservation(tx, ALL, r.id))).status, 'EXPIRED', "A's own job does");
});

// Migration 0073: the invoice line stores the product code and name it was sold under, so a rename cannot change how an old invoice reads (the catalogue already refuses to change a code). A line written before the migration has
// neither value and falls back to the catalogue (the migration fills existing lines once, with what they showed until then).
test('a posted invoice keeps the product code and name it was sold under, and a line without a stored name falls back to the catalogue', async () => {
  const w = await world('p9i5');
  const inv = await sell(w, '1');
  const before = (await run(w, (tx) => getInvoice(tx, inv))).lines[0]!;
  assert.ok(before.skuName && before.skuCode, 'the line shows a name and a code');
  const stored = (await q(w, `SELECT sku_code, sku_name FROM sales.invoice_line WHERE invoice_id = $1`, [inv]))[0]!;
  assert.equal(stored.sku_name, before.skuName, 'the name is stored on the line');
  assert.equal(stored.sku_code, before.skuCode);
  await db.admin.query(`UPDATE catalogue.sku SET name = 'Renamed Product' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  const after = (await run(w, (tx) => getInvoice(tx, inv))).lines[0]!;
  assert.equal(after.skuName, before.skuName, 'the old invoice still reads the old name');
  assert.equal(after.skuCode, before.skuCode);
  // a new invoice after the rename carries the new name
  const next = await sell(w, '1');
  assert.equal((await run(w, (tx) => getInvoice(tx, next))).lines[0]!.skuName, 'Renamed Product');
  // a line from before the migration (no stored name) reads the catalogue
  await db.admin.query(`ALTER TABLE sales.invoice_line DISABLE TRIGGER invoice_line_immutable`);
  await db.admin.query(`UPDATE sales.invoice_line SET sku_code = NULL, sku_name = NULL WHERE invoice_id = $1`, [inv]);
  await db.admin.query(`ALTER TABLE sales.invoice_line ENABLE TRIGGER invoice_line_immutable`);
  assert.equal((await run(w, (tx) => getInvoice(tx, inv))).lines[0]!.skuName, 'Renamed Product', 'the fallback is the catalogue');
  // the pair rule: a code without a name is refused by the database
  await db.admin.query(`ALTER TABLE sales.invoice_line DISABLE TRIGGER invoice_line_immutable`);
  await assert.rejects(db.admin.query(`UPDATE sales.invoice_line SET sku_code = 'X' WHERE invoice_id = $1`, [inv]), /invoice_line_sku_snapshot_pair/);
  await db.admin.query(`ALTER TABLE sales.invoice_line ENABLE TRIGGER invoice_line_immutable`);
});
