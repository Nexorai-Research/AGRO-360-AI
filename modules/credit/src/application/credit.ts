import { DomainError, add, dec, min, sub, toFixed, uuidv7, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen, getSetting, requireEnabledPaymentMode } from '#org';
import { customerAliases, expectedHarvestFor, getCustomer, officerCustomersSql, seasonOf, seasonWindow } from '#customer';
import { partyBalance, partyLedger, postJournal, reverseJournal } from '#finance';
import { addDays } from '#kernel';
import { agingBucket, AGING_BUCKETS, dueDateFor, parseAllocations, parseHold, parseLimit, parseReceipt, parseTerm } from '../domain/credit.ts';
import { assertId, audit, getSettings, lockCustomer, notFound, outstandingSql, receiptAllocatedSql, receiptVoidSql, today } from './common.ts';

export { outstandingSql };

// M09 Credit & Collections, the core: limit + terms + hold (UC-161/162/172), the receivable open items (one per credit invoice), receipts and their allocation (UC-164/165),
// the customer ledger from the books (UC-166) and ageing (UC-167). M07 registers an item when an invoice has a credit portion and reduces it on a return or cancellation.
// The follow-up side (promises, tasks, reminders, cheques, interest, write-off, settlement, guarantors, statements) is in the other files of this folder.

// ---- terms (UC-162) ------------------------------------------------------------------------------------------------------------------------
export interface TermView {
  id: string;
  name: string;
  kind: string;
  days: number | null;
  fixedMonth: number | null;
  fixedDay: number | null;
  status: string;
}
const tview = (r: Record<string, unknown>): TermView => ({
  id: r.id as string,
  name: r.name as string,
  kind: r.kind as string,
  days: r.days as number | null,
  fixedMonth: r.fixed_month as number | null,
  fixedDay: r.fixed_day as number | null,
  status: r.status as string,
});
export async function listTerms(tx: Tx): Promise<TermView[]> {
  return (await tx.query(`SELECT id, name, kind, days, fixed_month, fixed_day, status FROM credit.term ORDER BY name`)).rows.map(tview);
}
export async function createTerm(tx: Tx, body: unknown): Promise<TermView> {
  const t = parseTerm(body);
  const id = uuidv7();
  const key = t.name.toLowerCase().replace(/\s+/g, ' ');
  if ((await tx.query(`SELECT 1 FROM credit.term WHERE name_key = $1`, [key])).rowCount) throw new DomainError('DUPLICATE', 'a term with this name exists');
  await tx.query(
    `INSERT INTO credit.term (tenant_id, id, name, name_key, kind, days, fixed_month, fixed_day) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7)`,
    [id, t.name, key, t.kind, t.days ?? null, t.fixedMonth ?? null, t.fixedDay ?? null],
  );
  await audit(tx, 'credit.term.create', 'credit.term', id, { name: t.name });
  return tview((await tx.query(`SELECT id, name, kind, days, fixed_month, fixed_day, status FROM credit.term WHERE id = $1`, [id])).rows[0]!);
}

