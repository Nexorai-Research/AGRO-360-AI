import { ROLLBACK_0101, body0101 } from '../helpers/assistant-proposal-0101.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import { getAssistantProposal, proposeAssistantWrite } from '../../modules/ai/src/application/assistant-proposals.ts';

// WP-T3b: an independent database review of migration 0100, executed against a throw-away PostgreSQL 16 cluster. Each test states what the DATABASE does, including what it still does NOT do:
// where a control lives only in the application, or can be switched by code that runs as the application role, the test says so. Nothing here is applied to a persistent database.
let db: TestDb;
let w: World;
let w2: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'dr1' });
  w2 = await seedWorld(db, { code: 'dr2' });
});
after(async () => {
  await db.drop();
});

const FILE = new URL('../../database/migrations/0100_m15_assistant_proposal.sql', import.meta.url);
// the proposal's birth time is the database clock (N6), so the simulated clock of these tests starts at the real time
const T0 = Date.now();
/** As `actor`, bound the way the application functions bind (`app.actor_id`, local to the transaction). */
const as = <T>(world: World, actor: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...world.ctx, actorId: actor }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
    return fn(tx);
  });
const q = <R extends Record<string, unknown> = Record<string, unknown>>(text: string, v: unknown[] = []) => db.admin.query<R>(text, v);
const state = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
const PAYLOAD = { name: 'Test', mobile: '9876543210' };
const insert = (world: World, actor: string) =>
  as(world, actor, (tx) =>
    tx.query(
      `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at)
       VALUES (shared.current_tenant(), $1, $2, 'model', 'customer.create', $3::jsonb, $4, '{"rows":[["Name","Test"]]}', 1, 'p1', now() + interval '10 minutes')`,
      [uuidv7(), actor, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)],
    ),
  );
const caller = { permissions: ['ai.assistant.use', 'customer.create'], branchScope: [] as string[] };

