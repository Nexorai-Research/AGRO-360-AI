import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, withTenant } from '#kernel';
import { finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const cmd = (w: World, key: string, qty: string, price = '250'): FinalizeInvoiceCommand => ({
  idempotencyKey: key,
  branchId: w.branchId,
  invoiceDate: '2026-06-15',
  tenderMode: 'CASH',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty, unitPrice: price }],
});
const count = async (w: World, sql: string) =>
  Number((await withTenant(db.app, w.ctx, (tx) => tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${sql}`))).rows[0]!.n);

test('golden path: sale issues FEFO stock, writes invoice, posts balanced journals, audit and outbox — atomically', async () => {
  const w = await seedWorld(db, { code: 'gp1', stockOld: '5', stockNew: '5' });
  // 7 units: FEFO must take all 5 from the earlier-expiry batch (cost 100) and 2 from the later one (cost 110)
  const { replayed, result } = await finalizeInvoice(db.app, w.ctx, cmd(w, 'k-1', '7'));
  assert.equal(replayed, false);
  assert.equal(result.number, 'INV/2627/000001');
  assert.equal(result.subtotal, '1750.0000');
  assert.equal(result.costOfSales, '720.0000'); // 5*100 + 2*110
  assert.equal(result.lineCount, 2);

  const bal = await withTenant(db.app, w.ctx, (tx) =>
    tx.query<{ batch_id: string; on_hand: string }>(`SELECT batch_id::text, on_hand::text FROM inventory.stock_balance ORDER BY batch_id`),
  );
  const byBatch = new Map(bal.rows.map((r) => [r.batch_id, r.on_hand]));
  assert.equal(byBatch.get(w.batchOld), '0.000000');
  assert.equal(byBatch.get(w.batchNew), '3.000000');

  const j = await withTenant(db.app, w.ctx, (tx) =>
    tx.query<{ purpose: string; d: string; c: string }>(
      `SELECT j.purpose, sum(l.debit)::text AS d, sum(l.credit)::text AS c FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id GROUP BY j.purpose ORDER BY j.purpose`,
    ),
  );
  assert.deepEqual(
    j.rows.map((r) => [r.purpose, r.d, r.c]),
    [
      ['COGS', '720.0000', '720.0000'],
      ['SALE', '1750.0000', '1750.0000'],
    ],
  );
  assert.equal(await count(w, "shared.audit_event WHERE action = 'sales.invoice.finalize'"), 1);
  assert.equal(await count(w, "shared.outbox_message WHERE event_type = 'InvoiceCommitted'"), 1);
  assert.equal(await count(w, "inventory.stock_movement WHERE movement_type = 'SALE_ISSUE'"), 2);
});

test('INV-06: replaying the same command with the same key returns the original result with no second effect', async () => {
  const w = await seedWorld(db, { code: 'gp2' });
  const first = await finalizeInvoice(db.app, w.ctx, cmd(w, 'same-key', '2'));
  const again = await finalizeInvoice(db.app, w.ctx, cmd(w, 'same-key', '2'));
  assert.equal(again.replayed, true);
  assert.equal(again.result.invoiceId, first.result.invoiceId);
  assert.equal(await count(w, 'sales.invoice'), 1);
  assert.equal(await count(w, "inventory.stock_movement WHERE movement_type = 'SALE_ISSUE'"), 1);
  assert.equal(await count(w, 'finance.journal'), 2);
});

test('INV-06: the same key with a different body is rejected', async () => {
  const w = await seedWorld(db, { code: 'gp3' });
  await finalizeInvoice(db.app, w.ctx, cmd(w, 'reuse', '1'));
  await assert.rejects(finalizeInvoice(db.app, w.ctx, cmd(w, 'reuse', '2')), (e: unknown) => e instanceof DomainError && e.code === 'IDEMPOTENCY_KEY_REUSED');
});

test('atomicity: a failure after stock was issued rolls back EVERYTHING (stock, number, invoice, journals)', async () => {
  const w = await seedWorld(db, { code: 'gp4', stockOld: '5', stockNew: '0' });
  // remove the revenue account so the journal step (the last step) fails after stock issue and invoice insert
  await db.admin.query(`DELETE FROM finance.account WHERE tenant_id = $1 AND code = '4010'`, [w.tenantId]);
  await assert.rejects(finalizeInvoice(db.app, w.ctx, cmd(w, 'fail-1', '2')), (e: unknown) => e instanceof DomainError && e.code === 'ACCOUNT_NOT_FOUND');
  assert.equal(await count(w, 'sales.invoice'), 0);
  assert.equal(await count(w, "inventory.stock_movement WHERE movement_type = 'SALE_ISSUE'"), 0);
  const bal = await withTenant(db.app, w.ctx, (tx) =>
    tx.query<{ on_hand: string }>(`SELECT on_hand::text FROM inventory.stock_balance WHERE batch_id = $1`, [w.batchOld]),
  );
  assert.equal(bal.rows[0]?.on_hand, '5.000000');
  // numbering stayed gapless: restore the account and the next sale gets number 1
  await db.admin.query(`INSERT INTO finance.account (tenant_id, id, code, name, type) VALUES ($1, gen_random_uuid(), '4010', 'Sales', 'INCOME')`, [w.tenantId]);
  const ok = await finalizeInvoice(db.app, w.ctx, cmd(w, 'fail-2', '2'));
  assert.equal(ok.result.number, 'INV/2627/000001');
});

test('closed period: the whole sale is rejected and nothing is persisted', async () => {
  const w = await seedWorld(db, { code: 'gp5', periodStatus: 'LOCKED' });
  await assert.rejects(finalizeInvoice(db.app, w.ctx, cmd(w, 'p-1', '1')), (e: unknown) => e instanceof DomainError && e.code === 'PERIOD_LOCKED');
  assert.equal(await count(w, 'sales.invoice'), 0);
  assert.equal(await count(w, "inventory.stock_movement WHERE movement_type = 'SALE_ISSUE'"), 0);
});

test('expired and quarantined batches are never sold (FEFO eligibility)', async () => {
  const w = await seedWorld(db, { code: 'gp6', stockOld: '5', stockNew: '5' });
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = '2026-06-01' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.batchOld]); // expired before sale date
  await db.admin.query(`UPDATE inventory.batch SET status = 'QUARANTINED' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.batchNew]);
  await assert.rejects(finalizeInvoice(db.app, w.ctx, cmd(w, 'e-1', '1')), (e: unknown) => e instanceof DomainError && e.code === 'STOCK_INSUFFICIENT');
});