// ---- account: limit and hold (UC-161 / UC-172) ----------------------------------------------------------------------------------------------
export interface CreditAccountView {
  customerId: string;
  creditLimit: string;
  seasonLimit: string | null;
  termId: string | null;
  hold: boolean;
  holdReason: string | null;
  outstanding: string;
  available: string;
  version: number;
}
export async function customerOutstanding(tx: Tx, customerId: string): Promise<string> {
  // everything merged into this customer counts as this customer's (M08 UC-154: invoices and receivables stay under the old id)
  const ids = await customerAliases(tx, customerId);
  const r = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(${outstandingSql('r')}), 0)::text AS v FROM credit.receivable r WHERE r.customer_id = ANY($1::uuid[])`,
    [ids],
  );
  return r.rows[0]!.v;
}
export async function getCreditAccount(tx: Tx, customerId: string): Promise<CreditAccountView> {
  assertId(customerId, 'customer');
  await getCustomer(tx, customerId);
  const a = (
    await tx.query(`SELECT credit_limit::text, season_limit::text, term_id, hold, hold_reason, version FROM credit.account WHERE customer_id = $1`, [
      customerId,
    ])
  ).rows[0];
  const outstanding = await customerOutstanding(tx, customerId);
  const limit = a?.credit_limit ?? '0';
  const avail = dec(limit) - dec(outstanding);
  return {
    customerId,
    creditLimit: limit,
    seasonLimit: a?.season_limit ?? null,
    termId: a?.term_id ?? null,
    hold: a?.hold ?? false,
    holdReason: a?.hold_reason ?? null,
    outstanding,
    available: toFixed(avail < 0n ? 0n : avail, 4),
    version: a?.version ?? 1,
  };
}
export async function setCreditLimit(
  tx: Tx,
  customerId: string,
  body: unknown,
  expectedVersion: number,
  approver: { canExceedRoleLimit: boolean; roleLimit: string | null },
): Promise<CreditAccountView> {
  const p = parseLimit(body);
  const cur = await getCreditAccount(tx, customerId);
  if (cur.version !== expectedVersion)
    throw new DomainError('STALE_VERSION', 'the record was changed by someone else; reload and try again', { currentVersion: cur.version });
  if (p.termId) {
    const t = await tx.query(`SELECT status FROM credit.term WHERE id = $1`, [p.termId]);
    if (!t.rows[0] || t.rows[0].status !== 'ACTIVE') throw new DomainError('VALIDATION_FAILED', 'termId: is not an active credit term');
  }
  // UC-161: a limit above the role's approval limit is refused unless the caller holds the unlimited right; with no role limit configured nothing is capped (M07-OD-07)
  if (!approver.canExceedRoleLimit && approver.roleLimit !== null && dec(p.creditLimit) > dec(approver.roleLimit))
    throw new DomainError('APPROVAL_REQUIRED', `a credit limit above ${approver.roleLimit} needs an approver with a higher limit`, {
      roleLimit: approver.roleLimit,
    });
  const termId = p.termId === undefined ? cur.termId : p.termId;
  await tx.query(
    `INSERT INTO credit.account (tenant_id, customer_id, credit_limit, season_limit, term_id, updated_by, version) VALUES (shared.current_tenant(), $1, $2::numeric, $3::numeric, $4, $5, 2)
     ON CONFLICT (tenant_id, customer_id) DO UPDATE SET credit_limit = EXCLUDED.credit_limit, season_limit = EXCLUDED.season_limit, term_id = EXCLUDED.term_id, version = credit.account.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [customerId, p.creditLimit, p.seasonLimit, termId, tx.ctx.actorId],
  );
  await tx.query(
    `INSERT INTO credit.limit_history (tenant_id, id, customer_id, old_limit, new_limit, season_limit, reason, changed_by) VALUES (shared.current_tenant(), $1,$2,$3::numeric,$4::numeric,$5::numeric,$6,$7)`,
    [uuidv7(), customerId, cur.creditLimit, p.creditLimit, p.seasonLimit, p.reason, tx.ctx.actorId],
  );
  await audit(tx, 'credit.limit.set', 'credit.account', customerId, { from: cur.creditLimit, to: p.creditLimit });
  return getCreditAccount(tx, customerId);
}
export async function limitHistory(tx: Tx, customerId: string): Promise<{ oldLimit: string; newLimit: string; reason: string | null; changedAt: string }[]> {
  assertId(customerId, 'customer');
  return (
    await tx.query(
      `SELECT old_limit::text, new_limit::text, reason, changed_at FROM credit.limit_history WHERE customer_id = $1 ORDER BY changed_at DESC, id DESC`,
      [customerId],
    )
  ).rows.map((x) => ({ oldLimit: x.old_limit, newLimit: x.new_limit, reason: x.reason, changedAt: new Date(x.changed_at).toISOString() }));
}
/** Why the automatic hold rule applies to a customer right now (null = it does not, or the rule is off). Overdue = an open item past its due date. */
export async function holdRuleBreach(tx: Tx, customerId: string, onDate?: string): Promise<string | null> {
  const cfg = await getSettings(tx);
  if (!cfg.autoHoldEnabled) return null;
  const ids = await customerAliases(tx, customerId);
  const asOn = onDate ?? (await today(tx));
  // an approver released the customer over the rule: only dues that fall due AFTER that release count towards the rule again
  const rel = (
    await tx.query<{ d: string | null }>(
      `SELECT to_char(max(created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d FROM credit.hold_history WHERE customer_id = ANY($1::uuid[]) AND source = 'OVERRIDE'`,
      [ids],
    )
  ).rows[0]!.d;
  const r = (
    await tx.query<{ amt: string; days: number | null }>(
      `SELECT coalesce(sum(${outstandingSql('r')}), 0)::text AS amt, ($2::date - min(r.due_date))::int AS days
         FROM credit.receivable r WHERE r.customer_id = ANY($1::uuid[]) AND r.due_date < $2::date AND ($3::date IS NULL OR r.due_date >= $3::date) AND ${outstandingSql('r')} > 0`,
      [ids, asOn, rel],
    )
  ).rows[0]!;
  if (cfg.holdOverdueDays !== null && r.days !== null && r.days > cfg.holdOverdueDays)
    return `overdue for ${r.days} days (rule: more than ${cfg.holdOverdueDays})`;
  if (cfg.holdOverdueAmount !== null && dec(r.amt) > dec(cfg.holdOverdueAmount)) return `overdue amount ${r.amt} (rule: more than ${cfg.holdOverdueAmount})`;
  return null;
}
export type HoldSource = 'MANUAL' | 'AUTO' | 'CHEQUE_BOUNCE' | 'WRITE_OFF' | 'OVERRIDE';
/**
 * UC-172: put a customer on credit hold, or release the hold. Cash sales are never blocked. Every change is kept in the hold history. A manual release while the automatic rule is still
 * breached needs the caller to hold the override right (and a reason): otherwise the job would simply put the customer back on hold.
 */
export async function setCreditHold(
  tx: Tx,
  customerId: string,
  hold: boolean,
  body: unknown,
  opts: { source?: HoldSource; canOverride?: boolean } = {},
): Promise<CreditAccountView> {
  let source: HoldSource = opts.source ?? 'MANUAL';
  const reason = hold ? parseHold(body).reason : ((body as { reason?: string } | null)?.reason ?? 'released');
  await getCreditAccount(tx, customerId);
  if (!hold && source === 'MANUAL') {
    const breach = await holdRuleBreach(tx, customerId);
    if (breach) {
      source = 'OVERRIDE';
      if (!opts.canOverride)
        throw new DomainError(
          'HOLD_RULE_BREACHED',
          `the customer still breaches the hold rule (${breach}); releasing needs an approver with the override right`,
        );
      const asked = (body as { reason?: unknown } | null)?.reason;
      if (typeof asked !== 'string' || asked.trim().length < 3)
        throw new DomainError('VALIDATION_FAILED', 'reason: is required to release a hold over the rule', {
          errors: [{ field: 'reason', message: 'is required' }],
        });
    }
  }
  await tx.query(
    `INSERT INTO credit.account (tenant_id, customer_id, hold, hold_reason, hold_by, hold_at, version) VALUES (shared.current_tenant(), $1, $2, $3, $4, now(), 2)
     ON CONFLICT (tenant_id, customer_id) DO UPDATE SET hold = EXCLUDED.hold, hold_reason = EXCLUDED.hold_reason, hold_by = EXCLUDED.hold_by, hold_at = now(), version = credit.account.version + 1, updated_at = now()`,
    [customerId, hold, hold ? reason : null, tx.ctx.actorId],
  );
  await tx.query(
    `INSERT INTO credit.hold_history (tenant_id, id, customer_id, action, source, reason, actor_id) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6)`,
    [uuidv7(), customerId, hold ? 'HOLD' : 'RELEASE', source, reason, tx.ctx.actorId],
  );
  await audit(tx, hold ? 'credit.hold' : 'credit.release', 'credit.account', customerId, { reason, source });
  await writeOutbox(tx, {
    aggregateType: 'Customer',
    aggregateId: customerId,
    eventType: hold ? (source === 'MANUAL' ? 'CreditHoldSet' : 'CreditHoldApplied') : 'CreditHoldReleased',
    payload: { customerId, source },
  });
  return getCreditAccount(tx, customerId);
}
export interface HoldHistoryRow {
  action: string;
  source: string;
  reason: string | null;
  actorId: string | null;
  at: string;
}
export async function holdHistory(tx: Tx, customerId: string): Promise<HoldHistoryRow[]> {
  assertId(customerId, 'customer');
  await getCustomer(tx, customerId);
  return (
    await tx.query(
      `SELECT action, source, reason, actor_id::text, created_at FROM credit.hold_history WHERE customer_id = $1 ORDER BY created_at DESC, id DESC`,
      [customerId],
    )
  ).rows.map((x) => ({ action: x.action, source: x.source, reason: x.reason, actorId: x.actor_id, at: new Date(x.created_at).toISOString() }));
}

