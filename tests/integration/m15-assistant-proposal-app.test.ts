import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import {
  cancelAssistantProposal,
  getAssistantProposal,
  loadOwnedProposalRecord,
  proposeAssistantWrite,
} from '../../modules/ai/src/application/assistant-proposals.ts';
import type { ProposalCaller, ProposeInput } from '../../modules/ai/src/application/assistant-proposals.ts';
import { PROPOSAL_TTL_MS, checkApprove, checkExecute } from '../../modules/ai/src/domain/assistant-proposal.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';

// WP-T3b first application slice against a real PostgreSQL (migration 0100): propose, get and cancel. Nothing here approves or executes, and every test that could
// let a business write slip through counts the business tables before and after.
let db: TestDb;
let w: World;
let w2: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'pa1' });
  w2 = await seedWorld(db, { code: 'pa2' });
});
after(async () => {
  await db.drop();
});

// the proposal's birth time is the database clock (N6), so the simulated clock of these tests starts at the real time
const T0 = Date.now();
const MIN = 60_000;
const as = (world: World, actorId: string) => ({ ...world.ctx, actorId });
const run = <T>(world: World, actor: string, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, as(world, actor), fn);
/** Raw SQL as a person, bound the way the application functions bind (the database policies need it; an unbound statement sees no rows). */
const bound = <T>(world: World, actor: string, fn: (tx: Tx) => Promise<T>) =>
  run(world, actor, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
    return fn(tx);
  });
const caller = (extra: Partial<ProposalCaller> = {}): ProposalCaller => ({
  permissions: ['ai.assistant.use', 'customer.create', 'receipt.create'],
  branchScope: [],
  ...extra,
});
const customerInput = (o: Partial<ProposeInput> = {}, name = 'Ramesh Patil'): ProposeInput => ({
  origin: 'model',
  action: 'customer.create',
  payload: { name, mobile: '9876543210', village: 'Shirur' },
  display: {
    rows: [
      ['Name', name],
      ['Mobile', '9876543210'],
    ],
  },
  toolVersion: 1,
  policyVersion: 'ai-policy-1',
  chatReceiptLimit: 10000,
  writesEnabled: true,
  ...o,
});
const receiptInput = (world: World, amount: unknown = '500.00', o: Partial<ProposeInput> = {}): ProposeInput => ({
  origin: 'typed',
  action: 'receipt.create',
  payload: { customerId: uuidv7(), branchId: world.branchId, modeCode: 'CASH', amount, receiptDate: '2026-12-01' },
  display: {
    rows: [
      ['Customer', 'Ramesh'],
      ['Amount', String(amount)],
    ],
  },
  toolVersion: 1,
  policyVersion: 'ai-policy-1',
  chatReceiptLimit: 10000,
  writesEnabled: true,
  ...o,
});
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
const sqlState = code;
const count = async (table: string, world: World = w) =>
  Number((await db.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`, [world.tenantId])).rows[0]!.n);
const rowOf = (id: string) => db.admin.query(`SELECT * FROM ai.assistant_write_proposal WHERE id = $1`, [id]).then((r) => r.rows[0]);
const eventsOf = (id: string) =>
  db.admin
    .query<{ event: string; from_state: string | null; to_state: string | null }>(
      `SELECT event, from_state, to_state FROM ai.assistant_write_proposal_event WHERE proposal_id = $1 ORDER BY at, id`,
      [id],
    )
    .then((r) => r.rows);
const openCount = async (world: World, actor: string) =>
  Number(
    (
      await db.admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND actor_id = $2 AND state IN ('PENDING','APPROVED')`,
        [world.tenantId, actor],
      )
    ).rows[0]!.n,
  );
const BUSINESS = ['customer.customer', 'credit.receipt'];
const snapshotBusiness = async () => Promise.all(BUSINESS.map((t) => count(t)));

