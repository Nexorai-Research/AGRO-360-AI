import { DomainError, Reader, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { ensureAccount, postJournal, reverseJournal } from '#finance';
import { periodRange } from '../domain/hr.ts';
import { computeSlip, paidDays, payrollJournal } from '../domain/payroll.ts';
import type { AdvanceDue, AttendanceStatus, LeaveFact } from '../domain/payroll.ts';
import type { StructureLine } from '../domain/formula.ts';
import { assertBranchInScope, assertId, audit, emit, fieldError, getHrSettings, nextNo, notFound, scopeSql, staleVersion, today } from './common.ts';
import type { HrAccess } from './common.ts';

// UC-217 monthly payroll. A run is for one month and one branch (or every branch the preparer may see). DRAFT -> CALCULATED -> APPROVED (by a DIFFERENT person) -> PAID, or REVERSED. Calculation
// reads attendance, approved leave, the salary in force on the last day of the month (frozen copy of the structure lines), approved incentives and the advance instalments, and writes one payslip
// per employee; it can be repeated until the run is approved. Approval posts ONE journal; an approved run is frozen by a database trigger and a correction is a linked reversal.

export interface RunView {
  id: string;
  runNo: string;
  period: string;
  branchId: string | null;
  status: 'DRAFT' | 'CALCULATED' | 'APPROVED' | 'PAID' | 'REVERSED';
  employeeCount: number;
  grossTotal: string;
  deductionTotal: string;
  netTotal: string;
  advanceTotal: string;
  incentiveTotal: string;
  exceptions: { code: string; message: string; employeeCode?: string }[];
  reopenCount: number;
  preparedBy: string | null;
  approvedBy: string | null;
  journalId: string | null;
  reversalJournalId: string | null;
  version: number;
}
const COLS = `id::text, run_no, period, branch_id::text, status, employee_count, gross_total::text, deduction_total::text, net_total::text, advance_total::text, incentive_total::text, exceptions,
              reopen_count, prepared_by::text, approved_by::text, journal_id::text, reversal_journal_id::text, version`;
const view = (r: Record<string, unknown>): RunView => ({
  id: r.id as string,
  runNo: r.run_no as string,
  period: r.period as string,
  branchId: (r.branch_id as string | null) ?? null,
  status: r.status as RunView['status'],
  employeeCount: r.employee_count as number,
  grossTotal: r.gross_total as string,
  deductionTotal: r.deduction_total as string,
  netTotal: r.net_total as string,
  advanceTotal: r.advance_total as string,
  incentiveTotal: r.incentive_total as string,
  exceptions: (r.exceptions as RunView['exceptions']) ?? [],
  reopenCount: r.reopen_count as number,
  preparedBy: (r.prepared_by as string | null) ?? null,
  approvedBy: (r.approved_by as string | null) ?? null,
  journalId: (r.journal_id as string | null) ?? null,
  reversalJournalId: (r.reversal_journal_id as string | null) ?? null,
  version: r.version as number,
});

async function loadRun(tx: Tx, id: string, lock = false): Promise<Record<string, unknown>> {
  assertId(id, 'payroll run');
  const r = await tx.query(`SELECT ${COLS} FROM hr.payroll_run WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw notFound('payroll run');
  return r.rows[0];
}
function assertRunInScope(a: HrAccess, run: Record<string, unknown>): void {
  if (a.scope.length === 0) return;
  const b = run.branch_id as string | null;
  if (!b || !a.scope.includes(b)) throw new DomainError('FORBIDDEN', 'the payroll run is outside your branches');
}

export async function listRuns(tx: Tx, a: HrAccess, f: { period?: string; status?: string } = {}): Promise<RunView[]> {
  const sc = scopeSql('branch_id', 3, a.scope);
  const r = await tx.query(
    `SELECT ${COLS} FROM hr.payroll_run WHERE ($1::text IS NULL OR period = $1) AND ($2::text IS NULL OR status = $2)${sc.sql} ORDER BY period DESC, run_no DESC LIMIT 200`,
    [f.period ?? null, f.status ?? null, ...sc.params],
  );
  return r.rows.map(view);
}
export async function getRun(tx: Tx, a: HrAccess, id: string): Promise<RunView & { slips: SlipRow[] }> {
  const run = await loadRun(tx, id);
  assertRunInScope(a, run);
  return { ...view(run), slips: await listSlipsOfRun(tx, id) };
}

export interface SlipRow {
  id: string;
  slipNo: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  branchId: string;
  paidDays: string;
  unpaidDays: string;
  gross: string;
  totalDeductions: string;
  incentive: string;
  advanceRecovery: string;
  adjustment: string;
  adjustmentReason: string | null;
  net: string;
  paidAmount: string;
  status: string;
  warnings: { code: string; message: string }[];
}
export async function listSlipsOfRun(tx: Tx, runId: string): Promise<SlipRow[]> {
  const r = await tx.query(
    `SELECT p.id::text, p.slip_no, p.employee_id::text, e.code AS ecode, e.name AS ename, p.branch_id::text, p.paid_days::text, p.unpaid_days::text, p.gross::text, p.total_deductions::text,
            p.incentive::text, p.advance_recovery::text, p.adjustment::text, p.adjustment_reason, p.net::text, p.paid_amount::text, p.status, p.warnings
       FROM hr.payslip p JOIN hr.employee e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id WHERE p.run_id = $1 ORDER BY e.code`,
    [runId],
  );
  return r.rows.map((x) => ({
    id: x.id,
    slipNo: x.slip_no,
    employeeId: x.employee_id,
    employeeCode: x.ecode,
    employeeName: x.ename,
    branchId: x.branch_id,
    paidDays: x.paid_days,
    unpaidDays: x.unpaid_days,
    gross: x.gross,
    totalDeductions: x.total_deductions,
    incentive: x.incentive,
    advanceRecovery: x.advance_recovery,
    adjustment: x.adjustment,
    adjustmentReason: x.adjustment_reason ?? null,
    net: x.net,
    paidAmount: x.paid_amount,
    status: x.status,
    warnings: x.warnings ?? [],
  }));
}

/** Create the run for a month and a branch (or every branch of the preparer). One live run per month and scope (database unique index). */
export async function createRun(tx: Tx, a: HrAccess, body: unknown): Promise<RunView> {
  const r = new Reader(body, ['period', 'branchId']);
  const period = r.str('period', { min: 7, max: 7, required: true, pattern: /^[0-9]{4}-(0[1-9]|1[0-2])$/, msg: 'must be a month as YYYY-MM' });
  const branchId = r.uuid('branchId', { nullable: true });
  r.done();
  if (a.scope.length > 0 && !branchId) throw fieldError('branchId', 'is required: you may run payroll only for your own branches');
  if (branchId) {
    assertBranchInScope(a, branchId);
    const b = await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [branchId]);
    if (!b.rows[0]) throw fieldError('branchId', 'branch not found');
  }
  const dup = await tx.query(
    `SELECT run_no FROM hr.payroll_run WHERE period = $1 AND coalesce(branch_id, '00000000-0000-0000-0000-000000000000') = coalesce($2::uuid, '00000000-0000-0000-0000-000000000000') AND status <> 'REVERSED'`,
    [period, branchId ?? null],
  );
  if (dup.rows[0]) throw new DomainError('RUN_EXISTS', `payroll run ${dup.rows[0].run_no} already covers ${period} for this scope`);
  const id = uuidv7();
  const no = await nextNo(tx, 'PAYROLL_RUN', 'PR', 6);
  await tx.query(`INSERT INTO hr.payroll_run (tenant_id, id, run_no, period, branch_id, prepared_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    id,
    no,
    period,
    branchId ?? null,
    a.userId ?? null,
  ]);
  await audit(tx, 'hr.payroll.create', 'hr.payroll_run', id, { period, runNo: no });
  return view(await loadRun(tx, id));
}

/** Change the month of a run that has not been calculated for approval yet. Payslips already drawn for the old month are removed; calculate again to draw them. */
export async function updateRun(tx: Tx, a: HrAccess, id: string, body: unknown): Promise<RunView> {
  const run = await loadRun(tx, id, true);
  assertRunInScope(a, run);
  if (run.status !== 'DRAFT') throw new DomainError('INVALID_STATE', 'only a draft run can be edited (reopen a calculated run first)');
  const r = new Reader(body, ['period', 'version']);
  const period = r.str('period', { min: 7, max: 7, required: true, pattern: /^[0-9]{4}-(0[1-9]|1[0-2])$/, msg: 'must be a month as YYYY-MM' });
  r.done();
  if (period === run.period) return view(run);
  const dup = await tx.query(
    `SELECT run_no FROM hr.payroll_run WHERE id <> $3 AND period = $1 AND coalesce(branch_id, '00000000-0000-0000-0000-000000000000') = coalesce($2::uuid, '00000000-0000-0000-0000-000000000000') AND status <> 'REVERSED'`,
    [period, (run.branch_id as string | null) ?? null, id],
  );
  if (dup.rows[0]) throw new DomainError('RUN_EXISTS', `payroll run ${dup.rows[0].run_no} already covers ${period} for this scope`);
  await tx.query(`DELETE FROM hr.payslip WHERE run_id = $1`, [id]);
  await tx.query(
    `UPDATE hr.payroll_run SET period = $2, employee_count = 0, gross_total = 0, deduction_total = 0, net_total = 0, advance_total = 0, incentive_total = 0, exceptions = '[]', calculated_at = NULL, version = version + 1 WHERE id = $1`,
    [id, period],
  );
  await audit(tx, 'hr.payroll.update', 'hr.payroll_run', id, { from: run.period, to: period });
  return view(await loadRun(tx, id));
}

/** Delete a draft run (and any draft payslips). A run that was approved, paid or reversed is a financial record and is never deleted. */
export async function deleteRun(tx: Tx, a: HrAccess, id: string): Promise<{ id: string; runNo: string; deleted: true }> {
  const run = await loadRun(tx, id, true);
  assertRunInScope(a, run);
  if (run.status !== 'DRAFT') throw new DomainError('INVALID_STATE', 'only a draft run can be deleted; an approved run is reversed instead');
  await tx.query(`DELETE FROM hr.payslip WHERE run_id = $1`, [id]);
  await tx.query(`DELETE FROM hr.payroll_run WHERE id = $1`, [id]);
  await audit(tx, 'hr.payroll.delete', 'hr.payroll_run', id, { runNo: run.run_no, period: run.period });
  return { id, runNo: run.run_no as string, deleted: true };
}

interface Emp {
  id: string;
  code: string;
  name: string;
  branchId: string;
  joinDate: string;
  exitDate: string | null;
}

/**
 * Calculate (or recalculate) a run that is not yet approved. Idempotent: the payslips of the run are replaced. Exceptions - no salary set, missing attendance, negative net, an advance deferred by the
 * floor - are listed on the run; a negative net blocks approval, the others are for the reviewer.
 */
export async function calculateRun(tx: Tx, a: HrAccess, id: string): Promise<RunView & { slips: SlipRow[] }> {
  const run = await loadRun(tx, id, true);
  assertRunInScope(a, run);
  if (!['DRAFT', 'CALCULATED'].includes(run.status as string))
    throw new DomainError('INVALID_STATE', `a ${(run.status as string).toLowerCase()} payroll run cannot be calculated again`);
  const period = run.period as string;
  const { from, to } = periodRange(period);
  const settings = await getHrSettings(tx);
  const scope = (run.branch_id as string | null) ? [run.branch_id as string] : [...a.scope];
  const sc = scope.length > 0 ? ` AND e.branch_id = ANY($3::uuid[])` : '';
  const emps = await tx.query(
    `SELECT e.id::text, e.code, e.name, e.branch_id::text, to_char(e.join_date,'YYYY-MM-DD') AS jd, to_char(e.exit_date,'YYYY-MM-DD') AS ed FROM hr.employee e
      WHERE e.join_date <= $2::date AND (e.exit_date IS NULL OR e.exit_date >= $1::date)${sc} ORDER BY e.code`,
    scope.length > 0 ? [from, to, scope] : [from, to],
  );
  const people: Emp[] = emps.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, branchId: x.branch_id, joinDate: x.jd, exitDate: x.ed ?? null }));
  const ids = people.map((p) => p.id);
  const att = new Map<string, Map<string, AttendanceStatus>>();
  const leaves = new Map<string, LeaveFact[]>();
  const sal = new Map<string, { lines: StructureLine[]; basis: string | null }>();
  const advances = new Map<string, AdvanceDue[]>();
  const incent = new Map<string, { total: bigint; ids: string[] }>();
  if (ids.length) {
    for (const x of (
      await tx.query(
        `SELECT employee_id::text, to_char(att_date,'YYYY-MM-DD') AS d, status FROM hr.attendance WHERE employee_id = ANY($1::uuid[]) AND att_date BETWEEN $2::date AND $3::date`,
        [ids, from, to],
      )
    ).rows) {
      const m = att.get(x.employee_id) ?? new Map<string, AttendanceStatus>();
      m.set(x.d, x.status);
      att.set(x.employee_id, m);
    }
    for (const x of (
      await tx.query(
        `SELECT employee_id::text, to_char(from_date,'YYYY-MM-DD') AS f, to_char(to_date,'YYYY-MM-DD') AS t, half_day, unpaid_days::float8 AS u FROM hr.leave_request
          WHERE status = 'APPROVED' AND employee_id = ANY($1::uuid[]) AND from_date <= $3::date AND to_date >= $2::date`,
        [ids, from, to],
      )
    ).rows)
      leaves.set(x.employee_id, [...(leaves.get(x.employee_id) ?? []), { from: x.f, to: x.t, half: x.half_day, unpaidDays: x.u }]);
    for (const x of (
      await tx.query(
        `SELECT DISTINCT ON (employee_id) employee_id::text, lines, monthly_basis::text FROM hr.employee_salary WHERE employee_id = ANY($1::uuid[]) AND effective_from <= $2::date ORDER BY employee_id, effective_from DESC`,
        [ids, to],
      )
    ).rows)
      sal.set(x.employee_id, { lines: x.lines as StructureLine[], basis: x.monthly_basis ?? null });
    for (const x of (
      await tx.query(
        `SELECT id::text, advance_no, employee_id::text, installment_amount::text AS inst, (amount - recovered)::text AS outstanding FROM hr.employee_advance
          WHERE status IN ('OPEN','RECOVERING') AND employee_id = ANY($1::uuid[]) AND start_period <= $2 AND amount > recovered ORDER BY issued_on, advance_no`,
        [ids, period],
      )
    ).rows)
      advances.set(x.employee_id, [
        ...(advances.get(x.employee_id) ?? []),
        { advanceId: x.id, advanceNo: x.advance_no, due: x.inst, outstanding: x.outstanding },
      ]);
    for (const x of (
      await tx.query(
        `SELECT id::text, employee_id::text, amount::text FROM hr.incentive_calc WHERE period = $1 AND status = 'APPROVED' AND payroll_run_id IS NULL AND employee_id = ANY($2::uuid[])`,
        [period, ids],
      )
    ).rows) {
      const e = incent.get(x.employee_id) ?? { total: 0n, ids: [] };
      e.total = add(e.total, dec(x.amount));
      e.ids.push(x.id);
      incent.set(x.employee_id, e);
    }
  }
  const exceptions: RunView['exceptions'] = [];
  await tx.query(`DELETE FROM hr.payslip WHERE run_id = $1`, [id]);
  let gross = 0n,
    ded = 0n,
    net = 0n,
    adv = 0n,
    inc = 0n,
    count = 0;
  for (const p of people) {
    const s = sal.get(p.id);
    if (!s) {
      exceptions.push({ code: 'NO_SALARY', message: `${p.code} ${p.name} has no salary set for ${period}`, employeeCode: p.code });
      continue;
    }
    const pd = paidDays({
      period,
      weeklyOff: settings.weeklyOff,
      joinDate: p.joinDate,
      exitDate: p.exitDate,
      attendance: att.get(p.id) ?? new Map(),
      leaves: leaves.get(p.id) ?? [],
    });
    if (pd.missingDays.length)
      exceptions.push({
        code: 'MISSING_ATTENDANCE',
        message: `${p.code} ${p.name}: no attendance on ${pd.missingDays.length} working day(s); they are unpaid until corrected`,
        employeeCode: p.code,
      });
    const extra = new Map<string, bigint>();
    if (s.basis && !s.lines.some((l) => l.code === 'BASIC')) extra.set('BASIC', dec(s.basis));
    let slip;
    try {
      slip = computeSlip({
        period,
        lines: s.lines,
        extra,
        paidDays: pd.paidDays,
        incentive: toFixed(incent.get(p.id)?.total ?? 0n, 2),
        advances: advances.get(p.id) ?? [],
        netPayFloor: settings.netPayFloor,
      });
    } catch (e) {
      exceptions.push({
        code: 'BAD_STRUCTURE',
        message: `${p.code} ${p.name}: ${e instanceof Error ? e.message : 'the salary structure cannot be calculated'}`,
        employeeCode: p.code,
      });
      continue;
    }
    for (const w of slip.warnings) exceptions.push({ code: w.code, message: `${p.code} ${p.name}: ${w.message}`, employeeCode: p.code });
    const slipNo = await nextNo(tx, 'PAYSLIP', 'PS', 6);
    const deductions = [...slip.deductions];
    const warnings = [...slip.warnings, ...pd.missingDays.map((d) => ({ code: 'MISSING_ATTENDANCE', message: `no attendance on ${d}` }))];
    const memo = slip.advances.length
      ? [{ code: 'ADVANCE_RECOVERY', name: 'Advance recovery', amount: slip.advanceRecovery, advances: slip.advances, memo: true }]
      : [];
    await tx.query(
      `INSERT INTO hr.payslip (tenant_id, id, run_id, employee_id, branch_id, slip_no, period, working_days, paid_days, unpaid_days, earnings, deductions, incentive, advance_recovery, gross, total_deductions, net, warnings)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10::jsonb, $11::jsonb, $12::numeric, $13::numeric, $14::numeric, $15::numeric, $16::numeric, $17::jsonb)`,
      [
        uuidv7(),
        id,
        p.id,
        p.branchId,
        slipNo,
        period,
        String(pd.workingDays),
        pd.paidDays,
        pd.unpaidDays,
        JSON.stringify(slip.earnings),
        JSON.stringify([...deductions, ...memo]),
        slip.incentive,
        slip.advanceRecovery,
        slip.gross,
        slip.totalDeductions,
        slip.net,
        JSON.stringify(warnings),
      ],
    );
    gross = add(gross, dec(slip.gross));
    ded = add(ded, dec(slip.totalDeductions));
    net = add(net, dec(slip.net));
    adv = add(adv, dec(slip.advanceRecovery));
    inc = add(inc, dec(slip.incentive));
    count++;
  }
  await tx.query(
    `UPDATE hr.payroll_run SET status = 'CALCULATED', employee_count = $2, gross_total = $3::numeric, deduction_total = $4::numeric, net_total = $5::numeric, advance_total = $6::numeric,
            incentive_total = $7::numeric, exceptions = $8::jsonb, calculated_at = now(), version = version + 1 WHERE id = $1`,
    [id, count, toFixed(gross, 4), toFixed(ded, 4), toFixed(net, 4), toFixed(adv, 4), toFixed(inc, 4), JSON.stringify(exceptions)],
  );
  await audit(tx, 'hr.payroll.calculate', 'hr.payroll_run', id, { employees: count, exceptions: exceptions.length });
  return { ...view(await loadRun(tx, id)), slips: await listSlipsOfRun(tx, id) };
}

