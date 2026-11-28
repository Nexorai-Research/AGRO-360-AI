import { ROLLBACK_0101, body0101 } from '../helpers/assistant-proposal-0101.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { uuidv7, withTenant } from '#kernel';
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
  redactClosedAssistantProposal,
} from '../../modules/ai/src/application/assistant-proposals.ts';
import type { ProposalCaller, WritePort, WritePorts } from '../../modules/ai/src/application/assistant-proposals.ts';
/** One sweep as the tests use it: no proposal may fail, and the count of expired ones is what they compare. */
const swept = (r: { expired: number; failed: unknown[] }): number => {
  assert.deepEqual(r.failed, [], 'no proposal failed in the sweep');
  return r.expired;
};

// Prompt 03G: the WP-T3b objects are named `ai.assistant_write_proposal` and `ai.assistant_write_proposal_event`, so that they can never collide with the SEPARATE table `ai.assistant_proposal` that
// the unmerged branch `92-unified-ai-assistant-engineering` created in the local development database. This file proves, in a disposable database only: (1) a fresh database has the new names and
// not the old one; (2) the whole WP-T3b lifecycle works with a stand-in for the branch-92 table present, applies next to it without any name clash, and never touches it; (3) no WP-T3b source
// file names the old table. The stand-in below is a minimal imitation of the branch-92 table (same table name, primary key and index names), deliberately given NO privilege for the application role, so
// that any access by WP-T3b code would fail loudly.
let db: TestDb;
let w: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'nm1' });
});
after(async () => {
  await db.drop();
});

const q = <R extends Record<string, unknown> = Record<string, unknown>>(text: string, v: unknown[] = []) => db.admin.query<R>(text, v);
const as = <T>(actor: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...w.ctx, actorId: actor }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
    return fn(tx);
  });
const caller: ProposalCaller = { permissions: ['ai.assistant.use', 'customer.create', 'receipt.create'], branchScope: [] };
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
const stub: WritePort = { run: async () => ({ ref: 'ref-1' }), verify: async () => ({ verified: true, record: { id: 'ref-1' } }) };
const ports: WritePorts = { 'customer.create': stub, 'receipt.create': stub };
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('1. a fresh database has the WP-T3b objects under the new names and nothing under the old table name', async () => {
  const rel = async (name: string) => (await q<{ r: string | null }>(`SELECT to_regclass($1)::text AS r`, [name])).rows[0]!.r;
  assert.equal(await rel('ai.assistant_write_proposal'), 'ai.assistant_write_proposal');
  assert.equal(await rel('ai.assistant_write_proposal_event'), 'ai.assistant_write_proposal_event');
  assert.equal(await rel('ai.assistant_proposal'), null, 'the old name is not created by this migration');
  assert.equal(await rel('ai.assistant_proposal_event'), null);
  const objs = (
    await q<{ relname: string }>(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'ai'::regnamespace AND c.relname LIKE 'assistant%' ORDER BY 1`)
  ).rows.map((r) => r.relname);
  assert.ok(objs.length >= 9, 'tables, indexes and keys exist');
  for (const o of objs) assert.match(o, /^assistant_write_proposal/, `every relation of this feature carries the prefix: ${o}`);
  const fns = (
    await q<{ proname: string }>(`SELECT proname FROM pg_proc WHERE pronamespace = 'ai'::regnamespace AND proname LIKE 'assistant%' ORDER BY 1`)
  ).rows.map((r) => r.proname);
  assert.deepEqual(fns, [
    'assistant_write_proposal_actor',
    'assistant_write_proposal_event_guard',
    'assistant_write_proposal_executed_has_event',
    'assistant_write_proposal_guard',
    'assistant_write_proposal_hash',
    'assistant_write_proposal_insert_guard',
    'assistant_write_proposal_redacted_payload',
    'assistant_write_proposal_service',
  ]);
  const trig = (
    await q<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('ai.assistant_write_proposal'::regclass, 'ai.assistant_write_proposal_event'::regclass) ORDER BY 1`,
    )
  ).rows.map((r) => r.tgname);
  assert.deepEqual(trig, [
    'assistant_write_proposal_event_guard',
    'assistant_write_proposal_event_immutable',
    'assistant_write_proposal_executed_has_event',
    'assistant_write_proposal_guard',
    'assistant_write_proposal_insert_guard',
  ]);
});

