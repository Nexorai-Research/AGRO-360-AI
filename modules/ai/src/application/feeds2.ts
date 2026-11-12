// Persistence for package C2 in schema `ai`: the daily credit score history (UC-258) and saved procurement scenarios (UC-378). Nothing here touches another module's tables.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';

const fail = (code: string, message: string): DomainError => new DomainError(code, message);

// ---- UC-258 score history ----------------------------------------------------------------------------------------------------------------------------------------
export interface ScoreRow {
  customerId: string;
  score: number;
  band: string;
  factors: unknown[];
  outstanding: number;
}
/** One snapshot per customer per day; a second write for the same day is ignored (append-only). Returns how many were new. */
export async function saveCreditSnapshots(tx: Tx, day: string, modelVersion: string, rows: readonly ScoreRow[]): Promise<number> {
  let n = 0;
  for (const r of rows) {
    const x = await tx.query(
      `INSERT INTO ai.credit_score_snapshot (tenant_id, customer_id, snapshot_on, score, band, factors, outstanding, model_version)
       VALUES (shared.current_tenant(), $1, $2::date, $3, $4, $5::jsonb, $6, $7) ON CONFLICT DO NOTHING RETURNING customer_id`,
      [r.customerId, day, r.score, r.band, JSON.stringify(r.factors), r.outstanding, modelVersion],
    );
    n += x.rows.length;
  }
  return n;
}
export interface ScorePoint {
  day: string;
  score: number;
  band: string;
  outstanding: number;
  factors: unknown[];
}
export interface ScoreHistory {
  customerId: string;
  points: ScorePoint[];
  /** Latest score less the oldest one in the window; null with fewer than two points. */
  change: number | null;
  trend: 'RISING' | 'FALLING' | 'STEADY' | 'NOT_ENOUGH_HISTORY';
}
export async function creditHistory(tx: Tx, customerId: string, days = 180): Promise<ScoreHistory> {
  if (!UUID_RE.test(customerId)) throw fail('NOT_FOUND', 'customer not found');
  const r = await tx.query<Record<string, any>>(
    `SELECT to_char(snapshot_on,'YYYY-MM-DD') AS day, score, band, outstanding::float8 AS outstanding, factors FROM ai.credit_score_snapshot
      WHERE customer_id = $1 AND snapshot_on >= (now() AT TIME ZONE 'Asia/Kolkata')::date - $2::int ORDER BY snapshot_on`,
    [customerId, Math.min(Math.max(Math.trunc(days), 1), 1100)],
  );
  const points: ScorePoint[] = r.rows.map((x) => ({ day: x.day, score: x.score, band: x.band, outstanding: x.outstanding, factors: x.factors }));
  const change = points.length >= 2 ? points[points.length - 1]!.score - points[0]!.score : null;
  return {
    customerId,
    points,
    change,
    trend: change === null ? 'NOT_ENOUGH_HISTORY' : change >= 5 ? 'RISING' : change <= -5 ? 'FALLING' : 'STEADY',
  };
}

// ---- UC-378 saved scenarios --------------------------------------------------------------------------------------------------------------------------------------
export interface SavedScenario {
  id: string;
  name: string;
  kind: 'PRODUCT' | 'BUDGET' | 'EXPANSION';
  inputs: Record<string, unknown>;
  fingerprint: string;
  result: Record<string, unknown>;
  createdAt: string;
}
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
const sview = (x: Record<string, any>): SavedScenario => ({
  id: x.id,
  name: x.name,
  kind: x.kind,
  inputs: x.inputs,
  fingerprint: x.fingerprint,
  result: x.result,
  createdAt: new Date(x.created_at).toISOString(),
});
const SCOLS = `id, name, kind, inputs, fingerprint, result, created_at`;
export async function saveScenario(
  tx: Tx,
  s: { name: unknown; kind: 'PRODUCT' | 'BUDGET' | 'EXPANSION'; inputs: Record<string, unknown>; fingerprint: string; result: Record<string, unknown> },
): Promise<SavedScenario> {
  if (typeof s.name !== 'string' || s.name.trim().length < 2 || s.name.trim().length > 80)
    throw new DomainError('VALIDATION_FAILED', 'name: 2 to 80 characters', { errors: [{ field: 'name', message: '2 to 80 characters' }] });
  const who = actor(tx);
  const count = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ai.scenario WHERE created_by = $1`, [who]);
  if (Number(count.rows[0]!.n) >= 100) throw fail('LIMIT_REACHED', 'you have 100 saved scenarios; delete some first');
  const r = await tx.query<Record<string, any>>(
    `INSERT INTO ai.scenario (tenant_id, id, name, kind, inputs, fingerprint, result, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::jsonb, $5, $6::jsonb, $7) RETURNING ${SCOLS}`,
    [uuidv7(), s.name.trim(), s.kind, JSON.stringify(s.inputs), s.fingerprint, JSON.stringify(s.result), who],
  );
  await writeAudit(tx, {
    action: 'ai.scenario.save',
    targetType: 'ai.scenario',
    targetId: r.rows[0]!.id,
    detail: { kind: s.kind, fingerprint: s.fingerprint },
  });
  return sview(r.rows[0]!);
}
/** The caller's own saved scenarios, newest first. Other people's are never listed. */
export async function listScenarios(tx: Tx, limit = 50): Promise<Omit<SavedScenario, 'result' | 'inputs'>[]> {
  const r = await tx.query<Record<string, any>>(
    `SELECT id, name, kind, fingerprint, created_at FROM ai.scenario WHERE created_by = $1 ORDER BY created_at DESC, id LIMIT $2`,
    [actor(tx), Math.min(Math.max(Math.trunc(limit), 1), 200)],
  );
  return r.rows.map((x) => ({ id: x.id, name: x.name, kind: x.kind, fingerprint: x.fingerprint, createdAt: new Date(x.created_at).toISOString() }));
}
export async function getScenario(tx: Tx, id: string): Promise<SavedScenario> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'scenario not found');
  const r = await tx.query<Record<string, any>>(`SELECT ${SCOLS} FROM ai.scenario WHERE id = $1 AND created_by = $2`, [id, actor(tx)]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'scenario not found'); // someone else's scenario looks the same as one that does not exist
  return sview(r.rows[0]);
}
export async function deleteScenario(tx: Tx, id: string): Promise<void> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'scenario not found');
  const r = await tx.query(`DELETE FROM ai.scenario WHERE id = $1 AND created_by = $2 RETURNING id`, [id, actor(tx)]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'scenario not found');
  await writeAudit(tx, { action: 'ai.scenario.delete', targetType: 'ai.scenario', targetId: id, detail: {} });
}
