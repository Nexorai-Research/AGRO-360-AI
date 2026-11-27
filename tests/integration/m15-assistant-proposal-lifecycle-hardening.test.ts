import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import { expireStaleAssistantProposals } from '../../modules/ai/src/application/assistant-proposals.ts';
import { ageProposal } from '../helpers/assistant-proposal-time.ts';
import { FILE_0101 } from '../helpers/assistant-proposal-0101.ts';

// WP-T3b, migration 0101 (Prompt 03J findings M2, M3, M4, L1, L2, L3 and R1 condition 4). Every case runs as the application role unless it says "table owner" (a disposable test database only).
let db: TestDb;
let w: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'lh1' });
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
const PAYLOAD = { name: 'Hardening Test', mobile: '9876543210' };
const INSERT = (expires: string) =>
  `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at)
   VALUES (shared.current_tenant(), $1, $2, 'model', 'customer.create', $3::jsonb, $4, '{"rows":[["Name","Hardening Test"]]}', 1, 'p1', ${expires})`;
async function make(actor: string, o: { approved?: boolean; ttl?: string } = {}): Promise<string> {
  const id = uuidv7();
  await run(w, { actor }, async (tx) => {
    await tx.query(INSERT(`now() + interval '${o.ttl ?? '10 minutes'}'`), [id, actor, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)]);
    if (o.approved) await tx.query(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`, [id]);
  });
  return id;
}
const rowOf = async (id: string) => (await db.admin.query(`SELECT * FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rows[0]!;
const EVENT = `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id)
  VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, 'req-1')`;
const ev = (actor: string, id: string, kind: string, from: string | null, to: string | null, failure: string | null = null, as: string | null = actor) =>
  code(run(w, { actor }, (tx) => tx.query(EVENT, [id, kind, from, to, as, failure])));
const setState = (actor: string, id: string, sql: string) =>
  run(w, { actor }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET ${sql}, version = version + 1 WHERE id = $1`, [id]));

// ------------------------------------------------------------------------------------------------ L1, L2: the real clock

test('L1 a long transaction cannot approve after the wall-clock expiry (the database judges by clock_timestamp, not by the transaction start)', async () => {
  const me = uuidv7();
  const id = await make(me, { ttl: '1 second' });
  const c = await code(
    run(w, { actor: me }, async (tx) => {
      await tx.query(`SELECT pg_sleep(1.6)`); // the transaction started while the proposal was live; now() is still that start
      await tx.query(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`, [id]);
    }),
  );
  assert.equal(c, '23000');
  assert.equal((await rowOf(id)).state, 'PENDING', 'nothing was approved');
});

test('L2 an expired proposal cannot be executed: the refusal rolls the whole transaction back, so a business write made before it is not kept; a live one still executes', async () => {
  const me = uuidv7();
  const id = await make(me, { approved: true, ttl: '1 second' });
  const c = await code(
    run(w, { actor: me }, async (tx) => {
      await tx.query(`SELECT pg_sleep(1.6)`);
      await tx.query(
        `UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = now(), domain_ref = 'cust-1', version = version + 1 WHERE id = $1`,
        [id],
      );
      await tx.query(EVENT, [id, 'execute_ok', 'APPROVED', 'EXECUTED', me, null]);
    }),
  );
  assert.equal(c, '23000');
  assert.equal((await rowOf(id)).state, 'APPROVED', 'still approved, never executed');
  const live = uuidv7();
  const lid = await make(live, { approved: true });
  assert.equal(
    await code(
      run(w, { actor: live }, async (tx) => {
        await tx.query(
          `UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = now(), domain_ref = 'cust-2', version = version + 1 WHERE id = $1`,
          [lid],
        );
        await tx.query(EVENT, [lid, 'execute_ok', 'APPROVED', 'EXECUTED', live, null]);
      }),
    ),
    'OK',
  );
  assert.equal((await rowOf(lid)).state, 'EXECUTED');
});

// ------------------------------------------------------------------------------------------------ L3

