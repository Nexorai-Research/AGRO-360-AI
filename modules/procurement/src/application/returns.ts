import { DomainError, ZERO_UUID, add, dec, mul, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen, assertWarehousesUsable } from '#org';
import { postMovement } from '#inventory';
import { postJournal } from '#finance';
import { lineTaxable, parseReturn, taxOn } from '../domain/procurement.ts';
import { assertId, assertInScope, assertNotFuture, audit, emit, fieldError, notFound, scopeClause } from './common.ts';

// UC-103 purchase return and debit note, UC-298 / D2802. A return is posted against a POSTED bill: outward stock at the batch's cost, a numbered debit note that reduces what we owe
// (and reverses input GST), and any difference between the billed value and the stock cost goes to purchase price variance. Quantity is capped at billed minus already returned.
// The full D2802 lifecycle (approve -> dispatch -> acknowledge -> settle, claims) is a later slice (R5); here a return posts in one step.

export interface ReturnLineView {
  id: string;
  billLineId: string;
  skuId: string;
  skuCode: string;
  warehouseId: string;
  batchId: string;
  qty: string;
  rate: string;
  taxable: string;
  taxAmount: string;
  stockCost: string;
}
export interface ReturnView {
  id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  billId: string;
  billNumber: string | null;
  branchId: string;
  returnDate: string;
  reason: string;
  note: string | null;
  taxable: string;
  taxTotal: string;
  total: string;
  stockValue: string;
  createdBy: string;
  lines: ReturnLineView[];
}
const RCOLS = `r.id, r.number, r.supplier_id, s.name AS supplier_name, r.bill_id, b.number AS bill_number, r.branch_id, to_char(r.return_date,'YYYY-MM-DD') AS return_date, r.reason, r.note,
  r.taxable::text, r.tax_total::text, r.total::text, r.stock_value::text, r.created_by`;
const RFROM = `procurement.purchase_return r JOIN procurement.supplier s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id JOIN procurement.purchase_bill b ON b.tenant_id = r.tenant_id AND b.id = r.bill_id`;
const rview = (r: Record<string, unknown>): Omit<ReturnView, 'lines'> => ({
  id: r.id as string,
  number: r.number as string,
  supplierId: r.supplier_id as string,
  supplierName: r.supplier_name as string,
  billId: r.bill_id as string,
  billNumber: r.bill_number as string | null,
  branchId: r.branch_id as string,
  returnDate: r.return_date as string,
  reason: r.reason as string,
  note: r.note as string | null,
  taxable: r.taxable as string,
  taxTotal: r.tax_total as string,
  total: r.total as string,
  stockValue: r.stock_value as string,
  createdBy: r.created_by as string,
});

