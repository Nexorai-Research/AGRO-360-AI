import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import {
  approveAssistantProposal,
  cancelAssistantProposal,
  executeAssistantProposal,
  expireStaleAssistantProposals,
  proposeAssistantWrite,
} from '../../modules/ai/src/application/assistant-proposals.ts';
import type { ProposalCaller, WritePort, WritePorts } from '../../modules/ai/src/application/assistant-proposals.ts';
import { ageProposal } from '../helpers/assistant-proposal-time.ts';
/** One sweep as the tests use it: no proposal may fail, and the count of expired ones is what they compare. */
const swept = (r: { expired: number; failed: unknown[] }): number => {
  assert.deepEqual(r.failed, [], 'no proposal failed in the sweep');
  return r.expired;
};

// WP-T3b, finding F2 of the pre-commit audit: service mode (the expiry sweep and the future retention job) is not a general bypass. On somebody else's proposal it may (1) expire an open
// proposal whose time has passed by the DATABASE clock, changing only `state` and `version` (+1), and (2) redact a closed one, changing only `payload`, `display`, `redacted_at` and `version`
// (+1). In the log it may record only the expiry it just made. These tests drive the trigger with plain SQL as the application role, then check the normal paths still work.
let db: TestDb;
let w: World;
let w2: World;
let w3: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'sm1' });
  w2 = await seedWorld(db, { code: 'sm2' });
  w3 = await seedWorld(db, { code: 'sm3' });
});
after(async () => {
  await db.drop();
});

const state = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
/** One transaction as the application role: tenant like `withTenant`, then a person, or a service mode, or nothing. */
const run = <T>(world: World, o: { actor?: string; service?: string }, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...world.ctx, actorId: o.actor ?? null }, async (tx) => {
    if (o.actor) await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [o.actor]);
    if (o.service) await tx.query(`SELECT set_config('app.actor_id', '', true), set_config('app.assistant_service', $1, true)`, [o.service]);
    return fn(tx);
  });
const PAYLOAD = { name: 'Service Test', mobile: '9876543210' };
const caller: ProposalCaller = { permissions: ['ai.assistant.use', 'customer.create', 'receipt.create'], branchScope: [] };
/** A proposal born one hour ago with ten minutes of life: it is open and its time has passed by the database clock. `live` makes one that is still inside its time. */
async function make(world: World, actor: string, o: { live?: boolean; state?: 'PENDING' | 'APPROVED' } = {}): Promise<string> {
  const id = uuidv7();
  await run(world, { actor }, async (tx) => {
    await tx.query(
      `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, created_at, expires_at)
       VALUES (shared.current_tenant(), $1, $2, 'model', 'customer.create', $3::jsonb, $4, '{"rows":[["Name","Service Test"]]}', 1, 'p1', now(), now() + interval '10 minutes')`,
      [id, actor, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)],
    );
    if (o.state === 'APPROVED')
      await tx.query(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`, [id]);
  });
  if (!o.live) await ageProposal(db.admin, id);
  return id;
}
/** A closed (REJECTED) proposal of `actor`, ready to be redacted. */
async function closed(world: World, actor: string, to = 'REJECTED'): Promise<string> {
  const id = await make(world, actor);
  await run(world, { actor }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = $2, version = version + 1 WHERE id = $1`, [id, to]));
  return id;
}
const sv = (world: World, sql: string, params: unknown[] = [], service = 'sweep') => state(run(world, { service }, (tx) => tx.query(sql, params)));
const row = async (id: string) => (await db.admin.query(`SELECT * FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rows[0]!;
const logOf = (id: string) =>
  db.admin
    .query<{ event: string }>(`SELECT event FROM ai.assistant_write_proposal_event WHERE proposal_id = $1 ORDER BY at, id`, [id])
    .then((r) => r.rows.map((e) => e.event));

test('1. a legitimate expiry succeeds: an open proposal past its time, state and version only, for a pending and an approved one', async () => {
  const a = uuidv7();
  const pending = await make(w, a);
  const b = uuidv7();
  const approved = await make(w, b, { state: 'APPROVED' });
  for (const id of [pending, approved]) {
    const before = await row(id);
    assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [id]), 'OK');
    const after = await row(id);
    assert.equal(after.state, 'EXPIRED');
    assert.equal(after.version, before.version + 1);
    for (const k of [
      'payload',
      'display',
      'actor_id',
      'tenant_id',
      'domain_ref',
      'failure_code',
      'superseded_by',
      'approved_at',
      'executed_at',
      'redacted_at',
      'created_at',
      'expires_at',
    ])
      assert.deepEqual(after[k], before[k], `${k} did not move`);
  }
});

test('2. an expiry that also forges anything else is refused: outcome fields, version, payload, display, identity, times', async () => {
  const forged: Array<[string, string]> = [
    ['domain_ref', `domain_ref = 'FAKE-REF'`],
    ['failure_code', `failure_code = 'FORGED'`],
    ['executed_at', `executed_at = now()`],
    ['approved_at', `approved_at = now()`],
    ['superseded_by', `superseded_by = gen_random_uuid()`],
    ['redacted_at', `redacted_at = now()`],
    ['payload', `payload = '{"name":"Other"}'`],
    ['display', `display = '{"rows":[["x","y"]]}'`],
    ['actor_id', `actor_id = gen_random_uuid()`],
    ['tenant_id', `tenant_id = '${w2.tenantId}'`],
    ['id', `id = gen_random_uuid()`],
    ['origin', `origin = 'typed'`],
    ['action', `action = 'receipt.create'`],
    ['payload_hash', `payload_hash = '${'d'.repeat(64)}'`],
    ['expires_at', `expires_at = now() + interval '1 hour'`],
    ['created_at', `created_at = now() - interval '2 hours'`],
  ];
  for (const [name, set] of forged) {
    const id = await make(w, uuidv7());
    assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1, ${set} WHERE id = $1`, [id]), '23000', name);
    assert.equal((await row(id)).state, 'PENDING', `${name}: nothing changed`);
  }
  const versions: Array<[string, string]> = [
    ['version 99', `version = 99`],
    ['version +2', `version = version + 2`],
    ['version unchanged', `version = version`],
    ['version lowered', `version = version - 1`],
  ];
  for (const [name, set] of versions) {
    const id = await make(w, uuidv7());
    assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', ${set} WHERE id = $1`, [id]), '23000', name);
  }
  const id = await make(w, uuidv7());
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED' WHERE id = $1`, [id]), '23000', 'no version step at all');
});

