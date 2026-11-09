import { DomainError, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive, listFinancialYears, listPeriods } from '#org';
import { assertBalanced, parseNote, parseOpening, parseReverse, parseVoucher, totals } from '../domain/finance.ts';
import type { VoucherInput, VoucherKind, VoucherLineInput } from '../domain/finance.ts';
import { assertBranchInScope, assertId, audit, businessDate, emit, fieldError, nextVoucherNo, notFound, staleVersion, today } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { ensureStructure, getSettings } from './chart.ts';
import { postJournal } from './posting.ts';

// UC-182 manual journal voucher, UC-183 payment / receipt voucher, UC-184 contra voucher, UC-177 opening balances, UC-197 reversal. A voucher is a DRAFT (editable) until it is posted; posting
// creates ONE immutable journal through the same posting engine every other module uses. Above the franchise approval amount a different person must approve (maker-checker).

export interface VoucherLineView {
  lineNo: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: string;
  credit: string;
  branchId: string | null;
  costCentreId: string | null;
  narration: string | null;
}
export interface VoucherView {
  id: string;
  voucherNo: string;
  kind: VoucherKind;
  status: string;
  voucherDate: string;
  branchId: string | null;
  narration: string;
  total: string;
  attachmentRef: string | null;
  sourceType: string | null;
  sourceId: string | null;
  journalId: string | null;
  createdBy: string | null;
  createdAt: string;
  submittedBy: string | null;
  approvedBy: string | null;
  rejectedBy: string | null;
  decisionNote: string | null;
  postedAt: string | null;
  reversalJournalId: string | null;
  reversedAt: string | null;
  reverseReason: string | null;
  version: number;
  needsApproval: boolean;
  lines?: VoucherLineView[];
  warnings?: string[];
}
const VCOLS = `v.id, v.voucher_no, v.kind, v.status, to_char(v.voucher_date, 'YYYY-MM-DD') AS voucher_date, v.branch_id, v.narration, v.total::text, v.attachment_ref, v.source_type, v.source_id,
  v.journal_id, v.created_by, v.created_at, v.submitted_by, v.approved_by, v.rejected_by, v.decision_note, v.posted_at, v.reversal_journal_id, v.reversed_at, v.reverse_reason, v.version`;
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const vview = (r: Record<string, unknown>, approvalAbove: string | null): VoucherView => ({
  id: r.id as string,
  voucherNo: r.voucher_no as string,
  kind: r.kind as VoucherKind,
  status: r.status as string,
  voucherDate: r.voucher_date as string,
  branchId: (r.branch_id as string | null) ?? null,
  narration: r.narration as string,
  total: r.total as string,
  attachmentRef: (r.attachment_ref as string | null) ?? null,
  sourceType: (r.source_type as string | null) ?? null,
  sourceId: (r.source_id as string | null) ?? null,
  journalId: (r.journal_id as string | null) ?? null,
  createdBy: (r.created_by as string | null) ?? null,
  createdAt: iso(r.created_at)!,
  submittedBy: (r.submitted_by as string | null) ?? null,
  approvedBy: (r.approved_by as string | null) ?? null,
  rejectedBy: (r.rejected_by as string | null) ?? null,
  decisionNote: (r.decision_note as string | null) ?? null,
  postedAt: iso(r.posted_at),
  reversalJournalId: (r.reversal_journal_id as string | null) ?? null,
  reversedAt: iso(r.reversed_at),
  reverseReason: (r.reverse_reason as string | null) ?? null,
  version: r.version as number,
  needsApproval: approvalAbove !== null && dec(r.total as string) > dec(approvalAbove),
});

interface AcctRow {
  id: string;
  code: string;
  type: string;
  is_control: boolean;
  cash_bank: string | null;
  active: boolean;
}
async function loadAccounts(tx: Tx, ids: readonly string[]): Promise<Map<string, AcctRow>> {
  const unique = [...new Set(ids)];
  const r = await tx.query<AcctRow>(`SELECT id::text, code, type, is_control, cash_bank, active FROM finance.account WHERE id = ANY($1::uuid[])`, [unique]);
  return new Map(r.rows.map((x) => [x.id, x]));
}

