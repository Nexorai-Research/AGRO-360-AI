import { DomainError, add, dec, toFixed, uuidv7, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { addDays } from '#kernel';
import { allocateNumber, assertPostingDateOpen } from '#org';
import { postJournal } from '#finance';
import { registerReceivable } from './credit.ts';
import { assertId, audit, businessDate, getSettings, lockCustomer, nextNumber, notFound, today } from './common.ts';
import { interestFromBalanceDays, overdueBalanceDays, parseDecision, parseInterestRun, parseReason } from '../domain/collections.ts';

// M09 UC-163 overdue interest. Simple interest per annum on the overdue balance, per day, after the grace days (rate, grace and the on/off switch are the franchise's settings).
// A run only DRAFTS lines for a period; nothing reaches the ledger until a person posts the run. Posting creates one interest debit note per customer and branch: Dr Receivables
// (party = customer) / Cr Interest income, and an open item (type INTEREST) that receipts settle like any invoice.

export interface InterestLineView {
  id: string;
  customerId: string;
  customerName: string;
  branchId: string;
  amount: string;
  status: 'INCLUDED' | 'WAIVED';
  waiveReason: string | null;
  debitNoteNo: string | null;
  detail: { receivableId: string; docNumber: string | null; dueDate: string; days: number; interest: string }[];
}
export interface InterestRunView {
  id: string;
  number: string;
  periodFrom: string;
  periodTo: string;
  ratePa: string;
  graceDays: number;
  status: 'DRAFT' | 'POSTED' | 'CANCELLED';
  total: string;
  lines: InterestLineView[];
  postedAt: string | null;
  createdBy: string | null;
  postedBy: string | null;
}
const RCOLS = `id::text, number, to_char(period_from,'YYYY-MM-DD') AS period_from, to_char(period_to,'YYYY-MM-DD') AS period_to, rate_pa::text, grace_days, status, total::text, posted_at,
  created_by::text, posted_by::text`;

export async function listInterestRuns(tx: Tx): Promise<Omit<InterestRunView, 'lines'>[]> {
  const r = await tx.query(`SELECT ${RCOLS} FROM credit.interest_run ORDER BY period_to DESC, created_at DESC`);
  return r.rows.map((x) => ({
    id: x.id,
    number: x.number,
    periodFrom: x.period_from,
    periodTo: x.period_to,
    ratePa: x.rate_pa,
    graceDays: x.grace_days,
    status: x.status,
    total: x.total,
    postedAt: x.posted_at ? new Date(x.posted_at).toISOString() : null,
    createdBy: x.created_by,
    postedBy: x.posted_by,
  }));
}
export async function getInterestRun(tx: Tx, id: string): Promise<InterestRunView> {
  assertId(id, 'interest run');
  const x = (await tx.query(`SELECT ${RCOLS} FROM credit.interest_run WHERE id = $1`, [id])).rows[0];
  if (!x) throw notFound('interest run');
  const lines = await tx.query(
    `SELECT l.id::text, l.customer_id::text, c.name, l.branch_id::text, l.amount::text, l.status, l.waive_reason, l.debit_note_no, l.detail
       FROM credit.interest_line l JOIN customer.customer c ON c.tenant_id = l.tenant_id AND c.id = l.customer_id WHERE l.run_id = $1 ORDER BY c.name, l.id`,
    [id],
  );
  return {
    id: x.id,
    number: x.number,
    periodFrom: x.period_from,
    periodTo: x.period_to,
    ratePa: x.rate_pa,
    graceDays: x.grace_days,
    status: x.status,
    total: x.total,
    postedAt: x.posted_at ? new Date(x.posted_at).toISOString() : null,
    createdBy: x.created_by,
    postedBy: x.posted_by,
    lines: lines.rows.map((l) => ({
      id: l.id,
      customerId: l.customer_id,
      customerName: l.name,
      branchId: l.branch_id,
      amount: l.amount,
      status: l.status,
      waiveReason: l.waive_reason,
      debitNoteNo: l.debit_note_no,
      detail: l.detail,
    })),
  };
}

/**
 * Computes the interest of a period into a DRAFT run for review. Period default: from the day after the last live run (or the first of the month) to `periodTo`. A period is charged once:
 * a second run covering days already in a live run is refused (cancel the draft first). Nothing is posted.
 */
export async function createInterestRun(tx: Tx, body: unknown): Promise<InterestRunView> {
  const cfg = await getSettings(tx);
  if (!cfg.interestEnabled) throw new DomainError('INTEREST_NOT_ENABLED', 'overdue interest is switched off for this franchise (settings)');
  const input = parseInterestRun(body);
  const day = await today(tx);
  if (input.periodTo > day)
    throw new DomainError('VALIDATION_FAILED', 'periodTo: cannot be in the future', { errors: [{ field: 'periodTo', message: 'cannot be in the future' }] });
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('credit.interest:' || shared.current_tenant()::text, 0))`);
  const last = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_to),'YYYY-MM-DD') AS d FROM credit.interest_run WHERE status <> 'CANCELLED'`))
    .rows[0]!.d;
  const from = input.periodFrom ?? (last ? addDays(last, 1) : `${input.periodTo.slice(0, 7)}-01`);
  if (last && from <= last)
    throw new DomainError('INTEREST_PERIOD_TAKEN', `interest is already charged or drafted up to ${last}; cancel that run first or choose a later period`);
  if (from > input.periodTo) throw new DomainError('INTEREST_PERIOD_TAKEN', `nothing to charge: the period would start on ${from}, after ${input.periodTo}`);

  // open items that can have overdue days in the period: invoices and opening dues (interest is never charged on interest or on a bounce charge)
  const items = (
    await tx.query<{ id: string; customer_id: string; branch_id: string; doc_number: string | null; amount: string; due: string }>(
      `SELECT r.id::text, coalesce(c.merged_into, r.customer_id)::text AS customer_id, r.branch_id::text, r.doc_number, r.amount::text, to_char(r.due_date,'YYYY-MM-DD') AS due
         FROM credit.receivable r JOIN customer.customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
        WHERE r.doc_type IN ('INVOICE','OPENING') AND r.doc_date <= $1::date AND r.due_date + $2::int < $1::date ORDER BY r.due_date, r.id`,
      [input.periodTo, cfg.interestGraceDays],
    )
  ).rows;
  const entries = new Map<string, { date: string; amount: string }[]>();
  if (items.length) {
    const e = await tx.query<{ receivable_id: string; d: string; amount: string }>(
      `SELECT receivable_id::text, to_char(entry_date,'YYYY-MM-DD') AS d, amount::text FROM credit.receivable_entry WHERE receivable_id = ANY($1::uuid[]) AND entry_date <= $2::date`,
      [items.map((i) => i.id), input.periodTo],
    );
    for (const x of e.rows) (entries.get(x.receivable_id) ?? entries.set(x.receivable_id, []).get(x.receivable_id)!).push({ date: x.d, amount: x.amount });
  }
  interface Group {
    customerId: string;
    branchId: string;
    balanceDays: bigint;
    detail: { receivableId: string; docNumber: string | null; dueDate: string; days: number; interest: string }[];
  }
  const groups = new Map<string, Group>();
  for (const it of items) {
    const { days, balanceDays } = overdueBalanceDays(
      { amount: it.amount, dueDate: it.due, entries: entries.get(it.id) ?? [] },
      from,
      input.periodTo,
      cfg.interestGraceDays,
    );
    if (days === 0 || balanceDays <= 0n) continue;
    const key = `${it.customer_id}:${it.branch_id}`;
    const g = groups.get(key) ?? { customerId: it.customer_id, branchId: it.branch_id, balanceDays: 0n, detail: [] };
    g.balanceDays += balanceDays;
    g.detail.push({
      receivableId: it.id,
      docNumber: it.doc_number,
      dueDate: it.due,
      days,
      interest: toFixed(interestFromBalanceDays(balanceDays, cfg.interestRatePa), 4),
    });
    groups.set(key, g);
  }
  const lines = [...groups.values()]
    .map((g) => ({ ...g, amount: toFixed(interestFromBalanceDays(g.balanceDays, cfg.interestRatePa), 2) }))
    .filter((g) => dec(g.amount) > 0n)
    .sort((a, b) => a.customerId.localeCompare(b.customerId) || a.branchId.localeCompare(b.branchId));
  if (lines.length === 0) throw new DomainError('NOTHING_TO_CHARGE', `no interest to charge for ${from} to ${input.periodTo}`);
  const runId = uuidv7();
  let total = 0n;
  for (const l of lines) total = add(total, dec(l.amount));
  await tx.query(
    `INSERT INTO credit.interest_run (tenant_id, id, number, period_from, period_to, rate_pa, grace_days, total, created_by) VALUES (shared.current_tenant(), $1,$2,$3::date,$4::date,$5::numeric,$6,$7::numeric,$8)`,
    [runId, await nextNumber(tx, 'INTEREST_RUN'), from, input.periodTo, cfg.interestRatePa, cfg.interestGraceDays, toFixed(total, 4), tx.ctx.actorId],
  );
  for (const l of lines)
    await tx.query(
      `INSERT INTO credit.interest_line (tenant_id, id, run_id, customer_id, branch_id, amount, detail) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::numeric,$6::jsonb)`,
      [uuidv7(), runId, l.customerId, l.branchId, l.amount, JSON.stringify(l.detail)],
    );
  await audit(tx, 'credit.interest.draft', 'credit.interest_run', runId, { from, to: input.periodTo, lines: lines.length, total: toFixed(total, 4) });
  return getInterestRun(tx, runId);
}
/** Waive the interest of one customer for this run, with a reason. Only while the run is a draft; the run total follows. */
export async function waiveInterestLine(tx: Tx, runId: string, lineId: string, body: unknown): Promise<InterestRunView> {
  const { reason } = parseReason(body);
  assertId(lineId, 'interest line');
  const run = await getInterestRun(tx, runId);
  if (run.status !== 'DRAFT') throw new DomainError('RUN_NOT_DRAFT', 'only a draft run can be changed');
  const u = await tx.query(
    `UPDATE credit.interest_line SET status = 'WAIVED', waive_reason = $3, waived_by = $4 WHERE run_id = $1 AND id = $2 AND status = 'INCLUDED'`,
    [runId, lineId, reason, tx.ctx.actorId],
  );
  if (!u.rowCount) throw notFound('interest line');
  await tx.query(
    `UPDATE credit.interest_run SET total = coalesce((SELECT sum(amount) FROM credit.interest_line WHERE run_id = $1 AND status = 'INCLUDED'), 0) WHERE id = $1`,
    [runId],
  );
  await audit(tx, 'credit.interest.waive', 'credit.interest_line', lineId, { reason });
  return getInterestRun(tx, runId);
}
export async function cancelInterestRun(tx: Tx, runId: string, body: unknown): Promise<InterestRunView> {
  const { reason } = parseReason(body);
  const run = await getInterestRun(tx, runId);
  if (run.status !== 'DRAFT') throw new DomainError('RUN_NOT_DRAFT', 'only a draft run can be cancelled');
  await tx.query(`UPDATE credit.interest_run SET status = 'CANCELLED', cancel_reason = $2 WHERE id = $1`, [runId, reason]);
  await audit(tx, 'credit.interest.cancel', 'credit.interest_run', runId, { reason });
  return getInterestRun(tx, runId);
}
/** The approval: posts every included line as an interest debit note. A person must do it; the system never posts interest on its own. */
export async function postInterestRun(tx: Tx, runId: string, scope?: readonly string[], body?: unknown): Promise<InterestRunView> {
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'interest is posted by a person, never by the system');
  assertId(runId, 'interest run');
  await tx.query(`SELECT 1 FROM credit.interest_run WHERE id = $1 FOR UPDATE`, [runId]);
  const run = await getInterestRun(tx, runId);
  if (run.status !== 'DRAFT') throw new DomainError('RUN_NOT_DRAFT', `the run is already ${run.status.toLowerCase()}`);
  const lines = run.lines.filter((l) => l.status === 'INCLUDED');
  if (lines.length === 0) throw new DomainError('NOTHING_TO_CHARGE', 'every line of the run was waived');
  if (scope && scope.length > 0 && lines.some((l) => !scope.includes(l.branchId))) throw notFound('interest run');
  const day = await businessDate(tx, parseDecision(body ?? {}).date);
  const period = await assertPostingDateOpen(tx, day);
  let total = 0n;
  for (const l of lines) {
    await lockCustomer(tx, l.customerId);
    const note = await allocateNumber(tx, { branchId: l.branchId, docType: 'DEBIT_NOTE', fy: period.fyLabel });
    await postJournal(tx, {
      journalDate: day,
      sourceType: 'credit.interest',
      sourceId: l.id,
      purpose: 'INTEREST',
      lines: [
        { accountCode: '1100', debit: l.amount, branchId: l.branchId, partyType: 'CUSTOMER', partyId: l.customerId },
        { accountCode: '4910', credit: l.amount, branchId: l.branchId },
      ],
    });
    const rid = await registerReceivable(tx, {
      customerId: l.customerId,
      branchId: l.branchId,
      docType: 'INTEREST',
      docId: l.id,
      docNumber: note,
      docDate: day,
      dueDate: day,
      amount: l.amount,
    });
    await tx.query(`UPDATE credit.interest_line SET receivable_id = $2, debit_note_no = $3 WHERE id = $1`, [l.id, rid, note]);
    total = add(total, dec(l.amount));
  }
  await tx.query(`UPDATE credit.interest_run SET status = 'POSTED', posted_by = $2, posted_at = now(), total = $3::numeric WHERE id = $1`, [
    runId,
    tx.ctx.actorId,
    toFixed(total, 4),
  ]);
  await audit(tx, 'credit.interest.post', 'credit.interest_run', runId, { lines: lines.length, total: toFixed(total, 4) });
  await writeOutbox(tx, { aggregateType: 'InterestRun', aggregateId: runId, eventType: 'InterestPosted', payload: { runId, total: toFixed(total, 4) } });
  return getInterestRun(tx, runId);
}
/** The month-end job: drafts last month's interest for review when it does not exist yet. Never posts. Returns the run, or null when there was nothing to do. */
export async function draftMonthlyInterest(tx: Tx, asOn?: string): Promise<InterestRunView | null> {
  const cfg = await getSettings(tx);
  if (!cfg.interestEnabled) return null;
  const day = asOn ?? (await today(tx));
  const prevEnd = addDays(`${day.slice(0, 7)}-01`, -1);
  const exists = await tx.query(`SELECT 1 FROM credit.interest_run WHERE period_to >= $1::date AND status <> 'CANCELLED'`, [prevEnd]);
  if (exists.rowCount) return null;
  try {
    return await createInterestRun(tx, { periodTo: prevEnd });
  } catch (e) {
    if (e instanceof DomainError && (e.code === 'NOTHING_TO_CHARGE' || e.code === 'INTEREST_PERIOD_TAKEN')) return null;
    throw e;
  }
}
