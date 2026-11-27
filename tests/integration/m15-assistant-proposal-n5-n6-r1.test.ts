import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import type { PoolConfig } from 'pg';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import { approveAssistantProposal, expireStaleAssistantProposals, proposeAssistantWrite } from '../../modules/ai/src/application/assistant-proposals.ts';
import type { ProposalCaller } from '../../modules/ai/src/application/assistant-proposals.ts';
import { ageProposal } from '../helpers/assistant-proposal-time.ts';

// WP-T3b Prompt 03I. N5: an `expire` log row is accepted only as the record of a proposal that is already expired, so nobody can poison the sweep, and the sweep isolates each proposal anyway.
// N6: the birth time of a proposal is the database clock. R1: what the transaction-local actor and service settings do and do NOT protect against, tested adversarially as the application role.
let db: TestDb;
let w: World;
let w2: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'nr1' });
  w2 = await seedWorld(db, { code: 'nr2' });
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
/** One transaction as the application role: tenant like `withTenant`, then optionally a person and/or a service mode. */
const run = <T>(world: World, o: { actor?: string; service?: string }, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...world.ctx, actorId: o.actor ?? null }, async (tx) => {
    if (o.actor) await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [o.actor]);
    if (o.service) await tx.query(`SELECT set_config('app.actor_id', '', true), set_config('app.assistant_service', $1, true)`, [o.service]);
    return fn(tx);
  });
const PAYLOAD = { name: 'Trust Test', mobile: '9876543210' };
const caller: ProposalCaller = { permissions: ['ai.assistant.use', 'customer.create', 'receipt.create'], branchScope: [] };
const INSERT = (created: string, expires: string) =>
  `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, created_at, expires_at)
   VALUES (shared.current_tenant(), $1, $2, 'model', 'customer.create', $3::jsonb, $4, '{"rows":[["Name","Trust Test"]]}', 1, 'p1', ${created}, ${expires})`;
