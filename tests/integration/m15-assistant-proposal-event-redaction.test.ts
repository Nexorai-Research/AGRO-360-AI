import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import { assertIntegrity } from '../../modules/ai/src/domain/assistant-proposal.ts';
import type { ProposalRecord } from '../../modules/ai/src/domain/assistant-proposal.ts';
import {
  PERSONAL_PAYLOAD_KEYS,
  SERVICE_EXPIRE_CORRELATION,
  approveAssistantProposal,
  cancelAssistantProposal,
  executeAssistantProposal,
  expireStaleAssistantProposals,
  getAssistantProposal,
  proposeAssistantWrite,
  redactClosedAssistantProposal,
} from '../../modules/ai/src/application/assistant-proposals.ts';
import type { ProposalCaller, WritePort, WritePorts } from '../../modules/ai/src/application/assistant-proposals.ts';
import { ageProposal } from '../helpers/assistant-proposal-time.ts';
/** One sweep as the tests use it: no proposal may fail, and the count of expired ones is what they compare. */
const swept = (r: { expired: number; failed: unknown[] }): number => {
  assert.deepEqual(r.failed, [], 'no proposal failed in the sweep');
  return r.expired;
};

// WP-T3b findings N1 and N2 of the independent re-audit (2026-11-26).
//  N1: in service mode the log accepts ONE row, the expiry event, with EVERY field fixed by the contract, once per proposal.
//  N2: the personal fields leave a closed proposal in ONE deterministic way (decision D-T3b-08: name, mobile, village, GSTIN and reference are stripped; ids, action, amount, hash, state and times
//      stay), with an empty display and the database time, for everybody; nothing can be replaced by invented values.
// These tests drive the database with plain SQL as the application role, and then the application functions. Disposable PostgreSQL only.
let db: TestDb;
let w: World; // event and redaction cases
let wSweep: World; // the application sweep, counted exactly
let wOther: World; // another franchise
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'er1' });
  wSweep = await seedWorld(db, { code: 'er2' });
  wOther = await seedWorld(db, { code: 'er3' });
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
const run = <T>(world: World, o: { actor?: string; service?: string }, fn: (tx: Tx) => Promise<T>) =>
  withTenant(
    db.app,
    { ...world.ctx, actorId: o.actor ?? null, correlationId: o.actor ? 'req-' + o.actor.slice(0, 8) : world.ctx.correlationId },
    async (tx) => {
      if (o.actor) await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [o.actor]);
      if (o.service) await tx.query(`SELECT set_config('app.actor_id', '', true), set_config('app.assistant_service', $1, true)`, [o.service]);
      return fn(tx);
    },
  );
const sv = (world: World, sql: string, params: unknown[] = [], service = 'sweep') => state(run(world, { service }, (tx) => tx.query(sql, params)));
const row = async (id: string) => (await db.admin.query(`SELECT * FROM ai.assistant_write_proposal WHERE id = $1`, [id])).rows[0]!;
const events = (id: string) =>
  db.admin
    .query(
      `SELECT event, from_state, to_state, actor_id, failure_code, correlation_id, at FROM ai.assistant_write_proposal_event WHERE proposal_id = $1 ORDER BY at, id`,
      [id],
    )
    .then((r) => r.rows);
const caller: ProposalCaller = { permissions: ['ai.assistant.use', 'customer.create', 'receipt.create'], branchScope: [] };

