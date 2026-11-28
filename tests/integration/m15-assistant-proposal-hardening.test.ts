import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { payloadHash } from '../../modules/ai/src/domain/approval.ts';
import { proposeAssistantWrite } from '../../modules/ai/src/application/assistant-proposals.ts';

// Decision R-D: what the database itself refuses at INSERT time (a row is born PENDING, whole, consistent, with the real hash of its payload, and not longer-lived than the approval cap), and
// the pinned search_path of every function of the migration. The valid inserts here are exactly what the application does, so the hardening cannot have broken it.
let db: TestDb;
let w: World;
before(async () => {
  db = await createTestDb();
  w = await seedWorld(db, { code: 'hd1' });
});
after(async () => {
  await db.drop();
});

const as = <T>(actor: string, fn: (tx: Tx) => Promise<T>) =>
  withTenant(db.app, { ...w.ctx, actorId: actor }, async (tx) => {
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [actor]);
    return fn(tx);
  });
const state = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return String((e as { code?: string }).code ?? (e as Error).message);
  }
  return 'OK';
};
const CUSTOMER = { name: 'Ramesh Patil', mobile: '9876543210' };
type Row = Record<string, string>;
/** A valid customer row, with `over` replacing columns (a value is raw SQL). Run as the person, so the person policy is not what is under test. */
function insert(actor: string, over: Row = {}, payload: unknown = CUSTOMER, hash?: string) {
  const cols: Row = {
    tenant_id: 'shared.current_tenant()',
    actor_id: `'${actor}'`,
    origin: `'model'`,
    action: `'customer.create'`,
    payload: `'${JSON.stringify(payload).replace(/'/g, "''")}'::jsonb`,
    payload_hash: `'${hash ?? payloadHash(payload)}'`,
    display: `'{"rows":[["Name","x"]]}'::jsonb`,
    tool_version: '1',
    policy_version: `'p1'`,
    created_at: 'now()',
    expires_at: `now() + interval '10 minutes'`,
    ...over,
  };
  return as(actor, (tx) => tx.query(`INSERT INTO ai.assistant_write_proposal (${Object.keys(cols).join(', ')}) VALUES (${Object.values(cols).join(', ')})`));
}
const caller = { permissions: ['ai.assistant.use', 'customer.create', 'receipt.create'], branchScope: [] as string[] };

test('a valid row is accepted; a row that is not born PENDING, version 1 and without outcome fields is refused', async () => {
  assert.equal(await state(insert(uuidv7())), 'OK');
  const bad: Record<string, Row> = {
    EXECUTED: { state: `'EXECUTED'` },
    APPROVED: { state: `'APPROVED'` },
    FAILED: { state: `'FAILED'` },
    EXPIRED: { state: `'EXPIRED'` },
    version2: { version: '2' },
    domain_ref: { domain_ref: `'c-1'` },
    failure_code: { failure_code: `'X'` },
    superseded_by: { superseded_by: 'gen_random_uuid()' },
    approved_at: { approved_at: 'now()' },
    executed_at: { executed_at: 'now()' },
    redacted_at: { redacted_at: 'now()' },
  };
  for (const [name, over] of Object.entries(bad)) assert.equal(await state(insert(uuidv7(), over)), '23000', name);
});

test('the stored hash must be the hash of the payload, and the payload must be a non-empty object of text values', async () => {
  const a = uuidv7();
  assert.equal(await state(insert(a, {}, CUSTOMER, 'b'.repeat(64))), '23000', 'a well-formed hash that is not this payload hash');
  assert.equal(await state(insert(a, {}, CUSTOMER, payloadHash({ ...CUSTOMER, name: 'Other' }))), '23000', 'the hash of another payload');
  for (const [name, payload] of [
    ['empty object', {}],
    ['array', ['x']],
    ['a number value', { name: 'x', mobile: 9876543210 }],
    ['a nested object', { name: { first: 'x' } }],
    ['a null value', { name: 'x', village: null }],
    ['a boolean value', { name: 'x', ok: true }],
  ] as Array<[string, unknown]>)
    assert.equal(await state(insert(uuidv7(), {}, payload, 'c'.repeat(64))), '23000', name);
  assert.equal(await state(insert(uuidv7(), { payload: `'"just text"'::jsonb` }, CUSTOMER)), '23000', 'a payload that is not an object');
});