test('a valid proposal is created for the authenticated person, bound to the hash of its normalised payload, and nothing is executed', async () => {
  const me = uuidv7();
  const before = await snapshotBusiness();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  assert.equal(v.state, 'PENDING');
  assert.equal(v.action, 'customer.create');
  assert.deepEqual(v.display, [
    ['Name', 'Ramesh Patil'],
    ['Mobile', '9876543210'],
  ]);
  assert.equal(new Date(v.expiresAt).getTime() - new Date(v.createdAt).getTime(), PROPOSAL_TTL_MS, 'one 10-minute lifetime (D-T3b-03)');
  const row = await rowOf(v.id);
  assert.equal(row.actor_id, me, 'the actor is the authenticated person');
  assert.equal(row.tenant_id, w.tenantId, 'the tenant is the authenticated tenant');
  assert.equal(row.payload_hash, v.payloadHash);
  assert.equal(payloadHash(row.payload), v.payloadHash, 'the stored payload hashes to the stored hash');
  assert.deepEqual(row.payload, { name: 'Ramesh Patil', mobile: '9876543210', village: 'Shirur' });
  assert.deepEqual(
    (await eventsOf(v.id)).map((e) => e.event),
    ['propose'],
  );
  const audit = await db.admin.query<{ detail: Record<string, unknown> }>(
    `SELECT detail FROM shared.audit_event WHERE tenant_id = $1 AND target_id = $2 AND action = 'ai.assistant.propose'`,
    [w.tenantId, v.id],
  );
  assert.equal(audit.rowCount, 1);
  assert.ok(!JSON.stringify(audit.rows[0]!.detail).includes('9876543210'), 'the audit row holds no personal data');
  assert.deepEqual(await snapshotBusiness(), before, 'no customer and no receipt was created');
});

test('an invalid proposal is refused and leaves nothing behind', async () => {
  const me = uuidv7();
  const open = await count('ai.assistant_write_proposal');
  const attempts: Array<[string, string, () => Promise<unknown>]> = [
    [
      'unknown field',
      'AI_ARGS_INVALID',
      () => run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput({ payload: { name: 'A', mobile: '9876543210', category: 'x' } }), T0)),
    ],
    [
      'bad mobile',
      'AI_ARGS_INVALID',
      () => run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput({ payload: { name: 'A', mobile: '12345' } }), T0)),
    ],
    ['receipt above the limit', 'AI_TOOL_DENIED', () => run(w, me, (tx) => proposeAssistantWrite(tx, caller(), receiptInput(w, '10000.01'), T0))],
    [
      'no limit configured',
      'AI_TOOL_DENIED',
      () => run(w, me, (tx) => proposeAssistantWrite(tx, caller(), receiptInput(w, '5.00', { chatReceiptLimit: null }), T0)),
    ],
    [
      'tool permission missing',
      'AI_TOOL_DENIED',
      () => run(w, me, (tx) => proposeAssistantWrite(tx, caller({ permissions: ['ai.assistant.use'] }), customerInput(), T0)),
    ],
    [
      'chat permission missing',
      'AI_TOOL_DENIED',
      () => run(w, me, (tx) => proposeAssistantWrite(tx, caller({ permissions: ['customer.create'] }), customerInput(), T0)),
    ],
    ['branch outside the scope', 'FORBIDDEN', () => run(w, me, (tx) => proposeAssistantWrite(tx, caller({ branchScope: [uuidv7()] }), receiptInput(w), T0))],
    [
      'display of the wrong shape',
      'AI_ARGS_INVALID',
      () => run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput({ display: { rows: 'x' } }), T0)),
    ],
    [
      'no identified user',
      'FORBIDDEN',
      () => withTenant(db.app, { ...w.ctx, actorId: null }, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0)),
    ],
  ];
  for (const [name, expected, call] of attempts) assert.equal(await code(call()), expected, name);
  assert.equal(await count('ai.assistant_write_proposal'), open, 'no proposal row was written by any refused attempt');
});