test('structure: the objects, constraints, indexes, triggers and functions the review assumes are exactly what the migration created', async () => {
  const cols = await q<{ n: string }>(
    `SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'ai' AND table_name = 'assistant_write_proposal'`,
  );
  assert.equal(cols.rows[0]!.n, '23');
  const cons = await q<{ conname: string; contype: string }>(
    `SELECT conname, contype FROM pg_constraint WHERE conrelid IN ('ai.assistant_write_proposal'::regclass, 'ai.assistant_write_proposal_event'::regclass) ORDER BY conname`,
  );
  assert.equal(cons.rows.filter((c) => c.contype === 'c').length, 7, 'origin, action, hash shape, tier, state, expiry after creation, and the 15-minute cap');
  assert.ok(cons.rows.some((c) => c.conname === 'assistant_write_proposal_lifetime_cap'));
  assert.equal(cons.rows.filter((c) => c.contype === 'p').length, 2, 'two primary keys (tenant, id)');
  assert.equal(cons.rows.filter((c) => c.contype === 'f').length, 3, 'tenant on both tables and the composite proposal reference on the log');
  const idx = (
    await q<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'ai' AND tablename LIKE 'assistant_write_proposal%' ORDER BY indexname`,
    )
  ).rows;
  assert.deepEqual(
    idx.map((i) => i.indexname),
    [
      'assistant_write_proposal_event_idx',
      'assistant_write_proposal_event_one_approve',
      'assistant_write_proposal_event_one_closing',
      'assistant_write_proposal_event_one_expire',
      'assistant_write_proposal_event_one_propose',
      'assistant_write_proposal_event_pkey',
      'assistant_write_proposal_expiry_idx',
      'assistant_write_proposal_one_open',
      'assistant_write_proposal_pkey',
      'assistant_write_proposal_retention_idx',
    ],
  );
  const open = idx.find((i) => i.indexname === 'assistant_write_proposal_one_open')!.indexdef;
  assert.match(open, /UNIQUE/);
  assert.match(open, /\(tenant_id, actor_id\)/);
  assert.match(open, /state = ANY \(ARRAY\['PENDING'::text, 'APPROVED'::text\]\)/);
  const trig = (
    await q<{ tgname: string; def: string }>(
      `SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('ai.assistant_write_proposal'::regclass, 'ai.assistant_write_proposal_event'::regclass) ORDER BY tgname`,
    )
  ).rows;
  assert.deepEqual(
    trig.map((t) => t.tgname),
    [
      'assistant_write_proposal_event_guard',
      'assistant_write_proposal_event_immutable',
      'assistant_write_proposal_executed_has_event',
      'assistant_write_proposal_guard',
      'assistant_write_proposal_insert_guard',
    ],
  );
  assert.match(trig.find((t) => t.tgname === 'assistant_write_proposal_guard')!.def, /BEFORE UPDATE .* FOR EACH ROW/);
  assert.match(trig.find((t) => t.tgname === 'assistant_write_proposal_insert_guard')!.def, /BEFORE INSERT .* FOR EACH ROW/);
  assert.match(trig.find((t) => t.tgname === 'assistant_write_proposal_event_guard')!.def, /BEFORE INSERT .* FOR EACH ROW/);
  assert.match(trig.find((t) => t.tgname === 'assistant_write_proposal_event_immutable')!.def, /BEFORE DELETE OR UPDATE .* FOR EACH ROW/);
  const fns = (
    await q<{ proname: string; prosecdef: boolean; proconfig: string[] | null }>(
      `SELECT proname, prosecdef, proconfig FROM pg_proc WHERE pronamespace = 'ai'::regnamespace AND proname LIKE 'assistant_write_proposal%'`,
    )
  ).rows;
  assert.equal(fns.length, 8, 'seven of 0100 and the commit-time check of 0101');
  for (const f of fns) assert.deepEqual([f.prosecdef, f.proconfig], [false, ['search_path=pg_catalog, pg_temp']], f.proname);
});

test('row-level security: enabled and forced on both tables; the tenant policy is unchanged; the person policies are RESTRICTIVE on top of it', async () => {
  const rls = (
    await q<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid IN ('ai.assistant_write_proposal'::regclass, 'ai.assistant_write_proposal_event'::regclass) ORDER BY relname`,
    )
  ).rows;
  assert.deepEqual(
    rls.map((r) => [r.relname, r.relrowsecurity, r.relforcerowsecurity]),
    [
      ['assistant_write_proposal', true, true],
      ['assistant_write_proposal_event', true, true],
    ],
  );
  const pol = (
    await q<{ tablename: string; policyname: string; permissive: string; cmd: string; qual: string | null; with_check: string | null }>(
      `SELECT tablename, policyname, permissive, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'ai' AND tablename LIKE 'assistant_write_proposal%' ORDER BY tablename, policyname`,
    )
  ).rows;
  assert.deepEqual(
    pol.map((p) => `${p.tablename}.${p.policyname}.${p.permissive}.${p.cmd}`),
    [
      'assistant_write_proposal.actor_insert.RESTRICTIVE.INSERT',
      'assistant_write_proposal.actor_select.RESTRICTIVE.SELECT',
      'assistant_write_proposal.actor_update.RESTRICTIVE.UPDATE',
      'assistant_write_proposal.tenant_isolation.PERMISSIVE.ALL',
      'assistant_write_proposal_event.actor_insert.RESTRICTIVE.INSERT',
      'assistant_write_proposal_event.actor_select.RESTRICTIVE.SELECT',
      'assistant_write_proposal_event.tenant_isolation.PERMISSIVE.ALL',
    ],
  );
  for (const p of pol.filter((x) => x.policyname === 'tenant_isolation')) {
    assert.match(p.qual!, /tenant_id = shared\.current_tenant\(\)/);
    assert.match(p.with_check!, /tenant_id = shared\.current_tenant\(\)/);
  }
  for (const p of pol.filter((x) => x.tablename === 'assistant_write_proposal' && x.policyname.startsWith('actor_')))
    assert.match(`${p.qual ?? ''} ${p.with_check ?? ''}`, /assistant_write_proposal_actor\(\)/);
  assert.equal(pol.filter((p) => p.cmd === 'DELETE').length, 0, 'no policy for DELETE: the privilege is not granted at all');
});

