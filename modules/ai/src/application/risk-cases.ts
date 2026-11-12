// Investigation cases, part 2 (UC-389 evidence and assignment, UC-385 owner, due date and trend). Builds on the risk register in governance.ts.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { asViewer, getRisk } from './governance.ts';
import type { RiskSignal, Viewer } from './governance.ts';

const fail = (code: string, message: string): DomainError => new DomainError(code, message);
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
const isClosed = (s: { status: string }): boolean => s.status === 'RESOLVED' || s.status === 'DISMISSED';

export const EVIDENCE_KINDS = ['INVOICE', 'PURCHASE_BILL', 'STOCK_MOVEMENT', 'RECEIPT', 'CUSTOMER', 'PRODUCT', 'DOCUMENT', 'OTHER'] as const;
export interface RiskEvidence {
  id: string;
  kind: string;
  ref: string;
  note: string | null;
  actorId: string;
  createdAt: string;
}
/** A pointer to the record that proves or explains the finding (an invoice number, a movement id, ...). Only the pointer is stored; append-only. */
export async function addRiskEvidence(
  tx: Tx,
  rid: string,
  body: { kind?: unknown; ref?: unknown; note?: unknown },
  scope?: readonly string[] | Viewer,
): Promise<RiskEvidence> {
  if (typeof body.kind !== 'string' || !(EVIDENCE_KINDS as readonly string[]).includes(body.kind))
    throw fail('VALIDATION_FAILED', `kind: one of ${EVIDENCE_KINDS.join(', ')}`);
  if (typeof body.ref !== 'string' || body.ref.trim().length < 1 || body.ref.length > 200) throw fail('VALIDATION_FAILED', 'ref: 1 to 200 characters');
  if (body.note != null && (typeof body.note !== 'string' || body.note.length > 500)) throw fail('VALIDATION_FAILED', 'note: up to 500 characters');
  const s = await getRisk(tx, rid, scope);
  if (isClosed(s)) throw fail('INVALID_TRANSITION', `the case is ${s.status}; no more evidence`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.risk_evidence (tenant_id, id, signal_id, kind, ref, note, actor_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [id, rid, body.kind, body.ref.trim(), body.note ?? null, actor(tx)],
  );
  await writeAudit(tx, { action: 'ai.risk.evidence', targetType: 'ai.risk_signal', targetId: rid, detail: { kind: body.kind } });
  return {
    id,
    kind: body.kind,
    ref: body.ref.trim(),
    note: (body.note as string | null | undefined) ?? null,
    actorId: actor(tx),
    createdAt: new Date().toISOString(),
  };
}
export async function listRiskEvidence(tx: Tx, rid: string, scope?: readonly string[] | Viewer): Promise<RiskEvidence[]> {
  await getRisk(tx, rid, scope);
  const r = await tx.query<Record<string, any>>(
    `SELECT id, kind, ref, note, actor_id, created_at FROM ai.risk_evidence WHERE signal_id = $1 ORDER BY created_at, id`,
    [rid],
  );
  return r.rows.map((x) => ({ id: x.id, kind: x.kind, ref: x.ref, note: x.note, actorId: x.actor_id, createdAt: new Date(x.created_at).toISOString() }));
}

/** Hands a case to a named active person of this franchise and/or sets its due date. Both are audited. A closed case cannot be reassigned. */
export async function assignRisk(
  tx: Tx,
  rid: string,
  body: { assignee?: unknown; dueDate?: unknown },
  scope?: readonly string[] | Viewer,
): Promise<RiskSignal> {
  if (body.assignee === undefined && body.dueDate === undefined) throw fail('VALIDATION_FAILED', 'give an assignee, a due date or both');
  if (body.assignee != null && (typeof body.assignee !== 'string' || !UUID_RE.test(body.assignee)))
    throw fail('VALIDATION_FAILED', 'assignee: must be a user id');
  if (body.dueDate != null && (typeof body.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) || Number.isNaN(Date.parse(body.dueDate))))
    throw fail('VALIDATION_FAILED', 'dueDate: must be a date (YYYY-MM-DD)');
  const s = await getRisk(tx, rid, scope);
  if (isClosed(s)) throw fail('INVALID_TRANSITION', `the case is ${s.status}`);
  if (typeof body.assignee === 'string') {
    const u = await tx.query(`SELECT 1 FROM identity.user_account WHERE id = $1 AND status = 'ACTIVE'`, [body.assignee]);
    if (!u.rows[0]) throw fail('VALIDATION_FAILED', 'assignee: is not an active user of this franchise');
  }
  const sets: string[] = [];
  const vals: unknown[] = [rid];
  if (body.assignee !== undefined) {
    vals.push(body.assignee);
    sets.push(`assignee = $${vals.length}::uuid`);
  }
  if (body.dueDate !== undefined) {
    vals.push(body.dueDate);
    sets.push(`due_date = $${vals.length}::date`);
  }
  await tx.query(`UPDATE ai.risk_signal SET ${sets.join(', ')}, updated_at = now(), version = version + 1 WHERE id = $1`, vals);
  await writeAudit(tx, {
    action: 'ai.risk.assign',
    targetType: 'ai.risk_signal',
    targetId: rid,
    detail: { assignee: body.assignee ?? null, dueDate: body.dueDate ?? null },
  });
  const { notes: _n, ...signal } = await getRisk(tx, rid, scope);
  return signal;
}
/** Open cases past their due date, most overdue first: the reminder list. */
export async function overdueRisks(
  tx: Tx,
  who?: readonly string[] | Viewer,
): Promise<
  {
    id: string;
    title: string;
    severity: string;
    assignee: string | null;
    dueDate: string;
    daysLate: number;
    branchId: string | null;
    needsPermission: string | null;
  }[]