export async function getReturn(tx: Tx, id: string, scope?: readonly string[]): Promise<ReturnView> {
  assertId(id, 'purchase return');
  const h = await tx.query(`SELECT ${RCOLS} FROM ${RFROM} WHERE r.id = $1`, [id]);
  if (!h.rows[0]) throw notFound('purchase return');
  assertInScope(scope, h.rows[0].branch_id, 'purchase return');
  const ls = await tx.query(
    `SELECT l.id, l.bill_line_id, l.sku_id, k.code AS sku_code, l.warehouse_id, l.batch_id, l.qty::text, l.rate::text, l.taxable::text, l.tax_amount::text, l.stock_cost::text
       FROM procurement.purchase_return_line l JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id WHERE l.return_id = $1 ORDER BY l.id`,
    [id],
  );
  return {
    ...rview(h.rows[0]),
    lines: ls.rows.map((x) => ({
      id: x.id,
      billLineId: x.bill_line_id,
      skuId: x.sku_id,
      skuCode: x.sku_code,
      warehouseId: x.warehouse_id,
      batchId: x.batch_id,
      qty: x.qty,
      rate: x.rate,
      taxable: x.taxable,
      taxAmount: x.tax_amount,
      stockCost: x.stock_cost,
    })),
  };
}
export async function listReturns(
  tx: Tx,
  f: { supplierId?: string; billId?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<Omit<ReturnView, 'lines'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true' + scopeClause(f.scope, 'r.branch_id', p);
  for (const [col, v] of [
    ['r.supplier_id::text', f.supplierId],
    ['r.bill_id::text', f.billId],
  ] as const) {
    if (!v) continue;
    p.push(v);
    where += ` AND ${col} = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(`SELECT ${RCOLS} FROM ${RFROM} ${where} ORDER BY r.return_date DESC, r.created_at DESC LIMIT $${p.length}`, p);
  return r.rows.map(rview);
}

export async function createReturn(tx: Tx, body: unknown, scope?: readonly string[]): Promise<ReturnView> {
  const input = parseReturn(body);
  await assertNotFuture(tx, input.returnDate, 'returnDate', 'the return date');
  const b = await tx.query<{ status: string; kind: string; supplier_id: string; branch_id: string; number: string | null; invoice_date: string }>(
    `SELECT status, kind, supplier_id::text, branch_id::text, number, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date FROM procurement.purchase_bill WHERE id = $1 FOR UPDATE`,
    [input.billId],
  );
  const bill = b.rows[0];
  if (!bill) throw notFound('purchase bill');
  assertInScope(scope, bill.branch_id, 'purchase bill');
  if (bill.status !== 'POSTED' || bill.kind === 'OPENING' || bill.kind === 'ADJUSTMENT')
    throw new DomainError('BILL_NOT_POSTED', 'goods can be returned only against a posted purchase bill');
  await assertBranchActive(tx, bill.branch_id);
  if (input.returnDate < bill.invoice_date) throw fieldError('returnDate', `cannot be before the bill date (${bill.invoice_date})`);
  const period = await assertPostingDateOpen(tx, input.returnDate);
  const id = uuidv7();
  const rows: {
    lineId: string;
    billLineId: string;
    skuId: string;
    warehouseId: string;
    batchId: string;
    qty: string;
    rate: string;
    netUnit: string;
    taxable: string;
    tax: string;
    cost: string;
    costValue: string;
  }[] = [];
  for (const [i, l] of input.lines.entries()) {
    const f = `lines[${i}]`;
    const bl = await tx.query<{
      sku_id: string;
      qty: string;
      rate: string;
      net_unit_cost: string;
      tax_pct: string;
      batch_id: string | null;
      warehouse_id: string | null;
      returned: string;
    }>(
      `SELECT bl.sku_id::text, bl.qty::text, bl.rate::text, bl.net_unit_cost::text, bl.tax_pct::text, gl.batch_id::text, g.warehouse_id::text,
              coalesce((SELECT sum(rl.qty) FROM procurement.purchase_return_line rl WHERE rl.tenant_id = bl.tenant_id AND rl.bill_line_id = bl.id), 0)::text AS returned
         FROM procurement.purchase_bill_line bl LEFT JOIN procurement.grn_line gl ON gl.tenant_id = bl.tenant_id AND gl.id = bl.grn_line_id
         LEFT JOIN procurement.grn g ON g.tenant_id = gl.tenant_id AND g.id = gl.grn_id WHERE bl.id = $1 AND bl.bill_id = $2 FOR UPDATE OF bl`,
      [l.billLineId, input.billId],
    );
    const x = bl.rows[0];
    if (!x) throw fieldError(`${f}.billLineId`, 'is not a line of this bill');
    const open = sub(dec(x.qty), dec(x.returned));
    if (dec(l.qty) > open)
      throw new DomainError('RETURN_EXCEEDS_BILLED', `${f}: only ${toFixed(open > 0n ? open : 0n, 6)} can still be returned from this bill line`, {
        errors: [{ field: `${f}.qty`, message: `at most ${toFixed(open > 0n ? open : 0n, 6)}` }],
      });
    const warehouseId = l.warehouseId ?? x.warehouse_id;
    if (!warehouseId) throw fieldError(`${f}.warehouseId`, 'is required');
    await assertWarehousesUsable(tx, [warehouseId], { sellable: false, branchId: bill.branch_id });
    const lineId = uuidv7();
    // outward stock at the cost the batch carries (UC-103 "at original cost"); a shortage of that batch refuses the whole return
    const out = await postMovement(tx, {
      warehouseId,
      skuId: x.sku_id,
      batchId: x.batch_id ?? ZERO_UUID,
      qty: l.qty,
      type: 'PURCHASE_RETURN_OUT',
      direction: 'OUT',
      sourceType: 'procurement.return',
      sourceId: id,
      sourceLineId: lineId,
      businessDate: input.returnDate,
    });
    const taxable = lineTaxable(l.qty, x.net_unit_cost);
    rows.push({
      lineId,
      billLineId: l.billLineId,
      skuId: x.sku_id,
      warehouseId,
      batchId: x.batch_id ?? ZERO_UUID,
      qty: l.qty,
      rate: x.rate,
      netUnit: x.net_unit_cost,
      taxable,
      tax: taxOn(taxable, x.tax_pct),
      cost: out.unitCost,
      costValue: toFixed(mul(dec(l.qty), dec(out.unitCost)), 4),
    });
  }
  let taxable = 0n,
    tax = 0n,
    stock = 0n;
  for (const r of rows) {
    taxable = add(taxable, dec(r.taxable));
    tax = add(tax, dec(r.tax));
    stock = add(stock, dec(r.costValue));
  }
  const total = add(taxable, tax);
  const number = await allocateNumber(tx, { branchId: bill.branch_id, docType: 'DEBIT_NOTE', fy: period.fyLabel });
  await tx.query(
    `INSERT INTO procurement.purchase_return (tenant_id, id, number, supplier_id, bill_id, branch_id, return_date, reason, note, taxable, tax_total, total, stock_value, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7, $8, $9::numeric, $10::numeric, $11::numeric, $12::numeric, $13)`,
    [
      id,
      number,
      bill.supplier_id,
      input.billId,
      bill.branch_id,
      input.returnDate,
      input.reason,
      input.note,
      toFixed(taxable, 4),
      toFixed(tax, 4),
      toFixed(total, 4),
      toFixed(stock, 4),
      tx.ctx.actorId,
    ],
  );
  for (const r of rows)
    await tx.query(
      `INSERT INTO procurement.purchase_return_line (tenant_id, id, return_id, bill_line_id, sku_id, warehouse_id, batch_id, qty, rate, net_unit_cost, taxable, tax_amount, stock_cost)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11::numeric, $12::numeric)`,
      [r.lineId, id, r.billLineId, r.skuId, r.warehouseId, r.batchId, r.qty, r.rate, r.netUnit, r.taxable, r.tax, r.cost],
    );
  const diff = sub(taxable, stock); // billed value above the cost the stock left at: price variance in our favour
  await postJournal(tx, {
    journalDate: input.returnDate,
    sourceType: 'procurement.return',
    sourceId: id,
    purpose: 'RETURN',
    lines: [
      { accountCode: '2010', debit: toFixed(total, 4), branchId: bill.branch_id, partyType: 'SUPPLIER', partyId: bill.supplier_id },
      ...(stock > 0n ? [{ accountCode: '1200', credit: toFixed(stock, 4), branchId: bill.branch_id }] : []),
      ...(tax > 0n ? [{ accountCode: '1300', credit: toFixed(tax, 4), branchId: bill.branch_id }] : []),
      ...(diff > 0n
        ? [{ accountCode: '5040', credit: toFixed(diff, 4), branchId: bill.branch_id }]
        : diff < 0n
          ? [{ accountCode: '5040', debit: toFixed(-diff, 4), branchId: bill.branch_id }]
          : []),
    ],
  });
  await audit(tx, 'procurement.return.create', 'procurement.purchase_return', id, {
    number,
    billId: input.billId,
    total: toFixed(total, 4),
    reason: input.reason,
  });
  await emit(tx, 'PurchaseReturn', id, 'PurchaseReturned', {
    returnId: id,
    number,
    billId: input.billId,
    supplierId: bill.supplier_id,
    total: toFixed(total, 4),
  });
  await emit(tx, 'PurchaseReturn', id, 'DebitNoteIssued', { returnId: id, number, supplierId: bill.supplier_id, total: toFixed(total, 4) });
  return getReturn(tx, id, scope);
}
