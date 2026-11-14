import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant, writeOutbox } from '#kernel';
import type { RequestContext } from '#kernel';
import { FULL_SALES_ACCESS, createSalesReturn, finalizeInvoice, getInvoice } from '#sales';
import type { FinalizeInvoiceCommand, SalesDeps } from '#sales';
import { NO_ACCESS, NO_LIMITS, approveOrder, createGrn, createOrder, createSupplier, receiveGrn, submitOrder } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-07 / section 12: events leave through the transactional outbox. A committed business transaction writes its event in the same transaction; a failed or rolled-back one writes
// none; a replayed request writes no second one; nothing is marked published by the business code; and the consumer's deduplication key refuses a second delivery. Real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const deps: SalesDeps = { limit: async () => null };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const events = (w: World) =>
  q(
    w,
    `SELECT event_type, aggregate_type, aggregate_id::text AS agg, tenant_id::text AS tenant, published_at, payload FROM shared.outbox_message ORDER BY created_at, id`,
  );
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
  return w;
}
const bill = (w: World, over: Partial<FinalizeInvoiceCommand> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `p09-ev-${++k}`,
  branchId: w.branchId,
  invoiceDate: D,
  tenders: [{ mode: 'CASH', amount: '2360' }],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
  ...over,
});

test('an invoice and a return each write exactly one event in their own transaction, carrying the tenant and the document; a replay writes no second one', async () => {
  const w = await world('p9e1');
  const none = (await events(w)).length;
  const cmd = bill(w);
  const first = await finalizeInvoice(db.app, w.ctx, cmd, FULL_SALES_ACCESS);
  const again = await finalizeInvoice(db.app, w.ctx, cmd, FULL_SALES_ACCESS);
  assert.equal(again.replayed, true);
  const afterSale = (await events(w)).slice(none);
  const committed = afterSale.filter((e) => e.event_type === 'InvoiceCommitted');
  assert.equal(committed.length, 1, 'one InvoiceCommitted for the one invoice, even after a replay');
  assert.equal(committed[0]!.agg, first.result.invoiceId);
  assert.equal(committed[0]!.tenant, w.tenantId);
  assert.equal(committed[0]!.published_at, null, 'business code never marks an event published; the relay does, after commit');
  const line = (await run(w, (tx) => getInvoice(tx, first.result.invoiceId))).lines[0]!;
  await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: first.result.invoiceId, returnDate: D, reason: 'wrong item', refundMode: 'CASH', lines: [{ invoiceLineId: line.id, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps,
    ),
  );
  const returned = (await events(w)).filter((e) => e.event_type === 'SalesReturned');
  assert.equal(returned.length, 1);
  assert.equal(returned[0]!.tenant, w.tenantId);
});

test('a checkout that fails writes no event, and a transaction rolled back after writing one leaves none', async () => {
  const w = await world('p9e2');
  const before = (await events(w)).length;
  await assert.rejects(finalizeInvoice(db.app, w.ctx, bill(w, { tenders: [{ mode: 'CASH', amount: '10' }] }), FULL_SALES_ACCESS));
  assert.equal((await events(w)).length, before, 'a refused sale publishes nothing');
  await assert.rejects(
    run(w, async (tx) => {
      await writeOutbox(tx, { aggregateType: 'Probe', aggregateId: uuidv7(), eventType: 'ProbeHappened', payload: {} });
      throw new Error('the transaction fails after the event was written');
    }),
    /fails after/,
  );
  assert.equal(
    (await events(w)).filter((e) => e.event_type === 'ProbeHappened').length,
    0,
    'the event rolled back with its transaction: nothing is published before commit',
  );
});

test('goods receipt posting writes its events with the receipt, all unpublished and all for this tenant', async () => {
  const base = await seedWorld(db, { code: 'p9e3', stockOld: '0', stockNew: '0' });
  const w = { ...base, officer: uuidv7(), approver: uuidv7() };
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
  const sup = await run(w, (tx) => createSupplier(tx, { name: 'Events Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }), w.officer);
  const po0 = await run(
    w,
    (tx) =>
      createOrder(tx, {
        branchId: w.branchId,
        supplierId: sup.id,
        warehouseId: w.warehouseId,
        orderDate: '2026-06-01',
        lines: [{ skuId: w.skuId, qty: '10', rate: '1000' }],
      }),
    w.officer,
  );
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po0.id, undefined), w.officer);
  const po = await run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po0.id, {}, undefined), w.approver);
  const before = (await events(w)).length;
  const g = await run(
    w,
    async (tx) =>
      receiveGrn(
        tx,
        (
          await createGrn(tx, {
            poId: po.id,
            receiptDate: '2026-06-10',
            lines: [{ poLineId: po.lines[0]!.id, receivedQty: '4', batchNo: 'EV1', mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
          })
        ).id,
      ),
    w.officer,
  );
  const mine = (await events(w)).slice(before);
  assert.ok(mine.length >= 1, `posting a receipt writes at least one event (got ${mine.map((e) => e.event_type).join(', ') || 'none'})`);
  assert.ok(
    mine.every((e) => e.tenant === w.tenantId && e.published_at === null),
    'every event is for this tenant and waits for the relay',
  );
  assert.equal(g.status, 'RECEIVED');
});

test('the consumer key refuses a second delivery of the same event, per consumer and per tenant', async () => {
  const w = await world('p9e4');
  const ev = uuidv7();
  await run(w, (tx) =>
    tx.query(`INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'p09-consumer', $1)`, [ev]),
  );
  await assert.rejects(
    run(w, (tx) => tx.query(`INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'p09-consumer', $1)`, [ev])),
    /duplicate key|unique/i,
    'the same consumer cannot record the same event twice',
  );
  await run(w, (tx) =>
    tx.query(`INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'another-consumer', $1)`, [ev]),
  );
  const other = await world('p9e4b');
  await run(other, (tx) =>
    tx.query(`INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'p09-consumer', $1)`, [ev]),
  );
});