> {
  const v = asViewer(who);
  const r = await tx.query<Record<string, any>>(
    `SELECT id, title, severity, assignee, branch_id, needs_permission, to_char(due_date,'YYYY-MM-DD') AS due, ((now() AT TIME ZONE 'Asia/Kolkata')::date - due_date) AS late FROM ai.risk_signal
      WHERE status IN ('OPEN','ACKNOWLEDGED') AND due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date AND ($1::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($1::uuid[]))
        AND ($2::text[] IS NULL OR needs_permission IS NULL OR needs_permission = ANY($2::text[]))
      ORDER BY due_date, id LIMIT 200`,
    [v.scope && v.scope.length ? v.scope : null, v.perms ? [...v.perms] : null],
  );
  return r.rows.map((x) => ({
    id: x.id,
    title: x.title,
    severity: x.severity,
    assignee: x.assignee,
    dueDate: x.due,
    daysLate: Number(x.late),
    branchId: x.branch_id,
    needsPermission: x.needs_permission,
  }));
}
/** New and closed cases per day for the last N days: the trend. */
export async function riskTrend(tx: Tx, days = 30, scope?: readonly string[] | Viewer): Promise<{ day: string; raised: number; closed: number }[]> {
  const n = Math.min(Math.max(days, 1), 365);
  const r = await tx.query<{ day: string; raised: string; closed: string }>(
    `WITH d AS (SELECT (((now() AT TIME ZONE 'Asia/Kolkata')::date) - g)::date AS day FROM generate_series(0, $1::int - 1) g)
     SELECT to_char(d.day,'YYYY-MM-DD') AS day,
            (SELECT count(*) FROM ai.risk_signal s WHERE (s.created_at AT TIME ZONE 'Asia/Kolkata')::date = d.day AND ($2::uuid[] IS NULL OR s.branch_id IS NULL OR s.branch_id = ANY($2::uuid[])))::text AS raised,
            (SELECT count(*) FROM ai.risk_signal s WHERE s.status IN ('RESOLVED','DISMISSED') AND (s.updated_at AT TIME ZONE 'Asia/Kolkata')::date = d.day AND ($2::uuid[] IS NULL OR s.branch_id IS NULL OR s.branch_id = ANY($2::uuid[])))::text AS closed
       FROM d ORDER BY d.day`,
    [n, asViewer(scope).scope?.length ? asViewer(scope).scope : null],
  );
  return r.rows.map((x) => ({ day: x.day, raised: Number(x.raised), closed: Number(x.closed) }));
}