test('privileges: the application role can read, insert and update proposals and read and insert log rows; no other role and no PUBLIC reaches them', async () => {
  const has = async (role: string, table: string, priv: string) =>
    (await q<{ ok: boolean }>(`SELECT has_table_privilege($1, $2, $3) AS ok`, [role, table, priv])).rows[0]!.ok;
  const P = 'ai.assistant_write_proposal';
  const E = 'ai.assistant_write_proposal_event';
  for (const [t, expected] of [
    [P, { SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false }],
    [E, { SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false }],
  ] as const)
    for (const [priv, want] of Object.entries(expected)) assert.equal(await has('agro_app', t, priv), want, `agro_app ${priv} on ${t}`);
  for (const role of ['agro_platform', 'agro_relay', 'public'])
    for (const t of [P, E])
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) assert.equal(await has(role, t, priv), false, `${role} ${priv} on ${t}`);
  assert.equal(
    (await q<{ ok: boolean }>(`SELECT has_column_privilege('agro_app', 'ai.assistant_write_proposal', 'payload', 'UPDATE') AS ok`)).rows[0]!.ok,
    true,
    'UPDATE is table-wide: the immutable columns are protected by the trigger, not by column grants (recorded)',
  );
});

test('tenant isolation in the database: another franchise cannot read, change, delete or insert into this one, and the log cannot point across franchises', async () => {
  const me = uuidv7();
  await insert(w, me);
  const id = (await q<{ id: string }>(`SELECT id FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND actor_id = $2`, [w.tenantId, me])).rows[0]!.id;
  assert.equal((await as(w2, me, (tx) => tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [id]))).rowCount, 0, 'no read');
  assert.equal((await as(w2, me, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'REJECTED' WHERE id = $1`, [id]))).rowCount, 0, 'no update');
  assert.equal(await state(as(w2, me, (tx) => tx.query(`DELETE FROM ai.assistant_write_proposal WHERE id = $1`, [id]))), '42501', 'delete is not even granted');
  assert.equal(
    await state(
      as(w2, me, (tx) =>
        tx.query(
          `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at) VALUES ($1, gen_random_uuid(), $2, 'model', 'customer.create', $3::jsonb, $4, '{"rows":[["a","b"]]}', 1, 'p', now() + interval '1 minute')`,
          [w.tenantId, me, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)],
        ),
      ),
    ),
    '42501',
    'a row cannot be written into another tenant (WITH CHECK)',
  );
  assert.equal(
    await state(
      as(w2, me, (tx) =>
        tx.query(`INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event) VALUES (shared.current_tenant(), $1, 'propose')`, [id]),
      ),
    ),
    '23000',
    'the log of one franchise cannot reference a proposal of another (since 0101 the event guard answers first with 23000; before it, the policy answered 42501: either way nothing is written)',
  );
  assert.equal((await q(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1 AND state = 'PENDING'`, [id])).rowCount, 1, 'unchanged');
});

