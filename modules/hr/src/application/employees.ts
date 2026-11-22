import { createHash } from 'node:crypto';
import { DomainError, MOBILE_MESSAGE, MOBILE_PATTERN, Reader, normalizeMobile, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { deactivateUser } from '#identity';
import { assertBranchActive } from '#org';
import { last4, maskTail } from '../domain/hr.ts';
import {
  assertBranchInScope,
  assertId,
  audit,
  can,
  cipherNotConfigured,
  emit,
  fieldError,
  inScope,
  nextNo,
  notFound,
  scopeSql,
  staleVersion,
  today,
} from './common.ts';
import type { HrAccess, HrCipher } from './common.ts';

// UC-213 employee master. Bank and ID numbers are encrypted (the key lives outside the database) and only the last four characters are ever returned. Salary and bank details are shown only to a
// caller holding hr.salary.view; everyone else gets the employee without them. An exit sets the last working day and deactivates the linked system user.

export interface EmployeeView {
  id: string;
  code: string;
  branchId: string;
  branchName: string | null;
  name: string;
  designation: string | null;
  department: string | null;
  joinDate: string;
  exitDate: string | null;
  exitReason: string | null;
  status: 'ACTIVE' | 'ON_LEAVE' | 'EXITED';
  employmentType: string;
  mobile: string | null;
  email: string | null;
  address: string | null;
  emergencyName: string | null;
  emergencyMobile: string | null;
  userId: string | null;
  geoConsent: boolean;
  version: number;
  /** Restricted: only with hr.salary.view. */
  idProofType?: string | null;
  idProofMasked?: string | null;
  bank?: { name: string | null; ifsc: string | null; holder: string | null; accountMasked: string | null };
}

const COLS = `e.id::text, e.code, e.branch_id::text, b.name AS branch_name, e.name, e.designation, e.department, to_char(e.join_date,'YYYY-MM-DD') AS jd, to_char(e.exit_date,'YYYY-MM-DD') AS ed,
  e.exit_reason, e.status, e.employment_type, e.mobile, e.email, e.address, e.emergency_name, e.emergency_mobile, e.user_id::text, e.geo_consent, e.version,
  e.id_proof_type, e.id_proof_last4, e.bank_name, e.bank_ifsc, e.bank_holder, e.bank_last4`;
const FROM = `FROM hr.employee e JOIN org.branch b ON b.tenant_id = e.tenant_id AND b.id = e.branch_id`;

function view(r: Record<string, unknown>, restricted: boolean): EmployeeView {
  const v: EmployeeView = {
    id: r.id as string,
    code: r.code as string,
    branchId: r.branch_id as string,
    branchName: (r.branch_name as string | null) ?? null,
    name: r.name as string,
    designation: (r.designation as string | null) ?? null,
    department: (r.department as string | null) ?? null,
    joinDate: r.jd as string,
    exitDate: (r.ed as string | null) ?? null,
    exitReason: (r.exit_reason as string | null) ?? null,
    status: r.status as EmployeeView['status'],
    employmentType: r.employment_type as string,
    mobile: (r.mobile as string | null) ?? null,
    email: (r.email as string | null) ?? null,
    address: (r.address as string | null) ?? null,
    emergencyName: (r.emergency_name as string | null) ?? null,
    emergencyMobile: (r.emergency_mobile as string | null) ?? null,
    userId: (r.user_id as string | null) ?? null,
    geoConsent: r.geo_consent as boolean,
    version: r.version as number,
  };
  if (restricted) {
    v.idProofType = (r.id_proof_type as string | null) ?? null;
    v.idProofMasked = maskTail((r.id_proof_last4 as string | null) ?? null);
    v.bank = {
      name: (r.bank_name as string | null) ?? null,
      ifsc: (r.bank_ifsc as string | null) ?? null,
      holder: (r.bank_holder as string | null) ?? null,
      accountMasked: maskTail((r.bank_last4 as string | null) ?? null),
    };
  }
  return v;
}

export async function listEmployees(tx: Tx, a: HrAccess, f: { branchId?: string; status?: string; q?: string; limit?: number } = {}): Promise<EmployeeView[]> {
  const sc = scopeSql('e.branch_id', 4, a.scope);
  const r = await tx.query(
    `SELECT ${COLS} ${FROM} WHERE ($1::uuid IS NULL OR e.branch_id = $1) AND ($2::text IS NULL OR e.status = $2)
       AND ($3::text IS NULL OR e.name ILIKE '%' || $3 || '%' OR e.code ILIKE '%' || $3 || '%')${sc.sql} ORDER BY e.code LIMIT ${Math.min(Math.max(f.limit ?? 200, 1), 500)}`,
    [f.branchId ?? null, f.status?.toUpperCase() ?? null, f.q ?? null, ...sc.params],
  );
  const restricted = can(a, 'hr.salary.view');
  return r.rows.map((x) => view(x, restricted));
}
export async function getEmployee(tx: Tx, a: HrAccess, id: string): Promise<EmployeeView> {
  assertId(id, 'employee');
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE e.id = $1`, [id]);
  if (!r.rows[0] || !inScope(a.scope, r.rows[0].branch_id as string)) throw notFound('employee');
  return view(r.rows[0], can(a, 'hr.salary.view'));
}
/** The employee record of the signed-in user (self-service: check-in, leave, payslips). */
export async function employeeOfUser(tx: Tx, userId: string | undefined): Promise<EmployeeView> {
  if (!userId) throw new DomainError('FORBIDDEN', 'your login is not linked to an employee record');
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE e.user_id = $1`, [userId]);
  if (!r.rows[0]) throw new DomainError('FORBIDDEN', 'your login is not linked to an employee record');
  return view(r.rows[0], false);
}