const CUSTOMER = { name: 'Ramesh Patil', mobile: '9876543210', village: 'Shirur', gstin: '27AAPFU0939F1ZV' };
/** A past-due open proposal: born an hour ago with ten minutes of life. `approved` makes it an APPROVED one (with its approval time). */
async function make(
  world: World,
  actor: string,
  o: { approved?: boolean; live?: boolean; payload?: Record<string, string>; action?: 'customer.create' | 'receipt.create' } = {},
) {
  const id = uuidv7();
  const payload = o.payload ?? CUSTOMER;
  const receipt = o.action === 'receipt.create';
  await run(world, { actor }, async (tx) => {
    await tx.query(
      `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, target_ref, branch_id, payload, payload_hash, display, tool_version, policy_version, created_at, expires_at)
       VALUES (shared.current_tenant(), $1, $2, 'model', $3, $4, $5, $6::jsonb, $7, '{"rows":[["Customer","Ramesh Patil"],["Amount","INR 500.00"]]}', 1, 'p1', now(), now() + interval '10 minutes')`,
      [
        id,
        actor,
        o.action ?? 'customer.create',
        receipt ? (payload as Record<string, string>).customerId : null,
        receipt ? world.branchId : null,
        JSON.stringify(payload),
        payloadHash(payload),
      ],
    );
    if (o.approved) await tx.query(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`, [id]);
  });
  if (!o.live) await ageProposal(db.admin, id);
  return id;
}
const expire = (world: World, id: string) => sv(world, `UPDATE ai.assistant_write_proposal SET state = 'EXPIRED', version = version + 1 WHERE id = $1`, [id]);
const CORR = SERVICE_EXPIRE_CORRELATION;
/** The expiry event with each field overridable; `undefined` keeps the contract value, `null` writes NULL. */
function expireEvent(
  world: World,
  id: string,
  o: {
    from?: string | null;
    to?: string | null;
    actor?: string | null;
    failure?: string | null;
    corr?: string | null;
    at?: string;
    event?: string;
    tenant?: string;
  } = {},
) {
  const f = (v: unknown, d: unknown) => (v === undefined ? d : v);
  const at = o.at ? `, at` : '';
  const atVal = o.at ? `, ${o.at}` : '';
  return sv(
    world,
    `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id, failure_code, correlation_id${at}) VALUES (${o.tenant ? `'${o.tenant}'` : 'shared.current_tenant()'}, $1, $2, $3, $4, $5, $6, $7${atVal})`,
    [id, f(o.event, 'expire'), f(o.from, 'PENDING'), f(o.to, 'EXPIRED'), f(o.actor, null), f(o.failure, null), f(o.corr, CORR)],
  );
}

// ================================================================================= N1

test('N1.1 a valid service expiry event succeeds, for a proposal that was pending and for one that was approved, each with its real previous state', async () => {
  const p = await make(w, uuidv7());
  await expire(w, p);
  assert.equal(await expireEvent(w, p, { from: 'PENDING' }), 'OK');
  const a = await make(w, uuidv7(), { approved: true });
  await expire(w, a);
  assert.equal(await expireEvent(w, a, { from: 'APPROVED' }), 'OK');
  const [e] = await events(p);
  assert.deepEqual([e.event, e.from_state, e.to_state, e.actor_id, e.failure_code, e.correlation_id], ['expire', 'PENDING', 'EXPIRED', null, null, CORR]);
});

test('N1.2 the previous state cannot be forged: the proposal proves it through its approval time', async () => {
  const p = await make(w, uuidv7());
  await expire(w, p);
  assert.equal(await expireEvent(w, p, { from: 'APPROVED' }), '23000', 'a proposal that was never approved cannot claim APPROVED');
  const a = await make(w, uuidv7(), { approved: true });
  await expire(w, a);
  assert.equal(await expireEvent(w, a, { from: 'PENDING' }), '23000', 'an approved proposal cannot claim PENDING');
  for (const from of [null, 'EXPIRED', 'EXECUTED', 'REJECTED', 'x']) assert.equal(await expireEvent(w, a, { from }), '23000', `from ${String(from)}`);
  assert.deepEqual(await events(p), []);
});

test('N1.3 the approval time is what makes that proof sound: set once, by the approval, and an approved proposal always has it', async () => {
  const me = uuidv7();
  const id = await make(w, me, { live: true }); // an approval needs a live proposal (the database refuses to approve an expired one);
  const owner = (sql: string) => state(run(w, { actor: me }, (tx) => tx.query(sql, [id])));
  assert.equal(await owner(`UPDATE ai.assistant_write_proposal SET approved_at = now() WHERE id = $1`), '23000', 'cannot be set without the approval');
  assert.equal(
    await owner(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', version = version + 1 WHERE id = $1`),
    '23000',
    'an approval without its time',
  );
  assert.equal(
    await owner(`UPDATE ai.assistant_write_proposal SET state = 'REJECTED', approved_at = now(), version = version + 1 WHERE id = $1`),
    '23000',
    'a time with no approval',
  );
  assert.equal(
    await owner(`UPDATE ai.assistant_write_proposal SET state = 'APPROVED', approved_at = now(), version = version + 1 WHERE id = $1`),
    'OK',
    'the approval itself',
  );
  assert.equal(
    await owner(`UPDATE ai.assistant_write_proposal SET approved_at = now() - interval '1 day' WHERE id = $1`),
    '23000',
    'cannot be changed afterwards',
  );
  assert.equal(await owner(`UPDATE ai.assistant_write_proposal SET approved_at = NULL WHERE id = $1`), '23000', 'cannot be erased');
});