test('2. next to a stand-in for the branch-92 table, WP-T3b applies, re-applies and runs the whole lifecycle without touching it', async () => {
  // the stand-in: same table name, same automatically named primary key and the same index name as branch 92 (migration 0079 of that branch), no privilege for the application role
  await q(
    `CREATE TABLE ai.assistant_proposal (tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), owner_id uuid NOT NULL, tool text NOT NULL, params_hash text NOT NULL, status text NOT NULL DEFAULT 'PROPOSED', PRIMARY KEY (tenant_id, id))`,
  );
  await q(`CREATE INDEX assistant_proposal_owner_idx ON ai.assistant_proposal (tenant_id, owner_id)`);
  await q(
    `INSERT INTO ai.assistant_proposal (tenant_id, owner_id, tool, params_hash) VALUES ($1, gen_random_uuid(), 'record_payment', $2), ($1, gen_random_uuid(), 'add_customer', $2)`,
    [w.tenantId, 'a'.repeat(64)],
  );
  const decoy = async () => (await q(`SELECT tenant_id, id, owner_id, tool, params_hash, status FROM ai.assistant_proposal ORDER BY id`)).rows;
  const before = await decoy();
  assert.equal(before.length, 2);

  // WP-T3b migration, rolled back and applied again WITH the stand-in present: no name clash on any object (tables, indexes, keys, functions, triggers, policies)
  const sql = read('database/migrations/0100_m15_assistant_proposal.sql');
  const lines = sql.split(String.fromCharCode(10));
  const at = lines.findIndex((l) => l.startsWith('-- ROLLBACK'));
  const rollback = lines
    .slice(at + 1)
    .filter((l) => l.startsWith('--   '))
    .map((l) => l.slice(5))
    .join(' ')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of ROLLBACK_0101) await q(s);
  for (const s of rollback) await q(s);
  await q(sql.replace(/^-- ROLLBACK[\s\S]*$/m, ''));
  await q(body0101());
  assert.deepEqual(await decoy(), before, 'the stand-in was not changed by dropping or creating the WP-T3b objects');
  assert.equal(
    (await q(`SELECT 1 FROM pg_indexes WHERE schemaname = 'ai' AND indexname IN ('assistant_proposal_pkey', 'assistant_proposal_owner_idx')`)).rowCount,
    2,
    'its key and index are still there',
  );
  assert.equal((await q(`SELECT 1 FROM pg_indexes WHERE schemaname = 'ai' AND indexname = 'assistant_write_proposal_pkey'`)).rowCount, 1, 'ours has its own');
  assert.equal(
    (await q(`SELECT has_table_privilege('agro_app', 'ai.assistant_proposal', 'SELECT') AS ok`)).rows[0]!.ok,
    false,
    'the application role has no privilege on the stand-in: any access would fail',
  );

  // the lifecycle, as the application role: propose, supersede, approve, execute, cancel, expire, redact, read
  const me = uuidv7();
  const other = uuidv7();
  const v1 = await as(me, (tx) => proposeAssistantWrite(tx, caller, input('First')));
  await as(me, (tx) => approveAssistantProposal(tx, caller, v1.id, { payloadHash: v1.payloadHash, stepUpSatisfied: true, writesEnabled: true }));
  assert.equal((await as(me, (tx) => executeAssistantProposal(tx, caller, v1.id, { ports, writesEnabled: true }))).status, 'executed');
  const v2 = await as(me, (tx) => proposeAssistantWrite(tx, caller, input('Second')));
  assert.equal((await as(me, (tx) => cancelAssistantProposal(tx, caller, v2.id))).changed, true);
  const v3 = await as(me, (tx) => proposeAssistantWrite(tx, caller, input('Third')));
  const v4 = await as(me, (tx) => proposeAssistantWrite(tx, caller, input('Fourth')));
  assert.equal((await as(me, (tx) => getAssistantProposal(tx, v4.id))).state, 'PENDING');
  assert.equal((await q<{ state: string }>(`SELECT state FROM ai.assistant_write_proposal WHERE id = $1`, [v3.id])).rows[0]!.state, 'SUPERSEDED');
  await as(other, (tx) => proposeAssistantWrite(tx, caller, input('Other person')));
  assert.equal(
    await withTenant(db.app, { ...w.ctx, actorId: null }, (tx) => expireStaleAssistantProposals(tx, Date.now() + 3600_000).then(swept)),
    0,
    'nothing is past its time yet; the sweep ran without touching the stand-in',
  );
  assert.equal(
    await withTenant(db.app, { ...w.ctx, actorId: null }, (tx) => redactClosedAssistantProposal(tx, v1.id)),
    true,
    'the executed proposal is redacted in the WP-T3b table',
  );
  assert.deepEqual(await decoy(), before, 'after the whole lifecycle the stand-in is exactly as it was');
});

