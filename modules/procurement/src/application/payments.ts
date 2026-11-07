import { DomainError, add, dec, min, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen, requireEnabledPaymentMode } from '#org';
import { postJournal } from '#finance';
import { parseAllocations, parsePayment } from '../domain/procurement.ts';
import { assertId, assertInScope, assertNotFuture, audit, emit, fieldError, notFound, scopeClause } from './common.ts';
import { outstandingSql } from './bills.ts';

// UC-104 supplier payments. A payment is one voucher (Dr supplier payables, Cr the payment mode's ledger from M03) and a set of allocations to bills - FIFO by due date when the
// caller names none. What is not allocated is an advance, kept on the payment and allocated later. Bills are locked in a fixed order so concurrent payments cannot over-allocate.

export interface PaymentView {
  id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  branchId: string;
  paymentDate: string;
  modeCode: string;
  reference: string | null;
  bankId: string | null;
  amount: string;
  allocated: string;
  advance: string;
  createdBy: string;
  allocations: { id: string; billId: string; billNumber: string | null; invoiceNo: string; amount: string }[];
}
const PCOLS = `p.id, p.number, p.supplier_id, s.name AS supplier_name, p.branch_id, to_char(p.payment_date,'YYYY-MM-DD') AS payment_date, p.mode_code, p.reference, p.bank_id, p.amount::text, p.created_by,
  coalesce((SELECT sum(a.amount) FROM procurement.payment_allocation a WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id), 0)::text AS allocated`;
const PFROM = `procurement.supplier_payment p JOIN procurement.supplier s ON s.tenant_id = p.tenant_id AND s.id = p.supplier_id`;
const pview = (r: Record<string, unknown>): Omit<PaymentView, 'allocations'> => ({
  id: r.id as string,
  number: r.number as string,
  supplierId: r.supplier_id as string,
  supplierName: r.supplier_name as string,
  branchId: r.branch_id as string,
  paymentDate: r.payment_date as string,
  modeCode: r.mode_code as string,
  reference: r.reference as string | null,
  bankId: r.bank_id as string | null,
  amount: r.amount as string,
  allocated: r.allocated as string,
  advance: toFixed(sub(dec(r.amount as string), dec(r.allocated as string)), 4),
  createdBy: r.created_by as string,
});

