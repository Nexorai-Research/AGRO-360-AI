// Retention and deletion (UC-405) and the idempotency-key screens (UC-397).
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { CLASSES, CLASS_TITLES, DEFAULT_DAYS, FLOOR_DAYS, blockedBecause, isClass } from '../domain/retention.ts';
import type { DataClass } from '../domain/retention.ts';
import { assertId, bad, int, iso, notFound, obj, optText, text } from './common.ts';

export interface PolicyView {
  dataClass: DataClass;
  title: string;
  retainDays: number;
  defaultDays: number;
  floorDays: number;
  legalHold: boolean;
  isDefault: boolean;
}
export async function listPolicies(tx: Tx): Promise<PolicyView[]> {
  const rows = new Map(
    (await tx.query<{ data_class: DataClass; retain_days: number; legal_hold: boolean }>(`SELECT * FROM integration.retention_policy`)).rows.map((r) => [
      r.data_class,
      r,
    ]),
  );
  return CLASSES.map((c) => {
    const r = rows.get(c);
    return {
      dataClass: c,
      title: CLASS_TITLES[c],
      retainDays: r?.retain_days ?? DEFAULT_DAYS[c],
      defaultDays: DEFAULT_DAYS[c],
      floorDays: FLOOR_DAYS[c],
      legalHold: r?.legal_hold ?? false,
      isDefault: !r,
    };
  });
}
export async function setPolicy(tx: Tx, dataClass: string, body: unknown): Promise<PolicyView[]> {
  if (!isClass(dataClass)) throw new DomainError('NOT_FOUND', 'data class not found');
  const b = obj(body);
  const cur = (await listPolicies(tx)).find((p) => p.dataClass === dataClass)!;
  const days = b.retainDays === undefined ? cur.retainDays : int(b.retainDays, 'retainDays', FLOOR_DAYS[dataClass], 3650);
  const hold = b.legalHold === undefined ? cur.legalHold : b.legalHold;
  if (typeof hold !== 'boolean') throw bad('legalHold', 'must be true or false');
  await tx.query(
    `INSERT INTO integration.retention_policy (tenant_id, data_class, retain_days, legal_hold, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)
     ON CONFLICT (tenant_id, data_class) DO UPDATE SET retain_days = $2, legal_hold = $3, updated_by = $4, updated_at = now()`,
    [dataClass, days, hold, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.retention.set', targetType: 'retention_policy', detail: { dataClass, retainDays: days, legalHold: hold } });
  return listPolicies(tx);
}

/** Deletes what is past its period, class by class, skipping a class under legal hold. Only operational records: never ledgers, invoices or audit. Idempotent. */
export async function purgeExpired(tx: Tx, onBackupFiles?: (locations: string[]) => Promise<void>): Promise<Record<string, number>> {
  const policies = await listPolicies(tx);
  const out: Record<string, number> = {};
  // per-minute rate counters are only ever needed for the current minute; a day is generous
  await tx.query(`DELETE FROM integration.rate_window WHERE bucket < now() - interval '1 day'`);
  for (const p of policies) {
    if (p.legalHold) {
      out[p.dataClass] = 0;
      continue;
    }
    const cut = `now() - make_interval(days => ${Math.trunc(p.retainDays)})`;
    let sql: string;
    switch (p.dataClass) {
      case 'JOB_RUN':
        sql = `DELETE FROM integration.job_run WHERE status <> 'RUNNING' AND started_at < ${cut}`;
        break;
      case 'WEBHOOK_DELIVERY':
        sql = `DELETE FROM integration.webhook_delivery WHERE status IN ('DELIVERED','DEAD') AND coalesce(last_attempt_at, created_at) < ${cut}`;
        break;
      case 'IDEMPOTENCY':
        sql = `DELETE FROM shared.idempotency_record WHERE status = 'COMPLETED' AND created_at < ${cut}`;
        break;
      case 'SERVICE_SAMPLE':
        sql = `DELETE FROM integration.service_sample WHERE at < ${cut}`;
        break;
      case 'INTEGRITY_RUN':
        // a run is kept while any finding still points at it; findings are not deleted by a schedule
        sql = `DELETE FROM integration.integrity_run r WHERE r.started_at < ${cut} AND NOT EXISTS (SELECT 1 FROM integration.integrity_finding f WHERE f.tenant_id = r.tenant_id AND f.run_id = r.id)`;
        break;
      case 'API_USAGE':
        sql = `DELETE FROM integration.api_usage WHERE bucket < ${cut}`;
        break;
      case 'BACKUP_JOB': {
        // the file goes first (through the store), then the records; a backup that a DR exercise or a verification points at keeps its record
        const old = await tx.query<{ id: string; location: string | null }>(
          `SELECT b.id, b.location FROM integration.backup_job b WHERE b.status IN ('COMPLETED','FAILED') AND b.started_at < ${cut}
              AND NOT EXISTS (SELECT 1 FROM integration.restore_verification v WHERE v.backup_id = b.id) AND NOT EXISTS (SELECT 1 FROM integration.dr_exercise e WHERE e.backup_id = b.id)`,
        );
        if (onBackupFiles) await onBackupFiles(old.rows.map((r) => r.location).filter((x): x is string => !!x));
        out[p.dataClass] = (await tx.query(`DELETE FROM integration.backup_job WHERE id = ANY($1::uuid[])`, [old.rows.map((r) => r.id)])).rowCount ?? 0;
        continue;
      }
    }
    out[p.dataClass] = (await tx.query(sql)).rowCount ?? 0;
  }
  return out;
}

// ---- deletion requests -----------------------------------------------------------------------------------------------------------------------------------------
export interface DeletionView {
  id: string;
  subjectType: string;
  subjectId: string;
  reason: string;
  status: string;
  blockedBy: string | null;
  requestedBy: string;
  requestedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  executedAt: string | null;
  result: unknown;
}
const DCOLS = `id, subject_type, subject_id, reason, status, blocked_by, requested_by, requested_at, decided_by, decided_at, decision_note, executed_at, result`;
const dv = (r: Record<string, unknown>): DeletionView => ({
  id: r.id as string,
  subjectType: r.subject_type as string,
  subjectId: r.subject_id as string,
  reason: r.reason as string,
  status: r.status as string,
  blockedBy: (r.blocked_by as string | null) ?? null,
  requestedBy: r.requested_by as string,
  requestedAt: iso(r.requested_at),
  decidedBy: (r.decided_by as string | null) ?? null,
  decidedAt: iso(r.decided_at),
  decisionNote: (r.decision_note as string | null) ?? null,
  executedAt: iso(r.executed_at),
  result: r.result ?? null,
});

/** `exists` is the owning module's own lookup (M08), passed in by the API layer: this module reads no other module's tables. */
export async function requestDeletion(tx: Tx, body: unknown, exists: (tx: Tx, subjectId: string) => Promise<boolean>): Promise<DeletionView> {
  const b = obj(body);
  if (b.subjectType !== 'CUSTOMER') throw bad('subjectType', 'only CUSTOMER is supported');
  assertId(b.subjectId, 'customer');
  const reason = text(b.reason, 'reason', 5, 500);
  if (!(await exists(tx, b.subjectId as string))) throw notFound('customer');
  const r = await tx.query(
    `INSERT INTO integration.deletion_request (tenant_id, id, subject_type, subject_id, reason, requested_by) VALUES (shared.current_tenant(), gen_random_uuid(), 'CUSTOMER', $1, $2, $3)
     ON CONFLICT DO NOTHING RETURNING ${DCOLS}`,
    [b.subjectId, reason, tx.ctx.actorId],
  );
  if (!r.rows[0]) throw new DomainError('DUPLICATE', 'there is already an open deletion request for this customer');
  await writeAudit(tx, {
    action: 'integration.deletion.request',
    targetType: 'deletion_request',
    targetId: r.rows[0].id as string,
    detail: { subjectId: b.subjectId },
  });
  return dv(r.rows[0]);
}
export async function listDeletions(tx: Tx, status?: string): Promise<DeletionView[]> {
  return (
    await tx.query(`SELECT ${DCOLS} FROM integration.deletion_request WHERE ($1::text IS NULL OR status = $1) ORDER BY requested_at DESC, id DESC LIMIT 100`, [
      status ?? null,
    ])
  ).rows.map(dv);
}
/** A second person decides. Approving does not delete anything by itself; execution is a separate step so a mistake can still be stopped. */
export async function decideDeletion(tx: Tx, id: string, approve: boolean, body: unknown): Promise<DeletionView> {
  assertId(id, 'deletion request');
  const note = optText(obj(body).note, 'note', 500);
  const cur = (
    await tx.query<{ status: string; requested_by: string }>(`SELECT status, requested_by FROM integration.deletion_request WHERE id = $1 FOR UPDATE`, [id])
  ).rows[0];
  if (!cur) throw notFound('deletion request');
  if (cur.status !== 'REQUESTED') throw new DomainError('INVALID_TRANSITION', `a request that is ${cur.status.toLowerCase()} cannot be decided`);
  if (cur.requested_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a different person must decide a deletion request');
  const r = await tx.query(
    `UPDATE integration.deletion_request SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1 RETURNING ${DCOLS}`,
    [id, approve ? 'APPROVED' : 'REJECTED', tx.ctx.actorId, note],
  );
  await writeAudit(tx, { action: `integration.deletion.${approve ? 'approve' : 'reject'}`, targetType: 'deletion_request', targetId: id });
  return dv(r.rows[0]!);
}
export interface DeletionDeps {
  /** What the customer still owes, in rupees as a decimal string (M09 through the API layer). */
  outstanding(tx: Tx, subjectId: string): Promise<string>;
  /** The owning module's own anonymisation (M08). It writes its own audit and refuses what it must refuse. */
  anonymise(tx: Tx, subjectId: string, note: string): Promise<unknown>;
}
/** Runs an approved request. A legal hold on the franchise's records or money still owed blocks it (BLOCKED, with the reason) instead of failing silently. */
export async function executeDeletion(tx: Tx, id: string, deps: DeletionDeps): Promise<DeletionView> {
  assertId(id, 'deletion request');
  const cur = (
    await tx.query<{ status: string; subject_id: string; reason: string }>(
      `SELECT status, subject_id, reason FROM integration.deletion_request WHERE id = $1 FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!cur) throw notFound('deletion request');
  if (cur.status !== 'APPROVED' && cur.status !== 'BLOCKED') throw new DomainError('INVALID_TRANSITION', 'only an approved request can be executed');
  const hold = (await tx.query(`SELECT 1 FROM integration.retention_policy WHERE legal_hold`)).rowCount! > 0;
  const owed = await deps.outstanding(tx, cur.subject_id);
  const block = blockedBecause({ legalHold: hold, outstandingPaise: BigInt(Math.round(Number(owed) * 100)) });
  if (block) {
    const r = await tx.query(`UPDATE integration.deletion_request SET status = 'BLOCKED', blocked_by = $2 WHERE id = $1 RETURNING ${DCOLS}`, [id, block]);
    await writeAudit(tx, {
      action: 'integration.deletion.blocked',
      targetType: 'deletion_request',
      targetId: id,
      outcome: 'DENIED',
      detail: { blockedBy: block },
    });
    return dv(r.rows[0]!);
  }
  const result = await deps.anonymise(tx, cur.subject_id, `deletion request ${id}: ${cur.reason}`);
  const r = await tx.query(
    `UPDATE integration.deletion_request SET status = 'EXECUTED', blocked_by = NULL, executed_at = now(), result = $2::jsonb WHERE id = $1 RETURNING ${DCOLS}`,
    [id, JSON.stringify(result ?? null)],
  );
  await writeAudit(tx, { action: 'integration.deletion.execute', targetType: 'deletion_request', targetId: id, detail: { subjectId: cur.subject_id } });
  return dv(r.rows[0]!);
}

// ---- idempotency keys (UC-397) ---------------------------------------------------------------------------------------------------------------------------------
export interface IdempotencyStats {
  total: number;
  completed: number;
  inProgress: number;
  oldestHours: number | null;
  byScope: { scope: string; count: number }[];
  retentionDays: number;
}
export async function idempotencyStats(tx: Tx): Promise<IdempotencyStats> {
  const t = (
    await tx.query<{ total: string; completed: string; inprog: string; oldest: string | null }>(
      `SELECT count(*) AS total, count(*) FILTER (WHERE status = 'COMPLETED') AS completed, count(*) FILTER (WHERE status = 'IN_PROGRESS') AS inprog,
              (extract(epoch FROM now() - min(created_at)) / 3600)::text AS oldest FROM shared.idempotency_record`,
    )
  ).rows[0]!;
  const scopes = (
    await tx.query<{ scope: string; n: string }>(
      `SELECT scope, count(*) AS n FROM shared.idempotency_record GROUP BY scope ORDER BY count(*) DESC, scope LIMIT 50`,
    )
  ).rows;
  const pol = (await listPolicies(tx)).find((p) => p.dataClass === 'IDEMPOTENCY')!;
  return {
    total: Number(t.total),
    completed: Number(t.completed),
    inProgress: Number(t.inprog),
    oldestHours: t.oldest === null ? null : Math.round(Number(t.oldest) * 10) / 10,
    byScope: scopes.map((s) => ({ scope: s.scope, count: Number(s.n) })),
    retentionDays: pol.retainDays,
  };
}
export async function listIdempotency(tx: Tx, f: { scope?: string; status?: string; limit?: number }) {
  if (f.status && !['IN_PROGRESS', 'COMPLETED'].includes(f.status)) throw bad('status', 'must be IN_PROGRESS or COMPLETED');
  const r = await tx.query(
    `SELECT scope, key, status, created_at FROM shared.idempotency_record WHERE ($1::text IS NULL OR scope = $1) AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC LIMIT $3`,
    [f.scope ?? null, f.status ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map((x) => ({ scope: x.scope as string, key: x.key as string, status: x.status as string, createdAt: iso(x.created_at) }));
}
