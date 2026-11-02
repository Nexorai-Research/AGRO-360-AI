// CI "migrations" job: every migration applies to an empty database, a second run applies nothing, and the recorded history matches the files on disk.
// Needs PG_ADMIN_URL (a PostgreSQL superuser). Uses a throw-away database that it drops again.
import { readdirSync } from 'node:fs';
import { Pool, migrate } from '#db';
import { MIGRATIONS_DIR, createTemplateDb } from '../../tests/helpers/db.ts';

const name = `agro_ci_smoke_${Date.now().toString(36)}`;
const admin = process.env.PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres';
const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));
let failed: string | null = null;
try {
  await createTemplateDb(name); // applies every migration to a brand-new database
  const u = new URL(admin);
  u.pathname = `/${name}`;
  const pool = new Pool({ connectionString: u.toString(), max: 1 });
  try {
    const again = await migrate(pool, MIGRATIONS_DIR);
    if (again.applied.length !== 0) failed = `second run applied ${again.applied.join(', ')} (migrations must be idempotent to re-run)`;
    const recorded = (await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM public.schema_migrations')).rows[0]!.n;
    if (!failed && Number(recorded) !== files.length) failed = `${recorded} migrations recorded but ${files.length} files on disk`;
  } finally {
    await pool.end();
  }
} finally {
  const maint = new Pool({ connectionString: admin, max: 1 });
  await maint.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await maint.end();
}
if (failed) {
  console.error(`migrations-smoke: ${failed}`);
  process.exit(1);
}
console.log(`migrations-smoke: ${files.length} migrations applied to an empty database; a second run applied none`);
