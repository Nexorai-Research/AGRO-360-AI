// CI "migrations" job. On a brand-new database it proves that
//   1. every migration applies, and a second run applies nothing (the recorded history matches the files on disk);
//   2. the multi-tenancy invariant holds: EVERY table that has a tenant_id column has row-level security enabled AND forced, so a migration that forgets
//      shared.apply_tenant_rls fails here instead of leaking data between franchises in production.
// Needs PG_ADMIN_URL (a PostgreSQL superuser) pointing at a DISPOSABLE cluster: the preflight of scripts/ci/disposable-cluster.ts refuses anything else. Uses a throw-away database
// that it drops again (only a database this process created can be dropped).
import { readdirSync } from 'node:fs';
import { Pool, migrate } from '#db';
import { MIGRATIONS_DIR, createMigratedDb } from '../../tests/helpers/db.ts';
import { getAdminOps } from './disposable-cluster.ts';
import { UNPROTECTED_TENANT_TABLES } from './rls-check.ts';

const name = `agro_ci_smoke_${Date.now().toString(36)}`;
const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));
const failures: string[] = [];
const ops = await getAdminOps(); // preflight: SAFE or this process stops before any privileged statement
try {
  await createMigratedDb(name); // applies every migration to a brand-new database
  const pool = new Pool({ connectionString: ops.urlFor(name), max: 1 });
  try {
    const again = await migrate(pool, MIGRATIONS_DIR);
    if (again.applied.length !== 0) failures.push(`second run applied ${again.applied.join(', ')} (migrations must be idempotent to re-run)`);
    const recorded = (await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM public.schema_migrations')).rows[0]!.n;
    if (Number(recorded) !== files.length) failures.push(`${recorded} migrations recorded but ${files.length} files on disk`);
    const open = await pool.query<{ name: string }>(UNPROTECTED_TENANT_TABLES);
    for (const t of open.rows)
      failures.push(`${t.name} has a tenant_id column but row-level security is not enabled and forced (add SELECT shared.apply_tenant_rls('${t.name}'))`);
  } finally {
    await pool.end();
  }
} finally {
  if (ops.created().includes(name)) await ops.dropOwnDatabase(name);
}
if (failures.length) {
  console.error(`migrations-smoke: ${failures.length} problem(s)\n${failures.map((f) => ` - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log(`migrations-smoke: ${files.length} migrations applied to an empty database, a second run applied none, every tenant table has forced RLS`);
