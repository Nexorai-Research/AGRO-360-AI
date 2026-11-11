import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { LIMIT_KEYS } from '../domain/entitlements.ts';
import { getLimit } from './entitlement-check.ts';

// UC-423 metering + UC-012 LimitGuard. Called by business modules inside THEIR unit of work (tenant transaction), so the check and the effect commit together.

const PERIODIC = (LIMIT_KEYS as readonly string[]).filter((k) => k.endsWith('_per_month'));

export interface UsageResult {
  /** True when this event key had already been recorded (a retry): nothing was added. */
  replayed: boolean;
  used: number;
  /** null = unlimited. */
  limit: number | null;
}

/**
 * Atomically records `quantity` units of a monthly metric (UTC calendar month, proposed M01-OD-07/20) and enforces the plan limit:
 *  - idempotent on (tenant, metric, eventKey): a retry never double counts;
 *  - the counter row is locked, so parallel requests cannot overshoot the limit;
 *  - over the limit => PLAN_LIMIT_REACHED (HTTP 402) and NOTHING is recorded. No grace buffer exists unless a policy defines one.
 * Corrections are negative-quantity events with their own key (the counter never goes below 0).
 */
export async function recordUsage(tx: Tx, p: { metric: string; quantity: number; eventKey: string }): Promise<UsageResult> {
  if (!PERIODIC.includes(p.metric)) throw new DomainError('VALIDATION_FAILED', `${p.metric} is not a monthly metered metric`);
  if (!Number.isSafeInteger(p.quantity) || p.quantity === 0) throw new DomainError('VALIDATION_FAILED', 'quantity must be a non-zero integer');
  if (p.eventKey.length < 8 || p.eventKey.length > 128) throw new DomainError('VALIDATION_FAILED', 'eventKey must be 8-128 characters');
  const tenantId = tx.ctx.tenantId;
  const period = (await tx.query<{ p: string }>(`SELECT (date_trunc('month', now() AT TIME ZONE 'UTC'))::date::text AS p`)).rows[0]!.p;
  await tx.query(`INSERT INTO platform.usage_counter (tenant_id, metric, period) VALUES (shared.current_tenant(), $1, $2::date) ON CONFLICT DO NOTHING`, [
    p.metric,
    period,
  ]);
  const row = await tx.query<{ quantity: string }>(
    `SELECT quantity FROM platform.usage_counter WHERE tenant_id = shared.current_tenant() AND metric = $1 AND period = $2::date FOR UPDATE`,
    [p.metric, period],
  );
  const limit = await getLimit(tx, tenantId, p.metric);
  const seen = await tx.query(`SELECT 1 FROM platform.usage_event WHERE tenant_id = shared.current_tenant() AND metric = $1 AND event_key = $2`, [
    p.metric,
    p.eventKey,
  ]);
  const used = Number(row.rows[0]!.quantity);
  if (seen.rowCount) return { replayed: true, used, limit };
  const next = used + p.quantity;
  if (limit !== null && p.quantity > 0 && next > limit) {
    throw new DomainError('PLAN_LIMIT_REACHED', `plan limit for ${p.metric} reached`, { metric: p.metric, limit, used });
  }
  if (next < 0) throw new DomainError('VALIDATION_FAILED', 'a correction cannot take the counter below zero');
  await tx.query(
    `INSERT INTO platform.usage_event (tenant_id, id, metric, period, quantity, event_key) VALUES (shared.current_tenant(), $1, $2, $3::date, $4, $5)`,
    [uuidv7(), p.metric, period, p.quantity, p.eventKey],
  );
  await tx.query(`UPDATE platform.usage_counter SET quantity = $3 WHERE tenant_id = shared.current_tenant() AND metric = $1 AND period = $2::date`, [
    p.metric,
    period,
    next,
  ]);
  return { replayed: false, used: next, limit };
}

/**
 * LimitGuard for resource-count limits owned by other modules (branches, users, devices, SKUs). The caller passes the number it currently counts
 * (what counts - inactive, archived, cancelled - is open decision M01-OD-07, so M01 does not guess) and must hold its own lock on the counted
 * resource in the same transaction so parallel creates cannot both pass. Going over after a downgrade never deletes data; it only blocks NEW creation.
 */
export async function assertWithinLimit(tx: Tx, limitKey: string, currentCount: number, adding = 1): Promise<void> {
  if (!(LIMIT_KEYS as readonly string[]).includes(limitKey)) throw new DomainError('VALIDATION_FAILED', `unknown limit ${limitKey}`);
  if (!Number.isSafeInteger(currentCount) || currentCount < 0 || !Number.isSafeInteger(adding) || adding < 1)
    throw new DomainError('VALIDATION_FAILED', 'invalid count');
  const limit = await getLimit(tx, tx.ctx.tenantId, limitKey);
  if (limit !== null && currentCount + adding > limit)
    throw new DomainError('PLAN_LIMIT_REACHED', `plan limit for ${limitKey} reached`, { metric: limitKey, limit, used: currentCount });
}

/**
 * UC-006: stores the franchise's own health figures so the platform operator can read them without access to tenant tables. The caller (a scheduled job wired in the API
 * layer) counts with SQL in the franchise's transaction. A figure that cannot be measured is passed as null and stays "not measured" - it is never stored as zero.
 */
export async function recordUsageGauges(
  tx: Tx,
  g: { branchCount: number | null; userCount: number | null; lastActivityAt: Date | null; storageBytes: number | null },
): Promise<void> {
  const rows: [string, number | null, Date | null][] = [
    ['branch_count', g.branchCount, null],
    ['user_count', g.userCount, null],
    ['last_activity_at', null, g.lastActivityAt],
    ['storage_bytes', g.storageBytes, null],
  ];
  for (const [metric, num, ts] of rows) {
    if (num !== null && (!Number.isSafeInteger(num) || num < 0)) throw new DomainError('VALIDATION_FAILED', `${metric} must be a whole number of 0 or more`);
    if (num === null && ts === null) {
      await tx.query(`DELETE FROM platform.usage_gauge WHERE tenant_id = shared.current_tenant() AND metric = $1`, [metric]);
      continue;
    }
    await tx.query(
      `INSERT INTO platform.usage_gauge (tenant_id, metric, value_num, value_ts) VALUES (shared.current_tenant(), $1, $2, $3)
       ON CONFLICT (tenant_id, metric) DO UPDATE SET value_num = EXCLUDED.value_num, value_ts = EXCLUDED.value_ts, measured_at = now()`,
      [metric, num, ts],
    );
  }
}
