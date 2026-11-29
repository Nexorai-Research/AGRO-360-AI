import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Tx } from '#kernel';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import {
  approveAssistantProposal,
  assertMayReadProposalResult,
  cancelAssistantProposal,
  executeAssistantProposal,
  getAssistantProposal,
  proposeAssistantWrite,
} from '../../modules/ai/src/application/assistant-proposals.ts';
import type { WritePorts } from '../../modules/ai/src/application/assistant-proposals.ts';

// WP-T3b C5 remediation: WHAT IS CHECKED AGAIN, AND WHEN. The real application functions, and the real controller, run against a stand-in database that answers their queries.
// Row locks, row security, triggers and real concurrency are NOT exercised here (C6).
//  E1 franchise AI switch at propose, approve and execute; monthly quota at propose only; get and cancel never blocked.
//  E2 the chat receipt limit at propose AND at execute, before the write.
//  E3 unchanged (D-T3b-05): a recent sign-in at approval; execution asks for none.
//  E4 a stored result needs the permissions still: being the same person is not enough.

const ID = '11111111-1111-7111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const BRANCH = '33333333-3333-4333-8333-333333333333';
const TENANT = '44444444-4444-4444-8444-444444444444';
const PERSON = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const NOW = Date.parse('2026-11-29T10:00:00Z');
const PAYLOAD = { customerId: CUSTOMER, branchId: BRANCH, modeCode: 'CASH', amount: '9000.00', receiptDate: '2026-11-29' };
const CUSTOMER_PAYLOAD = { name: 'Ramesh Patil', mobile: '9876543210' };
const PERMS = ['ai.assistant.use', 'receipt.create', 'customer.create'];
const ALLOWED = { permissions: PERMS, branchScope: [] as string[] };
const HASH = payloadHash(PAYLOAD);

interface Franchise {
  enabled?: boolean;
  disabledTools?: string[];
  quota?: number;
  used?: number;
}

