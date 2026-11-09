import { DomainError, Reader, add, dec, ratio, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { ensureAccount, postJournal } from '#finance';
import { PERIOD_RE } from '../domain/hr.ts';
import { assertId, audit, emit, fieldError, notFound, nextNo, scopeSql, staleVersion, today } from './common.ts';
import type { HrAccess } from './common.ts';
import { getEmployee } from './employees.ts';

// UC-221 advances and recovery. An advance is requested with a recovery plan (installments from a month), approved by a DIFFERENT person (service and database) and paid out through one journal
// (Dr Employee advances 1700, Cr cash or bank). Payroll deducts the installment automatically and records it through recordRecovery; the net-pay floor is the payroll's job (it may deduct less). An early
// repayment is a journal too (Dr cash or bank, Cr 1700). The ledger of an advance lists every recovery.

export interface AdvanceView {
  id: string;
  advanceNo: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  branchId: string;
  amount: string;
  issuedOn: string;
  installments: number;
  installmentAmount: string;
  startPeriod: string;
  recovered: string;
  balance: string;
  status: string;
  reason: string | null;
  requestedBy: string | null;
  approvedBy: string | null;
  version: number;
  recoveries?: { id: string; amount: string; kind: string; recoveredOn: string; payslipId: string | null; note: string | null }[];
}
const COLS = `a.id::text, a.advance_no, a.employee_id::text, e.code, e.name, e.branch_id::text, a.amount::text, to_char(a.issued_on,'YYYY-MM-DD') AS d, a.installments, a.installment_amount::text, a.start_period,
  a.recovered::text, (a.amount - a.recovered)::text AS balance, a.status, a.reason, a.requested_by::text, a.approved_by::text, a.version`;
const FROM = `FROM hr.employee_advance a JOIN hr.employee e ON e.tenant_id = a.tenant_id AND e.id = a.employee_id`;
const view = (r: Record<string, unknown>): AdvanceView => ({
  id: r.id as string,
  advanceNo: r.advance_no as string,
  employeeId: r.employee_id as string,
  employeeCode: r.code as string,
  employeeName: r.name as string,
  branchId: r.branch_id as string,
  amount: r.amount as string,
  issuedOn: r.d as string,
  installments: r.installments as number,
  installmentAmount: r.installment_amount as string,
  startPeriod: r.start_period as string,
  recovered: r.recovered as string,
  balance: r.balance as string,
  status: r.status as string,
  reason: (r.reason as string | null) ?? null,
  requestedBy: (r.requested_by as string | null) ?? null,
  approvedBy: (r.approved_by as string | null) ?? null,
  version: r.version as number,
});

export async function listAdvances(tx: Tx, a: HrAccess, f: { employeeId?: string; status?: string } = {}): Promise<AdvanceView[]> {
  const sc = scopeSql('e.branch_id', 3, a.scope);
  const r = await tx.query(
    `SELECT ${COLS} ${FROM} WHERE ($1::uuid IS NULL OR a.employee_id = $1) AND ($2::text IS NULL OR a.status = $2)${sc.sql} ORDER BY a.issued_on DESC, a.advance_no DESC LIMIT 300`,
    [f.employeeId ?? null, f.status?.toUpperCase() ?? null, ...sc.params],
  );
  return r.rows.map(view);
}
export async function getAdvance(tx: Tx, a: HrAccess, id: string): Promise<AdvanceView> {
  assertId(id, 'advance');
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE a.id = $1`, [id]);
  if (!r.rows[0] || (a.scope.length > 0 && !a.scope.includes(r.rows[0].branch_id as string))) throw notFound('advance');
  const rec = await tx.query(
    `SELECT id::text, amount::text, kind, to_char(recovered_on,'YYYY-MM-DD') AS d, payslip_id::text, note FROM hr.advance_recovery WHERE advance_id = $1 ORDER BY recovered_on, created_at`,
    [id],
  );
  return {
    ...view(r.rows[0]),
    recoveries: rec.rows.map((x) => ({ id: x.id, amount: x.amount, kind: x.kind, recoveredOn: x.d, payslipId: x.payslip_id ?? null, note: x.note ?? null })),
  };
}

/** Request an advance (a plan, not money yet). The installment is the amount split evenly, rounded up to the paisa; the last one is whatever is left. */
export async function requestAdvance(tx: Tx, a: HrAccess, body: unknown): Promise<AdvanceView> {
  const r = new Reader(body, ['employeeId', 'amount', 'issuedOn', 'installments', 'startPeriod', 'reason']);
  const employeeId = r.uuid('employeeId', { required: true });
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true, max: '10000000' });
  const issuedOn = r.date('issuedOn');
  const n = r.int('installments', 1, 60);
  const start = r.str('startPeriod', { min: 7, max: 7, required: true, pattern: PERIOD_RE, msg: 'must be a month as YYYY-MM' });
  const reason = r.str('reason', { max: 300, nullable: true });
  r.done();
  const emp = await getEmployee(tx, a, employeeId!);
  if (emp.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'an exited employee cannot take an advance');
  const t = await today(tx);
  if (issuedOn && issuedOn > t) throw fieldError('issuedOn', 'cannot be in the future');
  const count = n ?? 1;
  const per = ratio(dec(amount!), dec('1'), dec(String(count)));
  const cents = (per * 100n) / 10n ** 9n;
  const inst = toFixed(((per * 100n) % 10n ** 9n === 0n ? cents : cents + 1n) * 10n ** 7n, 2);
  const id = uuidv7();
  const no = await nextNo(tx, 'ADVANCE', 'ADV');
  await tx.query(
    `INSERT INTO hr.employee_advance (tenant_id, id, advance_no, employee_id, amount, issued_on, installments, installment_amount, start_period, reason, requested_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::date, $6, $7::numeric, $8, $9, $10)`,
    [id, no, employeeId, amount, issuedOn ?? t, count, inst, start, reason ?? null, a.userId ?? null],
  );
  await audit(tx, 'hr.advance.request', 'hr.employee_advance', id, { advanceNo: no, amount });
  return getAdvance(tx, a, id);
}

async function payAccount(tx: Tx, paymentAccountId: string | null | undefined): Promise<{ accountId?: string; accountCode?: string }> {
  if (!paymentAccountId) return { accountCode: '1010' };
  const ok = await tx.query(`SELECT 1 FROM finance.account WHERE id = $1 AND active`, [paymentAccountId]);
  if (!ok.rows[0]) throw fieldError('paymentAccountId', 'account not found or not active');
  return { accountId: paymentAccountId };
}

/** Approve and pay out: a different person, one journal. */
export async function approveAdvance(tx: Tx, a: HrAccess, id: string, body: unknown): Promise<AdvanceView> {
  const cur = await getAdvance(tx, a, id);
  const r = new Reader(body ?? {}, ['paymentAccountId', 'expectedVersion']);
  const payId = r.uuid('paymentAccountId', { nullable: true });
  r.done();
  if (cur.status !== 'PENDING') throw new DomainError('INVALID_STATE', `the advance is ${cur.status.toLowerCase()}`);
  if (a.userId && cur.requestedBy === a.userId) throw new DomainError('SELF_APPROVAL', 'you cannot approve an advance you requested');
  const emp = await tx.query(`SELECT user_id::text FROM hr.employee WHERE id = $1`, [cur.employeeId]);
  if (a.userId && emp.rows[0]?.user_id === a.userId) throw new DomainError('SELF_APPROVAL', 'you cannot approve your own advance');
  const pay = await payAccount(tx, payId);
  const adv = await ensureAccount(tx, '1700');
  const { journalId } = await postJournal(tx, {
    journalDate: cur.issuedOn,
    sourceType: 'hr.employee_advance',
    sourceId: id,
    purpose: 'ADVANCE_PAYOUT',
    narration: `Advance ${cur.advanceNo} to ${cur.employeeCode}`,
    lines: [
      { accountId: adv, debit: cur.amount, branchId: cur.branchId },
      { ...pay, credit: cur.amount, branchId: cur.branchId },
    ],
  });
  const u = await tx.query(
    `UPDATE hr.employee_advance SET status = 'OPEN', approved_by = $2, approved_at = now(), journal_id = $3, version = version + 1 WHERE id = $1 AND status = 'PENDING' RETURNING id`,
    [id, a.userId ?? null, journalId],
  );
  if (!u.rows[0]) throw staleVersion(cur.version);
  await audit(tx, 'hr.advance.approve', 'hr.employee_advance', id, { advanceNo: cur.advanceNo, journalId });
  await emit(tx, 'hr.employee_advance', id, 'AdvanceIssued', { advanceId: id, employeeId: cur.employeeId });
  return getAdvance(tx, a, id);
}
export async function cancelAdvance(tx: Tx, a: HrAccess, id: string): Promise<AdvanceView> {
  const cur = await getAdvance(tx, a, id);
  if (cur.status !== 'PENDING') throw new DomainError('INVALID_STATE', 'only an advance that is not yet paid can be cancelled');
  await tx.query(`UPDATE hr.employee_advance SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'hr.advance.cancel', 'hr.employee_advance', id);
  return getAdvance(tx, a, id);
}

