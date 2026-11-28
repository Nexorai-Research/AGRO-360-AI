import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { evaluateAlerts, listAlerts, runIntegrityChecks } from '#integration';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import { ASSISTANT_INTEGRITY_CHECKS } from '../../modules/ai/src/application/assistant-integrity.ts';

// WP-T3b technical final fixes, phase 2: the monitoring CONSUMER of "EXECUTED without execute_ok". The check runs in the platform's existing integrity run (UC-400), which records a
// CRITICAL finding per proposal and raises the existing integrity alert. Every case runs as the application role in a job-like context (no person) on a disposable database.
let db: TestDb;
let w: World;
let w2: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'mon1' });
  w2 = await seedWorld(db, { code: 'mon2' });
});
after(async () => {
  await db.drop();
});
const KEY = 'ai.assistant_executed_without_execute_ok';
const P = { name: 'Monitor Person', mobile: '9123456789' };
const asPerson = <T>(world: World, actor: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...world.ctx, actorId: actor }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
    return fn(tx);
  });
const EV = `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`;
async function make(world: World, actor: string, to: 'PENDING' | 'APPROVED' | 'EXECUTED' | 'REJECTED' = 'APPROVED'): Promise<string> {
  const id = uuidv7();
  await asPerson(world, actor, async (tx) => {
    await tx.query(
      `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at)
       VALUES (shared.current_tenant(), $1, $2, 'typed', 'customer.create', $3::jsonb, $4, '{"rows":[["Name","Monitor Person"]]}', 1, 'p', now() + interval '10 minutes')`,
      [id, actor, JSON.stringify(P), payloadHash(P)],
    );
    await tx.query(EV, [id, 'propose', null, 'PENDING', actor, null]);
    if (to === 'PENDING') return;
    if (to === 'REJECTED') {
      await tx.query(`UPDATE ai.assistant_write_proposal SET state='REJECTED', version=version+1 WHERE id=$1`, [id]);
      await tx.query(EV, [id, 'cancel', 'PENDING', 'REJECTED', actor, null]);
      return;
    }
    await tx.query(`UPDATE ai.assistant_write_proposal SET state='APPROVED', approved_at=now(), version=version+1 WHERE id=$1`, [id]);
    await tx.query(EV, [id, 'approve', 'PENDING', 'APPROVED', actor, null]);
    if (to === 'EXECUTED') {
      await tx.query(`UPDATE ai.assistant_write_proposal SET state='EXECUTED', executed_at=now(), domain_ref='cust-ref-1', version=version+1 WHERE id=$1`, [
        id,
      ]);
      await tx.query(EV, [id, 'execute_ok', 'APPROVED', 'EXECUTED', actor, null]); // after the transition, as the application writes it
    }
  });
  return id;
}
/** A defect that reached the database despite the commit-time check: the table owner of this DISPOSABLE database switches that check off for one statement. */
async function executeWithoutEvent(id: string): Promise<void> {
  const c = await db.admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`ALTER TABLE ai.assistant_write_proposal DISABLE TRIGGER assistant_write_proposal_executed_has_event`);
    await c.query(`UPDATE ai.assistant_write_proposal SET state='EXECUTED', executed_at=now(), domain_ref='cust-ref-2', version=version+1 WHERE id=$1`, [id]);
    await c.query(`ALTER TABLE ai.assistant_write_proposal ENABLE TRIGGER assistant_write_proposal_executed_has_event`);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
}
const runChecks = (world: World) => withTenant(db.app, { ...world.ctx, actorId: null }, (tx) => runIntegrityChecks(tx, 'MANUAL', ASSISTANT_INTEGRITY_CHECKS));
const openFindings = async (world: World) =>
  (
    await db.admin.query<{ subject: string; severity: string; detail: Record<string, unknown> }>(
      `SELECT subject, severity, detail FROM integration.integrity_finding WHERE tenant_id = $1 AND check_key = $2 AND status <> 'RESOLVED' ORDER BY subject`,
      [world.tenantId, KEY],
    )
  ).rows;

test('MC1 nothing to report: executed proposals with their event, and proposals in every other state (pending, approved, rejected), give no finding', async () => {
  await make(w, uuidv7(), 'EXECUTED');
  await make(w, uuidv7(), 'PENDING');
  await make(w, uuidv7(), 'APPROVED');
  await make(w, uuidv7(), 'REJECTED');
  const r = await runChecks(w);
  assert.deepEqual(r.failedChecks, [], 'the check itself ran');
  assert.deepEqual(await openFindings(w), []);
});

test('MC2 EXECUTED without execute_ok gives ONE critical finding with only the id and the time (no payload, person, name, mobile or business reference); an unrelated event does not satisfy it', async () => {
  const id = await make(w, uuidv7(), 'APPROVED'); // it has propose and approve events, but no execute_ok
  await executeWithoutEvent(id);
  await runChecks(w);
  const f = await openFindings(w);
  assert.deepEqual(
    f.map((x) => [x.subject, x.severity]),
    [[`assistant proposal ${id}`, 'CRITICAL']],
  );
  assert.deepEqual(Object.keys(f[0]!.detail), ['executedAt']);
  const text = JSON.stringify(f);
  for (const leak of ['Monitor Person', '9123456789', 'cust-ref-2', 'payload', 'actor']) assert.equal(text.includes(leak), false, leak);
  // a second run does not duplicate it
  await runChecks(w);
  assert.equal((await openFindings(w)).length, 1);
});

