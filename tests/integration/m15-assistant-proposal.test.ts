import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// WP-T3b migration 0099 against a real PostgreSQL: one open proposal per person, forward-only states, an immutable snapshot (except the retention strip), no DELETE, an append-only
// transition log, row-level security between franchises;.
let db: TestDb;
let w: World;
let w2: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'ap1' });
  w2 = await seedWorld(db, { code: 'ap2' });
});
after(async () => {
  await db.drop();
});

const HASH = 'a'.repeat(64);
const run = <T>(world: World, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, world.ctx, fn);
const sqlState = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
async function propose(world: World, actor: string, o: { state?: string } = {}): Promise<string> {
  const id = uuidv7();
  await run(world, (tx) =>
    tx.query(
      `INSERT INTO ai.assistant_proposal (tenant_id, id, actor_id, origin, action, target_ref, branch_id, payload, payload_hash, display, tier, tool_version, policy_version, state, expires_at)
       VALUES (shared.current_tenant(), $1, $2, 'model', 'receipt.create', $3, $4, '{"amount":"500.00","name":"Ramesh"}', $5, '{"rows":[["Customer","Ramesh"]]}', 'T3', 1, 'p1', $6, now() + interval '10 minutes')`,
      [id, actor, uuidv7(), world.branchId, HASH, o.state ?? 'PENDING'],
    ),
  );
  return id;
}
const move = (world: World, id: string, to: string, extra = '') =>
  run(world, (tx) => tx.query(`UPDATE ai.assistant_proposal SET state = $2, version = version + 1 ${extra} WHERE id = $1`, [id, to]));
const stateOf = (id: string) => db.admin.query<{ state: string }>(`SELECT state FROM ai.assistant_proposal WHERE id = $1`, [id]).then((r) => r.rows[0]?.state);

test('one open proposal per person, enforced by the database; a closed one frees the slot; another person is not affected', async () => {
  const me = uuidv7();
  const first = await propose(w, me);
  assert.equal(await sqlState(propose(w, me)), 'DUPLICATE', 'a second open proposal of the same person is refused');
  assert.equal(await sqlState(propose(w, me, { state: 'APPROVED' })), 'DUPLICATE', 'APPROVED counts as open');
  assert.equal(await sqlState(propose(w, uuidv7())), 'OK', 'another person');
  await move(w, first, 'SUPERSEDED');
  assert.equal(await sqlState(propose(w, me)), 'OK', 'after supersession a new one may be made');
});

test('states move forward only: PENDING to APPROVED to EXECUTED; skipping, reopening and leaving a closed state are refused', async () => {
  const id = await propose(w, uuidv7());
  assert.equal(await sqlState(move(w, id, 'EXECUTED')), '23000', 'execute needs an approval first');
  assert.equal(await sqlState(move(w, id, 'FAILED')), '23000');
  await move(w, id, 'APPROVED', ', approved_at = now()');
  assert.equal(await sqlState(move(w, id, 'PENDING')), '23000', 'no way back');
  await move(w, id, 'EXECUTED', ", executed_at = now(), domain_ref = 'rcpt-1'");
  for (const s of ['PENDING', 'APPROVED', 'FAILED', 'REJECTED', 'EXPIRED', 'SUPERSEDED'])
    assert.equal(await sqlState(move(w, id, s)), '23000', `EXECUTED cannot become ${s}`);
  assert.equal(await stateOf(id), 'EXECUTED');
  assert.equal(
    await sqlState(run(w, (tx) => tx.query(`UPDATE ai.assistant_proposal SET domain_ref = 'other' WHERE id = $1`, [id]))),
    '23000',
    'a closed proposal does not change',
  );
});

test('the stored proposal cannot be altered: hash, payload, display, actor, action, branch, expiry', async () => {
  const id = await propose(w, uuidv7());
  const upd = (set: string) => sqlState(run(w, (tx) => tx.query(`UPDATE ai.assistant_proposal SET ${set} WHERE id = $1`, [id])));
  assert.equal(await upd(`payload_hash = '${'b'.repeat(64)}'`), '23000');
  assert.equal(await upd(`payload = '{"amount":"999999.00"}'`), '23000');
  assert.equal(await upd(`display = '{}'`), '23000');
  assert.equal(await upd(`actor_id = gen_random_uuid()`), '23000');
  assert.equal(await upd(`action = 'customer.create'`), '23000');
  assert.equal(await upd(`branch_id = gen_random_uuid()`), '23000');
  assert.equal(await upd(`expires_at = now() + interval '1 day'`), '23000');
  assert.equal(await upd(`tenant_id = '${w2.tenantId}'`), '23000');
  assert.equal(await upd(`state = 'PENDING'`), 'OK', 'an update that changes nothing is allowed');
});

