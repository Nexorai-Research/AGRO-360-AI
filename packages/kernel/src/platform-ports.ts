import type { Tx } from './tenant.ts';
import { DomainError } from './errors.ts';
import { uuidv7 } from './ids.ts';

/**
 * Idempotency guard (INV-06). The key row lives in the same transaction as the business effects, so either both exist or neither.
 * A concurrent duplicate blocks on the unique index until the first transaction finishes, then sees the stored response.
 */
export async function idempotent<T>(tx: Tx, scope: string, key: string, requestHash: string, run: () => Promise<T>): Promise<{ replayed: boolean; result: T }> {
  const ins = await tx.query(
    `INSERT INTO shared.idempotency_record (tenant_id, scope, key, request_hash, status)
     VALUES (shared.current_tenant(), $1, $2, $3, 'IN_PROGRESS') ON CONFLICT DO NOTHING RETURNING key`,
    [scope, key, requestHash],
  );
  if (ins.rowCount === 0) {
    const ex = await tx.query<{ request_hash: string; status: string; response: unknown }>(
      `SELECT request_hash, status, response FROM shared.idempotency_record WHERE scope = $1 AND key = $2`,
      [scope, key],
    );
    const row = ex.rows[0];
    if (!row) throw new DomainError('IDEMPOTENCY_STATE_UNKNOWN', 'idempotency record vanished');
    if (row.request_hash !== requestHash) throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'same idempotency key used with a different request');
    if (row.status !== 'COMPLETED') throw new DomainError('IDEMPOTENCY_IN_PROGRESS', 'request with this key is still in progress');
    return { replayed: true, result: row.response as T };
  }
  const result = await run();
  await tx.query(`UPDATE shared.idempotency_record SET status = 'COMPLETED', response = $3::jsonb WHERE scope = $1 AND key = $2`, [
    scope,
    key,
    JSON.stringify(result),
  ]);
  return { replayed: false, result };
}

export interface OutboxEvent {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  aggregateVersion?: number;
  schemaVersion?: number;
  orderingKey?: string;
}

/** Outbox write in the business transaction; a relay publishes after commit (SAD §8.5). */
export async function writeOutbox(tx: Tx, e: OutboxEvent): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO shared.outbox_message
       (tenant_id, id, aggregate_type, aggregate_id, aggregate_version, event_type, schema_version, ordering_key, correlation_id, payload)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      id,
      e.aggregateType,
      e.aggregateId,
      e.aggregateVersion ?? 1,
      e.eventType,
      e.schemaVersion ?? 1,
      e.orderingKey ?? `${e.aggregateType}:${e.aggregateId}`,
      tx.ctx.correlationId,
      JSON.stringify(e.payload),
    ],
  );
  return id;
}

export interface AuditRecord {
  action: string;
  targetType: string;
  targetId?: string;
  outcome?: 'SUCCESS' | 'DENIED' | 'FAILED';
  detail?: Record<string, unknown>;
}

/** Append-only audit record for a consequential action (who, tenant, what, when, correlation id). */
export async function writeAudit(tx: Tx, a: AuditRecord): Promise<void> {
  await tx.query(
    `INSERT INTO shared.audit_event (tenant_id, id, actor_id, action, target_type, target_id, outcome, correlation_id, detail)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      uuidv7(),
      tx.ctx.actorId,
      a.action,
      a.targetType,
      a.targetId ?? null,
      a.outcome ?? 'SUCCESS',
      tx.ctx.correlationId,
      a.detail ? JSON.stringify(a.detail) : null,
    ],
  );
}