test('the payload is bound by its normalised form: the same arguments give the same hash, whatever the spelling; the stored row cannot be altered', async () => {
  const a = uuidv7();
  const b = uuidv7();
  const customerId = uuidv7();
  const mk = (amount: unknown) =>
    receiptInput(w, amount, { payload: { customerId, branchId: w.branchId, modeCode: 'CASH', amount, receiptDate: '2026-12-01' } });
  const v1 = await run(w, a, (tx) => proposeAssistantWrite(tx, caller(), mk(500), T0));
  const v2 = await run(w, b, (tx) => proposeAssistantWrite(tx, caller(), mk('500.00'), T0));
  assert.equal(v1.payloadHash, v2.payloadHash, '500 and "500.00" are one payload');
  const rec = await run(w, a, (tx) => loadOwnedProposalRecord(tx, v1.id));
  const upd = (set: string) => sqlState(bound(w, a, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET ${set} WHERE id = $1`, [v1.id])));
  assert.equal(await upd(`payload = '{"amount":"9999.00"}'`), '23000', 'the payload cannot be changed');
  assert.equal(await upd(`payload_hash = '${'c'.repeat(64)}'`), '23000', 'the hash cannot be changed');
  assert.equal(await upd(`actor_id = gen_random_uuid()`), '23000', 'the owner cannot be changed');
  // the domain refuses a snapshot that no longer matches its hash (what approve and execute will do)
  const tampered = { ...rec, payload: { ...rec.payload, amount: '9999.00' } };
  const c = { tenantId: w.tenantId, actorId: a, permissions: caller().permissions, branchScope: [], now: T0 + MIN };
  assert.throws(() => checkExecute({ ...tampered, state: 'APPROVED' }, c), { code: 'PAYLOAD_CHANGED' });
});

test('tenant isolation: another franchise cannot see or cancel the proposal, even with the same person id', async () => {
  const me = uuidv7();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  assert.equal(await code(run(w2, me, (tx) => getAssistantProposal(tx, v.id, T0))), 'NOT_FOUND');
  assert.equal(await code(run(w2, me, (tx) => cancelAssistantProposal(tx, caller(), v.id, T0))), 'NOT_FOUND');
  assert.equal((await rowOf(v.id)).state, 'PENDING');
  // the same person id in the other franchise has a slot of its own
  const other = await run(w2, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  assert.notEqual(other.id, v.id);
  assert.equal((await rowOf(v.id)).state, 'PENDING', 'the other franchise did not supersede it');
});

test('per-person visibility (E3): inside one franchise only the proposing person can read or cancel, in the application and in the database', async () => {
  const me = uuidv7();
  const colleague = uuidv7();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  const seenByRls = await bound(w, colleague, (tx) => tx.query(`SELECT id FROM ai.assistant_write_proposal WHERE id = $1`, [v.id]));
  assert.equal(
    seenByRls.rowCount,
    0,
    'the database policy alone already hides the proposal from the colleague (decision R-A); the application filter is a second layer',
  );
  const missing = await code(run(w, colleague, (tx) => getAssistantProposal(tx, uuidv7(), T0)));
  const foreign = await code(run(w, colleague, (tx) => getAssistantProposal(tx, v.id, T0)));
  assert.equal(foreign, 'NOT_FOUND');
  assert.equal(foreign, missing, "another person's proposal answers exactly like a missing one");
  assert.equal(await code(run(w, colleague, (tx) => cancelAssistantProposal(tx, caller(), v.id, T0))), 'NOT_FOUND');
  assert.equal(await code(run(w, colleague, (tx) => loadOwnedProposalRecord(tx, v.id))), 'NOT_FOUND');
  assert.equal(await code(run(w, me, (tx) => getAssistantProposal(tx, 'not-an-id', T0))), 'NOT_FOUND');
  assert.equal((await rowOf(v.id)).state, 'PENDING', 'a refused cancel changed nothing');
  const mine = await run(w, me, (tx) => getAssistantProposal(tx, v.id, T0));
  assert.deepEqual(
    Object.keys(mine).sort(),
    [
      'action',
      'approvedAt',
      'branchId',
      'createdAt',
      'display',
      'domainRef',
      'executedAt',
      'expiresAt',
      'failureCode',
      'id',
      'payloadHash',
      'redacted',
      'state',
      'tier',
    ],
    'only permitted fields: no payload, no tenant, no actor',
  );
});

test('cancel: the owner cancels once, repeating changes nothing, and a cancelled proposal can never be approved or executed', async () => {
  const me = uuidv7();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  const first = await run(w, me, (tx) => cancelAssistantProposal(tx, caller(), v.id, T0 + MIN));
  assert.deepEqual([first.changed, first.proposal.state], [true, 'REJECTED']);
  const again = await run(w, me, (tx) => cancelAssistantProposal(tx, caller(), v.id, T0 + 2 * MIN));
  assert.deepEqual([again.changed, again.proposal.state], [false, 'REJECTED'], 'idempotent');
  assert.deepEqual(
    (await eventsOf(v.id)).map((e) => e.event),
    ['propose', 'cancel'],
    'one cancel event, not two',
  );
  const audits = await db.admin.query(`SELECT 1 FROM shared.audit_event WHERE tenant_id = $1 AND target_id = $2 AND action = 'ai.assistant.cancel'`, [
    w.tenantId,
    v.id,
  ]);
  assert.equal(audits.rowCount, 1);
  const rec = await run(w, me, (tx) => loadOwnedProposalRecord(tx, v.id));
  const c = { tenantId: w.tenantId, actorId: me, permissions: caller().permissions, branchScope: [], now: T0 + 3 * MIN };
  assert.throws(() => checkApprove(rec, c, rec.payloadHash), { code: 'INVALID_TRANSITION' });
  assert.throws(() => checkExecute(rec, c), { code: 'INVALID_TRANSITION' });
  assert.equal(
    await sqlState(bound(w, me, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED' WHERE id = $1`, [v.id]))),
    '23000',
    'the database also refuses the way back',
  );
  // the slot is free again
  const next = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0 + 4 * MIN));
  assert.equal(next.state, 'PENDING');
  assert.equal((await rowOf(v.id)).state, 'REJECTED', 'creating a new one does not touch the cancelled one');
});

