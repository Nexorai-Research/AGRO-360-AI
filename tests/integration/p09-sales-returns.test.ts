import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { checkBalanceIntegrity } from '#inventory';
import { FULL_SALES_ACCESS, createSalesReturn, finalizeInvoice, getInvoice } from '#sales';
import type { SalesDeps } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-05: a sales return on real PostgreSQL. The quantity that can come back, where the goods go (shelf or damaged warehouse), the return window, and that a posted return is never edited.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const deps: SalesDeps = { limit: async () => null };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const stockIn = async (w: World, warehouse: string) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [warehouse]))[0]!.n);
let k = 0;

interface SW extends World {
  damagedWarehouse: string;
}
async function world(code: string): Promise<SW> {
  const base = await seedWorld(db, { code, stockOld: '40', stockNew: '40' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [base.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [base.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [base.tenantId, uuidv7(), base.skuId],
  );
  const damagedWarehouse = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'DMG', 'Damaged', 'DAMAGED')`, [
    base.tenantId,
    damagedWarehouse,
    base.branchId,
  ]);
  return { ...base, damagedWarehouse };
}
/** A walk-in cash sale of 2 x 1000 + 18 % GST = 2360. */
const sell = async (w: World) => {
  const r = await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p09-ret-${++k}`,
      branchId: w.branchId,
      invoiceDate: D,
      tenders: [{ mode: 'CASH', amount: '2360' }],
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
  const inv = await run(w, (tx) => getInvoice(tx, r.result.invoiceId));
  return { id: r.result.invoiceId, line: inv.lines[0]! };
};
const back = (w: World, s: Awaited<ReturnType<typeof sell>>, qty: string, extra: Record<string, unknown> = {}, access = FULL_SALES_ACCESS, date = D) =>
  run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: s.id, returnDate: date, reason: 'customer changed mind', refundMode: 'CASH', lines: [{ invoiceLineId: s.line.id, qty, ...extra }] },
      undefined,
      access,
      deps,
    ),
  );

test('a sellable return puts the goods back into the batch they came from, at the original cost, and the books balance', async () => {
  const w = await world('p9s1');
  const s = await sell(w);
  const before = await stockIn(w, w.warehouseId);
  const ret = await back(w, s, '1');
  assert.equal(await stockIn(w, w.warehouseId), before + 1, 'one unit is back on the shelf');
  const mv = await q(
    w,
    `SELECT batch_id::text AS b, movement_type, unit_cost::text AS c FROM inventory.stock_movement WHERE source_type = 'sales.return' AND source_id = $1`,
    [ret.id],
  );
  assert.equal(mv.length, 1);
  assert.equal(mv[0]!.movement_type, 'SALE_RETURN_IN');
  const sold = await q(w, `SELECT batch_id::text AS b, unit_cost::text AS c FROM sales.invoice_line WHERE id = $1`, [s.line.id]);
  assert.equal(mv[0]!.b, sold[0]!.b, 'same batch as the sale');
  assert.equal(num(mv[0]!.c), num(sold[0]!.c), 'same cost as the sale');
  assert.deepEqual(
    await q(w, `SELECT j.id FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit)`),
    [],
  );
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('damaged goods go to the damaged warehouse, never to the shelf; expired goods are sent there even if the user says sellable', async () => {
  const w = await world('p9s2');
  const s = await sell(w);
  const shelf = await stockIn(w, w.warehouseId);
  await back(w, s, '1', { toDamaged: true });
  assert.equal(await stockIn(w, w.warehouseId), shelf, 'the shelf did not get the damaged unit');
  assert.equal(await stockIn(w, w.damagedWarehouse), 1, 'the damaged warehouse holds it');
  // the batch of the sale has now expired: a return marked sellable is still routed away from the shelf
  const batch = (await q(w, `SELECT batch_id::text AS b FROM sales.invoice_line WHERE id = $1`, [s.line.id]))[0]!.b;
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = '2026-06-01' WHERE id = $1`, [batch]);
  await back(w, s, '1', { toDamaged: false });
  assert.equal(await stockIn(w, w.warehouseId), shelf, 'expired goods never go back on the shelf');
  assert.equal(await stockIn(w, w.damagedWarehouse), 2);
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('the quantity that can come back is what was sold less what already came back, across returns', async () => {
  const w = await world('p9s3');
  const s = await sell(w);
  await back(w, s, '1');
  await back(w, s, '1');
  await refused(back(w, s, '1'), 'RETURN_EXCEEDS_SOLD');
  await refused(back(w, s, '0.5'), 'RETURN_EXCEEDS_SOLD');
  const credit = num((await q(w, `SELECT coalesce(sum(total),0)::text AS t FROM sales.sales_return WHERE invoice_id = $1`, [s.id]))[0]!.t);
  assert.equal(credit, 2360, 'the two credit notes add up to the invoice');
});

test('the return window: a late return needs the unlimited-refund right; one inside the window does not', async () => {
  const w = await world('p9s4');
  const s = await sell(w);
  await db.admin.query(
    `INSERT INTO sales.setting (tenant_id, return_window_days) VALUES ($1, 3) ON CONFLICT (tenant_id) DO UPDATE SET return_window_days = 3`,
    [w.tenantId],
  );
  const limited = { ...FULL_SALES_ACCESS, refundUnlimited: false };
  await refused(back(w, s, '1', {}, limited, '2026-06-25'), 'RETURN_WINDOW_EXCEEDED');
  await back(w, s, '1', {}, limited, '2026-06-17');
  await back(w, s, '1', {}, FULL_SALES_ACCESS, '2026-06-25');
});

test('a return before the invoice date is refused, and another franchise cannot return against this invoice', async () => {
  const a = await world('p9s5a');
  const b = await world('p9s5b');
  const s = await sell(a);
  await refused(back(a, s, '1', {}, FULL_SALES_ACCESS, '2026-06-10'), 'VALIDATION_FAILED');
  await refused(back(b, s, '1'), 'NOT_FOUND');
  assert.equal(await stockIn(a, a.warehouseId), 80 - 2, 'nothing came back');
});

test('a posted return and its lines cannot be edited or deleted', async () => {
  const w = await world('p9s6');
  const s = await sell(w);
  const ret = await back(w, s, '1');
  await assert.rejects(
    run(w, (tx) => tx.query(`UPDATE sales.sales_return_line SET qty_base = 99 WHERE return_id = $1`, [ret.id])),
    /./,
    'return line is locked',
  );
  await assert.rejects(
    run(w, (tx) => tx.query(`DELETE FROM sales.sales_return WHERE id = $1`, [ret.id])),
    /./,
    'return is locked',
  );
  await assert.rejects(
    run(w, (tx) => tx.query(`UPDATE inventory.stock_movement SET qty_base = 99 WHERE source_id = $1`, [ret.id])),
    /./,
    'the stock ledger row is locked',
  );
});