/** A live proposal born now; `aged` ages it by an hour (the equivalent of waiting), `approved` approves it first. */
async function make(world: World, actor: string, o: { aged?: boolean; approved?: boolean } = {}): Promise<string> {
  const id = uuidv7();
  await run(world, { actor }, async (tx) => {
    await tx.query(INSERT('now()', `now() + interval '10 minutes'`), [id, actor, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)]);
    if (o.approved) await tx.query(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`, [id]);
  });
  if (o.aged) await ageProposal(db.admin, id);
  return id;
}
const rowOf = async (id: string) => (await db.admin.query(`SELECT * FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rows[0]!;
const events = async (id: string) =>
  (await db.admin.query(`SELECT * FROM ai.assistant_write_proposal_event WHERE proposal_id = $1 ORDER BY at, id`, [id])).rows;
const EXPIRE_EVENT = `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id, at)
  VALUES (shared.current_tenant(), $1, 'expire', $2, 'EXPIRED', $3, $4, $5, __AT__)`;

// ------------------------------------------------------------------------------------------------ N5

test('N5.1 the 03H attack is closed: a forged expiry event on a still-open proposal is refused for the owner, for a service and for the table owner', async () => {
  const poisoner = uuidv7();
  const open = await make(w, poisoner, { aged: true });
  const forged = [open, 'APPROVED', uuidv7(), 'FORGED', 'forged', `now() - interval '5 days'`];
  assert.equal(
    await code(run(w, { actor: poisoner }, (tx) => tx.query(EXPIRE_EVENT.replace('__AT__', forged[5] as string), forged.slice(0, 5)))),
    '23000',
    'owner path, forged row',
  );
  // even a perfectly formed row is refused while the proposal is still open: an expiry is recorded after the transition, never ahead of it
  const clean = [open, 'PENDING', poisoner, null, 'req-1'];
  assert.equal(
    await code(run(w, { actor: poisoner }, (tx) => tx.query(EXPIRE_EVENT.replace('__AT__', 'now()'), clean))),
    '23000',
    'owner path, well-formed row for an OPEN proposal',
  );
  assert.equal(
    await code(
      run(w, { service: 'sweep' }, (tx) => tx.query(EXPIRE_EVENT.replace('__AT__', 'now()'), [open, 'PENDING', null, null, 'job:assistant.proposal.expire'])),
    ),
    '23000',
    'service, before the transition',
  );
  assert.equal(
    await code(
      db.admin.query(EXPIRE_EVENT.replace('shared.current_tenant()', `'${w.tenantId}'`).replace('__AT__', 'now()'), [open, 'PENDING', null, null, 'x']),
    ),
    '23000',
    'the table owner too: the guard is a trigger',
  );
  assert.deepEqual(await events(open), [], 'nothing was written');
});

test('N5.2 an owner expiry event is accepted only in its true form: the real previous state, no failure code, the database time, the owner as actor', async () => {
  const me = uuidv7();
  const other = uuidv7();
  const pending = await make(w, me, { aged: true });
  const approved = await make(w, other, { aged: true, approved: true });
  const expire = (who: string, id: string) =>
    run(w, { actor: who }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [id]));
  await expire(me, pending);
  await expire(other, approved);
  const ev = (who: string, id: string, from: string, actor: string | null, failure: string | null, at: string) =>
    code(run(w, { actor: who }, (tx) => tx.query(EXPIRE_EVENT.replace('__AT__', at), [id, from, actor, failure, 'req-9'])));
  assert.equal(await ev(me, pending, 'APPROVED', me, null, 'now()'), '23000', 'a forged previous state');
  assert.equal(await ev(other, approved, 'PENDING', other, null, 'now()'), '23000', 'a forged previous state (approved proposal claimed pending)');
  assert.equal(await ev(me, pending, 'PENDING', other, null, 'now()'), '23000', 'another person as actor');
  assert.equal(await ev(me, pending, 'PENDING', null, null, 'now()'), '23000', 'no actor on a person path');
  assert.equal(await ev(me, pending, 'PENDING', me, 'FORGED', 'now()'), '23000', 'a failure code');
  assert.equal(await ev(me, pending, 'PENDING', me, null, `now() - interval '5 days'`), '23000', 'a past timestamp');
  assert.equal(await ev(me, pending, 'PENDING', me, null, `now() + interval '1 day'`), '23000', 'a future timestamp');
  assert.equal(await ev(me, pending, 'PENDING', me, null, 'now()'), 'OK', 'the true form');
  assert.equal(await ev(other, approved, 'APPROVED', other, null, 'now()'), 'OK', 'the true form for an approved proposal');
  assert.equal(await ev(me, pending, 'PENDING', me, null, 'now()'), 'DUPLICATE', 'one expiry event per proposal (the kernel names the unique violation)');
  assert.equal((await events(pending)).length, 1);
});

test("N5.3 a person cannot write an expiry event for another person's proposal or for another franchise", async () => {
  const me = uuidv7();
  const stranger = uuidv7();
  const mine = await make(w, me, { aged: true });
  await run(w, { actor: me }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [mine]));
  const attempt = (world: World, who: string) =>
    code(run(world, { actor: who }, (tx) => tx.query(EXPIRE_EVENT.replace('__AT__', 'now()'), [mine, 'PENDING', who, null, 'r'])));
  assert.notEqual(await attempt(w, stranger), 'OK', 'another person in the same franchise');
  assert.notEqual(await attempt(w2, me), 'OK', 'the same person id in another franchise');
  assert.deepEqual(await events(mine), []);
});

test('N5.4 availability: one proposal the database refuses does not stop the sweep; it is returned as failed, rolled back whole, and the others expire', async () => {
  const a = uuidv7();
  const b = uuidv7();
  const c = uuidv7();
  const good1 = await make(w2, a, { aged: true });
  const bad = await make(w2, b, { aged: true });
  const good2 = await make(w2, c, { aged: true, approved: true });
  // Legacy or corrupt data (for example rows written before this guard existed): a stale expiry event for an open proposal. The guard now makes it impossible to write, so it is planted as the
  // table owner of this disposable database with the event trigger switched off for that one statement.
  const planter = await db.admin.connect();
  try {
    await planter.query('BEGIN');
    await planter.query(`ALTER TABLE ai.assistant_write_proposal_event DISABLE TRIGGER assistant_write_proposal_event_guard`);
    await planter.query(
      `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id, at)
       VALUES ($1, $2, 'expire', 'PENDING', 'EXPIRED', $3, 'FORGED', 'forged', now() - interval '5 days')`,
      [w2.tenantId, bad, uuidv7()],
    );
    await planter.query(`ALTER TABLE ai.assistant_write_proposal_event ENABLE TRIGGER assistant_write_proposal_event_guard`);
    await planter.query('COMMIT');
  } finally {
    planter.release();
  }
  const r = await run(w2, {}, (tx) => expireStaleAssistantProposals(tx, Date.now()));
  assert.equal(r.expired, 2, 'the two valid proposals expired');
  assert.equal(r.failed.length, 1, 'the poisoned one is surfaced, not swallowed');
  assert.equal(r.failed[0]!.id, bad);
  assert.equal(r.failed[0]!.code, '23505', 'with the database reason (unique violation)');
  assert.deepEqual([(await rowOf(good1)).state, (await rowOf(good2)).state], ['EXPIRED', 'EXPIRED']);
  assert.equal((await rowOf(bad)).state, 'PENDING', 'the failed proposal was rolled back whole: no half state');
  assert.equal((await rowOf(bad)).version, 1, 'and its version did not move');
  assert.equal((await events(bad)).length, 1, 'only the planted row exists: the failed attempt wrote nothing');
  assert.equal((await events(good1)).length, 1);
  assert.equal((await events(good2)).length, 1);
  assert.equal((await events(good2))[0]!.from_state, 'APPROVED');
  // repeating is safe: the good ones are not touched again, the bad one fails the same way
  const again = await run(w2, {}, (tx) => expireStaleAssistantProposals(tx, Date.now()));
  assert.deepEqual([again.expired, again.failed.length], [0, 1], 'idempotent: nothing is expired twice, the failure is still reported');
  assert.equal((await events(good1)).length, 1);
});

test('N5.5 the sweep does not hide a security refusal: a proposal the database refuses to expire is reported with its code, and the transaction as a whole still commits the valid ones', async () => {
  const me = uuidv7();
  const ok = await make(w, me, { aged: true });
  const r = await run(w, {}, (tx) => expireStaleAssistantProposals(tx, Date.now()));
  assert.ok(r.expired >= 1);
  assert.equal((await rowOf(ok)).state, 'EXPIRED');
  // no failure for a clean batch: the result is the evidence that nothing was skipped
  assert.deepEqual(r.failed, []);
});

// ------------------------------------------------------------------------------------------------ N6

const insertAs = (world: World, actor: string, created: string, expires: string, id = uuidv7()) =>
  code(run(world, { actor }, (tx) => tx.query(INSERT(created, expires), [id, actor, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)])));