test('N1.4 the actor of the event cannot be forged: no owner, no other person', async () => {
  const owner = uuidv7();
  const p = await make(w, owner);
  await expire(w, p);
  for (const actor of [owner, uuidv7()])
    assert.equal(await expireEvent(w, p, { actor }), '23000', `actor ${actor === owner ? 'is the owner' : 'is another person'}`);
  assert.equal(await expireEvent(w, p, { actor: null }), 'OK', 'NULL is the service');
});

test('N1.5 to_state, failure_code, correlation id and the timestamp are fixed by the contract', async () => {
  const mk = async () => {
    const p = await make(w, uuidv7());
    await expire(w, p);
    return p;
  };
  assert.equal(await expireEvent(w, await mk(), { to: 'APPROVED' }), '23000', 'wrong to_state');
  assert.equal(await expireEvent(w, await mk(), { to: null }), '23000', 'no to_state');
  assert.equal(await expireEvent(w, await mk(), { failure: 'FORGED_CODE' }), '23000', 'forged failure code');
  assert.equal(await expireEvent(w, await mk(), { failure: '' }), '23000', 'an empty failure code is not NULL');
  for (const corr of ['forged-correlation', null, 'job:something.else', 'JOB:assistant.proposal.expire', `${CORR} `, 'req-1234'])
    assert.equal(await expireEvent(w, await mk(), { corr }), '23000', `correlation ${JSON.stringify(corr)}`);
  for (const at of [`now() - interval '3 days'`, `now() + interval '1 day'`, `now() - interval '1 second'`, `'2000-01-01'::timestamptz`])
    assert.equal(await expireEvent(w, await mk(), { at }), '23000', `timestamp ${at}`);
  assert.equal(await expireEvent(w, await mk(), { at: 'now()' }), 'OK', 'the database time, stated or by default');
  assert.equal(await expireEvent(w, await mk(), { event: 'expired' }), '23000', 'another event name');
});

test('N1.6 at most one expiry event per proposal, whoever writes it', async () => {
  const me = uuidv7();
  const p = await make(w, me);
  await expire(w, p);
  assert.equal(await expireEvent(w, p, {}), 'OK');
  assert.equal(await expireEvent(w, p, {}), 'DUPLICATE', 'a second service event');
  const viaOwner = await state(
    run(w, { actor: me }, (tx) =>
      tx.query(
        `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id) VALUES (shared.current_tenant(), $1, 'expire', 'PENDING', 'EXPIRED', $2)`,
        [p, me],
      ),
    ),
  );
  assert.equal(viaOwner, 'DUPLICATE', 'and not by the owner either');
  assert.equal((await events(p)).length, 1);
  // the owner path is no longer unvalidated (03J M3): the other kinds must fit the proposal's state
  assert.equal(
    await state(
      run(w, { actor: me }, (tx) =>
        tx.query(
          `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state, actor_id) VALUES (shared.current_tenant(), $1, 'propose', NULL, 'PENDING', $2)`,
          [p, me],
        ),
      ),
    ),
    '23000',
    'since 0101 the other kinds are validated too: a `propose` record for a proposal that is EXPIRED is a false record (its new state must be the state the proposal is in)',
  );
});

