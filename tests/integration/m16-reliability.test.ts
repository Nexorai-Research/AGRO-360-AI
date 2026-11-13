import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant, writeOutbox } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { createCustomer, getCustomer, anonymizeCustomer } from '#customer';
import { customerOutstanding } from '#credit';
import {
  authenticateKey,
  backupTables,
  cancelExercise,
  closeFinding,
  completeExercise,
  createApiKey,
  createSubscription,
  decideDeletion,
  deriveSecret,
  deliverDue,
  executeDeletion,
  fanOut,
  getRateSetting,
  healthView,
  idempotencyStats,
  listApiKeys,
  listBackups,
  listDeliveries,
  listFindings,
  listJobs,
  listPolicies,
  listRuns,
  listVerifications,
  openBackup,
  planExercise,
  purgeExpired,
  putRateSetting,
  readBackup,
  readCounts,
  replayDelivery,
  requestDeletion,
  restoreInto,
  revokeApiKey,
  rotateSecret,
  runBackup,
  runIntegrityChecks,
  runTenantJob,
  sendTest,
  setJobSetting,
  setPolicy,
  setSloTarget,
  setSubscriptionStatus,
  takeSamples,
  updateSubscription,
  usageReport,
  recordUsage,
  verifyBackup,
  verifySignature,
  backupKeyFor,
} from '#integration';
import type { BackupStore, HttpSender } from '#integration';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M16 reliability foundation on real PostgreSQL: the job runner, API keys, webhooks, health, integrity checks, backups with a real restore, retention and deletion.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const SECRET = 'integration-secret-0123456789abcdef0123456789';

function memoryStore(): BackupStore & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    put: async (t, id, b) => {
      files.set(`${t}/${id}`, b);
      return `${t}/${id}`;
    },
    get: async (l) => files.get(l) ?? null,
    delete: async (l) => void files.delete(l),
  };
}
interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}
function fakeSender(answers: (number | Error)[] | ((n: number) => number | Error)): HttpSender & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async post(req) {
      const a = typeof answers === 'function' ? answers(calls.length) : (answers[Math.min(calls.length, answers.length - 1)] as number | Error);
      calls.push({ url: req.url, headers: req.headers, body: req.body });
      if (a instanceof Error) throw a;
      return { status: a };
    },
  };
}
const hooks = (sender: HttpSender | null) => ({ secret: SECRET, allowInsecure: true, sender });

// ---- jobs ---------------------------------------------------------------------------------------------------------------------------------------------------------
test('jobs: a run is recorded; a failure is recorded and returned, never thrown; a quiet idle run leaves no row', async () => {
  const w = await seedWorld(db, { code: 'job1' });
  const ok = await runTenantJob(db.app, w.tenantId, 'health.sample', 'MANUAL', async () => ({ done: 1 }));
  assert.equal(ok.status, 'OK');
  const bad = await runTenantJob(db.app, w.tenantId, 'integrity.check', 'MANUAL', async () => {
    throw new Error('boom');
  });
  assert.equal(bad.status, 'FAILED');
  assert.equal(bad.error, 'boom');
  const quiet = await runTenantJob(db.app, w.tenantId, 'webhooks.fanout', 'SCHEDULE', async () => ({ idle: true }));
  assert.equal(quiet.status, 'OK');
  const busy = await runTenantJob(db.app, w.tenantId, 'webhooks.deliver', 'SCHEDULE', async () => ({ idle: false, sent: 2 }));
  assert.equal(busy.status, 'OK');
  const runs = await run(w.ctx, (tx) => listRuns(tx, {}));
  assert.deepEqual(runs.map((r) => `${r.jobKey}:${r.status}`).sort(), ['health.sample:OK', 'integrity.check:FAILED', 'webhooks.deliver:OK']);
  assert.equal(runs.find((r) => r.jobKey === 'integrity.check')!.error, 'boom');
  await assert.rejects(
    runTenantJob(db.app, w.tenantId, 'no.such.job', 'MANUAL', async () => 1),
    (e: unknown) => e instanceof DomainError && e.code === 'NOT_FOUND',
  );
});

test('jobs: a suspended franchise runs nothing, not even by hand, and the skip is written down (CR-022)', async () => {
  const w = await seedWorld(db, { code: 'job2' });
  let ran = 0;
  const work = async () => void ran++;
  assert.equal((await runTenantJob(db.app, w.tenantId, 'health.sample', 'SCHEDULE', work)).status, 'OK');
  await db.admin.query(`UPDATE platform.tenant SET status = 'SUSPENDED', status_reason = 'unpaid subscription for testing' WHERE id = $1`, [w.tenantId]);
  const s = await runTenantJob(db.app, w.tenantId, 'health.sample', 'SCHEDULE', work);
  const m = await runTenantJob(db.app, w.tenantId, 'health.sample', 'MANUAL', work);
  assert.deepEqual([s.status, s.skipReason, m.status, m.skipReason], ['SKIPPED', 'FRANCHISE_NOT_ACTIVE', 'SKIPPED', 'FRANCHISE_NOT_ACTIVE']);
  assert.equal(ran, 1, 'the work did not run while suspended');
  const skipped = (await run(w.ctx, (tx) => listRuns(tx, { status: 'SKIPPED' }))).map((r) => r.skipReason);
  assert.deepEqual(skipped, ['FRANCHISE_NOT_ACTIVE', 'FRANCHISE_NOT_ACTIVE']);
  await db.admin.query(`UPDATE platform.tenant SET status = 'ACTIVE' WHERE id = $1`, [w.tenantId]);
  assert.equal((await runTenantJob(db.app, w.tenantId, 'health.sample', 'MANUAL', work)).status, 'OK');
});

