import { DomainError, uuidv7 } from '#kernel';
import type { OutboxEvent, PlatformTx, Tx } from '#kernel';

/** Anything that can run a query: a platform transaction, or a tenant transaction (RLS then confines the result to that tenant). */
export type Db = Pick<Tx, 'query'>;

// ---- Platform idempotency (INV-06) --------------------------------------------------------------------------------------------------------------
// Same semantics as the kernel guard, but keyed by the acting platform user: platform commands (e.g. create franchise) have no tenant yet.

export async function platformIdempotent<T>(
  tx: PlatformTx,
  scope: string,
  key: string,
  requestHash: string,
  run: () => Promise<T>,
): Promise<{ replayed: boolean; result: T }> {
  const actor = tx.ctx.actorId;
  const ins = await tx.query(
    `INSERT INTO platform.idempotency_record (actor_id, scope, key, request_hash, status)
     VALUES ($1, $2, $3, $4, 'IN_PROGRESS') ON CONFLICT DO NOTHING RETURNING key`,
    [actor, scope, key, requestHash],
  );
  if (ins.rowCount === 0) {
    // A concurrent duplicate blocks on the unique index until the first transaction commits, then reads its stored response.
    const ex = await tx.query<{ request_hash: string; status: string; response: unknown }>(
      `SELECT request_hash, status, response FROM platform.idempotency_record WHERE actor_id = $1 AND scope = $2 AND key = $3`,
      [actor, scope, key],
    );
    const row = ex.rows[0];
    if (!row) throw new DomainError('IDEMPOTENCY_STATE_UNKNOWN', 'idempotency record vanished');
    if (row.request_hash !== requestHash) throw new DomainError('IDEMPOTENCY_KEY_REUSED', 'same idempotency key used with a different request');
    if (row.status !== 'COMPLETED') throw new DomainError('IDEMPOTENCY_IN_PROGRESS', 'request with this key is still in progress');
    return { replayed: true, result: row.response as T };
  }
  const result = await run();
  await tx.query(`UPDATE platform.idempotency_record SET status = 'COMPLETED', response = $4::jsonb WHERE actor_id = $1 AND scope = $2 AND key = $3`, [
    actor,
    scope,
    key,
    JSON.stringify(result),
  ]);
  return { replayed: false, result };
}

// ---- Platform audit (UC-018) --------------------------------------------------------------------------------------------------------------------

export interface PlatformAuditRecord {
  action: string;
  /** Target franchise, when the action concerns one. */
  tenantId?: string | null;
  targetType: string;
  targetId?: string | null;
  outcome?: 'SUCCESS' | 'DENIED' | 'FAILED';
  /** Safe evidence only: ids, status changes, hashes of PII. NEVER secrets, tokens, passwords or raw PII. */
  detail?: Record<string, unknown>;
}

/** Appends an audit row IN THE SAME TRANSACTION as the action: if this insert fails the action rolls back (fail-closed, UC-018 §3). */
export async function writePlatformAudit(tx: PlatformTx, a: PlatformAuditRecord): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO platform.audit_event (id, tenant_id, actor_id, action, target_type, target_id, outcome, correlation_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      id,
      a.tenantId ?? null,
      tx.ctx.actorId,
      a.action,
      a.targetType,
      a.targetId ?? null,
      a.outcome ?? 'SUCCESS',
      tx.ctx.correlationId,
      a.detail ? JSON.stringify(a.detail) : null,
    ],
  );
  return id;
}

// ---- Tenant events emitted by the platform ------------------------------------------------------------------------------------------------------

/**
 * Writes a tenant-addressed event (FranchiseCreated, EntitlementChanged, ...) to the outbox. The outbox RLS policy pins tenant_id to `app.tenant_id`, so the
 * tenant context is set ONLY for this insert and cleared immediately: the platform role can emit events for the franchise it is acting on, nothing more.
 * Payloads carry ids and statuses, never personal data (D2709).
 */
export async function emitTenantEvent(tx: PlatformTx, tenantId: string, e: OutboxEvent): Promise<string> {
  const id = uuidv7();
  await tx.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  await tx.query(
    `INSERT INTO shared.outbox_message
       (tenant_id, id, aggregate_type, aggregate_id, aggregate_version, event_type, schema_version, ordering_key, correlation_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
    [
      tenantId,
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
  // Cleared on success only: after a failed statement the transaction is aborted and rolls back, and the setting is transaction-local anyway.
  await tx.query("SELECT set_config('app.tenant_id', '', true)");
  return id;
}