test('MC3 the event of ANOTHER proposal does not count, a second execute_ok cannot be added (no duplicate path to a false negative), and the finding closes by itself once the event exists', async () => {
  const owner = uuidv7();
  const lonely = await make(w, owner, 'APPROVED');
  await executeWithoutEvent(lonely);
  const ok = await make(w, uuidv7(), 'EXECUTED');
  await runChecks(w);
  const subjects = (await openFindings(w)).map((x) => x.subject);
  assert.ok(subjects.includes(`assistant proposal ${lonely}`));
  assert.equal(subjects.includes(`assistant proposal ${ok}`), false);
  const okOwner = (await db.admin.query(`SELECT actor_id FROM ai.assistant_write_proposal WHERE id=$1`, [ok])).rows[0]!.actor_id as string;
  await assert.rejects(
    asPerson(w, okOwner, (tx) => tx.query(EV, [ok, 'execute_ok', 'APPROVED', 'EXECUTED', okOwner, null])),
    /DUPLICATE|duplicate|23505/,
  );
  // the owner records the missing event (a person fixes the record; the platform never repairs it): the next run closes the finding
  await asPerson(w, owner, (tx) => tx.query(EV, [lonely, 'execute_ok', 'APPROVED', 'EXECUTED', owner, null]));
  const r = await runChecks(w);
  assert.ok(r.autoResolved >= 1);
  assert.equal((await openFindings(w)).map((x) => x.subject).includes(`assistant proposal ${lonely}`), false);
});

test("MC4 tenant isolation: a defect in one franchise appears only in that franchise's findings", async () => {
  const id = await make(w2, uuidv7(), 'APPROVED');
  await executeWithoutEvent(id);
  await runChecks(w);
  await runChecks(w2);
  assert.equal(
    (await openFindings(w)).some((x) => x.subject.endsWith(id)),
    false,
  );
  assert.deepEqual(
    (await openFindings(w2)).map((x) => x.subject),
    [`assistant proposal ${id}`],
  );
});

test('MC5 a rolled-back transaction leaves nothing to report; concurrent executions with their events give no finding', async () => {
  const actor = uuidv7();
  const id = await make(w2, actor, 'APPROVED');
  await assert.rejects(
    asPerson(w2, actor, (tx) =>
      tx.query(`UPDATE ai.assistant_write_proposal SET state='EXECUTED', executed_at=now(), domain_ref='x', version=version+1 WHERE id=$1`, [id]),
    ),
    /execute_ok/,
    'EXECUTED without the event does not commit',
  );
  const ids = await Promise.all(Array.from({ length: 6 }, () => make(w2, uuidv7(), 'EXECUTED')));
  await runChecks(w2);
  const subjects = (await openFindings(w2)).map((x) => x.subject);
  for (const x of [id, ...ids]) assert.equal(subjects.includes(`assistant proposal ${x}`), false, x);
});

test('MC6 invalid actor context: a hostile person or service setting before the run neither hides a finding nor survives the check (the previous settings are put back)', async () => {
  const id = await make(w, uuidv7(), 'APPROVED');
  await executeWithoutEvent(id);
  const after = await withTenant(db.app, { ...w.ctx, actorId: null }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true), set_config('app.assistant_service', 'retention', true)`, [uuidv7()]);
    const r = await runIntegrityChecks(tx, 'MANUAL', ASSISTANT_INTEGRITY_CHECKS);
    const s = (
      await tx.query<{ a: string; s: string }>(`SELECT current_setting('app.actor_id', true) AS a, current_setting('app.assistant_service', true) AS s`)
    ).rows[0]!;
    return { r, s };
  });
  assert.deepEqual(after.r.failedChecks, []);
  assert.equal(after.s.s, 'retention', 'the caller\'s own setting is back, not the check\'s "sweep"');
  assert.ok((await openFindings(w)).some((x) => x.subject === `assistant proposal ${id}`));
  // and without any setting at all (a plain job) the check still sees the franchise's rows and leaves no service mode behind
  const plain = await withTenant(db.app, { ...w.ctx, actorId: null }, async (tx) => {
    await runIntegrityChecks(tx, 'MANUAL', ASSISTANT_INTEGRITY_CHECKS);
    return (await tx.query<{ s: string | null }>(`SELECT current_setting('app.assistant_service', true) AS s`)).rows[0]!.s;
  });
  assert.ok(plain === '' || plain === null);
});

test('MC7 the consumer reaches the existing alert: an open critical finding raises the INTEGRITY_CRITICAL alert of the franchise', async () => {
  const id = await make(w, uuidv7(), 'APPROVED');
  await executeWithoutEvent(id);
  await runChecks(w);
  const alerts = await withTenant(db.app, { ...w.ctx, actorId: null }, async (tx) => {
    await evaluateAlerts(tx);
    return listAlerts(tx, 'OPEN');
  });
  assert.ok(
    alerts.some((a) => (a as { kind?: string }).kind === 'INTEGRITY_CRITICAL'),
    JSON.stringify(alerts).slice(0, 300),
  );
});