test('L3 a closed proposal accepts no update at all (not even a version bump), except the one redaction, after which it is frozen again', async () => {
  const me = uuidv7();
  const id = await make(me);
  await setState(me, id, `state = 'REJECTED'`);
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET version = version + 5 WHERE id = $1`, [id]))),
    '23000',
    'a version-only update of a closed proposal',
  );
  // the one allowed change still works
  assert.equal(
    await code(
      run(w, { actor: me }, (tx) =>
        tx.query(
          `UPDATE ai.assistant_write_proposal SET payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}'::jsonb, redacted_at = now(), version = version + 1 WHERE id = $1`,
          [id],
        ),
      ),
    ),
    'OK',
  );
  assert.equal(
    await code(run(w, { actor: me }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET version = version + 1 WHERE id = $1`, [id]))),
    '23000',
    'frozen after redaction',
  );
  // an OPEN proposal is not affected by L3
  const open = await make(uuidv7());
  const who = (await rowOf(open)).actor_id as string;
  assert.equal(
    await code(run(w, { actor: who }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET version = version + 1 WHERE id = $1`, [open]))),
    'OK',
  );
});

// ------------------------------------------------------------------------------------------------ M3: every event kind is validated

test('M3.1 lookalike and unknown event kinds are refused (exact match only)', async () => {
  const me = uuidv7();
  const id = await make(me);
  for (const kind of ['Expire', 'EXPIRE', 'expire ', ' expire', 'expire​', 'propose2', 'x', '', 'approve ']) {
    assert.equal(await ev(me, id, kind, null, 'PENDING'), '23000', JSON.stringify(kind));
  }
  assert.equal(await code(run(w, { actor: me }, (tx) => tx.query(EVENT, [id, null, null, 'PENDING', me, null]))), '23000', 'a NULL kind');
});

test("M3.2 each kind must fit the proposal: the new state is the proposal's own state, from/to and the failure code fit the kind, the actor is the person, the time is the database time", async () => {
  const me = uuidv7();
  const id = await make(me); // PENDING
  assert.equal(await ev(me, id, 'propose', null, 'PENDING'), 'OK');
  assert.equal(await ev(me, id, 'propose', null, 'PENDING'), 'DUPLICATE', 'a second propose event');
  // wrong new state (the proposal is PENDING, the event claims APPROVED)
  assert.equal(await ev(me, id, 'approve', 'PENDING', 'APPROVED'), '23000', 'claims a transition that has not happened');
  assert.equal(await ev(me, id, 'execute_ok', 'APPROVED', 'EXECUTED'), '23000');
  assert.equal(await ev(me, id, 'cancel', 'PENDING', 'REJECTED'), '23000', 'cancel recorded before the proposal is rejected');
  assert.equal(await ev(me, id, 'approve_refused', 'PENDING', 'PENDING', null), '23000', 'a refusal needs its failure code');
  assert.equal(await ev(me, id, 'approve_refused', 'PENDING', 'PENDING', 'PAYLOAD_CHANGED'), 'OK');
  assert.equal(await ev(me, id, 'propose', null, 'PENDING', 'SOMETHING', me), '23000', 'a propose event has no failure code');
  assert.equal(await ev(me, id, 'approve_refused', 'PENDING', 'PENDING', 'X', uuidv7()), '23000', 'a person cannot name another person');
  assert.equal(await ev(me, id, 'approve_refused', 'PENDING', 'PENDING', 'X', null), '23000', 'the actor cannot be left out on the owner path');
  // time is the database time
  assert.equal(
    await code(
      run(w, { actor: me }, (tx) =>
        tx.query(
          `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, at)
                  VALUES (shared.current_tenant(), $1, 'approve_refused', 'PENDING', 'PENDING', $2, 'X', now() - interval '3 days')`,
          [id, me],
        ),
      ),
    ),
    '23000',
    'a caller-chosen time',
  );
  // the real transitions, in the order the application writes them
  await setState(me, id, `state = 'APPROVED', approved_at = now()`);
  assert.equal(await ev(me, id, 'approve', 'PENDING', 'APPROVED'), 'OK');
  assert.equal(await ev(me, id, 'approve', 'PENDING', 'APPROVED'), 'DUPLICATE', 'a second approve event');
  await setState(me, id, `state = 'FAILED', failure_code = 'X'`);
  assert.equal(await ev(me, id, 'execute_fail', 'APPROVED', 'FAILED', null), '23000', 'execute_fail needs a failure code');
  assert.equal(await ev(me, id, 'execute_fail', 'APPROVED', 'FAILED', 'X'), 'OK');
  assert.equal(await ev(me, id, 'cancel', 'APPROVED', 'FAILED', null), '23000', 'cancel must end in REJECTED');
  assert.equal(await ev(me, id, 'execute_fail', 'APPROVED', 'FAILED', 'Y'), 'DUPLICATE', 'one closing event per proposal');
});

