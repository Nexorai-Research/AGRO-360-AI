import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { PROJECTED_KINDS } from '#reporting';
import { SPECS, projectionStatus, rebuildProjections, refreshProjections } from '../src/context-projection.ts';
import { businessContext, projectedElement } from '../src/context-data.ts';
import type { Who } from '../src/ai-scan.ts';
import { createTestDb, seedWorld } from '../../../tests/helpers/db.ts';
import type { TestDb, World } from '../../../tests/helpers/db.ts';

// The stored projections behind the Business Context Engine, on real PostgreSQL: they are built once and then left alone, a newer change shows up as pending and as lag, a failing source is isolated,
// retried and quarantined (and only an audited rebuild un-quarantines it), a branch-limited person is never given the whole-franchise aggregate, and another franchise sees none of it.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, w.ctx, fn);
const ALL = [
  'reports.receivables',
  'reports.financial',
  'reports.sales',
  'finance.account.view',
  'compliance.registers.view',
  'hr.salary.view',
  'crm.greeting.manage',
  'inventory.view',
  'customer.view',
];
const owner = (): Who => ({ perms: ALL, scope: [], roles: [] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function event(w: World, ageSeconds = 0): Promise<string> {
  const id = uuidv7();
  await db.admin.query(
    `INSERT INTO shared.outbox_message (tenant_id, id, aggregate_type, aggregate_id, event_type, ordering_key, payload, created_at) VALUES ($1,$2,'Test',$3,'TestEvent','k','{}'::jsonb, now() - ($4 * interval '1 second'))`,
    [w.tenantId, id, uuidv7(), ageSeconds],
  );
  return id;
}
const row = async (w: World, kind: string) =>
  (
    await db.admin.query(
      `SELECT status, failure_count, last_error, source_event_id::text AS ev, projected_at FROM reporting.context_projection WHERE tenant_id = $1 AND kind = $2`,
      [w.tenantId, kind],
    )
  ).rows[0];

test('the first refresh builds every projection; a second one straight away reads nothing again', async () => {
  const w = await seedWorld(db, { code: 'cp1' });
  await sleep(3);
  const first = await run(w, (tx) => refreshProjections(tx));
  assert.deepEqual(first.failed, [], JSON.stringify(first));
  assert.equal(first.refreshed.length, PROJECTED_KINDS.length);
  const before = (await row(w, 'finance.payables')).projected_at as Date;
  const second = await run(w, (tx) => refreshProjections(tx));
  assert.deepEqual([second.refreshed.length, second.skipped.length], [0, PROJECTED_KINDS.length], 'repeating is harmless and cheap');
  assert.equal(((await row(w, 'finance.payables')).projected_at as Date).getTime(), before.getTime(), 'the stored read was not redone');
  const st = await run(w, (tx) => projectionStatus(tx));
  assert.ok(st.every((s) => s.status === 'OK' && s.pendingEvents === 0 && s.lagSeconds === 0 && s.failureCount === 0));
});

test('a change after the projection shows as pending and as lag; a long lag makes the element STALE; a refresh clears it', async () => {
  const w = await seedWorld(db, { code: 'cp2' });
  await run(w, (tx) => refreshProjections(tx));
  const fresh = await run(w, (tx) => projectedElement(tx, owner(), 'finance.payables'));
  assert.equal(fresh.status, 'AVAILABLE');
  assert.deepEqual([fresh.provenance.mode, fresh.provenance.pendingEvents, fresh.provenance.lagSeconds], ['PROJECTION', 0, 0]);
  assert.ok(fresh.provenance.projectedAt);
  assert.equal(fresh.freshness, 'NEAR_REAL_TIME');

  await sleep(3);
  await event(w, 0);
  const one = await run(w, (tx) => projectedElement(tx, owner(), 'finance.payables'));
  assert.equal(one.provenance.pendingEvents, 1);
  assert.match(one.notes.join(' '), /1 newer change not yet reflected/);
  assert.equal(one.freshness, 'NEAR_REAL_TIME', 'a change that just happened is within policy');

  await event(w, 3600); // a change an hour old that the projection still has not seen
  const behind = await run(w, (tx) => projectedElement(tx, owner(), 'finance.payables'));
  assert.equal(behind.provenance.pendingEvents, 2);
  assert.ok((behind.provenance.lagSeconds ?? 0) >= 3600, `lag is the age of the oldest unseen change: ${behind.provenance.lagSeconds}`);
  assert.equal(behind.freshness, 'STALE', 'never called near real-time while an hour of change is missing');
  const st = (await run(w, (tx) => projectionStatus(tx))).find((s) => s.kind === 'finance.payables')!;
  assert.deepEqual([st.pendingEvents, (st.lagSeconds ?? 0) >= 3600], [2, true]);

  // too young to be read again, then old enough
  assert.equal((await run(w, (tx) => refreshProjections(tx))).refreshed.length, 0);
  await db.admin.query(`UPDATE reporting.context_projection SET projected_at = now() - interval '40 seconds' WHERE tenant_id = $1`, [w.tenantId]);
  assert.equal((await run(w, (tx) => refreshProjections(tx))).refreshed.length, PROJECTED_KINDS.length);
  const after = await run(w, (tx) => projectedElement(tx, owner(), 'finance.payables'));
  assert.deepEqual([after.provenance.pendingEvents, after.freshness], [0, 'NEAR_REAL_TIME']);
});

test('a failing source is isolated, retried, quarantined after five failures and only an audited rebuild brings it back; the error is a class name, never a message', async () => {
  const w = await seedWorld(db, { code: 'cp3' });
  const spec = SPECS['comms.delivery'] as { compute: unknown };
  const original = spec.compute;
  spec.compute = async () => {
    throw new TypeError('secret value 9876543210 must not be stored');
  };
  try {
    const r1 = await run(w, (tx) => refreshProjections(tx));
    assert.deepEqual(r1.failed, ['comms.delivery']);
    assert.equal(r1.refreshed.length, PROJECTED_KINDS.length - 1, 'one failing source does not stop the others (and does not abort the transaction)');
    for (let i = 0; i < 3; i++) await run(w, (tx) => refreshProjections(tx));
    let r = await row(w, 'comms.delivery');
    assert.deepEqual([r.status, r.failure_count], ['FAILED', 4]);
    const last = await run(w, (tx) => refreshProjections(tx));
    assert.deepEqual(last.quarantined, ['comms.delivery']);
    r = await row(w, 'comms.delivery');
    assert.deepEqual([r.status, r.failure_count, r.last_error], ['QUARANTINED', 5, 'TypeError']);
    assert.equal(JSON.stringify(r).includes('9876543210'), false);
    const again = await run(w, (tx) => refreshProjections(tx));
    assert.deepEqual([again.quarantined, again.failed], [['comms.delivery'], []], 'a quarantined projection is not retried by itself');
    const audit = await db.admin.query(`SELECT detail FROM shared.audit_event WHERE tenant_id = $1 AND action = 'context.projection.quarantined'`, [
      w.tenantId,
    ]);
    assert.equal(audit.rows.length, 1);

    // while it is quarantined the element is read live, and says so
    const el = await run(w, (tx) => projectedElement(tx, owner(), 'comms.delivery'));
    assert.equal(el.status, 'ERROR', 'the live read fails too: shown as ERROR, never as empty');
  } finally {
    spec.compute = original;
  }
  const el = await run(w, (tx) => projectedElement(tx, owner(), 'comms.delivery'));
  assert.equal(el.status, 'AVAILABLE');
  assert.equal(el.provenance.mode, 'LIVE');
  assert.match(el.notes.join(' '), /quarantined/);

  await assert.rejects(
    run(w, (tx) => rebuildProjections(tx, ['not.a.kind'])),
    /has no projection/,
  );
  const rebuilt = await run(w, (tx) => rebuildProjections(tx, ['comms.delivery']));
  assert.deepEqual(rebuilt.refreshed, ['comms.delivery']);
  const r2 = await row(w, 'comms.delivery');
  assert.deepEqual([r2.status, r2.failure_count, r2.last_error], ['OK', 0, null]);
  const audit = await db.admin.query(`SELECT detail FROM shared.audit_event WHERE tenant_id = $1 AND action = 'context.projection.rebuild'`, [w.tenantId]);
  assert.equal(audit.rows.length, 1);
  assert.deepEqual(audit.rows[0].detail.kinds, ['comms.delivery']);
});

test('who is served from a projection: only someone with every permission and every branch; others are read live with their own scope, or denied', async () => {
  const w = await seedWorld(db, { code: 'cp4' });
  await run(w, (tx) => refreshProjections(tx));
  const el = (who: Who, kind: Parameters<typeof projectedElement>[2], source?: 'auto' | 'live') => run(w, (tx) => projectedElement(tx, who, kind, source));

  assert.equal((await el(owner(), 'finance.payables')).provenance.mode, 'PROJECTION');
  const live = await el(owner(), 'finance.payables', 'live');
  assert.equal(live.provenance.mode, 'LIVE', 'a live read can always be asked for before a decision');
  assert.match(live.notes.join(' '), /live read requested/);

  const scoped = await el({ ...owner(), scope: [w.branchId] }, 'finance.payables');
  assert.equal(scoped.provenance.mode, 'LIVE', 'the whole-franchise projection is never given to a branch-limited person');
  assert.match(scoped.notes.join(' '), /limited to your branches/);
  const recon = await el({ ...owner(), scope: [w.branchId] }, 'finance.reconciliation');
  assert.equal(recon.status, 'DENIED');
  assert.match(recon.notes.join(' '), /all branches/);

  const noFinance = await el({ ...owner(), perms: ['reports.sales'] }, 'finance.position');
  assert.equal(noFinance.status, 'DENIED');
  assert.match(noFinance.notes.join(' '), /reports\.receivables and reports\.financial/);
  assert.equal(noFinance.data, null);
  assert.equal((await el({ ...owner(), perms: ['reports.financial'] }, 'payroll.outlook')).status, 'DENIED');

  // the combined context carries all of them and says which came from where
  const ctx = await run(w, (tx) => businessContext(tx, owner(), {}));
  const kinds = ctx.elements.map((e) => e.id);
  for (const k of PROJECTED_KINDS) assert.ok(kinds.includes(k), k);
  const modes = Object.fromEntries(ctx.elements.map((e) => [e.id, e.provenance.mode]));
  assert.equal(modes['finance.position'], 'PROJECTION');
  assert.equal(modes['sales.performance'], 'LIVE');
});

test('another franchise has its own projections and sees none of these; the table refuses an OK row without data', async () => {
  const a = await seedWorld(db, { code: 'cp5a' });
  const b = await seedWorld(db, { code: 'cp5b' });
  await run(a, (tx) => refreshProjections(tx));
  const seenByB = await run(b, (tx) => projectionStatus(tx));
  assert.ok(
    seenByB.every((s) => s.status === 'MISSING'),
    'nothing of franchise A is visible to B',
  );
  const el = await run(b, (tx) => projectedElement(tx, owner(), 'finance.payables'));
  assert.equal(el.provenance.mode, 'LIVE', 'B has no projection yet, so its read is live and says so');
  assert.match(el.notes.join(' '), /not built yet/);
  assert.equal(Number((await db.admin.query(`SELECT count(*) FROM reporting.context_projection WHERE tenant_id = $1`, [b.tenantId])).rows[0].count), 0);
  await assert.rejects(
    db.admin.query(`INSERT INTO reporting.context_projection (tenant_id, kind, status, projection_version) VALUES ($1, 'comms.delivery', 'OK', 1)`, [
      a.tenantId,
    ]),
    /context_projection_ok_has_data|violates/,
  );
});