test('N1.7 a proposal that is not expired, or not in this franchise, gets no service event', async () => {
  const live = await make(w, uuidv7(), { live: true });
  assert.equal(await expireEvent(w, live, {}), '23000', 'still open and inside its time');
  const open = await make(w, uuidv7());
  assert.equal(await expireEvent(w, open, {}), '23000', 'open, past its time, but not expired yet');
  const done = await make(w, uuidv7());
  await expire(w, done);
  assert.equal(await expireEvent(wOther, done, {}), '23000', 'a service of another franchise cannot log it');
  assert.equal(await expireEvent(w, done, { tenant: wOther.tenantId }), '23000', 'a forged tenant in the row');
  const closed = await make(w, uuidv7());
  await run(w, { actor: (await row(closed)).actor_id }, (tx) =>
    tx.query(`UPDATE ai.assistant_write_proposal SET state = 'REJECTED', version = version + 1 WHERE id = $1`, [closed]),
  );
  assert.equal(await expireEvent(w, closed, {}), '23000', 'closed some other way');
  assert.equal(await expireEvent(w, uuidv7(), {}), '23000', 'a proposal that does not exist');
});

test('N1.8 a service cannot update or delete log rows', async () => {
  const p = await make(w, uuidv7());
  await expire(w, p);
  await expireEvent(w, p, {});
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal_event SET correlation_id = 'x' WHERE proposal_id = $1`, [p]), '42501');
  assert.equal(await sv(w, `DELETE FROM ai.assistant_write_proposal_event WHERE proposal_id = $1`, [p]), '42501');
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal_event SET correlation_id = 'x' WHERE proposal_id = $1`, [p], 'retention'), '42501');
  assert.equal((await events(p)).length, 1);
});

test('N1.9 ordinary person flows still log as before: the person, the request correlation id, no service rules', async () => {
  const me = uuidv7();
  const stub: WritePort = { run: async () => ({ ref: 'r-1' }), verify: async () => ({ verified: true, record: { id: 'r-1' } }) };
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
  const v1 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('One')));
  await run(w, { actor: me }, (tx) => approveAssistantProposal(tx, caller, v1.id, { payloadHash: v1.payloadHash, stepUpSatisfied: true, writesEnabled: true }));
  await run(w, { actor: me }, (tx) => executeAssistantProposal(tx, caller, v1.id, { ports, writesEnabled: true }));
  const v2 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('Two')));
  await run(w, { actor: me }, (tx) => cancelAssistantProposal(tx, caller, v2.id));
  const v3 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('Three')));
  const v4 = await run(w, { actor: me }, (tx) => proposeAssistantWrite(tx, caller, input('Four')));
  const log1 = await events(v1.id);
  assert.deepEqual(
    log1.map((e) => e.event),
    ['propose', 'approve', 'execute_ok'],
  );
  for (const e of log1.slice(0, 1)) assert.equal(e.actor_id, me);
  assert.ok(
    log1.every((e) => String(e.correlation_id).startsWith('req-')),
    'the request correlation id, as before',
  );
  assert.deepEqual(
    (await events(v3.id)).map((e) => e.event),
    ['propose', 'supersede'],
  );
  assert.equal((await row(v4.id)).state, 'PENDING');
});

test('N1.10 the application sweep writes exactly the contract event: no actor, no failure code, the job id, the database time, the real previous state, once', async () => {
  const pending = await make(wSweep, uuidv7());
  const approved = await make(wSweep, uuidv7(), { approved: true });
  const live = await make(wSweep, uuidv7(), { live: true });
  const n = await run(wSweep, {}, (tx) => expireStaleAssistantProposals(tx, Date.now()).then(swept));
  assert.equal(n, 2);
  const [ep] = await events(pending);
  const [ea] = await events(approved);
  assert.deepEqual([ep.event, ep.from_state, ep.to_state, ep.actor_id, ep.failure_code, ep.correlation_id], ['expire', 'PENDING', 'EXPIRED', null, null, CORR]);
  assert.deepEqual(
    [ea.event, ea.from_state, ea.to_state, ea.actor_id, ea.failure_code, ea.correlation_id],
    ['expire', 'APPROVED', 'EXPIRED', null, null, CORR],
  );
  assert.deepEqual(await events(live), []);
  assert.equal(await run(wSweep, {}, (tx) => expireStaleAssistantProposals(tx, Date.now()).then(swept)), 0, 'a second run adds nothing');
  assert.equal((await events(pending)).length, 1);
});