test('expiry (E7): an expired open proposal reads as EXPIRED, cannot be cancelled into something else, and never blocks a new proposal', async () => {
  const me = uuidv7();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  const late = T0 + PROPOSAL_TTL_MS + MIN;
  assert.equal((await run(w, me, (tx) => getAssistantProposal(tx, v.id, late))).state, 'EXPIRED', 'read: expired by time');
  assert.equal((await rowOf(v.id)).state, 'PENDING', 'a read writes nothing');
  assert.equal(await code(run(w, me, (tx) => cancelAssistantProposal(tx, caller(), v.id, late))), 'INVALID_TRANSITION');
  const rec = await run(w, me, (tx) => loadOwnedProposalRecord(tx, v.id));
  const c = { tenantId: w.tenantId, actorId: me, permissions: caller().permissions, branchScope: [], now: late };
  assert.throws(() => checkApprove(rec, c, rec.payloadHash), { code: 'INVALID_TRANSITION' }, 'an expired proposal cannot be approved');
  const fresh = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), late));
  // the simulated clock `late` is ahead of the database clock that now decides the new proposal's lifetime, so the new one is judged by the real time
  assert.equal((await rowOf(fresh.id)).state, 'PENDING', 'a new proposal after expiry works');
  assert.equal((await run(w, me, (tx) => getAssistantProposal(tx, fresh.id))).state, 'PENDING');
  assert.equal((await rowOf(v.id)).state, 'EXPIRED', 'the old one is now closed as EXPIRED');
  assert.equal((await rowOf(v.id)).superseded_by, null, 'expiry is not supersession');
  assert.deepEqual(
    (await eventsOf(v.id)).map((e) => e.event),
    ['propose', 'expire'],
  );
  assert.equal(await openCount(w, me), 1);
});