test('jobs: not due is silent, disabled is recorded, a franchise can set its own interval, a running job is not started twice', async () => {
  const w = await seedWorld(db, { code: 'job3' });
  assert.equal((await runTenantJob(db.app, w.tenantId, 'backup.run', 'SCHEDULE', async () => 1)).status, 'OK');
  const again = await runTenantJob(db.app, w.tenantId, 'backup.run', 'SCHEDULE', async () => 1);
  assert.deepEqual([again.status, again.skipReason], ['SKIPPED', 'NOT_DUE']);
  assert.equal((await run(w.ctx, (tx) => listRuns(tx, { jobKey: 'backup.run' }))).length, 1, 'a not-due skip leaves no row');
  await refused(
    run(w.ctx, (tx) => setJobSetting(tx, 'backup.run', { intervalMinutes: 2 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setJobSetting(tx, 'nope', {})),
    'NOT_FOUND',
  );
  await run(w.ctx, (tx) => setJobSetting(tx, 'backup.run', { enabled: false }));
  const off = await runTenantJob(db.app, w.tenantId, 'backup.run', 'SCHEDULE', async () => 1);
  assert.deepEqual([off.status, off.skipReason], ['SKIPPED', 'JOB_DISABLED']);
  assert.equal((await runTenantJob(db.app, w.tenantId, 'backup.run', 'MANUAL', async () => 1)).status, 'OK', 'by hand it still runs');
  const jobs = await run(w.ctx, (tx) => listJobs(tx));
  assert.equal(jobs.find((j) => j.key === 'backup.run')!.enabled, false);
  assert.equal(jobs.find((j) => j.key === 'backup.run')!.lastRun!.status, 'OK');
  // a run that has started and not finished blocks a second one
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const first = runTenantJob(db.app, w.tenantId, 'health.sample', 'MANUAL', () => hold);
  await new Promise((r) => setTimeout(r, 150));
  const second = await runTenantJob(db.app, w.tenantId, 'health.sample', 'MANUAL', async () => 1);
  assert.deepEqual([second.status, second.skipReason], ['SKIPPED', 'ALREADY_RUNNING']);
  release();
  assert.equal((await first).status, 'OK');
});

test('jobs: one franchise cannot see or change another franchise runs and settings', async () => {
  const a = await seedWorld(db, { code: 'job4a' });
  const b = await seedWorld(db, { code: 'job4b' });
  await runTenantJob(db.app, a.tenantId, 'health.sample', 'MANUAL', async () => 1);
  await run(a.ctx, (tx) => setJobSetting(tx, 'retention.purge', { enabled: false }));
  assert.equal((await run(b.ctx, (tx) => listRuns(tx, {}))).length, 0);
  assert.equal((await run(b.ctx, (tx) => listJobs(tx))).find((j) => j.key === 'retention.purge')!.enabled, true);
});

// ---- API keys -----------------------------------------------------------------------------------------------------------------------------------------------------
test('api keys: the key is shown once, works for its scopes, and is refused when wrong, revoked, expired or short of scope', async () => {
  const w = await seedWorld(db, { code: 'key1' });
  await refused(
    run(w.ctx, (tx) => createApiKey(tx, { name: 'x', scopes: ['stock.read'] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createApiKey(tx, { name: 'Tally sync', scopes: [] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createApiKey(tx, { name: 'Tally sync', scopes: ['everything'] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createApiKey(tx, { name: 'Tally sync', scopes: ['stock.read'], expiresAt: '2020-01-01' })),
    'VALIDATION_FAILED',
  );
  const k = await run(w.ctx, (tx) => createApiKey(tx, { name: 'Tally sync', scopes: ['stock.read', 'sales.read'], perMinute: 7 }));
  assert.match(k.key, /^agk_/);
  const listed = await run(w.ctx, (tx) => listApiKeys(tx));
  assert.equal(listed.length, 1);
  assert.ok(!JSON.stringify(listed).includes(k.key), 'the list never shows the key');
  const hash = (await db.admin.query(`SELECT key_hash FROM integration.api_key WHERE id = $1`, [k.id])).rows[0].key_hash as string;
  assert.ok(!hash.includes(k.key.slice(-10)) && hash.length === 64, 'only a hash is stored');

  const ctx = await authenticateKey(db.app, k.key, 'stock.read');
  assert.deepEqual([ctx.tenantId, ctx.keyId, ctx.perMinute], [w.tenantId, k.id, 7]);
  await refused(authenticateKey(db.app, k.key, 'catalogue.read'), 'SCOPE_MISSING');
  await refused(authenticateKey(db.app, undefined, 'stock.read'), 'KEY_INVALID');
  await refused(authenticateKey(db.app, 'garbage', 'stock.read'), 'KEY_INVALID');
  await refused(authenticateKey(db.app, `${k.key.slice(0, -1)}${k.key.endsWith('a') ? 'b' : 'a'}`, 'stock.read'), 'KEY_INVALID');
  // the same prefix under another franchise id finds nothing: a key only opens the franchise it names
  const other = await seedWorld(db, { code: 'key1b' });
  const forged = k.key.replace(w.tenantId.replace(/-/g, ''), other.tenantId.replace(/-/g, ''));
  await refused(authenticateKey(db.app, forged, 'stock.read'), 'KEY_INVALID');
  await refused(authenticateKey(db.app, k.key.replace(w.tenantId.replace(/-/g, ''), uuidv7().replace(/-/g, '')), 'stock.read'), 'KEY_INVALID');

  await run(w.ctx, (tx) => revokeApiKey(tx, k.id));
  await refused(authenticateKey(db.app, k.key, 'stock.read'), 'KEY_INVALID');
  assert.equal((await run(w.ctx, (tx) => revokeApiKey(tx, k.id))).status, 'REVOKED', 'revoking twice is the same answer');
  await refused(
    run(w.ctx, (tx) => revokeApiKey(tx, uuidv7())),
    'NOT_FOUND',
  );
  const exp = await run(w.ctx, (tx) =>
    createApiKey(tx, { name: 'Short lived', scopes: ['stock.read'], expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  );
  await authenticateKey(db.app, exp.key, 'stock.read');
  await refused(authenticateKey(db.app, exp.key, 'stock.read', new Date(Date.now() + 120_000)), 'KEY_INVALID');
  assert.equal((await run(other.ctx, (tx) => listApiKeys(tx))).length, 0, 'another franchise sees none');
});

test('api keys: calls are counted per hour (served, refused for rate, rejected) and the rate settings are versioned', async () => {
  const w = await seedWorld(db, { code: 'key2' });
  const k = await run(w.ctx, (tx) => createApiKey(tx, { name: 'Counter', scopes: ['stock.read'] }));
  for (const o of ['served', 'served', 'throttled', 'rejected'] as const) await recordUsage(db.app, w.tenantId, k.id, o);
  await refused(authenticateKey(db.app, k.key.replace(/.$/, k.key.endsWith('x') ? 'y' : 'x'), 'stock.read'), 'KEY_INVALID'); // a well-formed wrong key counts as rejected
  const u = await run(w.ctx, (tx) => usageReport(tx, 2));
  assert.deepEqual(u.totals, { served: 2, throttled: 1, rejected: 2 });
  assert.ok(u.rows.some((r) => r.keyId === k.id && r.served === 2));
  assert.ok(u.rows.some((r) => r.keyId === null && r.rejected === 1));

  const d = await run(w.ctx, (tx) => getRateSetting(tx));
  assert.deepEqual([d.apiPerMinute, d.webhookPerMinute, d.isDefault, d.version], [120, 60, true, 1]);
  const s = await run(w.ctx, (tx) => putRateSetting(tx, { apiPerMinute: 500 }, 1));
  assert.deepEqual([s.apiPerMinute, s.webhookPerMinute, s.version, s.isDefault], [500, 60, 2, false]);
  await refused(
    run(w.ctx, (tx) => putRateSetting(tx, { apiPerMinute: 600 }, 1)),
    'STALE_VERSION',
  );
  await refused(
    run(w.ctx, (tx) => putRateSetting(tx, { apiPerMinute: 5 }, 2)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => putRateSetting(tx, { webhookPerMinute: 5000 }, 2)),
    'VALIDATION_FAILED',
  );
  const k2 = await run(w.ctx, (tx) => createApiKey(tx, { name: 'Default rate', scopes: ['stock.read'] }));
  assert.equal((await authenticateKey(db.app, k2.key, 'stock.read')).perMinute, 500, 'a key without its own limit uses the franchise limit');
});

// ---- webhooks -----------------------------------------------------------------------------------------------------------------------------------------------------
const emit = (tx: Tx, type: string, payload: Record<string, unknown>) =>
  writeOutbox(tx, { aggregateType: type.split('.')[0]!, aggregateId: uuidv7(), eventType: type, payload });

test('webhooks: needs a server secret; refuses addresses inside the network and bad event names; the signing secret is returned once', async () => {
  const w = await seedWorld(db, { code: 'wh1' });
  await refused(
    run(w.ctx, (tx) =>
      createSubscription(tx, { name: 'ERP', url: 'https://erp.example.com/h', eventTypes: ['sales.*'] }, { secret: null, allowInsecure: false, sender: null }),
    ),
    'INTEGRATION_NOT_CONFIGURED',
  );
  const prod = { secret: SECRET, allowInsecure: false, sender: null };
  await refused(
    run(w.ctx, (tx) => createSubscription(tx, { name: 'ERP', url: 'http://erp.example.com/h', eventTypes: ['sales.*'] }, prod)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createSubscription(tx, { name: 'ERP', url: 'https://169.254.169.254/x', eventTypes: ['sales.*'] }, prod)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createSubscription(tx, { name: 'ERP', url: 'https://erp.example.com/h', eventTypes: [] }, prod)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createSubscription(tx, { name: 'ERP', url: 'https://erp.example.com/h', eventTypes: ['sales..x'] }, prod)),
    'VALIDATION_FAILED',
  );
  const s = await run(w.ctx, (tx) => createSubscription(tx, { name: 'ERP', url: 'https://erp.example.com/h', eventTypes: ['sales.*'] }, prod));
  assert.equal(s.signingSecret, deriveSecret(SECRET, s.id, 1));
  const stored = JSON.stringify((await db.admin.query(`SELECT * FROM integration.webhook_subscription WHERE id = $1`, [s.id])).rows[0]!);
  assert.ok(!stored.includes(s.signingSecret), 'the secret is not stored');
  const rot = await run(w.ctx, (tx) => rotateSecret(tx, s.id, prod));
  assert.equal(rot.secretVersion, 2);
  assert.notEqual(rot.signingSecret, s.signingSecret);
  assert.equal(rot.signingSecret, deriveSecret(SECRET, s.id, 2));
});

test('webhooks: events fan out once per subscription, are redacted, and only matching subscriptions get them', async () => {
  const w = await seedWorld(db, { code: 'wh2' });
  const d = hooks(fakeSender([200]));
  const sales = await run(w.ctx, (tx) => createSubscription(tx, { name: 'Sales', url: 'https://a.example.com/h', eventTypes: ['sales.*'] }, d));
  const all = await run(w.ctx, (tx) => createSubscription(tx, { name: 'All', url: 'https://b.example.com/h', eventTypes: ['*'] }, d));
  const paused = await run(w.ctx, (tx) => createSubscription(tx, { name: 'Paused', url: 'https://c.example.com/h', eventTypes: ['*'] }, d));
  await run(w.ctx, (tx) => setSubscriptionStatus(tx, paused.id, 'PAUSED'));
  await run(w.ctx, async (tx) => {
    await emit(tx, 'sales.invoice.finalized', { number: 'INV-1', total: '100.00', customer: { name: 'Ravi', mobile: '9876543210' } });
    await emit(tx, 'inventory.stock.low', { sku: 'FERT-1' });
  });
  const f = await run(w.ctx, (tx) => fanOut(tx));
  assert.deepEqual(f, { events: 2, deliveries: 3 }, 'sales -> 2 subscriptions, stock -> 1; the paused one gets none');
  assert.deepEqual(await run(w.ctx, (tx) => fanOut(tx)), { events: 0, deliveries: 0 }, 'a second pass finds nothing new');
  const all3 = await run(w.ctx, (tx) => listDeliveries(tx, {}));
  assert.equal(all3.length, 3);
  assert.equal((await run(w.ctx, (tx) => listDeliveries(tx, { subscriptionId: sales.id }))).length, 1);
  assert.equal((await run(w.ctx, (tx) => listDeliveries(tx, { subscriptionId: all.id }))).length, 2);
  const body = (await db.admin.query(`SELECT payload FROM integration.webhook_delivery WHERE event_type = 'sales.invoice.finalized' LIMIT 1`)).rows[0].payload;
  assert.equal(body.type, 'sales.invoice.finalized');
  assert.equal(body.data.number, 'INV-1');
  assert.equal(body.data.customer.name, 'Ravi');
  assert.equal(body.data.customer.mobile, undefined, 'the mobile number never leaves');
  await refused(
    run(w.ctx, (tx) => listDeliveries(tx, { status: 'WEIRD' })),
    'VALIDATION_FAILED',
  );
});

test('webhooks: a delivery is signed so the receiver can verify it; a 2xx completes it', async () => {
  const w = await seedWorld(db, { code: 'wh3' });
  const sender = fakeSender([204]);
  const d = hooks(sender);
  const s = await run(w.ctx, (tx) => createSubscription(tx, { name: 'ERP', url: 'https://erp.example.com/h', eventTypes: ['sales.*'] }, d));
  await run(w.ctx, (tx) => emit(tx, 'sales.invoice.finalized', { number: 'INV-9' }));
  await run(w.ctx, (tx) => fanOut(tx));
  const r = await run(w.ctx, (tx) => deliverDue(tx, d));
  assert.deepEqual([r.attempted, r.delivered, r.failed, r.dead], [1, 1, 0, 0]);
  const c = sender.calls[0]!;
  assert.equal(c.url, 'https://erp.example.com/h');
  const ts = Number(c.headers['x-agro360-timestamp']);
  assert.ok(verifySignature(s.signingSecret, ts, c.body, c.headers['x-agro360-signature']!, ts + 5), 'the receiver can verify with the secret it was given');
  assert.ok(
    !verifySignature(deriveSecret(SECRET, s.id, 2), ts, c.body, c.headers['x-agro360-signature']!, ts + 5),
    'a rotated secret no longer verifies old deliveries',
  );
  assert.equal(c.headers['x-agro360-event'], 'sales.invoice.finalized');
  assert.equal(JSON.parse(c.body).id, c.headers['x-agro360-event-id'], 'the receiver dedupes on this id');
  const del = (await run(w.ctx, (tx) => listDeliveries(tx, {})))[0]!;
  assert.deepEqual([del.status, del.attempts, del.lastStatus], ['DELIVERED', 1, 204]);
  assert.deepEqual(await run(w.ctx, (tx) => deliverDue(tx, d)), { attempted: 0, delivered: 0, failed: 0, dead: 0, deferredByRate: 0 });
});

test('webhooks: failures back off, give up after six attempts into DEAD, and a replay sends the same event again', async () => {
  const w = await seedWorld(db, { code: 'wh4' });
  const sender = fakeSender((n) => (n < 5 ? (n % 2 ? 503 : new Error('connect ETIMEDOUT')) : 200));
  const d = hooks(sender);
  const s = await run(w.ctx, (tx) => createSubscription(tx, { name: 'Flaky', url: 'https://erp.example.com/h', eventTypes: ['*'] }, d));
  await run(w.ctx, (tx) => emit(tx, 'sales.invoice.finalized', { number: 'INV-2' }));
  await run(w.ctx, (tx) => fanOut(tx));
  const t0 = new Date();
  const jitter = () => 0;
  const delays = [30, 120, 600, 3600, 21600];
  let now = t0;
  for (let i = 0; i < 5; i++) {
    const r = await run(w.ctx, (tx) => deliverDue(tx, d, now, jitter));
    assert.deepEqual([r.attempted, r.failed], [1, 1], `attempt ${i + 1}`);
    const row = (await run(w.ctx, (tx) => listDeliveries(tx, {})))[0]!;
    assert.equal(row.status, 'PENDING');
    assert.equal(new Date(row.nextAttemptAt!).getTime() - now.getTime(), delays[i]! * 1000, `wait after failure ${i + 1}`);
    // not yet due: nothing is sent
    assert.equal((await run(w.ctx, (tx) => deliverDue(tx, d, new Date(now.getTime() + 1000), jitter))).attempted, 0);
    now = new Date(row.nextAttemptAt!);
  }
  const last = await run(w.ctx, (tx) => deliverDue(tx, d, now, jitter));
  assert.deepEqual([last.attempted, last.delivered, last.dead], [1, 1, 0], 'the sixth try succeeds in this script');
  // a second delivery that never succeeds ends DEAD
  const dead = hooks(fakeSender([500]));
  await run(w.ctx, (tx) => emit(tx, 'sales.invoice.finalized', { number: 'INV-3' }));
  await run(w.ctx, (tx) => fanOut(tx));
  let t = new Date(now.getTime() + 1000);
  let outcome = { failed: 0, dead: 0 };
  for (let i = 0; i < 6; i++) {
    outcome = await run(w.ctx, (tx) => deliverDue(tx, dead, t, jitter));
    const pending = (await run(w.ctx, (tx) => listDeliveries(tx, { status: 'PENDING' })))[0];
    if (!pending) break;
    t = new Date(new Date(pending.nextAttemptAt!).getTime());
  }
  assert.equal(outcome.dead, 1);
  const deadRow = (await run(w.ctx, (tx) => listDeliveries(tx, { status: 'DEAD' })))[0]!;
  assert.equal(deadRow.attempts, 6);
  assert.match(deadRow.lastError!, /500/);
  const deliveredId = (await run(w.ctx, (x) => listDeliveries(x, { status: 'DELIVERED' })))[0]!.id;
  await refused(
    run(w.ctx, (tx) => replayDelivery(tx, deliveredId)),
    'INVALID_TRANSITION',
  );
  const replayed = await run(w.ctx, (tx) => replayDelivery(tx, deadRow.id));
  assert.deepEqual([replayed.status, replayed.attempts], ['PENDING', 0]);
  const ok = fakeSender([200]);
  const r = await run(w.ctx, (tx) => deliverDue(tx, hooks(ok), new Date(t.getTime() + 5000)));
  assert.equal(r.delivered, 1);
  assert.equal(JSON.parse(ok.calls[0]!.body).id, deadRow.eventId, 'same event id on a replay');
  await refused(
    run(w.ctx, (tx) => replayDelivery(tx, uuidv7())),
    'NOT_FOUND',
  );
  void s;
});

test('webhooks: a dead receiver is switched off after 20 failures in a row; the rate limit holds deliveries back; a test event reports the answer', async () => {
  const w = await seedWorld(db, { code: 'wh5' });
  const bad = hooks(fakeSender([500]));
  const s = await run(w.ctx, (tx) => createSubscription(tx, { name: 'Dead end', url: 'https://erp.example.com/h', eventTypes: ['*'] }, bad));
  await run(w.ctx, async (tx) => {
    for (let i = 0; i < 25; i++) await emit(tx, 'sales.invoice.finalized', { n: i });
  });
  await run(w.ctx, (tx) => fanOut(tx));
  await run(w.ctx, (tx) => putRateSetting(tx, { webhookPerMinute: 1000 }, 1));
  const r = await run(w.ctx, (tx) => deliverDue(tx, bad));
  assert.equal(r.attempted, 25, 'the batch is capped at 50');
  const sub = await run(
    w.ctx,
    async (tx) => (await tx.query(`SELECT status, disabled_reason, failure_streak FROM integration.webhook_subscription WHERE id = $1`, [s.id])).rows[0]!,
  );
  assert.equal(sub.status, 'DISABLED');
  assert.match(sub.disabled_reason, /20 deliveries in a row failed/);
  // rate limit
  const w2 = await seedWorld(db, { code: 'wh5b' });
  const ok = hooks(fakeSender([200]));
  await run(w2.ctx, (tx) => createSubscription(tx, { name: 'Slow', url: 'https://erp.example.com/h', eventTypes: ['*'] }, ok));
  await run(w2.ctx, (tx) => putRateSetting(tx, { webhookPerMinute: 2 }, 1));
  await run(w2.ctx, async (tx) => {
    for (let i = 0; i < 5; i++) await emit(tx, 'sales.invoice.finalized', { n: i });
  });
  await run(w2.ctx, (tx) => fanOut(tx));
  const first = await run(w2.ctx, (tx) => deliverDue(tx, ok));
  assert.deepEqual([first.attempted, first.deferredByRate], [2, 3]);
  const second = await run(w2.ctx, (tx) => deliverDue(tx, ok));
  assert.deepEqual([second.attempted, second.deferredByRate], [0, 3], 'the minute is used up');
  const later = await run(w2.ctx, (tx) => deliverDue(tx, ok, new Date(Date.now() + 61_000)));
  assert.equal(later.attempted, 2);
  // the test event
  const s2 = await run(w2.ctx, (tx) => createSubscription(tx, { name: 'Probe', url: 'https://erp.example.com/h', eventTypes: ['*'] }, hooks(null)));
  assert.deepEqual(await run(w2.ctx, (tx) => sendTest(tx, s2.id, hooks(fakeSender([200])))), { delivered: true, status: 200, error: null });
  assert.deepEqual(await run(w2.ctx, (tx) => sendTest(tx, s2.id, hooks(fakeSender([404])))), { delivered: false, status: 404, error: 'receiver answered 404' });
  const e = await run(w2.ctx, (tx) => sendTest(tx, s2.id, hooks(fakeSender([new Error('getaddrinfo ENOTFOUND')]))));
  assert.deepEqual([e.delivered, e.status], [false, null]);
  await refused(
    run(w2.ctx, (tx) => updateSubscription(tx, s2.id, { name: 'Renamed' }, 9, ok)),
    'STALE_VERSION',
  );
  const upd = await run(w2.ctx, (tx) => updateSubscription(tx, s2.id, { name: 'Renamed', eventTypes: ['sales.*'] }, 1, ok));
  assert.deepEqual([upd.name, upd.version, upd.eventTypes], ['Renamed', 2, ['sales.*']]);
});

test('webhooks: another franchise sees none of the subscriptions, events or deliveries', async () => {
  const a = await seedWorld(db, { code: 'wh6a' });
  const b = await seedWorld(db, { code: 'wh6b' });
  const d = hooks(fakeSender([200]));
  const s = await run(a.ctx, (tx) => createSubscription(tx, { name: 'A only', url: 'https://erp.example.com/h', eventTypes: ['*'] }, d));
  await run(a.ctx, (tx) => emit(tx, 'sales.invoice.finalized', { x: 1 }));
  await run(b.ctx, (tx) => emit(tx, 'sales.invoice.finalized', { x: 2 }));
  assert.deepEqual(await run(b.ctx, (tx) => fanOut(tx)), { events: 1, deliveries: 0 }, 'B has an event but no subscription');
  assert.deepEqual(await run(a.ctx, (tx) => fanOut(tx)), { events: 1, deliveries: 1 });
  assert.equal((await run(b.ctx, (tx) => listDeliveries(tx, {}))).length, 0);
  await refused(
    run(b.ctx, (tx) => rotateSecret(tx, s.id, d)),
    'NOT_FOUND',
  );
  await refused(
    run(b.ctx, (tx) => setSubscriptionStatus(tx, s.id, 'PAUSED')),
    'NOT_FOUND',
  );
});

// ---- health and SLOs ----------------------------------------------------------------------------------------------------------------------------------------------
test('health: a pass records one sample per service; the SLO states follow the samples; targets are set per service', async () => {
  const w = await seedWorld(db, { code: 'hl1' });
  const empty = await run(w.ctx, (tx) => healthView(tx));
  assert.equal(empty.overall, 'NO_DATA');
  assert.ok(empty.services.every((s) => s.state === 'NO_DATA' && s.availability === null && s.isDefaultTarget));
  const p = await run(w.ctx, (tx) => takeSamples(tx));
  assert.deepEqual(
    p.map((x) => x.service),
    ['database', 'outbox', 'jobs', 'webhooks'],
    'backups are sampled only once a backup exists',
  );
  assert.ok(p.every((x) => x.ok));
  const h = await run(w.ctx, (tx) => healthView(tx));
  assert.equal(h.overall, 'HEALTHY');
  assert.equal(h.services.find((s) => s.service === 'database')!.availability, 100);
  assert.equal(h.services.find((s) => s.service === 'backups')!.state, 'NO_DATA');
  // a stuck outbox event makes the outbox sample fail
  await db.admin.query(
    `INSERT INTO shared.outbox_message (tenant_id, id, aggregate_type, aggregate_id, event_type, ordering_key, payload, created_at) VALUES ($1, $2, 'x', $3, 'x.y', 'k', '{}', now() - interval '2 hours')`,
    [w.tenantId, uuidv7(), uuidv7()],
  );
  await run(w.ctx, (tx) => takeSamples(tx));
  const h2 = await run(w.ctx, (tx) => healthView(tx));
  assert.equal(h2.overall, 'DEGRADED');
  const ob = h2.services.find((s) => s.service === 'outbox')!;
  assert.deepEqual([ob.samples, ob.good, ob.availability, ob.state, ob.latest!.ok], [2, 1, 50, 'BREACHED', false]);
  const t = await run(w.ctx, (tx) => setSloTarget(tx, 'outbox', { objective: 40.5 }).catch((e: unknown) => e));
  assert.ok(t instanceof DomainError);
  const set = await run(w.ctx, (tx) => setSloTarget(tx, 'outbox', { objective: 50, windowDays: 7 }));
  const ob2 = set.find((s) => s.service === 'outbox')!;
  assert.deepEqual([ob2.objective, ob2.windowDays, ob2.isDefaultTarget, ob2.state], [50, 7, false, 'AT_RISK']);
  await refused(
    run(w.ctx, (tx) => setSloTarget(tx, 'weather', { objective: 99 })),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => setSloTarget(tx, 'jobs', { objective: 101 })),
    'VALIDATION_FAILED',
  );
  // job failures and dead webhooks degrade their own services
  for (let i = 0; i < 3; i++) await runTenantJob(db.app, w.tenantId, 'integrity.check', 'MANUAL', async () => Promise.reject(new Error('x')));
  const jobs = (await run(w.ctx, (tx) => takeSamples(tx))).find((x) => x.service === 'jobs')!;
  assert.equal(jobs.ok, false);
});

// ---- integrity ----------------------------------------------------------------------------------------------------------------------------------------------------
test('integrity: a healthy franchise has no findings; corruption is found, tracked once, and closes itself when fixed', async () => {
  const w = await seedWorld(db, { code: 'int1' });
  const clean = await run(w.ctx, (tx) => runIntegrityChecks(tx, 'MANUAL'));
  assert.deepEqual([clean.checksRun, clean.findings, clean.failedChecks], [5, 0, []]);

  // corrupt the books the way a bug or a manual edit would: bypass the triggers that normally prevent it
  const jid = uuidv7();
  const acct = (await db.admin.query(`SELECT id FROM finance.account WHERE tenant_id = $1 ORDER BY code LIMIT 2`, [w.tenantId])).rows as { id: string }[];
  const c = await db.admin.connect();
  try {
    await c.query('SET session_replication_role = replica');
    await c.query(
      `INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose) VALUES ($1, $2, '2026-05-01', $3, 'test', $4, 'corruption')`,
      [w.tenantId, jid, w.periodId, uuidv7()],
    );
    await c.query(
      `INSERT INTO finance.journal_line (tenant_id, id, journal_id, account_id, debit, credit) VALUES ($1, $2, $3, $4, 100, 0), ($1, $5, $3, $6, 0, 60)`,
      [w.tenantId, uuidv7(), jid, acct[0]!.id, uuidv7(), acct[1]!.id],
    );
    await c.query(`UPDATE inventory.stock_balance SET on_hand = on_hand + 3 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, w.batchOld]);
  } finally {
    await c.query('SET session_replication_role = DEFAULT');
    c.release();
  }
  const r1 = await run(w.ctx, (tx) => runIntegrityChecks(tx, 'MANUAL'));
  assert.equal(r1.findings, 2);
  const open = await run(w.ctx, (tx) => listFindings(tx, { status: 'OPEN' }));
  assert.deepEqual(open.map((f) => f.checkKey).sort(), ['finance.journal_balanced', 'inventory.balance_matches_movements']);
  assert.ok(open.every((f) => f.severity === 'CRITICAL'));
  assert.deepEqual(open.find((f) => f.checkKey === 'finance.journal_balanced')!.detail, { debit: '100.0000', credit: '60.0000' });
  assert.deepEqual(open.find((f) => f.checkKey === 'inventory.balance_matches_movements')!.detail, { onHand: '8.000000', movements: '5.000000' });
  // running again does not duplicate: one open finding per check and subject
  await run(w.ctx, (tx) => runIntegrityChecks(tx, 'SCHEDULE'));
  assert.equal((await run(w.ctx, (tx) => listFindings(tx, { status: 'OPEN' }))).length, 2);
  const stock = open.find((f) => f.checkKey.startsWith('inventory'))!;
  const ack = await run(w.ctx, (tx) => closeFinding(tx, stock.id, 'ACKNOWLEDGED', { note: 'recount booked for Monday' }));
  assert.deepEqual([ack.status, ack.note], ['ACKNOWLEDGED', 'recount booked for Monday']);
  await refused(
    run(w.ctx, (tx) => closeFinding(tx, stock.id, 'RESOLVED', {})),
    'VALIDATION_FAILED',
  );
  // fix the stock: that finding closes by itself; the journal stays until someone deals with it
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = on_hand - 3 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, w.batchOld]);
  const r3 = await run(w.ctx, (tx) => runIntegrityChecks(tx, 'MANUAL'));
  assert.equal(r3.autoResolved, 1);
  const after = await run(w.ctx, (tx) => listFindings(tx, {}));
  assert.equal(after.find((f) => f.id === stock.id)!.status, 'RESOLVED');
  assert.equal(after.filter((f) => f.status !== 'RESOLVED').length, 1);
  const jf = after.find((f) => f.checkKey === 'finance.journal_balanced')!;
  const res = await run(w.ctx, (tx) => closeFinding(tx, jf.id, 'RESOLVED', { note: 'reversing journal posted' }));
  assert.equal(res.status, 'RESOLVED');
  await refused(
    run(w.ctx, (tx) => closeFinding(tx, jf.id, 'ACKNOWLEDGED', {})),
    'INVALID_TRANSITION',
  );
});

test('integrity: a check that fails does not stop the others and other franchises findings are invisible', async () => {
  const a = await seedWorld(db, { code: 'int2a' });
  const b = await seedWorld(db, { code: 'int2b' });
  const r = await run(a.ctx, (tx) =>
    runIntegrityChecks(tx, 'MANUAL', [
      { key: 'x.broken', title: 'broken', run: async (t) => void (await t.query('SELECT * FROM no_such_table')) as never },
      { key: 'x.finds', title: 'finds', run: async () => [{ subject: 'thing 1', severity: 'WARNING' as const, detail: { a: 1 } }] },
    ]),
  );
  assert.deepEqual([r.checksRun, r.failedChecks, r.findings], [6, ['x.broken'], 1]);
  assert.equal((await run(b.ctx, (tx) => listFindings(tx, {}))).length, 0);
});

// ---- backups ------------------------------------------------------------------------------------------------------------------------------------------------------
test('backup: only the franchise own rows, encrypted; verification passes, notes drift, and fails on a missing, swapped or damaged file', async () => {
  const w = await seedWorld(db, { code: 'bk1' });
  const other = await seedWorld(db, { code: 'bk1b' });
  await run(w.ctx, (tx) => createCustomer(tx, { name: 'Shinde Agro', mobile: '9000000611', village: 'Wadgaon' }));
  await run(other.ctx, (tx) => createCustomer(tx, { name: 'Other Agro', mobile: '9000000612', village: 'Elsewhere' }));
  const store = memoryStore();
  const d = { secret: SECRET, store };
  await refused(runBackup(db.app, w.ctx, 'MANUAL', { secret: null, store }), 'INTEGRATION_NOT_CONFIGURED');
  await refused(runBackup(db.app, w.ctx, 'MANUAL', { secret: SECRET, store: null }), 'INTEGRATION_NOT_CONFIGURED');
  const b = await runBackup(db.app, w.ctx, 'MANUAL', d);
  assert.equal(b.status, 'COMPLETED');
  assert.ok(b.rowCount! > 10 && b.tableCount! > 5);
  assert.equal(b.encrypted, true);
  const file = store.files.get(`${w.tenantId}/${b.id}`)!;
  assert.equal(file.length, b.bytes);
  assert.ok(!file.includes('Shinde Agro'), 'the file is encrypted');
  const plain = openBackup(file, backupKeyFor(SECRET, w.tenantId));
  const got = readCounts(plain);
  assert.equal(got.tenantId, w.tenantId);
  assert.ok(plain.includes('Shinde Agro') && !plain.includes('Other Agro'), 'own rows only');
  assert.ok(!plain.includes(other.tenantId), 'no other franchise id appears');
  assert.equal(got.counts['customer.customer'], 1);
  assert.ok(!('shared.idempotency_record' in got.counts));

  const v = await run(w.ctx, (tx) => verifyBackup(tx, b.id, d));
  assert.equal(v.status, 'PASSED', JSON.stringify(v.checks));
  assert.equal(v.checks.length, 7);
  assert.ok(v.drift.length >= 1, 'the backup job row itself and the audit rows were added after the data was read');
  // a new customer after the backup shows as drift, not as a failure
  await run(w.ctx, (tx) => createCustomer(tx, { name: 'Later Agro', mobile: '9000000613', village: 'Wadgaon' }));
  const v2 = await run(w.ctx, (tx) => verifyBackup(tx, b.id, d));
  assert.equal(v2.status, 'PASSED');
  assert.deepEqual(
    v2.drift.find((x) => x.table === 'customer.customer'),
    { table: 'customer.customer', backup: 1, live: 2 },
  );
  assert.equal((await run(w.ctx, (tx) => listVerifications(tx, b.id))).length, 2);

  // damage: one byte, a missing file, a file from another franchise
  const loc = `${w.tenantId}/${b.id}`;
  const good = store.files.get(loc)!;
  const flipped = Buffer.from(good);
  flipped[flipped.length - 3] = (flipped[flipped.length - 3]! ^ 0xff) & 0xff;
  store.files.set(loc, flipped);
  const bad = await run(w.ctx, (tx) => verifyBackup(tx, b.id, d));
  assert.equal(bad.status, 'FAILED');
  assert.deepEqual(
    bad.checks.filter((c) => !c.ok).map((c) => c.name),
    ['checksum equals the recorded one'],
  );
  store.files.delete(loc);
  assert.deepEqual(
    (await run(w.ctx, (tx) => verifyBackup(tx, b.id, d))).checks.filter((c) => !c.ok).map((c) => c.name),
    ['file present'],
  );
  await refused(
    run(w.ctx, (tx) => readBackup(tx, b.id, d)),
    'BACKUP_CORRUPT',
  );
  store.files.set(loc, good);
  // a backup of another franchise is not even visible
  await refused(
    run(other.ctx, (tx) => verifyBackup(tx, b.id, d)),
    'NOT_FOUND',
  );
  assert.equal((await run(other.ctx, (tx) => listBackups(tx))).length, 0);
  // the verification record is append-only
  await assert.rejects(db.admin.query(`UPDATE integration.restore_verification SET status = 'PASSED'`), /IMMUTABLE_RECORD/);
});

test('backup: a failed backup is recorded as failed; a second backup cannot start while one runs; the nightly sample sees the backup age', async () => {
  const w = await seedWorld(db, { code: 'bk2' });
  const broken: BackupStore = { put: async () => Promise.reject(new Error('disk full')), get: async () => null, delete: async () => undefined };
  await refused(runBackup(db.app, w.ctx, 'MANUAL', { secret: SECRET, store: broken }), 'BACKUP_FAILED');
  const list = await run(w.ctx, (tx) => listBackups(tx));
  assert.deepEqual([list[0]!.status, list[0]!.error], ['FAILED', 'disk full']);
  await db.admin.query(`INSERT INTO integration.backup_job (tenant_id, id, status, trigger) VALUES ($1, $2, 'RUNNING', 'MANUAL')`, [w.tenantId, uuidv7()]);
  await refused(runBackup(db.app, w.ctx, 'MANUAL', { secret: SECRET, store: memoryStore() }), 'INVALID_TRANSITION');
  await db.admin.query(`DELETE FROM integration.backup_job WHERE tenant_id = $1`, [w.tenantId]);
  // a franchise that has backups is sampled; an old one fails its sample
  const store = memoryStore();
  await runBackup(db.app, w.ctx, 'SCHEDULE', { secret: SECRET, store });
  const fresh = (await run(w.ctx, (tx) => takeSamples(tx))).find((x) => x.service === 'backups')!;
  assert.equal(fresh.ok, true);
  await db.admin.query(`UPDATE integration.backup_job SET finished_at = now() - interval '3 days' WHERE tenant_id = $1`, [w.tenantId]);
  const stale = (await run(w.ctx, (tx) => takeSamples(tx))).find((x) => x.service === 'backups')!;
  assert.equal(stale.ok, false);
  assert.match(stale.detail, /last good backup/);
});

test('backup: a real restore into an empty database brings back every row the backup holds', async () => {
  const w = await seedWorld(db, { code: 'bk3' });
  await run(w.ctx, (tx) => createCustomer(tx, { name: 'Restore Me', mobile: '9000000621', village: 'Wadgaon' }));
  const store = memoryStore();
  const d = { secret: SECRET, store };
  const b = await runBackup(db.app, w.ctx, 'MANUAL', d);
  const plain = await run(w.ctx, (tx) => readBackup(tx, b.id, d));
  const target = await createTestDb(); // a second, empty, fully migrated database: the recovery environment
  try {
    // the franchise record itself belongs to the platform, not to the franchise backup: the recovery environment provisions it first
    await target.admin.query(`INSERT INTO platform.tenant (id, code, name, status) VALUES ($1, 'bk3', 'Restored', 'ACTIVE')`, [w.tenantId]);
    const client = await target.admin.connect();
    let written;
    try {
      written = await restoreInto(client, plain);
    } finally {
      client.release();
    }
    assert.deepEqual(written, readCounts(plain).counts);
    assert.equal(written['customer.customer'], 1);
    const q = (sql: string) => target.admin.query(sql, []).then((r) => r.rows);
    assert.equal((await q(`SELECT name FROM customer.customer`))[0]!.name, 'Restore Me');
    assert.equal((await q(`SELECT count(*)::int AS n FROM inventory.stock_balance`))[0]!.n, 2);
    assert.equal((await q(`SELECT sum(on_hand)::text AS n FROM inventory.stock_balance`))[0]!.n, '10.000000');
    // the restored franchise passes the same integrity checks as the original
    const restoredCtx: RequestContext = { tenantId: w.tenantId, actorId: uuidv7(), correlationId: 'restore' };
    const r = await withTenant(target.app, restoredCtx, (tx) => runIntegrityChecks(tx, 'MANUAL'));
    assert.equal(r.findings, 0);
    // restoring a table name that is not a table is refused before anything is written
    await assert.rejects(restoreInto({ query: async () => ({ rows: [] }) }, Buffer.from('{"$table":"x; drop table y"}\n')), /not valid/);
  } finally {
    await target.drop();
  }
  assert.ok((await run(w.ctx, (tx) => backupTables(tx))).includes('customer.customer'));
});

test('DR exercises: planned, completed with a verdict computed from the numbers, then closed to changes', async () => {
  const w = await seedWorld(db, { code: 'dr1' });
  await refused(
    run(w.ctx, (tx) => planExercise(tx, { scenario: 'FLOOD', title: 'Drill', plannedFor: '2026-12-01', rtoTargetMin: 60, rpoTargetMin: 15 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => planExercise(tx, { scenario: 'DATABASE_LOSS', title: 'Drill', plannedFor: '01-12-2026', rtoTargetMin: 60, rpoTargetMin: 15 })),
    'VALIDATION_FAILED',
  );
  const e = await run(w.ctx, (tx) =>
    planExercise(tx, { scenario: 'DATABASE_LOSS', title: 'Restore from the nightly backup', plannedFor: '2026-12-01', rtoTargetMin: 60, rpoTargetMin: 1440 }),
  );
  assert.equal(e.status, 'PLANNED');
  await refused(
    run(w.ctx, (tx) => completeExercise(tx, e.id, { rtoActualMin: 'x', rpoActualMin: 5 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => completeExercise(tx, e.id, { rtoActualMin: 30, rpoActualMin: 5, backupId: uuidv7() })),
    'NOT_FOUND',
  );
  const slow = await run(w.ctx, (tx) =>
    completeExercise(tx, e.id, {
      rtoActualMin: 95,
      rpoActualMin: 600,
      findings: 'Restore took longer than the target',
      actions: [{ text: 'Use a larger instance for restores', owner: 'Ops', due: '2026-12-15' }],
    }),
  );
  assert.deepEqual([slow.status, slow.passed, slow.rtoActualMin], ['COMPLETED', false, 95]);
  assert.equal(slow.actions[0]!.owner, 'Ops');
  await refused(
    run(w.ctx, (tx) => completeExercise(tx, e.id, { rtoActualMin: 1, rpoActualMin: 1 })),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => cancelExercise(tx, e.id)),
    'INVALID_TRANSITION',
  );
  const e2 = await run(w.ctx, (tx) =>
    planExercise(tx, { scenario: 'RANSOMWARE', title: 'Second drill', plannedFor: '2027-01-10', rtoTargetMin: 120, rpoTargetMin: 60 }),
  );
  const pass = await run(w.ctx, (tx) => completeExercise(tx, e2.id, { rtoActualMin: 80, rpoActualMin: 30 }));
  assert.equal(pass.passed, true);
  const e3 = await run(w.ctx, (tx) =>
    planExercise(tx, { scenario: 'CORRUPTION', title: 'Cancelled drill', plannedFor: '2027-02-10', rtoTargetMin: 120, rpoTargetMin: 60 }),
  );
  assert.equal((await run(w.ctx, (tx) => cancelExercise(tx, e3.id))).status, 'CANCELLED');
  // the database also refuses a completed row without its numbers
  await assert.rejects(db.admin.query(`UPDATE integration.dr_exercise SET status = 'COMPLETED' WHERE id = $1`, [e3.id]), /dr_exercise_check|violates check/);
});

// ---- retention and deletion ---------------------------------------------------------------------------------------------------------------------------------------
test('retention: defaults and floors; the purge removes only what is past its period; a legal hold stops a class; accounting data is never touched', async () => {
  const w = await seedWorld(db, { code: 'ret1' });
  const p = await run(w.ctx, (tx) => listPolicies(tx));
  assert.equal(p.length, 7);
  assert.ok(p.every((x) => x.isDefault && x.retainDays === x.defaultDays));
  await refused(
    run(w.ctx, (tx) => setPolicy(tx, 'JOB_RUN', { retainDays: 3 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setPolicy(tx, 'LEDGER', { retainDays: 3000 })),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => setPolicy(tx, 'JOB_RUN', { legalHold: 'yes' })),
    'VALIDATION_FAILED',
  );
  const old = "now() - interval '400 days'";
  await db.admin.query(
    `INSERT INTO integration.job_run (tenant_id, id, job_key, trigger, status, started_at) VALUES ($1, $2, 'health.sample', 'MANUAL', 'OK', ${old}), ($1, $3, 'health.sample', 'MANUAL', 'OK', now()), ($1, $4, 'health.sample', 'MANUAL', 'RUNNING', ${old})`,
    [w.tenantId, uuidv7(), uuidv7(), uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO integration.service_sample (tenant_id, id, service, ok, at) VALUES ($1, $2, 'database', true, ${old}), ($1, $3, 'database', true, now())`,
    [w.tenantId, uuidv7(), uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO shared.idempotency_record (tenant_id, scope, key, request_hash, status, created_at) VALUES ($1, 's', 'k-old', 'h', 'COMPLETED', ${old}), ($1, 's', 'k-new', 'h', 'COMPLETED', now()), ($1, 's', 'k-prog', 'h', 'IN_PROGRESS', ${old})`,
    [w.tenantId],
  );
  const journals = Number((await db.admin.query(`SELECT count(*) AS n FROM finance.journal`)).rows[0].n);
  await run(w.ctx, (tx) => setPolicy(tx, 'SERVICE_SAMPLE', { legalHold: true }));
  const r = await run(w.ctx, (tx) => purgeExpired(tx));
  assert.equal(r.JOB_RUN, 1, 'the old finished run goes; the recent one and the one still running stay');
  assert.equal(r.IDEMPOTENCY, 1, 'only the completed old key');
  assert.equal(r.SERVICE_SAMPLE, 0, 'under legal hold');
  assert.equal(Number((await db.admin.query(`SELECT count(*) AS n FROM integration.service_sample WHERE tenant_id = $1`, [w.tenantId])).rows[0].n), 2);
  assert.equal(Number((await db.admin.query(`SELECT count(*) AS n FROM integration.job_run WHERE tenant_id = $1`, [w.tenantId])).rows[0].n), 2);
  assert.equal(Number((await db.admin.query(`SELECT count(*) AS n FROM finance.journal`)).rows[0].n), journals, 'accounting records are not in the purge');
  assert.deepEqual(
    await run(w.ctx, (tx) => purgeExpired(tx)),
    { JOB_RUN: 0, WEBHOOK_DELIVERY: 0, IDEMPOTENCY: 0, SERVICE_SAMPLE: 0, INTEGRITY_RUN: 0, API_USAGE: 0, BACKUP_JOB: 0 },
    'idempotent',
  );
  await run(w.ctx, (tx) => setPolicy(tx, 'SERVICE_SAMPLE', { legalHold: false }));
  assert.equal((await run(w.ctx, (tx) => purgeExpired(tx))).SERVICE_SAMPLE, 1);
});

test('retention: old backups and their files go together, but a backup that a verification or an exercise points at stays', async () => {
  const w = await seedWorld(db, { code: 'ret2' });
  const store = memoryStore();
  const d = { secret: SECRET, store };
  const a = await runBackup(db.app, w.ctx, 'MANUAL', d);
  await new Promise((r) => setTimeout(r, 20));
  const b = await runBackup(db.app, w.ctx, 'SCHEDULE', { secret: SECRET, store });
  await run(w.ctx, (tx) => verifyBackup(tx, b.id, d));
  await db.admin.query(`UPDATE integration.backup_job SET started_at = now() - interval '500 days' WHERE tenant_id = $1`, [w.tenantId]);
  const deleted: string[] = [];
  const r = await run(w.ctx, (tx) =>
    purgeExpired(
      tx,
      async (locs) =>
        void (await Promise.all(
          locs.map(async (l) => {
            deleted.push(l);
            await store.delete(l);
          }),
        )),
    ),
  );
  assert.equal(r.BACKUP_JOB, 1);
  assert.deepEqual(deleted, [`${w.tenantId}/${a.id}`]);
  assert.ok(!store.files.has(`${w.tenantId}/${a.id}`) && store.files.has(`${w.tenantId}/${b.id}`));
});

test('deletion: two people, a hold or money owed blocks it, and execution is the customer module own anonymisation', async () => {
  const w = await seedWorld(db, { code: 'del1' });
  const c = await run(w.ctx, (tx) => createCustomer(tx, { name: 'Erase Me', mobile: '9000000631', village: 'Wadgaon' }));
  const exists = async (t: Tx, id: string) => !!(await getCustomer(t, id).catch(() => null));
  const deps = {
    outstanding: (t: Tx, id: string) => customerOutstanding(t, id),
    anonymise: async (t: Tx, id: string, note: string) => {
      const cur = await getCustomer(t, id);
      return anonymizeCustomer(t, id, { reason: note.slice(0, 500), confirm: `ANONYMIZE ${cur.code}` }, { outstanding: (t2, x) => customerOutstanding(t2, x) });
    },
  };
  const requester = as(w);
  const decider = as(w);
  await refused(
    run(requester, (tx) => requestDeletion(tx, { subjectType: 'CUSTOMER', subjectId: uuidv7(), reason: 'asked by the farmer' }, exists)),
    'NOT_FOUND',
  );
  await refused(
    run(requester, (tx) => requestDeletion(tx, { subjectType: 'SUPPLIER', subjectId: c.id, reason: 'asked by the farmer' }, exists)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(requester, (tx) => requestDeletion(tx, { subjectType: 'CUSTOMER', subjectId: c.id, reason: 'x' }, exists)),
    'VALIDATION_FAILED',
  );
  const req = await run(requester, (tx) => requestDeletion(tx, { subjectType: 'CUSTOMER', subjectId: c.id, reason: 'The farmer asked in writing' }, exists));
  assert.equal(req.status, 'REQUESTED');
  await refused(
    run(requester, (tx) => requestDeletion(tx, { subjectType: 'CUSTOMER', subjectId: c.id, reason: 'again, same customer' }, exists)),
    'DUPLICATE',
  );
  await refused(
    run(requester, (tx) => decideDeletion(tx, req.id, true, {})),
    'SELF_APPROVAL_FORBIDDEN',
  );
  await refused(
    run(decider, (tx) => executeDeletion(tx, req.id, deps)),
    'INVALID_TRANSITION',
  );
  await run(decider, (tx) => decideDeletion(tx, req.id, true, { note: 'identity checked' }));
  await refused(
    run(decider, (tx) => decideDeletion(tx, req.id, false, {})),
    'INVALID_TRANSITION',
  );
  // a legal hold blocks, and the request stays open for later
  await run(w.ctx, (tx) => setPolicy(tx, 'JOB_RUN', { legalHold: true }));
  const blocked = await run(decider, (tx) => executeDeletion(tx, req.id, deps));
  assert.deepEqual([blocked.status, blocked.blockedBy], ['BLOCKED', 'LEGAL_HOLD']);
  assert.equal((await run(w.ctx, (tx) => getCustomer(tx, c.id))).name, 'Erase Me', 'nothing was erased');
  await run(w.ctx, (tx) => setPolicy(tx, 'JOB_RUN', { legalHold: false }));
  const done = await run(decider, (tx) => executeDeletion(tx, req.id, deps));
  assert.equal(done.status, 'EXECUTED');
  assert.equal(done.blockedBy, null);
  const after = await run(w.ctx, (tx) => getCustomer(tx, c.id));
  assert.notEqual(after.name, 'Erase Me');
  assert.equal(after.status, 'ANONYMIZED');
  await refused(
    run(decider, (tx) => executeDeletion(tx, req.id, deps)),
    'INVALID_TRANSITION',
  );
  // a rejected request can be raised again later
  const c2 = await run(w.ctx, (tx) => createCustomer(tx, { name: 'Keep Me', mobile: '9000000632', village: 'Wadgaon' }));
  const r2 = await run(requester, (tx) => requestDeletion(tx, { subjectType: 'CUSTOMER', subjectId: c2.id, reason: 'Mistaken request' }, exists));
  assert.equal((await run(decider, (tx) => decideDeletion(tx, r2.id, false, { note: 'not the data subject' }))).status, 'REJECTED');
  assert.equal(
    (await run(requester, (tx) => requestDeletion(tx, { subjectType: 'CUSTOMER', subjectId: c2.id, reason: 'Raised again properly' }, exists))).status,
    'REQUESTED',
  );
});

// ---- idempotency keys ---------------------------------------------------------------------------------------------------------------------------------------------
test('idempotency keys: counts per scope, the oldest key, and the retention that cleans them', async () => {
  const w = await seedWorld(db, { code: 'idem1' });
  await db.admin.query(
    `INSERT INTO shared.idempotency_record (tenant_id, scope, key, request_hash, status, created_at) VALUES ($1, 'sales.invoice.create', 'k1', 'h', 'COMPLETED', now() - interval '10 hours'), ($1, 'sales.invoice.create', 'k2', 'h', 'COMPLETED', now()), ($1, 'inventory.adjust', 'k3', 'h', 'COMPLETED', now())`,
    [w.tenantId],
  );
  const s = await run(w.ctx, (tx) => idempotencyStats(tx));
  assert.deepEqual([s.total, s.completed, s.inProgress, s.retentionDays], [3, 3, 0, 7]);
  assert.deepEqual(s.byScope, [
    { scope: 'sales.invoice.create', count: 2 },
    { scope: 'inventory.adjust', count: 1 },
  ]);
  assert.ok(s.oldestHours! >= 10 && s.oldestHours! < 11);
  await run(w.ctx, (tx) => setPolicy(tx, 'IDEMPOTENCY', { retainDays: 2 }));
  assert.equal((await run(w.ctx, (tx) => idempotencyStats(tx))).retentionDays, 2);
});

test('api keys: an IP allowlist is checked after the key; a key used from elsewhere looks like a wrong key', async () => {
  const w = await seedWorld(db, { code: 'key3' });
  await refused(
    run(w.ctx, (tx) => createApiKey(tx, { name: 'Bad list', scopes: ['stock.read'], allowedIps: ['not-an-ip'] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createApiKey(tx, { name: 'Bad list', scopes: ['stock.read'], allowedIps: 'x' })),
    'VALIDATION_FAILED',
  );
  const k = await run(w.ctx, (tx) => createApiKey(tx, { name: 'Office only', scopes: ['stock.read'], allowedIps: ['203.0.113.0/24', '198.51.100.7'] }));
  assert.deepEqual(k.allowedIps, ['203.0.113.0/24', '198.51.100.7']);
  assert.equal((await authenticateKey(db.app, k.key, 'stock.read', new Date(), '203.0.113.40')).keyId, k.id);
  assert.equal((await authenticateKey(db.app, k.key, 'stock.read', new Date(), '198.51.100.7')).keyId, k.id);
  await refused(authenticateKey(db.app, k.key, 'stock.read', new Date(), '198.51.100.8'), 'KEY_INVALID');
  await refused(authenticateKey(db.app, k.key, 'stock.read', new Date(), undefined), 'KEY_INVALID');
  const open = await run(w.ctx, (tx) => createApiKey(tx, { name: 'Anywhere', scopes: ['stock.read'] }));
  assert.equal(open.allowedIps, null);
  assert.equal((await authenticateKey(db.app, open.key, 'stock.read', new Date(), '8.8.8.8')).keyId, open.id);
  const u = await run(w.ctx, (tx) => usageReport(tx, 2));
  assert.equal(u.totals.rejected, 2, 'the refusals from the wrong addresses are counted');
});

test('webhooks: a subscription by the friendly name gets the real event, with the alias in the body', async () => {
  const w = await seedWorld(db, { code: 'wh7' });
  const d = hooks(fakeSender([200]));
  await run(w.ctx, (tx) => createSubscription(tx, { name: 'By alias', url: 'https://erp.example.com/h', eventTypes: ['invoice.finalized'] }, d));
  await run(w.ctx, async (tx) => {
    await writeOutbox(tx, { aggregateType: 'invoice', aggregateId: uuidv7(), eventType: 'InvoiceCommitted', payload: { number: 'INV-5' } });
    await writeOutbox(tx, { aggregateType: 'invoice', aggregateId: uuidv7(), eventType: 'InvoiceCancelled', payload: { number: 'INV-6' } });
  });
  assert.deepEqual(await run(w.ctx, (tx) => fanOut(tx)), { events: 2, deliveries: 1 });
  const body = (await db.admin.query(`SELECT payload FROM integration.webhook_delivery WHERE tenant_id = $1`, [w.tenantId])).rows[0].payload;
  assert.deepEqual([body.type, body.alias], ['InvoiceCommitted', 'invoice.finalized']);
});

test('webhooks: no success for 24 hours switches the subscription off and raises WebhookDisabled, even with few failures', async () => {
  const w = await seedWorld(db, { code: 'wh8' });
  const bad = hooks(fakeSender([503]));
  const s = await run(w.ctx, (tx) => createSubscription(tx, { name: 'Down all day', url: 'https://erp.example.com/h', eventTypes: ['*'] }, bad));
  await run(w.ctx, (tx) => writeOutbox(tx, { aggregateType: 'invoice', aggregateId: uuidv7(), eventType: 'InvoiceCommitted', payload: { n: 1 } }));
  await run(w.ctx, (tx) => fanOut(tx));
  const t0 = new Date();
  await run(w.ctx, (tx) => deliverDue(tx, bad, t0, () => 0)); // first failure: the clock starts
  const row = async () =>
    (await db.admin.query(`SELECT status, failing_since, disabled_reason FROM integration.webhook_subscription WHERE id = $1`, [s.id])).rows[0];
  assert.equal((await row()).status, 'ACTIVE');
  assert.ok((await row()).failing_since);
  // the next retry comes 30 s later; pretend 25 hours passed in the meantime
  await db.admin.query(`UPDATE integration.webhook_delivery SET next_attempt_at = $2 WHERE tenant_id = $1`, [w.tenantId, t0]);
  await run(w.ctx, (tx) => deliverDue(tx, bad, new Date(t0.getTime() + 25 * 3_600_000), () => 0));
  const r = await row();
  assert.equal(r.status, 'DISABLED');
  assert.match(r.disabled_reason, /24 hours/);
  const ev = await db.admin.query(`SELECT payload FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'WebhookDisabled'`, [w.tenantId]);
  assert.equal(ev.rows.length, 1, 'the alert is an event');
  assert.equal(ev.rows[0].payload.subscriptionId, s.id);
  const audit = await db.admin.query(`SELECT outcome FROM shared.audit_event WHERE tenant_id = $1 AND action = 'integration.webhook.auto_disabled'`, [
    w.tenantId,
  ]);
  assert.equal(audit.rows.length, 1);
  // switching it on again clears the clock
  await run(w.ctx, (tx) => setSubscriptionStatus(tx, s.id, 'ACTIVE'));
  assert.equal((await row()).failing_since, null);
});

test('restore tool: the script restores a backup file into a recovery database, and refuses the wrong franchise, a wrong key and a non-empty target', async () => {
  const w = await seedWorld(db, { code: 'bk4' });
  await run(w.ctx, (tx) => createCustomer(tx, { name: 'Script Restore', mobile: '9000000641', village: 'Wadgaon' }));
  const store = memoryStore();
  const b = await runBackup(db.app, w.ctx, 'MANUAL', { secret: SECRET, store });
  const dir = mkdtempSync(join(tmpdir(), 'a360-restore-'));
  const target = await createTestDb();
  try {
    const file = join(dir, 'x.a360bk');
    writeFileSync(file, store.files.get(`${w.tenantId}/${b.id}`)!);
    await target.admin.query(`INSERT INTO platform.tenant (id, code, name, status) VALUES ($1, 'bk4', 'Recovery', 'ACTIVE')`, [w.tenantId]);
    const url = new URL(process.env.PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres');
    url.pathname = `/${target.name}`;
    const run2 = (env: Record<string, string>, tenant = w.tenantId) =>
      spawnSync(
        process.execPath,
        ['--import', './scripts/dev/register.mjs', 'scripts/ops/restore-tenant.ts', '--file', file, '--tenant', tenant, '--database-url', url.toString()],
        {
          env: { ...process.env, ...env },
          encoding: 'utf8',
        },
      );
    const bad = run2({ INTEGRATION_SECRET: 'another-secret-0123456789abcdef012345' });
    assert.notEqual(bad.status, 0, 'a wrong server secret cannot open the file');
    assert.equal((await target.admin.query(`SELECT count(*)::int AS n FROM customer.customer`)).rows[0].n, 0, 'nothing was written');
    assert.notEqual(run2({ INTEGRATION_SECRET: SECRET }, uuidv7()).status, 0, 'another franchise id is refused');
    const ok = run2({ INTEGRATION_SECRET: SECRET });
    assert.equal(ok.status, 0, ok.stderr);
    const out = JSON.parse(ok.stdout) as { restored: number; mismatch: unknown[] };
    assert.deepEqual(out.mismatch, []);
    assert.ok(out.restored > 5);
    assert.equal((await target.admin.query(`SELECT name FROM customer.customer`)).rows[0].name, 'Script Restore');
    const again = run2({ INTEGRATION_SECRET: SECRET });
    assert.notEqual(again.status, 0, 'a second restore into the same database is refused');
    assert.match(again.stderr, /must be empty/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await target.drop();
  }
});