test('N6.1 the birth time is the database clock: a future, a past or any other created_at is refused, whatever the window around it', async () => {
  const me = uuidv7();
  assert.equal(
    await insertAs(w, me, `now() + interval '10 years'`, `now() + interval '10 years' + interval '10 minutes'`),
    '23000',
    'the 03H case: ten years ahead',
  );
  assert.equal(await insertAs(w, me, `now() + interval '1 second'`, `now() + interval '10 minutes'`), '23000', 'one second ahead');
  assert.equal(await insertAs(w, me, `now() - interval '1 second'`, `now() + interval '10 minutes'`), '23000', 'one second behind');
  assert.equal(await insertAs(w, me, `now() - interval '1 hour'`, `now() - interval '50 minutes'`), '23000', 'an already expired window');
  assert.equal(await insertAs(w, me, `clock_timestamp()`, `now() + interval '10 minutes'`), '23000', 'the statement clock is not the transaction time');
  assert.equal(await insertAs(w, me, `'2000-01-01'::timestamptz`, `'2000-01-01'::timestamptz + interval '1 minute'`), '23000', 'an arbitrary date');
  assert.equal(await insertAs(w, me, `now()`, `now() + interval '10 minutes'`), 'OK', 'the database time is accepted');
});

test('N6.2 the application never supplies created_at: the stored time is the database time, and the 10-minute lifetime is relative to it', async () => {
  const me = uuidv7();
  const T = Date.now() + 3 * 24 * 3600_000; // the application\'s own clock, three days ahead: it cannot move the stored times
  const v = await run(w, { actor: me }, (tx) =>
    proposeAssistantWrite(
      tx,
      caller,
      {
        origin: 'model',
        action: 'customer.create',
        payload: { name: 'Clock Test', mobile: '9876543210' },
        display: { rows: [['Name', 'Clock Test']] },
        toolVersion: 1,
        policyVersion: 'p1',
        chatReceiptLimit: 1000,
        writesEnabled: true,
      },
      T,
    ),
  );
  const r = (
    await db.admin.query(
      `SELECT created_at, expires_at, created_at = now() AS db_time_ish, extract(epoch FROM (expires_at - created_at)) AS secs FROM ai.assistant_write_proposal WHERE id = $1`,
      [v.id],
    )
  ).rows[0]!;
  const skew = Math.abs(new Date(r.created_at).getTime() - Date.now());
  assert.ok(skew < 60_000, `created_at is the real time (off by ${skew} ms), not the application clock three days ahead`);
  assert.equal(Number(r.secs), 600, 'ten minutes after creation, to the second');
});

