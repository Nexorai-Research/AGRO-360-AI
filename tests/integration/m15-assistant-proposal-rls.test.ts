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
  getAssistantProposal,
  proposeAssistantWrite,
} from '../../modules/ai/src/application/assistant-proposals.ts';
import type { ProposalCaller, WritePort, WritePorts } from '../../modules/ai/src/application/assistant-proposals.ts';

// Decision R-A: person isolation in the database. The tenant policy stays; a RESTRICTIVE policy adds "the row's person is the person bound to this transaction". These tests talk to the
// database as the application role with and without the binding, and then through the application functions. Nothing here is applied to a persistent database.
let db: TestDb;
let w: World;
let w2: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'rl1' });
  w2 = await seedWorld(db, { code: 'rl2' });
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
/** Bound to `actor` the way the application binds it. `actor = null` binds nobody (the call a forgotten binding would make). */
const as = <T>(world: World, actor: string | null, fn: (tx: Tx) => Promise<T>, service?: 'sweep' | 'retention' | string) =>
  withTenant(db.app, { ...world.ctx, actorId: actor }, async (tx) => {
    if (actor) await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
    if (service) await tx.query(`SELECT set_config('app.actor_id', '', true), set_config('app.assistant_service', $1, true)`, [service]);
    return fn(tx);
  });
const PAYLOAD = { name: 'Private Person', mobile: '9876543210' };
const ins = (actor: string, id = uuidv7()) =>
  `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at)
   VALUES (shared.current_tenant(), '${id}', '${actor}', 'model', 'customer.create', '${JSON.stringify(PAYLOAD)}', '${payloadHash(PAYLOAD)}', '{"rows":[["Name","Private Person"]]}', 1, 'p1', now() + interval '10 minutes')`;
async function make(world: World, actor: string): Promise<string> {
  const id = uuidv7();
  await as(world, actor, (tx) => tx.query(ins(actor, id)));
  return id;
}
const count = (world: World, actor: string | null, sql: string, service?: string) => as(world, actor, async (tx) => (await tx.query(sql)).rowCount, service);
const caller: ProposalCaller = { permissions: ['ai.assistant.use', 'customer.create', 'receipt.create'], branchScope: [] };

