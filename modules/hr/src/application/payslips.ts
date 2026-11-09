import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, can, emit, notFound } from './common.ts';
import type { HrAccess } from './common.ts';

// UC-218 payslips. They are generated when a run is calculated and published after approval. Salary data is restricted: a person with hr.salary.view or hr.payroll.pay sees every payslip of the
// branches in scope; an employee sees only their OWN published payslips of a run that has not been reversed. Every payslip read is logged (S01 section 7).

export interface PayslipView {
  id: string;
  slipNo: string;
  runId: string;
  runNo: string;
  period: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  designation: string | null;
  branchId: string;
  workingDays: string;
  paidDays: string;
  unpaidDays: string;
  earnings: { code: string; name: string; amount: string }[];
  deductions: { code: string; name: string; amount: string; memo?: boolean }[];
  incentive: string;
  advanceRecovery: string;
  adjustment: string;
  gross: string;
  totalDeductions: string;
  net: string;
  paidAmount: string;
  status: 'GENERATED' | 'PUBLISHED';
  runStatus: string;
}
const Q = `SELECT p.id::text, p.slip_no, p.run_id::text, r.run_no, r.status AS run_status, p.period, p.employee_id::text, e.code AS ecode, e.name AS ename, e.designation, e.user_id::text AS euser,
                  p.branch_id::text, p.working_days::text, p.paid_days::text, p.unpaid_days::text, p.earnings, p.deductions, p.incentive::text, p.advance_recovery::text, p.adjustment::text,
                  p.gross::text, p.total_deductions::text, p.net::text, p.paid_amount::text, p.status
             FROM hr.payslip p JOIN hr.payroll_run r ON r.tenant_id = p.tenant_id AND r.id = p.run_id JOIN hr.employee e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id`;
const view = (x: Record<string, unknown>): PayslipView => ({
  id: x.id as string,
  slipNo: x.slip_no as string,
  runId: x.run_id as string,
  runNo: x.run_no as string,
  period: x.period as string,
  employeeId: x.employee_id as string,
  employeeCode: x.ecode as string,
  employeeName: x.ename as string,
  designation: (x.designation as string | null) ?? null,
  branchId: x.branch_id as string,
  workingDays: x.working_days as string,
  paidDays: x.paid_days as string,
  unpaidDays: x.unpaid_days as string,
  earnings: (x.earnings as PayslipView['earnings']) ?? [],
  deductions: (x.deductions as PayslipView['deductions']) ?? [],
  incentive: x.incentive as string,
  advanceRecovery: x.advance_recovery as string,
  adjustment: x.adjustment as string,
  gross: x.gross as string,
  totalDeductions: x.total_deductions as string,
  net: x.net as string,
  paidAmount: x.paid_amount as string,
  status: x.status as PayslipView['status'],
  runStatus: x.run_status as string,
});
/** May the caller see every payslip of the branches in scope (HR / finance), not only their own? */
const seesAll = (a: HrAccess): boolean => can(a, 'hr.salary.view') || can(a, 'hr.payroll.pay');

/** Payslips of a month; the self-service caller gets only their own published ones. */
export async function listPayslips(tx: Tx, a: HrAccess, f: { period?: string; employeeId?: string; runId?: string } = {}): Promise<PayslipView[]> {
  const own = !seesAll(a);
  if (own && !a.userId) return [];
  const r = await tx.query(
    `${Q} WHERE ($1::text IS NULL OR p.period = $1) AND ($2::uuid IS NULL OR p.employee_id = $2) AND ($3::uuid IS NULL OR p.run_id = $3)
        AND ($4::uuid[] IS NULL OR p.branch_id = ANY($4::uuid[]))
        AND (NOT $5::boolean OR (e.user_id = $6 AND p.status = 'PUBLISHED' AND r.status <> 'REVERSED')) ORDER BY p.period DESC, e.code LIMIT 500`,
    [f.period ?? null, f.employeeId ?? null, f.runId ?? null, a.scope.length > 0 && !own ? [...a.scope] : null, own, a.userId ?? null],
  );
  return r.rows.map(view);
}