test('N6.3 boundaries of the lifetime: later than creation, at most 15 minutes, exactly 15 minutes allowed', async () => {
  const me = uuidv7();
  const at = (e: string) => insertAs(w, uuidv7(), `now()`, e);
  assert.equal(await at(`now()`), '23514', 'not later than creation (equal)');
  assert.equal(await at(`now() - interval '1 microsecond'`), '23514', 'before creation');
  assert.equal(await at(`now() + interval '1 microsecond'`), 'OK', 'the smallest valid lifetime');
  assert.equal(await at(`now() + interval '15 minutes'`), 'OK', 'exactly the cap');
  assert.equal(await at(`now() + interval '15 minutes 1 microsecond'`), '23514', 'one microsecond over the cap');
  assert.equal(await at(`now() + interval '1 day'`), '23514');
  assert.equal(await at(`'infinity'::timestamptz`), '23514', 'infinity');
  void me;
});

test("N6.4 a stored proposal's times cannot be moved afterwards, by the owner or a service (they were immutable already)", async () => {
  const me = uuidv7();
  const id = await make(w, me);
  for (const set of [`created_at = now() + interval '1 hour'`, `expires_at = now() + interval '14 minutes'`, `created_at = now() - interval '1 hour'`]) {
    assert.equal(await code(run(w, { actor: me }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET ${set} WHERE id = $1`, [id]))), '23000', set);
    assert.equal(
      await code(run(w, { service: 'sweep' }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET ${set} WHERE id = $1`, [id]))),
      '23000',
      `service: ${set}`,
    );
  }
});

test('N6.5 expiry is judged by the database clock: a proposal that is not yet due is not expired by a service, however far ahead the application clock is', async () => {
  const me = uuidv7();
  const live = await make(w, me);
  const r = await run(w, {}, (tx) => expireStaleAssistantProposals(tx, Date.now() + 365 * 24 * 3600_000));
  assert.deepEqual(r.failed, []);
  assert.equal((await rowOf(live)).state, 'PENDING');
  assert.equal(
    await code(
      run(w, { service: 'sweep' }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [live])),
    ),
    '23000',
  );
});

test('N6.6 a normal proposal still works end to end: propose, approve (the approval time is the database time too)', async () => {
  const me = uuidv7();
  const v = await run(w, { actor: me }, (tx) =>
    proposeAssistantWrite(tx, caller, {
      origin: 'model',
      action: 'customer.create',
      payload: { name: 'Normal One', mobile: '9876543210' },
      display: { rows: [['Name', 'Normal One']] },
      toolVersion: 1,
      policyVersion: 'p1',
      chatReceiptLimit: 1000,
      writesEnabled: true,
    }),
  );
  assert.equal(v.state, 'PENDING');
  const a = await run(w, { actor: me }, (tx) =>
    approveAssistantProposal(tx, caller, v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true }),
  );
  assert.equal(a.status, 'approved');
});

