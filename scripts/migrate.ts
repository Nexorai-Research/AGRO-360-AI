import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Pool, migrate } from '#db';

const here = dirname(fileURLToPath(import.meta.url));
const url = process.env.PG_URL ?? `postgres://postgres:postgres@localhost:5433/${process.env.PG_DATABASE ?? 'agro360'}`;
const pool = new Pool({ connectionString: url, max: 1 });
try {
  const r = await migrate(pool, join(here, '..', 'database', 'migrations'));
  console.log(`applied: ${r.applied.length ? r.applied.join(', ') : '(none)'}; already applied: ${r.alreadyApplied.length}`);
} finally {
  await pool.end();
}
