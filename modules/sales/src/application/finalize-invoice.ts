import { DomainError, UUID_RE, add, dec, idempotent, mul, requestHash, toFixed, uuidv7, withTenant, writeAudit, writeOutbox } from '#kernel';
import type { Pool, RequestContext, Tx } from '#kernel';
import { assertSkusSellable, mrpCeiling, priceFor, toBaseQuantity } from '#catalogue';
import {
  allocateNumber,
  assertLicenceAllowsSale,
  assertBranchActive,
  assertPostingDateOpen,
  assertWarehousesUsable,
  requireEnabledPaymentMode,
  salesDocumentType,
} from '#org';
import { issueForSale } from '#inventory';
import type { Allocation } from '#inventory';
import { postJournal } from '#finance';

export type TenderMode = 'CASH' | 'UPI_MANUAL' | 'CARD_SLIP';
export interface FinalizeInvoiceCommand {
  idempotencyKey: string;
  branchId: string;
  invoiceDate: string; // YYYY-MM-DD business date in the branch time zone
  tenderMode: TenderMode;
  /** Customer (M08) and its category, used only to pick a price list when a line has no typed price. */
  customerId?: string;
  customerCategoryId?: string;
  /** Farmer identity reference, required when any product has requiresFarmerId (UC-063/064). */
  farmerRef?: string;
  /**
   * `uomId`: the unit `qty` is entered in (default: the product's base unit); stock always moves in base units. `unitPrice`: per BASE unit (the unit prices are kept in); when absent the price is
   * resolved from the product's price lists and default price (UC-057).
   */
  lines: { skuId: string; warehouseId: string; qty: string; unitPrice?: string; uomId?: string }[];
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
    if (l.unitPrice !== undefined && dec(l.unitPrice) < 0n) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: unitPrice must be >= 0`);
    if (l.uomId !== undefined && !UUID_RE.test(l.uomId)) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: uomId must be a uuid`);
  }
  if (cmd.farmerRef !== undefined && (typeof cmd.farmerRef !== 'string' || cmd.farmerRef.trim().length > 100))
    throw new DomainError('VALIDATION_FAILED', 'farmerRef must be text of at most 100 characters');
  for (const k of ['customerId', 'customerCategoryId'] as const)
    if (cmd[k] !== undefined && !UUID_RE.test(cmd[k]!)) throw new DomainError('VALIDATION_FAILED', `${k} must be a uuid`);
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
  // M04: every product must be active, sellable, not blocked or banned; regulated products need a valid licence of their category at this branch (UC-037/063).
  const rules = await assertSkusSellable(
    tx,
    cmd.lines.map((l) => l.skuId),
  );
  for (const type of new Set([...rules.values()].map((r) => r.regulatedType).filter((t) => t !== 'NONE')))
    await assertLicenceAllowsSale(tx, { branchId: cmd.branchId, categoryCode: type, onDate: cmd.invoiceDate });
  if ([...rules.values()].some((r) => r.requiresFarmerId) && !cmd.farmerRef?.trim()) {
    const codes = [...rules.values()].filter((r) => r.requiresFarmerId).map((r) => r.code);
    throw new DomainError('VALIDATION_FAILED', `farmerRef: the farmer's identity reference is required for ${codes.join(', ')}`, {
      errors: [{ field: 'farmerRef', message: `required for ${codes.join(', ')}` }],
    });
  }
  // M04 units and prices: quantity entered in any defined unit is converted to the base unit stock lives in (UC-051); a line without a price takes the resolved one
  // (customer list > category list > default, UC-057) and remembers which list produced it; a typed price may not exceed the MRP of an MRP-controlled product.
  const priced = new Map<string, { unitPrice: string; list: { id: string; code: string; revision: number } | null }>();
  const resolvedLines: ((typeof cmd.lines)[number] & { lineId: string })[] = [];
  for (const [i, l] of cmd.lines.entries()) {
    const lineId = uuidv7();
    const qty = l.uomId ? (await toBaseQuantity(tx, { skuId: l.skuId, uomId: l.uomId, qty: l.qty })).baseQty : l.qty;
    let unitPrice: string;
    let list: { id: string; code: string; revision: number } | null = null;
    if (l.unitPrice === undefined) {
      const p = await priceFor(tx, {
        skuId: l.skuId,
        onDate: cmd.invoiceDate,
        ...(cmd.customerId ? { customerId: cmd.customerId } : {}),
        ...(cmd.customerCategoryId ? { customerCategoryId: cmd.customerCategoryId } : {}),
      });
      unitPrice = p.price;
      if (p.priceListId) list = { id: p.priceListId, code: p.priceListCode!, revision: p.priceListRevision! };
    } else {
      unitPrice = l.unitPrice;
      const ceiling = await mrpCeiling(tx, l.skuId, cmd.invoiceDate);
      if (ceiling !== null && dec(l.unitPrice) > dec(ceiling))
        throw new DomainError('PRICE_ABOVE_MRP', `line ${i + 1}: the price is above the MRP ${ceiling} of an MRP-controlled product`, {
          errors: [{ field: `lines[${i}].unitPrice`, message: `above the MRP ${ceiling}` }],
        });
    }
    priced.set(lineId, { unitPrice, list });
    resolvedLines.push({ ...l, qty, lineId });
  }
  const mode = await requireEnabledPaymentMode(tx, TENDER_MODE[cmd.tenderMode]);
  const docType = await salesDocumentType(tx);
  const number = await allocateNumber(tx, { branchId: cmd.branchId, docType, fy: period.fyLabel });

  const requested = resolvedLines;
  const allocations: Allocation[] = await issueForSale(tx, {
    lines: requested.map((l) => ({ lineId: l.lineId, warehouseId: l.warehouseId, skuId: l.skuId, qty: l.qty })),
    sourceType: 'sales.invoice',
    sourceId: invoiceId,
    asOf: cmd.invoiceDate,
  });

  let subtotal = 0n,
    cost = 0n;
  const rows = allocations.map((a, i) => {
    const unitPrice = priced.get(a.lineId)?.unitPrice ?? '0';
    const list = priced.get(a.lineId)?.list ?? null;
    const lineTotal = dec(toFixed(mul(dec(a.qty), dec(unitPrice)), 4));
    subtotal = add(subtotal, lineTotal);
    cost = add(cost, dec(toFixed(mul(dec(a.qty), dec(a.unitCost)), 4)));
    return { a, lineNo: i + 1, unitPrice, lineTotal, list };
  });
  const taxTotal = 0n;
  const total = add(subtotal, taxTotal);

  await tx.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, invoice_date, subtotal, tax_total, total, tender_mode, idempotency_key, finalized_by, farmer_ref)
     VALUES (shared.current_tenant(), $1, $2, $3, $11, $4::date, $5::numeric, $6::numeric, $7::numeric, $8, $9, $10, $12)`,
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
      cmd.farmerRef?.trim() || null,
    ],
  );
  for (const r of rows) {
    await tx.query(
      `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, batch_id, qty_base, unit_price, unit_cost, line_total, price_list_id, price_list_code, price_list_revision)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11, $12, $13)`,
      [
        r.a.allocationId,
        invoiceId,
        r.lineNo,
        r.a.skuId,
        r.a.warehouseId,
        r.a.batchId,
        r.a.qty,
        r.unitPrice,
        r.a.unitCost,
        toFixed(r.lineTotal, 4),
        r.list?.id ?? null,
        r.list?.code ?? null,
        r.list?.revision ?? null,
      ],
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
