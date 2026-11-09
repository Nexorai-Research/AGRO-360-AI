import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { EXCEPTION_CODES, parseResolve } from '../domain/finance-b.ts';
import { assertId, audit, emit, nextNo, notFound } from './common.ts';

// UC-368 the financial exception queue (D2713 section 3): a difference between a sub-ledger and its control account, books that do not balance, a bank statement that does not agree. An item
// is raised once per cause (a partial unique index on the dedupe key), is worked by a person with a written resolution, and closes itself when the check passes again. Nothing is plugged.

export interface ExceptionView {
  id: string;
  exceptionNo: string;
  code: string;
  severity: string;
  title: string;
  detail: Record<string, unknown>;
  status: string;
  raisedAt: string;
  acknowledgedBy: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolution: string | null;
}
const COLS = `id, exception_no, code, severity, title, detail, status, raised_at, acknowledged_by, resolved_by, resolved_at, resolution`;
const view = (r: Record<string, unknown>): ExceptionView => ({
  id: r.id as string,
  exceptionNo: r.exception_no as string,
  code: r.code as string,
  severity: r.severity as string,
  title: r.title as string,
  detail: (r.detail as Record<string, unknown>) ?? {},
  status: r.status as string,
  raisedAt: new Date(r.raised_at as string).toISOString(),
  acknowledgedBy: (r.acknowledged_by as string | null) ?? null,
  resolvedBy: (r.resolved_by as string | null) ?? null,
  resolvedAt: r.resolved_at ? new Date(r.resolved_at as string).toISOString() : null,
  resolution: (r.resolution as string | null) ?? null,
});

/** Raises an item unless one for the same cause is still open. Returns true when a new item was made. */
export async function raiseException(tx: Tx, p: { code: string; dedupeKey: string; detail: Record<string, unknown>; title?: string }): Promise<boolean> {
  const spec = EXCEPTION_CODES[p.code];
  if (!spec) throw new DomainError('VALIDATION_FAILED', `unknown exception code ${p.code}`);
  const exists = await tx.query(`SELECT 1 FROM finance.exception_item WHERE dedupe_key = $1 AND status <> 'RESOLVED'`, [p.dedupeKey]);
  if (exists.rowCount) {
    await tx.query(`UPDATE finance.exception_item SET detail = $2::jsonb WHERE dedupe_key = $1 AND status <> 'RESOLVED'`, [
      p.dedupeKey,
      JSON.stringify(p.detail),
    ]);
    return false;
  }
  const id = uuidv7();
  const no = await nextNo(tx, 'EXCEPTION', 'XC');
  await tx.query(
    `INSERT INTO finance.exception_item (tenant_id, id, exception_no, code, severity, title, detail, dedupe_key) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [id, no, p.code, spec.severity, p.title ?? spec.title, JSON.stringify(p.detail), p.dedupeKey],
  );
  await audit(tx, 'finance.exception.raise', 'finance.exception_item', id, { code: p.code, exceptionNo: no });
  await emit(tx, 'finance.exception_item', id, 'ExceptionRaised', { exceptionId: id, code: p.code, severity: spec.severity });
  return true;
}
/** The check that raised an item passes now: close it with a note that the system wrote. */
export async function clearException(tx: Tx, dedupeKey: string): Promise<number> {
  const r = await tx.query(
    `UPDATE finance.exception_item SET status = 'RESOLVED', resolved_at = now(), resolution = 'The check agrees again; closed by the system.' WHERE dedupe_key = $1 AND status <> 'RESOLVED' RETURNING id`,
    [dedupeKey],
  );
  return r.rowCount ?? 0;
}
export async function listExceptions(tx: Tx, f: { status?: string; code?: string } = {}): Promise<ExceptionView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.status) {
    p.push(f.status);
    where.push(`status = $${p.length}`);
  }
  if (f.code) {
    p.push(f.code);
    where.push(`code = $${p.length}`);
  }
  const r = await tx.query(
    `SELECT ${COLS} FROM finance.exception_item ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY (status = 'RESOLVED'), severity, raised_at DESC LIMIT 300`,
    p,
  );
  return r.rows.map(view);
}
export async function acknowledgeException(tx: Tx, id: string): Promise<ExceptionView> {
  assertId(id, 'exception');
  const r = await tx.query(
    `UPDATE finance.exception_item SET status = 'ACKNOWLEDGED', acknowledged_by = $2 WHERE id = $1 AND status = 'OPEN' RETURNING ${COLS}`,
    [id, tx.ctx.actorId],
  );
  if (!r.rows[0]) {
    if (!(await tx.query(`SELECT 1 FROM finance.exception_item WHERE id = $1`, [id])).rowCount) throw notFound('exception');
    throw new DomainError('INVALID_TRANSITION', 'only an open item can be acknowledged');
  }
  await audit(tx, 'finance.exception.acknowledge', 'finance.exception_item', id);
  return view(r.rows[0]);
}
export async function resolveException(tx: Tx, id: string, body: unknown): Promise<ExceptionView> {
  assertId(id, 'exception');
  const { resolution } = parseResolve(body);
  const r = await tx.query(
    `UPDATE finance.exception_item SET status = 'RESOLVED', resolved_by = $2, resolved_at = now(), resolution = $3 WHERE id = $1 AND status <> 'RESOLVED' RETURNING ${COLS}`,
    [id, tx.ctx.actorId, resolution],
  );
  if (!r.rows[0]) {
    if (!(await tx.query(`SELECT 1 FROM finance.exception_item WHERE id = $1`, [id])).rowCount) throw notFound('exception');
    throw new DomainError('INVALID_TRANSITION', 'this item is already resolved');
  }
  await audit(tx, 'finance.exception.resolve', 'finance.exception_item', id, { resolution });
  return view(r.rows[0]);
}