// ================================================================================= N2

const REDACT = `payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}'::jsonb, redacted_at = now(), version = version + 1`;
async function closedOf(world: World, actor: string, o: Parameters<typeof make>[2] = {}, to = 'REJECTED') {
  const id = await make(world, actor, o);
  await run(world, { actor }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = $2, version = version + 1 WHERE id = $1`, [id, to]));
  return id;
}
const RECEIPT = (world: World) => ({
  customerId: uuidv7(),
  branchId: world.branchId,
  modeCode: 'CASH',
  amount: '500.00',
  receiptDate: '2026-11-20',
  reference: 'UPI-77882',
});

test('N2.1 the deterministic redaction succeeds for a service and for the owner: the personal keys leave, nothing replaces them, ids, amount and hash stay', async () => {
  const a = uuidv7();
  const c = await closedOf(w, a);
  const before = await row(c);
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${REDACT} WHERE id = $1`, [c], 'retention'), 'OK');
  const after = await row(c);
  assert.deepEqual(after.payload, {}, 'a customer payload held only personal keys');
  assert.deepEqual(after.display, {});
  assert.equal(after.payload_hash, before.payload_hash, 'the hash of the ORIGINAL payload stays as evidence');
  assert.deepEqual([after.state, after.actor_id, after.action, after.version], [before.state, before.actor_id, before.action, before.version + 1]);
  const r = RECEIPT(w);
  const owner = uuidv7();
  const rc = await closedOf(w, owner, { payload: r, action: 'receipt.create' });
  assert.equal(
    await state(run(w, { actor: owner }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET ${REDACT} WHERE id = $1`, [rc]))),
    'OK',
    'the owner too',
  );
  assert.deepEqual(
    (await row(rc)).payload,
    { customerId: r.customerId, branchId: r.branchId, modeCode: 'CASH', amount: '500.00', receiptDate: '2026-11-20' },
    'only the reference left; ids, amount, mode and date stay',
  );
});

test('N2.2 invented values are refused: name, mobile, note, extra keys, another amount', async () => {
  const forged: Array<[string, string]> = [
    ['an invented name', `payload = '{"name":"SOMEONE ELSE"}'`],
    ['an invented mobile', `payload = '{"mobile":"9000000000"}'`],
    ['an invented note', `payload = '{"note":"fabricated"}'`],
    ['name, mobile and note together', `payload = '{"name":"X","mobile":"9000000000","note":"y"}'`],
    ['the original payload with a note added', `payload = payload || '{"note":"added"}'::jsonb`],
    ['the personal keys kept', `payload = payload`],
    ['an empty object where keys should remain', `payload = '{}'`],
  ];
  for (const [name, set] of forged) {
    const r = RECEIPT(w);
    const id = await closedOf(w, uuidv7(), { payload: { ...r }, action: 'receipt.create' });
    const stamp = `display = '{}', redacted_at = now(), version = version + 1`;
    assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${set}, ${stamp} WHERE id = $1`, [id], 'retention'), '23000', name);
    assert.equal((await row(id)).redacted_at, null, `${name}: nothing was redacted`);
  }
  const id = await closedOf(w, uuidv7(), { payload: RECEIPT(w), action: 'receipt.create' });
  assert.equal(
    await sv(
      w,
      `UPDATE ai.assistant_write_proposal SET payload = jsonb_set(ai.assistant_write_proposal_redacted_payload(payload), '{amount}', '"99999.00"'), display = '{}', redacted_at = now(), version = version + 1 WHERE id = $1`,
      [id],
      'retention',
    ),
    '23000',
    'a changed amount',
  );
});