const FIELDS = [
  'branchId',
  'name',
  'designation',
  'department',
  'joinDate',
  'employmentType',
  'mobile',
  'email',
  'address',
  'idProofType',
  'idProofNumber',
  'bankName',
  'bankIfsc',
  'bankHolder',
  'bankAccountNumber',
  'emergencyName',
  'emergencyMobile',
  'userId',
] as const;
const mobileOpts = { max: 20, nullable: true, normalize: normalizeMobile, pattern: MOBILE_PATTERN, msg: MOBILE_MESSAGE } as const;

function parse(body: unknown, create: boolean) {
  const r = new Reader(body, [...FIELDS, ...(create ? [] : ['expectedVersion'])]);
  const need = create;
  const p = {
    branchId: r.uuid('branchId', { required: need }),
    name: r.str('name', { min: 2, max: 120, required: need }),
    designation: r.str('designation', { max: 80, nullable: true }),
    department: r.str('department', { max: 80, nullable: true }),
    joinDate: r.date('joinDate', { required: need }),
    employmentType: r.oneOf('employmentType', ['PERMANENT', 'CONTRACT', 'DAILY_WAGE'] as const),
    mobile: r.str('mobile', mobileOpts),
    email: r.str('email', { max: 150, nullable: true, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, msg: 'is not a valid email address' }),
    address: r.str('address', { max: 400, nullable: true }),
    idProofType: r.oneOf('idProofType', ['AADHAAR', 'PAN', 'VOTER', 'DRIVING', 'PASSPORT', 'OTHER'] as const),
    idProofNumber: r.str('idProofNumber', { min: 4, max: 30, nullable: true, pattern: /^[A-Za-z0-9 -]+$/, msg: 'letters, digits, space and dash only' }),
    bankName: r.str('bankName', { max: 100, nullable: true }),
    bankIfsc: r.str('bankIfsc', {
      max: 20,
      nullable: true,
      upper: true,
      pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/,
      msg: 'is not a valid IFSC code: it has 11 characters (4 letters, the digit 0, then 6 letters or digits), for example SBIN0001234',
    }),
    bankHolder: r.str('bankHolder', { max: 120, nullable: true }),
    bankAccountNumber: r.str('bankAccountNumber', { min: 6, max: 24, nullable: true, pattern: /^[0-9 ]+$/, msg: 'digits only' }),
    emergencyName: r.str('emergencyName', { max: 120, nullable: true }),
    emergencyMobile: r.str('emergencyMobile', mobileOpts),
    userId: r.uuid('userId', { nullable: true }),
  };
  if (p.bankAccountNumber && !p.bankIfsc && create) r.fail('bankIfsc', 'is required with a bank account number');
  r.done();
  return p;
}

