import { DomainError, Reader, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen } from '#org';
import { postJournal } from '#finance';
import { addDays, normInvoice } from '../domain/procurement.ts';
import { assertId, assertInScope, assertNotFuture, audit, emit, fieldError, isIntraState, notFound } from './common.ts';
import { outstandingSql } from './payables-sql.ts';
import { requireActiveSupplier } from './suppliers.ts';

// M06 UC-356 supplier credit / debit adjustments.
//   REDUCTION (the supplier's credit note: we owe less) lowers ONE posted bill's outstanding: Dr payables (party = supplier) / Cr <account> (taxable) and Cr input tax (tax).
//   INCREASE  (the supplier's debit note: we owe more) is a posted bill of kind ADJUSTMENT: Dr <account> (taxable) and Dr input tax (tax) / Cr payables (party = supplier); payments, ageing,
//             ledger and TDS then treat it like any other bill (the same way the OPENING kind already works).
// Tax and input credit: a note changes input tax ONLY when it is backed by the supplier's own GST document (number + date) and its tax amounts are keyed in from that document. The system does not
// derive tax, does not decide ITC eligibility and does not apply the Section 16(4) time limit: that is the accountant's call (documented in ADR 0013 addendum). Without a GST document the tax
// effect is zero and everything goes to the variance account. A posted note is never edited: a mistake is corrected by another note. Authorization (purchase.supplier.adjustment) is checked at
// the API; the reason is mandatory; a retried request (same idempotency key) posts once.

/** Accounts a note may use on the other side of payables (closed list, so a typo cannot post to an unrelated account): 5040 purchase price variance, 6030 transport (freight billed later). */
export const REDUCTION_ACCOUNTS = ['5040'] as const;
export const INCREASE_ACCOUNTS = ['5040', '6030'] as const;

export interface SupplierAdjustmentInput {
  supplierId: string;
  branchId: string;
  kind: 'REDUCTION' | 'INCREASE';
  billId: string | null;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  accountCode: string;
  gstDocument: boolean;
  supplierDocNo: string | null;
  supplierDocDate: string | null;
  reason: string;
  adjustmentDate: string | null;
  idempotencyKey: string;
}
export function parseSupplierAdjustment(body: unknown): SupplierAdjustmentInput {
  const r = new Reader(body, [
    'supplierId',
    'branchId',
    'kind',
    'billId',
    'taxable',
    'cgst',
    'sgst',
    'igst',
    'accountCode',
    'gstDocument',
    'supplierDocNo',
    'supplierDocDate',
    'reason',
    'adjustmentDate',
    'idempotencyKey',
  ]);
  const supplierId = r.uuid('supplierId', { required: true });
  const branchId = r.uuid('branchId', { required: true });
  const kind = r.str('kind', { required: true, min: 7, max: 9 });
  const billId = r.uuid('billId', { nullable: true });
  const money = { dp: 2, max: '999999999999' } as const;
  const taxable = r.decimal('taxable', { ...money, positive: true, required: true });
  const cgst = r.decimal('cgst', money);
  const sgst = r.decimal('sgst', money);
  const igst = r.decimal('igst', money);
  const account = r.str('accountCode', { max: 10, nullable: true });
  const gstDocument = r.bool('gstDocument');
  const docNo = r.str('supplierDocNo', { max: 60, nullable: true });
  const docDate = r.date('supplierDocDate', { nullable: true });
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  const date = r.date('adjustmentDate', { nullable: true });
  const idem = r.str('idempotencyKey', { min: 1, max: 100, required: true });
  if (kind !== undefined && kind !== 'REDUCTION' && kind !== 'INCREASE') r.fail('kind', 'must be REDUCTION or INCREASE');
  if (kind === 'REDUCTION' && !billId) r.fail('billId', 'a reduction names the posted bill it lowers');
  if (kind === 'INCREASE' && billId) r.fail('billId', 'an increase creates its own item; it names no bill');
  const allowed: readonly string[] = kind === 'INCREASE' ? INCREASE_ACCOUNTS : REDUCTION_ACCOUNTS;
  const accountCode = account ?? allowed[0]!;
  if (kind && !allowed.includes(accountCode)) r.fail('accountCode', `for ${kind} use one of ${allowed.join(', ')}`);
  const tax = [cgst, sgst, igst].reduce((a, v) => a + (v ? dec(v) : 0n), 0n);
  if (tax > 0n && gstDocument !== true) r.fail('gstDocument', 'tax can be recorded only for a note backed by the supplier GST document (gstDocument: true)');
  if (gstDocument === true && (!docNo || !docDate)) r.fail('supplierDocNo', "a GST note needs the supplier's document number and date");
  if (igst && dec(igst) > 0n && ((cgst && dec(cgst) > 0n) || (sgst && dec(sgst) > 0n))) r.fail('igst', 'a note carries IGST or CGST + SGST, not both');
  r.done();
  return {
    supplierId: supplierId!,
    branchId: branchId!,
    kind: kind as 'REDUCTION' | 'INCREASE',
    billId: billId ?? null,
    taxable: taxable!,
    cgst: cgst ?? '0.00',
    sgst: sgst ?? '0.00',
    igst: igst ?? '0.00',
    accountCode,
    gstDocument: gstDocument === true,
    supplierDocNo: docNo ?? null,
    supplierDocDate: docDate ?? null,
    reason: reason!,
    adjustmentDate: date ?? null,
    idempotencyKey: idem!,
  };
}