// ---- the credit check sales calls (UC-117) ----------------------------------------------------------------------------------------------------
export interface CreditCheck {
  limit: string;
  outstanding: string;
  amount: string;
  overridden: boolean;
  /** the per-season limit and what is open from this season's invoices, when the customer has a season limit */
  seasonLimit?: string;
  seasonOutstanding?: string;
}
/** UC-161: open amount of the credit invoices dated in the current season (kharif / rabi / zaid window of M08). */
export async function seasonOutstanding(tx: Tx, customerId: string, onDate: string): Promise<string> {
  const { season, year } = seasonOf(onDate);
  const w = seasonWindow(season, year);
  const ids = await customerAliases(tx, customerId);
  const r = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(${outstandingSql('r')}), 0)::text AS v FROM credit.receivable r
      WHERE r.customer_id = ANY($1::uuid[]) AND r.doc_type = 'INVOICE' AND r.doc_date BETWEEN $2::date AND $3::date`,
    [ids, w.from, w.to],
  );
  return r.rows[0]!.v;
}
/** Open items past their due date on `asOn`: the total and the age of the oldest (null when nothing is overdue). */
export async function overdueSummary(tx: Tx, customerId: string, asOn: string): Promise<{ amount: string; days: number } | null> {
  const ids = await customerAliases(tx, customerId);
  const r = (
    await tx.query<{ amt: string; days: number | null }>(
      `SELECT coalesce(sum(${outstandingSql('r')}), 0)::text AS amt, ($2::date - min(r.due_date))::int AS days
         FROM credit.receivable r WHERE r.customer_id = ANY($1::uuid[]) AND r.due_date < $2::date AND ${outstandingSql('r')} > 0`,
      [ids, asOn],
    )
  ).rows[0]!;
  return r.days === null || dec(r.amt) <= 0n ? null : { amount: r.amt, days: r.days };
}
/**
 * UC-117, under a per-customer lock so two parallel bills cannot both pass: the customer must exist and be active, must not be on hold, and outstanding + amount must stay within the limit
 * (zero limit = cash only). Over the limit is refused (CREDIT_LIMIT_EXCEEDED) unless the caller may override and gave a reason; the override is audited.
 */
export async function checkCredit(
  tx: Tx,
  p: { customerId: string; amount: string; override?: { allowed: boolean; reason?: string | undefined; confirmed?: boolean | undefined }; onDate?: string },
): Promise<CreditCheck> {
  await lockCustomer(tx, p.customerId);
  const c = await getCustomer(tx, p.customerId);
  if (c.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', 'the customer is inactive');
  const a = await getCreditAccount(tx, p.customerId);
  if (a.hold) throw new DomainError('CREDIT_HOLD', `the customer is on credit hold: ${a.holdReason ?? ''}`);
  // the automatic hold rule applies at once, without waiting for the job to set the flag
  const breach = await holdRuleBreach(tx, p.customerId);
  if (breach) throw new DomainError('CREDIT_HOLD', `the customer is on credit hold by rule: ${breach}`);
  // UC-117 overdue status: a customer with an open item past its due date gets no new credit unless a permitted user gives a reason AND confirms the second prompt (two steps, audited)
  const overdue = await overdueSummary(tx, p.customerId, p.onDate ?? (await today(tx)));
  if (overdue) {
    const reason = p.override?.reason?.trim() ?? '';
    if (!p.override?.allowed || reason.length < 3)
      throw new DomainError(
        'CREDIT_OVERDUE',
        `the customer has ${toFixed(dec(overdue.amount), 2)} overdue, the oldest for ${overdue.days} days; selling more on credit needs the credit override right and a reason`,
        { ...overdue },
      );
    if (!p.override.confirmed)
      throw new DomainError(
        'CREDIT_OVERDUE_CONFIRM_REQUIRED',
        `the customer has ${toFixed(dec(overdue.amount), 2)} overdue, the oldest for ${overdue.days} days; confirm once to sell on credit anyway`,
        { ...overdue },
      );
    await audit(tx, 'credit.overdue.override', 'credit.account', p.customerId, { ...overdue, requested: p.amount, reason });
  }
  const total = add(dec(a.outstanding), dec(p.amount));
  let over = total > dec(a.creditLimit);
  let seasonInfo: { seasonLimit: string; seasonOutstanding: string } | null = null;
  if (a.seasonLimit !== null) {
    const used = await seasonOutstanding(tx, p.customerId, p.onDate ?? (await today(tx)));
    seasonInfo = { seasonLimit: a.seasonLimit, seasonOutstanding: used };
    if (add(dec(used), dec(p.amount)) > dec(a.seasonLimit)) {
      if (!p.override?.allowed || !p.override.reason?.trim() || p.override.reason.trim().length < 3)
        throw new DomainError('SEASON_LIMIT_EXCEEDED', `season limit ${a.seasonLimit}; open from this season ${used}; this sale needs ${p.amount} more`, {
          limit: a.seasonLimit,
          outstanding: used,
          requested: p.amount,
        });
      over = true;
    }
  }
  if (over) {
    if (!p.override?.allowed || !p.override.reason?.trim() || p.override.reason.trim().length < 3)
      throw new DomainError('CREDIT_LIMIT_EXCEEDED', `credit limit ${a.creditLimit}; outstanding ${a.outstanding}; this sale needs ${p.amount} more`, {
        limit: a.creditLimit,
        outstanding: a.outstanding,
        requested: p.amount,
      });
    await audit(tx, 'credit.limit.override', 'credit.account', p.customerId, {
      limit: a.creditLimit,
      outstanding: a.outstanding,
      requested: p.amount,
      reason: p.override.reason.trim(),
    });
  }
  return { limit: a.creditLimit, outstanding: a.outstanding, amount: p.amount, overridden: over, ...(seasonInfo ?? {}) };
}

// ---- receivables ------------------------------------------------------------------------------------------------------------------------
/** The due date for an invoice dated `onDate`: the customer's term, else the franchise default days (M03 `credit.default_days`). */
export async function dueDateOn(tx: Tx, customerId: string, onDate: string): Promise<string> {
  const t = (
    await tx.query(
      `SELECT t.kind, t.days, t.fixed_month, t.fixed_day FROM credit.account a JOIN credit.term t ON t.tenant_id = a.tenant_id AND t.id = a.term_id WHERE a.customer_id = $1 AND t.status = 'ACTIVE'`,
      [customerId],
    )
  ).rows[0];
  const fallback = await getSetting<number>(tx, 'credit.default_days');
  if (t) {
    // crop-linked term: the harvest comes from the customer's crop plan (M08 UC-143)
    const harvest = t.kind === 'CROP_HARVEST' ? await expectedHarvestFor(tx, customerId, onDate) : null;
    return dueDateFor({ kind: t.kind, days: t.days, fixedMonth: t.fixed_month, fixedDay: t.fixed_day }, onDate, harvest, fallback);
  }
  return addDays(onDate, fallback);
}
export async function registerReceivable(
  tx: Tx,
  p: {
    customerId: string;
    branchId: string;
    docType: 'INVOICE' | 'OPENING' | 'INTEREST' | 'CHARGE';
    docId: string;
    docNumber: string | null;
    docDate: string;
    dueDate: string;
    amount: string;
  },
): Promise<string> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_number, doc_date, due_date, amount) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7::date,$8::date,$9::numeric)`,
    [id, p.customerId, p.branchId, p.docType, p.docId, p.docNumber, p.docDate, p.dueDate, p.amount],
  );
  return id;
}
/** Outstanding of the open item of a document, and how much of it was paid by receipts (cancelling an invoice with receipts against it is refused by M07). */
export async function receivableOf(
  tx: Tx,
  docType: 'INVOICE' | 'OPENING',
  docId: string,
  lock = false,
): Promise<{ id: string; customerId: string; amount: string; outstanding: string; received: string } | null> {
  const r = await tx.query(
    `SELECT r.id::text, r.customer_id::text, r.amount::text, ${outstandingSql('r')}::text AS outstanding,
       coalesce((SELECT sum(e.amount) FROM credit.receivable_entry e WHERE e.tenant_id = r.tenant_id AND e.receivable_id = r.id AND e.kind IN ('RECEIPT','UNALLOCATE')), 0)::text AS received
       FROM credit.receivable r WHERE r.doc_type = $1 AND r.doc_id = $2 ${lock ? 'FOR UPDATE' : ''}`,
    [docType, docId],
  );
  const x = r.rows[0];
  return x ? { id: x.id, customerId: x.customer_id, amount: x.amount, outstanding: x.outstanding, received: x.received } : null;
}
/** Reduce the open item of an invoice: a credit note (capped at what is outstanding) or its cancellation (the whole outstanding). */
export async function settleReceivable(
  tx: Tx,
  p: { docId: string; kind: 'CREDIT_NOTE' | 'CANCEL'; amount: string; refId: string; date: string },
): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('credit.doc:' || $1::text, 0))`, [p.docId]);
  const r = await receivableOf(tx, 'INVOICE', p.docId, true);
  if (!r) throw new DomainError('NO_RECEIVABLE', 'the invoice has no credit portion');
  if (dec(p.amount) > dec(r.outstanding))
    throw new DomainError('CREDIT_NOTE_EXCEEDS_DUE', `only ${r.outstanding} is still due on the invoice; refund the rest in cash or another mode`, {
      outstanding: r.outstanding,
    });
  await tx.query(
    `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, ref_id, entry_date, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::numeric,$5,$6::date,$7)`,
    [uuidv7(), r.id, p.kind, p.amount, p.refId, p.date, tx.ctx.actorId],
  );
}

// ---- receipts (UC-164 / UC-165) ---------------------------------------------------------------------------------------------------------------
export interface ReceiptView {
  id: string;
  number: string;
  customerId: string;
  branchId: string;
  receiptDate: string;
  modeCode: string;
  reference: string | null;
  amount: string;
  allocated: string;
  onAccount: string;
  /** VOID = cancelled by a bounced cheque: it no longer counts as money received */
  status: 'ACTIVE' | 'VOID';
  cheque: { id: string; status: string; chequeNo: string; bank: string; chequeDate: string } | null;
  allocations: { receivableId: string; docNumber: string | null; amount: string }[];
}
const RCOLS = `p.id, p.number, p.customer_id, p.branch_id, to_char(p.receipt_date,'YYYY-MM-DD') AS receipt_date, p.mode_code, p.reference, p.amount::text,
  ${receiptAllocatedSql('p')}::text AS allocated, ${receiptVoidSql('p')} AS voided`;
const onAccountOf = (r: Record<string, any>): string => (r.voided ? '0.0000' : toFixed(sub(dec(r.amount as string), dec(r.allocated as string)), 4));
export async function getReceipt(tx: Tx, id: string, scope?: readonly string[]): Promise<ReceiptView> {
  assertId(id, 'receipt');
  const r = (await tx.query(`SELECT ${RCOLS} FROM credit.receipt p WHERE p.id = $1`, [id])).rows[0];
  if (!r) throw notFound('receipt');
  if (scope && scope.length > 0 && !scope.includes(r.branch_id)) throw notFound('receipt');
  const al = await tx.query(
    `SELECT e.receivable_id, v.doc_number, sum(e.amount)::text AS amount FROM credit.receivable_entry e JOIN credit.receivable v ON v.tenant_id = e.tenant_id AND v.id = e.receivable_id
      WHERE e.kind IN ('RECEIPT','UNALLOCATE') AND e.ref_id = $1 GROUP BY e.receivable_id, v.doc_number, v.due_date HAVING sum(e.amount) > 0 ORDER BY v.due_date, e.receivable_id`,
    [id],
  );
  const ch = (
    await tx.query(`SELECT id::text, status, cheque_no, bank, to_char(cheque_date,'YYYY-MM-DD') AS cheque_date FROM credit.cheque WHERE receipt_id = $1`, [id])
  ).rows[0];
  return {
    id: r.id,
    number: r.number,
    customerId: r.customer_id,
    branchId: r.branch_id,
    receiptDate: r.receipt_date,
    modeCode: r.mode_code,
    reference: r.reference,
    amount: r.amount,
    allocated: r.allocated,
    onAccount: onAccountOf(r),
    status: r.voided ? 'VOID' : 'ACTIVE',
    cheque: ch ? { id: ch.id, status: ch.status, chequeNo: ch.cheque_no, bank: ch.bank, chequeDate: ch.cheque_date } : null,
    allocations: al.rows.map((x) => ({ receivableId: x.receivable_id, docNumber: x.doc_number, amount: x.amount })),
  };
}
export async function listReceipts(
  tx: Tx,
  f: { customerId?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<Omit<ReceiptView, 'allocations' | 'cheque'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.scope && f.scope.length) {
    p.push([...f.scope]);
    where += ` AND p.branch_id = ANY($${p.length}::uuid[])`;
  }
  if (f.customerId) {
    p.push(await customerAliases(tx, f.customerId));
    where += ` AND p.customer_id = ANY($${p.length}::uuid[])`;
  }
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const r = await tx.query(`SELECT ${RCOLS} FROM credit.receipt p ${where} ORDER BY p.receipt_date DESC, p.created_at DESC LIMIT $${p.length}`, p);
  return r.rows.map((x) => ({
    id: x.id,
    number: x.number,
    customerId: x.customer_id,
    branchId: x.branch_id,
    receiptDate: x.receipt_date,
    modeCode: x.mode_code,
    reference: x.reference,
    amount: x.amount,
    allocated: x.allocated,
    onAccount: onAccountOf(x),
    status: x.voided ? 'VOID' : 'ACTIVE',
  }));
}

interface OpenItem {
  id: string;
  outstanding: string;
}
async function openItems(tx: Tx, customerId: string, ids?: readonly string[]): Promise<OpenItem[]> {
  // UC-165: with the setting on, interest and charge notes are paid before invoices; otherwise oldest due date first
  const first = (await getSettings(tx)).interestFirst ? `(r.doc_type NOT IN ('INTEREST','CHARGE')), ` : '';
  const r = await tx.query<OpenItem>(
    `SELECT r.id::text, ${outstandingSql('r')}::text AS outstanding FROM credit.receivable r WHERE r.customer_id = ANY($1::uuid[]) AND ${outstandingSql('r')} > 0 ${ids ? 'AND r.id = ANY($2::uuid[])' : ''}
      ORDER BY ${first}r.due_date, r.doc_date, r.created_at, r.id FOR UPDATE OF r`,
    ids ? [await customerAliases(tx, customerId), [...ids]] : [await customerAliases(tx, customerId)],
  );
  return r.rows;
}
async function allocate(
  tx: Tx,
  receiptId: string,
  customerId: string,
  date: string,
  available: bigint,
  requested: { receivableId: string; amount: string }[] | null,
): Promise<bigint> {
  let used = 0n;
  const put = (rid: string, amt: string) =>
    tx.query(
      `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, ref_id, entry_date, created_by) VALUES (shared.current_tenant(), $1,$2,'RECEIPT',$3::numeric,$4,$5::date,$6)`,
      [uuidv7(), rid, amt, receiptId, date, tx.ctx.actorId],
    );
  if (requested) {
    const open = new Map(
      (
        await openItems(
          tx,
          customerId,
          requested.map((x) => x.receivableId),
        )
      ).map((b) => [b.id, b.outstanding]),
    );
    for (const [i, a] of requested.entries()) {
      const out = open.get(a.receivableId);
      if (out === undefined) throw new DomainError('ALLOCATION_INVALID', `allocations[${i}].receivableId: is not an open item of this customer`);
      if (dec(a.amount) > dec(out))
        throw new DomainError('ALLOCATION_EXCEEDS_BALANCE', `allocations[${i}]: ${a.amount} is more than the ${out} still due`, { outstanding: out });
      used = add(used, dec(a.amount));
    }
    if (used > available) throw new DomainError('ALLOCATION_EXCEEDS_RECEIPT', 'the allocations add up to more than the unallocated amount of the receipt');
    for (const a of requested) await put(a.receivableId, a.amount);
    return used;
  }
  let remaining = available;
  for (const b of await openItems(tx, customerId)) {
    if (remaining <= 0n) break;
    const take = min(remaining, dec(b.outstanding));
    await put(b.id, toFixed(take, 4));
    remaining = sub(remaining, take);
    used = add(used, take);
  }
  return used;
}

/** UC-164: Dr the payment mode's ledger (M03) / Cr receivables (party = customer). Allocation is FIFO by due date unless named; what is left stays on the receipt as an advance. */
export async function createReceipt(tx: Tx, body: unknown, scope?: readonly string[], shiftId?: string | null): Promise<ReceiptView> {
  const i = parseReceipt(body);
  if (scope && scope.length > 0 && !scope.includes(i.branchId)) throw notFound('branch');
  await assertBranchActive(tx, i.branchId);
  await getCustomer(tx, i.customerId);
  const mode = await requireEnabledPaymentMode(tx, i.modeCode);
  const period = await assertPostingDateOpen(tx, i.receiptDate);
  await lockCustomer(tx, i.customerId);
  const id = uuidv7();
  const number = await allocateNumber(tx, { branchId: i.branchId, docType: 'RECEIPT', fy: period.fyLabel });
  await tx.query(
    `INSERT INTO credit.receipt (tenant_id, id, number, customer_id, branch_id, receipt_date, mode_code, reference, cheque_no, cheque_bank, cheque_date, amount, shift_id, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10::date,$11::numeric,$12,$13)`,
    [
      id,
      number,
      i.customerId,
      i.branchId,
      i.receiptDate,
      i.modeCode,
      i.reference,
      i.chequeNo,
      i.chequeBank,
      i.chequeDate,
      i.amount,
      shiftId ?? null,
      tx.ctx.actorId,
    ],
  );
  if (i.modeCode === 'CHEQUE') {
    const chequeId = uuidv7();
    await tx.query(
      `INSERT INTO credit.cheque (tenant_id, id, receipt_id, customer_id, branch_id, cheque_no, bank, cheque_date, amount) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7::date,$8::numeric)`,
      [chequeId, id, i.customerId, i.branchId, i.chequeNo, i.chequeBank, i.chequeDate, i.amount],
    );
    await tx.query(
      `INSERT INTO credit.cheque_event (tenant_id, id, cheque_id, event, event_date, actor_id) VALUES (shared.current_tenant(), $1,$2,'RECEIVED',$3::date,$4)`,
      [uuidv7(), chequeId, i.receiptDate, tx.ctx.actorId],
    );
  }
  const used = i.allocations && i.allocations.length === 0 ? 0n : await allocate(tx, id, i.customerId, i.receiptDate, dec(i.amount), i.allocations);
  await postJournal(tx, {
    journalDate: i.receiptDate,
    sourceType: 'credit.receipt',
    sourceId: id,
    purpose: 'RECEIPT',
    lines: [
      { accountId: mode.ledgerAccountId, debit: i.amount, branchId: i.branchId },
      { accountCode: '1100', credit: i.amount, branchId: i.branchId, partyType: 'CUSTOMER', partyId: i.customerId },
    ],
  });
  await audit(tx, 'credit.receipt.create', 'credit.receipt', id, { number, amount: i.amount, allocated: toFixed(used, 4), mode: i.modeCode });
  await writeOutbox(tx, {
    aggregateType: 'Receipt',
    aggregateId: id,
    eventType: 'CustomerPaymentReceived',
    payload: { receiptId: id, number, customerId: i.customerId, amount: i.amount },
  });
  return getReceipt(tx, id, scope);
}
/** UC-165: apply the unallocated part of a receipt (an on-account advance) to items that are open now. Appends entries; nothing is edited. */
export async function allocateReceipt(tx: Tx, receiptId: string, body: unknown, scope?: readonly string[]): Promise<ReceiptView> {
  const requested = parseAllocations(body);
  assertId(receiptId, 'receipt');
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('credit.receipt:' || $1::text, 0))`, [receiptId]);
  const cur = await getReceipt(tx, receiptId, scope);
  if (cur.status === 'VOID') throw new DomainError('RECEIPT_VOID', 'the receipt was cancelled by a bounced cheque');
  const free = dec(cur.onAccount);
  if (free <= 0n) throw new DomainError('NO_ADVANCE', 'the receipt is fully allocated');
  await lockCustomer(tx, cur.customerId);
  const used = await allocate(tx, receiptId, cur.customerId, await today(tx), free, requested);
  await audit(tx, 'credit.receipt.allocate', 'credit.receipt', receiptId, { allocated: toFixed(used, 4) });
  return getReceipt(tx, receiptId, scope);
}

