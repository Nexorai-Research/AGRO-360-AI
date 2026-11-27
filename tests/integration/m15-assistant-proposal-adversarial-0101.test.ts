import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';

// WP-T3b: the second, adversarial pass over migration 0101. These cases were written AFTER the fix, from the attacker's side, and were not used to build it. Same rules as before: the caller is
// the application role; where a case needs the table owner it says so (disposable database only). A case that "works" for the attacker is labelled as the documented residual R1, not as security.
let db: TestDb;
let w: World;
let other: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'adv1' });
  other = await seedWorld(db, { code: 'adv2' });
});
after(async () => {
  await db.drop();
});
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
const run = <T>(world: World, o: { actor?: string; service?: string }, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...world.ctx, actorId: o.actor ?? null }, async (tx) => {
    if (o.actor) await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [o.actor]);
    if (o.service) await tx.query(`SELECT set_config('app.actor_id', '', true), set_config('app.assistant_service', $1, true)`, [o.service]);
    return fn(tx);
  });
const P = { name: 'Adversary', mobile: '9000000000' };
async function make(world: World, actor: string, approved = false): Promise<string> {
  const id = uuidv7();
  await run(world, { actor }, async (tx) => {
    await tx.query(
      `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at)
       VALUES (shared.current_tenant(), $1, $2, 'typed', 'customer.create', $3::jsonb, $4, '{"rows":[["a","b"]]}', 1, 'p', now() + interval '10 minutes')`,
      [id, actor, JSON.stringify(P), payloadHash(P)],
    );
    if (approved) await tx.query(`UPDATE ai.assistant_write_proposal SET state='APPROVED', approved_at=now(), version=version+1 WHERE id=$1`, [id]);
  });
  return id;
}
const EV = `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`;

test('A1 an event cannot be written ahead of its transition, nor claim a transition that did not happen', async () => {
  const me = uuidv7();
  const id = await make(w, me, true); // APPROVED
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(EV, [id, 'execute_ok', 'APPROVED', 'EXECUTED', me, null]))),
    '23000',
    'execute_ok while still APPROVED',
  );
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(EV, [id, 'cancel', 'APPROVED', 'REJECTED', me, null]))),
    '23000',
    'cancel while still APPROVED',
  );
  assert.equal(await code(run(w, { actor: me }, (tx) => tx.query(EV, [id, 'supersede', 'PENDING', 'SUPERSEDED', me, null]))), '23000');
  const events = await db.admin.query(`SELECT 1 FROM ai.assistant_write_proposal_event WHERE proposal_id = $1`, [id]);
  assert.equal(events.rowCount, 0);
});

test("A2 a person cannot write an event as somebody else, for somebody else's proposal, or in another franchise", async () => {
  const me = uuidv7();
  const victim = uuidv7();
  const mine = await make(w, me);
  const theirs = await make(w, victim);
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(EV, [theirs, 'approve_refused', 'PENDING', 'PENDING', me, 'X']))),
    '23000',
    "somebody else's proposal is invisible to me",
  );
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(EV, [mine, 'approve_refused', 'PENDING', 'PENDING', victim, 'X']))),
    '23000',
    'naming the victim as the actor',
  );
  assert.equal(
    await code(run(other, { actor: me }, (tx) => tx.query(EV, [mine, 'approve_refused', 'PENDING', 'PENDING', me, 'X']))),
    '23000',
    'another franchise',
  );
  assert.equal((await db.admin.query(`SELECT 1 FROM ai.assistant_write_proposal_event WHERE proposal_id IN ($1,$2)`, [mine, theirs])).rowCount, 0);
});

test('A3 one closing event per proposal even across different kinds, and the deferred execute_ok check cannot be satisfied by an event of another proposal', async () => {
  const me = uuidv7();
  const a = await make(w, me, true);
  await run(w, { actor: me }, async (tx) => {
    await tx.query(`UPDATE ai.assistant_write_proposal SET state='REJECTED', version=version+1 WHERE id=$1`, [a]);
    await tx.query(EV, [a, 'cancel', 'APPROVED', 'REJECTED', me, null]);
  });
  // a second, different closing kind for the same proposal
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(EV, [a, 'supersede', 'APPROVED', 'SUPERSEDED', me, null]))),
    '23000',
    'wrong state for the kind',
  );
  // execute_ok of ANOTHER proposal does not satisfy the check for this one
  const mine = uuidv7();
  const x = await make(w, mine, true);
  const y = await make(w, uuidv7(), true);
  const yActor = (await db.admin.query(`SELECT actor_id FROM ai.assistant_write_proposal WHERE id=$1`, [y])).rows[0]!.actor_id as string;
  const c = await code(
    run(w, { actor: mine }, async (tx) => {
      await tx.query(`UPDATE ai.assistant_write_proposal SET state='EXECUTED', executed_at=now(), domain_ref='r', version=version+1 WHERE id=$1`, [x]);
      // an event for a proposal that is not mine (invisible) is refused; none for x exists
      await tx.query(EV, [y, 'execute_ok', 'APPROVED', 'EXECUTED', mine, null]);
    }),
  );
  assert.equal(c, '23000');
  assert.equal(
    (await db.admin.query(`SELECT state FROM ai.assistant_write_proposal WHERE id IN ($1,$2) ORDER BY state`, [x, y])).rows.map((r) => r.state).join(),
    'APPROVED,APPROVED',
  );
  void yActor;
});

