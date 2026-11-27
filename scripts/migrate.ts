// DEVELOPMENT runner (npm run db:migrate): applies every pending migration file, one transaction per file, to a developer's OWN local database.
// It is NOT a way to change a shared or persistent database: that is scripts/ops/migrate-approved.ts (approved manifest, preflight, one transaction, evidence).
// Safeguards (WP-T3b deployment safety, closure of the manual-migration bypass):
//  - no default connection and no committed development login: PG_URL (or PG_DEV_ADMIN_URL) must be given by the person running it;
//  - the host must be this machine (localhost, 127.0.0.1, ::1);
//  - it refuses where AGRO_DEPLOY_ENV marks a server deployment;
//  - the runner itself (packages/db migrate) refuses any database that carries the marker table public.migration_governance, which the approved tool writes: the proof is in the database;
//  - FIRST-APPLY GUARD (deny by default): the database must carry the developer-database marker comment whose token equals AGRO_DEV_DB_TOKEN (scripts/dev/mark-developer-database.ts).
//    An unmarked database, which every server and shared database is, is refused even if it has never been through the approved workflow and even when reached as "localhost".
// What this cannot do: stop a person with superuser rights who marks a server database on purpose. The marker prevents accidents; it is not a credential.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Pool, assertDeveloperDatabase, migrate } from '#db';

const here = dirname(fileURLToPath(import.meta.url));
const url = process.env.PG_URL ?? process.env.PG_DEV_ADMIN_URL;
const refuse = (why: string): never => {
  console.error(`db:migrate refused: ${why}`);
  process.exit(2);
};
if (process.env.AGRO_DEPLOY_ENV) refuse(`AGRO_DEPLOY_ENV="${process.env.AGRO_DEPLOY_ENV}" marks a server deployment; use scripts/ops/migrate-approved.ts`);
if (!url)
  refuse(
    'set PG_URL (or PG_DEV_ADMIN_URL) to your own local development database, for example PG_URL=postgres://<user>:<password>@localhost:5433/agro360; there is no default',
  );
let host = '';
try {
  host = new URL(url!).hostname.replace(/^\[|\]$/g, '');
} catch {
  refuse('PG_URL is not a valid connection URL');
}
if (!['localhost', '127.0.0.1', '::1'].includes(host))
  refuse(`host "${host}" is not this machine; a remote or shared database is changed only by scripts/ops/migrate-approved.ts`);
const pool = new Pool({ connectionString: url, max: 1 });
try {
  await assertDeveloperDatabase(pool, process.env.AGRO_DEV_DB_TOKEN); // first-apply guard: an unmarked database (every server one) is refused even before it is governed
  const r = await migrate(pool, join(here, '..', 'database', 'migrations'));
  console.log(`applied: ${r.applied.length ? r.applied.join(', ') : '(none)'}; already applied: ${r.alreadyApplied.length}`);
} catch (e) {
  console.error(`db:migrate refused or failed: ${(e as Error).message}`);
  process.exitCode = 2;
} finally {
  await pool.end();
}
