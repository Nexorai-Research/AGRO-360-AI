import { DomainError, add, dec, min, sub, toFixed, uuidv7, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { requireEnabledPaymentMode } from '#org';
import { customerAliases, getCustomer } from '#customer';
import { postJournal } from '#finance';
import { setCreditHold } from './credit.ts';
import { assertId, audit, businessDate, getSettings, lockCustomer, nextNumber, notFound, outstandingSql, today } from './common.ts';
import { parseDecision, parseGuarantor, parseRecovery, parseSettlement, parseWriteOff } from '../domain/collections.ts';

// M09 UC-173 bad-debt write-off (two people: one proposes, another approves), UC-175 settlement discount (approved by someone else, above a limit only by the franchise admin) and UC-174 guarantors.
// Both write-off and settlement close what is still open on the customer's items with an append-only entry and post the difference to an expense / contra account.

interface Item {
  id: string;
  branchId: string;
  outstanding: string;
}
/** Open items of the customer (including those of records merged into it), oldest due date first, locked; `ids` narrows to named items, which must all be open items of this customer. */
async function openItemsOf(tx: Tx, customerId: string, ids: string[] | null): Promise<Item[]> {
  const r = await tx.query<{ id: string; branch_id: string; outstanding: string }>(
    `SELECT r.id::text, r.branch_id::text, ${outstandingSql('r')}::text AS outstanding FROM credit.receivable r
      WHERE r.customer_id = ANY($1::uuid[]) AND ${outstandingSql('r')} > 0 ${ids ? 'AND r.id = ANY($2::uuid[])' : ''} ORDER BY r.due_date, r.doc_date, r.created_at, r.id FOR UPDATE OF r`,
    ids ? [await customerAliases(tx, customerId), ids] : [await customerAliases(tx, customerId)],
  );
  if (ids && r.rows.length !== ids.length)
    throw new DomainError('VALIDATION_FAILED', 'receivableIds: some are not open items of this customer', {
      errors: [{ field: 'receivableIds', message: 'not open items of this customer' }],
    });
  return r.rows.map((x) => ({ id: x.id, branchId: x.branch_id, outstanding: x.outstanding }));
}
const scopeOk = (scope: readonly string[] | undefined, branches: string[]): boolean => !scope || scope.length === 0 || branches.every((b) => scope.includes(b));
/** Posts Dr `debitCode` / Cr receivables (party = customer), one journal for the document, lines grouped by branch. */
async function postClosure(
  tx: Tx,
  p: { sourceType: string; sourceId: string; purpose: string; date: string; debitCode: string; customerId: string; byBranch: Map<string, bigint> },
): Promise<void> {
  const lines: { accountCode: string; debit?: string; credit?: string; branchId: string; partyType?: 'CUSTOMER'; partyId?: string }[] = [];
  for (const [branchId, amt] of p.byBranch) {
    lines.push({ accountCode: p.debitCode, debit: toFixed(amt, 4), branchId });
    lines.push({ accountCode: '1100', credit: toFixed(amt, 4), branchId, partyType: 'CUSTOMER', partyId: p.customerId });
  }
  await postJournal(tx, { journalDate: p.date, sourceType: p.sourceType, sourceId: p.sourceId, purpose: p.purpose, lines });
}
/** Settles `amount` of each item with an append-only entry of `kind`; returns the amount per branch. */
async function closeItems(
  tx: Tx,
  kind: 'WRITE_OFF' | 'SETTLEMENT',
  refId: string,
  date: string,
  items: { receivableId: string; branchId: string; amount: string }[],
): Promise<Map<string, bigint>> {
  const byBranch = new Map<string, bigint>();
  for (const it of items) {
    await tx.query(
      `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, ref_id, entry_date, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::numeric,$5,$6::date,$7)`,
      [uuidv7(), it.receivableId, kind, it.amount, refId, date, tx.ctx.actorId],
    );
    byBranch.set(it.branchId, add(byBranch.get(it.branchId) ?? 0n, dec(it.amount)));
  }
  return byBranch;
}

// ---- write-off (UC-173) --------------------------------------------------------------------------------------------------------------------------------------
export interface WriteOffView {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  branchId: string;
  amount: string;
  reason: string;
  evidence: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  proposedBy: string;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  recovered: string;
  items: { receivableId: string; docNumber: string | null; amount: string }[];
}
const WCOLS = `w.id::text, w.number, w.customer_id::text, c.name AS customer_name, w.branch_id::text, w.amount::text, w.reason, w.evidence, w.status, w.proposed_by::text, w.proposed_at,
  w.decided_by::text, w.decided_at, w.decision_note, w.recovered::text`;
const wview = (x: Record<string, any>, items: WriteOffView['items']): WriteOffView => ({
  id: x.id,
  number: x.number,
  customerId: x.customer_id,
  customerName: x.customer_name,
  branchId: x.branch_id,
  amount: x.amount,
  reason: x.reason,
  evidence: x.evidence,
  status: x.status,
  proposedBy: x.proposed_by,
  proposedAt: new Date(x.proposed_at).toISOString(),
  decidedBy: x.decided_by,
  decidedAt: x.decided_at ? new Date(x.decided_at).toISOString() : null,
  decisionNote: x.decision_note,
  recovered: x.recovered,
  items,
});
export async function getWriteOff(tx: Tx, id: string, scope?: readonly string[]): Promise<WriteOffView> {
  assertId(id, 'write-off');
  const r = (
    await tx.query(`SELECT ${WCOLS} FROM credit.write_off w JOIN customer.customer c ON c.tenant_id = w.tenant_id AND c.id = w.customer_id WHERE w.id = $1`, [
      id,
    ])
  ).rows[0];
  if (!r) throw notFound('write-off');
  if (scope && scope.length > 0 && !scope.includes(r.branch_id)) throw notFound('write-off');
  const it = await tx.query(
    `SELECT i.receivable_id::text, v.doc_number, i.amount::text FROM credit.write_off_item i JOIN credit.receivable v ON v.tenant_id = i.tenant_id AND v.id = i.receivable_id
      WHERE i.write_off_id = $1 ORDER BY v.due_date, i.receivable_id`,
    [id],
  );
  return wview(
    r,
    it.rows.map((x) => ({ receivableId: x.receivable_id, docNumber: x.doc_number, amount: x.amount })),
  );
}
export async function listWriteOffs(
  tx: Tx,
  f: { status?: string; customerId?: string; from?: string; to?: string; branchScope?: readonly string[] } = {},
): Promise<{ items: Omit<WriteOffView, 'items'>[]; totals: { proposed: string; approved: string; recovered: string } }> {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.status) {
    p.push(f.status);
    where += ` AND w.status = $${p.length}`;
  }
  if (f.customerId) {
    p.push(f.customerId);
    where += ` AND w.customer_id::text = $${p.length}`;
  }
  if (f.from) {
    p.push(f.from);
    where += ` AND w.proposed_at::date >= $${p.length}::date`;
  }
  if (f.to) {
    p.push(f.to);
    where += ` AND w.proposed_at::date <= $${p.length}::date`;
  }
  if (f.branchScope && f.branchScope.length) {
    p.push([...f.branchScope]);
    where += ` AND w.branch_id = ANY($${p.length}::uuid[])`;
  }
  const r = await tx.query(
    `SELECT ${WCOLS} FROM credit.write_off w JOIN customer.customer c ON c.tenant_id = w.tenant_id AND c.id = w.customer_id ${where} ORDER BY w.proposed_at DESC, w.id`,
    p,
  );
  const items = r.rows.map((x) => {
    const { items: _i, ...rest } = wview(x, []);
    return rest;
  });
  const sum = (st: string, key: 'amount' | 'recovered'): string =>
    toFixed(
      items.filter((i) => i.status === st).reduce((a, i) => add(a, dec(i[key])), 0n),
      4,
    );
  return { items, totals: { proposed: sum('PROPOSED', 'amount'), approved: sum('APPROVED', 'amount'), recovered: sum('APPROVED', 'recovered') } };
}
/** AC proposes: an amount of the customer's open dues (oldest first, or the named items), with a reason and the evidence of collection attempts. Nothing is posted yet. */
export async function proposeWriteOff(tx: Tx, body: unknown, scope?: readonly string[]): Promise<WriteOffView> {
  const w = parseWriteOff(body);
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'a write-off is proposed by a person');
  await getCustomer(tx, w.customerId);
  await lockCustomer(tx, w.customerId);
  const open = await openItemsOf(tx, w.customerId, w.receivableIds);
  if (
    !scopeOk(
      scope,
      open.map((o) => o.branchId),
    )
  )
    throw notFound('customer');
  let rest = dec(w.amount);
  const pick: { receivableId: string; branchId: string; amount: bigint }[] = [];
  for (const it of open) {
    if (rest <= 0n) break;
    const take = min(rest, dec(it.outstanding));
    pick.push({ receivableId: it.id, branchId: it.branchId, amount: take });
    rest = sub(rest, take);
  }
  if (rest > 0n || pick.length === 0) {
    const have = open.reduce((a, o) => add(a, dec(o.outstanding)), 0n);
    throw new DomainError('WRITE_OFF_EXCEEDS_DUE', `only ${toFixed(have, 4)} is due on the chosen items`, { outstanding: toFixed(have, 4) });
  }
  const id = uuidv7();
  await tx.query(
    `INSERT INTO credit.write_off (tenant_id, id, number, customer_id, branch_id, amount, reason, evidence, proposed_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::numeric,$6,$7,$8)`,
    [id, await nextNumber(tx, 'WRITE_OFF'), w.customerId, pick[0]!.branchId, w.amount, w.reason, w.evidence, tx.ctx.actorId],
  );
  for (const x of pick)
    await tx.query(`INSERT INTO credit.write_off_item (tenant_id, write_off_id, receivable_id, amount) VALUES (shared.current_tenant(), $1,$2,$3::numeric)`, [
      id,
      x.receivableId,
      toFixed(x.amount, 4),
    ]);
  await audit(tx, 'credit.writeoff.propose', 'credit.write_off', id, { customerId: w.customerId, amount: w.amount });
  await writeOutbox(tx, { aggregateType: 'Customer', aggregateId: w.customerId, eventType: 'WriteOffProposed', payload: { writeOffId: id, amount: w.amount } });
  return getWriteOff(tx, id);
}
/** FA approves (never the person who proposed): the items are closed by WRITE_OFF entries, Dr Bad debts / Cr Receivables (party = customer), and the customer is put on credit hold. */
export async function approveWriteOff(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<WriteOffView> {
  const { note, date } = parseDecision(body);
  assertId(id, 'write-off');
  await tx.query(`SELECT 1 FROM credit.write_off WHERE id = $1 FOR UPDATE`, [id]);
  const cur = await getWriteOff(tx, id, scope);
  if (cur.status !== 'PROPOSED') throw new DomainError('WRITE_OFF_NOT_PROPOSED', `the write-off is already ${cur.status.toLowerCase()}`);
  if (!tx.ctx.actorId || tx.ctx.actorId === cur.proposedBy)
    throw new DomainError('WRITE_OFF_SELF_APPROVAL', 'a write-off must be approved by someone other than the person who proposed it');
  await lockCustomer(tx, cur.customerId);
  const open = new Map((await openItemsOf(tx, cur.customerId, null)).map((o) => [o.id, o]));
  const day = await businessDate(tx, date);
  const items: { receivableId: string; branchId: string; amount: string }[] = [];
  for (const it of cur.items) {
    const o = open.get(it.receivableId);
    if (!o || dec(it.amount) > dec(o.outstanding))
      throw new DomainError(
        'WRITE_OFF_EXCEEDS_DUE',
        `${it.docNumber ?? 'an item'} has changed since the proposal: ${o?.outstanding ?? '0'} is due now, ${it.amount} was proposed`,
        {
          outstanding: o?.outstanding ?? '0',
        },
      );
    items.push({ receivableId: it.receivableId, branchId: o.branchId, amount: it.amount });
  }
  const byBranch = await closeItems(tx, 'WRITE_OFF', id, day, items);
  await postClosure(tx, {
    sourceType: 'credit.write_off',
    sourceId: id,
    purpose: 'WRITE_OFF',
    date: day,
    debitCode: '5050',
    customerId: cur.customerId,
    byBranch,
  });
  await tx.query(`UPDATE credit.write_off SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
    note,
  ]);
  // the customer stays flagged: no new credit until someone reviews the account
  const acct = await tx.query(`SELECT hold FROM credit.account WHERE customer_id = $1`, [cur.customerId]);
  if (!acct.rows[0]?.hold) await setCreditHold(tx, cur.customerId, true, { reason: `Bad debt written off (${cur.number})` }, { source: 'WRITE_OFF' });
  await audit(tx, 'credit.writeoff.approve', 'credit.write_off', id, { amount: cur.amount, number: cur.number });
  await writeOutbox(tx, {
    aggregateType: 'Customer',
    aggregateId: cur.customerId,
    eventType: 'DebtWrittenOff',
    payload: { writeOffId: id, amount: cur.amount },
  });
  return getWriteOff(tx, id);
}
export async function rejectWriteOff(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<WriteOffView> {
  const { note } = parseDecision(body);
  assertId(id, 'write-off');
  await tx.query(`SELECT 1 FROM credit.write_off WHERE id = $1 FOR UPDATE`, [id]);
  const cur = await getWriteOff(tx, id, scope);
  if (cur.status !== 'PROPOSED') throw new DomainError('WRITE_OFF_NOT_PROPOSED', `the write-off is already ${cur.status.toLowerCase()}`);
  if (!tx.ctx.actorId || tx.ctx.actorId === cur.proposedBy)
    throw new DomainError('WRITE_OFF_SELF_APPROVAL', 'a write-off must be decided by someone other than the person who proposed it');
  await tx.query(`UPDATE credit.write_off SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
    note,
  ]);
  await audit(tx, 'credit.writeoff.reject', 'credit.write_off', id, { note });
  return getWriteOff(tx, id);
}
/** Money received after a write-off: Dr the payment mode's ledger / Cr Bad debts recovered (income). The customer's receivables are not touched, the written-off amount stays written off. */
export async function recoverWriteOff(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<WriteOffView> {
  const r = parseRecovery(body);
  assertId(id, 'write-off');
  await tx.query(`SELECT 1 FROM credit.write_off WHERE id = $1 FOR UPDATE`, [id]);
  const cur = await getWriteOff(tx, id, scope);
  if (cur.status !== 'APPROVED') throw new DomainError('WRITE_OFF_NOT_PROPOSED', 'only an approved write-off can be recovered');
  const left = sub(dec(cur.amount), dec(cur.recovered));
  if (dec(r.amount) > left)
    throw new DomainError('NOTHING_RECOVERABLE', `only ${toFixed(left, 4)} of the written-off amount can still be recovered`, {
      recoverable: toFixed(left, 4),
    });
  const mode = await requireEnabledPaymentMode(tx, r.modeCode);
  const recId = uuidv7();
  await postJournal(tx, {
    journalDate: r.recoveryDate,
    sourceType: 'credit.write_off_recovery',
    sourceId: recId,
    purpose: 'WRITE_OFF_RECOVERY',
    lines: [
      { accountId: mode.ledgerAccountId, debit: r.amount, branchId: cur.branchId },
      { accountCode: '4920', credit: r.amount, branchId: cur.branchId },
    ],
  });
  await tx.query(
    `INSERT INTO credit.write_off_recovery (tenant_id, id, write_off_id, amount, recovery_date, mode_code, reference, created_by) VALUES (shared.current_tenant(), $1,$2,$3::numeric,$4::date,$5,$6,$7)`,
    [recId, id, r.amount, r.recoveryDate, r.modeCode, r.reference, tx.ctx.actorId],
  );
  await tx.query(`UPDATE credit.write_off SET recovered = recovered + $2::numeric WHERE id = $1`, [id, r.amount]);
  await audit(tx, 'credit.writeoff.recover', 'credit.write_off', id, { amount: r.amount, mode: r.modeCode });
  return getWriteOff(tx, id);
}

// ---- settlement discount (UC-175) ------------------------------------------------------------------------------------------------------------------------------
export interface SettlementView {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  branchId: string;
  discount: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  proposedBy: string;
  proposedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  items: { receivableId: string; docNumber: string | null; amount: string }[];
}
const SCOLS = `s.id::text, s.number, s.customer_id::text, c.name AS customer_name, s.branch_id::text, s.discount::text, s.reason, s.status, s.proposed_by::text, s.proposed_at,
  s.decided_by::text, s.decided_at, s.decision_note`;
const sview = (x: Record<string, any>, items: SettlementView['items']): SettlementView => ({
  id: x.id,
  number: x.number,
  customerId: x.customer_id,
  customerName: x.customer_name,
  branchId: x.branch_id,
  discount: x.discount,
  reason: x.reason,
  status: x.status,
  proposedBy: x.proposed_by,
  proposedAt: new Date(x.proposed_at).toISOString(),
  decidedBy: x.decided_by,
  decidedAt: x.decided_at ? new Date(x.decided_at).toISOString() : null,
  decisionNote: x.decision_note,
  items,
});
export async function getSettlement(tx: Tx, id: string, scope?: readonly string[]): Promise<SettlementView> {
  assertId(id, 'settlement');
  const r = (
    await tx.query(`SELECT ${SCOLS} FROM credit.settlement s JOIN customer.customer c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id WHERE s.id = $1`, [
      id,
    ])
  ).rows[0];
  if (!r) throw notFound('settlement');
  if (scope && scope.length > 0 && !scope.includes(r.branch_id)) throw notFound('settlement');
  const it = await tx.query(
    `SELECT i.receivable_id::text, v.doc_number, i.amount::text FROM credit.settlement_item i JOIN credit.receivable v ON v.tenant_id = i.tenant_id AND v.id = i.receivable_id
      WHERE i.settlement_id = $1 ORDER BY v.due_date, i.receivable_id`,
    [id],
  );
  return sview(
    r,
    it.rows.map((x) => ({ receivableId: x.receivable_id, docNumber: x.doc_number, amount: x.amount })),
  );
}
export async function listSettlements(
  tx: Tx,
  f: { status?: string; customerId?: string; branchScope?: readonly string[] } = {},
): Promise<Omit<SettlementView, 'items'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.status) {
    p.push(f.status);
    where += ` AND s.status = $${p.length}`;
  }
  if (f.customerId) {
    p.push(f.customerId);
    where += ` AND s.customer_id::text = $${p.length}`;
  }
  if (f.branchScope && f.branchScope.length) {
    p.push([...f.branchScope]);
    where += ` AND s.branch_id = ANY($${p.length}::uuid[])`;
  }
  const r = await tx.query(
    `SELECT ${SCOLS} FROM credit.settlement s JOIN customer.customer c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id ${where} ORDER BY s.proposed_at DESC, s.id`,
    p,
  );
  return r.rows.map((x) => {
    const { items: _i, ...rest } = sview(x, []);
    return rest;
  });
}
/**
 * The customer pays less than is due and the franchise closes the account: the chosen items (all the customer's open items by default) are settled in full, the difference being the discount.
 * Record the payment first (a receipt, UC-164); the settlement then closes what is left. Needs approval before anything is posted.
 */
