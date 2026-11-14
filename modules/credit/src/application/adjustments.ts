import { DomainError, Reader, add, dec, min, sub, toFixed, uuidv7, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive, assertPostingDateOpen } from '#org';
import { customerAliases, getCustomer } from '#customer';
import { postJournal } from '#finance';
import { registerReceivable } from './credit.ts';
import { audit, businessDate, lockCustomer, nextNumber, outstandingSql } from './common.ts';

// M09 UC-356 customer credit / debit adjustments. A CREDIT adjustment lowers what the customer owes: it settles open items with an append-only ADJUSTMENT entry (oldest first, or the items
// named) and posts Dr <contra / expense account> / Cr receivables (party = customer). A DEBIT adjustment raises it: a new CHARGE open item and Dr receivables (party) / Cr <income account>.
// Nothing is edited: a correction is another adjustment. The party ledger and the receivables control account always move together, in one transaction, so subledger and GL reconcile.
// Authorization (credit.adjustment) is checked at the API boundary; a reason is mandatory; a retried request (same idempotency key) posts once.

/** The only accounts an adjustment may use on the other side of the receivable: a closed list, so a typo cannot post to an unrelated account. */
export const CREDIT_ACCOUNTS = ['4030', '4040', '5050'] as const;
export const DEBIT_ACCOUNTS = ['4900', '4910'] as const;

export interface AdjustmentInput {
  customerId: string;
  branchId: string;
  kind: 'CREDIT' | 'DEBIT';
  amount: string;
  reason: string;
  adjustmentDate: string | null;
  accountCode: string;
  receivableIds: string[] | null;
  idempotencyKey: string;
}
export function parseAdjustment(body: unknown): AdjustmentInput {
  const r = new Reader(body, ['customerId', 'branchId', 'kind', 'amount', 'reason', 'adjustmentDate', 'accountCode', 'receivableIds', 'idempotencyKey']);
  const customerId = r.uuid('customerId', { required: true });
  const branchId = r.uuid('branchId', { required: true });
  const kind = r.str('kind', { required: true, min: 5, max: 6 });
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true, max: '999999999999' });
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  const date = r.date('adjustmentDate', { nullable: true });
  const account = r.str('accountCode', { max: 10, nullable: true });
  const idem = r.str('idempotencyKey', { min: 1, max: 100, required: true });
  const list = r.arr('receivableIds', 200);
  if (kind !== undefined && kind !== 'CREDIT' && kind !== 'DEBIT') r.fail('kind', 'must be CREDIT or DEBIT');
  const ids: string[] = [];
  for (const [i, v] of (list ?? []).entries()) {
    if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
      r.fail(`receivableIds[${i}]`, 'must be an id (uuid)');
    else if (ids.includes(v)) r.fail(`receivableIds[${i}]`, 'is listed twice');
    else ids.push(v);
  }
  if (kind === 'DEBIT' && list && list.length > 0) r.fail('receivableIds', 'a debit adjustment creates a new item; it names none');
  const allowed: readonly string[] = kind === 'DEBIT' ? DEBIT_ACCOUNTS : CREDIT_ACCOUNTS;
  const accountCode = account ?? allowed[0]!;
  if (kind && !allowed.includes(accountCode)) r.fail('accountCode', `for a ${kind} adjustment use one of ${allowed.join(', ')}`);
  r.done();
  return {
    customerId: customerId!,
    branchId: branchId!,
    kind: kind as 'CREDIT' | 'DEBIT',
    amount: amount!,
    reason: reason!,
    adjustmentDate: date ?? null,
    accountCode,
    receivableIds: list ? ids : null,
    idempotencyKey: idem!,
  };
}

export interface AdjustmentView {
  id: string;
  number: string;
  customerId: string;
  branchId: string;
  kind: 'CREDIT' | 'DEBIT';
  amount: string;
  accountCode: string;
  reason: string;
  adjustmentDate: string;
  items: { receivableId: string; amount: string }[];
  replayed: boolean;
}
async function view(tx: Tx, id: string, replayed: boolean): Promise<AdjustmentView> {
  const a = (
    await tx.query(
      `SELECT id::text, number, customer_id::text, branch_id::text, kind, amount::text, account_code, reason, to_char(adjustment_date,'YYYY-MM-DD') AS d FROM credit.adjustment WHERE id = $1`,
      [id],
    )
  ).rows[0];
  if (!a) throw new DomainError('NOT_FOUND', 'adjustment not found');
  const items = (await tx.query(`SELECT receivable_id::text, amount::text FROM credit.adjustment_item WHERE adjustment_id = $1 ORDER BY id`, [id])).rows;
  return {
    id: a.id,
    number: a.number,
    customerId: a.customer_id,
    branchId: a.branch_id,
    kind: a.kind,
    amount: a.amount,
    accountCode: a.account_code,
    reason: a.reason,
    adjustmentDate: a.d,
    items: items.map((x) => ({ receivableId: x.receivable_id, amount: x.amount })),
    replayed,
  };
}
export async function getAdjustment(tx: Tx, id: string): Promise<AdjustmentView> {
  return view(tx, id, false);
}
export async function listAdjustments(tx: Tx, f: { customerId?: string; limit?: number } = {}): Promise<AdjustmentView[]> {
  const rows = (
    await tx.query(`SELECT id::text FROM credit.adjustment WHERE ($1::uuid IS NULL OR customer_id = $1) ORDER BY created_at DESC, id DESC LIMIT $2`, [
      f.customerId ?? null,
      Math.min(Math.max(f.limit ?? 100, 1), 500),
    ])
  ).rows;
  return Promise.all(rows.map((r) => view(tx, r.id, false)));
}