test("cross-tenant: tenant B cannot sell tenant A's SKU or use tenant A's branch", async () => {
  const a = await seedWorld(db, { code: 'xa' });
  const b = await seedWorld(db, { code: 'xb' });
  const forged: FinalizeInvoiceCommand = {
    idempotencyKey: 'x-1',
    branchId: a.branchId,
    invoiceDate: '2026-06-15',
    tenderMode: 'CASH',
    lines: [{ skuId: a.skuId, warehouseId: a.warehouseId, qty: '1', unitPrice: '10' }],
  };
  await assert.rejects(finalizeInvoice(db.app, b.ctx, forged), (e: unknown) => e instanceof DomainError);
  assert.equal(await count(a, 'sales.invoice'), 0);
});

test('Q1 concurrency: 10 parallel sales of the last 3 units — exactly 3 succeed, no oversell, numbers gapless', async () => {
  const w = await seedWorld(db, { code: 'cc', stockOld: '3', stockNew: '0' });
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => finalizeInvoice(db.app, w.ctx, cmd(w, `c-${i}`, '1'))));
  const ok = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof finalizeInvoice>>> => r.status === 'fulfilled');
  const bad = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(ok.length, 3, `expected 3 successes, got ${ok.length}`);
  assert.equal(bad.length, 7);
  for (const r of bad) assert.ok(r.reason instanceof DomainError && r.reason.code === 'STOCK_INSUFFICIENT', String(r.reason));
  const numbers = ok.map((r) => r.value.result.number).sort();
  assert.deepEqual(numbers, ['INV/2627/000001', 'INV/2627/000002', 'INV/2627/000003']);
  const bal = await withTenant(db.app, w.ctx, (tx) =>
    tx.query<{ on_hand: string }>(`SELECT on_hand::text FROM inventory.stock_balance WHERE batch_id = $1`, [w.batchOld]),
  );
  assert.equal(bal.rows[0]?.on_hand, '0.000000');
  // reconciliation: Σ movements == on_hand for every balance row
  const drift = await db.admin.query(
    `SELECT b.sku_id FROM inventory.stock_balance b
      LEFT JOIN (SELECT tenant_id, warehouse_id, sku_id, batch_id, sum(qty_base) q FROM inventory.stock_movement GROUP BY 1,2,3,4) m
        ON m.tenant_id = b.tenant_id AND m.warehouse_id = b.warehouse_id AND m.sku_id = b.sku_id AND m.batch_id = b.batch_id
      WHERE b.tenant_id = $1 AND b.on_hand <> coalesce(m.q, 0)`,
    [w.tenantId],
  );
  assert.equal(drift.rowCount, 0, 'stock balance must equal the sum of its movements');
});

test('concurrent replay: parallel requests with the SAME key produce exactly one invoice', async () => {
  const w = await seedWorld(db, { code: 'cr', stockOld: '10', stockNew: '0' });
  const rs = await Promise.allSettled(Array.from({ length: 5 }, () => finalizeInvoice(db.app, w.ctx, cmd(w, 'dup', '1'))));
  assert.ok(
    rs.every((r) => r.status === 'fulfilled'),
    rs.map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok')).join('; '),
  );
  assert.equal(await count(w, 'sales.invoice'), 1);
  assert.equal(await count(w, "inventory.stock_movement WHERE movement_type = 'SALE_ISSUE'"), 1);
});
