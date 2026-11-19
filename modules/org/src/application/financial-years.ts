import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { addDays, defaultFinancialYear, fyLabelOf, monthlyPeriods, parseFinancialYear, parseReason } from '../domain/org.ts';
import { audit, businessToday, emit, notFound } from './common.ts';
import { ensureSeriesForFy } from './series.ts';

// UC-040 Financial years and accounting periods. Years never overlap (database-enforced), periods are monthly, locking is one-way.
// Proposed rules (M03-OD-08): a new year must start the day after the latest year ends (no gaps, so every voucher date maps to exactly one year);
// there is no unlock - reopening a locked period needs a controlled procedure that the source (UC-195) has not defined.

export interface FinancialYearView {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  status: 'OPEN' | 'LOCKED';
  lockedAt: string | null;
  periodCount: number;
  /** True once anything is booked in the year (a locked month, an issued number, a budget or a year-end close): it can then no longer be changed or removed. */
  inUse: boolean;
  /** True when the year has not started yet, so it may be removed. */
  future: boolean;
}
export interface PeriodView {
  id: string;
  fyId: string;
  label: string;
  startDate: string;
  endDate: string;
  status: 'OPEN' | 'LOCKED';
  lockedAt: string | null;
}
const DATE = (c: string): string => `to_char(${c}, 'YYYY-MM-DD')`;

export async function listFinancialYears(tx: Tx): Promise<FinancialYearView[]> {
  const r = await tx.query(
    `SELECT f.id, f.label, ${DATE('f.start_date')} AS start_date, ${DATE('f.end_date')} AS end_date, f.status, f.locked_at,
            (SELECT count(*) FROM org.accounting_period p WHERE p.fy_id = f.id)::int AS periods,
            (EXISTS (SELECT 1 FROM org.accounting_period p WHERE p.fy_id = f.id AND p.status = 'LOCKED')
              OR EXISTS (SELECT 1 FROM org.document_series s WHERE s.fy = f.label AND s.next_no > 1)
              OR EXISTS (SELECT 1 FROM finance.budget b WHERE b.fy_label = f.label)
              OR EXISTS (SELECT 1 FROM finance.year_end_close c WHERE c.fy_id = f.id)) AS in_use,
            f.start_date > (now() AT TIME ZONE 'Asia/Kolkata')::date AS future
       FROM org.financial_year f ORDER BY f.start_date`,
  );
  return r.rows.map((x) => ({
    id: x.id,
    label: x.label,
    startDate: x.start_date,
    endDate: x.end_date,
    status: x.status,
    lockedAt: x.locked_at ? new Date(x.locked_at).toISOString() : null,
    periodCount: x.periods,
    inUse: x.in_use === true,
    future: x.future === true,
  }));
}

export async function listPeriods(tx: Tx, fyId: string): Promise<PeriodView[]> {
  const fy = await tx.query(`SELECT 1 FROM org.financial_year WHERE id = $1`, [fyId]);
  if (!fy.rowCount) throw notFound('financial year');
  const r = await tx.query(
    `SELECT id, fy_id, label, ${DATE('start_date')} AS start_date, ${DATE('end_date')} AS end_date, status, locked_at
       FROM org.accounting_period WHERE fy_id = $1 ORDER BY start_date`,
    [fyId],
  );
  return r.rows.map((x) => ({
    id: x.id,
    fyId: x.fy_id,
    label: x.label,
    startDate: x.start_date,
    endDate: x.end_date,
    status: x.status,
    lockedAt: x.locked_at ? new Date(x.locked_at).toISOString() : null,
  }));
}

