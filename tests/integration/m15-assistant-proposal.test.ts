import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';

// WP-T3b migration 0100 against a real PostgreSQL: one open proposal per person, forward-only states, an immutable snapshot (except the retention strip), no DELETE, an append-only
// transition log, row-level security between franchises, and (since the hardening of 2026-11-25) between people. Every statement of a person runs with that person bound the way the
// application does it (`app.actor_id`, transaction-local); the person policies themselves are tested in m15-assistant-proposal-rls.test.ts.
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

/** Runs as `actor`: the transaction carries the person, as the application functions arrange it. */
const as = <T>(world: World, actor: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...world.ctx, actorId: actor }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
    return fn(tx);
  });
const sqlState = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
const PAYLOAD = { name: 'Ramesh', mobile: '9876543210' };
const HASH = payloadHash(PAYLOAD);
const insertSql = `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, target_ref, branch_id, payload, payload_hash, display, tier, tool_version, policy_version, state, expires_at)
       VALUES (shared.current_tenant(), $1, $2, 'model', 'customer.create', NULL, NULL, $3::jsonb, $4, '{"rows":[["Name","Ramesh"]]}', NULL, 1, 'p1', 'PENDING', now() + interval '10 minutes')`;
async function propose(world: World, actor: string): Promise<string> {
  const id = uuidv7();
  await as(world, actor, (tx) => tx.query(insertSql, [id, actor, JSON.stringify(PAYLOAD), HASH]));
  return id;
}
/** The owner moves a proposal; `extra` adds columns to the same UPDATE. */
// Since 0101 an EXECUTED proposal must have its `execute_ok` event when the transaction commits, so a move to EXECUTED writes that event in the same transaction, as the application does.
const move = (world: World, actor: string, id: string, to: string, extra = '') =>
  as(world, actor, async (tx) => {
    const r = await tx.query(`UPDATE ai.assistant_write_proposal SET state = $2, version = version + 1 ${extra} WHERE id = $1`, [id, to]);
    if (to === 'EXECUTED' && r.rowCount === 1)
      await tx.query(
        `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id) VALUES (shared.current_tenant(), $1, 'execute_ok', 'APPROVED', 'EXECUTED', $2)`,
        [id, actor],
      );
    return r;
  });
const stateOf = (id: string) =>
  db.admin.query<{ state: string }>(`SELECT state FROM ai.assistant_write_proposal WHERE id = $1`, [id]).then((r) => r.rows[0]?.state);

test('one open proposal per person, enforced by the database; a closed one frees the slot; another person is not affected', async () => {
  const me = uuidv7();
  const first = await propose(w, me);
  assert.equal(await sqlState(propose(w, me)), 'DUPLICATE', 'a second open proposal of the same person is refused');
  await move(w, me, first, 'APPROVED', ', approved_at = now()');
  assert.equal(await sqlState(propose(w, me)), 'DUPLICATE', 'APPROVED counts as open');
  assert.equal(await sqlState(propose(w, uuidv7())), 'OK', 'another person');
  await move(w, me, first, 'SUPERSEDED');
  assert.equal(await sqlState(propose(w, me)), 'OK', 'after supersession a new one may be made');
});

test('states move forward only: PENDING to APPROVED to EXECUTED; skipping, reopening and leaving a closed state are refused', async () => {
  const me = uuidv7();
  const id = await propose(w, me);
  assert.equal(await sqlState(move(w, me, id, 'EXECUTED')), '23000', 'execute needs an approval first');
  assert.equal(await sqlState(move(w, me, id, 'FAILED')), '23000');
  await move(w, me, id, 'APPROVED', ', approved_at = now()');
  assert.equal(await sqlState(move(w, me, id, 'PENDING')), '23000', 'no way back');
  await move(w, me, id, 'EXECUTED', ", executed_at = now(), domain_ref = 'rcpt-1'");
  for (const s of ['PENDING', 'APPROVED', 'FAILED', 'REJECTED', 'EXPIRED', 'SUPERSEDED'])
    assert.equal(await sqlState(move(w, me, id, s)), '23000', `EXECUTED cannot become ${s}`);
  assert.equal(await stateOf(id), 'EXECUTED');
  assert.equal(
    await sqlState(as(w, me, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET domain_ref = 'other' WHERE id = $1`, [id]))),
    '23000',
    'a closed proposal does not change',
  );
});

test('the stored proposal cannot be altered: hash, payload, display, actor, action, branch, expiry', async () => {
  const me = uuidv7();
  const id = await propose(w, me);
  const upd = (set: string) => sqlState(as(w, me, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET ${set} WHERE id = $1`, [id])));
  assert.equal(await upd(`payload_hash = '${'b'.repeat(64)}'`), '23000');
  assert.equal(await upd(`payload = '{"name":"Other"}'`), '23000');
  assert.equal(await upd(`display = '{}'`), '23000');
  assert.equal(
    await upd(`actor_id = gen_random_uuid()`),
    '23000',
    'moving a row to another person is refused (the trigger first; the person policy would too)',
  );
  assert.equal(await upd(`action = 'receipt.create'`), '23000');
  assert.equal(await upd(`branch_id = gen_random_uuid()`), '23000');
  assert.equal(await upd(`expires_at = now() + interval '1 day'`), '23000');
  assert.equal(
    await upd(`tenant_id = '${w2.tenantId}'`),
    '23000',
    'moving a row to another franchise is refused (the trigger first; the tenant policy would too)',
  );
  assert.equal(await upd(`state = 'PENDING'`), 'OK', 'an update that changes nothing is allowed');
});

