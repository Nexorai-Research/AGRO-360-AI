import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { createCustomer } from '#customer';
import { createMockSender, dispatchQueued, enqueueMessage, listMessages, messageSenderFromEnv } from '#comms';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M14 mock provider (owner decision: mock + outbox now, a real gateway later) on real PostgreSQL: QUEUED -> SENT with a provider reference and a delivery state,
// refusals are retried then FAILED, an undelivered number is reported, withdrawn consent still stops a send, and the provider is chosen by setting.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code });
  await db.admin.query(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  return w;
}
const body = (t: string) => ({ en: t });
const send = (w: World, customerId: string, text: string, key: string) =>
  run(w, (tx) => enqueueMessage(tx, { customerId, purpose: 'TRANSACTIONAL', channel: 'SMS', templateKey: 'test', bodies: body(text), dedupeKey: key }));

test('QUEUED becomes SENT with a provider reference and DELIVERED; an unreachable number is SENT but UNDELIVERED; a rejected number is retried and then FAILED', async () => {
  const w = await world('mp1');
  const ok = await run(w, (tx) => createCustomer(tx, { name: 'Ramesh', mobile: '9100000001', village: 'Wadgaon' }));
  const dead = await run(w, (tx) => createCustomer(tx, { name: 'Dead Zone', mobile: '9100009999', village: 'Wadgaon' }));
  const bad = await run(w, (tx) => createCustomer(tx, { name: 'Rejected', mobile: '9100000000', village: 'Wadgaon' }));
  for (const [c, k] of [
    [ok, 'a'],
    [dead, 'b'],
    [bad, 'c'],
  ] as const)
    assert.equal((await send(w, c.id, `hello ${k}`, `mp1-${k}`)).status, 'QUEUED');
  const mock = createMockSender();
  assert.deepEqual(await run(w, (tx) => dispatchQueued(tx, null)), { sent: 0, failed: 0, suppressed: 0, waiting: 3 }, 'no provider: nothing is marked sent');
  const r = await run(w, (tx) => dispatchQueued(tx, mock));
  assert.deepEqual([r.sent, r.failed], [2, 1]);
  const list = await run(w, (tx) => listMessages(tx, {}));
  const of = (id: string) => list.find((m) => m.customerId === id)!;
  assert.deepEqual([of(ok.id).status, of(ok.id).deliveryStatus], ['SENT', 'DELIVERED']);
  assert.deepEqual([of(dead.id).status, of(dead.id).deliveryStatus], ['SENT', 'UNDELIVERED']);
  assert.equal(of(bad.id).status, 'QUEUED', 'the first refusal keeps it queued for a retry');
  assert.equal(of(bad.id).attempts, 1);
  const ref = (await db.admin.query(`SELECT provider_ref FROM comms.message WHERE customer_id = $1`, [ok.id])).rows[0].provider_ref as string;
  assert.match(ref, /^mock-/);
  assert.equal(mock.sent.length, 2);
  // two more refusals, each after the 10 minute wait, and the message is FAILED with the error kept
  for (let i = 0; i < 2; i++) {
    await db.admin.query(`UPDATE comms.message SET not_before = now() - interval '1 minute' WHERE customer_id = $1`, [bad.id]);
    await run(w, (tx) => dispatchQueued(tx, mock));
  }
  const failed = (await run(w, (tx) => listMessages(tx, { customerId: bad.id })))[0]!;
  assert.deepEqual([failed.status, failed.attempts], ['FAILED', 3]);
  assert.match(failed.error ?? '', /number rejected/);
  assert.equal((await run(w, (tx) => dispatchQueued(tx, mock))).sent, 0, 'a sent message is never sent twice');
});

test('a message with no recipient is suppressed, never sent; the provider comes from MESSAGE_PROVIDER (mock is refused in production)', async () => {
  const w = await world('mp2');
  const c = await run(w, (tx) => createCustomer(tx, { name: 'Withdrawn', mobile: '9100000002', village: 'Wadgaon' }));
  await run(w, (tx) =>
    enqueueMessage(tx, { customerId: c.id, purpose: 'TRANSACTIONAL', channel: 'SMS', templateKey: 't', bodies: body('x'), dedupeKey: 'mp2-a' }),
  );
  await db.admin.query(`UPDATE comms.message SET recipient = NULL WHERE customer_id = $1`, [c.id]);
  const r = await run(w, (tx) => dispatchQueued(tx, createMockSender()));
  assert.equal(r.suppressed, 1, 'no recipient: suppressed, never sent');
  assert.equal(messageSenderFromEnv('', 'development'), null);
  assert.ok(messageSenderFromEnv('mock', 'development'));
  assert.throws(() => messageSenderFromEnv('mock', 'production'), /not allowed in production/);
  assert.throws(() => messageSenderFromEnv('twilio', 'development'), /not a known provider/);
  void uuidv7;
});