/** Inserts a year and its monthly periods. Shared by the API command and the provisioner. Returns null when the exact year already exists (idempotent). */
export async function insertFinancialYear(tx: Tx, start: string, end: string): Promise<{ id: string; label: string } | null> {
  const label = fyLabelOf(start, end);
  const id = uuidv7();
  const ins = await tx.query(
    `INSERT INTO org.financial_year (tenant_id, id, label, start_date, end_date, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, label) DO NOTHING RETURNING id`,
    [id, label, start, end, tx.ctx.actorId],
  );
  if (!ins.rowCount) return null;
  for (const p of monthlyPeriods(start, end))
    await tx.query(
      `INSERT INTO org.accounting_period (tenant_id, id, fy_id, label, start_date, end_date) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
      [uuidv7(), id, p.label, p.start, p.end],
    );
  await ensureSeriesForFy(tx, label);
  return { id, label };
}

export async function createFinancialYear(tx: Tx, body: unknown): Promise<FinancialYearView> {
  const input = parseFinancialYear(body);
  const end = input.endDate ?? addDays(`${Number(input.startDate.slice(0, 4)) + 1}${input.startDate.slice(4)}`, -1);
  if (end <= input.startDate)
    throw new DomainError('VALIDATION_FAILED', 'endDate: must be after the start date', {
      errors: [{ field: 'endDate', message: 'must be after the start date' }],
    });
  if (Date.parse(end) - Date.parse(input.startDate) > 400 * 86_400_000)
    throw new DomainError('VALIDATION_FAILED', 'endDate: a financial year is at most about one year', {
      errors: [{ field: 'endDate', message: 'a financial year is at most about one year' }],
    });
  // Serialise with other creators of the same franchise so the continuity check and the insert see the same data (the overlap trigger takes the same lock).
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('org.fy:' || shared.current_tenant()::text, 0))`);
  const last = await tx.query<{ end_date: string }>(`SELECT ${DATE('max(end_date)')} AS end_date FROM org.financial_year`);
  const lastEnd = last.rows[0]?.end_date;
  if (lastEnd && input.startDate > addDays(lastEnd, 1))
    throw new DomainError('VALIDATION_FAILED', `startDate: leaves a gap after the previous year; the next year must start on ${addDays(lastEnd, 1)}`, {
      errors: [{ field: 'startDate', message: `leaves a gap after the previous year; the next year must start on ${addDays(lastEnd, 1)}` }],
    });
  const made = await insertFinancialYear(tx, input.startDate, end);
  if (!made) throw new DomainError('DUPLICATE', `financial year ${fyLabelOf(input.startDate, end)} already exists`);
  await audit(tx, 'org.financial_year.create', 'org.financial_year', made.id, { label: made.label, startDate: input.startDate, endDate: end });
  await emit(tx, 'org.financial_year', made.id, 'FinancialYearCreated', { financialYearId: made.id, label: made.label });
  return (await listFinancialYears(tx)).find((f) => f.id === made.id)!;
}

const FY_MAX_DAYS = 400;
function yearEndOf(startDate: string, endDate: string | null): string {
  const end = endDate ?? addDays(`${Number(startDate.slice(0, 4)) + 1}${startDate.slice(4)}`, -1);
  if (end <= startDate)
    throw new DomainError('VALIDATION_FAILED', 'endDate: must be after the start date', {
      errors: [{ field: 'endDate', message: 'must be after the start date' }],
    });
  if (Date.parse(end) - Date.parse(startDate) > FY_MAX_DAYS * 86_400_000)
    throw new DomainError('VALIDATION_FAILED', 'endDate: a financial year is at most about one year', {
      errors: [{ field: 'endDate', message: 'a financial year is at most about one year' }],
    });
  return end;
}

/** Refuses (FY_IN_USE) when anything is booked in the year; the database trigger enforces the same rule underneath. */
async function assertYearUnused(tx: Tx, fyId: string, label: string): Promise<void> {
  const view = (await listFinancialYears(tx)).find((f) => f.id === fyId);
  if (view?.inUse)
    throw new DomainError(
      'FY_IN_USE',
      `financial year ${label} can no longer be changed: a month is locked, a document number was issued, or a budget or year-end close exists`,
    );
}

/**
 * Changes the dates of an OPEN year that nothing has been booked in (no locked month, no issued number, no budget, no year-end close - the database refuses otherwise,
 * migration 0083). The years stay free of overlaps and gaps: the start must be the day after the previous year ends, and the end the day before the next year starts.
 * The months are rebuilt for the new dates; the number series are rebuilt when the label changes (nothing was issued from them).
 */
