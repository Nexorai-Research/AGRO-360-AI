import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import {
  approveAssistantProposal,
  cancelAssistantProposal,
  executeAssistantProposal,
  expireStaleAssistantProposals,
  getAssistantProposal,
  proposeAssistantWrite,
} from '../../modules/ai/src/application/assistant-proposals.ts';
import type { ProposalCaller, ProposeInput, WritePort, WritePorts } from '../../modules/ai/src/application/assistant-proposals.ts';
import { ageProposal } from '../helpers/assistant-proposal-time.ts';
import { PROPOSAL_TTL_MS } from '../../modules/ai/src/domain/assistant-proposal.ts';
/** One sweep as the tests use it: no proposal may fail, and the count of expired ones is what they compare. */
const swept = (r: { expired: number; failed: unknown[] }): number => {
  assert.deepEqual(r.failed, [], 'no proposal failed in the sweep');
  return r.expired;
};

// WP-T3b approve and execute against a real PostgreSQL (migration 0100). The business modules are NOT used: the ports write to a scratch table, which lets the tests see exactly
// what a failed or repeated execute leaves behind. Every test that could let a write slip through counts the scratch rows.
let db: TestDb;
let w: World;
let w2: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'ax1' });
  w2 = await seedWorld(db, { code: 'ax2' });
  await db.admin.query(`CREATE TABLE public.t3b_probe (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, payload jsonb NOT NULL)`);
  await db.admin.query(`GRANT ALL ON public.t3b_probe TO agro_app`);
});
after(async () => {
  await db.drop();
});

// the proposal's birth time is the database clock (N6), so the simulated clock of these tests starts at the real time
const T0 = Date.now();
const MIN = 60_000;
const run = <T>(world: World, actor: string, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, { ...world.ctx, actorId: actor }, fn);
const FULL = ['ai.assistant.use', 'customer.create', 'receipt.create'];
const caller = (extra: Partial<ProposalCaller> = {}): ProposalCaller => ({ permissions: FULL, branchScope: [], ...extra });
const customerInput = (name = 'Ramesh Patil'): ProposeInput => ({
  origin: 'model',
  action: 'customer.create',
  payload: { name, mobile: '9876543210' },
  display: { rows: [['Name', name]] },
  toolVersion: 1,
  policyVersion: 'ai-policy-1',
  chatReceiptLimit: 10000,
  writesEnabled: true,
});
const receiptInput = (world: World): ProposeInput => ({
  origin: 'typed',
  action: 'receipt.create',
  payload: { customerId: uuidv7(), branchId: world.branchId, modeCode: 'CASH', amount: '500.00', receiptDate: '2026-12-02' },
  display: { rows: [['Amount', '500.00']] },
  toolVersion: 1,
  policyVersion: 'ai-policy-1',
  chatReceiptLimit: 10000,
  writesEnabled: true,
});
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
const probeCount = async () => Number((await db.admin.query<{ n: string }>(`SELECT count(*) AS n FROM public.t3b_probe`)).rows[0]!.n);
const rowOf = (id: string) => db.admin.query(`SELECT * FROM ai.assistant_write_proposal WHERE id = $1`, [id]).then((r) => r.rows[0]);
const eventsOf = (id: string) =>
  db.admin
    .query<{ event: string }>(`SELECT event FROM ai.assistant_write_proposal_event WHERE proposal_id = $1 ORDER BY at, id`, [id])
    .then((r) => r.rows.map((e) => e.event));