// ------------------------------------------------------------------------------------------------ R1

test('R1.1 fail closed: with no actor and no service setting the application role sees and writes nothing', async () => {
  const me = uuidv7();
  const id = await make(w, me);
  assert.equal((await run(w, {}, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id]))).rowCount, 0);
  assert.equal(
    await code(run(w, {}, (tx) => tx.query(INSERT('now()', `now() + interval '10 minutes'`), [uuidv7(), me, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)]))),
    '42501',
    'insert refused by policy',
  );
  assert.equal((await run(w, {}, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET version = version WHERE id = $1`, [id]))).rowCount, 0);
  assert.equal(
    (await run(w, { actor: uuidv7() }, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id]))).rowCount,
    0,
    "another person's honest context sees nothing",
  );
});

test('R1.2 what the settings do NOT protect against (documented residual R1): arbitrary SQL under the application role can name any person or the service mode', async () => {
  const owner = uuidv7();
  const id = await make(w, owner, { approved: true });
  // actor spoofing
  const asOwner = await run(w, { actor: uuidv7() }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [owner]);
    return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rowCount;
  });
  assert.equal(asOwner, 1, 'SPOOF: actor setting chosen by the caller');
  // service spoofing
  const asService = await run(w, { actor: uuidv7(), service: 'sweep' }, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id]));
  assert.equal(asService.rowCount, 1, 'SPOOF: service mode entered by the caller reads every proposal of the franchise');
  // both at once: the person path wins, and it is the owner's own rights (still limited by the lifecycle triggers)
  const forge = (withEvent: boolean) =>
    withTenant(db.app, { ...w.ctx, actorId: null }, async (tx) => {
      await tx.query(`SELECT set_config('app.actor_id', $1, true), set_config('app.assistant_service', 'sweep', true)`, [owner]);
      const r = await tx.query(
        `UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = now(), domain_ref = 'INVENTED', version = version + 1 WHERE id = $1`,
        [id],
      );
      if (withEvent)
        await tx.query(
          `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id) VALUES (shared.current_tenant(), $1, 'execute_ok', 'APPROVED', 'EXECUTED', $2)`,
          [id, owner],
        );
      return r;
    });
  // since 0101 a bare forged EXECUTED does not commit: the matching execute_ok event is checked at COMMIT (R1 condition 4) ...
  assert.equal(await code(forge(false)), '23000', 'a forged EXECUTED without its execute_ok event is refused at commit');
  // ... but the same caller can write that event too: the residual is narrowed (two statements instead of one), not closed
  const both = await forge(true);
  assert.equal(both.rowCount, 1, "SPOOF: with both set, the caller has the owner's rights over that proposal");
  // the tenant setting is the same kind of setting: franchise isolation has the same trust model today
  const cross = await withTenant(db.app, { ...w2.ctx, actorId: null }, async (tx) => {
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.actor_id', $2, true)`, [w.tenantId, owner]);
    return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rowCount;
  });
  assert.equal(cross, 1, 'SPOOF: the franchise setting can also be chosen by the caller (the platform-wide tenant boundary has the same property)');
});

