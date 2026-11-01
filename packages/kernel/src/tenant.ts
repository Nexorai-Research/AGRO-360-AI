import type { Pool, QueryResult, QueryResultRow } from 'pg';
export type { Pool } from 'pg';
import { mapDbError } from './errors.ts';

/** Verified request identity. tenantId MUST come from the authenticated token, never from a request body (AB-02). */
export interface RequestContext {
  readonly tenantId: string;
  readonly actorId: string | null;
  readonly correlationId: string;
}

/** Transaction handle passed to module code. Modules never see the connection pool. */
export interface Tx {
  readonly ctx: RequestContext;
  query<R extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}

/**
 * Unit of work with tenant context (SAD §8.1): BEGIN; set tenant for RLS (transaction-local, PgBouncer-safe); run; COMMIT.
 * Deferred constraint triggers (e.g. balanced journals) fire at COMMIT and surface as errors here; the whole unit rolls back.
 */
export async function withTenant<T>(pool: Pool, ctx: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.tenantId]);
    const tx: Tx = { ctx, query: (text, values) => client.query(text, values as unknown[]) };
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* connection already broken */
    }
    throw mapDbError(e);
  } finally {
    client.release();
  }
}