test('a person reads and moves their own proposal; a colleague in the same franchise sees nothing and moves nothing', async () => {
  const a = uuidv7();
  const b = uuidv7();
  const id = await make(w, a);
  assert.equal(await count(w, a, `SELECT 1 FROM ai.assistant_write_proposal WHERE id = '${id}'`), 1, 'A reads the own proposal');
  assert.equal(await count(w, b, `SELECT 1 FROM ai.assistant_write_proposal WHERE id = '${id}'`), 0, 'B reads nothing');
  assert.equal(await count(w, b, `SELECT 1 FROM ai.assistant_write_proposal`), 0, 'not even by listing');
  assert.equal(await count(w, b, `UPDATE ai.assistant_write_proposal SET state = 'REJECTED', version = version + 1 WHERE id = '${id}'`), 0, 'B moves nothing');
  assert.equal(await count(w, b, `SELECT 1 FROM ai.assistant_write_proposal WHERE id = '${id}' FOR UPDATE`), 0, 'B cannot even lock it');
  assert.equal((await db.admin.query(`SELECT state FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rows[0].state, 'PENDING');
  assert.equal(await state(as(w, b, (tx) => tx.query(ins(a)))), '42501', 'B cannot create a proposal in the name of A');
  assert.equal(await state(as(w, b, (tx) => tx.query(ins(b)))), 'OK', 'B can create their own');
  assert.equal(
    await count(w, a, `UPDATE ai.assistant_write_proposal SET state = 'REJECTED', version = version + 1 WHERE id = '${id}'`),
    1,
    'A moves the own one',
  );
});

test('the application functions: B cannot get, cancel, approve or execute the proposal of A, and the refusal is the same as for a missing id', async () => {
  const a = uuidv7();
  const b = uuidv7();
  const v = await as(w, a, (tx) =>
    proposeAssistantWrite(tx, caller, {
      origin: 'model',
      action: 'customer.create',
      payload: PAYLOAD,
      display: { rows: [['Name', 'Private Person']] },
      toolVersion: 1,
      policyVersion: 'p1',
      chatReceiptLimit: 1000,
      writesEnabled: true,
    }),
  );
  const ports: WritePorts = { 'customer.create': {} as WritePort, 'receipt.create': {} as WritePort };
  const attempts = [
    () => as(w, b, (tx) => getAssistantProposal(tx, v.id)),
    () => as(w, b, (tx) => cancelAssistantProposal(tx, caller, v.id)),
    () => as(w, b, (tx) => approveAssistantProposal(tx, caller, v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true })),
    () => as(w, b, (tx) => executeAssistantProposal(tx, caller, v.id, { ports, writesEnabled: true })),
  ];
  for (const t of attempts) assert.equal(await state(t()), 'NOT_FOUND');
  assert.equal(await state(as(w, b, (tx) => getAssistantProposal(tx, uuidv7()))), 'NOT_FOUND', 'the same answer as a missing id');
  assert.equal((await as(w, a, (tx) => getAssistantProposal(tx, v.id))).state, 'PENDING', 'and A still has it, untouched');
});

test('missing or malformed actor context fails closed: no rows, no writes', async () => {
  const a = uuidv7();
  const id = await make(w, a);
  assert.equal(await count(w, null, `SELECT 1 FROM ai.assistant_write_proposal`), 0, 'no binding, no rows');
  assert.equal(await count(w, null, `UPDATE ai.assistant_write_proposal SET version = version WHERE id = '${id}'`), 0);
  assert.equal(await state(as(w, null, (tx) => tx.query(ins(a)))), '42501', 'no binding, no insert');
  for (const bad of ['', 'not-a-uuid', "' OR true --", '00000000-0000-0000-0000-00000000000g', a.toUpperCase().slice(0, 30)]) {
    const rows = await as(w, null, async (tx) => {
      await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [bad]);
      return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal`)).rowCount;
    });
    assert.equal(rows, 0, `malformed setting ${JSON.stringify(bad)}`);
  }
  assert.equal(
    await as(w, null, async (tx) => (await tx.query<{ a: string | null }>(`SELECT ai.assistant_write_proposal_actor()::text AS a`)).rows[0]!.a),
    null,
  );
  const upper = await as(w, null, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [a.toUpperCase()]);
    return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = '${id}'`)).rowCount;
  });
  assert.equal(upper, 1, 'the same person written in capitals is the same person (uuid comparison)');
});

test('tenant isolation holds with the person policy: the same person id in another franchise sees nothing, and cannot reach across', async () => {
  const a = uuidv7();
  const id = await make(w, a);
  assert.equal(await count(w2, a, `SELECT 1 FROM ai.assistant_write_proposal WHERE id = '${id}'`), 0, 'another franchise, same person id');
  assert.equal(await count(w2, a, `UPDATE ai.assistant_write_proposal SET version = version WHERE id = '${id}'`), 0);
  assert.equal(
    await state(as(w2, a, (tx) => tx.query(ins(a).replace('shared.current_tenant()', `'${w.tenantId}'`)))),
    '42501',
    'cannot insert into the other franchise',
  );
  assert.equal(await state(as(w2, a, (tx) => tx.query(ins(a)))), 'OK', 'has a slot of their own there');
});

test('the transition log follows its proposal: the owner sees and writes it, a colleague neither', async () => {
  const a = uuidv7();
  const b = uuidv7();
  const id = await make(w, a);
  const log = (actor: string) =>
    as(w, actor, (tx) =>
      tx.query(
        `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id) VALUES (shared.current_tenant(), '${id}', 'propose', NULL, 'PENDING', '${actor}')`,
      ),
    );
  assert.equal(await state(log(a)), 'OK');
  assert.equal(
    await state(log(b)),
    '23000',
    'B cannot write a log row for the proposal of A (since 0101 the event guard refuses first: B does not see the proposal; before it the policy answered 42501)',
  );
  assert.equal(await count(w, a, `SELECT 1 FROM ai.assistant_write_proposal_event WHERE proposal_id = '${id}'`), 1);
  assert.equal(await count(w, b, `SELECT 1 FROM ai.assistant_write_proposal_event WHERE proposal_id = '${id}'`), 0, 'B reads no log of A');
  assert.equal(await count(w, null, `SELECT 1 FROM ai.assistant_write_proposal_event`), 0, 'nobody bound: no log');
});

test('connection reuse: the binding ends with the transaction, on commit and on rollback, and the next user of the connection starts unbound', async () => {
  const seen: Array<string | null> = [];
  const probe = (tx: Tx) => tx.query<{ a: string | null }>(`SELECT ai.assistant_write_proposal_actor()::text AS a`).then((r) => r.rows[0]!.a);
  for (let i = 0; i < 12; i++) {
    const actor = uuidv7();
    seen.push(await withTenant(db.app, { ...w.ctx, actorId: actor }, probe));
    if (i % 3 === 0)
      await withTenant(db.app, { ...w.ctx, actorId: actor }, async (tx) => {
        await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
        throw new Error('abort');
      }).catch(() => undefined);
    await as(w, actor, async (tx) => (await tx.query(`SELECT 1`)).rowCount);
  }
  assert.deepEqual(
    seen.filter((x) => x !== null),
    [],
    'a fresh transaction never starts with a person bound',
  );
  const sticky = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      as(w, uuidv7(), (tx) => probe(tx).then(async (before) => ({ before, mid: (await tx.query(`SELECT pg_sleep(0.01)`), await probe(tx)), i }))),
    ),
  );
  assert.ok(
    sticky.every((s) => s.mid !== null),
    'bound inside its own transaction',
  );
  assert.equal(new Set(sticky.map((s) => s.mid)).size, 8, 'concurrent transactions on different connections each see only their own person');
});

test('service mode: it reads the proposals of its own franchise only, an unknown word is no service, and it can neither insert nor delete (the transition limits are in m15-assistant-proposal-service-mode.test.ts)', async () => {
  const a = uuidv7();
  const b = uuidv7();
  const ia = await make(w, a);
  const ib = await make(w, b);
  const both = `SELECT 1 FROM ai.assistant_write_proposal WHERE id IN ('${ia}', '${ib}')`;
  assert.equal(await count(w, null, both, 'sweep'), 2, 'the sweep sees both people of its franchise');
  assert.equal(await count(w, null, both, 'retention'), 2, 'so does the retention job');
  assert.equal(await count(w2, null, both, 'sweep'), 0, 'a service of another franchise sees neither');
  assert.equal(await count(w, null, `SELECT 1 FROM ai.assistant_write_proposal`, 'admin'), 0, 'an unknown service name is not a service');
  assert.equal(await count(w, null, `SELECT 1 FROM ai.assistant_write_proposal`, ''), 0, 'an empty one neither');
  const sv = (sql: string, service = 'sweep') => state(as(w, null, (tx) => tx.query(sql), service));
  assert.equal(
    await sv(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now() WHERE id = '${ia}'`),
    '23000',
    'a service cannot approve',
  );
  assert.equal(await sv(`UPDATE ai.assistant_write_proposal SET state = 'REJECTED' WHERE id = '${ia}'`), '23000', 'a service cannot cancel for a person');
  assert.equal(await state(as(w, null, (tx) => tx.query(ins(a)), 'sweep')), '42501', 'a service cannot insert for a person');
  assert.equal(await state(as(w, null, (tx) => tx.query(`DELETE FROM ai.assistant_write_proposal WHERE id = '${ib}'`), 'sweep')), '42501', 'nor delete');
  assert.deepEqual(
    (await db.admin.query(`SELECT state FROM ai.assistant_write_proposal WHERE id IN ($1, $2)`, [ia, ib])).rows.map((r) => r.state),
    ['PENDING', 'PENDING'],
  );
});
