import { DomainError, dec, toFixed, uuidv7, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { assertPostingDateOpen } from '#org';
import { postJournal, reverseJournal } from '#finance';
import { registerReceivable, setCreditHold, takeBack } from './credit.ts';
import { assertId, audit, getSettings, lockCustomer, notFound, today } from './common.ts';
import { parseBounce, parseChequeDate } from '../domain/collections.ts';

// M09 UC-171 cheque register: a cheque receipt enters as RECEIVED (post-dated when its date is after the receipt date), is DEPOSITED on or after the cheque date, then CLEARED or BOUNCED.
// A bounce cancels the receipt: the allocations are taken back, the receipt journal is reversed, the receipt stops counting as money received, and the bank charge (if any) becomes a new open
// item of the customer. Nothing posted is edited; each step is a new entry.

export type ChequeStatus = 'RECEIVED' | 'DEPOSITED' | 'CLEARED' | 'BOUNCED';
export interface ChequeView {
  id: string;
  receiptId: string;
  receiptNumber: string;
  customerId: string;
  customerName: string;
  branchId: string;
  chequeNo: string;
  bank: string;
  chequeDate: string;
  receiptDate: string;
  amount: string;
  status: ChequeStatus;
  /** the cheque is dated after the day it was received */
  postDated: boolean;
  /** RECEIVED and its date has come: it can be deposited */
  readyToDeposit: boolean;
  depositedOn: string | null;
  clearedOn: string | null;
  bouncedOn: string | null;
  bounceReason: string | null;
  bounceCharge: string;
  version: number;
}
const COLS = `ch.id::text, ch.receipt_id::text, r.number AS receipt_number, ch.customer_id::text, c.name AS customer_name, ch.branch_id::text, ch.cheque_no, ch.bank,
  to_char(ch.cheque_date,'YYYY-MM-DD') AS cheque_date, to_char(r.receipt_date,'YYYY-MM-DD') AS receipt_date, ch.amount::text, ch.status,
  to_char(ch.deposited_on,'YYYY-MM-DD') AS deposited_on, to_char(ch.cleared_on,'YYYY-MM-DD') AS cleared_on, to_char(ch.bounced_on,'YYYY-MM-DD') AS bounced_on,
  ch.bounce_reason, ch.bounce_charge::text, ch.version`;
const FROM = `FROM credit.cheque ch JOIN credit.receipt r ON r.tenant_id = ch.tenant_id AND r.id = ch.receipt_id JOIN customer.customer c ON c.tenant_id = ch.tenant_id AND c.id = ch.customer_id`;
const view = (x: Record<string, any>, day: string): ChequeView => ({
  id: x.id,
  receiptId: x.receipt_id,
  receiptNumber: x.receipt_number,
  customerId: x.customer_id,
  customerName: x.customer_name,
  branchId: x.branch_id,
  chequeNo: x.cheque_no,
  bank: x.bank,
  chequeDate: x.cheque_date,
  receiptDate: x.receipt_date,
  amount: x.amount,
  status: x.status,
  postDated: x.cheque_date > x.receipt_date,
  readyToDeposit: x.status === 'RECEIVED' && x.cheque_date <= day,
  depositedOn: x.deposited_on,
  clearedOn: x.cleared_on,
  bouncedOn: x.bounced_on,
  bounceReason: x.bounce_reason,
  bounceCharge: x.bounce_charge,
  version: x.version,
});
export async function listCheques(
  tx: Tx,
  f: { status?: string; customerId?: string; postDated?: boolean; branchScope?: readonly string[]; limit?: number } = {},
): Promise<ChequeView[]> {
  const day = await today(tx);
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.status) {
    p.push(f.status.split(','));
    where += ` AND ch.status = ANY($${p.length}::text[])`;
  }
  if (f.customerId) {
    p.push(f.customerId);
    where += ` AND ch.customer_id::text = $${p.length}`;
  }
  if (f.postDated) where += ` AND ch.status = 'RECEIVED' AND ch.cheque_date > r.receipt_date`;
  if (f.branchScope && f.branchScope.length) {
    p.push([...f.branchScope]);
    where += ` AND ch.branch_id = ANY($${p.length}::uuid[])`;
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(`SELECT ${COLS} ${FROM} ${where} ORDER BY ch.cheque_date, ch.created_at, ch.id LIMIT $${p.length}`, p);
  return r.rows.map((x) => view(x, day));
}
export async function getCheque(tx: Tx, id: string, scope?: readonly string[], lock = false): Promise<ChequeView> {
  assertId(id, 'cheque');
  const r = (await tx.query(`SELECT ${COLS} ${FROM} WHERE ch.id = $1 ${lock ? 'FOR UPDATE OF ch' : ''}`, [id])).rows[0];
  if (!r) throw notFound('cheque');
  if (scope && scope.length > 0 && !scope.includes(r.branch_id)) throw notFound('cheque');
  return view(r, await today(tx));
}
async function event(tx: Tx, chequeId: string, ev: ChequeStatus, date: string, reason: string | null): Promise<void> {
  await tx.query(
    `INSERT INTO credit.cheque_event (tenant_id, id, cheque_id, event, event_date, reason, actor_id) VALUES (shared.current_tenant(), $1,$2,$3,$4::date,$5,$6)`,
    [uuidv7(), chequeId, ev, date, reason, tx.ctx.actorId],
  );
}
export async function chequeEvents(tx: Tx, chequeId: string): Promise<{ event: string; date: string; reason: string | null; at: string }[]> {
  assertId(chequeId, 'cheque');
  return (
    await tx.query(
      `SELECT event, to_char(event_date,'YYYY-MM-DD') AS d, reason, created_at FROM credit.cheque_event WHERE cheque_id = $1 ORDER BY created_at, id`,
      [chequeId],
    )
  ).rows.map((x) => ({ event: x.event, date: x.d, reason: x.reason, at: new Date(x.created_at).toISOString() }));
}
const bad = (cur: ChequeView, want: string): DomainError => new DomainError('CHEQUE_INVALID_STATE', `a ${cur.status.toLowerCase()} cheque cannot be ${want}`);

/** The cheque goes to the bank. A post-dated cheque cannot be deposited before the date written on it. */
export async function depositCheque(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ChequeView> {
  const { date } = parseChequeDate(body);
  const cur = await getCheque(tx, id, scope, true);
  if (cur.status !== 'RECEIVED') throw bad(cur, 'deposited');
  const on = date ?? (await today(tx));
  if (on < cur.chequeDate) throw new DomainError('CHEQUE_NOT_DUE', `the cheque is dated ${cur.chequeDate}; it cannot be deposited before that date`);
  if (on < cur.receiptDate)
    throw new DomainError('VALIDATION_FAILED', 'date: cannot be before the day the cheque was received', {
      errors: [{ field: 'date', message: 'is before the receipt date' }],
    });
  await tx.query(`UPDATE credit.cheque SET status = 'DEPOSITED', deposited_on = $2::date, version = version + 1, updated_at = now() WHERE id = $1`, [id, on]);
  await event(tx, id, 'DEPOSITED', on, null);
  await audit(tx, 'credit.cheque.deposit', 'credit.cheque', id, { date: on });
  return getCheque(tx, id, scope);
}
/** The bank honoured it. */
export async function clearCheque(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ChequeView> {
  const { date } = parseChequeDate(body);
  const cur = await getCheque(tx, id, scope, true);
  if (cur.status !== 'DEPOSITED') throw bad(cur, 'cleared');
  const on = date ?? (await today(tx));
  if (cur.depositedOn && on < cur.depositedOn)
    throw new DomainError('VALIDATION_FAILED', 'date: cannot be before the deposit date', {
      errors: [{ field: 'date', message: 'is before the deposit date' }],
    });
  await tx.query(`UPDATE credit.cheque SET status = 'CLEARED', cleared_on = $2::date, version = version + 1, updated_at = now() WHERE id = $1`, [id, on]);
  await event(tx, id, 'CLEARED', on, null);
  await audit(tx, 'credit.cheque.clear', 'credit.cheque', id, { date: on });
  await writeOutbox(tx, {
    aggregateType: 'Receipt',
    aggregateId: cur.receiptId,
    eventType: 'ChequeCleared',
    payload: { chequeId: id, receiptId: cur.receiptId },
  });
  return getCheque(tx, id, scope);
}
/**
 * The bank returned it. A reason is required. The receipt is cancelled: its allocations are taken back (the dues are open again), its journal is reversed, and it no longer counts as money
 * received. A bounce charge (the franchise default or the amount given) becomes a new open item of the customer; the franchise may also put the customer on credit hold.
 */
export async function bounceCheque(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ChequeView> {
  const b = parseBounce(body);
  const cur = await getCheque(tx, id, scope, true);
  if (cur.status !== 'DEPOSITED') throw bad(cur, 'bounced');
  const on = b.date ?? (await today(tx));
  if (cur.depositedOn && on < cur.depositedOn)
    throw new DomainError('VALIDATION_FAILED', 'date: cannot be before the deposit date', {
      errors: [{ field: 'date', message: 'is before the deposit date' }],
    });
  await assertPostingDateOpen(tx, on);
  await lockCustomer(tx, cur.customerId);
  const cfg = await getSettings(tx);
  const have = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM (SELECT receivable_id FROM credit.receivable_entry WHERE kind IN ('RECEIPT','UNALLOCATE') AND ref_id = $1 GROUP BY receivable_id HAVING sum(amount) > 0) t`,
    [cur.receiptId],
  );
  if (Number(have.rows[0]!.n) > 0) await takeBack(tx, cur.receiptId, null, on);
  await reverseJournal(tx, { sourceType: 'credit.receipt', sourceId: cur.receiptId, purpose: 'RECEIPT', reversePurpose: 'RECEIPT_BOUNCE', journalDate: on });
  await tx.query(`INSERT INTO credit.receipt_void (tenant_id, receipt_id, reason, voided_by, void_date) VALUES (shared.current_tenant(), $1,$2,$3,$4::date)`, [
    cur.receiptId,
    `cheque ${cur.chequeNo} bounced: ${b.reason}`,
    tx.ctx.actorId,
    on,
  ]);
  const charge = b.charge ?? cfg.bounceCharge;
  await tx.query(
    `UPDATE credit.cheque SET status = 'BOUNCED', bounced_on = $2::date, bounce_reason = $3, bounce_charge = $4::numeric, version = version + 1, updated_at = now() WHERE id = $1`,
    [id, on, b.reason, toFixed(dec(charge), 4)],
  );
  await event(tx, id, 'BOUNCED', on, b.reason);
  if (dec(charge) > 0n) {
    await postJournal(tx, {
      journalDate: on,
      sourceType: 'credit.cheque',
      sourceId: id,
      purpose: 'BOUNCE_CHARGE',
      lines: [
        { accountCode: '1100', debit: toFixed(dec(charge), 4), branchId: cur.branchId, partyType: 'CUSTOMER', partyId: cur.customerId },
        { accountCode: '4900', credit: toFixed(dec(charge), 4), branchId: cur.branchId },
      ],
    });
    await registerReceivable(tx, {
      customerId: cur.customerId,
      branchId: cur.branchId,
      docType: 'CHARGE',
      docId: id,
      docNumber: `BOUNCE-${cur.chequeNo}`,
      docDate: on,
      dueDate: on,
      amount: toFixed(dec(charge), 4),
    });
  }
  if (cfg.holdOnBounce) await setCreditHold(tx, cur.customerId, true, { reason: `Cheque ${cur.chequeNo} bounced: ${b.reason}` }, { source: 'CHEQUE_BOUNCE' });
  await audit(tx, 'credit.cheque.bounce', 'credit.cheque', id, { reason: b.reason, charge: toFixed(dec(charge), 4), hold: cfg.holdOnBounce });
  await writeOutbox(tx, {
    aggregateType: 'Customer',
    aggregateId: cur.customerId,
    eventType: 'ChequeBounced',
    payload: { chequeId: id, receiptId: cur.receiptId, customerId: cur.customerId, amount: cur.amount },
  });
  return getCheque(tx, id, scope);
}
