import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from '#db';
import { createMigratedDb, createTestDb } from '../helpers/db.ts';
import { UNPROTECTED_TENANT_TABLES } from '../../scripts/ci/rls-check.ts';

// The CI tooling that touches PostgreSQL: the template-database mechanism (and its guards) and the multi-tenancy invariant query used by the migrations smoke test.
const ADMIN_URL = process.env.PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres';
const TEMPLATE = `agro_ci_tpltest_${Date.now().toString(36)}`;
const maint = new Pool({ connectionString: ADMIN_URL, max: 1 });
const at = (db: string): Pool => {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${db}`;
  return new Pool({ connectionString: u.toString(), max: 1 });
};
async function withTemplateEnv<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const before = process.env.PG_TEMPLATE_DB;
  if (value === undefined) delete process.env.PG_TEMPLATE_DB;
  else process.env.PG_TEMPLATE_DB = value;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.PG_TEMPLATE_DB;
    else process.env.PG_TEMPLATE_DB = before;
  }
}
async function waitUnused(db: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const r = await maint.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [db]);
    if (r.rows[0]!.n === 0) return;
    await new Promise((res) => setTimeout(res, 25));
  }
}
after(async () => {
  await maint.query(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  await maint.end();
});

test('the database-name guard refuses real databases before anything is dropped or opened', async () => {
  for (const name of ['agro360', 'postgres', 'template1', 'Agro_ci_x', 'agro_ci_', 'agro_ci_x; drop database y'])
    await assert.rejects(createMigratedDb(name), /refusing to use/, name);
  for (const name of ['agro360', 'postgres', 'agro_ci_bad name'])
    await assert.rejects(
      withTemplateEnv(name, () => createTestDb()),
      /refusing to use/,
      `PG_TEMPLATE_DB=${name}`,
    );
  const still = await maint.query(`SELECT datname FROM pg_database WHERE datname IN ('postgres')`);
  assert.equal(still.rowCount, 1, 'the postgres database is untouched');
});

test('template databases: a test database is cloned from the template, and a stale template is detected', async () => {
  await createMigratedDb(TEMPLATE);
  const db = await withTemplateEnv(TEMPLATE, () => createTestDb());
  try {
    const n = await db.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM public.schema_migrations');
    assert.ok(Number(n.rows[0]!.n) >= 11, 'the clone already has every migration (none were replayed)');
    const t = await db.app.query(`SELECT 1 FROM information_schema.tables WHERE table_schema = 'platform' AND table_name = 'tenant'`);
    assert.equal(t.rowCount, 1);
  } finally {
    await db.drop();
  }

  // a template made from an older checkout lacks the newest migration: using it must fail loudly instead of testing the wrong schema
  const tpl = at(TEMPLATE);
  await tpl.query(`DELETE FROM public.schema_migrations WHERE version = (SELECT max(version) FROM public.schema_migrations)`);
  await tpl.end();
  await waitUnused(TEMPLATE);
  await assert.rejects(
    withTemplateEnv(TEMPLATE, () => createTestDb()),
    /is stale/,
  );
});

test('multi-tenancy invariant: a table with tenant_id and without enabled + forced row-level security is reported', async () => {
  const db = await withTemplateEnv(undefined, () => createTestDb());
  try {
    assert.deepEqual((await db.admin.query(UNPROTECTED_TENANT_TABLES)).rows, [], 'the real schema has no unprotected tenant table');
    await db.admin.query('CREATE TABLE public.leaky (tenant_id uuid NOT NULL, note text)');
    assert.deepEqual(
      (await db.admin.query<{ name: string }>(UNPROTECTED_TENANT_TABLES)).rows.map((r) => r.name),
      ['public.leaky'],
    );
    await db.admin.query('ALTER TABLE public.leaky ENABLE ROW LEVEL SECURITY');
    assert.equal((await db.admin.query(UNPROTECTED_TENANT_TABLES)).rowCount, 1, 'enabled but not forced is still reported');
    await db.admin.query('ALTER TABLE public.leaky FORCE ROW LEVEL SECURITY');
    assert.equal((await db.admin.query(UNPROTECTED_TENANT_TABLES)).rowCount, 0);
    await db.admin.query('CREATE TABLE public.not_tenant_scoped (id int)');
    assert.equal((await db.admin.query(UNPROTECTED_TENANT_TABLES)).rowCount, 0, 'tables without tenant_id are not in scope');
  } finally {
    await db.drop();
  }
});
