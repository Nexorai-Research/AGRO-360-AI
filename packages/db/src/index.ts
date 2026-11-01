import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

export const { Pool } = pg;
export type Pool = pg.Pool;

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

/**
 * Forward-only SQL migrations. Each file runs in one transaction. Applied files are checksummed: editing an applied
 * migration is an error (expand -> migrate -> contract; fix forward with a new file).
 */
export async function migrate(pool: pg.Pool, dir: string): Promise<MigrationResult> {
  const client = await pool.connect();
  const applied: string[] = [];
  const already: string[] = [];
  try {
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
