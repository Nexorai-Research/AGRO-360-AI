// Prompt 09 section 16: real measurements, run by hand (not part of `npm test`):
//   node --import ./scripts/dev/register.mjs tests/perf/p09-measure.ts
// It needs the disposable PostgreSQL cluster (npm run db:test:up) and its environment variables. Everything here runs on ONE machine against ONE small, memory-backed PostgreSQL 16: the numbers say how the code
// behaves relative to itself and where it is slow, not what a production server will do.
import { uuidv7, withTenant, writeOutbox } from '#kernel';
import type { RequestContext } from '#kernel';
import { productMovements } from '#inventory';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { NO_ACCESS, NO_LIMITS, approveOrder, createGrn, createOrder, createSupplier, receiveGrn, submitOrder } from '#procurement';
import { relayUntilEmpty } from '#outbox';
import { createTestDb, seedWorld } from '../helpers/db.ts';

const db = await createTestDb();
const ms = (t0: bigint): number => Number(process.hrtime.bigint() - t0) / 1e6;
const pct = (xs: number[], p: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]!;
const stat = (xs: number[]) => ({ n: xs.length, p50_ms: +pct(xs, 50).toFixed(1), p95_ms: +pct(xs, 95).toFixed(1), max_ms: +Math.max(...xs).toFixed(1) });
const out: Record<string, unknown> = {};
try {
  const w = await seedWorld(db, { code: 'perf', stockOld: '100000', stockNew: '100000' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  let k = 0;
  const sale = (qty = '1') =>
    finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: `perf-${++k}`,
        branchId: w.branchId,
        invoiceDate: '2026-06-15',
        tenders: [{ mode: 'CASH', amount: String(Number(qty) * 1180) }],
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty, unitPrice: '1000' }],
      },
      FULL_SALES_ACCESS,
    );

  // 1. POS checkout latency, one cashier, one line
  for (let i = 0; i < 10; i++) await sale(); // warm up
  const one: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t = process.hrtime.bigint();
    await sale();
    one.push(ms(t));
  }
  out.checkout_one_line_sequential = stat(one);

  // 2. the same, with ten lines on the bill (batch allocation across batches for each line)
  const ten: number[] = [];
  for (let i = 0; i < 50; i++) {
    const t = process.hrtime.bigint();
    await finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: `perf-${++k}`,
        branchId: w.branchId,
        invoiceDate: '2026-06-15',
        tenders: [{ mode: 'CASH', amount: '20000' }],
        lines: Array.from({ length: 10 }, () => ({ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000' })),
      },
      FULL_SALES_ACCESS,
    );
    ten.push(ms(t));
  }
  out.checkout_ten_lines_sequential = stat(ten);

  // 3. contention: 8 cashiers selling the same product and batch at once, 25 bills each
  const t3 = process.hrtime.bigint();
  const per: number[] = [];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let i = 0; i < 25; i++) {
        const t = process.hrtime.bigint();
        await sale();
        per.push(ms(t));
      }
    }),
  );
  const wall = ms(t3);
  out.checkout_8_cashiers_same_product = {
    ...stat(per),
    bills: per.length,
    wall_ms: +wall.toFixed(0),
    bills_per_second: +((per.length / wall) * 1000).toFixed(1),
  };

  // 4. a large stock ledger: read the movements of one product and look up its balance
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, source_line_id, posted_at)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'ADJUST_PLUS', 0.001, 1, 'perf.bulk', gen_random_uuid(), gen_random_uuid(), now() - (g || ' seconds')::interval
       FROM generate_series(1, 200000) g`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld],
  );
  await db.admin.query('VACUUM (ANALYZE) inventory.stock_movement'); // a real server has autovacuum do this; a table just filled in one statement has neither statistics nor a visibility map yet
  const ledgerRows = Number((await db.admin.query(`SELECT count(*)::text AS n FROM inventory.stock_movement WHERE tenant_id = $1`, [w.tenantId])).rows[0].n);
  const ctx = w.ctx as RequestContext;
  const mv: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t = process.hrtime.bigint();
    await withTenant(db.app, ctx, (tx) => productMovements(tx, { canSeeValue: true, scope: [] }, w.skuId, {}));
    mv.push(ms(t));
  }
  out.product_movement_inquiry = { ledger_rows_in_tenant: ledgerRows, ...stat(mv) };
  const bal: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t = process.hrtime.bigint();
    await withTenant(db.app, ctx, (tx) =>
      tx.query(`SELECT sum(on_hand - reserved) FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2`, [w.warehouseId, w.skuId]),
    );
    bal.push(ms(t));
  }
  out.availability_lookup = stat(bal);

  // 5. the ledger insert path: one checkout on top of the big ledger
  const after: number[] = [];
  for (let i = 0; i < 50; i++) {
    const t = process.hrtime.bigint();
    await sale();
    after.push(ms(t));
  }
  out.checkout_with_200k_ledger_rows = stat(after);

  // 6. goods receipts: one order of 100,000 units received in 100 receipts of one line each, one after the other
  const officer = uuidv7();
  const approver = uuidv7();
  const as = (actor: string) => ({ ...w.ctx, actorId: actor }) as RequestContext;
  const supplier = await withTenant(db.app, as(officer), (tx) =>
    createSupplier(tx, { name: 'Perf Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }),
  );
  const po0 = await withTenant(db.app, as(officer), (tx) =>
    createOrder(tx, {
      branchId: w.branchId,
      supplierId: supplier.id,
      warehouseId: w.warehouseId,
      orderDate: '2026-06-01',
      lines: [{ skuId: w.skuId, qty: '100000', rate: '500' }],
    }),
  );
  await withTenant(db.app, as(officer), (tx) => submitOrder(tx, NO_LIMITS, po0.id, undefined));
  const po = await withTenant(db.app, as(approver), (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po0.id, {}, undefined));
  const grn: number[] = [];
  const g0 = process.hrtime.bigint();
  for (let i = 0; i < 100; i++) {
    const t = process.hrtime.bigint();
    await withTenant(db.app, as(officer), async (tx) =>
      receiveGrn(
        tx,
        (
          await createGrn(tx, {
            poId: po.id,
            receiptDate: '2026-06-10',
            lines: [{ poLineId: po.lines[0]!.id, receivedQty: '10', batchNo: `PF-${i}`, mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
          })
        ).id,
      ),
    );
    grn.push(ms(t));
  }
  out.goods_receipt_create_and_post = { ...stat(grn), receipts_per_second: +((grn.length / ms(g0)) * 1000).toFixed(1) };

  // 7. the outbox relay and a consumer that keeps a dedupe key, on the backlog the run itself produced (about 700 events)
  const backlog = Number(
    (await db.admin.query(`SELECT count(*)::text AS n FROM shared.outbox_message WHERE tenant_id = $1 AND published_at IS NULL`, [w.tenantId])).rows[0].n,
  );
  const r0 = process.hrtime.bigint();
  const first = await relayUntilEmpty(db.relay, async () => undefined, { backoffBaseSeconds: 0 }, 1000);
  const relayMs = ms(r0);
  out.outbox_relay_noop_publisher = {
    backlog_events: backlog,
    published: first.published,
    wall_ms: +relayMs.toFixed(0),
    events_per_second: +((first.published / relayMs) * 1000).toFixed(0),
  };
  for (let i = 0; i < 300; i++)
    await withTenant(db.app, w.ctx as RequestContext, (tx) =>
      writeOutbox(tx, { aggregateType: 'Probe', aggregateId: uuidv7(), eventType: 'perf.consume', orderingKey: `perf:${i}`, payload: {} }),
    );
  const c0 = process.hrtime.bigint();
  let applied = 0;
  const second = await relayUntilEmpty(
    db.relay,
    async (m) => {
      if (m.event_type !== 'perf.consume') return;
      await withTenant(db.app, { ...w.ctx, tenantId: m.tenant_id } as RequestContext, async (tx) => {
        const r = await tx.query(
          `INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'perf', $1) ON CONFLICT DO NOTHING RETURNING event_id`,
          [m.id],
        );
        if (r.rowCount === 1) applied++;
      });
    },
    { backoffBaseSeconds: 0 },
    1000,
  );
  const consumeMs = ms(c0);
  out.consumer_with_dedupe_key = {
    events: applied,
    published: second.published,
    wall_ms: +consumeMs.toFixed(0),
    events_per_second: +((applied / consumeMs) * 1000).toFixed(0),
  };

  // 8. outbox backlog after all of the above (nothing publishes it here: the relay is not running)
  out.outbox_unpublished_rows = Number(
    (await db.admin.query(`SELECT count(*)::text AS n FROM shared.outbox_message WHERE tenant_id = $1 AND published_at IS NULL`, [w.tenantId])).rows[0].n,
  );
  out.note = 'single machine, memory-backed PostgreSQL 16 in Docker, one Node process; indicative only';
  console.log(JSON.stringify(out, null, 2));
} finally {
  await db.drop();
  process.exit(0);
}