test('3. a proposal still inside its time cannot be expired by a service, whatever clock the caller claims', async () => {
  const a = uuidv7();
  const live = await make(w3, a, { live: true });
  assert.equal(await sv(w3, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [live]), '23000');
  assert.equal((await row(live)).state, 'PENDING');
  const n = await run(w3, {}, (tx) => expireStaleAssistantProposals(tx, Date.now() + 3600_000).then(swept));
  assert.equal(n, 0, 'even with an application clock an hour ahead, the sweep skips it (the database clock decides)');
  assert.equal((await row(live)).state, 'PENDING');
});

test('4. a legitimate redaction succeeds on a closed proposal: payload, display, redacted_at and version only', async () => {
  const a = uuidv7();
  const id = await closed(w, a);
  const before = await row(id);
  assert.equal(
    await sv(
      w,
      `UPDATE ai.assistant_write_proposal SET payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}', redacted_at = now(), version = version + 1 WHERE id = $1`,
      [id],
      'retention',
    ),
    'OK',
  );
  const after = await row(id);
  assert.deepEqual([after.state, after.version, after.payload_hash], [before.state, before.version + 1, before.payload_hash]);
  assert.ok(after.redacted_at);
  assert.deepEqual(after.payload, {}, 'the personal keys are gone, nothing replaced them');
  assert.deepEqual(after.display, {});
});