test('person isolation IS a database control now; its limit is also tested: code that can set the setting as the application role can still choose a person', async () => {
  const owner = uuidv7();
  const colleague = uuidv7();
  const v = await as(w, owner, (tx) =>
    proposeAssistantWrite(
      tx,
      caller,
      {
        origin: 'model',
        action: 'customer.create',
        payload: { name: 'Private Person', mobile: '9876543211' },
        display: { rows: [['Name', 'Private Person']] },
        toolVersion: 1,
        policyVersion: 'p1',
        chatReceiptLimit: 1000,
        writesEnabled: true,
      },
      T0,
    ),
  );
  assert.equal(
    (await as(w, colleague, (tx) => tx.query(`SELECT payload FROM ai.assistant_write_proposal WHERE id = $1`, [v.id]))).rowCount,
    0,
    'the colleague reads nothing, with plain SQL',
  );
  assert.equal(
    (await as(w, colleague, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'REJECTED', version = version + 1 WHERE id = $1`, [v.id])))
      .rowCount,
    0,
    'and moves nothing',
  );
  assert.equal(await state(as(w, colleague, (tx) => getAssistantProposal(tx, v.id, T0))), 'NOT_FOUND', 'the application layer agrees');
  // the residual risk, stated as a test: a setting is not a credential
  const spoof = await withTenant(db.app, { ...w.ctx, actorId: colleague }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [owner]);
    return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [v.id])).rowCount;
  });
  assert.equal(
    spoof,
    1,
    'code that runs arbitrary SQL as the application role can set the setting to any person: the policy protects against forgotten filters and other code reading these tables, not against that',
  );
  const asService = await withTenant(db.app, { ...w.ctx, actorId: colleague }, async (tx) => {
    await tx.query(`SELECT set_config('app.assistant_service', 'sweep', true)`);
    return (await tx.query(`SELECT 1 FROM ai.assistant_write_proposal WHERE id = $1`, [v.id])).rowCount;
  });
  assert.equal(asService, 1, 'and the same code can enter service mode, where reads are open (writes stay limited to expire and redact by the trigger)');
});

test('what the database still does not check: the content of the display rows', async () => {
  const a = uuidv7();
  await as(w, a, (tx) =>
    tx.query(
      `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at) VALUES (shared.current_tenant(), gen_random_uuid(), $1, 'model', 'customer.create', $2::jsonb, $3, '{"rows":[["Amount","INR 1.00"]]}', 1, 'p', now() + interval '1 minute')`,
      [a, JSON.stringify(PAYLOAD), payloadHash(PAYLOAD)],
    ),
  );
  assert.equal(
    (await q(`SELECT 1 FROM ai.assistant_write_proposal WHERE actor_id = $1`, [a])).rowCount,
    1,
    'the rows shown are not tied to the payload by the database (the API builds them from the system of record)',
  );
});

test('one open proposal per person under real concurrency, in the database alone', async () => {
  const me = uuidv7();
  const results = await Promise.all(Array.from({ length: 8 }, () => state(insert(w, me))));
  assert.equal(results.filter((r) => r === 'OK').length, 1, JSON.stringify(results));
  assert.equal(results.filter((r) => r === 'DUPLICATE').length, 7, 'the other seven hit the unique index (the kernel reports SQLSTATE 23505 as DUPLICATE)');
  assert.equal(await state(insert(w, uuidv7())), 'OK', 'another person is not affected');
  assert.equal(await state(insert(w2, me)), 'OK', 'nor is the same person id in another franchise');
});

test('indexes: each query shape the application issues can use an index (planner forced off sequential scans; usability only, no performance is claimed)', async () => {
  for (let i = 0; i < 40; i++) {
    const a = uuidv7();
    await insert(w, a);
    if (i % 3 !== 0)
      await as(w, a, (tx) => tx.query(`UPDATE ai.assistant_write_proposal SET state = 'REJECTED', version = version + 1 WHERE actor_id = $1`, [a]));
  }
  const plan = async (sql: string, params: unknown[]): Promise<string> => {
    const c = await db.admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL enable_seqscan = off');
      await c.query('ANALYZE ai.assistant_write_proposal');
      const r = await c.query<{ 'QUERY PLAN': unknown }>(`EXPLAIN (FORMAT JSON) ${sql}`, params);
      await c.query('ROLLBACK');
      return JSON.stringify(r.rows[0]!['QUERY PLAN']);
    } finally {
      c.release();
    }
  };
  const t = w.tenantId;
  const me = uuidv7();
  assert.match(
    await plan(`SELECT * FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND id = $2 AND actor_id = $3`, [t, uuidv7(), me]),
    /assistant_write_proposal_pkey/,
    'get, cancel, approve and execute by id',
  );
  assert.match(
    await plan(`SELECT * FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND actor_id = $2 AND state IN ('PENDING','APPROVED')`, [t, me]),
    /assistant_write_proposal_one_open/,
    'the open proposal of a person (propose)',
  );
  assert.match(
    await plan(
      `SELECT * FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND state IN ('PENDING','APPROVED') AND expires_at <= now() ORDER BY expires_at LIMIT 50`,
      [t],
    ),
    /assistant_write_proposal_expiry_idx/,
    'the expiry sweep',
  );
  assert.match(
    await plan(`SELECT * FROM ai.assistant_write_proposal_event WHERE tenant_id = $1 AND proposal_id = $2 ORDER BY at`, [t, uuidv7()]),
    /assistant_write_proposal_event_idx|assistant_write_proposal_event_pkey/,
    'the log of one proposal',
  );
  assert.match(
    await plan(`SELECT id FROM ai.assistant_write_proposal WHERE tenant_id = $1 AND redacted_at IS NULL AND created_at < now() - interval '1 year'`, [t]),
    /assistant_write_proposal_retention_idx/,
    'the future retention job',
  );
});

const rollbackStatements = (sql: string): string[] => {
  const lines = sql.split(String.fromCharCode(10));
  const at = lines.findIndex((l) => l.startsWith('-- ROLLBACK'));
  return lines
    .slice(at + 1)
    .filter((l) => l.startsWith('--   '))
    .map((l) => l.slice(5))
    .join(' ')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
};

test('rollback with data present: the nine statements succeed, only proposal and log rows are lost, audit rows are untouched, and the file applies again to an empty table', async () => {
  const me = uuidv7();
  const v = await as(w, me, (tx) =>
    proposeAssistantWrite(
      tx,
      caller,
      {
        origin: 'typed',
        action: 'customer.create',
        payload: { name: 'Rollback Person', mobile: '9876543212' },
        display: { rows: [['Name', 'Rollback Person']] },
        toolVersion: 1,
        policyVersion: 'p1',
        chatReceiptLimit: 1000,
        writesEnabled: true,
      },
      T0,
    ),
  );
  const audit = async () =>
    Number(
      (await q<{ n: string }>(`SELECT count(*) AS n FROM shared.audit_event WHERE tenant_id = $1 AND action LIKE 'ai.assistant.%'`, [w.tenantId])).rows[0]!.n,
    );
  const proposals = async () => Number((await q<{ n: string }>(`SELECT count(*) AS n FROM ai.assistant_write_proposal`)).rows[0]!.n);
  assert.ok((await proposals()) > 0 && (await audit()) > 0 && v.id);
  const auditBefore = await audit();
  const sql = readFileSync(FILE, 'utf8');
  const statements = rollbackStatements(sql);
  assert.equal(statements.length, 9);
  for (const s of ROLLBACK_0101) await q(s);
  for (const s of statements) await q(s);
  assert.equal((await q(`SELECT to_regclass('ai.assistant_write_proposal') AS t`)).rows[0]!.t, null);
  assert.equal(
    Number(
      (await q<{ n: string }>(`SELECT count(*) AS n FROM pg_proc WHERE pronamespace = 'ai'::regnamespace AND proname LIKE 'assistant_write_proposal%'`))
        .rows[0]!.n,
    ),
    0,
    'the functions are gone too',
  );
  assert.equal(await audit(), auditBefore, 'the general audit trail is a different table and survives the rollback');
  const body = sql.replace(/^-- ROLLBACK[\s\S]*$/m, '');
  await q(body);
  await q(body0101());
  assert.equal(await proposals(), 0, 'after re-applying, the table is empty: the lost proposals are not restored (recovery is from backup)');
  assert.equal(await state(q(body)), '42P07', 'the file is not re-runnable on its own (plain CREATE); the runner prevents a second run by recording it');
});

test('the migration runner records this exact file: name, checksum, order', async () => {
  const sql = readFileSync(FILE, 'utf8');
  const sum = createHash('sha256').update(sql).digest('hex');
  const rows = (
    await q<{ version: string; checksum: string }>(`SELECT version, checksum FROM public.schema_migrations WHERE version >= '0098' ORDER BY version`)
  ).rows;
  assert.deepEqual(
    rows.map((r) => r.version),
    [...rows.map((r) => r.version)].sort(),
  );
  const mine = rows.find((r) => r.version === '0100_m15_assistant_proposal.sql');
  assert.ok(mine, 'recorded as applied in the disposable database');
  assert.equal(mine!.checksum, sum, 'the recorded checksum is the sha256 of the file in the working tree');
  const next = rows[rows.findIndex((r) => r.version === '0100_m15_assistant_proposal.sql') + 1];
  assert.equal(
    next?.version,
    '0101_m15_assistant_write_proposal_lifecycle_hardening.sql',
    '0100 is followed by its forward hardening 0101, and nothing else comes between',
  );
  assert.equal(readFileSync(FILE).includes(13), false, 'LF only');
});