export interface SupplierAdjustmentView {
  id: string;
  number: string;
  supplierId: string;
  branchId: string;
  kind: 'REDUCTION' | 'INCREASE';
  billId: string | null;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  taxTotal: string;
  total: string;
  accountCode: string;
  gstDocument: boolean;
  supplierDocNo: string | null;
  supplierDocDate: string | null;
  reason: string;
  adjustmentDate: string;
  replayed: boolean;
}
const COLS = `id::text, number, supplier_id::text, branch_id::text, kind, bill_id::text, taxable::text, cgst::text, sgst::text, igst::text, tax_total::text, total::text, account_code,
  gst_document, supplier_doc_no, to_char(supplier_doc_date,'YYYY-MM-DD') AS doc_date, reason, to_char(adjustment_date,'YYYY-MM-DD') AS d`;
const view = (a: Record<string, any>, replayed: boolean): SupplierAdjustmentView => ({
  id: a.id,
  number: a.number,
  supplierId: a.supplier_id,
  branchId: a.branch_id,
  kind: a.kind,
  billId: a.bill_id,
  taxable: a.taxable,
  cgst: a.cgst,
  sgst: a.sgst,
  igst: a.igst,
  taxTotal: a.tax_total,
  total: a.total,
  accountCode: a.account_code,
  gstDocument: a.gst_document,
  supplierDocNo: a.supplier_doc_no,
  supplierDocDate: a.doc_date,
  reason: a.reason,
  adjustmentDate: a.d,
  replayed,
});
export async function getSupplierAdjustment(tx: Tx, id: string, scope?: readonly string[]): Promise<SupplierAdjustmentView> {
  assertId(id, 'adjustment');
  const a = (await tx.query(`SELECT ${COLS} FROM procurement.supplier_adjustment WHERE id = $1`, [id])).rows[0];
  if (!a) throw notFound('adjustment');
  assertInScope(scope, a.branch_id, 'adjustment');
  return view(a, false);
}
export async function listSupplierAdjustments(
  tx: Tx,
  f: { supplierId?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<SupplierAdjustmentView[]> {
  const rows = (
    await tx.query(
      `SELECT ${COLS} FROM procurement.supplier_adjustment WHERE ($1::uuid IS NULL OR supplier_id = $1) AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[]))
        ORDER BY created_at DESC, id DESC LIMIT $2`,
      [f.supplierId ?? null, Math.min(Math.max(f.limit ?? 100, 1), 500), f.scope && f.scope.length > 0 ? [...f.scope] : null],
    )
  ).rows;
  return rows.map((r) => view(r, false));
}

async function nextAdjustmentNumber(tx: Tx): Promise<string> {
  const r = await tx.query<{ n: string }>(
    `INSERT INTO procurement.adjustment_counter (tenant_id, last_no) VALUES (shared.current_tenant(), 1)
     ON CONFLICT (tenant_id) DO UPDATE SET last_no = procurement.adjustment_counter.last_no + 1 RETURNING last_no::text AS n`,
  );
  return `SA-${r.rows[0]!.n.padStart(6, '0')}`;
}

export async function createSupplierAdjustment(tx: Tx, body: unknown, scope?: readonly string[]): Promise<SupplierAdjustmentView> {
  const i = parseSupplierAdjustment(body);
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'an adjustment is made by a person');
  assertInScope(scope, i.branchId, 'branch');
  // one supplier at a time: serialises retries of a key and parallel notes on one supplier's bills
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('procurement.supplier:' || $1::text, 0))`, [i.supplierId]);
  const prior = (await tx.query(`SELECT ${COLS} FROM procurement.supplier_adjustment WHERE idempotency_key = $1`, [i.idempotencyKey])).rows[0];
  if (prior) {
    if (prior.supplier_id !== i.supplierId || prior.kind !== i.kind || dec(prior.taxable) !== dec(i.taxable))
      throw new DomainError('IDEMPOTENCY_CONFLICT', 'this idempotency key was used for a different adjustment');
    return view(prior, true);
  }
  const sup = await requireActiveSupplier(tx, i.supplierId);
  await assertBranchActive(tx, i.branchId);
  const day = i.adjustmentDate ?? (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d;
  await assertNotFuture(tx, day, 'adjustmentDate', 'the adjustment date');
  await assertNotFuture(tx, i.supplierDocDate, 'supplierDocDate', 'the supplier document date');
  const period = await assertPostingDateOpen(tx, day);

  const tax = dec(i.cgst) + dec(i.sgst) + dec(i.igst);
  const taxable = dec(i.taxable);
  const total = taxable + tax;
  const id = uuidv7();
  let billId: string | null = i.billId;
  let intra: boolean;

  if (i.kind === 'REDUCTION') {
    const bill = (
      await tx.query<{ id: string; supplier_id: string; branch_id: string; status: string; intra_state: boolean; outstanding: string }>(
        `SELECT b.id::text, b.supplier_id::text, b.branch_id::text, b.status, b.intra_state, ${outstandingSql('b')}::text AS outstanding FROM procurement.purchase_bill b WHERE b.id = $1 FOR UPDATE`,
        [i.billId],
      )
    ).rows[0];
    if (!bill || bill.supplier_id !== i.supplierId) throw notFound('purchase bill');
    assertInScope(scope, bill.branch_id, 'purchase bill');
    if (bill.status !== 'POSTED') throw new DomainError('BILL_NOT_POSTED', 'a note can lower only a posted purchase bill');
    if (total > dec(bill.outstanding))
      throw new DomainError(
        'ADJUSTMENT_EXCEEDS_DUE',
        `${toFixed(dec(bill.outstanding), 2)} is still due on the bill; a reduction of ${toFixed(total, 2)} is more`,
        {
          outstanding: toFixed(dec(bill.outstanding), 2),
        },
      );
    intra = bill.intra_state;
  } else {
    intra = await isIntraState(tx, i.branchId, sup.stateCode);
  }
  // the tax kind must match the place of supply of the bill / supplier (intra-state: CGST + SGST; inter-state: IGST)
  if (tax > 0n && ((intra && dec(i.igst) > 0n) || (!intra && (dec(i.cgst) > 0n || dec(i.sgst) > 0n))))
    throw fieldError(intra ? 'igst' : 'cgst', intra ? 'this is an intra-state supply: use CGST and SGST' : 'this is an inter-state supply: use IGST');

  const number = await nextAdjustmentNumber(tx);
  if (i.kind === 'INCREASE') {
    billId = uuidv7();
    const billNumber = await allocateNumber(tx, { branchId: i.branchId, docType: 'PURCHASE_BILL', fy: period.fyLabel });
    // the invoice number carries our own unique note number, so it can never clash with a real supplier invoice
    const invoiceNo = i.supplierDocNo ? `${number} / ${i.supplierDocNo}` : number;
    await tx.query(
      `INSERT INTO procurement.purchase_bill (tenant_id, id, kind, number, supplier_id, branch_id, supplier_invoice_no, invoice_norm, invoice_date, due_date, fy_label, status, match_status,
          intra_state, subtotal, tax_total, cgst, sgst, igst, total, notes, posted_by, posted_at, created_by)
       VALUES (shared.current_tenant(), $1, 'ADJUSTMENT', $2, $3, $4, $5, $6, $7::date, $8::date, $9, 'POSTED', 'MATCHED', $10, $11::numeric, $12::numeric, $13::numeric, $14::numeric, $15::numeric,
          $16::numeric, $17, $18, now(), $18)`,
      [
        billId,
        billNumber,
        i.supplierId,
        i.branchId,
        invoiceNo,
        normInvoice(invoiceNo),
        day,
        addDays(day, sup.creditDays),
        period.fyLabel,
        intra,
        toFixed(taxable, 4),
        toFixed(tax, 4),
        i.cgst,
        i.sgst,
        i.igst,
        toFixed(total, 4),
        `Supplier debit adjustment ${number}: ${i.reason}`.slice(0, 1000),
        tx.ctx.actorId,
      ],
    );
  }
  await tx.query(
    `INSERT INTO procurement.supplier_adjustment (tenant_id, id, number, supplier_id, branch_id, kind, bill_id, taxable, cgst, sgst, igst, tax_total, total, account_code, gst_document,
        supplier_doc_no, supplier_doc_date, reason, adjustment_date, idempotency_key, created_by)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$9::numeric,$10::numeric,$11::numeric,$12::numeric,$13,$14,$15,$16::date,$17,$18::date,$19,$20)`,
    [
      id,
      number,
      i.supplierId,
      i.branchId,
      i.kind,
      billId,
      toFixed(taxable, 4),
      i.cgst,
      i.sgst,
      i.igst,
      toFixed(tax, 4),
      toFixed(total, 4),
      i.accountCode,
      i.gstDocument,
      i.supplierDocNo,
      i.supplierDocDate,
      i.reason,
      day,
      i.idempotencyKey,
      tx.ctx.actorId,
    ],
  );
  // payables (party = supplier) and the variance / input-tax side always move together in one balanced journal
  const lines =
    i.kind === 'REDUCTION'
      ? [
          { accountCode: '2010', debit: toFixed(total, 4), branchId: i.branchId, partyType: 'SUPPLIER' as const, partyId: i.supplierId },
          { accountCode: i.accountCode, credit: toFixed(taxable, 4), branchId: i.branchId },
          ...(tax > 0n ? [{ accountCode: '1300', credit: toFixed(tax, 4), branchId: i.branchId }] : []),
        ]
      : [
          { accountCode: i.accountCode, debit: toFixed(taxable, 4), branchId: i.branchId },
          ...(tax > 0n ? [{ accountCode: '1300', debit: toFixed(tax, 4), branchId: i.branchId }] : []),
          { accountCode: '2010', credit: toFixed(total, 4), branchId: i.branchId, partyType: 'SUPPLIER' as const, partyId: i.supplierId },
        ];
  await postJournal(tx, {
    journalDate: day,
    sourceType: 'procurement.adjustment',
    sourceId: id,
    purpose: i.kind === 'REDUCTION' ? 'SUPPLIER_CREDIT_NOTE' : 'SUPPLIER_DEBIT_NOTE',
    lines,
  });
  await audit(tx, 'procurement.adjustment.create', 'procurement.supplier_adjustment', id, {
    number,
    kind: i.kind,
    total: toFixed(total, 2),
    tax: toFixed(tax, 2),
    gstDocument: i.gstDocument,
    reason: i.reason,
  });
  await emit(tx, 'Supplier', i.supplierId, 'SupplierAccountAdjusted', {
    adjustmentId: id,
    number,
    supplierId: i.supplierId,
    kind: i.kind,
    total: toFixed(total, 2),
  });
  return getSupplierAdjustment(tx, id);
}