/** Bank and ID-proof fields are salary data: setting them needs hr.salary.view, the same permission that lets a person see them. */
const SALARY_FIELDS = ['idProofType', 'idProofNumber', 'bankName', 'bankIfsc', 'bankHolder', 'bankAccountNumber'] as const;
function assertMaySetSalaryData(a: HrAccess, p: Record<string, unknown>): void {
  if (!can(a, 'hr.salary.view') && SALARY_FIELDS.some((k) => p[k] !== undefined))
    throw new DomainError('FORBIDDEN', 'bank and ID details can be changed only with the hr.salary.view permission');
}

async function checkUserLink(tx: Tx, userId: string, selfId: string | null): Promise<void> {
  const u = await tx.query(`SELECT 1 FROM identity.user_account WHERE id = $1`, [userId]);
  if (!u.rows[0]) throw fieldError('userId', 'user not found');
  const used = await tx.query(`SELECT code FROM hr.employee WHERE user_id = $1 AND ($2::uuid IS NULL OR id <> $2)`, [userId, selfId]);
  if (used.rows[0]) throw new DomainError('DUPLICATE', `this user is already linked to ${used.rows[0].code}`);
}

export async function createEmployee(tx: Tx, a: HrAccess, cipher: HrCipher | null, body: unknown): Promise<EmployeeView> {
  const p = parse(body, true);
  assertMaySetSalaryData(a, p);
  assertBranchInScope(a, p.branchId);
  await assertBranchActive(tx, p.branchId!);
  if ((p.idProofNumber || p.bankAccountNumber) && !cipher) throw cipherNotConfigured();
  if (p.userId) await checkUserLink(tx, p.userId, null);
  if (p.mobile) {
    const dup = await tx.query(`SELECT code FROM hr.employee WHERE mobile = $1 AND status <> 'EXITED'`, [p.mobile]);
    if (dup.rows[0]) throw new DomainError('DUPLICATE', `the mobile number already belongs to ${dup.rows[0].code}`);
  }
  const id = uuidv7();
  const code = await nextNo(tx, 'EMPLOYEE', 'EMP');
  await tx.query(
    `INSERT INTO hr.employee (tenant_id, id, code, branch_id, name, designation, department, join_date, employment_type, mobile, email, address, id_proof_type, id_proof_last4, id_proof_enc,
        bank_name, bank_ifsc, bank_holder, bank_last4, bank_enc, emergency_name, emergency_mobile, user_id, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
    [
      id,
      code,
      p.branchId,
      p.name,
      p.designation ?? null,
      p.department ?? null,
      p.joinDate,
      p.employmentType ?? 'PERMANENT',
      p.mobile ?? null,
      p.email ?? null,
      p.address ?? null,
      p.idProofType ?? null,
      p.idProofNumber ? last4(p.idProofNumber) : null,
      p.idProofNumber ? cipher!.encrypt(Buffer.from(p.idProofNumber, 'utf8')) : null,
      p.bankName ?? null,
      p.bankIfsc ?? null,
      p.bankHolder ?? null,
      p.bankAccountNumber ? last4(p.bankAccountNumber) : null,
      p.bankAccountNumber ? cipher!.encrypt(Buffer.from(p.bankAccountNumber.replace(/\s+/g, ''), 'utf8')) : null,
      p.emergencyName ?? null,
      p.emergencyMobile ?? null,
      p.userId ?? null,
      a.userId ?? null,
    ],
  );
  await audit(tx, 'hr.employee.create', 'hr.employee', id, { code, branchId: p.branchId });
  await emit(tx, 'hr.employee', id, 'EmployeeRegistered', { employeeId: id, code, branchId: p.branchId });
  return getEmployee(tx, { ...a, perms: [...a.perms, 'hr.salary.view'] }, id);
}

export async function updateEmployee(tx: Tx, a: HrAccess, cipher: HrCipher | null, id: string, body: unknown, expectedVersion: number): Promise<EmployeeView> {
  const cur = await getEmployee(tx, a, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'an exited employee cannot be changed');
  const p = parse(body, false);
  assertMaySetSalaryData(a, p);
  if (p.branchId) {
    assertBranchInScope(a, p.branchId);
    await assertBranchActive(tx, p.branchId);
  }
  if ((p.idProofNumber || p.bankAccountNumber) && !cipher) throw cipherNotConfigured();
  if (p.userId) await checkUserLink(tx, p.userId, id);
  const sets: string[] = [];
  const params: unknown[] = [id];
  const set = (col: string, v: unknown, cast = ''): void => {
    params.push(v);
    sets.push(`${col} = $${params.length}${cast}`);
  };
  const plain: [string, unknown][] = [
    ['branch_id', p.branchId],
    ['name', p.name],
    ['designation', p.designation],
    ['department', p.department],
    ['employment_type', p.employmentType],
    ['mobile', p.mobile],
    ['email', p.email],
    ['address', p.address],
    ['id_proof_type', p.idProofType],
    ['bank_name', p.bankName],
    ['bank_ifsc', p.bankIfsc],
    ['bank_holder', p.bankHolder],
    ['emergency_name', p.emergencyName],
    ['emergency_mobile', p.emergencyMobile],
    ['user_id', p.userId],
  ];
  for (const [c, v] of plain) if (v !== undefined) set(c, v);
  if (p.joinDate) set('join_date', p.joinDate, '::date');
  if (p.idProofNumber !== undefined) {
    set('id_proof_last4', p.idProofNumber ? last4(p.idProofNumber) : null);
    set('id_proof_enc', p.idProofNumber ? cipher!.encrypt(Buffer.from(p.idProofNumber, 'utf8')) : null);
  }
  if (p.bankAccountNumber !== undefined) {
    set('bank_last4', p.bankAccountNumber ? last4(p.bankAccountNumber) : null);
    set('bank_enc', p.bankAccountNumber ? cipher!.encrypt(Buffer.from(p.bankAccountNumber.replace(/\s+/g, ''), 'utf8')) : null);
  }
  if (!sets.length) return cur;
  params.push(expectedVersion);
  const u = await tx.query(
    `UPDATE hr.employee SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1 AND version = $${params.length} RETURNING id`,
    params,
  );
  if (!u.rows[0]) throw staleVersion((await getEmployee(tx, a, id)).version);
  // names the fields, never their values
  await audit(tx, 'hr.employee.update', 'hr.employee', id, {
    fields: Object.entries(p)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k),
  });
  return getEmployee(tx, a, id);
}

/** Consent to location capture at check-in (S01-OD-03): given by HR on the employee's behalf after the employee agreed, or withdrawn at any time. Recorded with the time. */
export async function setGeoConsent(tx: Tx, a: HrAccess, id: string, consent: boolean): Promise<EmployeeView> {
  await getEmployee(tx, a, id);
  await tx.query(`UPDATE hr.employee SET geo_consent = $2, geo_consent_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id, consent]);
  await audit(tx, 'hr.employee.geo_consent', 'hr.employee', id, { consent });
  return getEmployee(tx, a, id);
}

