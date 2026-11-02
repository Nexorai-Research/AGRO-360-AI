import { DomainError, UUID_RE, add, dec, idempotent, mul, requestHash, toFixed, uuidv7, withTenant, writeAudit, writeOutbox } from '#kernel';
import type { Pool, RequestContext, Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen, assertWarehousesUsable, requireEnabledPaymentMode, salesDocumentType } from '#org';
import { issueForSale } from '#inventory';
import type { Allocation } from '#inventory';
import { postJournal } from '#finance';

export type TenderMode = 'CASH' | 'UPI_MANUAL' | 'CARD_SLIP';
export interface FinalizeInvoiceCommand {
  idempotencyKey: string;
  branchId: string;
  invoiceDate: string; // YYYY-MM-DD business date in the branch time zone
  tenderMode: TenderMode;
  lines: { skuId: string; warehouseId: string; qty: string; unitPrice: string }[];
}
export interface FinalizeInvoiceResult {
  invoiceId: string;
  number: string;
  subtotal: string;
  taxTotal: string;
  total: string;
  costOfSales: string;
  lineCount: number;
}

/** Which M03 payment mode a tender is posted through. The ledger comes from the franchise's configuration (UC-044), never from a hardcoded account. */
const TENDER_MODE: Record<TenderMode, string> = { CASH: 'CASH', UPI_MANUAL: 'UPI', CARD_SLIP: 'CARD' };

