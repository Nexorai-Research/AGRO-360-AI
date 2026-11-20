import { DomainError, Reader, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { closeDay } from './pos.ts';

// Automatic day-end (owner issue, Sales and billing). Per branch: a closing time, a reminder window before it, "close by itself" or "only remind", and a postpone.
// Business time is India time, the same as every other business date in the system.

export interface ScheduleView {
  branchId: string;
  branchName: string;
  enabled: boolean;
  /** HH:MM */
  closeTime: string;
  reminderMinutes: number;
  autoClose: boolean;
  /** ISO time until which the automatic close waits; null when nobody postponed it. */
  postponedUntil: string | null;
  lastResult: string | null;
  /** Today's business date and whether it is already closed. */
  businessDate: string;
  closedToday: boolean;
  /** ISO time of today's cut-off, and the minutes from now to it (negative once it has passed). */
  closeAt: string;
  minutesToClose: number;
}

const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const scopeFilter = (scope: readonly string[] | undefined, p: unknown[]): string => {
  if (!scope || scope.length === 0) return '';
  p.push([...scope]);
  return ` AND b.id = ANY($${p.length}::uuid[])`;
};
const SELECT = `
  SELECT b.id::text AS branch_id, b.name AS branch_name,
         coalesce(s.enabled, false) AS enabled,
         to_char(coalesce(s.close_time, '21:00'::time), 'HH24:MI') AS close_time,
         coalesce(s.reminder_minutes, 15) AS reminder_minutes,
         coalesce(s.auto_close, true) AS auto_close,
         s.postponed_until, s.last_result,
         to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS business_date,
         EXISTS (SELECT 1 FROM sales.day_end d WHERE d.branch_id = b.id AND d.business_date = (now() AT TIME ZONE 'Asia/Kolkata')::date) AS closed_today,
         (((now() AT TIME ZONE 'Asia/Kolkata')::date + coalesce(s.close_time, '21:00'::time)) AT TIME ZONE 'Asia/Kolkata') AS close_at,
         now() AS now_at
    FROM org.branch b LEFT JOIN sales.dayend_schedule s ON s.branch_id = b.id AND s.tenant_id = b.tenant_id
   WHERE b.status = 'ACTIVE'`;
const view = (r: Record<string, unknown>): ScheduleView => {
  const closeAt = r.close_at as Date;
  const now = r.now_at as Date;
  return {
    branchId: r.branch_id as string,
    branchName: r.branch_name as string,
    enabled: r.enabled as boolean,
    closeTime: r.close_time as string,
    reminderMinutes: r.reminder_minutes as number,
    autoClose: r.auto_close as boolean,
    postponedUntil: r.postponed_until ? (r.postponed_until as Date).toISOString() : null,
    lastResult: (r.last_result as string | null) ?? null,
    businessDate: r.business_date as string,
    closedToday: r.closed_today as boolean,
    closeAt: closeAt.toISOString(),
    minutesToClose: Math.ceil((closeAt.getTime() - now.getTime()) / 60_000),
  };
};

export async function listDayEndSchedules(tx: Tx, scope?: readonly string[]): Promise<ScheduleView[]> {
  const p: unknown[] = [];
  const f = scopeFilter(scope, p);
  return (await tx.query(`${SELECT}${f} ORDER BY b.name`, p)).rows.map(view);
}

export async function setDayEndSchedule(tx: Tx, branchId: string, body: unknown, scope?: readonly string[]): Promise<ScheduleView> {
  const r = new Reader(body, ['enabled', 'closeTime', 'reminderMinutes', 'autoClose']);
  const enabled = r.bool('enabled');
  const closeTime = r.str('closeTime', { max: 5, pattern: HHMM, msg: 'must be a time like 21:00' });
  const reminder = r.int('reminderMinutes', 0, 240);
  const autoClose = r.bool('autoClose');
  r.done();
  const cur = (await listDayEndSchedules(tx, scope)).find((x) => x.branchId === branchId);
  if (!cur) throw new DomainError('NOT_FOUND', 'branch not found');
  const next = {
    enabled: enabled ?? cur.enabled,
    closeTime: (closeTime as string | undefined) ?? cur.closeTime,
    reminderMinutes: (reminder as number | undefined) ?? cur.reminderMinutes,
    autoClose: autoClose ?? cur.autoClose,
  };
  await tx.query(
    `INSERT INTO sales.dayend_schedule (tenant_id, branch_id, enabled, close_time, reminder_minutes, auto_close, configured_by)
     VALUES (shared.current_tenant(), $1, $2, $3::time, $4, $5, $6)
     ON CONFLICT (tenant_id, branch_id) DO UPDATE SET enabled = $2, close_time = $3::time, reminder_minutes = $4, auto_close = $5, configured_by = $6,
       postponed_until = NULL, last_result = NULL, updated_at = now()`,
    [branchId, next.enabled, next.closeTime, next.reminderMinutes, next.autoClose, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'pos.dayend.schedule', targetType: 'sales.dayend_schedule', targetId: branchId, detail: { branchId, ...next } });
  return (await listDayEndSchedules(tx, scope)).find((x) => x.branchId === branchId)!;
}

/** Manager override: the automatic close (and the "it is time" alarm) waits `minutes` more, counted from the cut-off or from now, whichever is later. */
export async function postponeDayEnd(tx: Tx, branchId: string, body: unknown, scope?: readonly string[]): Promise<ScheduleView> {
  const r = new Reader(body, ['minutes']);
  const minutes = r.int('minutes', 5, 240);
  r.done();
  if (minutes === undefined || minutes === null) throw new DomainError('VALIDATION_FAILED', 'minutes: is required');
  const cur = (await listDayEndSchedules(tx, scope)).find((x) => x.branchId === branchId);
  if (!cur) throw new DomainError('NOT_FOUND', 'branch not found');
  if (!cur.enabled) throw new DomainError('SCHEDULE_OFF', 'automatic day-end is not switched on for this branch');
  if (cur.closedToday) throw new DomainError('DAY_ALREADY_CLOSED', 'the day is already closed');
  await tx.query(
    `UPDATE sales.dayend_schedule SET postponed_until = greatest(now(), $2::timestamptz, coalesce(postponed_until, now())) + make_interval(mins => $3), updated_at = now()
      WHERE branch_id = $1`,
    [branchId, cur.closeAt, minutes],
  );
  await writeAudit(tx, { action: 'pos.dayend.postpone', targetType: 'sales.dayend_schedule', targetId: branchId, detail: { branchId, minutes } });
  return (await listDayEndSchedules(tx, scope)).find((x) => x.branchId === branchId)!;
}

/**
 * The timer's pass for one franchise: every branch whose cut-off has passed, that is not postponed and not closed yet, is closed - unless a shift is still open, which is reported
 * on the branch ("n shift(s) are still open") and tried again on the next pass. "Only remind" branches are never closed here.
 */
export async function autoCloseDue(tx: Tx): Promise<{ closed: number; blocked: number }> {
  const due = (
    await tx.query<{ branch_id: string; configured_by: string; business_date: string }>(
      `SELECT s.branch_id::text, s.configured_by::text, to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS business_date
         FROM sales.dayend_schedule s JOIN org.branch b ON b.id = s.branch_id AND b.tenant_id = s.tenant_id
        WHERE s.enabled AND s.auto_close AND b.status = 'ACTIVE'
          AND now() >= (((now() AT TIME ZONE 'Asia/Kolkata')::date + s.close_time) AT TIME ZONE 'Asia/Kolkata')
          AND (s.postponed_until IS NULL OR now() >= s.postponed_until)
          AND NOT EXISTS (SELECT 1 FROM sales.day_end d WHERE d.branch_id = s.branch_id AND d.business_date = (now() AT TIME ZONE 'Asia/Kolkata')::date)`,
    )
  ).rows;
  let closed = 0;
  let blocked = 0;
  for (const d of due) {
    // one branch's problem never stops the next; each close is its own savepoint so a refusal leaves no half-written day
    await tx.query('SAVEPOINT dayend_auto');
    try {
      await closeDay(tx, { branchId: d.branch_id, businessDate: d.business_date, note: 'Closed automatically at the scheduled time' }, undefined, {
        auto: { actorId: d.configured_by },
      });
      await tx.query(
        `UPDATE sales.dayend_schedule SET last_result = 'Closed automatically', last_checked_on = $2::date, postponed_until = NULL WHERE branch_id = $1`,
        [d.branch_id, d.business_date],
      );
      await tx.query('RELEASE SAVEPOINT dayend_auto');
      closed++;
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT dayend_auto');
      const msg = e instanceof Error ? e.message.replace(/^[A-Z_]+: /, '').slice(0, 280) : 'could not close the day';
      await tx.query(`UPDATE sales.dayend_schedule SET last_result = $2, last_checked_on = $3::date WHERE branch_id = $1`, [
        d.branch_id,
        `Not closed: ${msg}`,
        d.business_date,
      ]);
      blocked++;
    }
  }
  return { closed, blocked };
}