/** One payslip. The owner can open only a published one; anyone else needs the salary permission and the branch. The read is logged. */
export async function getPayslip(tx: Tx, a: HrAccess, id: string): Promise<PayslipView> {
  assertId(id, 'payslip');
  const r = await tx.query(`${Q} WHERE p.id = $1`, [id]);
  const x = r.rows[0];
  if (!x) throw notFound('payslip');
  const isOwner = !!a.userId && x.euser === a.userId;
  if (seesAll(a)) {
    if (a.scope.length > 0 && !a.scope.includes(x.branch_id as string) && !isOwner) throw notFound('payslip');
  } else if (!(isOwner && x.status === 'PUBLISHED' && x.run_status !== 'REVERSED')) throw notFound('payslip');
  await tx.query(`INSERT INTO hr.payslip_access (tenant_id, id, payslip_id, user_id) VALUES (shared.current_tenant(), $1, $2, $3)`, [
    uuidv7(),
    id,
    a.userId ?? null,
  ]);
  return view(x);
}

/** Publish the payslips of an approved run so employees can see them (UC-218). Idempotent. */
export async function publishRun(tx: Tx, a: HrAccess, runId: string): Promise<{ runId: string; published: number }> {
  assertId(runId, 'payroll run');
  const run = await tx.query(`SELECT status, branch_id::text FROM hr.payroll_run WHERE id = $1`, [runId]);
  if (!run.rows[0]) throw notFound('payroll run');
  if (a.scope.length > 0 && !(run.rows[0].branch_id && a.scope.includes(run.rows[0].branch_id)))
    throw new DomainError('FORBIDDEN', 'the payroll run is outside your branches');
  if (!['APPROVED', 'PAID'].includes(run.rows[0].status)) throw new DomainError('INVALID_STATE', 'payslips are published after the run is approved');
  const u = await tx.query(`UPDATE hr.payslip SET status = 'PUBLISHED', published_at = now() WHERE run_id = $1 AND status = 'GENERATED' RETURNING id`, [runId]);
  await audit(tx, 'hr.payslip.publish', 'hr.payroll_run', runId, { published: u.rows.length });
  if (u.rows.length) await emit(tx, 'hr.payroll_run', runId, 'PayslipsPublished', { runId, count: u.rows.length });
  return { runId, published: u.rows.length };
}

export async function payslipAccessLog(tx: Tx, payslipId: string): Promise<{ userId: string | null; at: string }[]> {
  assertId(payslipId, 'payslip');
  const r = await tx.query(`SELECT user_id::text, at FROM hr.payslip_access WHERE payslip_id = $1 ORDER BY at DESC LIMIT 200`, [payslipId]);
  return r.rows.map((x) => ({ userId: x.user_id ?? null, at: (x.at as Date).toISOString() }));
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** A printable payslip (plain HTML, every value escaped; PDF generation is a separate worker, S01 section 8). */
export function renderPayslipHtml(p: PayslipView): string {
  const rows = (xs: { name: string; amount: string }[]): string =>
    xs.map((x) => `<tr><td>${esc(x.name)}</td><td class="n">${esc(x.amount)}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Payslip ${esc(p.slipNo)}</title><style>body{font:14px sans-serif;max-width:640px;margin:24px auto}table{width:100%;border-collapse:collapse}td,th{padding:4px 8px;border-bottom:1px solid #ddd;text-align:left}.n{text-align:right}h1{font-size:18px}</style></head><body>
<h1>Payslip ${esc(p.slipNo)} - ${esc(p.period)}</h1><p>${esc(p.employeeCode)} ${esc(p.employeeName)}${p.designation ? `, ${esc(p.designation)}` : ''}<br>Paid days ${esc(p.paidDays)} of ${esc(p.workingDays)} working days (unpaid ${esc(p.unpaidDays)})</p>
<table><tr><th>Earnings</th><th class="n">Amount</th></tr>${rows(p.earnings)}${dec0(p.incentive) ? `<tr><td>Incentive</td><td class="n">${esc(p.incentive)}</td></tr>` : ''}<tr><th>Gross</th><th class="n">${esc(p.gross)}</th></tr></table>
<table><tr><th>Deductions</th><th class="n">Amount</th></tr>${rows(p.deductions.filter((d) => !d.memo))}${dec0(p.advanceRecovery) ? `<tr><td>Advance recovery</td><td class="n">${esc(p.advanceRecovery)}</td></tr>` : ''}${dec0(p.adjustment) ? `<tr><td>Adjustment</td><td class="n">${esc(p.adjustment)}</td></tr>` : ''}</table>
<h1>Net pay ${esc(p.net)}</h1></body></html>`;
}
const dec0 = (v: string): boolean => Number(v) !== 0;