test('the database computes the same hash as the application for awkward text: quotes, backslashes, control characters, Devanagari, emoji, key order', async () => {
  const samples: Array<Record<string, string>> = [
    { name: `O'Neil "Raj" \\ Patil`, mobile: '9876543210' },
    { name: 'रमेश पाटील', mobile: '9876543210', village: 'शिरूर' },
    { name: 'Line\nBreak\tTab', mobile: '9876543210' },
    { name: 'Emoji 😀 Name', mobile: '9876543210', gstin: '27AAPFU0939F1ZV' },
    { zeta: 'z', alpha: 'a', Mid: 'm', _under: 'u', '1num': 'n' },
    { name: 'control\u0001char and DEL\u007f', mobile: '9876543210' },
    { name: 'Slash/and<angle>&amp;', mobile: '9876543210' },
    { name: 'ligature ﬁ and combining é', mobile: '9876543210' },
  ];
  for (const s of samples) {
    const sqlHash = (await db.admin.query<{ h: string }>(`SELECT ai.assistant_write_proposal_hash($1::jsonb) AS h`, [JSON.stringify(s)])).rows[0]!.h;
    assert.equal(sqlHash, payloadHash(s), JSON.stringify(s));
    assert.equal(await state(insert(uuidv7(), {}, s)), 'OK', `inserted: ${JSON.stringify(s).slice(0, 40)}`);
  }
});

test('the application still works through the hardened insert: a customer proposal with awkward text and a receipt proposal', async () => {
  const me = uuidv7();
  const v = await as(me, (tx) =>
    proposeAssistantWrite(tx, caller, {
      origin: 'model',
      action: 'customer.create',
      payload: { name: `D'Souza "Anil" रमेश 😀`, mobile: '9876543210', village: 'Shirur' },
      display: { rows: [['Name', 'x']] },
      toolVersion: 1,
      policyVersion: 'p1',
      chatReceiptLimit: 1000,
      writesEnabled: true,
    }),
  );
  assert.equal(v.state, 'PENDING');
  const r = await as(me, (tx) =>
    proposeAssistantWrite(tx, caller, {
      origin: 'typed',
      action: 'receipt.create',
      payload: { customerId: uuidv7(), branchId: w.branchId, modeCode: 'CASH', amount: '500.00', receiptDate: '2026-12-04', reference: 'UPI-1' },
      display: { rows: [['Amount', '500.00']] },
      toolVersion: 1,
      policyVersion: 'p1',
      chatReceiptLimit: 1000,
      writesEnabled: true,
    }),
  );
  assert.equal(r.state, 'PENDING');
  assert.equal(
    (await db.admin.query(`SELECT state FROM ai.assistant_write_proposal WHERE id = $1`, [v.id])).rows[0].state,
    'SUPERSEDED',
    'and the second superseded the first as before',
  );
});

test('the columns agree with the payload: a receipt names its customer and branch as in the payload; a new customer names neither', async () => {
  const cust = uuidv7();
  const receipt = { customerId: cust, branchId: w.branchId, modeCode: 'CASH', amount: '10.00', receiptDate: '2026-12-04' };
  const r = (over: Row, payload: unknown = receipt) => insert(uuidv7(), { action: `'receipt.create'`, ...over }, payload);
  assert.equal(await state(r({ target_ref: `'${cust}'`, branch_id: `'${w.branchId}'` })), 'OK');
  assert.equal(await state(r({ target_ref: `'${uuidv7()}'`, branch_id: `'${w.branchId}'` })), '23000', 'another customer than the payload');
  assert.equal(await state(r({ target_ref: `'${cust}'`, branch_id: `'${uuidv7()}'` })), '23000', 'another branch than the payload');
  assert.equal(await state(r({ target_ref: `'${cust}'` })), '23000', 'no branch');
  assert.equal(await state(r({ branch_id: `'${w.branchId}'` })), '23000', 'no customer');
  assert.equal(await state(insert(uuidv7(), { target_ref: `'${cust}'` })), '23000', 'a new customer with a target');
  assert.equal(await state(insert(uuidv7(), { branch_id: `'${w.branchId}'` })), '23000', 'a new customer with a branch');
});