export async function editFinancialYear(tx: Tx, fyId: string, body: unknown): Promise<FinancialYearView> {
  const input = parseFinancialYear(body);
  const end = yearEndOf(input.startDate, input.endDate);
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('org.fy:' || shared.current_tenant()::text, 0))`);
  const cur = await tx.query<{ label: string; status: string; start_date: string; end_date: string }>(
    `SELECT label, status, ${DATE('start_date')} AS start_date, ${DATE('end_date')} AS end_date FROM org.financial_year WHERE id = $1 FOR UPDATE`,
    [fyId],
  );
  const year = cur.rows[0];
  if (!year) throw notFound('financial year');
  if (year.status === 'LOCKED') throw new DomainError('INVALID_STATE', 'the financial year is locked');
  await assertYearUnused(tx, fyId, year.label);
  const prev = await tx.query<{ end_date: string }>(
    `SELECT ${DATE('max(end_date)')} AS end_date FROM org.financial_year WHERE id <> $1 AND start_date < $2::date`,
    [fyId, year.start_date],
  );
  const next = await tx.query<{ start_date: string }>(
    `SELECT ${DATE('min(start_date)')} AS start_date FROM org.financial_year WHERE id <> $1 AND start_date > $2::date`,
    [fyId, year.start_date],
  );
  const prevEnd = prev.rows[0]?.end_date;
  const nextStart = next.rows[0]?.start_date;
  if (prevEnd && input.startDate !== addDays(prevEnd, 1))
    throw new DomainError('VALIDATION_FAILED', `startDate: must be ${addDays(prevEnd, 1)}, the day after the previous year ends`, {
      errors: [{ field: 'startDate', message: `must be ${addDays(prevEnd, 1)}, the day after the previous year ends` }],
    });
  if (nextStart && end !== addDays(nextStart, -1))
    throw new DomainError('VALIDATION_FAILED', `endDate: must be ${addDays(nextStart, -1)}, the day before the next year starts`, {
      errors: [{ field: 'endDate', message: `must be ${addDays(nextStart, -1)}, the day before the next year starts` }],
    });
  const label = fyLabelOf(input.startDate, end);
  if (label !== year.label) {
    const dup = await tx.query(`SELECT 1 FROM org.financial_year WHERE label = $1 AND id <> $2`, [label, fyId]);
    if (dup.rowCount) throw new DomainError('DUPLICATE', `financial year ${label} already exists`);
  }
  if (input.startDate === year.start_date && end === year.end_date) return (await listFinancialYears(tx)).find((f) => f.id === fyId)!;
  await tx.query(`SELECT set_config('app.fy_edit', $1, true)`, [fyId]);
  await tx.query(`SELECT set_config('app.fy_edit_label', $1, true)`, [year.label]);
  await tx.query(`DELETE FROM org.accounting_period WHERE fy_id = $1`, [fyId]);
  if (label !== year.label) await tx.query(`DELETE FROM org.document_series WHERE fy = $1`, [year.label]);
  await tx.query(`UPDATE org.financial_year SET start_date = $2, end_date = $3, label = $4 WHERE id = $1`, [fyId, input.startDate, end, label]);
  for (const p of monthlyPeriods(input.startDate, end))
    await tx.query(
      `INSERT INTO org.accounting_period (tenant_id, id, fy_id, label, start_date, end_date) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
      [uuidv7(), fyId, p.label, p.start, p.end],
    );
  if (label !== year.label) await ensureSeriesForFy(tx, label);
  await audit(tx, 'org.financial_year.update', 'org.financial_year', fyId, {
    from: { startDate: year.start_date, endDate: year.end_date },
    to: { startDate: input.startDate, endDate: end },
  });
  await emit(tx, 'org.financial_year', fyId, 'FinancialYearUpdated', { financialYearId: fyId, label });
  return (await listFinancialYears(tx)).find((f) => f.id === fyId)!;
}

/**
 * Removes a financial year that has not started and has nothing booked in it, with its months and its unused number series. Only the LAST year can go, so the years stay
 * free of gaps. A reason is recorded in the audit trail.
 */