/** Exit: last working day and reason; the linked system user is deactivated in the same transaction. */
export async function exitEmployee(tx: Tx, a: HrAccess, id: string, body: unknown, expectedVersion: number): Promise<EmployeeView> {
  const cur = await getEmployee(tx, a, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'the employee has already exited');
  const r = new Reader(body, ['lastWorkingDay', 'reason', 'expectedVersion']);
  const day = r.date('lastWorkingDay', { required: true });
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  if (day! < cur.joinDate) throw fieldError('lastWorkingDay', 'cannot be before the joining date');
  await tx.query(`UPDATE hr.employee SET status = 'EXITED', exit_date = $2::date, exit_reason = $3, version = version + 1, updated_at = now() WHERE id = $1`, [
    id,
    day,
    reason,
  ]);
  if (cur.userId) await deactivateUser(tx, cur.userId, undefined, `employee ${cur.code} exited`);
  await audit(tx, 'hr.employee.exit', 'hr.employee', id, { lastWorkingDay: day, deactivatedUser: !!cur.userId });
  await emit(tx, 'hr.employee', id, 'EmployeeExited', { employeeId: id, lastWorkingDay: day });
  return getEmployee(tx, a, id);
}

/** The employees of a branch scope with a status, for the other HR screens (attendance sheet, payroll). */
export async function activeEmployees(
  tx: Tx,
  a: HrAccess,
  f: { branchId?: string | null; onDate?: string } = {},
): Promise<{ id: string; code: string; name: string; branchId: string; joinDate: string; exitDate: string | null }[]> {
  const sc = scopeSql('e.branch_id', 3, a.scope);
  const d = f.onDate ?? (await today(tx));
  const r = await tx.query(
    `SELECT e.id::text, e.code, e.name, e.branch_id::text, to_char(e.join_date,'YYYY-MM-DD') AS jd, to_char(e.exit_date,'YYYY-MM-DD') AS ed FROM hr.employee e
      WHERE ($1::uuid IS NULL OR e.branch_id = $1) AND e.join_date <= $2::date AND (e.exit_date IS NULL OR e.exit_date >= $2::date)${sc.sql} ORDER BY e.code`,
    [f.branchId ?? null, d, ...sc.params],
  );
  return r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, branchId: x.branch_id, joinDate: x.jd, exitDate: x.ed ?? null }));
}

