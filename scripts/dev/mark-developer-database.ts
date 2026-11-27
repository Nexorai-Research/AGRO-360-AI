// Marks YOUR OWN local development database so that the development runner (npm run db:migrate) and the development seeds accept it (WP-T3b first-apply guard).
//   PG_URL=postgres://<user>:<password>@localhost:5433/<db> node scripts/dev/mark-developer-database.ts --database <db> --i-own-this-database
// It writes ONE thing: a comment on the database ("agro360-developer-database:<token>"), and prints the token for AGRO_DEV_DB_TOKEN. Run it once per developer database.
// NEVER run it against a shared, test-server, staging, production or demo database: marking one makes the development tools willing to change it. That is why it refuses:
//  - without PG_URL (no default login), a host that is not this machine, or AGRO_DEPLOY_ENV (a server deployment);
//  - a database under the approved migration workflow (public.migration_governance);
//  - unless --database names the database it is actually connected to, and --i-own-this-database is given;
//  - a database that already has some other comment (it is not overwritten).
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { DEVELOPER_DB_MARKER_PREFIX, Pool, assertNotGoverned } from '#db';

const { values } = parseArgs({ options: { database: { type: 'string' }, 'i-own-this-database': { type: 'boolean' } } });
const refuse = (why: string): never => {
  console.error(`mark-developer-database refused: ${why}`);
  process.exit(2);
};
if (process.env.AGRO_DEPLOY_ENV) refuse(`AGRO_DEPLOY_ENV="${process.env.AGRO_DEPLOY_ENV}" marks a server deployment`);
const url = process.env.PG_URL;
if (!url) refuse('set PG_URL to your own local development database; there is no default');
let host = '';
try {
  host = new URL(url!).hostname.replace(/^\[|\]$/g, '');
} catch {
  refuse('PG_URL is not a valid connection URL');
}
if (!['localhost', '127.0.0.1', '::1'].includes(host)) refuse(`host "${host}" is not this machine`);
if (!values.database || !values['i-own-this-database']) refuse('give --database <name of the database> and --i-own-this-database');
const pool = new Pool({ connectionString: url, max: 1 });
let code = 0;
try {
  await assertNotGoverned(pool);
  const r = await pool.query<{ db: string; c: string | null }>(
    `SELECT current_database() AS db, pg_catalog.shobj_description(d.oid, 'pg_database') AS c FROM pg_catalog.pg_database d WHERE d.datname = current_database()`,
  );
  const { db, c } = r.rows[0]!;
  if (db !== values.database) refuse(`connected to "${db}", but --database says "${values.database}"`);
  if (c && c.startsWith(DEVELOPER_DB_MARKER_PREFIX)) {
    console.log(
      `"${db}" is already marked as a developer database. Set it in the environment you run the scripts from (they do not read .env by themselves):\nAGRO_DEV_DB_TOKEN=${c.slice(DEVELOPER_DB_MARKER_PREFIX.length)}`,
    );
  } else if (c) {
    refuse(`"${db}" already has a comment that is not a developer marker; it is not overwritten`);
  } else {
    const token = randomBytes(16).toString('hex');
    const stmt = (
      await pool.query<{ s: string }>(`SELECT format('COMMENT ON DATABASE %I IS %L', current_database(), $1::text) AS s`, [DEVELOPER_DB_MARKER_PREFIX + token])
    ).rows[0]!.s;
    await pool.query(stmt);
    console.log(
      `"${db}" is now marked as YOUR developer database. Set it in the environment you run the scripts from (they do not read .env by themselves; see docs/dev-environment.md):\nAGRO_DEV_DB_TOKEN=${token}`,
    );
  }
} catch (e) {
  console.error(`mark-developer-database refused or failed: ${(e as Error).message}`);
  code = 2;
} finally {
  await pool.end();
}
process.exit(code);
