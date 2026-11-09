import { DomainError, Reader, add, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { requireEnabledPaymentMode } from '#org';
import { ensureAccount, postJournal } from '#finance';
import { assertId, audit, emit, notFound, today } from './common.ts';
import type { HrAccess } from './common.ts';

// UC-218 salary payments. A payment is a row (so a partial payment is a second row) and one journal: Dr salary payable, Cr the payment mode's ledger (M03). When every payslip of an approved run is
// paid in full the run becomes PAID. A bank file (CSV) can be exported for the accountant; account numbers are decrypted only through the function the API layer hands in.

export interface PaymentView {
  id: string;
  payslipId: string;
  amount: string;
  mode: string;
  reference: string | null;
  paidOn: string;
}
export async function recordPayment(
  tx: Tx,
  a: HrAccess,
  payslipId: string,
  body: unknown,
): Promise<{ payment: PaymentView; payslipPaid: string; payslipNet: string; runStatus: string }> {
  assertId(payslipId, 'payslip');
  const r = new Reader(body, ['amount', 'mode', 'reference', 'paidOn']);
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true });
  const mode = r.str('mode', { min: 2, max: 40, required: true, upper: true });
  const reference = r.str('reference', { max: 100, nullable: true });
  const paidOn = r.date('paidOn');
  r.done();
  const p = await tx.query(
    `SELECT p.id::text, p.run_id::text, p.net::text, p.paid_amount::text, p.branch_id::text, p.slip_no, r.status AS run_status FROM hr.payslip p JOIN hr.payroll_run r ON r.tenant_id = p.tenant_id AND r.id = p.run_id
      WHERE p.id = $1 FOR UPDATE OF p`,
    [payslipId],
  );
  const s = p.rows[0];
  if (!s) throw notFound('payslip');
  if (a.scope.length > 0 && !a.scope.includes(s.branch_id)) throw notFound('payslip');
  if (!['APPROVED', 'PAID'].includes(s.run_status)) throw new DomainError('INVALID_STATE', 'salary is paid only after the payroll run is approved');
  const left = sub(dec(s.net), dec(s.paid_amount));
  if (dec(amount!) > left) throw new DomainError('OVERPAYMENT', `only ${toFixed(left, 2)} of the net pay is left to pay`, { left: toFixed(left, 2) });
  const day = paidOn ?? (await today(tx));
  if (day > (await today(tx)))
    throw new DomainError('VALIDATION_FAILED', 'paidOn: cannot be in the future', { errors: [{ field: 'paidOn', message: 'cannot be in the future' }] });
  const pm = await requireEnabledPaymentMode(tx, mode!);
  const payId = uuidv7();
  const posted = await postJournal(tx, {
    journalDate: day,
    sourceType: 'hr.salary_payment',
    sourceId: payId,
    purpose: 'SALARY_PAYMENT',
    narration: `Salary ${s.slip_no}`,
    lines: [
      { accountId: await ensureAccount(tx, '2800'), debit: amount!, branchId: s.branch_id },
      { accountId: pm.ledgerAccountId, credit: amount!, branchId: s.branch_id },
    ],
  });
  await tx.query(
    `INSERT INTO hr.salary_payment (tenant_id, id, payslip_id, amount, mode, reference, paid_on, journal_id, paid_by) VALUES (shared.current_tenant(), $1, $2, $3::numeric, $4, $5, $6::date, $7, $8)`,
    [payId, payslipId, amount, mode, reference ?? null, day, posted.journalId, a.userId ?? null],
  );
  const paid = toFixed(add(dec(s.paid_amount), dec(amount!)), 2);
  await tx.query(`UPDATE hr.payslip SET paid_amount = $2::numeric WHERE id = $1`, [payslipId, paid]);
  const open = await tx.query(`SELECT 1 FROM hr.payslip WHERE run_id = $1 AND net > paid_amount LIMIT 1`, [s.run_id]);
  let runStatus = s.run_status as string;
  if (!open.rows[0] && runStatus === 'APPROVED') {
    await tx.query(`UPDATE hr.payroll_run SET status = 'PAID', version = version + 1 WHERE id = $1`, [s.run_id]);
    runStatus = 'PAID';
  }
  await audit(tx, 'hr.salary.pay', 'hr.salary_payment', payId, { payslipId, mode });
  await emit(tx, 'hr.salary_payment', payId, 'SalaryPaid', { payslipId, runId: s.run_id });
  return {
    payment: { id: payId, payslipId, amount: amount!, mode: mode!, reference: reference ?? null, paidOn: day },
    payslipPaid: paid,
    payslipNet: s.net,
    runStatus,
  };
}