test('M3.3 a service (sweep) still writes only the expiry event; it cannot write any other kind, and cannot write an owner-style event either', async () => {
  const me = uuidv7();
  const id = await make(me);
  const svc = (kind: string, from: string | null, to: string | null) =>
    code(run(w, { service: 'sweep' }, (tx) => tx.query(EVENT, [id, kind, from, to, null, null])));
  for (const k of ['propose', 'approve', 'cancel', 'execute_ok', 'execute_fail', 'approve_refused', 'Expire'])
    assert.equal(await svc(k, 'PENDING', 'EXPIRED'), '23000', k);
});

// ------------------------------------------------------------------------------------------------ R1 condition 4

test('R1c4.1 an EXECUTED proposal must have its execute_ok event at COMMIT; the view lists any that slipped through', async () => {
  const me = uuidv7();
  const id = await make(me, { approved: true });
  assert.equal(
    await code(
      run(w, { actor: me }, (tx) =>
        tx.query(`UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = now(), domain_ref = 'c1', version = version + 1 WHERE id = $1`, [
          id,
        ]),
      ),
    ),
    '23000',
    'EXECUTED without the event does not commit',
  );
  assert.equal((await rowOf(id)).state, 'APPROVED');
  // the event may come after the update inside the same transaction (the application's order)
  assert.equal(
    await code(
      run(w, { actor: me }, async (tx) => {
        await tx.query(
          `UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = now(), domain_ref = 'c1', version = version + 1 WHERE id = $1`,
          [id],
        );
        await tx.query(EVENT, [id, 'execute_ok', 'APPROVED', 'EXECUTED', me, null]);
      }),
    ),
    'OK',
  );
  const view = (actor: string) => run(w, { actor }, (tx) => tx.query(`SELECT proposal_id FROM ai.assistant_write_proposal_executed_without_event`));
  assert.equal((await view(me)).rowCount, 0, 'nothing to alert on');
  // a defect that bypasses the deferred check (table owner of a disposable database switches it off for one statement): the view shows it, and only to a caller who may see the row
  const other = uuidv7();
  const bad = await make(other, { approved: true });
  const c = await db.admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`ALTER TABLE ai.assistant_write_proposal DISABLE TRIGGER assistant_write_proposal_executed_has_event`);
    await c.query(`UPDATE ai.assistant_write_proposal SET state = 'EXECUTED', executed_at = now(), domain_ref = 'ghost', version = version + 1 WHERE id = $1`, [
      bad,
    ]);
    await c.query(`ALTER TABLE ai.assistant_write_proposal ENABLE TRIGGER assistant_write_proposal_executed_has_event`);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  assert.deepEqual(
    (await view(other)).rows.map((r) => r.proposal_id),
    [bad],
    'the owner of the row sees it through the view',
  );
  assert.equal((await view(me)).rowCount, 0, 'another person does not (security_invoker: the view obeys row security)');
});

// ------------------------------------------------------------------------------------------------ M4: the sweep cannot be starved