/** What payroll should deduct from an employee for a month: for every open advance whose plan has started, the installment or what is left, whichever is smaller. */
export async function advanceDue(tx: Tx, employeeId: string, period: string): Promise<{ advanceId: string; advanceNo: string; due: string }[]> {
  const r = await tx.query(
    `SELECT id::text, advance_no, least(installment_amount, amount - recovered)::text AS due FROM hr.employee_advance
      WHERE employee_id = $1 AND status IN ('OPEN','RECOVERING') AND start_period <= $2 AND amount - recovered > 0 ORDER BY issued_on, advance_no`,
    [employeeId, period],
  );
  return r.rows.map((x) => ({ advanceId: x.id, advanceNo: x.advance_no, due: x.due }));
}
/** Payroll (or an early repayment) records money coming back. Never more than the balance. */
export async function recordRecovery(
  tx: Tx,
  advanceId: string,
  amount: string,
  kind: 'PAYROLL' | 'EARLY' | 'MANUAL',
  date: string,
  o: { payslipId?: string | null; note?: string | null; userId?: string | undefined } = {},
): Promise<void> {
  const cur = (await tx.query(`SELECT amount::text, recovered::text, status FROM hr.employee_advance WHERE id = $1 FOR UPDATE`, [advanceId])).rows[0];
  if (!cur) throw notFound('advance');
  if (!['OPEN', 'RECOVERING'].includes(cur.status)) throw new DomainError('INVALID_STATE', 'this advance is not being recovered');
  const left = sub(dec(cur.amount), dec(cur.recovered));
  if (dec(amount) > left) throw new DomainError('RECOVERY_EXCEEDS_BALANCE', `only ${toFixed(left, 2)} is left to recover`);
  const now = add(dec(cur.recovered), dec(amount));
  await tx.query(
    `INSERT INTO hr.advance_recovery (tenant_id, id, advance_id, payslip_id, amount, kind, recovered_on, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5, $6::date, $7, $8)`,
    [uuidv7(), advanceId, o.payslipId ?? null, amount, kind, date, o.note ?? null, o.userId ?? null],
  );
  const closed = now === dec(cur.amount);
  await tx.query(`UPDATE hr.employee_advance SET recovered = $2::numeric, status = $3, version = version + 1 WHERE id = $1`, [
    advanceId,
    toFixed(now, 4),
    closed ? 'CLOSED' : 'RECOVERING',
  ]);
  if (closed) await emit(tx, 'hr.employee_advance', advanceId, 'AdvanceRecovered', { advanceId });
}
/** A reversed payroll run gives the recovery back (a negative entry in the ledger, never an edit). */
export async function reverseRecovery(tx: Tx, payslipId: string, date: string, userId?: string): Promise<number> {
  const rows = await tx.query(`SELECT advance_id::text, amount::text FROM hr.advance_recovery WHERE payslip_id = $1 AND kind = 'PAYROLL'`, [payslipId]);
  for (const x of rows.rows) {
    await tx.query(
      `INSERT INTO hr.advance_recovery (tenant_id, id, advance_id, payslip_id, amount, kind, recovered_on, note, created_by) VALUES (shared.current_tenant(), $1, $2, NULL, $3::numeric, 'REVERSAL', $4::date, 'payroll run reversed', $5)`,
      [uuidv7(), x.advance_id, x.amount, date, userId ?? null],
    );
    await tx.query(
      `UPDATE hr.employee_advance SET recovered = greatest(recovered - $2::numeric, 0), status = CASE WHEN recovered - $2::numeric <= 0 THEN 'OPEN' ELSE 'RECOVERING' END, version = version + 1 WHERE id = $1`,
      [x.advance_id, x.amount],
    );
  }
  return rows.rows.length;
}