test('N2.3 a fabricated display is refused; only the empty display is accepted', async () => {
  const stamp = `payload = ai.assistant_write_proposal_redacted_payload(payload), redacted_at = now(), version = version + 1`;
  for (const display of [
    `'{"rows":[["Amount","INR 99999"]]}'`,
    `'{"rows":[]}'`,
    `'{"rows":[["Customer","Ramesh Patil"]]}'`,
    `'[]'`,
    `'null'::jsonb`,
    `'{"redacted":true}'`,
  ])
    assert.equal(
      await sv(w, `UPDATE ai.assistant_write_proposal SET display = ${display}, ${stamp} WHERE id = $1`, [await closedOf(w, uuidv7())], 'retention'),
      '23000',
      display,
    );
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET display = '{}', ${stamp} WHERE id = $1`, [await closedOf(w, uuidv7())], 'retention'), 'OK');
});

test('N2.4 the redaction time is the database time: a future, a past or an invented timestamp is refused', async () => {
  const body = `payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}', version = version + 1`;
  for (const at of [
    `now() + interval '10 years'`,
    `now() + interval '1 second'`,
    `now() - interval '1 day'`,
    `'2001-01-01'::timestamptz`,
    `clock_timestamp() + interval '1 hour'`,
  ])
    assert.equal(
      await sv(w, `UPDATE ai.assistant_write_proposal SET ${body}, redacted_at = ${at} WHERE id = $1`, [await closedOf(w, uuidv7())], 'retention'),
      '23000',
      at,
    );
  const ok = await closedOf(w, uuidv7());
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${body}, redacted_at = now() WHERE id = $1`, [ok], 'retention'), 'OK');
  const r = await db.admin.query<{ same: boolean }>(
    `SELECT redacted_at <= now() AND redacted_at > now() - interval '1 minute' AS same FROM ai.assistant_write_proposal WHERE id = $1`,
    [ok],
  );
  assert.equal(r.rows[0]!.same, true);
});

test('N2.5 a partial redaction is refused, whichever part is missing', async () => {
  const parts: Array<[string, string]> = [
    ['payload only', `payload = ai.assistant_write_proposal_redacted_payload(payload), version = version + 1`],
    ['display only', `display = '{}', version = version + 1`],
    ['the stamp only', `redacted_at = now(), version = version + 1`],
    ['payload and display, no stamp', `payload = ai.assistant_write_proposal_redacted_payload(payload), display = '{}', version = version + 1`],
    ['payload and stamp, display left', `payload = ai.assistant_write_proposal_redacted_payload(payload), redacted_at = now(), version = version + 1`],
    ['display and stamp, payload left', `display = '{}', redacted_at = now(), version = version + 1`],
  ];
  for (const [name, set] of parts) {
    const id = await closedOf(w, uuidv7());
    assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${set} WHERE id = $1`, [id], 'retention'), '23000', name);
    const after = await row(id);
    assert.deepEqual([after.redacted_at, after.display.rows !== undefined], [null, true], `${name}: untouched`);
  }
});

