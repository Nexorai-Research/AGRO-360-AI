import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withPlatform, withTenant, writeOutbox } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  acknowledgeAlert,
  consumeRate,
  createApiKey,
  evaluateAlerts,
  healthPass,
  infraBackupStatus,
  listAlerts,
  platformStatus,
  purgeExpired,
  reportInfraBackup,
  runIntegrityChecks,
  setSloTarget,
} from '#integration';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// M16 partials on real PostgreSQL: the shared rate counter (UC-406), alerts (UC-278), and the platform operator's status and infrastructure backup reports (UC-276, UC-278).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);

test('rate counter: it is kept in the database, so many callers at once get exactly the allowance, and a new minute starts fresh', async () => {
  const w = await seedWorld(db, { code: 'rl1' });
  const key = await run(w.ctx, (tx) => createApiKey(tx, { name: 'Counter', scopes: ['stock.read'] }));
  // twenty callers, as if from several API instances at the same moment, for an allowance of 7
  const results = await Promise.all(Array.from({ length: 20 }, () => run(w.ctx, (tx) => consumeRate(tx, key.id, 7))));
  assert.equal(results.filter((r) => r.allowed).length, 7, 'exactly the allowance goes through');
  assert.deepEqual([...new Set(results.map((r) => r.limit))], [7]);
  assert.equal(Math.max(...results.map((r) => r.count)), 20);
  const last = await run(w.ctx, (tx) => consumeRate(tx, key.id, 7));
  assert.deepEqual([last.allowed, last.remaining], [false, 0]);
  assert.ok(last.resetSeconds >= 1 && last.resetSeconds <= 60);
  // another key has its own counter; another franchise cannot touch it
  const other = await run(w.ctx, (tx) => createApiKey(tx, { name: 'Other', scopes: ['stock.read'] }));
  assert.equal((await run(w.ctx, (tx) => consumeRate(tx, other.id, 7))).allowed, true);
  const w2 = await seedWorld(db, { code: 'rl1b' });
  assert.equal((await run(w2.ctx, (tx) => consumeRate(tx, key.id, 7))).count, 1);
  // the next minute: move the bucket back and the counter starts again; the purge removes old minutes
  await db.admin.query(`UPDATE integration.rate_window SET bucket = bucket - interval '2 days' WHERE tenant_id = $1 AND key_id = $2`, [w.tenantId, key.id]);
  assert.equal((await run(w.ctx, (tx) => consumeRate(tx, key.id, 7))).count, 1);
  await run(w.ctx, (tx) => purgeExpired(tx));
  assert.equal(
    Number(
      (await db.admin.query(`SELECT count(*) AS n FROM integration.rate_window WHERE tenant_id = $1 AND bucket < now() - interval '1 day'`, [w.tenantId]))
        .rows[0].n,
    ),
    0,
  );
});