export async function proposeSettlement(tx: Tx, body: unknown, scope?: readonly string[]): Promise<SettlementView> {
  const s = parseSettlement(body);
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'a settlement is proposed by a person');
  await getCustomer(tx, s.customerId);
  await lockCustomer(tx, s.customerId);
  const open = await openItemsOf(tx, s.customerId, s.receivableIds);
  if (open.length === 0) throw new DomainError('NOTHING_TO_SETTLE', 'the customer has no open dues to settle');
  if (
    !scopeOk(
      scope,
      open.map((o) => o.branchId),
    )
  )
    throw notFound('customer');
  const total = open.reduce((a, o) => add(a, dec(o.outstanding)), 0n);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO credit.settlement (tenant_id, id, number, customer_id, branch_id, discount, reason, proposed_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::numeric,$6,$7)`,
    [id, await nextNumber(tx, 'SETTLEMENT'), s.customerId, open[0]!.branchId, toFixed(total, 4), s.reason, tx.ctx.actorId],
  );
  for (const o of open)
    await tx.query(`INSERT INTO credit.settlement_item (tenant_id, settlement_id, receivable_id, amount) VALUES (shared.current_tenant(), $1,$2,$3::numeric)`, [
      id,
      o.id,
      o.outstanding,
    ]);
  await audit(tx, 'credit.settlement.propose', 'credit.settlement', id, { customerId: s.customerId, discount: toFixed(total, 4) });
  return getSettlement(tx, id);
}
/** Approval by someone else. A discount above the franchise limit (settings) needs the unlimited right. Posts Dr Settlement discount / Cr Receivables and zeroes the items. */
export async function approveSettlement(tx: Tx, id: string, body: unknown, who: { unlimited: boolean }, scope?: readonly string[]): Promise<SettlementView> {
  const { note, date } = parseDecision(body);
  assertId(id, 'settlement');
  await tx.query(`SELECT 1 FROM credit.settlement WHERE id = $1 FOR UPDATE`, [id]);
  const cur = await getSettlement(tx, id, scope);
  if (cur.status !== 'PENDING') throw new DomainError('SETTLEMENT_NOT_PENDING', `the settlement is already ${cur.status.toLowerCase()}`);
  if (!tx.ctx.actorId || tx.ctx.actorId === cur.proposedBy)
    throw new DomainError('SETTLEMENT_SELF_APPROVAL', 'a settlement must be approved by someone other than the person who recorded it');
  const cfg = await getSettings(tx);
  if (cfg.settlementLimit !== null && dec(cur.discount) > dec(cfg.settlementLimit) && !who.unlimited)
    throw new DomainError('SETTLEMENT_LIMIT', `a discount above ${cfg.settlementLimit} needs the franchise admin`, { limit: cfg.settlementLimit });
  await lockCustomer(tx, cur.customerId);
  const open = new Map((await openItemsOf(tx, cur.customerId, null)).map((o) => [o.id, o]));
  const items: { receivableId: string; branchId: string; amount: string }[] = [];
  for (const it of cur.items) {
    const o = open.get(it.receivableId);
    if (!o || dec(o.outstanding) !== dec(it.amount))
      throw new DomainError('SETTLEMENT_STALE', 'the dues changed after the settlement was recorded; record it again', { outstanding: o?.outstanding ?? '0' });
    items.push({ receivableId: it.receivableId, branchId: o.branchId, amount: it.amount });
  }
  const day = await businessDate(tx, date);
  const byBranch = await closeItems(tx, 'SETTLEMENT', id, day, items);
  await postClosure(tx, {
    sourceType: 'credit.settlement',
    sourceId: id,
    purpose: 'SETTLEMENT_DISCOUNT',
    date: day,
    debitCode: '4040',
    customerId: cur.customerId,
    byBranch,
  });
  await tx.query(`UPDATE credit.settlement SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
    note,
  ]);
  await audit(tx, 'credit.settlement.approve', 'credit.settlement', id, { discount: cur.discount, number: cur.number });
  await writeOutbox(tx, {
    aggregateType: 'Customer',
    aggregateId: cur.customerId,
    eventType: 'SettlementDiscountGiven',
    payload: { settlementId: id, discount: cur.discount },
  });
  return getSettlement(tx, id);
}
export async function rejectSettlement(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<SettlementView> {
  const { note } = parseDecision(body);
  assertId(id, 'settlement');
  await tx.query(`SELECT 1 FROM credit.settlement WHERE id = $1 FOR UPDATE`, [id]);
  const cur = await getSettlement(tx, id, scope);
  if (cur.status !== 'PENDING') throw new DomainError('SETTLEMENT_NOT_PENDING', `the settlement is already ${cur.status.toLowerCase()}`);
  if (!tx.ctx.actorId || tx.ctx.actorId === cur.proposedBy)
    throw new DomainError('SETTLEMENT_SELF_APPROVAL', 'a settlement must be decided by someone other than the person who recorded it');
  await tx.query(`UPDATE credit.settlement SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
    note,
  ]);
  await audit(tx, 'credit.settlement.reject', 'credit.settlement', id, { note });
  return getSettlement(tx, id);
}

// ---- guarantors (UC-174) -------------------------------------------------------------------------------------------------------------------------------------------
export interface GuarantorView {
  id: string;
  customerId: string;
  guarantorCustomerId: string | null;
  name: string;
  mobile: string;
  relationship: string;
  documentRef: string | null;
  limitCovered: string | null;
  status: 'ACTIVE' | 'REMOVED';
  /** what the guarantor, if also a customer, has overdue today */
  overdue: string | null;
}
export async function listGuarantors(tx: Tx, customerId: string): Promise<{ items: GuarantorView[]; warnings: string[] }> {
  assertId(customerId, 'customer');
  await getCustomer(tx, customerId);
  const day = await today(tx);
  const r = await tx.query(
    `SELECT g.id::text, g.customer_id::text, g.guarantor_customer_id::text, g.name, g.mobile, g.relationship, g.document_ref, g.limit_covered::text, g.status,
            (SELECT sum(${outstandingSql('v')})::text FROM credit.receivable v WHERE g.guarantor_customer_id IS NOT NULL AND v.customer_id = g.guarantor_customer_id AND v.due_date < $2::date AND ${outstandingSql('v')} > 0) AS overdue
       FROM credit.guarantor g WHERE g.customer_id = $1 AND g.status = 'ACTIVE' ORDER BY g.created_at, g.id`,
    [customerId, day],
  );
  const items: GuarantorView[] = r.rows.map((x) => ({
    id: x.id,
    customerId: x.customer_id,
    guarantorCustomerId: x.guarantor_customer_id,
    name: x.name,
    mobile: x.mobile,
    relationship: x.relationship,
    documentRef: x.document_ref,
    limitCovered: x.limit_covered,
    status: x.status,
    overdue: x.overdue && dec(x.overdue) > 0n ? x.overdue : null,
  }));
  return { items, warnings: items.filter((g) => g.overdue).map((g) => `Guarantor ${g.name} has ${toFixed(dec(g.overdue!), 2)} overdue`) };
}
export async function addGuarantor(tx: Tx, customerId: string, body: unknown): Promise<{ items: GuarantorView[]; warnings: string[] }> {
  assertId(customerId, 'customer');
  await getCustomer(tx, customerId);
  const g = parseGuarantor(body);
  let name = g.name;
  let mobile = g.mobile;
  if (g.guarantorCustomerId) {
    const gc = await getCustomer(tx, g.guarantorCustomerId);
    name = name ?? gc.name;
    mobile = mobile ?? gc.mobile ?? null;
    if (!mobile)
      throw new DomainError('VALIDATION_FAILED', 'mobile: is required (the guarantor customer has none on record)', {
        errors: [{ field: 'mobile', message: 'is required' }],
      });
    if (g.guarantorCustomerId === customerId)
      throw new DomainError('VALIDATION_FAILED', 'guarantorCustomerId: a customer cannot guarantee their own credit', {
        errors: [{ field: 'guarantorCustomerId', message: 'is the customer themself' }],
      });
  }
  const id = uuidv7();
  await tx.query(
    `INSERT INTO credit.guarantor (tenant_id, id, customer_id, guarantor_customer_id, name, mobile, relationship, document_ref, limit_covered, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8::numeric,$9)`,
    [id, customerId, g.guarantorCustomerId, name, mobile, g.relationship, g.documentRef, g.limitCovered, tx.ctx.actorId],
  );
  await audit(tx, 'credit.guarantor.add', 'credit.guarantor', id, { customerId });
  return listGuarantors(tx, customerId);
}
export async function removeGuarantor(tx: Tx, customerId: string, guarantorId: string): Promise<{ items: GuarantorView[]; warnings: string[] }> {
  assertId(customerId, 'customer');
  assertId(guarantorId, 'guarantor');
  const u = await tx.query(
    `UPDATE credit.guarantor SET status = 'REMOVED', removed_at = now(), removed_by = $3 WHERE id = $1 AND customer_id = $2 AND status = 'ACTIVE'`,
    [guarantorId, customerId, tx.ctx.actorId],
  );
  if (!u.rowCount) throw notFound('guarantor');
  await audit(tx, 'credit.guarantor.remove', 'credit.guarantor', guarantorId, { customerId });
  return listGuarantors(tx, customerId);
}