/**
 * UC-165: take back (part of) what a receipt allocated. Nothing is edited: a NEGATIVE entry is appended per item, so the item's outstanding goes back up and the history stays. With no
 * list everything the receipt allocated is taken back. The money stays on the receipt as an on-account advance, ready to be allocated again (a new allocation, not an edit).
 */
export async function unallocateReceipt(tx: Tx, receiptId: string, body: unknown, scope?: readonly string[]): Promise<ReceiptView> {
  const requested = parseAllocations(body ?? {});
  assertId(receiptId, 'receipt');
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('credit.receipt:' || $1::text, 0))`, [receiptId]);
  const cur = await getReceipt(tx, receiptId, scope);
  if (cur.status === 'VOID') throw new DomainError('RECEIPT_VOID', 'the receipt was cancelled by a bounced cheque');
  await lockCustomer(tx, cur.customerId);
  const taken = await takeBack(tx, receiptId, requested, await today(tx));
  await audit(tx, 'credit.receipt.unallocate', 'credit.receipt', receiptId, { takenBack: toFixed(taken, 4) });
  await writeOutbox(tx, {
    aggregateType: 'Receipt',
    aggregateId: receiptId,
    eventType: 'PaymentUnallocated',
    payload: { receiptId, amount: toFixed(taken, 4) },
  });
  return getReceipt(tx, receiptId, scope);
}
/** Appends the UNALLOCATE entries; `requested` null = all of it. Returns the total taken back. Used by the bounce flow too. */
export async function takeBack(tx: Tx, receiptId: string, requested: { receivableId: string; amount: string }[] | null, date: string): Promise<bigint> {
  const have = await tx.query<{ receivable_id: string; amt: string }>(
    `SELECT e.receivable_id::text, sum(e.amount)::text AS amt FROM credit.receivable_entry e WHERE e.kind IN ('RECEIPT','UNALLOCATE') AND e.ref_id = $1
      GROUP BY e.receivable_id HAVING sum(e.amount) > 0 ORDER BY e.receivable_id`,
    [receiptId],
  );
  const mine = new Map(have.rows.map((x) => [x.receivable_id, x.amt]));
  const plan: { receivableId: string; amount: string }[] = [];
  if (requested) {
    for (const [i, a] of requested.entries()) {
      const there = mine.get(a.receivableId);
      if (there === undefined)
        throw new DomainError('UNALLOCATE_EXCEEDS_ALLOCATION', `allocations[${i}].receivableId: the receipt has nothing allocated to this item`);
      if (dec(a.amount) > dec(there))
        throw new DomainError('UNALLOCATE_EXCEEDS_ALLOCATION', `allocations[${i}]: ${a.amount} is more than the ${there} the receipt allocated to this item`, {
          allocated: there,
        });
      plan.push(a);
    }
  } else for (const [rid, amt] of mine) plan.push({ receivableId: rid, amount: amt });
  if (plan.length === 0) throw new DomainError('NOTHING_TO_UNALLOCATE', 'the receipt has no allocation to take back');
  let total = 0n;
  for (const a of plan) {
    await tx.query(`SELECT 1 FROM credit.receivable WHERE id = $1 FOR UPDATE`, [a.receivableId]);
    await tx.query(
      `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, ref_id, entry_date, created_by) VALUES (shared.current_tenant(), $1,$2,'UNALLOCATE',$3::numeric,$4,$5::date,$6)`,
      [uuidv7(), a.receivableId, `-${toFixed(dec(a.amount), 4)}`, receiptId, date, tx.ctx.actorId],
    );
    total = add(total, dec(a.amount));
  }
  return total;
}

// ---- ledger and ageing (UC-166 / UC-167) -------------------------------------------------------------------------------------------------------
export async function customerLedger(tx: Tx, customerId: string, f: { from?: string; to?: string } = {}) {
  assertId(customerId, 'customer');
  await getCustomer(tx, customerId);
  return partyLedger(tx, { partyType: 'CUSTOMER', partyId: customerId, ...f });
}
export interface AgingRow {
  customerId: string;
  customerName: string;
  buckets: Record<string, string>;
  total: string;
  onAccount: string;
}
export async function receivablesAging(
  tx: Tx,
  asOn: string,
  f: { branchScope?: readonly string[]; village?: string; categoryId?: string; customerId?: string; officerId?: string; territoryId?: string } = {},
): Promise<{ asOn: string; rows: AgingRow[]; totals: Record<string, string> }> {
  const p: unknown[] = [asOn];
  let where = `WHERE r.doc_date <= $1::date`;
  if (f.branchScope && f.branchScope.length) {
    p.push([...f.branchScope]);
    where += ` AND r.branch_id = ANY($${p.length}::uuid[])`;
  }
  if (f.village) {
    p.push(f.village);
    where += ` AND lower(c.village) = lower($${p.length})`;
  }
  if (f.categoryId) {
    p.push(f.categoryId);
    where += ` AND c.category_id::text = $${p.length}`;
  }
  if (f.customerId) {
    p.push(await customerAliases(tx, f.customerId));
    where += ` AND r.customer_id = ANY($${p.length}::uuid[])`;
  }
  // UC-167 with M08 UC-158: the customers of a field officer (villages of the officer's territories), or of one territory
  if (f.officerId) {
    p.push(f.officerId);
    where += ` AND ${officerCustomersSql('c', `$${p.length}`)}`;
  }
  if (f.territoryId) {
    p.push(f.territoryId);
    where += ` AND c.village_id IN (SELECT village_id FROM customer.territory_village WHERE territory_id::text = $${p.length})`;
  }
  // historical: only settlements dated on or before the as-on date count, so an old date shows what was open then
  const rows = (
    await tx.query(
      `SELECT coalesce(s.id, c.id)::text AS customer_id, coalesce(s.name, c.name) AS name, to_char(r.due_date,'YYYY-MM-DD') AS due,
            (r.amount - coalesce((SELECT sum(e.amount) FROM credit.receivable_entry e WHERE e.tenant_id = r.tenant_id AND e.receivable_id = r.id AND e.entry_date <= $1::date), 0))::text AS due_amt
       FROM credit.receivable r JOIN customer.customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id LEFT JOIN customer.customer s ON s.tenant_id = c.tenant_id AND s.id = c.merged_into ${where} ORDER BY coalesce(s.name, c.name)`,
      p,
    )
  ).rows;
  const by = new Map<string, AgingRow>();
  const zero = () => Object.fromEntries(AGING_BUCKETS.map((b) => [b, '0.0000']));
  const totals: Record<string, bigint> = Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0n]));
  for (const x of rows) {
    if (dec(x.due_amt) <= 0n) continue;
    const row = by.get(x.customer_id) ?? { customerId: x.customer_id, customerName: x.name, buckets: zero(), total: '0.0000', onAccount: '0.0000' };
    const b = agingBucket(x.due, asOn);
    row.buckets[b] = toFixed(add(dec(row.buckets[b]!), dec(x.due_amt)), 4);
    row.total = toFixed(add(dec(row.total), dec(x.due_amt)), 4);
    totals[b] = add(totals[b]!, dec(x.due_amt));
    by.set(x.customer_id, row);
  }
  // advances on account as on the date: receipts up to it, less what was allocated up to it, less receipts cancelled by a bounced cheque up to it
  const adv = await tx.query(
    `SELECT coalesce(c.merged_into, p.customer_id)::text AS customer_id, sum(p.amount - ${receiptAllocatedSql('p', '$1')})::text AS adv
       FROM credit.receipt p JOIN customer.customer c ON c.tenant_id = p.tenant_id AND c.id = p.customer_id
      WHERE p.receipt_date <= $1::date AND NOT ${receiptVoidSql('p', '$1')} GROUP BY coalesce(c.merged_into, p.customer_id)`,
    [asOn],
  );
  // A customer who has paid more than the dues has no open item, but the advance is real money on the account (it is in control account 1100): list that customer too, or the receivables
  // reconciliation shows a variance that is not there. Only for an unfiltered view or a named customer: the other filters (village, category, officer, territory, branch) select on open items.
  const unfiltered = !f.village && !f.categoryId && !f.officerId && !f.territoryId && !(f.branchScope && f.branchScope.length);
  const wanted = f.customerId ? new Set(await customerAliases(tx, f.customerId)) : null;
  const orphan: { id: string; adv: bigint }[] = [];
  for (const a of adv.rows) {
    const row = by.get(a.customer_id);
    if (row && dec(a.adv) > 0n) row.onAccount = toFixed(dec(a.adv), 4);
    else if (!row && unfiltered && dec(a.adv) > 0n && (!wanted || wanted.has(a.customer_id))) orphan.push({ id: a.customer_id, adv: dec(a.adv) });
  }
  if (orphan.length) {
    const names = await tx.query<{ id: string; name: string }>(`SELECT id::text, name FROM customer.customer WHERE id = ANY($1::uuid[]) ORDER BY name`, [
      orphan.map((o) => o.id),
    ]);
    const nm = new Map(names.rows.map((x) => [x.id, x.name]));
    for (const o of orphan)
      by.set(o.id, { customerId: o.id, customerName: nm.get(o.id) ?? '', buckets: zero(), total: '0.0000', onAccount: toFixed(o.adv, 4) });
  }
  return { asOn, rows: [...by.values()], totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, toFixed(v, 4)])) };
}

/** Cash taken by receipts recorded in a shift (UC-131 expected cash). */
export async function cashReceivedInShift(tx: Tx, shiftId: string): Promise<string> {
  const r = await tx.query<{ v: string }>(`SELECT coalesce(sum(amount), 0)::text AS v FROM credit.receipt WHERE shift_id = $1 AND mode_code = 'CASH'`, [
    shiftId,
  ]);
  return r.rows[0]!.v;
}

// ---- M08 ports: opening dues of an imported customer (UC-153) and the balance move of a customer merge (UC-154) ---------------------------------------------------------------
/**
 * An opening due: the customer owed `amount` when the franchise started using the system. Books Dr Receivables (party = the customer) / Cr Opening balance equity and registers
 * an OPENING receivable so it is settled by receipts and shows in the ageing like any other item.
 */
export async function postOpeningDue(tx: Tx, p: { customerId: string; branchId: string; amount: string; asOnDate: string }): Promise<string> {
  assertId(p.customerId, 'customer');
  const docId = uuidv7();
  const due = await dueDateOn(tx, p.customerId, p.asOnDate);
  await postJournal(tx, {
    journalDate: p.asOnDate,
    sourceType: 'credit.opening',
    sourceId: docId,
    purpose: 'OPENING_DUE',
    lines: [
      { accountCode: '1100', debit: p.amount, branchId: p.branchId, partyType: 'CUSTOMER', partyId: p.customerId },
      { accountCode: '3020', credit: p.amount, branchId: p.branchId },
    ],
  });
  const id = await registerReceivable(tx, {
    customerId: p.customerId,
    branchId: p.branchId,
    docType: 'OPENING',
    docId,
    docNumber: 'OPENING',
    docDate: p.asOnDate,
    dueDate: due < p.asOnDate ? p.asOnDate : due,
    amount: p.amount,
  });
  await audit(tx, 'credit.opening_due', 'credit.receivable', id, { customerId: p.customerId, amount: p.amount });
  return id;
}
/** UC-154: the party balance of the old record moves to the survivor in one reclass journal. Nothing posted is edited. */
export async function reclassCustomerBalance(
  tx: Tx,
  p: { fromId: string; toId: string; mergeId: string; asOnDate: string },
): Promise<{ journalId: string; amount: string; direction: 'DEBIT' | 'CREDIT' } | null> {
  const bal = dec(await partyBalance(tx, 'CUSTOMER', p.fromId)); // debit - credit: positive = the customer owes
  if (bal === 0n) return null;
  const amount = toFixed(bal < 0n ? -bal : bal, 4);
  const owes = bal > 0n;
  const { journalId } = await postJournal(tx, {
    journalDate: p.asOnDate,
    sourceType: 'customer.merge',
    sourceId: p.mergeId,
    purpose: 'MERGE_RECLASS',
    lines: owes
      ? [
          { accountCode: '1100', debit: amount, partyType: 'CUSTOMER', partyId: p.toId },
          { accountCode: '1100', credit: amount, partyType: 'CUSTOMER', partyId: p.fromId },
        ]
      : [
          { accountCode: '1100', debit: amount, partyType: 'CUSTOMER', partyId: p.fromId },
          { accountCode: '1100', credit: amount, partyType: 'CUSTOMER', partyId: p.toId },
        ],
  });
  return { journalId, amount, direction: owes ? 'DEBIT' : 'CREDIT' };
}
export async function undoReclassCustomerBalance(
  tx: Tx,
  p: {
    fromId: string;
    toId: string;
    mergeId: string;
    mergedAt: string;
    ledger: { journalId: string; amount: string; direction: 'DEBIT' | 'CREDIT' } | null;
    asOnDate: string;
  },
): Promise<void> {
  // the old record must be untouched since the merge: no new journal lines on it (other than the reclass itself) and no receipts
  const busy = await tx.query<{ n: string }>(
    `SELECT (SELECT count(*) FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
              WHERE jl.party_type = 'CUSTOMER' AND jl.party_id = $1 AND j.created_at > $2::timestamptz AND NOT (j.source_type = 'customer.merge' AND j.source_id = $3))
          + (SELECT count(*) FROM credit.receipt WHERE customer_id = $1 AND created_at > $2::timestamptz) AS n`,
    [p.fromId, p.mergedAt, p.mergeId],
  );
  if (Number(busy.rows[0]!.n) > 0)
    throw new DomainError('MERGE_NOT_UNDOABLE', 'the old record has had financial activity since the merge, so the merge cannot be undone');
  if (p.ledger)
    await reverseJournal(tx, {
      sourceType: 'customer.merge',
      sourceId: p.mergeId,
      purpose: 'MERGE_RECLASS',
      reversePurpose: 'MERGE_UNDO',
      journalDate: p.asOnDate,
    });
}

// ---- figures for M08 segments (UC-156) and category defaults (UC-144) ----------------------------------------------------------------------------------------------------------
/** Customers whose open dues add up to more than `amount` (a customer merged into another counts for the survivor). */
export async function customersOutstandingAbove(tx: Tx, amount: number): Promise<Set<string>> {
  const r = await tx.query<{ cid: string }>(
    `SELECT coalesce(c.merged_into, r.customer_id)::text AS cid FROM credit.receivable r JOIN customer.customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
      GROUP BY 1 HAVING sum(${outstandingSql('r')}) > $1::numeric`,
    [amount],
  );
  return new Set(r.rows.map((x) => x.cid));
}
export async function customersOnCreditHold(tx: Tx): Promise<Set<string>> {
  return new Set((await tx.query<{ id: string }>(`SELECT customer_id::text AS id FROM credit.account WHERE hold`)).rows.map((x) => x.id));
}
/**
 * UC-144: a new customer of a category with a default credit term gets a credit account on that term, with a limit of zero (cash only until someone sets a limit). Nothing happens when the
 * customer already has an account or the term is not active.
 */
export async function assignDefaultTerm(tx: Tx, customerId: string, termId: string): Promise<boolean> {
  assertId(customerId, 'customer');
  const t = await tx.query(`SELECT 1 FROM credit.term WHERE id = $1 AND status = 'ACTIVE'`, [termId]);
  if (!t.rowCount) return false;
  const r = await tx.query(
    `INSERT INTO credit.account (tenant_id, customer_id, credit_limit, term_id, updated_by) VALUES (shared.current_tenant(), $1, 0, $2, $3) ON CONFLICT DO NOTHING RETURNING customer_id`,
    [customerId, termId, tx.ctx.actorId],
  );
  if (r.rowCount) await audit(tx, 'credit.account.default_term', 'credit.account', customerId, { termId });
  return (r.rowCount ?? 0) > 0;
}