test('the display must hold 1 to 12 rows', async () => {
  const d = (display: string) => insert(uuidv7(), { display: `'${display}'::jsonb` });
  assert.equal(await state(d('{"rows":[["a","b"]]}')), 'OK');
  assert.equal(await state(d(`{"rows":[${Array(12).fill('["a","b"]').join(',')}]}`)), 'OK');
  assert.equal(await state(d(`{"rows":[${Array(13).fill('["a","b"]').join(',')}]}`)), '23000', '13 rows');
  assert.equal(await state(d('{"rows":[]}')), '23000');
  assert.equal(await state(d('{}')), '23000');
  assert.equal(await state(d('[]')), '23000');
  assert.equal(await state(d('{"rows":"x"}')), '23000');
});

test('the lifetime cap: at most 15 minutes after creation (the approval token cap); the application uses 10', async () => {
  assert.equal(await state(insert(uuidv7(), { expires_at: `now() + interval '10 minutes'` })), 'OK');
  assert.equal(await state(insert(uuidv7(), { expires_at: `now() + interval '15 minutes'` })), 'OK');
  assert.equal(await state(insert(uuidv7(), { expires_at: `now() + interval '15 minutes 1 second'` })), '23514');
  assert.equal(await state(insert(uuidv7(), { expires_at: `now() + interval '10 days'` })), '23514');
  assert.equal(await state(insert(uuidv7(), { expires_at: `now() - interval '1 minute'` })), '23514');
});

test('every function of the migration pins its search_path, and a hostile search_path cannot change what they do', async () => {
  const fns = (
    await db.admin.query<{ proname: string; proconfig: string[] | null; prosecdef: boolean }>(
      `SELECT proname, proconfig, prosecdef FROM pg_proc WHERE pronamespace = 'ai'::regnamespace AND proname LIKE 'assistant_write_proposal%' ORDER BY proname`,
    )
  ).rows;
  assert.deepEqual(
    fns.map((f) => f.proname),
    [
      'assistant_write_proposal_actor',
      'assistant_write_proposal_event_guard',
      'assistant_write_proposal_executed_has_event',
      'assistant_write_proposal_guard',
      'assistant_write_proposal_hash',
      'assistant_write_proposal_insert_guard',
      'assistant_write_proposal_redacted_payload',
      'assistant_write_proposal_service',
    ],
  );
  for (const f of fns) {
    assert.deepEqual(f.proconfig, ['search_path=pg_catalog, pg_temp'], f.proname);
    assert.equal(f.prosecdef, false, `${f.proname} runs with the privileges of the caller`);
  }
  // a schema that shadows built-in names, first on the search path of the session
  await db.admin.query(`CREATE SCHEMA IF NOT EXISTS evil`);
  await db.admin.query(`CREATE FUNCTION evil.jsonb_typeof(jsonb) RETURNS text LANGUAGE sql AS $$ SELECT 'object'::text $$`);
  await db.admin.query(`CREATE FUNCTION evil.encode(bytea, text) RETURNS text LANGUAGE sql AS $$ SELECT repeat('0', 64) $$`);
  await db.admin.query(`GRANT USAGE ON SCHEMA evil TO agro_app`);
  const me = uuidv7();
  const inside = await withTenant(db.app, { ...w.ctx, actorId: me }, async (tx) => {
    await tx.query(`SET LOCAL search_path = evil, ai, public`);
    await tx.query(`SELECT set_config('app.actor_id', $1, true)`, [me]);
    const hash = (await tx.query<{ h: string }>(`SELECT ai.assistant_write_proposal_hash('{"name":"x"}'::jsonb) AS h`)).rows[0]!.h;
    const bad = await state(
      tx
        .query(`SAVEPOINT s`)
        .then(() =>
          tx.query(
            `INSERT INTO ai.assistant_write_proposal (tenant_id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at) VALUES (shared.current_tenant(), '${me}', 'model', 'customer.create', '["x"]'::jsonb, '${'0'.repeat(64)}', '{"rows":[["a","b"]]}', 1, 'p', now() + interval '1 minute')`,
          ),
        ),
    );
    return { hash, bad };
  });
  assert.equal(inside.hash, payloadHash({ name: 'x' }), 'the hash is not the shadow function result');
  assert.equal(inside.bad, '23000', 'a forged row is still refused under a hostile search_path');
  await db.admin.query(`DROP SCHEMA evil CASCADE`);
});