test('alerts: a cause becomes one alert and one event, stays one while it lasts, closes by itself when it is gone, and a person can acknowledge it', async () => {
  const w = await seedWorld(db, { code: 'al1' });
  const clean = await run(w.ctx, (tx) => healthPass(tx));
  assert.deepEqual(clean.alerts, { raised: 0, refreshed: 0, resolved: 0 });
  // corrupt the stock (a critical integrity finding) and a breached outbox SLO
  const wb = (await db.admin.query(`SELECT batch_id FROM inventory.stock_balance WHERE tenant_id = $1 LIMIT 1`, [w.tenantId])).rows[0].batch_id as string;
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = on_hand + 2 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, wb]);
  await run(w.ctx, (tx) => runIntegrityChecks(tx, 'MANUAL'));
  await db.admin.query(
    `INSERT INTO shared.outbox_message (tenant_id, id, aggregate_type, aggregate_id, event_type, ordering_key, payload, created_at) VALUES ($1, $2, 'x', $3, 'x.y', 'k', '{}', now() - interval '3 hours')`,
    [w.tenantId, uuidv7(), uuidv7()],
  );
  await run(w.ctx, (tx) => setSloTarget(tx, 'outbox', { objective: 99 }));
  const first = await run(w.ctx, (tx) => healthPass(tx));
  assert.equal(first.alerts.raised, 2, JSON.stringify(first));
  const open = await run(w.ctx, (tx) => listAlerts(tx, 'OPEN'));
  assert.deepEqual(open.map((a) => a.kind).sort(), ['INTEGRITY_CRITICAL', 'SLO_BREACHED']);
  assert.ok(open.every((a) => a.severity === 'CRITICAL'));
  assert.equal(open.find((a) => a.kind === 'SLO_BREACHED')!.subject, 'outbox');
  const events = await db.admin.query(`SELECT payload FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'AlertRaised'`, [w.tenantId]);
  assert.equal(events.rows.length, 2, 'each alert is also an event a webhook can carry to a phone');
  // still wrong: refreshed, not duplicated, no second event
  const again = await run(w.ctx, (tx) => healthPass(tx));
  assert.deepEqual([again.alerts.raised, again.alerts.refreshed], [0, 2]);
  assert.equal((await run(w.ctx, (tx) => listAlerts(tx, 'OPEN'))).length, 2);
  assert.equal(
    (await db.admin.query(`SELECT count(*) AS n FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'AlertRaised'`, [w.tenantId])).rows[0].n,
    '2',
  );
  const a = open.find((x) => x.kind === 'INTEGRITY_CRITICAL')!;
  const person = { ...w.ctx, actorId: uuidv7() };
  assert.equal((await run(person, (tx) => acknowledgeAlert(tx, a.id))).status, 'ACKNOWLEDGED');
  await refused(
    run(person, (tx) => acknowledgeAlert(tx, a.id)),
    'INVALID_TRANSITION',
  );
  await refused(
    run(person, (tx) => acknowledgeAlert(tx, uuidv7())),
    'NOT_FOUND',
  );
  // acknowledged is still not resolved: the cause is still there, so it is not raised a second time
  assert.equal((await run(w.ctx, (tx) => evaluateAlerts(tx))).raised, 0);
  // the stock is put right and the finding closes by itself, and with it the alert
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = on_hand - 2 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, wb]);
  await run(w.ctx, (tx) => runIntegrityChecks(tx, 'MANUAL'));
  const done = await run(w.ctx, (tx) => evaluateAlerts(tx));
  assert.equal(done.resolved >= 1, true);
  assert.equal(
    (await run(w.ctx, (tx) => listAlerts(tx, 'RESOLVED'))).some((x) => x.kind === 'INTEGRITY_CRITICAL'),
    true,
  );
  const other = await seedWorld(db, { code: 'al1b' });
  assert.equal((await run(other.ctx, (tx) => listAlerts(tx))).length, 0);
  await refused(
    run(w.ctx, (tx) => listAlerts(tx, 'WEIRD')),
    'VALIDATION_FAILED',
  );
});

test('alerts: a failed backup, a webhook that was switched off by the system and a job that keeps failing each raise their own alert', async () => {
  const w = await seedWorld(db, { code: 'al2' });
  await db.admin.query(
    `INSERT INTO integration.backup_job (tenant_id, id, status, trigger, started_at, error) VALUES ($1, $2, 'FAILED', 'SCHEDULE', now(), 'disk full')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO integration.webhook_subscription (tenant_id, id, name, url, event_types, status, disabled_reason, created_by) VALUES ($1, $2, 'ERP', 'https://erp.example.com/h', '{*}', 'DISABLED', '20 deliveries in a row failed', $3)`,
    [w.tenantId, uuidv7(), uuidv7()],
  );
  for (let i = 0; i < 3; i++)
    await db.admin.query(
      `INSERT INTO integration.job_run (tenant_id, id, job_key, trigger, status, error) VALUES ($1, $2, 'integrity.check', 'SCHEDULE', 'FAILED', 'boom')`,
      [w.tenantId, uuidv7()],
    );
  await run(w.ctx, (tx) => evaluateAlerts(tx));
  const kinds = (await run(w.ctx, (tx) => listAlerts(tx, 'OPEN'))).map((a) => a.kind).sort();
  assert.deepEqual(kinds, ['BACKUP_FAILED', 'DR_OVERDUE', 'JOB_FAILING', 'WEBHOOK_DISABLED']);
  // a webhook a person switched off is not an alert
  await db.admin.query(`UPDATE integration.webhook_subscription SET disabled_reason = 'switched off by a person' WHERE tenant_id = $1`, [w.tenantId]);
  await run(w.ctx, (tx) => evaluateAlerts(tx));
  assert.equal(
    (await run(w.ctx, (tx) => listAlerts(tx, 'OPEN'))).some((a) => a.kind === 'WEBHOOK_DISABLED'),
    false,
  );
});

