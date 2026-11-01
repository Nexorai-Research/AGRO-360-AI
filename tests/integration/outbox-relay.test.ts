import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { withTenant, uuidv7, writeOutbox } from '#kernel';
import { relayOnce, relayUntilEmpty } from '#outbox';
import type { OutboxMessage } from '#outbox';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

let db: TestDb;
let A: World;
let B: World;
before(async () => {
  db = await createTestDb();
  A = await seedWorld(db, { code: 'oa' });
  B = await seedWorld(db, { code: 'ob' });
});
after(async () => {
  await db.drop();
});

async function emit(w: World, key: string, n: number) {
  for (let i = 0; i < n; i++) {
    await withTenant(db.app, w.ctx, async (tx) => {
      await writeOutbox(tx, { aggregateType: 'Probe', aggregateId: uuidv7(), eventType: 'test.happened', orderingKey: key, payload: { n: i } });
    });
  }
}
const num = (m: OutboxMessage) => (m.payload as { n: number }).n;

test('relay publishes committed messages across tenants (BYPASSRLS relay role) and marks them published', async () => {
  await emit(A, 'probe:a', 2);
  await emit(B, 'probe:b', 2);
  const seen: OutboxMessage[] = [];
  const r = await relayUntilEmpty(db.relay, async (m) => {
    seen.push(m);
  });
  assert.equal(r.published, 4);
  assert.deepEqual(new Set(seen.map((m) => m.tenant_id)), new Set([A.tenantId, B.tenantId]));
  const left = await db.admin.query(`SELECT count(*)::int AS n FROM shared.outbox_message WHERE published_at IS NULL`);
  assert.equal(left.rows[0].n, 0);
});

test('per-key ordering: messages of one aggregate are delivered in creation order', async () => {
  const key = 'order:' + uuidv7();
  await emit(A, key, 5);
  const order: number[] = [];
  await relayUntilEmpty(db.relay, async (m) => {
    if (m.ordering_key === key) order.push(num(m));
  });
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
});

test('a failing publish is retried, not lost; success clears the error', async () => {
  const key = 'retry:' + uuidv7();
  await emit(A, key, 1);
  const r1 = await relayOnce(
    db.relay,
    async () => {
      throw new Error('queue down');
    },
    { backoffBaseSeconds: 0 },
  );
  assert.equal(r1.failed, 1);
  const row = await db.admin.query(`SELECT attempts, last_error, published_at FROM shared.outbox_message WHERE ordering_key = $1`, [key]);
  assert.equal(row.rows[0].attempts, 1);
  assert.match(row.rows[0].last_error, /queue down/);
  assert.equal(row.rows[0].published_at, null);
  const r2 = await relayOnce(db.relay, async () => undefined, { backoffBaseSeconds: 0 });
  assert.equal(r2.published, 1);
  const done = await db.admin.query(`SELECT last_error, published_at FROM shared.outbox_message WHERE ordering_key = $1`, [key]);
  assert.equal(done.rows[0].last_error, null);
  assert.ok(done.rows[0].published_at);
});

test('poison message is parked after maxAttempts and then stops blocking later messages of its key', async () => {
  const key = 'poison:' + uuidv7();
  await emit(A, key, 2);
  const got: number[] = [];
  const pub = async (m: OutboxMessage) => {
    if (m.ordering_key !== key) return;
    if (num(m) === 0) throw new Error('bad payload');
    got.push(num(m));
  };
  for (let i = 0; i < 4; i++) await relayOnce(db.relay, pub, { maxAttempts: 3, backoffBaseSeconds: 0 });
  const dead = await db.admin.query(`SELECT count(*)::int AS n FROM shared.outbox_message WHERE ordering_key = $1 AND dead_at IS NOT NULL`, [key]);
  assert.equal(dead.rows[0].n, 1);
  assert.deepEqual(got, [1]);
});

test('concurrent relays never deliver the same message twice', async () => {
  const key = 'conc:' + uuidv7();
  await emit(A, key + ':1', 4);
  await emit(A, key + ':2', 4);
  await emit(B, key + ':3', 4);
  const delivered: string[] = [];
  const pub = async (m: OutboxMessage) => {
    delivered.push(`${m.tenant_id}/${m.id}`);
    await new Promise((r) => setTimeout(r, 5));
  };
  await Promise.all([relayUntilEmpty(db.relay, pub), relayUntilEmpty(db.relay, pub), relayUntilEmpty(db.relay, pub)]);
  assert.equal(new Set(delivered).size, delivered.length, 'duplicate delivery detected');
  assert.equal(delivered.length, 12);
});

test('relay role is least-privilege: no business tables, no delete, no insert', async () => {
  await assert.rejects(db.relay.query('SELECT 1 FROM sales.invoice LIMIT 1'), /permission denied/);
  await assert.rejects(db.relay.query('SELECT 1 FROM finance.journal LIMIT 1'), /permission denied/);
  await assert.rejects(db.relay.query('DELETE FROM shared.outbox_message'), /permission denied/);
  await assert.rejects(
    db.relay.query(
      `INSERT INTO shared.outbox_message (tenant_id,id,aggregate_type,aggregate_id,event_type,ordering_key,payload) VALUES ($1,$2,'x',$2,'x','x','{}')`,
      [A.tenantId, uuidv7()],
    ),
    /permission denied/,
  );
});

test("the API role sees only its own tenant's outbox rows", async () => {
  await emit(B, 'iso:' + uuidv7(), 1);
  const rows = await withTenant(db.app, A.ctx, (tx) => tx.query('SELECT tenant_id FROM shared.outbox_message'));
  assert.ok(rows.rows.every((r) => r.tenant_id === A.tenantId));
});

test('backoff: a failed message is not retried before its delay has passed', async () => {
  const key = 'backoff:' + uuidv7();
  await emit(A, key, 1);
  const fail = async (m: OutboxMessage) => {
    if (m.ordering_key === key) throw new Error('queue down');
  };
  await relayOnce(db.relay, fail, { backoffBaseSeconds: 60 });
  let retried = 0;
  await relayOnce(db.relay, async (m) => {
    if (m.ordering_key === key) retried++;
  });
  assert.equal(retried, 0, 'retried immediately despite a 60s backoff');
  await db.admin.query(`UPDATE shared.outbox_message SET next_attempt_at = now() WHERE ordering_key = $1`, [key]);
  const r = await relayOnce(db.relay, async (m) => {
    if (m.ordering_key === key) retried++;
  });
  assert.equal(retried, 1);
  assert.ok(r.published >= 1);
});