/** The stand-in database. `franchise` can be changed between steps, as an administrator would. */
function world(over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: ID,
    tenant_id: TENANT,
    actor_id: PERSON,
    origin: 'typed',
    action: 'receipt.create',
    target_ref: CUSTOMER,
    branch_id: BRANCH,
    payload: PAYLOAD,
    payload_hash: HASH,
    display: { rows: [['Amount', 'INR 9000.00']] },
    tier: 'T3',
    tool_version: 1,
    policy_version: 'ai-policy-1',
    state: 'APPROVED',
    domain_ref: null,
    failure_code: null,
    created_at: new Date(NOW - 60_000),
    expires_at: new Date(NOW + 60_000),
    approved_at: new Date(NOW - 30_000),
    executed_at: null,
    redacted_at: null,
    version: 2,
    ...over,
  };
  const franchise: Franchise = {};
  const queries: string[] = [];
  const stored: { hash: string; response: unknown }[] = []; // an earlier answer under the caller's Idempotency-Key
  const answer = (sql: string, values: unknown[] = []): { rows: unknown[]; rowCount: number } => {
    queries.push(sql);
    const rows = (...r: unknown[]) => ({ rows: r, rowCount: r.length });
    if (/FROM ai\.setting/.test(sql))
      return rows({ enabled: franchise.enabled ?? true, disabled_tools: franchise.disabledTools ?? [], monthly_quota: franchise.quota ?? 100 });
    if (/FROM ai\.plan_quota/.test(sql)) return rows();
    if (/FROM ai\.tool_invocation/.test(sql)) return rows({ tool: 'x', calls: String(franchise.used ?? 0) });
    if (/FROM ai\.assistant_write_proposal WHERE/.test(sql)) {
      if (/state IN \(/.test(sql)) return rows(); // no other open proposal
      return values[1] === row.actor_id ? rows(row) : rows(); // the person is part of the WHERE clause
    }
    if (/current_tenant\(\)::text AS t/.test(sql)) return rows({ t: TENANT });
    if (/INSERT INTO shared\.idempotency_record/.test(sql)) return { rows: [], rowCount: stored.length ? 0 : 1 };
    if (/FROM shared\.idempotency_record/.test(sql)) return rows({ request_hash: stored[0]!.hash, status: 'COMPLETED', response: stored[0]!.response });
    return { rows: [], rowCount: 1 };
  };
  const txFor = (actorId: string) =>
    ({ ctx: { tenantId: TENANT, actorId, correlationId: 'corr-1' }, query: async (s: string, v?: unknown[]) => answer(s, v) }) as unknown as Tx;
  const tx = txFor(PERSON);
  const written: unknown[] = [];
  const port = {
    run: async (_tx: Tx, payload: Record<string, unknown>) => (written.push(payload), { ref: 'receipt-1' }),
    verify: async () => ({ verified: true as const, record: { id: 'receipt-1' } }),
  };
  const ports: WritePorts = { 'customer.create': port, 'receipt.create': port };
  const changed = (what: RegExp) => queries.filter((q) => what.test(q)).length;
  return {
    franchise,
    tx,
    txFor,
    written,
    stored,
    queries,
    inserts: () => changed(/INSERT INTO ai\.assistant_write_proposal /),
    updates: () => changed(/UPDATE ai\.assistant_write_proposal /),
    pool: { connect: async () => ({ on() {}, removeListener() {}, release() {}, query: async (s: string, v?: unknown[]) => answer(s, v) }) },
    execute: (extra: Record<string, unknown> = {}, caller = ALLOWED, as = tx) =>
      executeAssistantProposal(as, caller, ID, { ports, writesEnabled: true, chatReceiptLimit: '10000', ...extra }, NOW),
    approve: (extra: Record<string, unknown> = {}) =>
      approveAssistantProposal(tx, ALLOWED, ID, { payloadHash: HASH, stepUpSatisfied: true, writesEnabled: true, ...extra }, NOW),
    propose: (limit: string | null = '10000') =>
      proposeAssistantWrite(
        tx,
        ALLOWED,
        {
          origin: 'typed',
          action: 'receipt.create',
          payload: PAYLOAD,
          display: { rows: [['Amount', '9000.00']] },
          toolVersion: 1,
          policyVersion: 'ai-policy-1',
          chatReceiptLimit: limit,
          writesEnabled: true,
        },
        NOW,
      ),
  };
}
const refused = (run: () => Promise<unknown>, code: string) => assert.rejects(run, (e: { code?: string }) => e.code === code, `expected ${code}`);
const OFF: [string, Franchise, string][] = [
  ['the franchise switch is off', { enabled: false }, 'AI_DISABLED'],
  ['the assistant tool is switched off', { disabledTools: ['ai.assistant_chat'] }, 'AI_TOOL_UNKNOWN'],
];

// ---------------------------------------------------------------- the controls: everything on
test('control: with the franchise on, within quota and limit, propose, approve and execute go through; the write is the stored payload', async () => {
  const p = world();
  await p.propose();
  assert.equal(p.inserts(), 1);
  const a = world({ state: 'PENDING' });
  assert.equal((await a.approve()).status, 'approved');
  const w = world();
  assert.equal((await w.execute()).status, 'executed');
  assert.deepEqual(w.written, [PAYLOAD]);
});

// ---------------------------------------------------------------- E1
for (const [how, franchise, code] of OFF) {
  test(`E1 ${how}: no proposal, no approval, no write`, async () => {
    const p = world();
    Object.assign(p.franchise, franchise);
    await refused(() => p.propose(), code);
    assert.equal(p.inserts() + p.updates(), 0, 'nothing is created or superseded');
    const a = world({ state: 'PENDING' });
    Object.assign(a.franchise, franchise);
    await refused(() => a.approve(), code);
    assert.equal(a.updates(), 0);
    const w = world(); // approved while it was on
    Object.assign(w.franchise, franchise);
    await refused(() => w.execute(), code);
    assert.deepEqual(w.written, []);
    assert.equal(w.updates(), 0, 'the proposal stays APPROVED');
    assert.equal(
      w.queries.some((q) => q.includes('SAVEPOINT')),
      false,
      'refused before the write begins',
    );
  });

  test(`E1 ${how}: get and cancel still work`, async () => {
    const w = world({ state: 'PENDING' });
    Object.assign(w.franchise, franchise);
    assert.equal((await getAssistantProposal(w.tx, ID, NOW)).state, 'PENDING');
    await cancelAssistantProposal(w.tx, ALLOWED, ID, NOW);
    assert.equal(w.updates(), 1);
  });
}