export async function createAdjustment(tx: Tx, body: unknown, scope?: readonly string[]): Promise<AdjustmentView> {
  const i = parseAdjustment(body);
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'an adjustment is made by a person');
  if (scope && scope.length > 0 && !scope.includes(i.branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
  // the customer lock also serialises a retry of the same key, so the replay check below is race free
  await lockCustomer(tx, i.customerId);
  const prior = (await tx.query(`SELECT id::text, customer_id::text, kind, amount::text FROM credit.adjustment WHERE idempotency_key = $1`, [i.idempotencyKey]))
    .rows[0];
  if (prior) {
    if (prior.customer_id !== i.customerId || prior.kind !== i.kind || dec(prior.amount) !== dec(i.amount))
      throw new DomainError('IDEMPOTENCY_CONFLICT', 'this idempotency key was used for a different adjustment');
    return view(tx, prior.id, true);
  }
  const customer = await getCustomer(tx, i.customerId);
  if (customer.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', 'the customer is inactive');
  await assertBranchActive(tx, i.branchId);
  const day = await businessDate(tx, i.adjustmentDate);
  await assertPostingDateOpen(tx, day);
  const id = uuidv7();
  const number = await nextNumber(tx, 'ADJUSTMENT');
  await tx.query(
    `INSERT INTO credit.adjustment (tenant_id, id, number, customer_id, branch_id, kind, amount, account_code, reason, adjustment_date, idempotency_key, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6::numeric,$7,$8,$9::date,$10,$11)`,
    [id, number, i.customerId, i.branchId, i.kind, i.amount, i.accountCode, i.reason, day, i.idempotencyKey, tx.ctx.actorId],
  );
  const amount = dec(i.amount);
  if (i.kind === 'DEBIT') {
    await postJournal(tx, {
      journalDate: day,
      sourceType: 'credit.adjustment',
      sourceId: id,
      purpose: 'ADJUSTMENT_DEBIT',
      lines: [
        { accountCode: '1100', debit: toFixed(amount, 4), branchId: i.branchId, partyType: 'CUSTOMER', partyId: i.customerId },
        { accountCode: i.accountCode, credit: toFixed(amount, 4), branchId: i.branchId },
      ],
    });
    await registerReceivable(tx, {
      customerId: i.customerId,
      branchId: i.branchId,
      docType: 'CHARGE',
      docId: id,
      docNumber: number,
      docDate: day,
      dueDate: day,
      amount: toFixed(amount, 4),
    });
  } else {
    const open = (
      await tx.query<{ id: string; branch_id: string; outstanding: string }>(
        `SELECT r.id::text, r.branch_id::text, ${outstandingSql('r')}::text AS outstanding FROM credit.receivable r
          WHERE r.customer_id = ANY($1::uuid[]) AND ${outstandingSql('r')} > 0 ${i.receivableIds ? 'AND r.id = ANY($2::uuid[])' : ''}
          ORDER BY r.due_date, r.doc_date, r.created_at, r.id FOR UPDATE OF r`,
        i.receivableIds ? [await customerAliases(tx, i.customerId), i.receivableIds] : [await customerAliases(tx, i.customerId)],
      )
    ).rows;
    if (i.receivableIds && open.length !== i.receivableIds.length)
      throw new DomainError('VALIDATION_FAILED', 'receivableIds: some are not open items of this customer', {
        errors: [{ field: 'receivableIds', message: 'not open items of this customer' }],
      });
    const due = open.reduce((a, x) => add(a, dec(x.outstanding)), 0n);
    if (amount > due)
      throw new DomainError('ADJUSTMENT_EXCEEDS_DUE', `${toFixed(due, 2)} is due on the selected items; a credit adjustment of ${i.amount} is more`, {
        outstanding: toFixed(due, 2),
      });
    let left = amount;
    const byBranch = new Map<string, bigint>();
    for (const o of open) {
      if (left <= 0n) break;
      const take = min(left, dec(o.outstanding));
      await tx.query(
        `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, ref_id, entry_date, created_by) VALUES (shared.current_tenant(), $1,$2,'ADJUSTMENT',$3::numeric,$4,$5::date,$6)`,
        [uuidv7(), o.id, toFixed(take, 4), id, day, tx.ctx.actorId],
      );
      await tx.query(
        `INSERT INTO credit.adjustment_item (tenant_id, id, adjustment_id, receivable_id, amount) VALUES (shared.current_tenant(), $1,$2,$3,$4::numeric)`,
        [uuidv7(), id, o.id, toFixed(take, 4)],
      );
      byBranch.set(o.branch_id, add(byBranch.get(o.branch_id) ?? 0n, take));
      left = sub(left, take);
    }
    const lines: { accountCode: string; debit?: string; credit?: string; branchId: string; partyType?: 'CUSTOMER'; partyId?: string }[] = [];
    for (const [branchId, amt] of byBranch) {
      lines.push({ accountCode: i.accountCode, debit: toFixed(amt, 4), branchId });
      lines.push({ accountCode: '1100', credit: toFixed(amt, 4), branchId, partyType: 'CUSTOMER', partyId: i.customerId });
    }
    await postJournal(tx, { journalDate: day, sourceType: 'credit.adjustment', sourceId: id, purpose: 'ADJUSTMENT_CREDIT', lines });
  }
  await audit(tx, 'credit.adjustment.create', 'credit.adjustment', id, { number, kind: i.kind, amount: i.amount, account: i.accountCode, reason: i.reason });
  await writeOutbox(tx, {
    aggregateType: 'Customer',
    aggregateId: i.customerId,
    eventType: 'CustomerAccountAdjusted',
    payload: { adjustmentId: id, number, customerId: i.customerId, kind: i.kind, amount: i.amount },
  });
  return view(tx, id, false);
}