test('M4 two poisoned rows no longer use up a limited sweep: the valid proposals behind them expire in the same run, the bad ones are reported, a repeat is idempotent', async () => {
  const w2 = await seedWorld(db, { code: 'lh2' });
  const run2 = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(db.app, { ...w2.ctx, actorId: null }, fn);
  const mk = async (actor: string, by: string) => {
    const id = uuidv7();
    await withTenant(db.app, { ...w2.ctx, actorId: actor }, async (tx) => {
      await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      await tx.query(INSERT(`now() + interval '10 minutes'`), [id, actor, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)]);
    });
    await ageProposal(db.admin, id, by);
    return id;
  };
  const bad1 = await mk(uuidv7(), '5 hours'); // oldest first: they come first in the sweep order
  const bad2 = await mk(uuidv7(), '4 hours');
  const good1 = await mk(uuidv7(), '2 hours');
  const good2 = await mk(uuidv7(), '1 hour');
  const planter = await db.admin.connect();
  try {
    await planter.query('BEGIN');
    await planter.query(`ALTER TABLE ai.assistant_write_proposal_event DISABLE TRIGGER assistant_write_proposal_event_guard`);
    for (const id of [bad1, bad2])
      await planter.query(
        `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id, at)
         VALUES ($1, $2, 'expire', 'PENDING', 'EXPIRED', $3, 'FORGED', 'forged', now() - interval '5 days')`,
        [w2.tenantId, id, uuidv7()],
      );
    await planter.query(`ALTER TABLE ai.assistant_write_proposal_event ENABLE TRIGGER assistant_write_proposal_event_guard`);
    await planter.query('COMMIT');
  } finally {
    planter.release();
  }
  const r = await run2((tx) => expireStaleAssistantProposals(tx, Date.now(), 2));
  assert.equal(r.expired, 2, 'limit 2 counts proposals EXPIRED, not rows looked at');
  assert.deepEqual(r.failed.map((f) => f.id).sort(), [bad1, bad2].sort());
  assert.ok(r.failed.every((f) => f.code === '23505'));
  assert.equal((await rowOf(good1)).state, 'EXPIRED');
  assert.equal((await rowOf(good2)).state, 'EXPIRED');
  assert.equal((await rowOf(bad1)).state, 'PENDING', 'the poisoned proposal itself was rolled back, not half-expired');
  const again = await run2((tx) => expireStaleAssistantProposals(tx, Date.now(), 2));
  assert.deepEqual([again.expired, again.failed.length], [0, 2], 'idempotent, the failures stay visible');
});

// ------------------------------------------------------------------------------------------------ M2: the migration refuses to run over a forged log

test('M2 the migration refuses to run when the log already holds a forged, lookalike or duplicated row (the owner must decide first)', async () => {
  const sql = readFileSync(FILE_0101, 'utf8');
  const m = /DO \$\$[\s\S]*?END \$\$;/.exec(sql);
  assert.ok(m, 'the precheck block is the first statement of the file');
  assert.ok(sql.indexOf(m![0]) < sql.indexOf('CREATE UNIQUE INDEX'), 'it runs before anything is created');
  // a separate disposable database, so the planted rows (the log is immutable) never leak into the other tests
  const solo = await createTestDb();
  try {
    const sw = await seedWorld(solo, { code: 'm2a' });
    const proposal = uuidv7();
    const actor = uuidv7();
    await withTenant(solo.app, { ...sw.ctx, actorId: actor }, async (tx) => {
      await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
      await tx.query(INSERT(`now() + interval '10 minutes'`), [proposal, actor, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)]);
    });
    // the clean database passes the check
    await solo.admin.query(m![0]);
    const plant = async (kind: string, from: string, to: string) => {
      const c = await solo.admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(`ALTER TABLE ai.assistant_write_proposal_event DISABLE TRIGGER assistant_write_proposal_event_guard`);
        await c.query(
          `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, correlation_id) VALUES ($1, $2, $3, $4, $5, $6, 'legacy')`,
          [sw.tenantId, proposal, kind, from, to, actor],
        );
        await c.query(`ALTER TABLE ai.assistant_write_proposal_event ENABLE TRIGGER assistant_write_proposal_event_guard`);
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    };
    await plant('Expire', 'PENDING', 'EXPIRED'); // a lookalike kind
    assert.match(await code(solo.admin.query(m![0])), /migration 0101 refused|23000/);
    const e = await solo.admin.query(m![0]).then(
      () => 'OK',
      (x: Error) => x.message,
    );
    assert.match(e, /migration 0101 refused: 1 assistant_write_proposal_event row/);
  } finally {
    await solo.drop();
  }
});