test('R1.3 what DOES hold even for arbitrary SQL under the application role: the lifecycle, the exact service limits, the log contract and the data shape', async () => {
  const owner = uuidv7();
  const open = await make(w, owner, { aged: true });
  // service mode alone (the spoofed one): bounded
  const svc = (sql: string, params: unknown[] = []) => code(run(w, { service: 'sweep' }, (tx) => tx.query(sql, params)));
  assert.equal(
    await svc(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`, [open]),
    '23000',
    'cannot approve',
  );
  assert.equal(
    await svc(`UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = now(), version = version + 1 WHERE id = $1`, [open]),
    '23000',
    'cannot execute',
  );
  assert.equal(await svc(`UPDATE ai.assistant_write_proposal SET payload = '{"name":"x"}' WHERE id = $1`, [open]), '23000', 'cannot rewrite the payload');
  assert.equal(await svc(`DELETE FROM ai.assistant_write_proposal WHERE id = $1`, [open]), '42501', 'cannot delete (no privilege)');
  assert.equal(await svc(`TRUNCATE ai.assistant_write_proposal`), '42501', 'cannot truncate (no privilege)');
  assert.equal(
    await svc(
      `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state) VALUES (shared.current_tenant(), $1, 'approve', 'PENDING', 'APPROVED')`,
      [open],
    ),
    '23000',
    'cannot forge another event kind',
  );
  // the owner path (spoofed or honest): cannot break the state machine, the hash, the times, or the log's immutability
  const own = (sql: string, params: unknown[] = []) => code(run(w, { actor: owner }, (tx) => tx.query(sql, params)));
  assert.equal(await own(`UPDATE ai.assistant_write_proposal SET payload_hash = repeat('a', 64) WHERE id = $1`, [open]), '23000');
  assert.equal(await own(`UPDATE ai.assistant_write_proposal SET expires_at = expires_at + interval '1 minute' WHERE id = $1`, [open]), '23000');
  assert.equal(await own(`UPDATE ai.assistant_write_proposal_event SET event = 'x'`), '42501', 'the log has no UPDATE privilege');
  assert.equal(await own(`DELETE FROM ai.assistant_write_proposal_event`), '42501', 'the log has no DELETE privilege');
});

test('R1.4 direct function calls: the helper functions are readable by the application role and change nothing; a role without access to the schema cannot call them', async () => {
  const me = uuidv7();
  const r = await run(w, { actor: me }, (tx) =>
    tx.query<{ a: string; s: string | null; h: string | null }>(
      `SELECT ai.assistant_write_proposal_actor()::text AS a, ai.assistant_write_proposal_service() AS s, ai.assistant_write_proposal_hash('{"a":"b"}'::jsonb) AS h`,
    ),
  );
  assert.equal(r.rows[0]!.a, me);
  assert.equal(r.rows[0]!.s, null);
  assert.match(r.rows[0]!.h!, /^[0-9a-f]{64}$/);
  // trigger functions cannot be called as plain functions
  assert.notEqual(await code(run(w, { actor: me }, (tx) => tx.query(`SELECT ai.assistant_write_proposal_guard()`))), 'OK');
  assert.notEqual(await code(run(w, { actor: me }, (tx) => tx.query(`SELECT ai.assistant_write_proposal_event_guard()`))), 'OK');
  // a role that is not the application role has no way in: no schema usage (so no function call) and no table rights. Checked from the catalog; PUBLIC stands for any other role.
  const pub = (
    await db.admin.query(
      `SELECT has_schema_privilege('public', 'ai', 'USAGE') AS schema_usage, has_table_privilege('public', 'ai.assistant_write_proposal', 'SELECT') AS t_sel,
              has_table_privilege('public', 'ai.assistant_write_proposal_event', 'INSERT') AS e_ins`,
    )
  ).rows[0]!;
  assert.deepEqual([pub.schema_usage, pub.t_sel, pub.e_ins], [false, false, false], 'PUBLIC: no schema usage and no table rights');
  // the other application roles of the platform have no rights on these tables either
  for (const role of ['agro_platform', 'agro_relay']) {
    const privs = (
      await db.admin.query(
        `SELECT has_table_privilege($1, 'ai.assistant_write_proposal', 'SELECT') AS s, has_table_privilege($1, 'ai.assistant_write_proposal_event', 'INSERT') AS i`,
        [role],
      )
    ).rows[0]!;
    assert.deepEqual([privs.s, privs.i], [false, false], role);
  }
});

test('R1.5 pooled connections: a transaction-local setting never reaches the next user; a session-level one planted by hostile SQL is overwritten by every application function', async () => {
  const me = uuidv7();
  const victim = uuidv7();
  const id = await make(w, victim);
  // a pool of ONE connection, so that every step provably runs on the same backend
  const o = (db.app as unknown as { options: PoolConfig }).options;
  const pool = new Pool({ host: o.host, port: o.port, user: 'agro_app', password: 'agro_app_dev', database: o.database, max: 1 });
  try {
    const pid = async () => Number((await pool.query(`SELECT pg_backend_pid() AS p`)).rows[0].p);
    const pid1 = await pid();
    // (a) transaction-local: gone after commit and after rollback
    for (const end of ['COMMIT', 'ROLLBACK']) {
      const c = await pool.connect();
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.assistant_service', 'sweep', true)`, [
        w.tenantId,
        victim,
      ]);
      await c.query(end);
      const left = (await c.query(`SELECT ai.assistant_write_proposal_actor() AS a, ai.assistant_write_proposal_service() AS s`)).rows[0];
      c.release();
      assert.deepEqual([left.a, left.s], [null, null], `after ${end}`);
    }
    assert.equal(await pid(), pid1, 'the same backend served every step');
    // (b) hostile SQL plants SESSION-level settings (is_local = false): they survive the end of the transaction on that connection. This is the residual.
    await pool.query(`SELECT set_config('app.actor_id', $1, false), set_config('app.assistant_service', 'sweep', false)`, [victim]);
    const planted = (await pool.query(`SELECT ai.assistant_write_proposal_actor()::text AS a, ai.assistant_write_proposal_service() AS s`)).rows[0];
    assert.deepEqual([planted.a, planted.s], [victim, 'sweep'], 'the planting works: a pooled connection can carry a hostile session setting');
    // an honest application call on that very connection: bindActor rewrites both settings in the transaction, so the caller is the token's person and not the service
    const mine = await withTenant(pool, { ...w.ctx, actorId: me }, (tx) =>
      proposeAssistantWrite(tx, caller, {
        origin: 'model',
        action: 'customer.create',
        payload: { name: 'Honest Call', mobile: '9876543210' },
        display: { rows: [['Name', 'Honest Call']] },
        toolVersion: 1,
        policyVersion: 'p1',
        chatReceiptLimit: 1000,
        writesEnabled: true,
      }),
    );
    assert.equal(await pid(), pid1, 'still the same backend');
    assert.equal((await rowOf(mine.id)).actor_id, me, "the proposal belongs to the token's person, not to the planted one");
    assert.equal((await rowOf(id)).state, 'PENDING', "the victim's proposal was untouched");
    assert.equal((await events(id)).length, 0, 'and nothing was logged for it');
  } finally {
    await pool.end();
  }
});