async function refreshTotals(tx: Tx, runId: string): Promise<void> {
  await tx.query(
    `UPDATE hr.payroll_run r SET gross_total = t.g, deduction_total = t.d, net_total = t.n, advance_total = t.a, incentive_total = t.i, version = version + 1
       FROM (SELECT coalesce(sum(gross), 0) AS g, coalesce(sum(total_deductions), 0) AS d, coalesce(sum(net), 0) AS n, coalesce(sum(advance_recovery), 0) AS a, coalesce(sum(incentive), 0) AS i
               FROM hr.payslip WHERE run_id = $1) t WHERE r.id = $1`,
    [runId],
  );
}

/** A reviewer's signed correction on one payslip, with a reason (UC-217: "adjusts with reason"). Only before approval. */
export async function adjustPayslip(tx: Tx, a: HrAccess, runId: string, slipId: string, body: unknown): Promise<SlipRow> {
  const run = await loadRun(tx, runId, true);
  assertRunInScope(a, run);
  if (!['DRAFT', 'CALCULATED'].includes(run.status as string)) throw new DomainError('INVALID_STATE', 'only a run that is not approved can be adjusted');
  assertId(slipId, 'payslip');
  const r = new Reader(body, ['adjustment', 'reason']);
  const raw = r.has('adjustment') ? String(r.body.adjustment).trim() : '';
  if (!/^-?\d{1,10}(\.\d{1,2})?$/.test(raw)) r.fail('adjustment', 'must be an amount with at most 2 decimals; negative reduces the pay');
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  const p = await tx.query(`SELECT gross::text, total_deductions::text, advance_recovery::text FROM hr.payslip WHERE id = $1 AND run_id = $2 FOR UPDATE`, [
    slipId,
    runId,
  ]);
  if (!p.rows[0]) throw notFound('payslip');
  const net = toFixed(dec(p.rows[0].gross) - dec(p.rows[0].total_deductions) - dec(p.rows[0].advance_recovery) + dec(raw), 2);
  await tx.query(`UPDATE hr.payslip SET adjustment = $2::numeric, adjustment_reason = $3, net = $4::numeric WHERE id = $1`, [slipId, raw, reason, net]);
  await refreshTotals(tx, runId);
  await audit(tx, 'hr.payroll.adjust', 'hr.payslip', slipId, { adjustment: raw });
  return (await listSlipsOfRun(tx, runId)).find((x) => x.id === slipId)!;
}

