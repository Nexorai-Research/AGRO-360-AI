import { DomainError, UUID_RE, ZERO_UUID, add, dec, mul, sub, toFixed, uuidv7, writeAudit, writeOutbox, Reader, isFutureDay } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen, requireEnabledPaymentMode } from '#org';
import { receiveStock } from '#inventory';
import { postJournal, reverseJournal } from '#finance';
import type { PostingLine } from '#finance';
import { receivableOf, settleReceivable } from '#credit';
import { restorePoints } from '#customer';
import { REFUND_MODES, slice } from '../domain/sales.ts';
import type { SalesAccess, SalesDeps } from '../domain/sales.ts';
import { openShiftOf } from './finalize-invoice.ts';

// UC-127 sales return and credit note, UC-128 invoice cancellation. Both only ever ADD documents and reversing journals: an invoice is never edited or deleted.

const notFound = (w: string): DomainError => new DomainError('NOT_FOUND', `${w} not found`);
const inScope = (scope: readonly string[] | undefined, branchId: string, what: string): void => {
  if (scope && scope.length > 0 && !scope.includes(branchId)) throw notFound(what);
};
const money = (v: bigint): string => toFixed(v, 2);
const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

export interface ReturnInput {
  invoiceId: string;
  returnDate: string;
  reason: string;
  refundMode: (typeof REFUND_MODES)[number];
  refundReference: string | null;
  lines: { invoiceLineId: string; qty: string; toDamaged: boolean }[];
}
export function parseReturn(body: unknown): ReturnInput {
  const r = new Reader(body, ['invoiceId', 'returnDate', 'reason', 'refundMode', 'refundReference', 'lines']);
  const invoiceId = r.uuid('invoiceId', { required: true });
  const returnDate = r.date('returnDate', { required: true });
  if (returnDate && isFutureDay(returnDate)) r.fail('returnDate', 'cannot be in the future');
  const reason = r.str('reason', { min: 2, max: 300, required: true });
  const refundMode = r.oneOf('refundMode', REFUND_MODES, true);
  const refundReference = r.str('refundReference', { max: 100, nullable: true });
  const list = r.arr('lines', 100, { required: true, min: 1 });
  const lines: ReturnInput['lines'] = [];
  const seen = new Set<string>();
  for (const [i, e] of (list ?? []).entries()) {
    const x = new Reader(e, ['invoiceLineId', 'qty', 'toDamaged'], `lines[${i}]`);
    const invoiceLineId = x.uuid('invoiceLineId', { required: true });
    const qty = x.decimal('qty', { dp: 6, positive: true, required: true });
    const toDamaged = x.bool('toDamaged') ?? false;
    r.errs.push(...x.errs);
    if (invoiceLineId && seen.has(invoiceLineId)) r.fail(`lines[${i}].invoiceLineId`, 'is listed twice');
    if (invoiceLineId) seen.add(invoiceLineId);
    if (invoiceLineId && qty) lines.push({ invoiceLineId, qty, toDamaged });
  }
  r.done();
  return { invoiceId: invoiceId!, returnDate: returnDate!, reason: reason!, refundMode: refundMode!, refundReference: refundReference ?? null, lines };
}