function validate(cmd: FinalizeInvoiceCommand): void {
  if (!cmd.idempotencyKey) throw new DomainError('VALIDATION_FAILED', 'idempotencyKey is required');
  if (!UUID_RE.test(cmd.branchId)) throw new DomainError('VALIDATION_FAILED', 'branchId must be a uuid');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cmd.invoiceDate)) throw new DomainError('VALIDATION_FAILED', 'invoiceDate must be YYYY-MM-DD');
  if (!(cmd.tenderMode in TENDER_MODE))
    throw new DomainError('NOT_SUPPORTED', `tender ${String(cmd.tenderMode)} is not available in R0 (credit sales arrive with the credit module)`);
  if (!cmd.lines?.length) throw new DomainError('VALIDATION_FAILED', 'at least one line is required');
  for (const [i, l] of cmd.lines.entries()) {
    if (!UUID_RE.test(l.skuId) || !UUID_RE.test(l.warehouseId)) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: skuId/warehouseId must be uuids`);
    if (dec(l.qty) <= 0n) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: qty must be > 0`);
    if (dec(l.unitPrice) < 0n) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: unitPrice must be >= 0`);
  }
}

/**
 * The R0 golden path (SAD §8.2): one atomic, idempotent transaction that
 *   allocates the number -> issues stock (FEFO) -> writes the invoice -> posts sale & cost-of-sale journals -> audit + outbox.
 * Lock order is fixed (series -> stock rows sorted -> ledger) so concurrent sales cannot deadlock.
 * Tax is a stub (0) until the tax engine (D3102) is implemented; credit tender arrives with M09.
 */
export async function finalizeInvoice(
  pool: Pool,
  ctx: RequestContext,
  cmd: FinalizeInvoiceCommand,
): Promise<{ replayed: boolean; result: FinalizeInvoiceResult }> {
  validate(cmd);
  const { idempotencyKey, ...body } = cmd;
  return withTenant(pool, ctx, (tx) => idempotent<FinalizeInvoiceResult>(tx, 'sales.invoice.finalize', idempotencyKey, requestHash(body), () => run(tx, cmd)));
}

async function run(tx: Tx, cmd: FinalizeInvoiceCommand): Promise<FinalizeInvoiceResult> {
  const invoiceId = uuidv7();
  // M03 rules, checked before anything is consumed: the branch is active, the date falls in an OPEN period of a configured financial year (which also decides the
  // numbering year), every warehouse is an active sellable warehouse of this branch, the tender is an enabled payment mode, and a composition dealer issues a bill of supply.
  await assertBranchActive(tx, cmd.branchId);
  const period = await assertPostingDateOpen(tx, cmd.invoiceDate);
  await assertWarehousesUsable(
    tx,
    cmd.lines.map((l) => l.warehouseId),
    { sellable: true, branchId: cmd.branchId },
  );
  const mode = await requireEnabledPaymentMode(tx, TENDER_MODE[cmd.tenderMode]);
  const docType = await salesDocumentType(tx);
  const number = await allocateNumber(tx, { branchId: cmd.branchId, docType, fy: period.fyLabel });

  const requested = cmd.lines.map((l) => ({ ...l, lineId: uuidv7() }));
  const allocations: Allocation[] = await issueForSale(tx, {
    lines: requested.map((l) => ({ lineId: l.lineId, warehouseId: l.warehouseId, skuId: l.skuId, qty: l.qty })),
    sourceType: 'sales.invoice',
    sourceId: invoiceId,
    asOf: cmd.invoiceDate,
  });

  const priceByLine = new Map(requested.map((l) => [l.lineId, l.unitPrice]));
  let subtotal = 0n,
    cost = 0n;
  const rows = allocations.map((a, i) => {
    const unitPrice = priceByLine.get(a.lineId) ?? '0';
    const lineTotal = dec(toFixed(mul(dec(a.qty), dec(unitPrice)), 4));
    subtotal = add(subtotal, lineTotal);
    cost = add(cost, dec(toFixed(mul(dec(a.qty), dec(a.unitCost)), 4)));
    return { a, lineNo: i + 1, unitPrice, lineTotal };
  });
  const taxTotal = 0n;
  const total = add(subtotal, taxTotal);

  await tx.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, invoice_date, subtotal, tax_total, total, tender_mode, idempotency_key, finalized_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $11, $4::date, $5::numeric, $6::numeric, $7::numeric, $8, $9, $10)`,
    [
      invoiceId,
      cmd.branchId,
      number,
      cmd.invoiceDate,
      toFixed(subtotal, 4),
      toFixed(taxTotal, 4),
      toFixed(total, 4),
      cmd.tenderMode,
      cmd.idempotencyKey,
      tx.ctx.actorId,
      docType,
    ],
  );
  for (const r of rows) {
    await tx.query(
      `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, batch_id, qty_base, unit_price, unit_cost, line_total)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10::numeric)`,
      [r.a.allocationId, invoiceId, r.lineNo, r.a.skuId, r.a.warehouseId, r.a.batchId, r.a.qty, r.unitPrice, r.a.unitCost, toFixed(r.lineTotal, 4)],
    );
  }

  await postJournal(tx, {
    journalDate: cmd.invoiceDate,
    sourceType: 'sales.invoice',
    sourceId: invoiceId,
    purpose: 'SALE',
    lines: [
      { accountId: mode.ledgerAccountId, debit: toFixed(total, 4), branchId: cmd.branchId },
      { accountCode: '4010', credit: toFixed(subtotal, 4), branchId: cmd.branchId },
    ],
  });
  if (cost > 0n) {
    await postJournal(tx, {
      journalDate: cmd.invoiceDate,
      sourceType: 'sales.invoice',
      sourceId: invoiceId,
      purpose: 'COGS',
      lines: [
        { accountCode: '5010', debit: toFixed(cost, 4), branchId: cmd.branchId },
        { accountCode: '1200', credit: toFixed(cost, 4), branchId: cmd.branchId },
      ],
    });
  }

  const result: FinalizeInvoiceResult = {
    invoiceId,
    number,
    subtotal: toFixed(subtotal, 4),
    taxTotal: toFixed(taxTotal, 4),
    total: toFixed(total, 4),
    costOfSales: toFixed(cost, 4),
    lineCount: rows.length,
  };
  await writeAudit(tx, { action: 'sales.invoice.finalize', targetType: 'sales.invoice', targetId: invoiceId, detail: { number, total: result.total } });
  await writeOutbox(tx, {
    aggregateType: 'Invoice',
    aggregateId: invoiceId,
    eventType: 'InvoiceCommitted',
    payload: { invoiceId, number, docType, branchId: cmd.branchId, total: result.total, tenderMode: cmd.tenderMode },
  });
  return result;
}
