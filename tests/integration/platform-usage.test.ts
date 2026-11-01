import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, withTenant } from '#kernel';
import { assertWithinLimit, createFranchise, parseCreateFranchise, recordUsage, ProvisionerRegistry } from '#platform';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

let db: TestDb;
let t: string;
let other: string;
const ctx = () => ({ tenantId: t, actorId: null, correlationId: 'usage-test' });
const code = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === c, c);

before(async () => {
  db = await createTestDb();
  const p = await publishedPlan(db, 'METER', fullEntitlements({ 'limit.invoices_per_month': 3, 'limit.branches': 2, 'limit.messages_per_month': null }));
  const mk = async () =>
    (await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(p.versionId)), new ProvisionerRegistry())).created.tenantId;
  t = await mk();
  other = await mk();
});
after(async () => {
  await db.drop();
});

test('metering: idempotent on the event key, enforces the monthly limit, rejects without recording, corrections via negative events', async () => {
  const rec = (qty: number, key: string) =>
    withTenant(db.app, ctx(), (tx) => recordUsage(tx, { metric: 'limit.invoices_per_month', quantity: qty, eventKey: key }));
  assert.deepEqual(await rec(2, 'inv-event-0001'), { replayed: false, used: 2, limit: 3 });
  assert.deepEqual(await rec(2, 'inv-event-0001'), { replayed: true, used: 2, limit: 3 }, 'a retry never double counts');
  await code(rec(2, 'inv-event-0002'), 'PLAN_LIMIT_REACHED');
  assert.equal((await rec(1, 'inv-event-0003')).used, 3, 'exactly at the limit is allowed');
  await code(rec(1, 'inv-event-0004'), 'PLAN_LIMIT_REACHED');
  assert.equal((await rec(-1, 'inv-void-0001')).used, 2, 'a cancelled invoice is a compensating event');
  await code(rec(-5, 'inv-void-0002'), 'VALIDATION_FAILED');
  const ev = await db.admin.query(`SELECT count(*)::int AS n FROM platform.usage_event WHERE tenant_id = $1`, [t]);
  assert.equal(ev.rows[0].n, 3, 'rejected attempts leave no event');
});

test('metering: parallel requests cannot overshoot the limit', async () => {
  await db.admin.query(`DELETE FROM platform.usage_counter WHERE tenant_id = $1`, [other]).catch(() => undefined);
  const oc = { tenantId: other, actorId: null, correlationId: 'par' };
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) =>
      withTenant(db.app, oc, (tx) => recordUsage(tx, { metric: 'limit.invoices_per_month', quantity: 1, eventKey: `par-event-${i}-xx` })),
    ),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3);
  for (const r of results) if (r.status === 'rejected') assert.equal((r.reason as DomainError).code, 'PLAN_LIMIT_REACHED');
});

test('metering: unlimited (null) never blocks; unknown or non-monthly metrics are refused; tenants are isolated', async () => {
  const r = await withTenant(db.app, ctx(), (tx) => recordUsage(tx, { metric: 'limit.messages_per_month', quantity: 1000, eventKey: 'msg-event-0001' }));
  assert.deepEqual(r, { replayed: false, used: 1000, limit: null });
  await code(
    withTenant(db.app, ctx(), (tx) => recordUsage(tx, { metric: 'limit.users', quantity: 1, eventKey: 'user-event-001' })),
    'VALIDATION_FAILED',
  );
  await code(
    withTenant(db.app, ctx(), (tx) => recordUsage(tx, { metric: 'limit.invoices_per_month', quantity: 0, eventKey: 'zero-event-001' })),
    'VALIDATION_FAILED',
  );
  const seen = await withTenant(db.app, { tenantId: other, actorId: null, correlationId: 'x' }, (tx) =>
    tx.query(`SELECT metric FROM platform.usage_counter WHERE metric = 'limit.messages_per_month'`),
  );
  assert.equal(seen.rowCount, 0);
  await assert.rejects(
    withTenant(db.app, ctx(), (tx) => tx.query(`DELETE FROM platform.usage_event`)),
    /permission denied/i,
  );
});

test('limit guard: resource counts are checked against the plan; unlimited and over-limit-after-downgrade behave as specified', async () => {
  const guard = (n: number, add = 1) => withTenant(db.app, ctx(), (tx) => assertWithinLimit(tx, 'limit.branches', n, add));
  await guard(0);
  await guard(1);
  await code(guard(2), 'PLAN_LIMIT_REACHED');
  await code(guard(5), 'PLAN_LIMIT_REACHED');
  await code(guard(0, 3), 'PLAN_LIMIT_REACHED');
  await code(
    withTenant(db.app, ctx(), (tx) => assertWithinLimit(tx, 'limit.nope', 0)),
    'VALIDATION_FAILED',
  );
  await withTenant(db.app, ctx(), (tx) => assertWithinLimit(tx, 'limit.users', 9)); // 10 allowed
});
