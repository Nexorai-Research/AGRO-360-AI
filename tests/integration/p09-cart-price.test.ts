import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { FULL_SALES_ACCESS, finalizeInvoice, previewInTx } from '#sales';
import type { FinalizeInvoiceCommand, SalesDeps } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-04: the price on screen is a preview, never a promise. A cart that showed one price must be billed at the price in force when the bill is finalized, unless a person with the right
// types another price on purpose. Real PostgreSQL. The server never takes a total from the client (an unknown "total" field is refused at the API; see sales-api.test.ts).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const deps: SalesDeps = { limit: async () => null };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
const today = async (w: World) => (await q(w, `SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`))[0]!.d as string;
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
  await db.admin.query(
    `INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', 300, 250)`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  return w;
}
const cmd = async (w: World, line: Partial<FinalizeInvoiceCommand['lines'][number]> = {}): Promise<FinalizeInvoiceCommand> => ({
  idempotencyKey: `p09-price-${++k}`,
  branchId: w.branchId,
  invoiceDate: await today(w),
  tenderMode: 'CASH',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', ...line }],
});
const lineOf = async (w: World, key: string) =>
  (
    await q(
      w,
      `SELECT l.unit_price::text AS p, l.price_overridden AS o, i.total::text AS total FROM sales.invoice_line l JOIN sales.invoice i ON i.id = l.invoice_id WHERE i.idempotency_key = $1`,
      [key],
    )
  )[0]!;

test('a cart previewed at one price is billed at the price in force when it is finalized, and the total is worked out by the server', async () => {
  const w = await world('p9c1');
  const cart = await cmd(w); // the screen asks for no price: "blank = list"
  const shown = await run(w, (tx) => previewInTx(tx, { ...cart }, FULL_SALES_ACCESS, deps));
  assert.equal(num(shown.totals.total), 295, 'the cart showed 250 + 18 % GST');
  // while the customer waits at the counter, the owner changes the selling price
  await db.admin.query(`INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, $4, 300, 280)`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
    cart.invoiceDate,
  ]);
  const r = await finalizeInvoice(db.app, w.ctx, cart, FULL_SALES_ACCESS);
  assert.equal(r.replayed, false);
  const l = await lineOf(w, cart.idempotencyKey);
  assert.equal(num(l.p), 280, 'billed at the new price, not at the 250 the screen showed');
  assert.equal(num(l.total), 330.4, '280 + 18 % GST, worked out by the server');
  assert.equal(l.o, false, 'not an override: nobody typed a price');
});

test('a price typed by the client that differs from the price in force needs the override right; with the right it posts and is marked as an override', async () => {
  const w = await world('p9c2');
  await db.admin.query(`INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, $4, 300, 280)`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
    await today(w),
  ]);
  const stale = await cmd(w, { unitPrice: '250' }); // the cart kept the old price in the price box
  const before = num((await q(w, `SELECT count(*)::text AS n FROM sales.invoice`))[0]!.n);
  await assert.rejects(
    finalizeInvoice(db.app, w.ctx, stale, { ...FULL_SALES_ACCESS, priceOverride: false }),
    (e: unknown) => e instanceof DomainError && e.code === 'PRICE_OVERRIDE_NOT_ALLOWED',
  );
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM sales.invoice`))[0]!.n), before, 'refused: no invoice, no stock out');
  await finalizeInvoice(db.app, w.ctx, stale, { ...FULL_SALES_ACCESS, priceOverride: true, priceOverrideUnlimited: true });
  const l = await lineOf(w, stale.idempotencyKey);
  assert.equal(num(l.p), 250);
  assert.equal(l.o, true, 'a typed price that differs is recorded as an override');
});

test('the same price typed as the price in force is not an override and needs no right', async () => {
  const w = await world('p9c3');
  const same = await cmd(w, { unitPrice: '250' });
  await finalizeInvoice(db.app, w.ctx, same, { ...FULL_SALES_ACCESS, priceOverride: false });
  const l = await lineOf(w, same.idempotencyKey);
  assert.equal(num(l.p), 250);
  assert.equal(l.o, false);
});
