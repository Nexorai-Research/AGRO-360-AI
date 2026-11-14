import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant, writeOutbox } from '#kernel';
import type { RequestContext } from '#kernel';
import { issueForSale } from '#inventory';
import { relayOnce, relayUntilEmpty } from '#outbox';
import type { OutboxMessage } from '#outbox';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 section 13, scenario 7 and WP-09-07: a process or a connection that dies in the middle of a business operation. Real PostgreSQL, real killed sessions, a real relay.
//   1. the database session of a sale is killed after stock was taken and an event was written, before commit: nothing of it survives
//   2. the relay worker delivers an event and dies before it records the delivery: the event is delivered again, and a consumer that keeps its dedupe key applies it once
//   3. the worker dies in the middle of a batch: nothing is lost, order per aggregate is kept
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const q = (w: World, sql: string, v: unknown[] = []) =>
  withTenant(db.app, w.ctx as RequestContext, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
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
const stock = async (w: World) => num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance`))[0]!.n);

test('a database session killed after stock was taken and an event written, before commit, leaves no stock movement, no event and no balance change', async () => {
  const w = await world('p9k1');
  const before = await stock(w);
  const marker = `p09-crash-${uuidv7()}`;
  const doomed = withTenant(db.app, w.ctx as RequestContext, async (tx) => {
    await issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '5' }],
      sourceType: 'p09.crash',
      sourceId: uuidv7(),
      asOf: D,
    });
    await writeOutbox(tx, { aggregateType: 'Probe', aggregateId: uuidv7(), eventType: 'p09.crash.event', payload: {} });
    await tx.query(`SELECT pg_sleep(60), '${marker}'`); // the process "hangs" here
  });
  doomed.catch(() => undefined); // observed below
  // wait until the session is sleeping, then kill it the way a crashed server or a cut network would
  let killed = 0;
  for (let i = 0; i < 100 && killed === 0; i++) {
    const r = await db.admin.query(`SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE query LIKE $1 AND pid <> pg_backend_pid()`, [
      `%${marker}%`,
    ]);
    killed = r.rows.filter((x: { ok: boolean }) => x.ok).length;
    if (killed === 0) await new Promise((r2) => setTimeout(r2, 50));
  }
  assert.equal(killed, 1, 'the sleeping session was found and killed');
  const died = await doomed.then(
    () => null,
    (e: unknown) => e as { code?: string },
  );
  assert.ok(died, 'the killed session surfaced as an error to the caller');
  // the broken connection must not take the process down or poison the pool: the next requests below use the same pool and work (before the pool had an error listener, the dropped idle
  // connection was an uncaught exception that failed this whole test run)
  assert.equal(await stock(w), before, 'the 5 units are still on the shelf');
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM inventory.stock_movement WHERE source_type = 'p09.crash'`))[0]!.n), 0, 'no movement');
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM shared.outbox_message WHERE event_type = 'p09.crash.event'`))[0]!.n), 0, 'no event');
  // and the system is healthy afterwards: the same sale works
  const ok = await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p09-k1-${uuidv7()}`,
      branchId: w.branchId,
      invoiceDate: D,
      tenderMode: 'CASH',
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '5', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
  assert.equal(ok.replayed, false);
  assert.equal(await stock(w), before - 5);
});