/** Back to DRAFT with a reason, so an attendance correction can be calculated again (S01 rule 2). Not after approval. */
export async function reopenRun(tx: Tx, a: HrAccess, id: string, body: unknown): Promise<RunView> {
  const run = await loadRun(tx, id, true);
  assertRunInScope(a, run);
  if (run.status !== 'CALCULATED') throw new DomainError('INVALID_STATE', 'only a calculated run can be reopened');
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  await tx.query(`UPDATE hr.payroll_run SET status = 'DRAFT', reopen_count = reopen_count + 1, reopen_reason = $2, version = version + 1 WHERE id = $1`, [
    id,
    reason,
  ]);
  await audit(tx, 'hr.payroll.reopen', 'hr.payroll_run', id, { reason });
  return view(await loadRun(tx, id));
}

const journalDate = async (tx: Tx, period: string): Promise<string> => {
  const { to } = periodRange(period);
  const t = await today(tx);
  return to <= t ? to : t;
};

/**
 * Approve a calculated run. The approver must differ from the preparer (service and database). A negative net blocks approval. ONE journal is posted through M10; a repeated approve returns the run
 * already approved and posts nothing more. The approved incentives and advance instalments of the run are marked used in the same transaction.
 */
export async function approveRun(tx: Tx, a: HrAccess, id: string): Promise<RunView> {
  const run = await loadRun(tx, id, true);
  assertRunInScope(a, run);
  if (['APPROVED', 'PAID'].includes(run.status as string)) return view(run);
  if (run.status !== 'CALCULATED') throw new DomainError('INVALID_STATE', 'calculate the run before approving it');
  if (a.userId && run.prepared_by === a.userId) throw new DomainError('SELF_APPROVAL', 'a payroll run cannot be approved by the person who prepared it');
  const slips = await tx.query(
    `SELECT p.id::text, p.employee_id::text, p.branch_id::text, p.gross::text, p.total_deductions::text, p.advance_recovery::text, p.adjustment::text, p.net::text, p.deductions, e.code
       FROM hr.payslip p JOIN hr.employee e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id WHERE p.run_id = $1`,
    [id],
  );
  if (!slips.rows.length) throw new DomainError('RUN_EMPTY', 'the run has no payslips; set salaries or check the month and branch');
  const neg = slips.rows.filter((s) => dec(s.net) < 0n).map((s) => s.code as string);
  if (neg.length)
    throw new DomainError('NEGATIVE_NET', `net pay is negative for ${neg.join(', ')}; adjust or fix the salary structure first`, { employees: neg });
  const lines = payrollJournal(
    slips.rows.map((s) => ({
      branchId: s.branch_id,
      gross: s.gross,
      totalDeductions: s.total_deductions,
      advanceRecovery: s.advance_recovery,
      adjustment: s.adjustment,
      net: s.net,
    })),
  );
  const acct = {
    EXPENSE: await ensureAccount(tx, '6500'),
    PAYABLE: await ensureAccount(tx, '2800'),
    DEDUCTIONS: await ensureAccount(tx, '2810'),
    ADVANCES: await ensureAccount(tx, '1700'),
  };
  const posted = await postJournal(tx, {
    journalDate: await journalDate(tx, run.period as string),
    sourceType: 'hr.payroll_run',
    sourceId: id,
    purpose: 'PAYROLL',
    narration: `Payroll ${run.run_no} for ${run.period}`,
    lines: lines.map((l) => ({
      accountId: acct[l.account],
      branchId: l.branchId,
      ...(l.debit ? { debit: l.debit } : {}),
      ...(l.credit ? { credit: l.credit } : {}),
    })),
  });
  const up = await tx.query(
    `UPDATE hr.payroll_run SET status = 'APPROVED', approved_by = $2, approved_at = now(), journal_id = $3, version = version + 1 WHERE id = $1 AND status = 'CALCULATED' RETURNING id`,
    [id, a.userId ?? null, posted.journalId],
  );
  if (!up.rows[0]) throw staleVersion(run.version as number);
  // advance recoveries and incentives used by this run
  for (const s of slips.rows) {
    const memo = (s.deductions as { code: string; advances?: { advanceId: string; amount: string }[] }[]).find((d) => d.code === 'ADVANCE_RECOVERY');
    for (const x of memo?.advances ?? []) {
      await tx.query(
        `INSERT INTO hr.advance_recovery (tenant_id, id, advance_id, payslip_id, amount, kind, recovered_on, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, 'PAYROLL', $5::date, $6)`,
        [uuidv7(), x.advanceId, s.id, x.amount, await journalDate(tx, run.period as string), a.userId ?? null],
      );
      await tx.query(
        `UPDATE hr.employee_advance SET recovered = recovered + $2::numeric, status = CASE WHEN recovered + $2::numeric >= amount THEN 'CLOSED' ELSE 'RECOVERING' END, version = version + 1 WHERE id = $1`,
        [x.advanceId, x.amount],
      );
    }
  }
  await tx.query(
    `UPDATE hr.incentive_calc SET status = 'IN_PAYROLL', payroll_run_id = $1 WHERE period = $2 AND status = 'APPROVED' AND payroll_run_id IS NULL AND employee_id IN (SELECT employee_id FROM hr.payslip WHERE run_id = $1)`,
    [id, run.period],
  );
  await audit(tx, 'hr.payroll.approve', 'hr.payroll_run', id, { journalId: posted.journalId, runNo: run.run_no });
  await emit(tx, 'hr.payroll_run', id, 'PayrollApproved', { runId: id, period: run.period, journalId: posted.journalId });
  return view(await loadRun(tx, id));
}