test('retention strip: only on a closed proposal, only together with redacted_at, and only once', async () => {
  const me = uuidv7();
  const open = await propose(w, me);
  const strip = (id: string, extra = ', redacted_at = now()') =>
    sqlState(
      as(w, me, (tx) =>
        tx.query(
          `UPDATE ai.assistant_write_proposal SET payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}' ${extra} WHERE id = $1`,
          [id],
        ),
      ),
    );
  assert.equal(await strip(open), '23000', 'an open proposal is never stripped');
  await move(w, me, open, 'EXPIRED');
  assert.equal(await strip(open, ''), '23000', 'without redacted_at it is refused');
  assert.equal(await strip(open), 'OK');
  assert.equal(await strip(open), '23000', 'already redacted');
  const r = await db.admin.query(`SELECT payload, payload_hash, redacted_at IS NOT NULL AS done FROM ai.assistant_write_proposal WHERE id = $1`, [open]);
  assert.deepEqual(
    r.rows[0],
    { payload: {}, payload_hash: HASH, done: true },
    'the hash stays, the personal fields are gone (this payload held nothing but personal fields)',
  );
});

test('the application role cannot delete a proposal; the transition log is append-only', async () => {
  const me = uuidv7();
  const id = await propose(w, me);
  assert.equal(await sqlState(as(w, me, (tx) => tx.query(`DELETE FROM ai.assistant_write_proposal WHERE id = $1`, [id]))), '42501');
  const ev = (event: string) =>
    as(w, me, (tx) =>
      tx.query(
        `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id) VALUES (shared.current_tenant(), $1, $2, NULL, 'PENDING', $3)`,
        [id, event, me],
      ),
    );
  assert.equal(await sqlState(ev('propose')), 'OK');
  assert.equal(
    await sqlState(as(w, me, (tx) => tx.query(`UPDATE ai.assistant_write_proposal_event SET event = 'x' WHERE proposal_id = $1`, [id]))),
    '42501',
    'no UPDATE grant (and the trigger would refuse it anyway)',
  );
  assert.equal(await sqlState(as(w, me, (tx) => tx.query(`DELETE FROM ai.assistant_write_proposal_event WHERE proposal_id = $1`, [id]))), '42501');
  assert.equal(
    await sqlState(
      as(w, me, (tx) =>
        tx.query(`INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event) VALUES (shared.current_tenant(), $1, 'x')`, [uuidv7()]),
      ),
    ),
    '23000',
    'a log row of an unknown kind for a proposal the person cannot see is refused (since 0101 the event guard answers first; before it the policy answered 42501: nothing is written either way)',
  );
});

test('row-level security: another franchise sees nothing and cannot write into this one', async () => {
  const me = uuidv7();
  const mine = await propose(w, me);
  const theirs = await as(w2, me, (tx) => tx.query(`SELECT id FROM ai.assistant_write_proposal WHERE id = $1`, [mine]));
  assert.equal(theirs.rowCount, 0);
  assert.equal(
    await sqlState(
      as(w2, me, (tx) => tx.query(insertSql.replace('shared.current_tenant()', `'${w.tenantId}'`), [uuidv7(), me, JSON.stringify(PAYLOAD), HASH])),
    ),
    '42501',
    'a row for another franchise is refused by the policy',
  );
  const mineVisible = await as(w, me, (tx) => tx.query(`SELECT id FROM ai.assistant_write_proposal WHERE id = $1`, [mine]));
  assert.equal(mineVisible.rowCount, 1);
});

test('shape checks: bad tier, origin, action, state, hash and an expiry before creation are refused', async () => {
  const valid = (over: Record<string, string> = {}) => {
    const cols: Record<string, string> = {
      tenant_id: `'${w.tenantId}'`,
      actor_id: 'gen_random_uuid()',
      origin: `'typed'`,
      action: `'customer.create'`,
      payload: `'${JSON.stringify(PAYLOAD)}'`,
      payload_hash: `'${HASH}'`,
      display: `'{"rows":[["Name","x"]]}'`,
      tool_version: '1',
      policy_version: `'p1'`,
      expires_at: `now() + interval '10 minutes'`,
      ...over,
    };
    return sqlState(db.admin.query(`INSERT INTO ai.assistant_write_proposal (${Object.keys(cols).join(', ')}) VALUES (${Object.values(cols).join(', ')})`));
  };
  assert.equal(await valid(), 'OK', 'the control row is accepted');
  assert.equal(await valid({ tier: `'T9'` }), '23514');
  assert.equal(await valid({ origin: `'robot'` }), '23514');
  assert.equal(await valid({ action: `'stock.adjust'` }), '23514');
  assert.equal(await valid({ state: `'DONE'` }), '23000', 'the insert guard refuses it first');
  assert.equal(
    await valid({ created_at: `now() + interval '1 hour'` }),
    '23000',
    'a created_at that is not the database time is refused by the insert guard (N6)',
  );
  assert.equal(await valid({ expires_at: `now() - interval '1 minute'` }), '23514', 'expiry before creation');
  assert.equal(await valid({ payload_hash: `'xyz'` }), '23000', 'the insert guard refuses a hash that is not the payload hash');
});
