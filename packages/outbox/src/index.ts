// Outbox relay (SAD V3.0 §8.5): publishes committed outbox rows to the queue, at-least-once, ordered per ordering_key.
// Consumers must be idempotent (shared.processed_event). Runs on a connection that uses the narrowly-granted agro_relay role.
import type { Pool } from '#db';

export interface OutboxMessage {
  tenant_id: string;
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: number;
  event_type: string;
  schema_version: number;
  ordering_key: string;
  correlation_id: string | null;
  payload: unknown;
  created_at: Date;
  attempts: number;
}
export type Publisher = (msg: OutboxMessage) => Promise<void>;
export interface RelayOptions {
  batchSize?: number;
  /** After this many failed attempts a message is parked (dead_at) for operator attention. */
  maxAttempts?: number;
  /** Retry delay = min(backoffCapSeconds, backoffBaseSeconds * 2^attempts). Default 2s base, 300s cap. Use 0 in tests. */
  backoffBaseSeconds?: number;
  backoffCapSeconds?: number;
}
export interface RelayResult {
  published: number;
  failed: number;
  dead: number;
}

/**
 * One relay pass. Ordering: a message is eligible only if no EARLIER unpublished, non-dead message exists for the same
 * (tenant, ordering_key) - so per-aggregate order holds even with several concurrent relays (FOR UPDATE SKIP LOCKED).
 * Failures back off exponentially; a message that fails maxAttempts times is parked (dead_at) and stops blocking later ones.
 */
export async function relayOnce(pool: Pool, publish: Publisher, opts: RelayOptions = {}): Promise<RelayResult> {
  const batchSize = opts.batchSize ?? 50;
  const maxAttempts = opts.maxAttempts ?? 10;
  const base = opts.backoffBaseSeconds ?? 2;
  const cap = opts.backoffCapSeconds ?? 300;
  const client = await pool.connect();
  let drop: Error | undefined;
  // while the relay holds the connection the pool does not listen to it: a session ended by the database (restart, failover, network) would be an uncaught exception that ends the worker
  const onClientError = (e: Error) => {
    drop = e;
  };
  client.on('error', onClientError);
  const result: RelayResult = { published: 0, failed: 0, dead: 0 };
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<OutboxMessage>(
      `SELECT m.* FROM shared.outbox_message m
        WHERE m.published_at IS NULL AND m.dead_at IS NULL AND m.next_attempt_at <= now()
          AND NOT EXISTS (SELECT 1 FROM shared.outbox_message e
                           WHERE e.tenant_id = m.tenant_id AND e.ordering_key = m.ordering_key
                             AND e.published_at IS NULL AND e.dead_at IS NULL
                             AND (e.created_at, e.id) < (m.created_at, m.id))
        ORDER BY m.created_at, m.id
        LIMIT $1
        FOR UPDATE OF m SKIP LOCKED`,
      [batchSize],
    );
    for (const msg of rows) {
      try {
        await publish(msg);
        await client.query(
          'UPDATE shared.outbox_message SET published_at = now(), attempts = attempts + 1, last_error = NULL WHERE tenant_id = $1 AND id = $2',
          [msg.tenant_id, msg.id],
        );
        result.published++;
      } catch (e) {
        const dead = msg.attempts + 1 >= maxAttempts;
        const delay = Math.min(cap, base * 2 ** msg.attempts);
        await client.query(
          `UPDATE shared.outbox_message
              SET attempts = attempts + 1, last_error = $3,
                  next_attempt_at = now() + ($5 * interval '1 second'),
                  dead_at = CASE WHEN $4 THEN now() ELSE NULL END
            WHERE tenant_id = $1 AND id = $2`,
          [msg.tenant_id, msg.id, String((e as Error)?.message ?? e).slice(0, 500), dead, delay],
        );
        result.failed++;
        if (dead) result.dead++;
      }
    }
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch((r: unknown) => {
      drop = r instanceof Error ? r : new Error(String(r)); // the connection is broken: destroy it instead of returning it to the pool
    });
    throw e;
  } finally {
    client.removeListener('error', onClientError);
    client.release(drop);
  }
}

/** Drains the outbox until a pass publishes nothing (used by tests and one-shot runs). */
export async function relayUntilEmpty(pool: Pool, publish: Publisher, opts: RelayOptions = {}, maxPasses = 100): Promise<RelayResult> {
  const total: RelayResult = { published: 0, failed: 0, dead: 0 };
  for (let i = 0; i < maxPasses; i++) {
    const r = await relayOnce(pool, publish, opts);
    total.published += r.published;
    total.failed += r.failed;
    total.dead += r.dead;
    if (r.published === 0) break; // failures are retried by the next scheduled pass, after their backoff
  }
  return total;
}