test('A4 the application role cannot switch the checks off: no replica role, no trigger disabling, no function replacement, no own function shadowing now()/clock_timestamp()', async () => {
  const me = uuidv7();
  const id = await make(w, me, true);
  assert.equal(await code(run(w, { actor: me }, (tx) => tx.query(`SET session_replication_role = replica`))), '42501');
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(`ALTER TABLE ai.assistant_write_proposal DISABLE TRIGGER assistant_write_proposal_guard`))),
    '42501',
  );
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(`ALTER TABLE ai.assistant_write_proposal DISABLE TRIGGER assistant_write_proposal_executed_has_event`))),
    '42501',
  );
  assert.equal(
    await code(
      run(w, { actor: me }, (tx) =>
        tx.query(`CREATE OR REPLACE FUNCTION ai.assistant_write_proposal_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`),
      ),
    ),
    '42501',
  );
  assert.equal(
    await code(
      run(w, { actor: me }, (tx) =>
        tx.query(`CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz LANGUAGE sql AS $$ SELECT '1999-01-01'::timestamptz $$`),
      ),
    ),
    '42501',
    'no CREATE on public',
  );
  assert.equal(
    await code(
      run(w, { actor: me }, (tx) =>
        tx.query(`CREATE OR REPLACE FUNCTION pg_temp.clock_timestamp() RETURNS timestamptz LANGUAGE sql AS $$ SELECT '1999-01-01'::timestamptz $$`),
      ),
    ),
    'OK',
    'a temp function is allowed to exist ...',
  );
  // ... but a hostile search_path cannot make the guard use it: the guard pins pg_catalog first, so approving an expired proposal is still refused
  const expired = await make(w, uuidv7());
  await db.admin.query(`ALTER TABLE ai.assistant_write_proposal DISABLE TRIGGER assistant_write_proposal_guard`);
  await db.admin.query(
    `UPDATE ai.assistant_write_proposal SET created_at = created_at - interval '2 hours', expires_at = expires_at - interval '2 hours' WHERE id = $1`,
    [expired],
  );
  await db.admin.query(`ALTER TABLE ai.assistant_write_proposal ENABLE TRIGGER assistant_write_proposal_guard`);
  const owner = (await db.admin.query(`SELECT actor_id FROM ai.assistant_write_proposal WHERE id=$1`, [expired])).rows[0]!.actor_id as string;
  const c = await code(
    run(w, { actor: owner }, async (tx) => {
      await tx.query(`CREATE OR REPLACE FUNCTION pg_temp.clock_timestamp() RETURNS timestamptz LANGUAGE sql AS $$ SELECT '1999-01-01'::timestamptz $$`);
      await tx.query(`SET LOCAL search_path = pg_temp, public`);
      await tx.query(`UPDATE ai.assistant_write_proposal SET state='APPROVED', approved_at=now(), version=version+1 WHERE id=$1`, [expired]);
    }),
  );
  assert.equal(c, '23000', 'the hostile search_path did not change the guard');
  void id;
});

test('A5 concurrency: eight parallel approvals of one proposal give exactly one winner, and eight parallel approve events exactly one row', async () => {
  const me = uuidv7();
  const id = await make(w, me);
  const tries = await Promise.all(
    Array.from({ length: 8 }, () =>
      run(
        w,
        { actor: me },
        async (tx) =>
          (
            await tx.query(`UPDATE ai.assistant_write_proposal SET state='APPROVED', approved_at=now(), version=version+1 WHERE id=$1 AND state='PENDING'`, [
              id,
            ])
          ).rowCount,
      ),
    ),
  );
  assert.equal(tries.filter((n) => n === 1).length, 1, 'exactly one approval took effect');
  const ev = await Promise.all(
    Array.from({ length: 8 }, () => code(run(w, { actor: me }, (tx) => tx.query(EV, [id, 'approve', 'PENDING', 'APPROVED', me, null])))),
  );
  assert.equal(ev.filter((c) => c === 'OK').length, 1);
  assert.ok(
    ev.filter((c) => c !== 'OK').every((c) => c === 'DUPLICATE'),
    JSON.stringify(ev),
  );
});

test("A6 R1 residual, restated for 0101: a caller that can run arbitrary SQL AND names the owner can still write the owner's well-formed events (the checks bound what the log can say, they do not authenticate the caller)", async () => {
  const owner = uuidv7();
  const id = await make(w, owner, true);
  const spoofer = uuidv7();
  const asOwner = await run(w, { actor: spoofer }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [owner]); // the spoof
    await tx.query(`UPDATE ai.assistant_write_proposal SET state='REJECTED', version=version+1 WHERE id=$1`, [id]);
    return (await tx.query(EV, [id, 'cancel', 'APPROVED', 'REJECTED', owner, null])).rowCount;
  });
  assert.equal(asOwner, 1, "SPOOF (documented residual R1): with the owner's identity the caller makes a consistent cancel");
  // what it still cannot do: say something inconsistent, or rewrite history
  assert.equal(
    await code(run(w, { actor: owner }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal_event SET event='approve' WHERE proposal_id=$1`, [id]))),
    '42501',
  );
  assert.equal(
    await code(run(w, { actor: owner }, (tx) => tx.query(EV, [id, 'execute_ok', 'APPROVED', 'EXECUTED', owner, null]))),
    '23000',
    'a closed proposal cannot be given a contradicting event',
  );
});