test('N2.6 a second redaction is refused by the database and is a harmless no-op through the application function', async () => {
  const id = await closedOf(w, uuidv7());
  assert.equal(await run(w, {}, (tx) => redactClosedAssistantProposal(tx, id)), true, 'the application function redacts it');
  const once = await row(id);
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${REDACT} WHERE id = $1`, [id], 'retention'), '23000', 'the database refuses a second one');
  assert.equal(await run(w, {}, (tx) => redactClosedAssistantProposal(tx, id)), false, 'the function says there was nothing to do');
  const twice = await row(id);
  assert.deepEqual(
    [twice.payload, twice.display, twice.version, String(twice.redacted_at)],
    [once.payload, once.display, once.version, String(once.redacted_at)],
    'nothing moved',
  );
  const open = await make(w, uuidv7());
  assert.equal(await run(w, {}, (tx) => redactClosedAssistantProposal(tx, open)), false, 'an open proposal is never redacted');
  assert.equal((await row(open)).redacted_at, null);
});

test('N2.7 a redacted proposal can never be approved, executed, cancelled, reopened or edited', async () => {
  const me = uuidv7();
  const id = await closedOf(w, me, {}, 'EXPIRED');
  await run(w, {}, (tx) => redactClosedAssistantProposal(tx, id));
  const moves: Array<[string, string]> = [
    ['approve', `state = 'APPROVED', approved_at = now()`],
    ['execute', `state = 'EXECUTED', executed_at = now(), domain_ref = 'X'`],
    ['cancel', `state = 'REJECTED'`],
    ['reopen', `state = 'PENDING'`],
    ['supersede', `state = 'SUPERSEDED'`],
  ];
  for (const [name, set] of moves)
    assert.equal(
      await state(run(w, { actor: me }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET ${set}, version = version + 1 WHERE id = $1`, [id]))),
      '23000',
      name,
    );
  assert.equal(
    await state(run(w, { actor: me }, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET payload = '{"name":"back"}' WHERE id = $1`, [id]))),
    '23000',
    'the payload cannot be restored or replaced',
  );
  const ports: WritePorts = { 'customer.create': {} as WritePort, 'receipt.create': {} as WritePort };
  const att = await state(
    run(w, { actor: me }, (tx) => approveAssistantProposal(tx, caller, id, { payloadHash: 'a'.repeat(64), stepUpSatisfied: true, writesEnabled: true })),
  );
  const exe = await state(run(w, { actor: me }, (tx) => executeAssistantProposal(tx, caller, id, { ports, writesEnabled: true })));
  assert.deepEqual([att, exe], ['INVALID_TRANSITION', 'INVALID_TRANSITION'], 'the application agrees');
  const view = await run(w, { actor: me }, (tx) => getAssistantProposal(tx, id));
  assert.deepEqual([view.redacted, view.display, view.state], [true, [], 'EXPIRED']);
});

test('N2.8 the original personal data is gone from the proposal, and a redaction writes no log row and no audit row', async () => {
  const me = uuidv7();
  const v = await run(w, { actor: me }, (tx) =>
    proposeAssistantWrite(tx, caller, {
      origin: 'typed',
      action: 'customer.create',
      payload: { name: 'Zubeida Khatoon', mobile: '9123456780', village: 'Baramati', gstin: '27AAPFU0939F1ZV' },
      display: { rows: [['Name', 'Zubeida Khatoon']] },
      toolVersion: 1,
      policyVersion: 'p1',
      chatReceiptLimit: 1,
      writesEnabled: true,
    }),
  );
  await run(w, { actor: me }, (tx) => cancelAssistantProposal(tx, caller, v.id));
  const needles = ['Zubeida', '9123456780', 'Baramati', '27AAPFU0939F1ZV'];
  const dump = async () =>
    JSON.stringify([
      await db.admin.query(`SELECT * FROM ai.assistant_write_proposal WHERE id = $1`, [v.id]),
      await db.admin.query(`SELECT * FROM ai.assistant_write_proposal_event WHERE proposal_id = $1`, [v.id]),
      await db.admin.query(`SELECT * FROM shared.audit_event WHERE target_id = $1`, [v.id]),
    ]).replace(/"payload_hash":"[0-9a-f]{64}"/g, '');
  const logBefore = (await events(v.id)).length;
  const auditBefore = (await db.admin.query(`SELECT 1 FROM shared.audit_event WHERE target_id = $1`, [v.id])).rowCount;
  const beforeDump = await dump();
  assert.ok(
    needles.some((n) => beforeDump.includes(n)),
    'the personal data was there before',
  );
  assert.equal(await run(w, {}, (tx) => redactClosedAssistantProposal(tx, v.id)), true);
  const afterDump = await dump();
  for (const n of needles) assert.ok(!afterDump.includes(n), `${n} is gone from the proposal, the log and the audit rows`);
  assert.equal((await events(v.id)).length, logBefore, 'no log row was written by the redaction');
  assert.equal((await db.admin.query(`SELECT 1 FROM shared.audit_event WHERE target_id = $1`, [v.id])).rowCount, auditBefore, 'and no audit row');
});

test('N2.9 hash behaviour: unredacted proposals are unchanged; a redacted one no longer matches its hash, openly (it keeps the hash of the original, and says so with redacted_at)', async () => {
  const id = await closedOf(w, uuidv7());
  const live = await row(id);
  const rec = (r: Record<string, any>): ProposalRecord =>
    ({
      id: r.id,
      tenantId: r.tenant_id,
      actorId: r.actor_id,
      origin: r.origin,
      action: r.action,
      targetRef: r.target_ref,
      branchId: r.branch_id,
      payload: r.payload,
      payloadHash: r.payload_hash,
      tier: r.tier,
      toolVersion: r.tool_version,
      policyVersion: r.policy_version,
      createdAt: new Date(r.created_at).getTime(),
      expiresAt: new Date(r.expires_at).getTime(),
      state: r.state,
      approvedAt: null,
      executedAt: null,
      domainRef: null,
      failureCode: null,
      version: r.version,
    }) as ProposalRecord;
  assert.doesNotThrow(() => assertIntegrity(rec(live)), 'an unredacted proposal still verifies against its stored hash');
  assert.equal(
    (await db.admin.query<{ h: string }>(`SELECT ai.assistant_write_proposal_hash($1::jsonb) AS h`, [JSON.stringify(live.payload)])).rows[0]!.h,
    live.payload_hash,
  );
  await run(w, {}, (tx) => redactClosedAssistantProposal(tx, id));
  const red = await row(id);
  assert.equal(red.payload_hash, live.payload_hash, 'the stored hash is untouched (it is the hash of the original payload)');
  assert.notEqual(
    (await db.admin.query<{ h: string }>(`SELECT ai.assistant_write_proposal_hash($1::jsonb) AS h`, [JSON.stringify(red.payload)])).rows[0]!.h,
    red.payload_hash,
    'the stripped payload does not hash to it',
  );
  assert.ok(red.redacted_at, 'and the row says why');
  assert.throws(
    () => assertIntegrity(rec(red)),
    { code: 'PAYLOAD_CHANGED' },
    'a check against the stripped payload fails loudly; it is never reached for a closed proposal',
  );
});

test('N2.10 the database representation and the application constant are the same, on awkward payloads, and applying it twice changes nothing', async () => {
  const samples: Array<Record<string, string>> = [
    CUSTOMER,
    { name: 'रमेश', mobile: '9876543210' },
    RECEIPT(w),
    { customerId: uuidv7(), branchId: uuidv7(), modeCode: 'UPI', amount: '10.50', receiptDate: '2026-11-20' },
    { name: 'N', Name: 'kept: another key', reference: 'r' },
    { amount: '1.00' },
  ];
  for (const s of samples) {
    const sql = (
      await db.admin.query<{ p: Record<string, string> }>(`SELECT ai.assistant_write_proposal_redacted_payload($1::jsonb) AS p`, [JSON.stringify(s)])
    ).rows[0]!.p;
    const js = Object.fromEntries(Object.entries(s).filter(([k]) => !PERSONAL_PAYLOAD_KEYS.includes(k)));
    assert.deepEqual(sql, js, JSON.stringify(s));
    const again = (
      await db.admin.query<{ p: Record<string, string> }>(`SELECT ai.assistant_write_proposal_redacted_payload($1::jsonb) AS p`, [JSON.stringify(sql)])
    ).rows[0]!.p;
    assert.deepEqual(again, sql, 'idempotent');
  }
  assert.deepEqual([...PERSONAL_PAYLOAD_KEYS], ['name', 'mobile', 'village', 'gstin', 'reference'], 'exactly the list of decision D-T3b-08');
});

test('N2.11 isolation holds around redaction: another franchise cannot redact, a colleague cannot see the row, an unknown service word is nothing', async () => {
  const me = uuidv7();
  const id = await closedOf(w, me);
  assert.equal(
    await sv(wOther, `UPDATE ai.assistant_write_proposal SET ${REDACT} WHERE id = $1`, [id], 'retention'),
    'OK',
    'it matches no row in another franchise',
  );
  assert.equal((await row(id)).redacted_at, null, 'so nothing happened');
  assert.equal(await run(wOther, {}, (tx) => redactClosedAssistantProposal(tx, id)), false);
  assert.equal(await sv(w, `UPDATE ai.assistant_write_proposal SET ${REDACT} WHERE id = $1`, [id], 'admin'), 'OK', 'an unknown word sees no rows');
  assert.equal((await row(id)).redacted_at, null);
  assert.equal(
    (await run(w, { actor: uuidv7() }, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id]))).rowCount,
    0,
    'a colleague sees nothing',
  );
});