test('R1.6 the settings are not credentials: the actor value is also validated as a uuid, and anything else is nobody', async () => {
  const id = await make(w, uuidv7());
  for (const bad of ['', 'not-a-uuid', '00000000-0000-0000-0000-00000000000g', '*', `' OR 1=1 --`]) {
    const n = await withTenant(db.app, { ...w.ctx, actorId: null }, async (tx) => {
      await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [bad]);
      return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rowCount;
    });
    assert.equal(n, 0, `"${bad}" is nobody`);
  }
  for (const bad of ['', 'SWEEP', 'admin', 'sweep ', 'retention;']) {
    const n = await withTenant(db.app, { ...w.ctx, actorId: null }, async (tx) => {
      await tx.query(`SELECT set_config('app.assistant_service', $1, true)`, [bad]);
      return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rowCount;
    });
    assert.equal(n, 0, `service word "${bad}" is nothing`);
  }
});

test('N6.7 the database refuses to approve an expired proposal, whatever clock the application claims; a live one is approved', async () => {
  const me = uuidv7();
  const expired = await make(w, me, { aged: true });
  const approve = (id: string, who: string) =>
    code(
      run(w, { actor: who }, (tx) =>
        tx.query(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`, [id]),
      ),
    );
  assert.equal(await approve(expired, me), '23000', 'expired by the database clock');
  assert.equal((await rowOf(expired)).state, 'PENDING');
  const other = uuidv7();
  const live = await make(w, other);
  assert.equal(await approve(live, other), 'OK', 'live');
});