test('a newer proposal supersedes an unexpired one, which can then never be approved or cancelled', async () => {
  const me = uuidv7();
  const a = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput({}, 'First Person'), T0));
  const b = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput({}, 'Second Person'), T0 + MIN));
  const rowA = await rowOf(a.id);
  assert.equal(rowA.state, 'SUPERSEDED');
  assert.equal(rowA.superseded_by, b.id);
  assert.equal((await rowOf(b.id)).state, 'PENDING');
  assert.deepEqual(
    (await eventsOf(a.id)).map((e) => e.event),
    ['propose', 'supersede'],
  );
  assert.equal(await openCount(w, me), 1, 'one open proposal per person');
  const rec = await run(w, me, (tx) => loadOwnedProposalRecord(tx, a.id));
  assert.throws(
    () => checkApprove(rec, { tenantId: w.tenantId, actorId: me, permissions: caller().permissions, branchScope: [], now: T0 + 2 * MIN }, rec.payloadHash),
    {
      code: 'INVALID_TRANSITION',
    },
  );
  assert.equal(await code(run(w, me, (tx) => cancelAssistantProposal(tx, caller(), a.id, T0 + 2 * MIN))), 'INVALID_TRANSITION');
  assert.equal((await run(w, me, (tx) => getAssistantProposal(tx, a.id, T0 + 2 * MIN))).state, 'SUPERSEDED');
});

test('concurrency: simultaneous proposals by one person queue instead of failing and leave exactly one open; simultaneous cancels change the row once', async () => {
  const me = uuidv7();
  const made = await Promise.all(
    Array.from({ length: 6 }, (_, i) => run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput({}, `Racer ${i}`), T0 + i))),
  );
  assert.equal(new Set(made.map((m) => m.id)).size, 6, 'every call succeeded with its own proposal (no unique-index failure)');
  assert.equal(await openCount(w, me), 1, 'exactly one open proposal remains');
  const rows = await db.admin.query<{ state: string }>(`SELECT state FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND actor_id = $2`, [
    w.tenantId,
    me,
  ]);
  assert.deepEqual(rows.rows.map((r) => r.state).sort(), ['PENDING', 'SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED']);
  const live = (
    await db.admin.query<{ id: string }>(`SELECT id FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND actor_id = $2 AND state = 'PENDING'`, [
      w.tenantId,
      me,
    ])
  ).rows[0]!.id;
  const results = await Promise.all([
    ...Array.from({ length: 4 }, () => run(w, me, (tx) => cancelAssistantProposal(tx, caller(), live, T0 + MIN))),
    run(w, me, (tx) => getAssistantProposal(tx, live, T0 + MIN)),
  ]);
  const cancels = results.slice(0, 4) as Array<{ changed: boolean }>;
  assert.equal(cancels.filter((r) => r.changed).length, 1, 'only one cancel changed the proposal');
  assert.deepEqual(
    (await eventsOf(live)).map((e) => e.event),
    ['propose', 'cancel'],
  );
  assert.ok(['PENDING', 'REJECTED'].includes((results[4] as { state: string }).state), 'a read during the race sees a whole state');
});

test('none of these functions executes a business operation or reaches into a business module', async () => {
  const before = await snapshotBusiness();
  const me = uuidv7();
  const a = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), receiptInput(w), T0));
  await run(w, me, (tx) => getAssistantProposal(tx, a.id, T0));
  await run(w, me, (tx) => cancelAssistantProposal(tx, caller(), a.id, T0));
  const b = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  await run(w, me, (tx) => cancelAssistantProposal(tx, caller(), b.id, T0));
  assert.deepEqual(await snapshotBusiness(), before);
  const src = readFileSync(new URL('../../modules/ai/src/application/assistant-proposals.ts', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(
    imports.filter((i) => i!.startsWith('#') && i !== '#kernel'),
    [],
    'only the kernel is imported from outside the module',
  );
  assert.ok(
    !/\b(customer|credit|sales|inventory|procurement|finance)\.\w+/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')),
    'no business schema is named in code',
  );
  assert.ok(!/ASSISTANT_ALLOW_CHAT_WRITES|process\.env/.test(src), 'the switch is not read or set here');
});