test('5. a redaction that also touches anything else is refused; redaction is only for closed proposals, only once', async () => {
  const base = `payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}', redacted_at = now()`;
  const extra: Array<[string, string]> = [
    ['version not stepped', `version = version`],
    ['version 99', `version = 99`],
    ['domain_ref', `version = version + 1, domain_ref = 'FAKE'`],
    ['failure_code', `version = version + 1, failure_code = 'FAKE'`],
    ['executed_at', `version = version + 1, executed_at = now()`],
    ['approved_at', `version = version + 1, approved_at = now()`],
    ['superseded_by', `version = version + 1, superseded_by = gen_random_uuid()`],
    ['state', `version = version + 1, state = 'EXECUTED'`],
    ['actor_id', `version = version + 1, actor_id = gen_random_uuid()`],
    ['payload_hash', `version = version + 1, payload_hash = '${'e'.repeat(64)}'`],
  ];
  for (const [name, set] of extra) {
    const id = await closed(w, uuidv7());
    assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${base}, ${set} WHERE id = $1`, [id], 'retention'), '23000', name);
    assert.equal((await row(id)).redacted_at, null, `${name}: not redacted`);
  }
  const open = await make(w, uuidv7());
  assert.equal(
    await sv(w, `UPDATE ai.assistant_write_proposal SET ${base}, version = version + 1 WHERE id = $1`, [open], 'retention'),
    '23000',
    'an open proposal is never redacted',
  );
  const done = await closed(w, uuidv7());
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${base}, version = version + 1 WHERE id = $1`, [done], 'retention'), 'OK');
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${base}, version = version + 1 WHERE id = $1`, [done], 'retention'), '23000', 'only once');
  const noStamp = await closed(w, uuidv7());
  assert.equal(
    await sv(
      w,
      `UPDATE ai.assistant_write_proposal SET payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}', version = version + 1 WHERE id = $1`,
      [noStamp],
      'retention',
    ),
    '23000',
    'payload without redacted_at',
  );
});

test('6. a service cannot approve, execute, cancel, supersede or reopen, cannot insert, and cannot delete', async () => {
  const moves: Array<[string, string, 'PENDING' | 'APPROVED']> = [
    ['approve', `state = 'APPROVED', approved_at = now()`, 'PENDING'],
    ['cancel', `state = 'REJECTED'`, 'PENDING'],
    ['supersede', `state = 'SUPERSEDED'`, 'PENDING'],
    ['execute', `state = 'EXECUTED', executed_at = now(), domain_ref = 'X'`, 'APPROVED'],
    ['fail', `state = 'FAILED', failure_code = 'X'`, 'APPROVED'],
  ];
  for (const [name, set, from] of moves) {
    const id = await make(w, uuidv7(), { state: from });
    assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${set}, version = version + 1 WHERE id = $1`, [id]), '23000', name);
    assert.equal((await row(id)).state, from, `${name}: unchanged`);
  }
  const expired = await make(w, uuidv7());
  await sv(w, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [expired]);
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET state = 'PENDING', version = version + 1 WHERE id = $1`, [expired]), '23000', 'reopen');
  const someone = uuidv7();
  const live = await make(w, someone, { live: true });
  assert.equal(
    await sv(
      w,
      `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at) VALUES (shared.current_tenant(), gen_random_uuid(), $1, 'model', 'customer.create', $2::jsonb, $3, '{"rows":[["a","b"]]}', 1, 'p', now() + interval '1 minute')`,
      [someone, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)],
    ),
    '42501',
    'insert',
  );
  assert.equal(await sv(w, `DELETE FROM ai.assistant_write_proposal WHERE id = $1`, [live]), '42501', 'delete');
  assert.equal((await row(live)).state, 'PENDING');
});

