import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

/**
 * The connection pool every part of the system uses (the API, the worker, the scripts and the tests).
 * node-postgres emits an 'error' event on a pool when an IDLE connection breaks: the database restarts or fails over, an administrator ends a session, the network drops. Node treats an 'error'
 * event that nobody listens to as an uncaught exception and ends the process, so one broken idle connection would take the whole server down. This pool always has a listener: it writes one
 * structured line and carries on. The broken connection has already been removed from the pool, and the next request opens a new one. Proof: tests/integration/p09-crash.test.ts.
 */
export class Pool extends pg.Pool {
  constructor(config?: pg.PoolConfig) {
    super(config);
    this.on('error', (e: Error) => {
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        level: 'warn',
        msg: 'database pool: an idle connection failed and was dropped',
        error: e.message,
      });
      process.stdout.write(line + '\n');
    });
  }
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

/**
 * A database whose schema is governed by the APPROVED migration workflow (scripts/ops/migrate-approved.ts) carries the table public.migration_governance, written by that tool in the same
 * transaction as its first batch. The plain runner and every development seed refuse such a database: the proof is in the database itself, not in an environment variable the caller sets.
 * An ungoverned database (a developer's own, a disposable test one) is unaffected.
 */
export async function assertNotGoverned(db: { query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }> }): Promise<void> {
  const r = await db.query(`SELECT to_regclass('public.migration_governance')::text AS t`);
  if (r.rows[0]?.t != null)
    throw new Error(
      'MIGRATION_GOVERNED: this database is governed by the approved migration workflow; use scripts/ops/migrate-approved.ts (a manifest signed off by a person). The plain runner and the development seeds refuse it.',
    );
}

/** The comment a developer puts on THEIR OWN database (scripts/dev/mark-developer-database.ts), followed by a 32-hex token that they also keep in AGRO_DEV_DB_TOKEN. */
export const DEVELOPER_DB_MARKER_PREFIX = 'agro360-developer-database:';

/**
 * Deny by default for the development runner and the development seeds (the first-apply guard). A database is accepted only if it is NOT governed AND it carries the developer marker
 * comment whose token equals AGRO_DEV_DB_TOKEN. "localhost" proves nothing (a tunnel, or the server's own host, is localhost too); an unmarked database, which is what every server
 * and shared database is, is refused even before it has ever been through the approved workflow. The marker is a deliberate act of the developer on their own database; it is not a
 * credential and a person with superuser rights can forge it, so this prevents accidents, not attacks (see docs/assistant/WP-T3B_TECHNICAL_FINAL_FIXES_REPORT.md).
 */
export async function assertDeveloperDatabase(
  db: { query(sql: string): Promise<{ rows: Array<Record<string, unknown>> }> },
  token: string | undefined,
): Promise<void> {
  await assertNotGoverned(db);
  if (!token || !/^[0-9a-f]{32}$/.test(token))
    throw new Error(
      'DEVELOPER_DATABASE_UNVERIFIED: AGRO_DEV_DB_TOKEN is missing or malformed. Only a database you marked as your own developer database is accepted (node scripts/dev/mark-developer-database.ts); shared and server databases are changed only by scripts/ops/migrate-approved.ts.',
    );
  const r = await db.query(
    `SELECT pg_catalog.shobj_description(d.oid, 'pg_database') AS c FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()`,
  );
  if (r.rows[0]?.c !== DEVELOPER_DB_MARKER_PREFIX + token)
    throw new Error(
      'DEVELOPER_DATABASE_UNVERIFIED: this database does not carry your developer-database marker (or the token differs). It is treated as a shared or persistent database and refused; use scripts/ops/migrate-approved.ts.',
    );
}

/**
 * Forward-only SQL migrations. Each file runs in one transaction. Applied files are checksummed: editing an applied
 * migration is an error (expand -> migrate -> contract; fix forward with a new file).
 * A governed database (see assertNotGoverned) is refused.
 */
export async function migrate(pool: pg.Pool, dir: string): Promise<MigrationResult> {
  const client = await pool.connect();
  const applied: string[] = [];
  const already: string[] = [];
  try {
    await assertNotGoverned(client);
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Map<string, string>(
      (await client.query<{ version: string; checksum: string }>('SELECT version, checksum FROM public.schema_migrations')).rows.map((r) => [
        r.version,
        r.checksum,
      ]),
    );
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of files) {
      const sql = readFileSync(join(dir, f), 'utf8');
      const sum = createHash('sha256').update(sql).digest('hex');
      const prev = done.get(f);
      if (prev !== undefined) {
        if (prev !== sum) throw new Error(`MIGRATION_CHECKSUM_MISMATCH: ${f} was modified after being applied`);
        already.push(f);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2)', [f, sum]);
        await client.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`MIGRATION_FAILED: ${f}: ${(e as Error).message}`, { cause: e });
      }
    }
    return { applied, alreadyApplied: already };
  } finally {
    client.release();
  }
}