test('platform status: counts across franchises without any franchise row; infrastructure backup reports decide OK, LATE or FAILED', async () => {
  const op = { actorId: uuidv7(), correlationId: 'ops' };
  const a = await seedWorld(db, { code: 'ps1' });
  const b = await seedWorld(db, { code: 'ps1b' });
  const none = await withPlatform(db.platform, op, (tx) => infraBackupStatus(tx));
  assert.equal(none.state, 'NO_REPORTS');
  assert.match(none.problems[0]!, /not running or not reporting/);
  await assert.rejects(
    withPlatform(db.platform, op, (tx) => reportInfraBackup(tx, { kind: 'WEEKLY', ok: true })),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
  await assert.rejects(
    withPlatform(db.platform, op, (tx) => reportInfraBackup(tx, { kind: 'FULL', ok: 'yes' })),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
  await withPlatform(db.platform, op, async (tx) => {
    await reportInfraBackup(tx, { kind: 'FULL', ok: true, sizeBytes: 123456 });
    await reportInfraBackup(tx, { kind: 'WAL', ok: true });
  });
  assert.equal((await withPlatform(db.platform, op, (tx) => infraBackupStatus(tx))).state, 'OK');
  const later = new Date(Date.now() + 30 * 3_600_000);
  const late = await withPlatform(db.platform, op, (tx) => infraBackupStatus(tx, later));
  assert.equal(late.state, 'LATE');
  assert.equal(late.problems.length, 2, 'no full backup in 26 hours and no WAL report in 15 minutes');
  await withPlatform(db.platform, op, (tx) => reportInfraBackup(tx, { kind: 'FULL', ok: false, detail: 'repository full' }));
  const failed = await withPlatform(db.platform, op, (tx) => infraBackupStatus(tx));
  assert.equal(failed.state, 'FAILED');
  assert.ok(failed.problems.includes('the last full backup failed'));
  // franchise numbers: a critical finding in one franchise, a failing job in the other
  const wb = (await db.admin.query(`SELECT batch_id FROM inventory.stock_balance WHERE tenant_id = $1 LIMIT 1`, [a.tenantId])).rows[0].batch_id as string;
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = on_hand + 1 WHERE tenant_id = $1 AND batch_id = $2`, [a.tenantId, wb]);
  await run(a.ctx, (tx) => runIntegrityChecks(tx, 'MANUAL'));
  await db.admin.query(`INSERT INTO integration.job_run (tenant_id, id, job_key, trigger, status) VALUES ($1, $2, 'backup.run', 'SCHEDULE', 'FAILED')`, [
    b.tenantId,
    uuidv7(),
  ]);
  const st = await withPlatform(db.platform, op, (tx) => platformStatus(tx));
  assert.equal(st.overall, 'ATTENTION');
  assert.equal(Number(st.counts.openCriticalFindings) >= 1, true);
  assert.equal(Number(st.counts.franchisesWithFailingJobs) >= 1, true);
  assert.ok(st.problems.some((p) => /critical integrity finding/.test(p)));
  assert.ok(st.problems.some((p) => /repository|full backup failed/.test(p)));
  // the platform connection reads no franchise table at all
  await assert.rejects(
    withPlatform(db.platform, op, (tx) => tx.query(`SELECT * FROM integration.integrity_finding`)),
    /permission denied/,
  );
  await assert.rejects(
    withPlatform(db.platform, op, (tx) => tx.query(`SELECT * FROM integration.job_run`)),
    /permission denied/,
  );
  // and a franchise connection cannot call the function or read the reports
  await assert.rejects(db.app.query(`SELECT integration.platform_status()`), /permission denied/);
  await assert.rejects(db.app.query(`SELECT * FROM integration.infra_backup_report`), /permission denied/);
  void writeOutbox;
});