export async function listPayments(tx: Tx, f: { runId?: string; payslipId?: string } = {}): Promise<PaymentView[]> {
  const r = await tx.query(
    `SELECT sp.id::text, sp.payslip_id::text, sp.amount::text, sp.mode, sp.reference, to_char(sp.paid_on,'YYYY-MM-DD') AS d FROM hr.salary_payment sp JOIN hr.payslip p ON p.tenant_id = sp.tenant_id AND p.id = sp.payslip_id
      WHERE ($1::uuid IS NULL OR p.run_id = $1) AND ($2::uuid IS NULL OR sp.payslip_id = $2) ORDER BY sp.paid_on DESC, sp.created_at DESC LIMIT 500`,
    [f.runId ?? null, f.payslipId ?? null],
  );
  return r.rows.map((x) => ({ id: x.id, payslipId: x.payslip_id, amount: x.amount, mode: x.mode, reference: x.reference ?? null, paidOn: x.d }));
}

const cell = (v: unknown): string => {
  const s = String(v ?? '');
  const safe = /^[=+@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
/**
 * Bank file for an approved run: one row per payslip with something left to pay. `decrypt` turns the stored encrypted account number into text (the API layer owns the key); without it only the last four
 * characters are written, so the file is a checklist rather than a payable instruction.
 */
export async function bankFileCsv(
  tx: Tx,
  a: HrAccess,
  runId: string,
  decrypt?: (enc: Buffer) => string,
): Promise<{ csv: string; rows: number; masked: boolean }> {
  assertId(runId, 'payroll run');
  const run = await tx.query(`SELECT status, run_no, branch_id::text FROM hr.payroll_run WHERE id = $1`, [runId]);
  if (!run.rows[0]) throw notFound('payroll run');
  if (!['APPROVED', 'PAID'].includes(run.rows[0].status)) throw new DomainError('INVALID_STATE', 'the bank file is made for an approved run');
  if (a.scope.length > 0 && !(run.rows[0].branch_id && a.scope.includes(run.rows[0].branch_id)))
    throw new DomainError('FORBIDDEN', 'the payroll run is outside your branches');
  const r = await tx.query(
    `SELECT e.code, e.name, e.bank_name, e.bank_ifsc, e.bank_holder, e.bank_last4, e.bank_enc, (p.net - p.paid_amount)::text AS due, p.slip_no
       FROM hr.payslip p JOIN hr.employee e ON e.tenant_id = p.tenant_id AND e.id = p.employee_id WHERE p.run_id = $1 AND p.net > p.paid_amount ORDER BY e.code`,
    [runId],
  );
  const head = ['Employee', 'Name', 'Beneficiary', 'Bank', 'IFSC', 'Account', 'Amount', 'Reference'];
  const rows = r.rows.map((x) => [
    x.code,
    x.name,
    x.bank_holder ?? x.name,
    x.bank_name ?? '',
    x.bank_ifsc ?? '',
    decrypt && x.bank_enc ? decrypt(x.bank_enc as Buffer) : x.bank_last4 ? `XXXX${x.bank_last4}` : '',
    x.due,
    x.slip_no,
  ]);
  await audit(tx, 'hr.bankfile.export', 'hr.payroll_run', runId, { rows: rows.length, masked: !decrypt });
  return { csv: [head, ...rows].map((l) => l.map(cell).join(',')).join('\n'), rows: rows.length, masked: !decrypt };
}