export async function deleteFinancialYear(tx: Tx, fyId: string, body: unknown): Promise<{ id: string; label: string }> {
  const reason = parseReason(body);
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('org.fy:' || shared.current_tenant()::text, 0))`);
  const cur = await tx.query<{ label: string; status: string; start_date: string }>(
    `SELECT label, status, ${DATE('start_date')} AS start_date FROM org.financial_year WHERE id = $1 FOR UPDATE`,
    [fyId],
  );
  const year = cur.rows[0];
  if (!year) throw notFound('financial year');
  if (year.status === 'LOCKED') throw new DomainError('INVALID_STATE', 'the financial year is locked');
  if (year.start_date <= (await businessToday(tx))) throw new DomainError('INVALID_STATE', 'a financial year that has already started cannot be removed');
  await assertYearUnused(tx, fyId, year.label);
  const later = await tx.query(`SELECT 1 FROM org.financial_year WHERE start_date > $1::date`, [year.start_date]);
  if (later.rowCount) throw new DomainError('INVALID_STATE', 'only the last financial year can be removed, so there is no gap between years');
  await tx.query(`SELECT set_config('app.fy_edit', $1, true)`, [fyId]);
  await tx.query(`SELECT set_config('app.fy_edit_label', $1, true)`, [year.label]);
  await tx.query(`DELETE FROM org.accounting_period WHERE fy_id = $1`, [fyId]);
  await tx.query(`DELETE FROM org.document_series WHERE fy = $1`, [year.label]);
  await tx.query(`DELETE FROM org.financial_year WHERE id = $1`, [fyId]);
  await audit(tx, 'org.financial_year.delete', 'org.financial_year', fyId, { label: year.label, reason });
  await emit(tx, 'org.financial_year', fyId, 'FinancialYearDeleted', { financialYearId: fyId, label: year.label });
  return { id: fyId, label: year.label };
}

export async function lockPeriod(tx: Tx, periodId: string, body: unknown): Promise<PeriodView> {
  const reason = parseReason(body);
  const r = await tx.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), locked_by = $2, lock_reason = $3 WHERE id = $1 AND status = 'OPEN' RETURNING fy_id`,
    [periodId, tx.ctx.actorId, reason],
  );
  if (!r.rowCount) {
    const ex = await tx.query(`SELECT status FROM org.accounting_period WHERE id = $1`, [periodId]);
    if (!ex.rowCount) throw notFound('accounting period');
    throw new DomainError('INVALID_TRANSITION', 'the period is already locked');
  }
  await audit(tx, 'org.period.lock', 'org.accounting_period', periodId, { reason });
  await emit(tx, 'org.accounting_period', periodId, 'PeriodLocked', { periodId, financialYearId: r.rows[0]!.fy_id });
  return (await listPeriods(tx, r.rows[0]!.fy_id as string)).find((p) => p.id === periodId)!;
}

/**
 * UC-195 / D2713 4.6: reopens the LATEST locked period of an OPEN year, with a reason, audited. A locked period is immutable on purpose (migration 0012); the database lets exactly this
 * change through when the transaction names the period in `app.period_unlock` (migration 0026). Earlier periods stay locked until the later ones are reopened first, and a locked
 * year cannot be reopened here at all.
 */
export async function unlockPeriod(tx: Tx, periodId: string, body: unknown): Promise<PeriodView> {
  const reason = parseReason(body);
  const cur = await tx.query<{ status: string; start_date: string; fy_id: string; fy_status: string }>(
    `SELECT p.status, to_char(p.start_date, 'YYYY-MM-DD') AS start_date, p.fy_id, f.status AS fy_status
       FROM org.accounting_period p JOIN org.financial_year f ON f.tenant_id = p.tenant_id AND f.id = p.fy_id WHERE p.id = $1 FOR UPDATE OF p`,
    [periodId],
  );
  const row = cur.rows[0];
  if (!row) throw notFound('accounting period');
  if (row.status !== 'LOCKED') throw new DomainError('INVALID_TRANSITION', 'the period is not locked');
  if (row.fy_status === 'LOCKED') throw new DomainError('INVALID_TRANSITION', 'the financial year is locked; its periods cannot be reopened');
  const latest = await tx.query<{ d: string }>(`SELECT to_char(max(start_date), 'YYYY-MM-DD') AS d FROM org.accounting_period WHERE status = 'LOCKED'`);
  if (latest.rows[0]!.d !== row.start_date)
    throw new DomainError('UNLOCK_NOT_LATEST', `only the most recent locked period can be reopened (the latest starts on ${latest.rows[0]!.d})`);
  await tx.query(`SELECT set_config('app.period_unlock', $1, true)`, [periodId]);
  await tx.query(`UPDATE org.accounting_period SET status = 'OPEN', locked_at = NULL, locked_by = NULL, lock_reason = NULL WHERE id = $1`, [periodId]);
  await audit(tx, 'org.period.unlock', 'org.accounting_period', periodId, { reason });
  await emit(tx, 'org.accounting_period', periodId, 'PeriodUnlocked', { periodId, financialYearId: row.fy_id });
  return (await listPeriods(tx, row.fy_id)).find((p) => p.id === periodId)!;
}

