import { UUID_RE, withPlatform } from '#kernel';
import type { PlatformContext, Pool } from '#kernel';
import { validationError } from '../domain/franchise.ts';
import type { FieldError } from '../domain/franchise.ts';

// UC-018 Platform Audit Log Viewer. Read-only: the table is append-only (trigger + no UPDATE/DELETE grant), and this function only SELECTs.

export interface AuditQuery {
  actor?: string;
  action?: string;
  franchiseId?: string;
  from?: string;
  to?: string;
  limit?: string;
  cursor?: string;
}
export interface AuditItem {
  id: string;
  at: string;
  actorId: string | null;
  actorScope: string;
  action: string;
  targetType: string;
  targetId: string | null;
  franchiseId: string | null;
  outcome: string;
  correlationId: string | null;
  detail: unknown;
}
export interface AuditPage {
  items: AuditItem[];
  next_cursor: string | null;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

export async function queryAudit(pool: Pool, ctx: PlatformContext, q: AuditQuery): Promise<AuditPage> {
  const errs: FieldError[] = [];
  const where: string[] = [];
  const params: unknown[] = [];
  const bind = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };
  if (q.actor !== undefined) {
    if (!UUID_RE.test(q.actor)) errs.push({ field: 'actor', message: 'must be a user id (uuid)' });
    else where.push(`a.actor_id = ${bind(q.actor)}`);
  }
  if (q.action !== undefined) {
    if (!/^[a-z][a-z0-9_.]{1,80}$/.test(q.action)) errs.push({ field: 'action', message: 'is not a valid action code' });
    else where.push(`a.action = ${bind(q.action)}`);
  }
  if (q.franchiseId !== undefined) {
    if (!UUID_RE.test(q.franchiseId)) errs.push({ field: 'franchiseId', message: 'must be a franchise id (uuid)' });
    else where.push(`a.tenant_id = ${bind(q.franchiseId)}`);
  }
  for (const [field, op] of [
    ['from', '>='],
    ['to', '<'],
  ] as const) {
    const v = q[field];
    if (v === undefined) continue;
    if (!ISO_RE.test(v) || Number.isNaN(Date.parse(v))) errs.push({ field, message: 'must be an ISO-8601 date or timestamp (with offset)' });
    else where.push(`a.at ${op} ${bind(v)}::timestamptz`);
  }
  let limit = 50;
  if (q.limit !== undefined) {
    const n = Number(q.limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) errs.push({ field: 'limit', message: 'must be an integer between 1 and 200' });
    else limit = n;
  }
  if (q.cursor !== undefined) {
    try {
      const c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as { at: string; id: string };
      if (typeof c.at !== 'string' || !UUID_RE.test(c.id)) throw new Error('bad cursor');
      where.push(`(a.at, a.id) < (${bind(c.at)}::timestamptz, ${bind(c.id)}::uuid)`);
    } catch {
      errs.push({ field: 'cursor', message: 'is not a valid cursor' });
    }
  }
  if (errs.length) throw validationError(errs);

  const rows = await withPlatform(pool, ctx, (tx) =>
    tx.query<{
      id: string;
      at_text: string;
      at: Date;
      actor_id: string | null;
      actor_scope: string;
      action: string;
      target_type: string;
      target_id: string | null;
      tenant_id: string | null;
      outcome: string;
      correlation_id: string | null;
      detail: unknown;
    }>(
      `SELECT a.id, a.at::text AS at_text, a.at, a.actor_id, a.actor_scope, a.action, a.target_type, a.target_id, a.tenant_id, a.outcome, a.correlation_id, a.detail
         FROM platform.audit_event a ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY a.at DESC, a.id DESC LIMIT ${bind(limit + 1)}`,
      params,
    ),
  );
  const page = rows.rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({
      id: r.id,
      at: r.at.toISOString(),
      actorId: r.actor_id,
      actorScope: r.actor_scope,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      franchiseId: r.tenant_id,
      outcome: r.outcome,
      correlationId: r.correlation_id,
      detail: r.detail,
    })),
    next_cursor: rows.rows.length > limit && last ? Buffer.from(JSON.stringify({ at: last.at_text, id: last.id })).toString('base64url') : null,
  };
}