test('E1 quota used up: no new proposal', async () => {
  const w = world();
  Object.assign(w.franchise, { quota: 100, used: 100 });
  await refused(() => w.propose(), 'AI_QUOTA_EXCEEDED');
  assert.equal(w.inserts() + w.updates(), 0);
});

test('E1 quota used up AFTER the proposal: the confirmed one is still approved and executed', async () => {
  const a = world({ state: 'PENDING' });
  Object.assign(a.franchise, { quota: 100, used: 100 });
  assert.equal((await a.approve()).status, 'approved');
  const w = world();
  Object.assign(w.franchise, { quota: 100, used: 500 });
  assert.equal((await w.execute()).status, 'executed');
  assert.deepEqual(w.written, [PAYLOAD]);
});

// ---------------------------------------------------------------- E2
test('E2 the limit lowered after approval: execution is refused before the write, and the proposal is not marked', async () => {
  for (const limit of ['8999.99', '100', null, undefined]) {
    const w = world();
    await refused(() => w.execute({ chatReceiptLimit: limit }), 'AI_TOOL_DENIED');
    assert.deepEqual(w.written, [], `limit ${limit}`);
    assert.equal(w.updates(), 0);
    assert.equal(
      w.queries.some((q) => q.includes('SAVEPOINT')),
      false,
    );
  }
});

test('E2 at the limit is allowed; a new customer has no receipt limit; propose still checks it', async () => {
  const w = world();
  assert.equal((await w.execute({ chatReceiptLimit: '9000' })).status, 'executed');
  const c = world({ action: 'customer.create', payload: CUSTOMER_PAYLOAD, payload_hash: payloadHash(CUSTOMER_PAYLOAD), branch_id: null, target_ref: null });
  assert.equal((await c.execute({ chatReceiptLimit: null })).status, 'executed');
  const p = world();
  await refused(() => p.propose('100'), 'AI_TOOL_DENIED');
  assert.equal(p.inserts(), 0);
});

// ---------------------------------------------------------------- E3 (unchanged by decision D-T3b-05)
test('E3 a recent sign-in is required to approve a receipt; execution asks for none', async () => {
  const a = world({ state: 'PENDING' });
  await refused(() => a.approve({ stepUpSatisfied: false }), 'FRESH_AUTH_REQUIRED');
  const w = world();
  assert.equal((await w.execute()).status, 'executed', 'ExecuteInput has no step-up');
});

// ---------------------------------------------------------------- what else execution checks
test('execution still checks the permissions and branch scope held now, the switch, the state, the expiry and the stored hash', async () => {
  for (const permissions of [['ai.assistant.use'], ['receipt.create'], []]) {
    const w = world();
    await refused(() => w.execute({}, { permissions, branchScope: [] }), 'AI_TOOL_DENIED');
    assert.deepEqual(w.written, []);
  }
  await refused(() => world().execute({}, { ...ALLOWED, branchScope: [CUSTOMER] }), 'FORBIDDEN');
  await refused(() => world().execute({ writesEnabled: false }), 'AI_WRITES_DISABLED');
  for (const state of ['PENDING', 'REJECTED', 'SUPERSEDED', 'FAILED', 'EXPIRED']) await refused(() => world({ state }).execute(), 'INVALID_TRANSITION');
  await refused(() => world({ expires_at: new Date(NOW - 1) }).execute(), 'INVALID_TRANSITION');
  await refused(() => world({ payload: { ...PAYLOAD, amount: '9999.00' } }).execute(), 'PAYLOAD_CHANGED');
});

// ---------------------------------------------------------------- E4
const done = () => world({ state: 'EXECUTED', domain_ref: 'receipt-1', executed_at: new Date(NOW - 1000) });