test('7. in the log a service may record only the expiry it just made, with every field of the contract (the field-by-field cases are in m15-assistant-proposal-event-redaction.test.ts)', async () => {
  const a = uuidv7();
  const id = await make(w, a);
  const ev = (event: string, from: string | null, to: string | null, target = id) =>
    sv(
      w,
      `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, NULL, NULL, 'job:assistant.proposal.expire')`,
      [target, event, from, to],
    );
  assert.equal(await ev('expire', 'PENDING', 'EXPIRED'), '23000', 'not yet: the proposal is still open');
  await sv(w, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [id]);
  assert.equal(await ev('expire', 'PENDING', 'EXPIRED'), 'OK', 'the expiry of a proposal that is now EXPIRED, from the state it really had');
  assert.equal(await ev('expire', 'PENDING', 'EXPIRED'), 'DUPLICATE', 'and only once');
  for (const [name, args] of [
    ['another event name', ['approve', 'PENDING', 'EXPIRED']],
    ['a forged execution', ['execute_ok', 'APPROVED', 'EXECUTED']],
    ['a wrong target state', ['expire', 'PENDING', 'APPROVED']],
    ['no from state', ['expire', null, 'EXPIRED']],
    ['a closed from state', ['expire', 'EXECUTED', 'EXPIRED']],
    ['no to state', ['expire', 'PENDING', null]],
  ] as Array<[string, [string, string | null, string | null]]>)
    assert.equal(await ev(...args), '23000', name);
  const other = await make(w, uuidv7());
  assert.equal(await ev('expire', 'PENDING', 'EXPIRED', other), '23000', 'for a proposal that is not expired');
  assert.equal(
    await ev('expire', 'PENDING', 'EXPIRED', uuidv7()),
    '23000',
    'for a proposal that does not exist or is not visible (the guard refuses before the policy)',
  );
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal_event SET event = 'x' WHERE proposal_id = $1`, [id]), '42501', 'no update of the log');
  assert.equal(await sv(w, `DELETE FROM ai.assistant_write_proposal_event WHERE proposal_id = $1`, [id]), '42501', 'no delete of the log');
  assert.deepEqual(await logOf(id), ['expire']);
});

test('8. the application sweep end to end: expires the past-due, logs one event each, leaves the live, changes only state and version', async () => {
  const p = await make(w2, uuidv7());
  const q = await make(w2, uuidv7(), { state: 'APPROVED' });
  const live = await make(w2, uuidv7(), { live: true });
  const before = await Promise.all([p, q, live].map(row));
  const n = await run(w2, {}, (tx) => expireStaleAssistantProposals(tx, Date.now()).then(swept));
  assert.equal(n, 2);
  const after = await Promise.all([p, q, live].map(row));
  assert.deepEqual(
    after.map((r) => r.state),
    ['EXPIRED', 'EXPIRED', 'PENDING'],
  );
  assert.deepEqual(
    after.map((r, i) => r.version - before[i]!.version),
    [1, 1, 0],
  );
  assert.deepEqual(await logOf(p), ['expire']);
  assert.deepEqual(await logOf(live), []);
  assert.equal(await run(w2, {}, (tx) => expireStaleAssistantProposals(tx, Date.now()).then(swept)), 0, 'a second run finds nothing');
});

test('9. normal person operations are unchanged: propose, approve, execute, cancel, supersede and the owner own expiry', async () => {
  const me = uuidv7();
  const stub: WritePort = { run: async () => ({ ref: 'ref-1' }), verify: async () => ({ verified: true, record: { id: 'ref-1' } }) };
  const ports: WritePorts = { 'customer.create': stub, 'receipt.create': stub };
  const input = (name: string) => ({
    origin: 'model' as const,
    action: 'customer.create' as const,
    payload: { name, mobile: '9876543210' },
    display: { rows: [['Name', name]] },
    toolVersion: 1,
    policyVersion: 'p1',
    chatReceiptLimit: 1000,
    writesEnabled: true,
  });
  const v1 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('First')));
  const a1 = await run(w, { actor: me }, (tx) =>
    approveAssistantProposal(tx, caller, v1.id, { payloadHash: v1.payloadHash, stepUpSatisfied: true, writesEnabled: true }),
  );
  assert.equal(a1.status, 'approved');
  const e1 = await run(w, { actor: me }, (tx) => executeAssistantProposal(tx, caller, v1.id, { ports, writesEnabled: true }));
  assert.equal(e1.status, 'executed');
  const v2 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('Second')));
  const c2 = await run(w, { actor: me }, (tx) => cancelAssistantProposal(tx, caller, v2.id));
  assert.equal(c2.changed, true);
  const v3 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('Third')));
  const v4 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('Fourth')));
  assert.equal((await row(v3.id)).state, 'SUPERSEDED');
  assert.equal((await row(v4.id)).state, 'PENDING');
  // the owner's own statements are not limited by the service rules (they are limited by the lifecycle trigger as before)
  assert.equal(
    await state(
      run(w, { actor: me }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 5 WHERE id = $1`, [v4.id])),
    ),
    'OK',
    'owner statements keep their previous semantics (this task did not widen or narrow them)',
  );
});

test('10. tenant and person isolation still hold around service mode', async () => {
  const a = uuidv7();
  const mine = await make(w, a);
  assert.equal(
    (await run(w2, { service: 'sweep' }, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [mine]))).rowCount,
    0,
    'a service of another franchise sees nothing',
  );
  assert.equal(
    await sv(w2, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [mine]),
    'OK',
    'and its statement matches no row',
  );
  assert.equal((await row(mine)).state, 'PENDING', 'so nothing happened');
  assert.equal(
    (await run(w, { actor: uuidv7() }, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [mine]))).rowCount,
    0,
    'a colleague still sees nothing',
  );
  assert.equal(
    (await run(w, { service: 'admin' }, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal`))).rowCount,
    0,
    'an unknown service word is not a service',
  );
  assert.equal((await run(w, {}, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal`))).rowCount, 0, 'nobody bound: nothing');
});