test('3. the events of WP-T3b live in their own table: the lifecycle wrote its log there, and the stand-in has no event table', async () => {
  const n = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ai.assistant_write_proposal_event`)).rows[0]!.n);
  assert.ok(n >= 8, `log rows written by the lifecycle: ${n}`);
  const kinds = (await q<{ event: string }>(`SELECT DISTINCT event FROM ai.assistant_write_proposal_event ORDER BY 1`)).rows.map((r) => r.event);
  for (const k of ['approve', 'cancel', 'execute_ok', 'propose', 'supersede']) assert.ok(kinds.includes(k), k);
  assert.equal((await q<{ r: string | null }>(`SELECT to_regclass('ai.assistant_proposal_event')::text AS r`)).rows[0]!.r, null);
  assert.equal(
    (
      await q(
        `SELECT 1 FROM pg_constraint WHERE conrelid = 'ai.assistant_write_proposal_event'::regclass AND contype = 'f' AND confrelid = 'ai.assistant_write_proposal'::regclass`,
      )
    ).rowCount,
    1,
    'the log points at the WP-T3b proposal table and at nothing else',
  );
});

test('4. no WP-T3b source file, query, trigger or helper names the old table; the history stays in the reports, not in the code', async () => {
  const sources = [
    'database/migrations/0100_m15_assistant_proposal.sql',
    'modules/ai/src/application/assistant-proposals.ts',
    'modules/ai/src/domain/assistant-proposal.ts',
    'apps/api/src/ai-assistant-writes.controller.ts',
    'tests/integration/m15-assistant-proposal.test.ts',
    'tests/integration/m15-assistant-proposal-app.test.ts',
    'tests/integration/m15-assistant-proposal-db-review.test.ts',
    'tests/integration/m15-assistant-proposal-event-redaction.test.ts',
    'tests/integration/m15-assistant-proposal-hardening.test.ts',
    'tests/integration/m15-assistant-proposal-rls.test.ts',
    'tests/integration/m15-assistant-proposal-rollback.test.ts',
    'tests/integration/m15-assistant-proposal-service-mode.test.ts',
    'tests/integration/m15-assistant-approval.test.ts',
    'apps/api/test/assistant-writes-approval-api.test.ts',
  ];
  for (const f of sources) {
    const text = read(f).replaceAll('0100_m15_assistant_proposal.sql', 'FILENAME'); // the migration FILE keeps its name; only the objects inside were renamed
    assert.ok(!/assistant_proposal/.test(text), `${f} still names an object with the old prefix`);
  }
  // the application's SQL touches only the new tables
  const app = read('modules/ai/src/application/assistant-proposals.ts');
  const tables = [...app.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+(ai\.[a-z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(tables)].sort(), ['ai.assistant_write_proposal', 'ai.assistant_write_proposal_event']);
});