test('E4 the person who still holds the permissions reads the stored result again; nothing is written', async () => {
  const w = done();
  const out = await w.execute();
  assert.deepEqual([out.status, out.status === 'executed' && out.replayed], ['executed', true]);
  assert.deepEqual(w.written, []);
  await assertMayReadProposalResult(done().tx, ALLOWED, ID, NOW);
});

test('E4 a revoked permission or branch: the same person gets no stored result', async () => {
  const cases: [typeof ALLOWED, string][] = [
    [{ permissions: ['ai.assistant.use'], branchScope: [] }, 'AI_TOOL_DENIED'],
    [{ permissions: ['receipt.create'], branchScope: [] }, 'AI_TOOL_DENIED'],
    [{ permissions: PERMS, branchScope: [CUSTOMER] }, 'FORBIDDEN'],
  ];
  for (const [caller, code] of cases) {
    await refused(() => done().execute({}, caller), code);
    await refused(() => assertMayReadProposalResult(done().tx, caller, ID, NOW), code);
  }
});

test('E4 another person, with every permission, finds nothing', async () => {
  const w = done();
  await refused(() => w.execute({}, ALLOWED, w.txFor(OTHER)), 'NOT_FOUND');
  await refused(() => assertMayReadProposalResult(w.txFor(OTHER), ALLOWED, ID, NOW), 'NOT_FOUND');
});

// ---------------------------------------------------------------- the controller: the stored answer under the same Idempotency-Key, and the limit it passes
// loaded by paths the type checker does not follow: apps/api is checked by its own tsconfig (decorators)
const load = (path: string): Promise<any> => import(path);
const { AiAssistantWritesController } = await load('../../apps/api/src/ai-assistant-writes.controller.ts');
const { requestHash } = await load('../../apps/api/src/idempotency.ts');

const KEY = 'exec-key-0000000000000001';
const STORED = { status: 'executed', result: { ref: 'receipt-1' }, verification: { verified: true, record: { id: 'receipt-1', amount: '9000.00' } } };
const call = (w: ReturnType<typeof world>, permissions: string[], userId = PERSON, limit = '10000') => {
  const controller = new AiAssistantWritesController(w.pool, { allowWrites: true, chatReceiptLimit: limit });
  const req = {
    method: 'POST',
    url: `/api/v1/assistant/proposals/${ID}/execute`,
    body: {},
    headers: { 'idempotency-key': KEY },
    correlationId: 'corr-1',
    subject: { userId, tenantId: TENANT, permissions, branchScope: [] },
  };
  return controller.execute(req, ID, {}, { status() {}, setHeader() {} });
};
const withStored = () => {
  const w = done();
  w.stored.push({ hash: requestHash('POST', `/api/v1/assistant/proposals/${ID}/execute`, {}), response: STORED });
  return w;
};

test('E4 controller: the same key gives the stored answer only while the permissions are held', async () => {
  assert.deepEqual(await call(withStored(), PERMS), { result: STORED.result, verification: STORED.verification });
  await refused(() => call(withStored(), ['ai.assistant.use']), 'AI_TOOL_DENIED');
  await refused(() => call(withStored(), PERMS, OTHER), 'NOT_FOUND');
});

test('E2 controller: execution is given the limit in force now', async () => {
  const w = world();
  await refused(() => call(w, PERMS, PERSON, '100'), 'AI_TOOL_DENIED');
  assert.equal(w.updates(), 0);
});

test('E2 controller: within the limit in force, execution gets past the check and begins the write', async () => {
  const w = world();
  // the owning module cannot work on the stand-in database; reaching its savepoint is what shows the limit let the receipt through
  await call(w, PERMS, PERSON, '9000').catch(() => {});
  assert.equal(
    w.queries.some((q) => q.includes('SAVEPOINT assistant_execute')),
    true,
  );
});

test('E1 controller: execution is refused while the franchise has AI switched off', async () => {
  const w = world();
  w.franchise.enabled = false;
  await refused(() => call(w, PERMS), 'AI_DISABLED');
  assert.equal(w.updates(), 0);
});
