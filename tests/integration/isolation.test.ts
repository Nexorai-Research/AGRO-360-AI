import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { withTenant, uuidv7 } from '#kernel';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

let db: TestDb;
let A: World;
let B: World;
before(async () => {
  db = await createTestDb();
  A = await seedWorld(db, { code: 'ta' });
  B = await seedWorld(db, { code: 'tb' });
});
after(async () => {
  await db.drop();
});

test('AB-01: every table with tenant_id has RLS enabled, forced, and a policy (introspection)', async () => {
  const r = await db.admin.query<{ tbl: string; rls: boolean; forced: boolean; pol: number }>(`
    SELECT n.nspname || '.' || c.relname AS tbl, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
           (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS pol
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE c.relkind = 'r' AND n.nspname IN ('shared','platform','identity','org','catalogue','inventory','sales','finance')`);
  assert.ok(r.rows.length >= 15, `expected many tenant tables, got ${r.rows.length}`);
  const bad = r.rows.filter((x) => !x.rls || !x.forced || x.pol < 1).map((x) => x.tbl);
  assert.deepEqual(bad, [], `tables without enforced RLS: ${bad.join(', ')}`);
});

test('application role is neither superuser nor BYPASSRLS', async () => {
  const r = await db.admin.query<{ rolsuper: boolean; rolbypassrls: boolean }>(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'agro_app'`);
  assert.equal(r.rows[0]?.rolsuper, false);
  assert.equal(r.rows[0]?.rolbypassrls, false);
});

test('AB-01: tenant A cannot read tenant B rows; no tenant context returns zero rows', async () => {
  const seenByA = await withTenant(db.app, A.ctx, (tx) => tx.query<{ tenant_id: string }>(`SELECT tenant_id::text FROM inventory.stock_balance`));
  assert.ok(seenByA.rows.length > 0);
  assert.ok(
    seenByA.rows.every((r) => r.tenant_id === A.tenantId),
    'only tenant A rows visible',
  );
  const direct = await withTenant(db.app, A.ctx, (tx) => tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [B.branchId]));
  assert.equal(direct.rowCount, 0, 'tenant B branch is invisible even when its id is known (IDOR)');
  const none = await db.app.query(`SELECT 1 FROM org.branch`);
  assert.equal(none.rowCount, 0, 'no tenant context => zero rows, never all rows');
});

test('AB-02: a forged tenant_id on insert is rejected by the RLS WITH CHECK policy', async () => {
  await assert.rejects(
    withTenant(db.app, A.ctx, (tx) => tx.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'EVIL', 'Forged')`, [B.tenantId, uuidv7()])),
    /row-level security/i,
  );
});

test("composite foreign keys: a row cannot reference another tenant's parent", async () => {
  await assert.rejects(
    db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'X', 'cross-tenant')`, [
      A.tenantId,
      uuidv7(),
      B.branchId,
    ]),
    /foreign key/i,
  );
});