export async function getPayment(tx: Tx, id: string, scope?: readonly string[]): Promise<PaymentView> {
  assertId(id, 'payment');
  const h = await tx.query(`SELECT ${PCOLS} FROM ${PFROM} WHERE p.id = $1`, [id]);
  if (!h.rows[0]) throw notFound('payment');
  assertInScope(scope, h.rows[0].branch_id, 'payment');
  const a = await tx.query(
    `SELECT a.id, a.bill_id, b.number AS bill_number, b.supplier_invoice_no, a.amount::text FROM procurement.payment_allocation a JOIN procurement.purchase_bill b ON b.tenant_id = a.tenant_id AND b.id = a.bill_id WHERE a.payment_id = $1 ORDER BY a.allocated_at, b.due_date, b.invoice_date, b.created_at, a.id`,
    [id],
  );
  return {
    ...pview(h.rows[0]),
    allocations: a.rows.map((x) => ({ id: x.id, billId: x.bill_id, billNumber: x.bill_number, invoiceNo: x.supplier_invoice_no, amount: x.amount })),
  };
}
export async function listPayments(
  tx: Tx,
  f: { supplierId?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<Omit<PaymentView, 'allocations'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true' + scopeClause(f.scope, 'p.branch_id', p);
  if (f.supplierId) {
    p.push(f.supplierId);
    where += ` AND p.supplier_id = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(`SELECT ${PCOLS} FROM ${PFROM} ${where} ORDER BY p.payment_date DESC, p.created_at DESC LIMIT $${p.length}`, p);
  return r.rows.map(pview);
}

interface OpenBill {
  id: string;
  outstanding: string;
}
/** Locks and returns a supplier's open bills in FIFO order (due date, invoice date, creation). */
async function openBills(tx: Tx, supplierId: string, ids?: readonly string[]): Promise<OpenBill[]> {
  const r = await tx.query<OpenBill>(
    `SELECT b.id::text, ${outstandingSql('b')}::text AS outstanding FROM procurement.purchase_bill b
      WHERE b.supplier_id = $1 AND b.status = 'POSTED' AND ${outstandingSql('b')} > 0 ${ids ? 'AND b.id = ANY($2::uuid[])' : ''}
      ORDER BY b.due_date, b.invoice_date, b.created_at, b.id FOR UPDATE OF b`,
    ids ? [supplierId, [...ids]] : [supplierId],
  );
  return r.rows;
}

async function allocate(
  tx: Tx,
  paymentId: string,
  supplierId: string,
  available: bigint,
  requested: { billId: string; amount: string }[] | null,
): Promise<bigint> {
  let used = 0n;
  if (requested) {
    const open = new Map(
      (
        await openBills(
          tx,
          supplierId,
          requested.map((x) => x.billId),
        )
      ).map((b) => [b.id, b.outstanding]),
    );
    for (const [i, a] of requested.entries()) {
      const out = open.get(a.billId);
      if (out === undefined) throw fieldError(`allocations[${i}].billId`, 'is not an open posted bill of this supplier', 'ALLOCATION_INVALID');
      if (dec(a.amount) > dec(out))
        throw new DomainError('PAYMENT_EXCEEDS_OUTSTANDING', `allocations[${i}]: ${a.amount} is more than the ${out} still outstanding on the bill`, {
          billId: a.billId,
          outstanding: out,
        });
      used = add(used, dec(a.amount));
    }
    if (used > available) throw new DomainError('ALLOCATION_EXCEEDS_PAYMENT', 'the allocations add up to more than the unallocated amount of the payment');
    for (const a of requested)
      await tx.query(
        `INSERT INTO procurement.payment_allocation (tenant_id, id, payment_id, bill_id, amount, allocated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5)`,
        [uuidv7(), paymentId, a.billId, a.amount, tx.ctx.actorId],
      );
    return used;
  }
  let remaining = available;
  for (const b of await openBills(tx, supplierId)) {
    if (remaining <= 0n) break;
    const take = min(remaining, dec(b.outstanding));
    await tx.query(
      `INSERT INTO procurement.payment_allocation (tenant_id, id, payment_id, bill_id, amount, allocated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5)`,
      [uuidv7(), paymentId, b.id, toFixed(take, 4), tx.ctx.actorId],
    );
    remaining = sub(remaining, take);
    used = add(used, take);
  }
  return used;
}

export async function createPayment(tx: Tx, body: unknown, scope?: readonly string[]): Promise<PaymentView> {
  const input = parsePayment(body);
  await assertNotFuture(tx, input.paymentDate, 'paymentDate', 'the payment date');
  assertInScope(scope, input.branchId, 'branch');
  await assertBranchActive(tx, input.branchId);
  const sup = await tx.query<{ code: string }>(`SELECT code FROM procurement.supplier WHERE id = $1`, [input.supplierId]);
  if (!sup.rows[0]) throw notFound('supplier');
  if (input.modeCode === 'CREDIT') throw fieldError('modeCode', 'a supplier cannot be paid on credit');
  const mode = await requireEnabledPaymentMode(tx, input.modeCode);
  if (input.bankId) {
    const bk = await tx.query<{ status: string }>(`SELECT status FROM procurement.supplier_bank WHERE id = $1 AND supplier_id = $2`, [
      input.bankId,
      input.supplierId,
    ]);
    if (!bk.rows[0]) throw fieldError('bankId', 'is not a bank account of this supplier');
    if (bk.rows[0].status !== 'VERIFIED') throw new DomainError('BANK_NOT_VERIFIED', 'payments go only to a verified supplier bank account');
  }
  const period = await assertPostingDateOpen(tx, input.paymentDate);
  const id = uuidv7();
  const number = await allocateNumber(tx, { branchId: input.branchId, docType: 'PAYMENT', fy: period.fyLabel });
  await tx.query(
    `INSERT INTO procurement.supplier_payment (tenant_id, id, number, supplier_id, branch_id, payment_date, mode_code, reference, bank_id, amount, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6, $7, $8, $9::numeric, $10)`,
    [id, number, input.supplierId, input.branchId, input.paymentDate, input.modeCode, input.reference, input.bankId, input.amount, tx.ctx.actorId],
  );
  // `allocations: []` means "this is an advance"; absent means FIFO
  const used = input.allocations && input.allocations.length === 0 ? 0n : await allocate(tx, id, input.supplierId, dec(input.amount), input.allocations);
  await postJournal(tx, {
    journalDate: input.paymentDate,
    sourceType: 'procurement.payment',
    sourceId: id,
    purpose: 'PAYMENT',
    lines: [
      { accountCode: '2010', debit: input.amount, branchId: input.branchId, partyType: 'SUPPLIER', partyId: input.supplierId },
      { accountId: mode.ledgerAccountId, credit: input.amount, branchId: input.branchId },
    ],
  });
  await audit(tx, 'procurement.payment.create', 'procurement.supplier_payment', id, {
    number,
    amount: input.amount,
    allocated: toFixed(used, 4),
    mode: input.modeCode,
  });
  await emit(tx, 'SupplierPayment', id, 'SupplierPaid', { paymentId: id, number, supplierId: input.supplierId, amount: input.amount });
  return getPayment(tx, id, scope);
}

/** Apply the unallocated part of an earlier payment (an advance) to bills that have since been posted. */
export async function allocateAdvance(tx: Tx, paymentId: string, body: unknown, scope?: readonly string[]): Promise<PaymentView> {
  const requested = parseAllocations(body);
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('procurement.payment:' || $1::text, 0))`, [paymentId]); // serialises concurrent allocations of one payment (the table is append-only: no row lock)
  const p = await tx.query<{ supplier_id: string; amount: string; allocated: string; branch_id: string }>(
    `SELECT p.supplier_id::text, p.amount::text, p.branch_id::text, coalesce((SELECT sum(a.amount) FROM procurement.payment_allocation a WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id), 0)::text AS allocated
       FROM procurement.supplier_payment p WHERE p.id = $1`,
    [paymentId],
  );
  const row = p.rows[0];
  if (!row) throw notFound('payment');
  assertInScope(scope, row.branch_id, 'payment');
  const free = sub(dec(row.amount), dec(row.allocated));
  if (free <= 0n) throw new DomainError('NO_ADVANCE', 'the payment is fully allocated');
  const used = await allocate(tx, paymentId, row.supplier_id, free, requested);
  await audit(tx, 'procurement.payment.allocate', 'procurement.supplier_payment', paymentId, { allocated: toFixed(used, 4) });
  return getPayment(tx, paymentId, scope);
}