/** Hash used to spot a duplicate bank account across employees without decrypting anything. */
export const bankFingerprint = (ifsc: string, account: string): string =>
  createHash('sha256')
    .update(`${ifsc}:${account.replace(/\s+/g, '')}`)
    .digest('hex');

/**
 * Delete an employee record that was made by mistake or for a test. Only a person with no history may go: attendance, leave, salary, advances, payslips, incentives and field work are the
 * company's records and stay (the person is exited instead). The linked login, if any, is left alone.
 */
export async function deleteEmployee(tx: Tx, a: HrAccess, id: string): Promise<{ id: string; code: string; deleted: true }> {
  const cur = await getEmployee(tx, a, id);
  if (cur.userId && cur.userId === a.userId) throw new DomainError('INVALID_STATE', 'you cannot delete your own employee record');
  const used = await tx.query(
    `SELECT (SELECT count(*) FROM hr.attendance WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.leave_request WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.leave_balance WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.employee_salary WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.employee_advance WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.payslip WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.incentive_calc WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.beat_plan WHERE employee_id = $1)
          + (SELECT count(*) FROM hr.field_visit WHERE employee_id = $1) AS n`,
    [id],
  );
  if (Number(used.rows[0]?.n ?? 0) > 0)
    throw new DomainError(
      'EMPLOYEE_HAS_HISTORY',
      `${cur.code} has attendance, leave, salary or other history and cannot be deleted. Use Exit to end the employment instead.`,
    );
  await tx.query(`DELETE FROM hr.employee WHERE id = $1`, [id]);
  await audit(tx, 'hr.employee.delete', 'hr.employee', id, { code: cur.code });
  await emit(tx, 'hr.employee', id, 'EmployeeDeleted', { employeeId: id, code: cur.code });
  return { id, code: cur.code, deleted: true };
}