/** Every rule that depends on the chart, the settings or the caller. Throws on the first breach; returns warnings (non-blocking) for the screen. */
async function validateVoucher(tx: Tx, access: FinanceAccess, v: VoucherInput): Promise<string[]> {
  const warnings: string[] = [];
  assertBranchInScope(access, v.branchId);
  if (v.branchId) await assertBranchActive(tx, v.branchId);
  for (const l of v.lines)
    if (l.branchId) {
      assertBranchInScope(access, l.branchId);
      await assertBranchActive(tx, l.branchId);
    }
  const accts = await loadAccounts(
    tx,
    v.lines.map((l) => l.accountId),
  );
  for (const l of v.lines) {
    const a = accts.get(l.accountId);
    if (!a || !a.active) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${l.accountId} not found or inactive`);
  }
  const ccIds = [...new Set(v.lines.flatMap((l) => (l.costCentreId ? [l.costCentreId] : [])))];
  if (ccIds.length) {
    const cc = await tx.query(`SELECT count(*)::int AS n FROM finance.cost_centre WHERE id = ANY($1::uuid[]) AND active`, [ccIds]);
    if (cc.rows[0]!.n !== ccIds.length) throw fieldError('costCentreId', 'a cost centre was not found or is inactive');
  }
  const cashBank = (id: string): boolean => accts.get(id)?.cash_bank != null;
  if (v.kind === 'PAYMENT' || v.kind === 'RECEIPT') {
    const bank = v.lines[v.lines.length - 1]!;
    if (!cashBank(bank.accountId)) throw fieldError(v.kind === 'PAYMENT' ? 'paidFromAccountId' : 'receivedIntoAccountId', 'must be a cash or bank ledger');
  }
  if (v.kind === 'CONTRA') {
    for (const l of v.lines)
      if (!cashBank(l.accountId))
        throw fieldError(l.debit !== '0.00' ? 'toAccountId' : 'fromAccountId', 'a contra voucher moves money between cash and bank ledgers only');
  }
  if (v.kind === 'OPENING') {
    for (const l of v.lines) {
      const a = accts.get(l.accountId)!;
      if (a.is_control)
        throw new DomainError(
          'CONTROL_ACCOUNT_RESTRICTED',
          `${a.code} is a control account: its opening balance comes from its own module (customers, suppliers, stock)`,
        );
    }
  }
  if (v.kind === 'JOURNAL' || v.kind === 'PAYMENT' || v.kind === 'RECEIPT') {
    for (const l of v.lines) {
      const a = accts.get(l.accountId)!;
      if (a.is_control && !access.perms.includes('finance.voucher.restricted'))
        throw new DomainError(
          'CONTROL_ACCOUNT_RESTRICTED',
          `${a.code} is a control account (receivables, payables or inventory): it takes postings from its own module only, or needs finance.voucher.restricted`,
        );
    }
  }
  const settings = await getSettings(tx);
  const t = totals(v.lines).debit;
  if (settings.requireCostCentre && (v.kind === 'JOURNAL' || v.kind === 'PAYMENT' || v.kind === 'RECEIPT'))
    for (const l of v.lines) {
      const a = accts.get(l.accountId)!;
      if ((a.type === 'INCOME' || a.type === 'EXPENSE') && !l.costCentreId && !l.branchId && !v.branchId)
        throw new DomainError('COST_CENTRE_REQUIRED', `${a.code}: an income or expense line needs a branch or a cost centre`);
    }
  if (settings.attachmentRequiredAbove && t > dec(settings.attachmentRequiredAbove) && !v.attachmentRef)
    throw fieldError('attachmentRef', `a bill or slip reference is required above ${settings.attachmentRequiredAbove}`);
  if (v.kind === 'PAYMENT' && settings.cashPaymentLimit && t > dec(settings.cashPaymentLimit)) {
    const bank = v.lines[v.lines.length - 1]!;
    if (accts.get(bank.accountId)?.cash_bank === 'CASH')
      warnings.push(
        `A cash payment of ${toFixed(t, 2)} is above the franchise cash payment limit of ${settings.cashPaymentLimit}. Check the rules on cash payments for expenses.`,
      );
  }
  return warnings;
}

async function saveLines(tx: Tx, voucherId: string, lines: readonly VoucherLineInput[]): Promise<void> {
  let n = 0;
  for (const l of lines) {
    n++;
    await tx.query(
      `INSERT INTO finance.voucher_line (tenant_id, id, voucher_id, line_no, account_id, debit, credit, branch_id, cost_centre_id, narration)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6::numeric, $7, $8, $9)`,
      [uuidv7(), voucherId, n, l.accountId, l.debit, l.credit, l.branchId, l.costCentreId, l.narration],
    );
  }
}

export async function createVoucher(tx: Tx, access: FinanceAccess, kind: VoucherKind, body: unknown): Promise<VoucherView> {
  if (kind === 'OPENING') throw new DomainError('INVALID_STATE', 'opening balances are entered on their own screen');
  await ensureStructure(tx);
  const v = parseVoucher(kind, body);
  const date = await businessDate(tx, v.voucherDate);
  assertBalanced(v.lines);
  const warnings = await validateVoucher(tx, access, v);
  const id = uuidv7();
  const no = await nextVoucherNo(tx, kind);
  const total = toFixed(totals(v.lines).debit, 2);
  await tx.query(
    `INSERT INTO finance.voucher (tenant_id, id, voucher_no, kind, voucher_date, branch_id, narration, total, attachment_ref, source_type, source_id, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5, $6, $7::numeric, $8, $9, $10, $11)`,
    [id, no, kind, date, v.branchId, v.narration, total, v.attachmentRef, v.sourceRef?.type ?? null, v.sourceRef?.id ?? null, tx.ctx.actorId],
  );
  await saveLines(tx, id, v.lines);
  await audit(tx, 'finance.voucher.create', 'finance.voucher', id, { voucherNo: no, kind, total });
  if (v.postNow) await postVoucher(tx, access, id);
  const out = await getVoucher(tx, id);
  return warnings.length ? { ...out, warnings } : out;
}

export async function updateVoucher(tx: Tx, access: FinanceAccess, id: string, body: unknown, expectedVersion: number): Promise<VoucherView> {
  assertId(id, 'voucher');
  const cur = (await tx.query(`SELECT kind, status, version, created_by FROM finance.voucher WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('voucher');
  if (cur.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${String(cur.status).toLowerCase().replace('_', ' ')} voucher cannot be edited`);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const v = parseVoucher(cur.kind as VoucherKind, body);
  const date = await businessDate(tx, v.voucherDate);
  assertBalanced(v.lines);
  const warnings = await validateVoucher(tx, access, v);
  await tx.query(`DELETE FROM finance.voucher_line WHERE voucher_id = $1`, [id]);
  await saveLines(tx, id, v.lines);
  await tx.query(
    `UPDATE finance.voucher SET voucher_date = $2::date, branch_id = $3, narration = $4, total = $5::numeric, attachment_ref = $6, source_type = $7, source_id = $8, version = version + 1 WHERE id = $1`,
    [id, date, v.branchId, v.narration, toFixed(totals(v.lines).debit, 2), v.attachmentRef, v.sourceRef?.type ?? null, v.sourceRef?.id ?? null],
  );
  await audit(tx, 'finance.voucher.update', 'finance.voucher', id);
  if (v.postNow) await postVoucher(tx, access, id);
  const out = await getVoucher(tx, id);
  return warnings.length ? { ...out, warnings } : out;
}

export async function getVoucher(tx: Tx, id: string): Promise<VoucherView> {
  assertId(id, 'voucher');
  const r = await tx.query(`SELECT ${VCOLS} FROM finance.voucher v WHERE v.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('voucher');
  const settings = await getSettings(tx);
  const lines = await tx.query(
    `SELECT l.line_no, l.account_id, a.code, a.name, l.debit::text, l.credit::text, l.branch_id, l.cost_centre_id, l.narration
       FROM finance.voucher_line l JOIN finance.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE l.voucher_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return {
    ...vview(r.rows[0], settings.journalApprovalAmount),
    lines: lines.rows.map((x) => ({
      lineNo: x.line_no,
      accountId: x.account_id,
      accountCode: x.code,
      accountName: x.name,
      debit: x.debit,
      credit: x.credit,
      branchId: x.branch_id ?? null,
      costCentreId: x.cost_centre_id ?? null,
      narration: x.narration ?? null,
    })),
  };
}

export async function listVouchers(
  tx: Tx,
  access: FinanceAccess,
  f: { kind?: string; status?: string; from?: string; to?: string; q?: string; limit?: number } = {},
): Promise<VoucherView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  const add = (sql: string, v: unknown): void => {
    p.push(v);
    where.push(sql.replace(/\?/g, `$${p.length}`));
  };
  if (f.kind) add('v.kind = ?', f.kind);
  if (f.status) add('v.status = ?', f.status);
  if (f.from) add('v.voucher_date >= ?::date', f.from);
  if (f.to) add('v.voucher_date <= ?::date', f.to);
  if (f.q) add('(v.voucher_no ILIKE ? OR v.narration ILIKE ?)', `%${f.q.replace(/[%_\\]/g, '\\$&')}%`);
  if (access.scope.length > 0) add('v.branch_id = ANY(?::uuid[])', [...access.scope]);
  const lim = Math.min(Math.max(f.limit ?? 100, 1), 500);
  const settings = await getSettings(tx);
  const r = await tx.query(
    `SELECT ${VCOLS} FROM finance.voucher v ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY v.voucher_date DESC, v.created_at DESC LIMIT ${lim}`,
    p,
  );
  return r.rows.map((x) => vview(x, settings.journalApprovalAmount));
}

// ---- lifecycle -------------------------------------------------------------------------------------------------------------------------------------------------
async function lockVoucher(tx: Tx, id: string): Promise<Record<string, unknown>> {
  assertId(id, 'voucher');
  const r = await tx.query(`SELECT ${VCOLS} FROM finance.voucher v WHERE v.id = $1 FOR UPDATE`, [id]);
  if (!r.rows[0]) throw notFound('voucher');
  return r.rows[0];
}
const needsApproval = async (tx: Tx, total: string): Promise<boolean> => {
  const s = await getSettings(tx);
  return s.journalApprovalAmount !== null && dec(total) > dec(s.journalApprovalAmount);
};

async function postNow(tx: Tx, access: FinanceAccess, v: Record<string, unknown>, approvedBy: string | null): Promise<void> {
  const id = v.id as string;
  const lines = await tx.query(
    `SELECT l.account_id::text, l.debit::text, l.credit::text, l.branch_id::text, l.cost_centre_id::text, l.narration FROM finance.voucher_line l WHERE l.voucher_id = $1 ORDER BY l.line_no`,
    [id],
  );
  const input: VoucherInput = {
    kind: v.kind as VoucherKind,
    voucherDate: v.voucher_date as string,
    branchId: (v.branch_id as string | null) ?? null,
    narration: v.narration as string,
    attachmentRef: null,
    sourceRef: null,
    postNow: true,
    lines: lines.rows.map((l) => ({
      accountId: l.account_id,
      debit: l.debit,
      credit: l.credit,
      branchId: l.branch_id ?? null,
      costCentreId: l.cost_centre_id ?? null,
      narration: l.narration ?? null,
    })),
  };
  assertBalanced(input.lines);
  await validateVoucher(tx, access, input);
  const { journalId } = await postJournal(tx, {
    journalDate: v.voucher_date as string,
    sourceType: 'finance.voucher',
    sourceId: id,
    purpose: 'VOUCHER',
    narration: `${v.voucher_no as string}: ${v.narration as string}`,
    lines: input.lines.map((l) => ({
      accountId: l.accountId,
      debit: l.debit,
      credit: l.credit,
      ...((l.branchId ?? input.branchId) ? { branchId: (l.branchId ?? input.branchId)! } : {}),
      ...(l.costCentreId ? { costCentreId: l.costCentreId } : {}),
      ...(l.narration ? { narration: l.narration } : {}),
    })),
  });
  await tx.query(
    `UPDATE finance.voucher SET status = 'POSTED', journal_id = $2, posted_by = $3, posted_at = now(), approved_by = $4, approved_at = CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END, version = version + 1 WHERE id = $1`,
    [id, journalId, tx.ctx.actorId, approvedBy],
  );
  await audit(tx, 'finance.voucher.post', 'finance.voucher', id, { voucherNo: v.voucher_no, journalId, total: v.total });
  await emit(tx, 'finance.voucher', id, 'VoucherPosted', { voucherId: id, journalId, kind: v.kind });
}

/** DRAFT -> POSTED. Above the franchise approval amount the voucher must go through submit / approve instead. */
export async function postVoucher(tx: Tx, access: FinanceAccess, id: string): Promise<VoucherView> {
  const v = await lockVoucher(tx, id);
  if (v.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${String(v.status).toLowerCase().replace('_', ' ')} voucher cannot be posted`);
  if (await needsApproval(tx, v.total as string))
    throw new DomainError('APPROVAL_REQUIRED', 'this amount is above the franchise approval amount: submit the voucher for approval by someone else');
  await postNow(tx, access, v, null);
  return getVoucher(tx, id);
}
export async function submitVoucher(tx: Tx, id: string): Promise<VoucherView> {
  const v = await lockVoucher(tx, id);
  if (v.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${String(v.status).toLowerCase().replace('_', ' ')} voucher cannot be submitted`);
  if (!(await needsApproval(tx, v.total as string))) throw new DomainError('INVALID_TRANSITION', 'this voucher does not need approval; post it');
  await tx.query(`UPDATE finance.voucher SET status = 'PENDING_APPROVAL', submitted_by = $2, submitted_at = now(), version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'finance.voucher.submit', 'finance.voucher', id, { voucherNo: v.voucher_no });
  return getVoucher(tx, id);
}
export async function approveVoucher(tx: Tx, access: FinanceAccess, id: string): Promise<VoucherView> {
  const v = await lockVoucher(tx, id);
  if (v.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', 'only a voucher waiting for approval can be approved');
  if (v.created_by && v.created_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a voucher must be approved by someone other than its creator');
  await postNow(tx, access, v, tx.ctx.actorId);
  return getVoucher(tx, id);
}
export async function rejectVoucher(tx: Tx, id: string, body: unknown): Promise<VoucherView> {
  const note = parseNote(body).note;
  if (!note) throw fieldError('note', 'a reason is required to reject a voucher');
  const v = await lockVoucher(tx, id);
  if (v.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', 'only a voucher waiting for approval can be rejected');
  if (v.created_by && v.created_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a voucher must be decided by someone other than its creator');
  await tx.query(
    `UPDATE finance.voucher SET status = 'REJECTED', rejected_by = $2, rejected_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, note],
  );
  await audit(tx, 'finance.voucher.reject', 'finance.voucher', id, { voucherNo: v.voucher_no });
  return getVoucher(tx, id);
}
/** A draft (or rejected) voucher that is not wanted any more keeps its number and is marked CANCELLED; a posted one is reversed instead. */
export async function cancelVoucher(tx: Tx, id: string): Promise<VoucherView> {
  const v = await lockVoucher(tx, id);
  if (v.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'only a draft voucher can be cancelled; a posted voucher is reversed');
  await tx.query(`UPDATE finance.voucher SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'finance.voucher.cancel', 'finance.voucher', id, { voucherNo: v.voucher_no });
  return getVoucher(tx, id);
}

async function anyLockedPeriod(tx: Tx): Promise<boolean> {
  for (const fy of await listFinancialYears(tx)) if ((await listPeriods(tx, fy.id)).some((p) => p.status === 'LOCKED')) return true;
  return false;
}

/** UC-197: a posted voucher is corrected by a linked mirror journal, never edited. The mirror is dated today (or the date asked, not before the original). */
export async function reverseVoucher(tx: Tx, id: string, body: unknown): Promise<VoucherView> {
  const { reason, date } = parseReverse(body);
  const v = await lockVoucher(tx, id);
  if (v.status === 'REVERSED') throw new DomainError('ALREADY_REVERSED', 'this voucher was already reversed');
  if (v.status !== 'POSTED') throw new DomainError('INVALID_TRANSITION', 'only a posted voucher can be reversed');
  if (v.kind === 'OPENING' && (await anyLockedPeriod(tx))) throw new DomainError('OPENING_LOCKED', 'opening balances are locked once a period has been closed');
  const on = await businessDate(tx, date, 'date');
  if (on < (v.voucher_date as string)) throw fieldError('date', 'cannot be before the date of the voucher');
  const orig = await tx.query(
    `SELECT jl.account_id::text, jl.debit::text, jl.credit::text, jl.branch_id::text, jl.cost_centre_id::text, jl.narration
       FROM finance.journal_line jl WHERE jl.journal_id = $1 ORDER BY jl.id`,
    [v.journal_id],
  );
  const { journalId } = await postJournal(tx, {
    journalDate: on,
    sourceType: 'finance.voucher',
    sourceId: id,
    purpose: 'REVERSAL',
    narration: `Reversal of ${v.voucher_no as string}: ${reason}`,
    reversesId: v.journal_id as string,
    lines: orig.rows.map((l) => ({
      accountId: l.account_id,
      debit: l.credit,
      credit: l.debit,
      ...(l.branch_id ? { branchId: l.branch_id } : {}),
      ...(l.cost_centre_id ? { costCentreId: l.cost_centre_id } : {}),
      ...(l.narration ? { narration: l.narration } : {}),
    })),
  });
  await tx.query(
    `UPDATE finance.voucher SET status = 'REVERSED', reversal_journal_id = $2, reversed_by = $3, reversed_at = now(), reverse_reason = $4, version = version + 1 WHERE id = $1`,
    [id, journalId, tx.ctx.actorId, reason],
  );
  await audit(tx, 'finance.voucher.reverse', 'finance.voucher', id, { voucherNo: v.voucher_no, reason, journalId });
  await emit(tx, 'finance.voucher', id, 'VoucherReversed', { voucherId: id, journalId, reversesJournalId: v.journal_id });
  return getVoucher(tx, id);
}

// ---- journals (day book rows, drill-down, "accounting entries" of any document) ---------------------------------------------------------------------------------
export interface JournalView {
  id: string;
  date: string;
  sourceType: string;
  sourceId: string;
  purpose: string;
  narration: string | null;
  voucherNo: string | null;
  voucherKind: string | null;
  debit: string;
  credit: string;
  reversesId: string | null;
  reversedById: string | null;
  createdAt: string;
  lines?: {
    accountId: string;
    accountCode: string;
    accountName: string;
    debit: string;
    credit: string;
    branchId: string | null;
    costCentreId: string | null;
    partyType: string | null;
    partyId: string | null;
    narration: string | null;
  }[];
}
const JCOLS = `j.id, to_char(j.journal_date, 'YYYY-MM-DD') AS d, j.source_type, j.source_id, j.purpose, j.narration, v.voucher_no, v.kind AS voucher_kind, j.reverses_id, j.created_at,
  (SELECT r.id FROM finance.journal r WHERE r.tenant_id = j.tenant_id AND r.reverses_id = j.id) AS reversed_by_id,
  (SELECT coalesce(sum(l.debit), 0)::text FROM finance.journal_line l WHERE l.tenant_id = j.tenant_id AND l.journal_id = j.id) AS debit,
  (SELECT coalesce(sum(l.credit), 0)::text FROM finance.journal_line l WHERE l.tenant_id = j.tenant_id AND l.journal_id = j.id) AS credit`;
const JFROM = `finance.journal j LEFT JOIN finance.voucher v ON v.tenant_id = j.tenant_id AND j.source_type = 'finance.voucher' AND v.id = j.source_id`;
const jview = (r: Record<string, unknown>): JournalView => ({
  id: r.id as string,
  date: r.d as string,
  sourceType: r.source_type as string,
  sourceId: r.source_id as string,
  purpose: r.purpose as string,
  narration: (r.narration as string | null) ?? null,
  voucherNo: (r.voucher_no as string | null) ?? null,
  voucherKind: (r.voucher_kind as string | null) ?? null,
  debit: r.debit as string,
  credit: r.credit as string,
  reversesId: (r.reverses_id as string | null) ?? null,
  reversedById: (r.reversed_by_id as string | null) ?? null,
  createdAt: iso(r.created_at)!,
});

/** Journals of a document ("View accounting entries" on every document, UC-178..181) or of a period. A restricted user sees only journals that touch their branches. */
export async function listJournals(
  tx: Tx,
  access: FinanceAccess,
  f: { sourceType?: string; sourceId?: string; from?: string; to?: string; type?: string; limit?: number },
): Promise<JournalView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  const add = (sql: string, v: unknown): void => {
    p.push(v);
    where.push(sql.replace(/\?/g, `$${p.length}`));
  };
  if (f.sourceType) add('j.source_type = ?', f.sourceType);
  if (f.sourceId) {
    assertId(f.sourceId, 'document');
    add('j.source_id = ?::uuid', f.sourceId);
  }
  if (f.from) add('j.journal_date >= ?::date', f.from);
  if (f.to) add('j.journal_date <= ?::date', f.to);
  if (f.type) add(`j.source_type LIKE ? || '%'`, f.type.replace(/[%_\\]/g, '\\$&'));
  if (access.scope.length > 0)
    add('EXISTS (SELECT 1 FROM finance.journal_line s WHERE s.tenant_id = j.tenant_id AND s.journal_id = j.id AND s.branch_id = ANY(?::uuid[]))', [
      ...access.scope,
    ]);
  const lim = Math.min(Math.max(f.limit ?? 200, 1), 1000);
  const r = await tx.query(
    `SELECT ${JCOLS} FROM ${JFROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY j.journal_date DESC, j.created_at DESC LIMIT ${lim}`,
    p,
  );
  return r.rows.map(jview);
}
export async function getJournal(tx: Tx, access: FinanceAccess, id: string): Promise<JournalView> {
  assertId(id, 'journal');
  const r = await tx.query(`SELECT ${JCOLS} FROM ${JFROM} WHERE j.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('journal');
  const lines = await tx.query(
    `SELECT l.account_id, a.code, a.name, l.debit::text, l.credit::text, l.branch_id, l.cost_centre_id, l.party_type, l.party_id, l.narration
       FROM finance.journal_line l JOIN finance.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id WHERE l.journal_id = $1 ORDER BY l.id`,
    [id],
  );
  // a restricted user must have at least one line in their branches, otherwise the journal is not theirs to see
  if (access.scope.length > 0 && !lines.rows.some((x) => x.branch_id && access.scope.includes(x.branch_id as string))) throw notFound('journal');
  return {
    ...jview(r.rows[0]),
    lines: lines.rows.map((x) => ({
      accountId: x.account_id,
      accountCode: x.code,
      accountName: x.name,
      debit: x.debit,
      credit: x.credit,
      branchId: x.branch_id ?? null,
      costCentreId: x.cost_centre_id ?? null,
      partyType: x.party_type ?? null,
      partyId: x.party_id ?? null,
      narration: x.narration ?? null,
    })),
  };
}

/**
 * UC-197 from the journal: a voucher journal is reversed here. A journal that came from a sales, purchase, stock or collections document is NOT reversed on its own: that would leave the
 * document's sub-ledger (receivable, payable, stock) disagreeing with the books, so the person is told to reverse it from the document (cancel the invoice, return the goods, bounce the cheque).
 */
export async function reverseJournalById(tx: Tx, id: string, body: unknown): Promise<VoucherView> {
  assertId(id, 'journal');
  const j = (await tx.query(`SELECT source_type, source_id, purpose, reverses_id FROM finance.journal WHERE id = $1`, [id])).rows[0];
  if (!j) throw notFound('journal');
  if (j.reverses_id) throw new DomainError('INVALID_TRANSITION', 'this journal is itself a reversal; correct the books with a new voucher');
  if (j.source_type !== 'finance.voucher')
    throw new DomainError(
      'REVERSE_VIA_SOURCE',
      `this journal belongs to a ${String(j.source_type).replace(/\./g, ' ')}: reverse it from the document so its balances stay in step`,
    );
  if (j.purpose !== 'VOUCHER') throw new DomainError('INVALID_TRANSITION', 'only the original journal of a voucher can be reversed');
  return reverseVoucher(tx, j.source_id as string, body);
}

// ---- opening balances (UC-177) ---------------------------------------------------------------------------------------------------------------------------------
export interface OpeningView {
  voucher: VoucherView | null;
  /** Locked once any period has been closed. */
  locked: boolean;
}
export async function getOpening(tx: Tx): Promise<OpeningView> {
  const r = await tx.query(`SELECT v.id FROM finance.voucher v WHERE v.kind = 'OPENING' AND v.status = 'POSTED' LIMIT 1`);
  return { voucher: r.rows[0] ? await getVoucher(tx, r.rows[0].id as string) : null, locked: await anyLockedPeriod(tx) };
}
/**
 * Enters the opening balances of the non-control ledgers (cash, bank, fixed and other assets, liabilities, capital) as ONE journal. The difference goes to 3020 Opening balance equity so the
 * journal balances and the opening trial balance nets to zero. Receivables, payables and stock open through their own modules (customers' opening dues, suppliers, opening stock).
 */
export async function saveOpening(tx: Tx, access: FinanceAccess, body: unknown): Promise<VoucherView> {
  await ensureStructure(tx);
  const o = parseOpening(body);
  if (await anyLockedPeriod(tx)) throw new DomainError('OPENING_LOCKED', 'opening balances cannot be entered after a period has been closed');
  const dup = await tx.query(`SELECT voucher_no FROM finance.voucher WHERE kind = 'OPENING' AND status = 'POSTED'`);
  if (dup.rows[0])
    throw new DomainError('DUPLICATE', `opening balances are already entered (${dup.rows[0].voucher_no as string}); reverse that voucher to enter them again`);
  const t = await today(tx);
  if (o.asOn > t) throw fieldError('asOn', 'cannot be in the future');
  const plug = await tx.query<{ id: string }>(`SELECT id::text FROM finance.account WHERE code = '3020' AND active`);
  if (!plug.rows[0]) throw new DomainError('ACCOUNT_NOT_FOUND', 'account 3020 Opening balance equity not found');
  if (o.lines.some((l) => l.accountId === plug.rows[0]!.id)) throw fieldError('lines', '3020 Opening balance equity is filled by the system; do not enter it');
  const sum = totals(o.lines);
  const diff = sum.debit - sum.credit;
  const lines: VoucherLineInput[] = o.lines.map((l) => ({
    accountId: l.accountId,
    debit: l.debit,
    credit: l.credit,
    branchId: null,
    costCentreId: null,
    narration: null,
  }));
  if (diff !== 0n)
    lines.push({
      accountId: plug.rows[0].id,
      debit: diff < 0n ? toFixed(-diff, 2) : '0.00',
      credit: diff > 0n ? toFixed(diff, 2) : '0.00',
      branchId: null,
      costCentreId: null,
      narration: 'Balancing figure',
    });
  const input: VoucherInput = {
    kind: 'OPENING',
    voucherDate: o.asOn,
    branchId: null,
    narration: o.narration,
    attachmentRef: null,
    sourceRef: null,
    postNow: true,
    lines,
  };
  assertBalanced(lines);
  await validateVoucher(tx, access, input);
  const id = uuidv7();
  const no = await nextVoucherNo(tx, 'OPENING');
  await tx.query(
    `INSERT INTO finance.voucher (tenant_id, id, voucher_no, kind, voucher_date, narration, total, created_by) VALUES (shared.current_tenant(), $1, $2, 'OPENING', $3::date, $4, $5::numeric, $6)`,
    [id, no, o.asOn, o.narration, toFixed(totals(lines).debit, 2), tx.ctx.actorId],
  );
  await saveLines(tx, id, lines);
  await audit(tx, 'finance.opening.save', 'finance.voucher', id, { voucherNo: no, asOn: o.asOn });
  const v = await lockVoucher(tx, id);
  // an opening voucher is a controlled entry by the accountant: it is posted at once, not routed through the amount-based approval
  await postNow(tx, access, v, null);
  return getVoucher(tx, id);
}