/** Early repayment in cash or bank: recovery plus its journal (Dr cash / bank, Cr 1700). */
export async function repayAdvance(tx: Tx, a: HrAccess, id: string, body: unknown): Promise<AdvanceView> {
  const cur = await getAdvance(tx, a, id);
  const r = new Reader(body, ['amount', 'date', 'paymentAccountId', 'note']);
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true });
  const date = r.date('date');
  const payId = r.uuid('paymentAccountId', { nullable: true });
  const note = r.str('note', { max: 300, nullable: true });
  r.done();
  const t = await today(tx);
  if (date && date > t) throw fieldError('date', 'cannot be in the future');
  const on = date ?? t;
  await recordRecovery(tx, id, amount!, 'EARLY', on, { note: note ?? null, userId: a.userId });
  const pay = await payAccount(tx, payId);
  const adv = await ensureAccount(tx, '1700');
  const seq = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM hr.advance_recovery WHERE advance_id = $1`, [id])).rows[0]!.n;
  await postJournal(tx, {
    journalDate: on,
    sourceType: 'hr.employee_advance',
    sourceId: uuidv7(),
    purpose: `ADVANCE_REPAY_${seq}`,
    narration: `Repayment of advance ${cur.advanceNo}`,
    lines: [
      { ...pay, debit: amount!, branchId: cur.branchId },
      { accountId: adv, credit: amount!, branchId: cur.branchId },
    ],
  });
  await audit(tx, 'hr.advance.repay', 'hr.employee_advance', id, { amount });
  return getAdvance(tx, a, id);
}

/** Outstanding advances of the employees in scope (the ledger screen's summary). */
export async function advanceSummary(tx: Tx, a: HrAccess): Promise<{ openCount: number; outstanding: string }> {
  const sc = scopeSql('e.branch_id', 1, a.scope);
  const r = await tx.query(
    `SELECT count(*)::int AS n, coalesce(sum(a.amount - a.recovered), 0)::text AS o ${FROM} WHERE a.status IN ('OPEN','RECOVERING')${sc.sql}`,
    [...sc.params],
  );
  return { openCount: r.rows[0]!.n, outstanding: r.rows[0]!.o };
}