/** Locks the year and every period in it. Irreversible; a locked year is immutable (database trigger). */
export async function lockFinancialYear(tx: Tx, fyId: string, body: unknown): Promise<FinancialYearView> {
  const reason = parseReason(body);
  const cur = await tx.query<{ status: string }>(`SELECT status FROM org.financial_year WHERE id = $1 FOR UPDATE`, [fyId]);
  if (!cur.rows[0]) throw notFound('financial year');
  if (cur.rows[0].status === 'LOCKED') throw new DomainError('INVALID_TRANSITION', 'the financial year is already locked');
  await tx.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), locked_by = $2, lock_reason = $3 WHERE fy_id = $1 AND status = 'OPEN'`,
    [fyId, tx.ctx.actorId, reason],
  );
  await tx.query(`UPDATE org.financial_year SET status = 'LOCKED', locked_at = now(), locked_by = $2, lock_reason = $3 WHERE id = $1`, [
    fyId,
    tx.ctx.actorId,
    reason,
  ]);
  await audit(tx, 'org.financial_year.lock', 'org.financial_year', fyId, { reason });
  await emit(tx, 'org.financial_year', fyId, 'FinancialYearLocked', { financialYearId: fyId });
  return (await listFinancialYears(tx)).find((f) => f.id === fyId)!;
}

export interface PostingPeriod {
  fyId: string;
  fyLabel: string;
  periodId: string;
  startDate: string;
  endDate: string;
}
/**
 * Port for every document module (UC-040 "documents must fall in an open period", "every voucher maps to exactly one FY"). Throws NO_FINANCIAL_YEAR when the
 * date is outside every year and PERIOD_LOCKED when its period is locked. Pass the DOCUMENT's business date, not the system timestamp.
 */
export async function assertPostingDateOpen(tx: Tx, isoDate: string): Promise<PostingPeriod> {
  const r = await tx.query<{ fy_id: string; label: string; period_id: string; status: string; start_date: string; end_date: string }>(
    `SELECT p.fy_id, f.label, p.id AS period_id, p.status, to_char(p.start_date, 'YYYY-MM-DD') AS start_date, to_char(p.end_date, 'YYYY-MM-DD') AS end_date FROM org.accounting_period p JOIN org.financial_year f ON f.tenant_id = p.tenant_id AND f.id = p.fy_id
      WHERE $1::date BETWEEN p.start_date AND p.end_date FOR SHARE OF p`,
    [isoDate],
  );
  // FOR SHARE (Prompt 10, WP-10-10): the period row stays share-locked until this posting transaction ends. Postings do not block each other, but lockPeriod (an UPDATE of that row) waits for
  // every posting already in flight, and a posting that starts after the lock re-reads the row and is refused. Without it a journal could commit into a period that has just been closed.
  const row = r.rows[0];
  if (!row) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${isoDate}`);
  if (row.status === 'LOCKED') throw new DomainError('PERIOD_LOCKED', `the accounting period containing ${isoDate} is locked`);
  return { fyId: row.fy_id, fyLabel: row.label, periodId: row.period_id, startDate: row.start_date, endDate: row.end_date };
}

/** The financial-year label a document dated `isoDate` belongs to (null when no year covers it). */
export async function financialYearLabelFor(tx: Tx, isoDate: string): Promise<string | null> {
  const r = await tx.query<{ label: string }>(`SELECT label FROM org.financial_year WHERE $1::date BETWEEN start_date AND end_date`, [isoDate]);
  return r.rows[0]?.label ?? null;
}

/** Provisioner helper: the April-March year containing today, created once. */
export async function ensureCurrentFinancialYear(tx: Tx): Promise<void> {
  const today = await businessToday(tx);
  const fy = defaultFinancialYear(today);
  const exists = await tx.query(`SELECT 1 FROM org.financial_year WHERE $1::date BETWEEN start_date AND end_date`, [today]);
  if (!exists.rowCount) await insertFinancialYear(tx, fy.start, fy.end);
}