test('retention strip: only on a closed proposal, only together with redacted_at, and only once', async () => {
  const open = await propose(w, uuidv7());
  const strip = (id: string, extra = ', redacted_at = now()') =>
    sqlState(run(w, (tx) => tx.query(`UPDATE ai.assistant_proposal SET payload = '{"amount":"500.00"}', display = '{}' ${extra} WHERE id = $1`, [id])));
  assert.equal(await strip(open), '23000', 'an open proposal is never stripped');
  await move(w, open, 'EXPIRED');
  assert.equal(await strip(open, ''), '23000', 'without redacted_at it is refused');
  assert.equal(await strip(open), 'OK');
  assert.equal(await strip(open), '23000', 'already redacted');
  const r = await db.admin.query(`SELECT payload, payload_hash, redacted_at IS NOT NULL AS done FROM ai.assistant_proposal WHERE id = $1`, [open]);
  assert.deepEqual(r.rows[0], { payload: { amount: '500.00' }, payload_hash: HASH, done: true }, 'the hash stays, the personal fields are gone');
});

test('the application role cannot delete a proposal; the transition log is append-only', async () => {
  const id = await propose(w, uuidv7());
  assert.equal(await sqlState(run(w, (tx) => tx.query(`DELETE FROM ai.assistant_proposal WHERE id = $1`, [id]))), '42501');
  const ev = (event: string) =>
    run(w, (tx) =>
      tx.query(
        `INSERT INTO ai.assistant_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id) VALUES (shared.current_tenant(), $1, $2, NULL, 'PENDING', $3)`,
        [id, event, w.ctx.actorId],
      ),
    );
  assert.equal(await sqlState(ev('propose')), 'OK');
  assert.equal(
    await sqlState(run(w, (tx) => tx.query(`UPDATE ai.assistant_proposal_event SET event = 'x' WHERE proposal_id = $1`, [id]))),
    '42501',
    'no UPDATE grant (and the trigger would refuse it anyway)',
  );
  assert.equal(await sqlState(run(w, (tx) => tx.query(`DELETE FROM ai.assistant_proposal_event WHERE proposal_id = $1`, [id]))), '42501');
  assert.equal(
    await sqlState(
      run(w, (tx) => tx.query(`INSERT INTO ai.assistant_proposal_event (tenant_id, proposal_id, event) VALUES (shared.current_tenant(), $1, 'x')`, [uuidv7()])),
    ),
    'REFERENCE_NOT_FOUND',
    'the proposal must exist',
  );
});

test('row-level security: another franchise sees nothing and cannot write into this one', async () => {
  const mine = await propose(w, uuidv7());
  const theirs = await run(w2, (tx) => tx.query(`SELECT id FROM ai.assistant_proposal WHERE id = $1`, [mine]));
  assert.equal(theirs.rowCount, 0);
  assert.equal(
    await sqlState(
      run(w2, (tx) =>
        tx.query(
          `INSERT INTO ai.assistant_proposal (tenant_id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at) VALUES ($1, gen_random_uuid(), 'typed', 'customer.create', '{}', $2, '{}', 1, 'p1', now() + interval '1 minute')`,
          [w.tenantId, HASH],
        ),
      ),
    ),
    '42501',
    'a row for another franchise is refused by the policy',
  );
  const mineVisible = await run(w, (tx) => tx.query(`SELECT id FROM ai.assistant_proposal WHERE id = $1`, [mine]));
  assert.equal(mineVisible.rowCount, 1);
});

test('shape checks: bad hash, action, origin, tier, state and an expiry before creation are refused', async () => {
  const ins = (col: string, val: string) =>
    sqlState(
      db.admin.query(
        `INSERT INTO ai.assistant_proposal (tenant_id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at, ${col}) VALUES ($1, gen_random_uuid(), 'typed', 'customer.create', '{}', $2, '{}', 1, 'p1', now() + interval '1 minute', ${val})`,
        [w.tenantId, HASH],
      ),
    );
  assert.equal(await ins('tier', `'T9'`), '23514');
  assert.equal(await ins('state', `'DONE'`), '23514');
  assert.equal(await ins('created_at', `now() + interval '1 hour'`), '23514', 'expiry before creation');
  const bad = (set: string) =>
    sqlState(
      db.admin.query(
        `INSERT INTO ai.assistant_proposal (tenant_id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at) VALUES ($1, gen_random_uuid(), ${set}, '{}', $2, '{}', 1, 'p1', now() + interval '1 minute')`,
        [w.tenantId, HASH],
      ),
    );
  assert.equal(await bad(`'robot', 'customer.create'`), '23514');
  assert.equal(await bad(`'typed', 'stock.adjust'`), '23514');
  assert.equal(
    await sqlState(
      db.admin.query(
        `INSERT INTO ai.assistant_proposal (tenant_id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at) VALUES ($1, gen_random_uuid(), 'typed', 'customer.create', '{}', 'xyz', '{}', 1, 'p1', now() + interval '1 minute')`,
        [w.tenantId],
      ),
    ),
    '23514',
  );
});