test('a relay worker that delivers an event and dies before recording the delivery causes a second delivery, and a consumer with a dedupe key applies it once', async () => {
  const w = await world('p9k2');
  const inv = await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p09-k2-${uuidv7()}`,
      branchId: w.branchId,
      invoiceDate: D,
      tenderMode: 'CASH',
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
  const stockAfterSale = await stock(w);
  const mine = (m: OutboxMessage) => m.tenant_id === w.tenantId && m.event_type === 'InvoiceCommitted' && m.aggregate_id === inv.result.invoiceId;
  let deliveries = 0;
  let effects = 0;
  /** The consumer: the dedupe key and the effect are written in the same transaction, so a repeat changes nothing. */
  const consume = async (m: OutboxMessage) => {
    if (!mine(m)) return;
    deliveries++;
    await withTenant(db.app, { ...w.ctx, tenantId: m.tenant_id } as RequestContext, async (tx) => {
      const r = await tx.query(
        `INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'p09-crash-consumer', $1) ON CONFLICT DO NOTHING RETURNING event_id`,
        [m.id],
      );
      if (r.rowCount === 1) effects++; // the real effect (a message sent, a feed updated) would sit here
    });
  };
  // pass 1: the message is delivered, then the worker dies before it can mark the delivery
  const p1 = await relayOnce(
    db.relay,
    async (m) => {
      await consume(m);
      if (mine(m)) throw new Error('worker killed after delivery, before acknowledgement');
    },
    { backoffBaseSeconds: 0 },
  );
  assert.equal(p1.failed >= 1, true);
  assert.equal(
    num(
      (await db.admin.query(`SELECT count(*)::text AS n FROM shared.outbox_message WHERE aggregate_id = $1 AND published_at IS NULL`, [inv.result.invoiceId]))
        .rows[0].n,
    ),
    1,
    'not marked delivered',
  );
  // pass 2: a healthy worker takes the same message again
  await relayUntilEmpty(db.relay, consume, { backoffBaseSeconds: 0 });
  assert.equal(deliveries, 2, 'delivered twice, as at-least-once delivery allows');
  assert.equal(effects, 1, 'applied once');
  assert.equal(
    num(
      (await db.admin.query(`SELECT count(*)::text AS n FROM shared.outbox_message WHERE aggregate_id = $1 AND published_at IS NULL`, [inv.result.invoiceId]))
        .rows[0].n,
    ),
    0,
    'now marked delivered',
  );
  assert.equal(await stock(w), stockAfterSale, 'the stock side of the sale is not touched by delivery at all');
});

test('a worker that dies on one message loses nothing: that message is tried again, and the later messages of the same aggregate wait behind it', async () => {
  const w = await world('p9k3');
  const key = `crash-order:${uuidv7()}`;
  for (let i = 0; i < 5; i++)
    await withTenant(db.app, w.ctx as RequestContext, (tx) =>
      writeOutbox(tx, { aggregateType: 'Probe', aggregateId: uuidv7(), eventType: 'p09.batch', orderingKey: key, payload: { n: i } }),
    );
  const n = (m: OutboxMessage) => (m.payload as { n: number }).n;
  const trail: string[] = [];
  let died = false;
  const worker = async (m: OutboxMessage) => {
    if (m.ordering_key !== key) return;
    if (n(m) === 2 && !died) {
      died = true;
      trail.push('2:worker-killed');
      throw new Error('worker killed');
    }
    trail.push(String(n(m)));
  };
  await relayUntilEmpty(db.relay, worker, { backoffBaseSeconds: 0 }); // stops when a pass makes no progress: the worker died on message 2
  assert.deepEqual(trail, ['0', '1', '2:worker-killed'], 'the messages behind the failed one were not delivered ahead of it');
  await relayUntilEmpty(db.relay, worker, { backoffBaseSeconds: 0 }); // the worker is back (the real worker loops every second)
  assert.deepEqual(
    trail,
    ['0', '1', '2:worker-killed', '2', '3', '4'],
    'nothing after the failed message was delivered before it succeeded; nothing was lost or reordered',
  );
  const left = await db.admin.query(`SELECT count(*)::int AS n FROM shared.outbox_message WHERE ordering_key = $1 AND published_at IS NULL`, [key]);
  assert.equal(left.rows[0].n, 0);
});

test('a relay whose database session is killed in the middle of a pass ends that pass with an error, not the process, and the next pass delivers the message', async () => {
  const w = await world('p9k4');
  const key = `crash-relay:${uuidv7()}`;
  await withTenant(db.app, w.ctx as RequestContext, (tx) =>
    writeOutbox(tx, { aggregateType: 'Probe', aggregateId: uuidv7(), eventType: 'p09.relay', orderingKey: key, payload: {} }),
  );
  let deliveredFirst = 0;
  const pass = relayOnce(
    db.relay,
    async (m) => {
      if (m.ordering_key !== key) return;
      deliveredFirst++;
      await new Promise((r) => setTimeout(r, 1500)); // delivering (slowly): the relay holds its connection and its row lock
    },
    { backoffBaseSeconds: 0 },
  ).then(
    () => 'finished',
    () => 'failed',
  );
  let killed = 0;
  for (let i = 0; i < 100 && killed === 0; i++) {
    const r = await db.admin.query(
      `SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE state = 'idle in transaction' AND query LIKE '%FOR UPDATE OF m SKIP LOCKED%' AND pid <> pg_backend_pid()`,
    );
    killed = r.rows.filter((x: { ok: boolean }) => x.ok).length;
    if (killed === 0) await new Promise((r2) => setTimeout(r2, 25));
  }
  assert.equal(killed, 1, 'the relay session was found and killed while it held the message');
  assert.equal(await pass, 'failed', 'the pass ended with an error; the worker process is still running to read this');
  assert.equal(deliveredFirst, 1);
  const seen: string[] = [];
  await relayUntilEmpty(
    db.relay,
    async (m) => {
      if (m.ordering_key === key) seen.push(m.id);
    },
    { backoffBaseSeconds: 0 },
  );
  assert.equal(seen.length, 1, 'the next pass delivers the message that the killed pass could not record: delivered again, never lost');
  const left = await db.admin.query(`SELECT count(*)::int AS n FROM shared.outbox_message WHERE ordering_key = $1 AND published_at IS NULL`, [key]);
  assert.equal(left.rows[0].n, 0);
});