/**
 * Reverse an approved run: a linked reversing journal, the advance recoveries and incentives it used are given back, and the run is closed as REVERSED (a new run for the month can then be made).
 * Refused once any salary has been paid: pay-outs are not undone here.
 */
export async function reverseRun(tx: Tx, a: HrAccess, id: string, body: unknown): Promise<RunView> {
  const run = await loadRun(tx, id, true);
  assertRunInScope(a, run);
  if (run.status === 'REVERSED') return view(run);
  if (!['APPROVED', 'PAID'].includes(run.status as string)) throw new DomainError('INVALID_STATE', 'only an approved run can be reversed');
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  const paid = await tx.query(
    `SELECT 1 FROM hr.salary_payment sp JOIN hr.payslip p ON p.tenant_id = sp.tenant_id AND p.id = sp.payslip_id WHERE p.run_id = $1 LIMIT 1`,
    [id],
  );
  if (paid.rows[0]) throw new DomainError('PAYMENTS_EXIST', 'salary has already been paid against this run; it cannot be reversed here');
  const rev = await reverseJournal(tx, {
    sourceType: 'hr.payroll_run',
    sourceId: id,
    purpose: 'PAYROLL',
    reversePurpose: 'PAYROLL_REVERSAL',
    journalDate: await today(tx),
  });
  const rec = await tx.query(
    `SELECT advance_id::text, payslip_id::text, amount::text FROM hr.advance_recovery WHERE kind = 'PAYROLL' AND payslip_id IN (SELECT id FROM hr.payslip WHERE run_id = $1)`,
    [id],
  );
  for (const x of rec.rows) {
    await tx.query(
      `INSERT INTO hr.advance_recovery (tenant_id, id, advance_id, payslip_id, amount, kind, recovered_on, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, 'REVERSAL', $5::date, $6, $7)`,
      [uuidv7(), x.advance_id, x.payslip_id, x.amount, await today(tx), `run ${run.run_no} reversed`, a.userId ?? null],
    );
    await tx.query(
      `UPDATE hr.employee_advance SET recovered = recovered - $2::numeric, status = CASE WHEN recovered - $2::numeric <= 0 THEN 'OPEN' ELSE 'RECOVERING' END, version = version + 1 WHERE id = $1`,
      [x.advance_id, x.amount],
    );
  }
  await tx.query(`UPDATE hr.incentive_calc SET status = 'APPROVED', payroll_run_id = NULL WHERE payroll_run_id = $1`, [id]);
  await tx.query(
    `UPDATE hr.payroll_run SET status = 'REVERSED', reversal_journal_id = $2, reverse_reason = $3, reversed_by = $4, version = version + 1 WHERE id = $1`,
    [id, rev?.journalId ?? null, reason, a.userId ?? null],
  );
  await audit(tx, 'hr.payroll.reverse', 'hr.payroll_run', id, { reason });
  await emit(tx, 'hr.payroll_run', id, 'PayrollReversed', { runId: id, period: run.period });
  return view(await loadRun(tx, id));
}

/** The payroll register of a run for download (UC-217 acceptance). */
export async function runRegisterCsv(tx: Tx, a: HrAccess, id: string): Promise<string> {
  const run = await loadRun(tx, id);
  assertRunInScope(a, run);
  const cell = (v: unknown): string => {
    const s = String(v ?? '');
    const safe = /^[=+@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = await listSlipsOfRun(tx, id);
  const head = ['Employee', 'Name', 'Paid days', 'Gross', 'Deductions', 'Incentive', 'Advance recovery', 'Adjustment', 'Net'];
  return [
    head,
    ...rows.map((s) => [s.employeeCode, s.employeeName, s.paidDays, s.gross, s.totalDeductions, s.incentive, s.advanceRecovery, s.adjustment, s.net]),
  ]
    .map((r) => r.map(cell).join(','))
    .join('\n');
}