export interface ReturnView {
  id: string;
  number: string;
  invoiceId: string;
  invoiceNumber: string;
  branchId: string;
  customerId: string | null;
  returnDate: string;
  reason: string;
  refundMode: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  roundOff: string;
  total: string;
  stockCost: string;
  lines: {
    id: string;
    invoiceLineId: string;
    skuId: string;
    warehouseId: string;
    batchId: string;
    qty: string;
    taxable: string;
    total: string;
    toDamaged: boolean;
  }[];
}
export async function getSalesReturn(tx: Tx, id: string, scope?: readonly string[]): Promise<ReturnView> {
  if (!UUID_RE.test(id)) throw notFound('sales return');
  const h = (
    await tx.query(
      `SELECT r.id, r.number, r.invoice_id, i.number AS invoice_number, r.branch_id, r.customer_id, to_char(r.return_date,'YYYY-MM-DD') AS d, r.reason, r.refund_mode, r.taxable::text, r.cgst::text, r.sgst::text, r.igst::text, r.round_off::text, r.total::text, r.stock_cost::text
       FROM sales.sales_return r JOIN sales.invoice i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id WHERE r.id = $1`,
      [id],
    )
  ).rows[0];
  if (!h) throw notFound('sales return');
  inScope(scope, h.branch_id, 'sales return');
  const ls = await tx.query(
    `SELECT id, invoice_line_id, sku_id, warehouse_id, batch_id, qty_base::text, taxable::text, total::text, to_damaged FROM sales.sales_return_line WHERE return_id = $1 ORDER BY id`,
    [id],
  );
  return {
    id: h.id,
    number: h.number,
    invoiceId: h.invoice_id,
    invoiceNumber: h.invoice_number,
    branchId: h.branch_id,
    customerId: h.customer_id,
    returnDate: h.d,
    reason: h.reason,
    refundMode: h.refund_mode,
    taxable: h.taxable,
    cgst: h.cgst,
    sgst: h.sgst,
    igst: h.igst,
    roundOff: h.round_off,
    total: h.total,
    stockCost: h.stock_cost,
    lines: ls.rows.map((x) => ({
      id: x.id,
      invoiceLineId: x.invoice_line_id,
      skuId: x.sku_id,
      warehouseId: x.warehouse_id,
      batchId: x.batch_id,
      qty: x.qty_base,
      taxable: x.taxable,
      total: x.total,
      toDamaged: x.to_damaged,
    })),
  };
}
export async function listSalesReturns(tx: Tx, f: { invoiceId?: string; limit?: number; scope?: readonly string[] } = {}) {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.scope && f.scope.length) {
    p.push([...f.scope]);
    where += ` AND r.branch_id = ANY($${p.length}::uuid[])`;
  }
  if (f.invoiceId) {
    p.push(f.invoiceId);
    where += ` AND r.invoice_id::text = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  return (
    await tx.query(
      `SELECT r.id, r.number, i.number AS invoice_number, to_char(r.return_date,'YYYY-MM-DD') AS return_date, r.refund_mode, r.total::text FROM sales.sales_return r JOIN sales.invoice i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id ${where} ORDER BY r.return_date DESC, r.created_at DESC LIMIT $${p.length}`,
      p,
    )
  ).rows.map((x) => ({
    id: x.id as string,
    number: x.number as string,
    invoiceNumber: x.invoice_number as string,
    returnDate: x.return_date as string,
    refundMode: x.refund_mode as string,
    total: x.total as string,
  }));
}

/**
 * UC-127: against a finalized invoice, quantity <= sold - already returned; revenue and tax are reversed at the ORIGINAL line values (slice of the line, exact); stock goes back to the
 * sold batch at its original cost - into the damaged warehouse when asked or when the batch has expired; a numbered credit note; refund in a payment mode or against the customer's
 * outstanding. A return after the configured window, or a cash refund above the role limit, needs the sales.return.refund.unlimited right.
 */
export async function createSalesReturn(
  tx: Tx,
  body: unknown,
  scope: readonly string[] | undefined,
  access: SalesAccess,
  deps: SalesDeps,
): Promise<ReturnView> {
  const input = parseReturn(body);
  const inv = (
    await tx.query(
      `SELECT id::text, branch_id::text, number, status, customer_id::text, to_char(invoice_date,'YYYY-MM-DD') AS d, round_off::text, total::text AS inv_total, loyalty_points, loyalty_amount::text AS loyalty_amount FROM sales.invoice WHERE id = $1 FOR UPDATE`,
      [input.invoiceId],
    )
  ).rows[0];
  if (!inv) throw notFound('invoice');
  inScope(scope, inv.branch_id, 'invoice');
  if (inv.status !== 'FINALIZED') throw new DomainError('INVOICE_CANCELLED', 'a cancelled invoice cannot be returned against');
  if (input.returnDate < inv.d)
    throw new DomainError('VALIDATION_FAILED', 'returnDate: cannot be before the invoice date', {
      errors: [{ field: 'returnDate', message: 'cannot be before the invoice date' }],
    });
  await assertBranchActive(tx, inv.branch_id);
  const period = await assertPostingDateOpen(tx, input.returnDate);
  // UC-132: a closed business day takes no more returns without the same right as for invoices
  if (
    !access.backdateClosedDay &&
    (await tx.query(`SELECT 1 FROM sales.day_end WHERE branch_id = $1 AND business_date = $2::date`, [inv.branch_id, input.returnDate])).rowCount
  )
    throw new DomainError('DAY_CLOSED', `the business day ${input.returnDate} is closed for this branch`);
  const window = (await tx.query<{ w: number | null }>(`SELECT return_window_days AS w FROM sales.setting`)).rows[0]?.w ?? null;
  if (window !== null && Math.round((Date.parse(input.returnDate) - Date.parse(inv.d)) / 86_400_000) > window && !access.refundUnlimited)
    throw new DomainError(
      'RETURN_WINDOW_EXCEEDED',
      `returns are accepted within ${window} days of the invoice; a later return needs approval (sales.return.refund.unlimited)`,
      { window },
    );

  const id = uuidv7();
  const rows: {
    lineId: string;
    il: Record<string, any>;
    qty: string;
    wh: string;
    toDamaged: boolean;
    v: Record<'taxable' | 'cgst' | 'sgst' | 'igst' | 'total', string>;
    cost: bigint;
  }[] = [];
  let damaged: string | null = null;
  for (const [i, l] of input.lines.entries()) {
    const il = (
      await tx.query(
        `SELECT l.id::text, l.sku_id::text, l.warehouse_id::text, l.batch_id::text, l.qty_base::text, l.unit_cost::text, l.taxable_value::text, l.cgst::text, l.sgst::text, l.igst::text, l.line_total::text,
              coalesce((SELECT sum(rl.qty_base) FROM sales.sales_return_line rl WHERE rl.tenant_id = l.tenant_id AND rl.invoice_line_id = l.id), 0)::text AS returned
         FROM sales.invoice_line l WHERE l.id = $1 AND l.invoice_id = $2`,
        [l.invoiceLineId, input.invoiceId],
      )
    ).rows[0];
    if (!il)
      throw new DomainError('VALIDATION_FAILED', `lines[${i}].invoiceLineId: is not a line of this invoice`, {
        errors: [{ field: `lines[${i}].invoiceLineId`, message: 'is not a line of this invoice' }],
      });
    const after = add(dec(il.returned), dec(l.qty));
    if (after > dec(il.qty_base))
      throw new DomainError(
        'RETURN_EXCEEDS_SOLD',
        `lines[${i}]: ${l.qty} requested but only ${toFixed(sub(dec(il.qty_base), dec(il.returned)), 6)} can still be returned`,
        { line: i + 1 },
      );
    const from = il.returned;
    const to = toFixed(after, 6);
    const sl = (x: string) => slice(x, il.qty_base, from, to);
    // expired goods never go back on the shelf (UC-127)
    let toDamaged = l.toDamaged;
    if (!toDamaged && il.batch_id !== ZERO_UUID) {
      const b = await tx.query<{ expired: boolean }>(
        `SELECT (expiry_date IS NOT NULL AND expiry_date < $2::date) AS expired FROM inventory.batch WHERE id = $1`,
        [il.batch_id, input.returnDate],
      );
      toDamaged = b.rows[0]?.expired ?? false;
    }
    let wh = il.warehouse_id as string;
    if (toDamaged) {
      damaged ??=
        (
          await tx.query<{ id: string }>(
            `SELECT id::text FROM org.warehouse WHERE branch_id = $1 AND kind = 'DAMAGED' AND status = 'ACTIVE' ORDER BY code LIMIT 1`,
            [inv.branch_id],
          )
        ).rows[0]?.id ?? null;
      if (!damaged)
        throw new DomainError(
          'NO_DAMAGED_WAREHOUSE',
          'this return goes to the damaged warehouse, but the branch has none; create one under Settings > Branches',
        );
      wh = damaged;
    }
    rows.push({
      lineId: uuidv7(),
      il,
      qty: l.qty,
      wh,
      toDamaged,
      v: { taxable: sl(il.taxable_value), cgst: sl(il.cgst), sgst: sl(il.sgst), igst: sl(il.igst), total: sl(il.line_total) },
      cost: dec(toFixed(mul(dec(l.qty), dec(il.unit_cost)), 4)),
    });
  }
  const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'igst' | 'total') => rows.reduce((a, r) => add(a, dec(r.v[k])), 0n);
  // the invoice's rounding comes back with the last return that completes the invoice
  const left = (
    await tx.query<{ n: string }>(
      `SELECT coalesce(sum(l.qty_base - coalesce((SELECT sum(rl.qty_base) FROM sales.sales_return_line rl WHERE rl.tenant_id = l.tenant_id AND rl.invoice_line_id = l.id), 0)), 0)::text AS n FROM sales.invoice_line l WHERE l.invoice_id = $1`,
      [input.invoiceId],
    )
  ).rows[0]!.n;
  const thisQty = rows.reduce((a, r) => add(a, dec(r.qty)), 0n);
  let roundOff = 0n;
  if (thisQty === dec(left)) {
    const prior = (
      await tx.query<{ v: string }>(`SELECT coalesce(sum(round_off), 0)::text AS v FROM sales.sales_return WHERE invoice_id = $1`, [input.invoiceId])
    ).rows[0]!.v;
    roundOff = sub(dec(inv.round_off), dec(prior));
  }
  const taxable = sum('taxable');
  const tax = add(add(sum('cgst'), sum('sgst')), sum('igst'));
  const total = add(add(taxable, tax), roundOff);
  if (total < 0n) throw new DomainError('VALIDATION_FAILED', 'the return has no value');

  // UC-135: the part of this return that the customer paid with points goes back as points, never as cash (the last return of the invoice takes the remainder, so the shares add up exactly)
  let loyaltyShare = 0n;
  let loyaltyBack = 0;
  if (inv.loyalty_points > 0 && inv.customer_id) {
    const prior = (
      await tx.query<{ a: string; p: string }>(
        `SELECT coalesce(sum(loyalty_amount),0)::text AS a, coalesce(sum(loyalty_points),0)::text AS p FROM sales.sales_return WHERE invoice_id = $1`,
        [input.invoiceId],
      )
    ).rows[0]!;
    if (thisQty === dec(left)) {
      loyaltyShare = sub(dec(inv.loyalty_amount), dec(prior.a));
      loyaltyBack = inv.loyalty_points - Number(prior.p);
    } else if (dec(inv.inv_total) > 0n) {
      const raw = (dec(inv.loyalty_amount) * total) / dec(inv.inv_total);
      loyaltyShare = raw - (raw % dec('0.01'));
      loyaltyBack = Math.floor((inv.loyalty_points * Number(loyaltyShare / dec('0.01'))) / Number(dec(inv.loyalty_amount) / dec('0.01')));
    }
    if (loyaltyShare > total) loyaltyShare = total;
  }
  const cashBack = sub(total, loyaltyShare);

  // refund rules
  let refundLedger: string | null = null;
  if (input.refundMode === 'CREDIT_TO_ACCOUNT') {
    if (!inv.customer_id) throw new DomainError('REFUND_MODE_INVALID', 'a walk-in sale has no account; refund in a payment mode');
  } else {
    refundLedger = (await requireEnabledPaymentMode(tx, input.refundMode)).ledgerAccountId;
    if (input.refundMode === 'CASH' && !access.refundUnlimited) {
      const limit = await deps.limit(tx, tx.ctx.actorId, 'cash_refund_amount');
      if (limit !== null && cashBack > dec(limit))
        throw new DomainError('REFUND_LIMIT_EXCEEDED', `a cash refund above ${limit} needs the sales.return.refund.unlimited permission`, { limit });
    }
  }
  const number = await allocateNumber(tx, { branchId: inv.branch_id, docType: 'CREDIT_NOTE', fy: period.fyLabel });
  const cost = rows.reduce((a, r) => add(a, r.cost), 0n);
  const shiftId = await openShiftOf(tx, tx.ctx.actorId, inv.branch_id);
  await tx.query(
    `INSERT INTO sales.sales_return (tenant_id, id, number, invoice_id, branch_id, customer_id, return_date, reason, refund_mode, refund_reference, taxable, cgst, sgst, igst, round_off, total, stock_cost, shift_id, created_by, loyalty_points, loyalty_amount)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10::numeric,$11::numeric,$12::numeric,$13::numeric,$14::numeric,$15::numeric,$16::numeric,$17,$18,$19,$20::numeric)`,
    [
      id,
      number,
      input.invoiceId,
      inv.branch_id,
      inv.customer_id,
      input.returnDate,
      input.reason,
      input.refundMode,
      input.refundReference,
      money(taxable),
      money(sum('cgst')),
      money(sum('sgst')),
      money(sum('igst')),
      money(roundOff),
      money(total),
      toFixed(cost, 4),
      shiftId,
      tx.ctx.actorId,
      loyaltyBack,
      money(loyaltyShare),
    ],
  );
  for (const r of rows) {
    await tx.query(
      `INSERT INTO sales.sales_return_line (tenant_id, id, return_id, invoice_line_id, sku_id, warehouse_id, batch_id, qty_base, taxable, cgst, sgst, igst, total, unit_cost, to_damaged)
       VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$9::numeric,$10::numeric,$11::numeric,$12::numeric,$13::numeric,$14)`,
      [r.lineId, id, r.il.id, r.il.sku_id, r.wh, r.il.batch_id, r.qty, r.v.taxable, r.v.cgst, r.v.sgst, r.v.igst, r.v.total, r.il.unit_cost, r.toDamaged],
    );
    await receiveStock(tx, {
      warehouseId: r.wh,
      skuId: r.il.sku_id,
      ...(r.il.batch_id !== ZERO_UUID ? { batchId: r.il.batch_id } : {}),
      qty: r.qty,
      unitCost: r.il.unit_cost,
      movementType: 'SALE_RETURN_IN',
      sourceType: 'sales.return',
      sourceId: id,
      sourceLineId: r.lineId,
    });
  }
  const lines: PostingLine[] = [];
  if (taxable > 0n) lines.push({ accountCode: '4020', debit: money(taxable), branchId: inv.branch_id });
  if (tax > 0n) lines.push({ accountCode: '2200', debit: money(tax), branchId: inv.branch_id });
  if (roundOff > 0n) lines.push({ accountCode: '6900', debit: money(roundOff), branchId: inv.branch_id });
  if (roundOff < 0n) lines.push({ accountCode: '6900', credit: money(-roundOff), branchId: inv.branch_id });
  if (loyaltyShare > 0n) lines.push({ accountCode: '4030', credit: money(loyaltyShare), branchId: inv.branch_id });
  if (cashBack > 0n) {
    if (input.refundMode === 'CREDIT_TO_ACCOUNT')
      lines.push({ accountCode: '1100', credit: money(cashBack), branchId: inv.branch_id, partyType: 'CUSTOMER', partyId: inv.customer_id });
    else lines.push({ accountId: refundLedger!, credit: money(cashBack), branchId: inv.branch_id });
  }
  if (lines.length >= 2) await postJournal(tx, { journalDate: input.returnDate, sourceType: 'sales.return', sourceId: id, purpose: 'SALE_RETURN', lines });
  if (cost > 0n)
    await postJournal(tx, {
      journalDate: input.returnDate,
      sourceType: 'sales.return',
      sourceId: id,
      purpose: 'COGS_RETURN',
      lines: [
        { accountCode: '1200', debit: toFixed(cost, 4), branchId: inv.branch_id },
        { accountCode: '5010', credit: toFixed(cost, 4), branchId: inv.branch_id },
      ],
    });
  if (input.refundMode === 'CREDIT_TO_ACCOUNT' && cashBack > 0n)
    await settleReceivable(tx, { docId: input.invoiceId, kind: 'CREDIT_NOTE', amount: money(cashBack), refId: id, date: input.returnDate });
  if (loyaltyBack > 0) await restorePoints(tx, inv.customer_id, loyaltyBack, 'Points returned with goods', `RETURN:${id}`);
  await writeAudit(tx, {
    action: 'sales.return.create',
    targetType: 'sales.sales_return',
    targetId: id,
    detail: { number, invoice: inv.number, total: money(total), mode: input.refundMode },
  });
  await writeOutbox(tx, {
    aggregateType: 'SalesReturn',
    aggregateId: id,
    eventType: 'SalesReturned',
    payload: { returnId: id, number, invoiceId: input.invoiceId, total: money(total), customerId: inv.customer_id },
  });
  return getSalesReturn(tx, id, scope);
}

/**
 * UC-128: cancel with a mandatory reason. Refused while a return exists (use the credit note path) or while receipts are allocated to it (unallocate first - M09 UC-165 has no unallocate
 * yet, so such an invoice can only be corrected by a credit note). Stock returns to the sold batches at cost, every journal is reversed by a new journal (dated today, or the invoice date when
 * `cancel_on_original_date` is set and its period is open), the receivable is closed, and the number is kept with status CANCELLED.
 */
export async function cancelInvoice(
  tx: Tx,
  invoiceId: string,
  body: unknown,
  scope?: readonly string[],
): Promise<{ invoiceId: string; number: string; status: string; reversalDate: string }> {
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 5, max: 500, required: true });
  r.done();
  if (!UUID_RE.test(invoiceId)) throw notFound('invoice');
  const inv = (
    await tx.query(`SELECT id::text, branch_id::text, number, status, to_char(invoice_date,'YYYY-MM-DD') AS d FROM sales.invoice WHERE id = $1 FOR UPDATE`, [
      invoiceId,
    ])
  ).rows[0];
  if (!inv) throw notFound('invoice');
  inScope(scope, inv.branch_id, 'invoice');
  if (inv.status === 'CANCELLED') throw new DomainError('INVOICE_CANCELLED', 'the invoice is already cancelled');
  if ((await tx.query(`SELECT 1 FROM sales.sales_return WHERE invoice_id = $1`, [invoiceId])).rowCount)
    throw new DomainError('RETURNS_EXIST', 'a return was already made against this invoice; it cannot be cancelled');
  const loy = (
    await tx.query<{ p: number; c: string | null }>(`SELECT loyalty_points AS p, customer_id::text AS c FROM sales.invoice WHERE id = $1`, [invoiceId])
  ).rows[0]!;
  const rec = await receivableOf(tx, 'INVOICE', invoiceId, true);
  if (rec && dec(rec.received) > 0n)
    throw new DomainError('RECEIPTS_ALLOCATED', 'receipts are allocated to this invoice; unallocate them first, or issue a credit note');
  if (rec && dec(rec.outstanding) !== dec(rec.amount))
    throw new DomainError('RECEIPTS_ALLOCATED', 'the credit portion of this invoice has been settled in part; issue a credit note instead');
  const onOriginal = (await tx.query<{ v: boolean }>(`SELECT cancel_on_original_date AS v FROM sales.setting`)).rows[0]?.v ?? false;
  let date = await today(tx);
  if (onOriginal) {
    try {
      await assertPostingDateOpen(tx, inv.d);
      date = inv.d;
    } catch (e) {
      if (!(e instanceof DomainError)) throw e; // period locked: fall back to today
    }
  }
  await assertPostingDateOpen(tx, date);
  const lines = (
    await tx.query(
      `SELECT id::text, sku_id::text, warehouse_id::text, batch_id::text, qty_base::text, unit_cost::text FROM sales.invoice_line WHERE invoice_id = $1 ORDER BY line_no`,
      [invoiceId],
    )
  ).rows;
  for (const l of lines)
    await receiveStock(tx, {
      warehouseId: l.warehouse_id,
      skuId: l.sku_id,
      ...(l.batch_id !== ZERO_UUID ? { batchId: l.batch_id } : {}),
      qty: l.qty_base,
      unitCost: l.unit_cost,
      movementType: 'SALE_RETURN_IN',
      sourceType: 'sales.invoice.cancel',
      sourceId: invoiceId,
      sourceLineId: l.id,
    });
  await reverseJournal(tx, { sourceType: 'sales.invoice', sourceId: invoiceId, purpose: 'SALE', reversePurpose: 'SALE_CANCEL', journalDate: date });
  await reverseJournal(tx, { sourceType: 'sales.invoice', sourceId: invoiceId, purpose: 'COGS', reversePurpose: 'COGS_CANCEL', journalDate: date });
  if (rec && dec(rec.outstanding) > 0n) await settleReceivable(tx, { docId: invoiceId, kind: 'CANCEL', amount: rec.outstanding, refId: invoiceId, date });
  if (loy.p > 0 && loy.c) await restorePoints(tx, loy.c, loy.p, 'Invoice cancelled: points returned', `CANCEL:${invoiceId}`);
  await tx.query(`UPDATE sales.invoice SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = $2, cancelled_by = $3 WHERE id = $1`, [
    invoiceId,
    reason,
    tx.ctx.actorId,
  ]);
  await writeAudit(tx, { action: 'sales.invoice.cancel', targetType: 'sales.invoice', targetId: invoiceId, detail: { number: inv.number, reason } });
  await writeOutbox(tx, { aggregateType: 'Invoice', aggregateId: invoiceId, eventType: 'InvoiceCancelled', payload: { invoiceId, number: inv.number } });
  return { invoiceId, number: inv.number, status: 'CANCELLED', reversalDate: date };
}
