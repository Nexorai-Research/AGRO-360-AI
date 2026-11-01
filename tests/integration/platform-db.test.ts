import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M01 database guarantees (migration 0008): the platform role boundary, identity immutability, lifecycle guard, plan immutability, append-only audit.
let db: TestDb;
let A: World;
let B: World;
before(async () => {
  db = await createTestDb();
  A = await seedWorld(db, { code: 'pa' });
  B = await seedWorld(db, { code: 'pb' });
});
after(async () => {
  await db.drop();
});

const pq = (sql: string, v: unknown[] = []) => db.platform.query(sql, v);

// ---- role boundary ----------------------------------------------------------------------------------------------------------------------------
test('agro_platform is neither superuser nor BYPASSRLS, and cannot create objects or roles', async () => {
  const r = await db.admin.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
    `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'agro_platform'`,
  );
  assert.deepEqual(r.rows[0], { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
});

test('agro_platform sees every franchise, agro_app only its own (AB-01 holds for the new registry columns)', async () => {
  const platformSees = await pq(`SELECT id FROM platform.tenant WHERE id IN ($1, $2)`, [A.tenantId, B.tenantId]);
  assert.equal(platformSees.rowCount, 2);
  const appSees = await withTenant(db.app, A.ctx, (tx) => tx.query<{ id: string }>(`SELECT id FROM platform.tenant`));
  assert.deepEqual(
    appSees.rows.map((r) => r.id),
    [A.tenantId],
  );
});

test('agro_platform has NO access to business schemas (org, catalogue, inventory, finance, sales): the console cannot read tenant business data', async () => {
  for (const table of [
    'org.branch',
    'catalogue.sku',
    'inventory.stock_balance',
    'inventory.stock_movement',
    'finance.journal',
    'sales.invoice',
    'shared.audit_event',
    'shared.idempotency_record',
  ]) {
    await assert.rejects(pq(`SELECT 1 FROM ${table} LIMIT 1`), /permission denied/i, table);
  }
  await assert.rejects(pq(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'X', 'x')`, [A.tenantId, uuidv7()]), /permission denied/i);
});

test('agro_platform may INSERT outbox rows only for the tenant it set, and can neither read, update nor delete them', async () => {
  const c = await db.platform.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [A.tenantId]);
    await c.query(
      `INSERT INTO shared.outbox_message (tenant_id, id, aggregate_type, aggregate_id, event_type, ordering_key, payload) VALUES ($1, $2, 'Franchise', $1, 'T', 'k', '{}')`,
      [A.tenantId, uuidv7()],
    );
    await c.query('SAVEPOINT s');
    await assert.rejects(
      c.query(
        `INSERT INTO shared.outbox_message (tenant_id, id, aggregate_type, aggregate_id, event_type, ordering_key, payload) VALUES ($1, $2, 'Franchise', $1, 'T', 'k', '{}')`,
        [B.tenantId, uuidv7()],
      ),
      /row-level security/i,
      'cannot write an event for a different tenant than the one it set',
    );
    await c.query('ROLLBACK TO SAVEPOINT s');
    await assert.rejects(c.query(`SELECT 1 FROM shared.outbox_message`), /permission denied/i);
    await c.query('ROLLBACK');
  } finally {
    c.release();
  }
});

test("agro_app cannot write any platform table, and cannot read the plan catalogue or other tenants' subscription data", async () => {
  for (const sql of [
    `UPDATE platform.tenant SET name = 'hacked'`,
    `INSERT INTO platform.plan (id, code, name) VALUES ('${uuidv7()}', 'EVIL', 'evil')`,
    `INSERT INTO platform.subscription (tenant_id, id, plan_id, plan_version_id, plan_code, version_no, effective_from) VALUES ('${A.tenantId}', '${uuidv7()}', '${uuidv7()}', '${uuidv7()}', 'X', 1, now())`,
  ]) {
    await assert.rejects(
      withTenant(db.app, A.ctx, (tx) => tx.query(sql)),
      /permission denied/i,
      sql,
    );
  }
  for (const t of [
    'platform.plan',
    'platform.plan_version',
    'platform.plan_version_entitlement',
    'platform.franchise_contact',
    'platform.audit_event',
    'platform.provisioning_step',
  ]) {
    await assert.rejects(
      withTenant(db.app, A.ctx, (tx) => tx.query(`SELECT 1 FROM ${t}`)),
      /permission denied/i,
      t,
    );
  }
});

// ---- identity & lifecycle ---------------------------------------------------------------------------------------------------------------------
test('franchise id is allocated automatically as FR-000001..., unique, and formatted without truncation past 6 digits', async () => {
  const ids = await db.admin.query<{ franchise_id: string }>(`SELECT franchise_id FROM platform.tenant WHERE id IN ($1, $2) ORDER BY franchise_id`, [
    A.tenantId,
    B.tenantId,
  ]);
  for (const r of ids.rows) assert.match(r.franchise_id, /^FR-\d{6}$/);
  assert.notEqual(ids.rows[0]?.franchise_id, ids.rows[1]?.franchise_id);
  const f = await db.admin.query<{ a: string; b: string; c: string }>(
    `SELECT platform.format_franchise_id(7) AS a, platform.format_franchise_id(999999) AS b, platform.format_franchise_id(1234567) AS c`,
  );
  assert.deepEqual(f.rows[0], { a: 'FR-000007', b: 'FR-999999', c: 'FR-1234567' });
});

test('franchise id and code are immutable - even for the superuser (trigger) and for agro_platform (column privilege)', async () => {
  await assert.rejects(db.admin.query(`UPDATE platform.tenant SET code = 'changed' WHERE id = $1`, [A.tenantId]), /IMMUTABLE_IDENTIFIER/);
  await assert.rejects(db.admin.query(`UPDATE platform.tenant SET franchise_id = 'FR-999999' WHERE id = $1`, [A.tenantId]), /IMMUTABLE_IDENTIFIER/);
  await assert.rejects(db.admin.query(`UPDATE platform.tenant SET id = $2 WHERE id = $1`, [A.tenantId, uuidv7()]), /IMMUTABLE_IDENTIFIER|foreign key/i);
  await assert.rejects(pq(`UPDATE platform.tenant SET code = 'changed' WHERE id = $1`, [A.tenantId]), /permission denied/i);
  await assert.rejects(pq(`UPDATE platform.tenant SET franchise_id = 'FR-999999' WHERE id = $1`, [A.tenantId]), /permission denied/i);
});

test('franchise code is unique case-insensitively; GSTIN is unique; GSTIN must match the state', async () => {
  const mk = (code: string, extra = '') =>
    db.admin.query(
      `INSERT INTO platform.tenant (id, code, name, status ${extra ? ', gstin, state_code' : ''}) VALUES ($1, $2, 'n', 'DRAFT' ${extra ? ', $3, $4' : ''})`,
      [uuidv7(), code, ...(extra ? extra.split('|') : [])],
    );
  await mk('MixedCase');
  await assert.rejects(mk('MIXEDCASE'), (e: { constraint?: string }) => e.constraint === 'tenant_code_ci_key');
  await mk('G1', '27ABCDE1234F1Z5|27');
  await assert.rejects(mk('G2', '27ABCDE1234F1Z5|27'), (e: { constraint?: string }) => e.constraint === 'tenant_gstin_key');
  await assert.rejects(mk('G3', '29ABCDE1234F1Z5|27'), (e: { constraint?: string }) => e.constraint === 'tenant_gstin_state_match');
  await assert.rejects(mk('G4', 'BAD|27'), (e: { constraint?: string }) => e.constraint === 'tenant_gstin_fmt');
});

test('lifecycle guard: only DRAFT->ACTIVE->SUSPENDED<->ACTIVE->TERMINATED; TERMINATED is final; suspension needs a reason', async () => {
  const id = uuidv7();
  await db.admin.query(`INSERT INTO platform.tenant (id, code, name, status) VALUES ($1, 'lifecyc', 'n', 'DRAFT')`, [id]);
  const set = (status: string, reason: string | null = null) =>
    db.admin.query(`UPDATE platform.tenant SET status = $2, status_reason = $3 WHERE id = $1`, [id, status, reason]);
  await assert.rejects(set('SUSPENDED', 'a perfectly long reason'), /INVALID_TRANSITION/, 'DRAFT -> SUSPENDED');
  await assert.rejects(set('TERMINATED'), /INVALID_TRANSITION/, 'DRAFT -> TERMINATED');
  await set('ACTIVE');
  await assert.rejects(set('DRAFT'), /INVALID_TRANSITION/, 'ACTIVE -> DRAFT');
  await assert.rejects(set('SUSPENDED', 'short'), /tenant_suspend_needs_reason/);
  await set('SUSPENDED', 'non-payment of invoice 42');
  await set('ACTIVE', 'paid');
  await set('TERMINATED', 'closed');
  for (const s of ['ACTIVE', 'SUSPENDED', 'DRAFT']) await assert.rejects(set(s, 'a perfectly long reason'), /INVALID_TRANSITION/, `TERMINATED -> ${s}`);
});

// ---- plans -------------------------------------------------------------------------------------------------------------------------------------
test('plan versions: draft is editable; published is immutable (price, entitlements, identity) and can only be retired', async () => {
  const planId = uuidv7();
  const vId = uuidv7();
  await pq(`INSERT INTO platform.plan (id, code, name) VALUES ($1, 'IMMUT', 'p')`, [planId]);
  await pq(`INSERT INTO platform.plan_version (id, plan_id, version_no, currency, price_monthly) VALUES ($1, $2, 1, 'INR', '100')`, [vId, planId]);
  await pq(`INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, bool_value) VALUES ($1, 'module.sales', 'BOOLEAN', true)`, [vId]);
  await pq(`UPDATE platform.plan_version SET price_monthly = '120' WHERE id = $1`, [vId]); // draft: editable
  await pq(`UPDATE platform.plan_version SET status = 'PUBLISHED', published_at = now() WHERE id = $1`, [vId]);
  await assert.rejects(pq(`UPDATE platform.plan_version SET price_monthly = '1' WHERE id = $1`, [vId]), /IMMUTABLE_RECORD/);
  await assert.rejects(pq(`UPDATE platform.plan_version SET status = 'DRAFT' WHERE id = $1`, [vId]), /IMMUTABLE_RECORD/);
  await assert.rejects(pq(`UPDATE platform.plan_version_entitlement SET bool_value = false WHERE plan_version_id = $1`, [vId]), /IMMUTABLE_RECORD/);
  await assert.rejects(pq(`DELETE FROM platform.plan_version_entitlement WHERE plan_version_id = $1`, [vId]), /IMMUTABLE_RECORD/);
  await assert.rejects(
    pq(`INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, bool_value) VALUES ($1, 'module.hr', 'BOOLEAN', true)`, [vId]),
    /IMMUTABLE_RECORD/,
  );
  await assert.rejects(pq(`DELETE FROM platform.plan_version WHERE id = $1`, [vId]), /permission denied|IMMUTABLE_RECORD/i);
  await pq(`UPDATE platform.plan_version SET status = 'RETIRED', retired_at = now() WHERE id = $1`, [vId]);
  await assert.rejects(pq(`UPDATE platform.plan_version SET status = 'PUBLISHED' WHERE id = $1`, [vId]), /IMMUTABLE_RECORD/);
});

test('plan constraints: negative limits, unknown key shapes, price without currency are rejected by the database', async () => {
  const planId = uuidv7();
  const vId = uuidv7();
  await pq(`INSERT INTO platform.plan (id, code, name) VALUES ($1, 'CONSTR', 'p')`, [planId]);
  await pq(`INSERT INTO platform.plan_version (id, plan_id, version_no) VALUES ($1, $2, 1)`, [vId, planId]);
  const ent = (key: string, kind: string, b: string, l: string) =>
    pq(`INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, bool_value, limit_value) VALUES ($1, $2, $3, ${b}, ${l})`, [vId, key, kind]);
  await assert.rejects(ent('limit.users', 'LIMIT', 'NULL', '-1'), /limit_value|check/i);
  await assert.rejects(ent('limit.users', 'BOOLEAN', 'true', 'NULL'), /pve_key_kind/);
  await assert.rejects(ent('module.sales', 'LIMIT', 'NULL', '5'), /pve_key_kind/);
  await assert.rejects(ent('Bad Key', 'LIMIT', 'NULL', '5'), /check/i);
  await ent('limit.users', 'LIMIT', 'NULL', 'NULL'); // NULL limit = unlimited is valid
  await assert.rejects(pq(`UPDATE platform.plan_version SET price_monthly = '5' WHERE id = $1`, [vId]), /plan_version_price_currency/);
  await assert.rejects(
    pq(`INSERT INTO platform.plan (id, code, name) VALUES ($1, 'CONSTR', 'dup')`, [uuidv7()]),
    (e: { constraint?: string }) => e.constraint === 'plan_code_ci_key',
  );
  await assert.rejects(
    pq(`INSERT INTO platform.plan (id, code, name) VALUES ($1, 'lower', 'x')`, [uuidv7()]),
    (e: { constraint?: string }) => e.constraint === 'plan_code_fmt',
  );
});

// ---- append-only tables ------------------------------------------------------------------------------------------------------------------------
test('platform audit is append-only for everyone, including the superuser; subscriptions, snapshots and overrides too', async () => {
  const id = uuidv7();
  await pq(`INSERT INTO platform.audit_event (id, tenant_id, actor_id, action, target_type) VALUES ($1, $2, $3, 'test.action', 'platform.tenant')`, [
    id,
    A.tenantId,
    uuidv7(),
  ]);
  const row = await db.platform.query<{ row_hash: Buffer | null }>(`SELECT row_hash FROM platform.audit_event WHERE id = $1`, [id]);
  assert.equal(row.rows[0]?.row_hash?.length, 32, 'sha256 content hash is stamped by the database');
  await assert.rejects(pq(`UPDATE platform.audit_event SET action = 'x' WHERE id = $1`, [id]), /permission denied/i);
  await assert.rejects(pq(`DELETE FROM platform.audit_event WHERE id = $1`, [id]), /permission denied/i);
  await assert.rejects(db.admin.query(`UPDATE platform.audit_event SET action = 'x' WHERE id = $1`, [id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM platform.audit_event WHERE id = $1`, [id]), /IMMUTABLE_RECORD/);

  const planId = uuidv7();
  const vId = uuidv7();
  const sId = uuidv7();
  await pq(`INSERT INTO platform.plan (id, code, name) VALUES ($1, 'APPEND', 'p')`, [planId]);
  await pq(`INSERT INTO platform.plan_version (id, plan_id, version_no) VALUES ($1, $2, 1)`, [vId, planId]);
  await pq(
    `INSERT INTO platform.subscription (tenant_id, id, plan_id, plan_version_id, plan_code, version_no, effective_from) VALUES ($1, $2, $3, $4, 'APPEND', 1, now())`,
    [A.tenantId, sId, planId, vId],
  );
  await pq(
    `INSERT INTO platform.subscription_entitlement (tenant_id, subscription_id, key, kind, bool_value) VALUES ($1, $2, 'module.sales', 'BOOLEAN', true)`,
    [A.tenantId, sId],
  );
  const oId = uuidv7();
  await pq(
    `INSERT INTO platform.entitlement_override (tenant_id, id, key, kind, limit_value, effective_from, reason) VALUES ($1, $2, 'limit.users', 'LIMIT', 5, now(), 'temporary seasonal increase')`,
    [A.tenantId, oId],
  );
  for (const sql of [
    `UPDATE platform.subscription SET plan_code = 'x' WHERE id = '${sId}'`,
    `DELETE FROM platform.subscription WHERE id = '${sId}'`,
    `UPDATE platform.subscription_entitlement SET bool_value = false WHERE subscription_id = '${sId}'`,
    `UPDATE platform.entitlement_override SET limit_value = 99 WHERE id = '${oId}'`,
    `DELETE FROM platform.entitlement_override WHERE id = '${oId}'`,
  ]) {
    await assert.rejects(pq(sql), /permission denied/i, sql);
    await assert.rejects(db.admin.query(sql), /IMMUTABLE_RECORD/, `superuser: ${sql}`);
  }
});

test('tenant role reads its OWN entitlement snapshot only, and never the internal commentary columns', async () => {
  const mine = await withTenant(db.app, A.ctx, (tx) => tx.query(`SELECT key, bool_value FROM platform.subscription_entitlement`));
  assert.ok(mine.rowCount! >= 1);
  const other = await withTenant(db.app, B.ctx, (tx) => tx.query(`SELECT key FROM platform.subscription_entitlement`));
  assert.equal(other.rowCount, 0, 'tenant B sees none of tenant A rows');
  await assert.rejects(
    withTenant(db.app, A.ctx, (tx) => tx.query(`SELECT reason FROM platform.entitlement_override`)),
    /permission denied/i,
  );
  await assert.rejects(
    withTenant(db.app, A.ctx, (tx) => tx.query(`SELECT reason FROM platform.subscription`)),
    /permission denied/i,
  );
});