/** A port that writes one scratch row and reads it back; `calls` counts the invocations. */
function port(over: Partial<WritePort> = {}): WritePort & { calls: number } {
  const p = {
    calls: 0,
    async run(tx: Tx, payload: Record<string, unknown>, ctx: { proposalId: string; idempotencyKey: string }) {
      p.calls += 1;
      assert.equal(ctx.idempotencyKey, `assistant-proposal:${ctx.proposalId}`, 'the key is derived from the proposal and never changes');
      const id = uuidv7();
      await tx.query(`INSERT INTO public.t3b_probe (id, tenant_id, payload) VALUES ($1, shared.current_tenant(), $2::jsonb)`, [id, JSON.stringify(payload)]);
      return { ref: id };
    },
    async verify(tx: Tx, ref: string, payload: Record<string, unknown>) {
      const r = (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM public.t3b_probe WHERE id = $1`, [ref])).rows[0];
      if (!r) return { verified: false as const, reason: 'record not found' };
      if (JSON.stringify(r.payload) !== JSON.stringify(payload) && Object.keys(payload).some((k) => (r.payload as Record<string, unknown>)[k] !== payload[k]))
        return { verified: false as const, reason: 'fields differ' };
      return { verified: true as const, record: { id: ref } };
    },
    ...over,
  };
  return p;
}
const ports = (p: WritePort): WritePorts => ({ 'customer.create': p, 'receipt.create': p });

/** Proposes and approves one proposal of `actor`. */
async function approved(world: World, actor: string, input: ProposeInput = customerInput(), at = T0) {
  const v = await run(world, actor, (tx) => proposeAssistantWrite(tx, caller(), input, at));
  const a = await run(world, actor, (tx) =>
    approveAssistantProposal(tx, caller(), v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true }, at + MIN),
  );
  assert.equal(a.status, 'approved');
  return v;
}
const exec = (world: World, actor: string, id: string, p: WritePort, at = T0 + 2 * MIN, c = caller(), writesEnabled = true) =>
  run(world, actor, (tx) => executeAssistantProposal(tx, c, id, { ports: ports(p), writesEnabled, chatReceiptLimit: 10000 }, at));

test('approve: only the exact hash, only by the owner, once; a wrong hash is recorded as a security event and changes nothing', async () => {
  const me = uuidv7();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput(), T0));
  const bad = await run(w, me, (tx) =>
    approveAssistantProposal(tx, caller(), v.id, { payloadHash: 'f'.repeat(64), stepUpSatisfied: true, writesEnabled: true }, T0 + MIN),
  );
  assert.equal(bad.status, 'refused');
  assert.equal((await rowOf(v.id)).state, 'PENDING', 'a wrong hash approves nothing');
  assert.deepEqual(await eventsOf(v.id), ['propose', 'approve_refused'], 'the refusal is persisted, not rolled back with an exception');
  const denied = await db.admin.query(
    `SELECT 1 FROM shared.audit_event WHERE tenant_id = $1 AND target_id = $2 AND action = 'ai.assistant.approve' AND outcome = 'DENIED'`,
    [w.tenantId, v.id],
  );
  assert.equal(denied.rowCount, 1);
  for (const junk of [undefined, null, 42, '', {}]) {
    const r = await run(w, me, (tx) =>
      approveAssistantProposal(tx, caller(), v.id, { payloadHash: junk, stepUpSatisfied: true, writesEnabled: true }, T0 + MIN),
    );
    assert.equal(r.status, 'refused', `hash ${JSON.stringify(junk)}`);
  }
  const colleague = uuidv7();
  assert.equal(
    await code(
      run(w, colleague, (tx) =>
        approveAssistantProposal(tx, caller(), v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true }, T0 + MIN),
      ),
    ),
    'NOT_FOUND',
    'another person cannot approve',
  );
  assert.equal(
    await code(
      run(w2, me, (tx) => approveAssistantProposal(tx, caller(), v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true }, T0 + MIN)),
    ),
    'NOT_FOUND',
    'another franchise cannot approve',
  );
  const ok = await run(w, me, (tx) =>
    approveAssistantProposal(tx, caller(), v.id, { payloadHash: v.payloadHash, stepUpSatisfied: false, writesEnabled: true }, T0 + MIN),
  );
  assert.equal(ok.status, 'approved', 'a customer needs no step-up');
  const row = await rowOf(v.id);
  assert.equal(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime(), PROPOSAL_TTL_MS, 'approval does not extend the lifetime');
  const again = await run(w, me, (tx) =>
    approveAssistantProposal(tx, caller(), v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true }, T0 + 2 * MIN),
  );
  assert.equal(again.status, 'already_approved');
  assert.deepEqual(await eventsOf(v.id), ['propose', ...Array(6).fill('approve_refused'), 'approve'], 'one approve event even after a repeat');
});

test('approve: a receipt needs a satisfied step-up; permissions, branch scope, expiry and the switch are checked now', async () => {
  const me = uuidv7();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), receiptInput(w), T0));
  const approve = (c: ProposalCaller, over: Partial<{ stepUpSatisfied: boolean; writesEnabled: boolean }> = {}, at = T0 + MIN) =>
    run(w, me, (tx) => approveAssistantProposal(tx, c, v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true, ...over }, at));
  assert.equal(await code(approve(caller(), { stepUpSatisfied: false })), 'FRESH_AUTH_REQUIRED');
  assert.equal(await code(approve(caller(), { stepUpSatisfied: undefined as unknown as boolean })), 'FRESH_AUTH_REQUIRED', 'a missing answer is not a yes');
  assert.equal(await code(approve(caller({ permissions: ['ai.assistant.use'] }))), 'AI_TOOL_DENIED', 'the tool permission was removed after the proposal');
  assert.equal(await code(approve(caller({ permissions: ['receipt.create'] }))), 'AI_TOOL_DENIED', 'ai.assistant.use is part of the pair');
  assert.equal(await code(approve(caller({ branchScope: [uuidv7()] }))), 'FORBIDDEN', 'the branch left the person scope');
  assert.equal(await code(approve(caller(), { writesEnabled: false })), 'AI_WRITES_DISABLED');
  assert.equal(await code(approve(caller(), {}, T0 + PROPOSAL_TTL_MS + MIN)), 'INVALID_TRANSITION', 'expired');
  assert.equal((await rowOf(v.id)).state, 'PENDING', 'no refused attempt changed the state');
  assert.equal((await approve(caller())).status, 'approved');
});

test('execute: one write, read back, EXECUTED; a repeat and a race write nothing more', async () => {
  const me = uuidv7();
  const v = await approved(w, me);
  const p = port();
  const before = await probeCount();
  const first = await exec(w, me, v.id, p);
  assert.equal(first.status, 'executed');
  assert.equal(first.status === 'executed' && first.replayed, false);
  assert.equal(first.status === 'executed' && first.verification.verified, true);
  assert.equal(await probeCount(), before + 1);
  const row = await rowOf(v.id);
  assert.deepEqual([row.state, row.domain_ref === (first.status === 'executed' ? first.result.ref : null)], ['EXECUTED', true]);
  assert.deepEqual(await eventsOf(v.id), ['propose', 'approve', 'execute_ok']);
  const replay = await exec(w, me, v.id, p, T0 + 3 * MIN);
  assert.equal(replay.status === 'executed' && replay.replayed, true);
  assert.equal(p.calls, 1, 'the port ran once');
  assert.equal(await probeCount(), before + 1, 'a repeat writes nothing');
  assert.equal(
    await code(
      run(w, me, (tx) =>
        approveAssistantProposal(tx, caller(), v.id, { payloadHash: v.payloadHash, stepUpSatisfied: true, writesEnabled: true }, T0 + 3 * MIN),
      ),
    ),
    'INVALID_TRANSITION',
    'an approval is single use',
  );
  assert.equal(
    await code(run(w, me, (tx) => cancelAssistantProposal(tx, caller(), v.id, T0 + 3 * MIN))),
    'INVALID_TRANSITION',
    'an executed proposal cannot be cancelled',
  );

  // a race: several executes of one approved proposal, even with different request keys, produce one record
  const racer = uuidv7();
  const rv = await approved(w, racer, customerInput('Racing Person'));
  const rp = port();
  const b2 = await probeCount();
  const results = await Promise.all(Array.from({ length: 6 }, () => exec(w, racer, rv.id, rp)));
  assert.equal(await probeCount(), b2 + 1, 'exactly one record');
  assert.equal(rp.calls, 1);
  assert.equal(results.filter((r) => r.status === 'executed' && !r.replayed).length, 1, 'one real execution, the rest replays');
  assert.equal((await eventsOf(rv.id)).filter((e) => e === 'execute_ok').length, 1);
});

test('execute re-checks everything now and refuses without any write: state, owner, expiry, permissions, branch, switch', async () => {
  const me = uuidv7();
  const pending = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput('Not Approved'), T0));
  const p = port();
  const before = await probeCount();
  assert.equal(await code(exec(w, me, pending.id, p)), 'INVALID_TRANSITION', 'a proposal that was never approved');
  const a = await approved(w, uuidv7(), customerInput('Owned By Someone'));
  const stranger = uuidv7();
  assert.equal(await code(exec(w, stranger, a.id, p)), 'NOT_FOUND', 'only the owner executes');
  assert.equal(
    await code(run(w2, stranger, (tx) => executeAssistantProposal(tx, caller(), a.id, { ports: ports(p), writesEnabled: true }, T0 + 2 * MIN))),
    'NOT_FOUND',
    'another franchise',
  );
  const owner = uuidv7();
  const b = await approved(w, owner, customerInput('Revalidated'));
  assert.equal(
    await code(exec(w, owner, b.id, p, T0 + 2 * MIN, caller({ permissions: ['ai.assistant.use'] }))),
    'AI_TOOL_DENIED',
    'permission revoked after approval',
  );
  assert.equal(
    await code(exec(w, owner, b.id, p, T0 + 2 * MIN, caller({ permissions: ['customer.create'] }))),
    'AI_TOOL_DENIED',
    'ai.assistant.use revoked after approval',
  );
  assert.equal(await code(exec(w, owner, b.id, p, T0 + 2 * MIN, caller(), false)), 'AI_WRITES_DISABLED', 'the switch is checked at execute too');
  assert.equal(await code(exec(w, owner, b.id, p, T0 + PROPOSAL_TTL_MS + MIN)), 'INVALID_TRANSITION', 'expired between approve and execute');
  assert.equal(p.calls, 0, 'no refused execute reached the port');
  assert.equal(await probeCount(), before);
  assert.equal((await rowOf(b.id)).state, 'APPROVED', 'a refusal does not burn the approval');
  const ok = await exec(w, owner, b.id, p, T0 + 2 * MIN);
  assert.equal(ok.status, 'executed', 'and the person can still execute within the lifetime');

  const r = uuidv7();
  const rv = await approved(w, r, receiptInput(w));
  assert.equal(await code(exec(w, r, rv.id, p, T0 + 2 * MIN, caller({ branchScope: [uuidv7()] }))), 'FORBIDDEN', 'branch scope changed');
  const cancelled = await run(w, r, (tx) => cancelAssistantProposal(tx, caller(), rv.id, T0 + 2 * MIN));
  assert.equal(cancelled.changed, true, 'an approved proposal can still be cancelled');
  assert.equal(await code(exec(w, r, rv.id, p)), 'INVALID_TRANSITION', 'a cancelled proposal never executes');
  const s1 = await approved(w, uuidv7(), customerInput('Old One'));
  const s1owner = (await rowOf(s1.id)).actor_id as string;
  await run(w, s1owner, (tx) => proposeAssistantWrite(tx, caller(), customerInput('New One'), T0 + 2 * MIN));
  assert.equal(await code(exec(w, s1owner, s1.id, p, T0 + 3 * MIN)), 'INVALID_TRANSITION', 'a superseded proposal never executes');
});

test('execute failure semantics: a refusal by the owner is FAILED and leaves nothing; an unexpected error leaves the proposal APPROVED; a failed read-back is FAILED', async () => {
  const before = await probeCount();
  // 1. the owning function refuses after it already wrote: the savepoint removes the write
  const a = uuidv7();
  const va = await approved(w, a);
  const refusing = port({
    async run(tx, payload) {
      await tx.query(`INSERT INTO public.t3b_probe (id, tenant_id, payload) VALUES ($1, shared.current_tenant(), $2::jsonb)`, [
        uuidv7(),
        JSON.stringify(payload),
      ]);
      throw new DomainError('DUPLICATE_MOBILE', 'a customer with this mobile exists');
    },
  });
  const out = await exec(w, a, va.id, refusing);
  assert.equal(out.status, 'failed');
  assert.equal(out.status === 'failed' && out.code, 'DUPLICATE_MOBILE');
  assert.equal(await probeCount(), before, 'the half-written record was rolled back');
  const rowA = await rowOf(va.id);
  assert.deepEqual([rowA.state, rowA.failure_code, rowA.domain_ref], ['FAILED', 'DUPLICATE_MOBILE', null]);
  assert.deepEqual(await eventsOf(va.id), ['propose', 'approve', 'execute_fail']);
  assert.equal(await code(exec(w, a, va.id, port())), 'INVALID_TRANSITION', 'a failed proposal is not retried; a new one is needed');
  // 2. an unexpected error rolls everything back; the person may retry
  const b = uuidv7();
  const vb = await approved(w, b, customerInput('Crash Test'));
  const crashing = port({
    async run(tx, payload) {
      await tx.query(`INSERT INTO public.t3b_probe (id, tenant_id, payload) VALUES ($1, shared.current_tenant(), $2::jsonb)`, [
        uuidv7(),
        JSON.stringify(payload),
      ]);
      throw new Error('connection lost');
    },
  });
  assert.equal(await code(exec(w, b, vb.id, crashing)), 'connection lost');
  assert.equal(await probeCount(), before, 'nothing written');
  assert.equal((await rowOf(vb.id)).state, 'APPROVED', 'still approved, safe to retry');
  assert.equal((await exec(w, b, vb.id, port())).status, 'executed', 'the retry creates exactly one record');
  assert.equal(await probeCount(), before + 1);
  // 3. the record read back does not match: FAILED, no record
  const c = uuidv7();
  const vc = await approved(w, c, customerInput('Mismatch'));
  const lying = port({
    async verify() {
      return { verified: false as const, reason: 'amount differs' };
    },
  });
  const bad = await exec(w, c, vc.id, lying);
  assert.equal(bad.status === 'failed' && bad.code, 'PAYLOAD_CHANGED');
  assert.equal(await probeCount(), before + 1, 'the unverified record was rolled back');
  assert.equal((await rowOf(vc.id)).state, 'FAILED');
});

test('the switch refuses propose, approve and execute (fail closed) but never blocks get or cancel; nothing is written while off', async () => {
  const me = uuidv7();
  const v = await run(w, me, (tx) => proposeAssistantWrite(tx, caller(), customerInput('Switch Test'), T0));
  assert.equal(await code(run(w, me, (tx) => proposeAssistantWrite(tx, caller(), { ...customerInput(), writesEnabled: false }, T0))), 'AI_WRITES_DISABLED');
  assert.equal(
    await code(run(w, me, (tx) => proposeAssistantWrite(tx, caller(), { ...customerInput(), writesEnabled: undefined as unknown as boolean }, T0))),
    'AI_WRITES_DISABLED',
  );
  assert.equal(
    await code(run(w, me, (tx) => proposeAssistantWrite(tx, caller(), { ...customerInput(), writesEnabled: 'true' as unknown as boolean }, T0))),
    'AI_WRITES_DISABLED',
  );
  assert.equal((await run(w, me, (tx) => getAssistantProposal(tx, v.id, T0))).state, 'PENDING');
  assert.equal((await run(w, me, (tx) => cancelAssistantProposal(tx, caller(), v.id, T0))).changed, true);
});

test('expiry sweep: closes only time-expired open proposals, once, with an event each; nothing is deleted and no business write happens', async () => {
  // the database clock decides which proposals the sweep may expire (a service cannot expire a live one), so these are made in the past
  const P0 = Date.now();
  const a = uuidv7();
  const b = uuidv7();
  const c = uuidv7();
  const pa = await run(w2, a, (tx) => proposeAssistantWrite(tx, caller(), customerInput('Sweep A'), P0));
  const pb = await approved(w2, b, customerInput('Sweep B'), P0);
  const pc = await run(w2, c, (tx) => proposeAssistantWrite(tx, caller(), customerInput('Sweep C'), P0 + 8 * MIN));
  await ageProposal(db.admin, pa.id); // the database clock decides: these two have waited past their time, C has not
  await ageProposal(db.admin, pb.id);
  const before = await probeCount();
  const late = P0 + PROPOSAL_TTL_MS + MIN;
  const n = await run(w2, uuidv7(), (tx) => expireStaleAssistantProposals(tx, late).then(swept));
  assert.equal(n, 2, 'A (pending) and B (approved) are past their time; C is still inside it');
  assert.deepEqual([(await rowOf(pa.id)).state, (await rowOf(pb.id)).state, (await rowOf(pc.id)).state], ['EXPIRED', 'EXPIRED', 'PENDING']);
  assert.deepEqual(await eventsOf(pa.id), ['propose', 'expire']);
  assert.equal(await run(w2, uuidv7(), (tx) => expireStaleAssistantProposals(tx, late).then(swept)), 0, 'a second run finds nothing');
  assert.equal(await probeCount(), before, 'no business write');
  assert.equal(await code(exec(w2, b, pb.id, port(), late)), 'INVALID_TRANSITION', 'an approval that expired cannot be executed');
  const stillOpenInW = Number(
    (
      await db.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND state IN ('PENDING','APPROVED')`, [
        w.tenantId,
      ])
    ).rows[0]!.n,
  );
  await run(w2, uuidv7(), (tx) => expireStaleAssistantProposals(tx, late + 60 * MIN).then(swept));
  const afterInW = Number(
    (
      await db.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND state IN ('PENDING','APPROVED')`, [
        w.tenantId,
      ])
    ).rows[0]!.n,
  );
  assert.equal(afterInW, stillOpenInW, 'a sweep in one franchise never touches another');
});
