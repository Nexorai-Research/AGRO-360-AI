import { DomainError, UUID_RE, add, dec, idempotent, mul, requestHash, sub, toFixed, uuidv7, withTenant, writeAudit, writeOutbox } from '#kernel';
import type { Pool, RequestContext, Tx } from '#kernel';
import { mrpCeiling, priceFor, toBaseQuantity, assertBaseQuantityFits, expandBundle } from '#catalogue';
import {
  allocateNumber,
  assertBranchActive,
  assertPostingDateOpen,
  assertWarehousesUsable,
  getBranch,
  getCompanyProfile,
  getSetting,
  getTaxSetting,
  requireEnabledPaymentMode,
} from '#org';
import { issueForSale } from '#inventory';
import type { Allocation } from '#inventory';
import { postJournal } from '#finance';
import type { PostingLine } from '#finance';
import { accruePurchasePoints, getCustomer, redeemPoints } from '#customer';
import type { CustomerView } from '#customer';
import { checkCredit, dueDateOn, registerReceivable } from '#credit';
import { assertSaleCompliance, assertSeedLotValid, computeTaxDocument, isValidGstin, placeOfSupply, taxForSkus } from '#compliance';
import type { TaxLineInput } from '#compliance';
import { NO_LIMITS, NO_SALES_ACCESS, allocateBillDiscount, slice, withinPct } from '../domain/sales.ts';
import type { SalesAccess, SalesDeps } from '../domain/sales.ts';

export type TenderMode = 'CASH' | 'UPI_MANUAL' | 'CARD_SLIP';
export interface TenderInput {
  /** An M03 payment mode code: CASH, UPI, CARD, CHEQUE, BANK_TRANSFER, WALLET. */
  mode: string;
  /** For CASH, the cash handed over (it may exceed what is due: the rest is change). For every other mode, exactly the amount applied. */
  amount: string;
  reference?: string;
}
export interface LineInput {
  skuId: string;
  warehouseId: string;
  qty: string;
  unitPrice?: string;
  uomId?: string;
  /** Line discount as a percent or as an amount in the price basis (UC-114); not both. */
  discountPct?: string;
  discountAmount?: string;
  overrideNote?: string;
  /** UC-069: sell from this batch (with FEFO enforced, a later batch needs a reason and the override right). */
  batchId?: string;
  fefoOverrideReason?: string;
  /** Set by the bundle expansion (UC-290), never by a caller: the bundle this component line was sold as. */
  bundleSkuId?: string;
  /** UC-129 capture for crop-protection products. */
  crop?: string;
  targetPest?: string;
  dose?: string;
}
export interface FinalizeInvoiceCommand {
  idempotencyKey: string;
  branchId: string;
  invoiceDate: string; // YYYY-MM-DD business date in the branch time zone
  /** Legacy single tender for the whole bill. Use `tenders` for split payment (UC-116). */
  tenderMode?: TenderMode;
  tenders?: TenderInput[];
  /** Registered customer (M08). Without one the sale is a walk-in sale, paid in full. */
  customerId?: string;
  customerCategoryId?: string;
  farmerRef?: string;
  billDiscountPct?: string;
  billDiscountAmount?: string;
  /** Wholesale / dealer sale (UC-136): needs a customer with a GSTIN. */
  wholesale?: boolean;
  vehicleNo?: string;
  transporter?: string;
  creditOverrideReason?: string;
  /** UC-117: the second, explicit confirmation a permitted user gives to sell on credit to a customer with overdue dues */
  confirmOverdue?: boolean;
  /** UC-135: loyalty points the customer pays with (whole points; needs a registered customer and the franchise setting sales.loyalty_redeem_enabled) */
  redeemPoints?: number;
  /** Sell against stock held for this customer (M05 reservation): the hold is given back inside this transaction, so this bill can take it; it must be active, unexpired and for a product and warehouse on the bill. */
  reservationId?: string;
  licenceOverrideReason?: string;
  sourceType?: string;
  sourceId?: string;
  lines: LineInput[];
}
export interface FinalizeInvoiceResult {
  invoiceId: string;
  number: string;
  docType: string;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  roundOff: string;
  total: string;
  creditAmount: string;
  changeDue: string;
  dueDate: string | null;
  costOfSales: string;
  lineCount: number;
}

const TENDER_MODE: Record<TenderMode, string> = { CASH: 'CASH', UPI_MANUAL: 'UPI', CARD_SLIP: 'CARD' };
const LEGACY: Record<string, TenderMode> = { CASH: 'CASH', UPI: 'UPI_MANUAL', CARD: 'CARD_SLIP' };
const money = (v: bigint): string => toFixed(v, 2);
const bad = (field: string, message: string, code = 'VALIDATION_FAILED'): DomainError =>
  new DomainError(code, `${field}: ${message}`, { errors: [{ field, message }] });

function validate(cmd: FinalizeInvoiceCommand): void {
  if (!cmd.idempotencyKey) throw new DomainError('VALIDATION_FAILED', 'idempotencyKey is required');
  if (!UUID_RE.test(cmd.branchId)) throw new DomainError('VALIDATION_FAILED', 'branchId must be a uuid');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cmd.invoiceDate)) throw new DomainError('VALIDATION_FAILED', 'invoiceDate must be YYYY-MM-DD');
  if (cmd.invoiceDate > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10))
    throw new DomainError('VALIDATION_FAILED', 'invoiceDate cannot be in the future');
  if (cmd.tenderMode !== undefined && !(cmd.tenderMode in TENDER_MODE))
    throw new DomainError(
      'NOT_SUPPORTED',
      `tender ${String(cmd.tenderMode)} is not available; use "tenders" with a payment mode, and leave the rest to credit`,
    );
  if (cmd.tenderMode !== undefined && cmd.tenders !== undefined) throw bad('tenders', 'send either tenderMode or tenders, not both');
  if (!cmd.lines?.length) throw new DomainError('VALIDATION_FAILED', 'at least one line is required');
  for (const [i, l] of cmd.lines.entries()) {
    if (!UUID_RE.test(l.skuId) || !UUID_RE.test(l.warehouseId)) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: skuId/warehouseId must be uuids`);
    if (dec(l.qty) <= 0n) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: qty must be > 0`);
    if (l.unitPrice !== undefined && dec(l.unitPrice) < 0n) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: unitPrice must be >= 0`);
    if (l.uomId !== undefined && !UUID_RE.test(l.uomId)) throw new DomainError('VALIDATION_FAILED', `line ${i + 1}: uomId must be a uuid`);
    if (l.discountPct !== undefined && l.discountAmount !== undefined) throw bad(`lines[${i}].discountPct`, 'send a percent or an amount, not both');
    if (l.discountPct !== undefined && (dec(l.discountPct) < 0n || dec(l.discountPct) > dec('100')))
      throw bad(`lines[${i}].discountPct`, 'must be from 0 to 100');
    if (l.discountAmount !== undefined && dec(l.discountAmount) < 0n) throw bad(`lines[${i}].discountAmount`, 'must be >= 0');
  }
  if (cmd.billDiscountPct !== undefined && cmd.billDiscountAmount !== undefined) throw bad('billDiscountPct', 'send a percent or an amount, not both');
  if (cmd.billDiscountPct !== undefined && (dec(cmd.billDiscountPct) < 0n || dec(cmd.billDiscountPct) > dec('100')))
    throw bad('billDiscountPct', 'must be from 0 to 100');
  for (const [i, t] of (cmd.tenders ?? []).entries()) {
    if (!t.mode || dec(t.amount) <= 0n) throw bad(`tenders[${i}].amount`, 'must be greater than 0');
  }
  if (cmd.redeemPoints !== undefined && (!Number.isInteger(cmd.redeemPoints) || cmd.redeemPoints < 1 || cmd.redeemPoints > 1_000_000_000))
    throw bad('redeemPoints', 'must be a whole number of points, at least 1');
  if (cmd.farmerRef !== undefined && (typeof cmd.farmerRef !== 'string' || cmd.farmerRef.trim().length > 100))
    throw new DomainError('VALIDATION_FAILED', 'farmerRef must be text of at most 100 characters');
  for (const k of ['customerId', 'customerCategoryId', 'reservationId'] as const)
    if (cmd[k] !== undefined && !UUID_RE.test(cmd[k]!)) throw new DomainError('VALIDATION_FAILED', `${k} must be a uuid`);
}

// ---- the priced and taxed draft: what the preview shows and what finalising then posts ---------------------------------------------------------------------------
interface DraftLine {
  req: LineInput;
  lineId: string;
  qty: string; // base unit
  unitPrice: string;
  list: { id: string; code: string; revision: number } | null;
  mrp: string | null;
  overridden: boolean;
  tax: ReturnType<typeof computeTaxDocument>['lines'][number];
  hsnCode: string | null;
  taxCode: string;
  taxKind: string;
  ratePct: string;
  discountPct: string | null;
}
interface Draft {
  customer: CustomerView | null;
  docType: 'TAX_INVOICE' | 'BILL_OF_SUPPLY';
  intraState: boolean;
  placeOfSupply: string;
  pricesIncludeTax: boolean;
  lines: DraftLine[];
  doc: ReturnType<typeof computeTaxDocument>;
}

/**
 * UC-290: a bundle line is sold as its components. The bundle's own price (what priceFor gives for the bundle) is shared over the components by their own list prices, so the bundle total is kept
 * (rounded to 4 decimals per unit); each component takes its own tax and stock. A bundle line takes no typed price, unit, batch or amount discount (a percent discount applies to every component).
 */
async function expandBundleLines(tx: Tx, cmd: FinalizeInvoiceCommand, categoryId: string | undefined): Promise<LineInput[]> {
  const out: LineInput[] = [];
  for (const [i, l] of cmd.lines.entries()) {
    const parts = await expandBundle(tx, l.skuId, l.qty);
    if (!parts[0]!.fromBundle) {
      out.push(l);
      continue;
    }
    const f = `lines[${i}]`;
    if (l.unitPrice !== undefined) throw bad(`${f}.unitPrice`, 'a bundle is sold at its list price; the price cannot be typed', 'VALIDATION_FAILED');
    if (l.uomId) throw bad(`${f}.uomId`, 'a bundle is sold in its own unit', 'VALIDATION_FAILED');
    if (l.discountAmount !== undefined) throw bad(`${f}.discountAmount`, 'a bundle takes a percent discount, not an amount', 'VALIDATION_FAILED');
    if (l.batchId) throw bad(`${f}.batchId`, 'a bundle has no batch; its components are picked by FEFO', 'VALIDATION_FAILED');
    const priceOf = (skuId: string, qty: string) =>
      priceFor(tx, {
        skuId,
        onDate: cmd.invoiceDate,
        branchId: cmd.branchId,
        ...(cmd.customerId ? { customerId: cmd.customerId } : {}),
        ...(categoryId ? { customerCategoryId: categoryId } : {}),
        qty,
      }).then((r) => r.price);
    const bundlePrice = await priceOf(l.skuId, l.qty);
    const weights: string[] = [];
    for (const p of parts) {
      try {
        weights.push(await priceOf(p.skuId, p.qty));
      } catch (e) {
        if (!(e instanceof DomainError && e.code === 'PRICE_NOT_FOUND')) throw e;
        weights.push('');
      }
    }
    const equal = weights.some((w) => w === ''); // a component without a price: share by quantity
    const w = weights.map((x) => (equal ? '1' : x));
    for (const [k, p] of parts.entries()) {
      const one = await tx.query<{ price: string }>(
        `SELECT round($1::numeric * $2::numeric / (SELECT sum(q / $5::numeric * w) FROM unnest($3::numeric[], $4::numeric[]) AS t(q, w)), 4)::text AS price`,
        [bundlePrice, w[k], parts.map((x) => x.qty), w, l.qty],
      );
      out.push({
        skuId: p.skuId,
        warehouseId: l.warehouseId,
        qty: p.qty,
        unitPrice: one.rows[0]!.price,
        ...(l.discountPct !== undefined ? { discountPct: l.discountPct } : {}),
        bundleSkuId: l.skuId,
      });
    }
  }
  return out;
}

async function buildDraft(tx: Tx, cmd0: FinalizeInvoiceCommand, access: SalesAccess, deps: SalesDeps): Promise<Draft> {
  const cmd: FinalizeInvoiceCommand = { ...cmd0, lines: await expandBundleLines(tx, cmd0, cmd0.customerCategoryId) };
  const customer = cmd.customerId ? await getCustomer(tx, cmd.customerId) : null;
  if (customer && customer.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', 'the customer is inactive');
  const categoryId = cmd.customerCategoryId ?? customer?.categoryId ?? undefined;
  const taxes = await taxForSkus(
    tx,
    cmd.lines.map((l) => l.skuId),
    cmd.invoiceDate,
  );
  const setting = await getTaxSetting(tx);
  const pricesIncludeTax = await getSetting<boolean>(tx, 'sales.price_includes_tax');
  const roundToRupee = await getSetting<boolean>(tx, 'sales.round_to_rupee');

  // wholesale (UC-136): a registered buyer with a valid GSTIN; a buyer without one is treated as a consumer (UC-118)
  if (cmd.wholesale) {
    if (!access.wholesale) throw new DomainError('FORBIDDEN', 'wholesale sales need the sales.wholesale permission');
    if (!customer?.gstin || !isValidGstin(customer.gstin))
      throw new DomainError('B2B_GSTIN_REQUIRED', 'a wholesale invoice needs a customer with a valid GSTIN');
  }
  const branch = await getBranch(tx, cmd.branchId);
  let branchState: string | null = branch.stateCode;
  if (!branchState) {
    try {
      branchState = (await getCompanyProfile(tx)).stateCode;
    } catch (e) {
      if (!(e instanceof DomainError && e.code === 'NOT_FOUND')) throw e; // no profile yet: only matters when a taxed line needs the state (checked below)
    }
  }
  const buyerGstin = customer?.gstin && isValidGstin(customer.gstin) ? customer.gstin : null;

  const lines: DraftLine[] = [];
  const inputs: TaxLineInput[] = [];
  let needsState = false;
  let lockedAny = false;
  for (const [i, l] of cmd.lines.entries()) {
    if (!l.uomId) await assertBaseQuantityFits(tx, { skuId: l.skuId, qty: l.qty, field: `lines[${i}].qty` }); // 2.5 of a 0-decimal unit is refused in the preview, not only at finalize
    const qty = l.uomId ? (await toBaseQuantity(tx, { skuId: l.skuId, uomId: l.uomId, qty: l.qty })).baseQty : l.qty;
    let unitPrice: string;
    let list: DraftLine['list'] = null;
    let mrp: string | null = null;
    let overridden = false;
    let resolved: Awaited<ReturnType<typeof priceFor>> | null = null;
    try {
      resolved = await priceFor(tx, {
        skuId: l.skuId,
        onDate: cmd.invoiceDate,
        branchId: cmd.branchId,
        ...(cmd.customerId ? { customerId: cmd.customerId } : {}),
        ...(categoryId ? { customerCategoryId: categoryId } : {}),
        qty,
      });
    } catch (e) {
      if (!(e instanceof DomainError && e.code === 'PRICE_NOT_FOUND') || l.unitPrice === undefined) throw e;
    }
    if (resolved) mrp = resolved.mrp;
    if (resolved?.locked && l.unitPrice !== undefined && dec(l.unitPrice) !== dec(resolved.price))
      throw new DomainError('PRICE_LOCKED', `line ${i + 1}: a subsidized product is sold at its fixed MRP ${resolved.price}; the price cannot be changed`, {
        line: i + 1,
        price: resolved.price,
      });
    if (resolved?.locked) lockedAny = true;
    if (resolved?.locked && (l.discountPct !== undefined || l.discountAmount !== undefined))
      throw new DomainError('PRICE_LOCKED', `line ${i + 1}: a subsidized product takes no discount`, { line: i + 1 });
    if (l.unitPrice === undefined) {
      unitPrice = resolved!.price;
      if (resolved!.priceListId) list = { id: resolved!.priceListId, code: resolved!.priceListCode!, revision: resolved!.priceListRevision! };
    } else {
      unitPrice = l.unitPrice;
      const ceiling = await mrpCeiling(tx, l.skuId, cmd.invoiceDate);
      if (ceiling !== null && dec(l.unitPrice) > dec(ceiling))
        throw new DomainError('PRICE_ABOVE_MRP', `line ${i + 1}: the price is above the MRP ${ceiling} of an MRP-controlled product`, {
          errors: [{ field: `lines[${i}].unitPrice`, message: `above the MRP ${ceiling}` }],
        });
      // UC-133: a typed price that differs from the resolved one is an override: it needs the right, and a cut beyond the role limit needs the unlimited right
      if (resolved && !l.bundleSkuId && dec(l.unitPrice) !== dec(resolved.price)) {
        overridden = true;
        if (!access.priceOverride)
          throw new DomainError('PRICE_OVERRIDE_NOT_ALLOWED', `line ${i + 1}: changing the price needs the sales.price.override permission`, {
            line: i + 1,
            price: resolved.price,
          });
        if (dec(l.unitPrice) < dec(resolved.price) && !access.priceOverrideUnlimited) {
          const cut = sub(dec(resolved.price), dec(l.unitPrice));
          const limit = await deps.limit(tx, tx.ctx.actorId, 'price_override_pct');
          if (!withinPct(toFixed(cut, 9), resolved.price, limit))
            throw new DomainError('PRICE_OVERRIDE_LIMIT', `line ${i + 1}: the price is cut by more than your limit${limit ? ` of ${limit}%` : ''}`, {
              line: i + 1,
              limit,
            });
        }
      }
    }
    const gross = toFixed(mul(dec(qty), dec(unitPrice)), 2);
    let discount = '0.00';
    let discountPct: string | null = null;
    if (l.discountPct !== undefined) {
      discount = toFixed(mul(dec(gross), mul(dec(l.discountPct), dec('0.01'))), 2);
      discountPct = l.discountPct;
    } else if (l.discountAmount !== undefined) discount = toFixed(dec(l.discountAmount), 2);
    if (dec(discount) > dec(gross)) throw bad(`lines[${i}].discountAmount`, 'is more than the line value', 'DISCOUNT_EXCEEDS_LINE');
    if (dec(discount) > 0n && !access.discountUnlimited) {
      const limit = await deps.limit(tx, tx.ctx.actorId, 'line_discount_pct');
      if (!withinPct(discount, gross, limit))
        throw new DomainError(
          'DISCOUNT_LIMIT_EXCEEDED',
          `line ${i + 1}: the discount is above your limit${limit ? ` of ${limit}%` : ' (none is set for your role)'}`,
          { line: i + 1, limit },
        );
    }
    const t = taxes.get(l.skuId)!;
    if (t.kind === 'GST' && dec(t.ratePct) > 0n) needsState = true;
    lines.push({
      req: l,
      lineId: uuidv7(),
      qty,
      unitPrice,
      list,
      mrp,
      overridden,
      tax: undefined as never,
      hsnCode: t.hsnCode,
      taxCode: t.taxCode,
      taxKind: t.kind,
      ratePct: t.ratePct,
      discountPct,
    });
    inputs.push({ gross, discount, ratePct: t.ratePct, kind: t.kind });
  }
  if (lockedAny && (cmd.billDiscountPct !== undefined || cmd.billDiscountAmount !== undefined))
    throw new DomainError('PRICE_LOCKED', 'a bill that has a subsidized product takes no bill discount');
  // bill discount (UC-114): shared over the lines by value, then it is just more line discount
  if (cmd.billDiscountPct !== undefined || cmd.billDiscountAmount !== undefined) {
    const nets = inputs.map((x) => money(sub(dec(x.gross), dec(x.discount))));
    const netTotal = nets.reduce((a, n) => add(a, dec(n)), 0n);
    const amt =
      cmd.billDiscountAmount !== undefined ? toFixed(dec(cmd.billDiscountAmount), 2) : toFixed(mul(netTotal, mul(dec(cmd.billDiscountPct!), dec('0.01'))), 2);
    if (dec(amt) > netTotal) throw bad('billDiscountAmount', 'is more than the bill', 'DISCOUNT_EXCEEDS_LINE');
    if (dec(amt) > 0n && !access.discountUnlimited) {
      const limit = await deps.limit(tx, tx.ctx.actorId, 'bill_discount_pct');
      if (!withinPct(amt, money(netTotal), limit))
        throw new DomainError('DISCOUNT_LIMIT_EXCEEDED', `the bill discount is above your limit${limit ? ` of ${limit}%` : ' (none is set for your role)'}`, {
          limit,
        });
    }
    allocateBillDiscount(amt, nets).forEach((share, i) => {
      inputs[i]!.discount = money(add(dec(inputs[i]!.discount), dec(share)));
    });
  }
  // a composition dealer cannot charge tax (UC-119)
  if (setting.compositionScheme) for (const x of inputs) x.ratePct = '0';
  if (needsState && !branchState && !setting.compositionScheme)
    throw new DomainError(
      'BRANCH_STATE_MISSING',
      'the branch (or the company profile) has no GST state; set the state under Settings > Company (or Settings > Branches) before selling',
      {
        branchId: cmd.branchId,
      },
    );
  const pos = placeOfSupply({ buyerGstin, branchState: branchState ?? '00' });
  const intraState = !branchState || pos === branchState;
  const doc = computeTaxDocument(inputs, { intraState, pricesIncludeTax, roundToRupee });
  doc.lines.forEach((t, i) => (lines[i]!.tax = t));
  const allNonGst = lines.every((l) => l.taxKind !== 'GST');
  const docType = setting.compositionScheme || allNonGst ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
  return { customer, docType, intraState, placeOfSupply: pos, pricesIncludeTax, lines, doc };
}

/** UC-111 "resolves price, tax and totals live": the same draft the finalize step uses, with no stock, number or posting. Nothing is written. */
export async function previewInTx(
  tx: Tx,
  cmd: Omit<FinalizeInvoiceCommand, 'idempotencyKey'>,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
) {
  validate({ ...cmd, idempotencyKey: 'preview' });
  const d = await buildDraft(tx, { ...cmd, idempotencyKey: 'preview' }, access, deps);
  return {
    docType: d.docType,
    placeOfSupply: d.placeOfSupply,
    intraState: d.intraState,
    pricesIncludeTax: d.pricesIncludeTax,
    lines: d.lines.map((l) => ({
      skuId: l.req.skuId,
      qtyBase: l.qty,
      unitPrice: l.unitPrice,
      mrp: l.mrp,
      priceList: l.list,
      priceOverridden: l.overridden,
      hsnCode: l.hsnCode,
      taxCode: l.taxCode,
      ratePct: l.ratePct,
      ...l.tax,
    })),
    totals: {
      gross: d.doc.gross,
      discount: d.doc.discount,
      taxable: d.doc.taxable,
      cgst: d.doc.cgst,
      sgst: d.doc.sgst,
      igst: d.doc.igst,
      tax: d.doc.tax,
      roundOff: d.doc.roundOff,
      total: d.doc.total,
    },
  };
}
export function previewInvoice(
  pool: Pool,
  ctx: RequestContext,
  cmd: Omit<FinalizeInvoiceCommand, 'idempotencyKey'>,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
) {
  return withTenant(pool, ctx, (tx) => previewInTx(tx, cmd, access, deps));
}

/**
 * The golden path (SAD 8.2): one atomic, idempotent transaction that checks the rules, allocates the number, issues stock (FEFO), writes the invoice, posts the sale and cost-of-sale
 * journals (and the receivable of a credit portion), audit and outbox. Lock order is fixed (customer -> series -> stock rows sorted -> ledger) so concurrent sales cannot deadlock.
 */
export async function finalizeInvoice(
  pool: Pool,
  ctx: RequestContext,
  cmd: FinalizeInvoiceCommand,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
): Promise<{ replayed: boolean; result: FinalizeInvoiceResult }> {
  validate(cmd);
  const { idempotencyKey, ...body } = cmd;
  return withTenant(pool, ctx, (tx) =>
    idempotent<FinalizeInvoiceResult>(tx, 'sales.invoice.finalize', idempotencyKey, requestHash(body), () => run(tx, cmd, access, deps)),
  );
}

/** The same golden path inside a transaction the caller already holds (UC-125: a quotation or order is converted and marked in ONE transaction). Idempotent on the key. */
export function finalizeInvoiceInTx(
  tx: Tx,
  cmd: FinalizeInvoiceCommand,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
): Promise<{ replayed: boolean; result: FinalizeInvoiceResult }> {
  validate(cmd);
  const { idempotencyKey, ...body } = cmd;
  return idempotent<FinalizeInvoiceResult>(tx, 'sales.invoice.finalize', idempotencyKey, requestHash(body), () => run(tx, cmd, access, deps));
}

/** The open shift of the user at the branch (UC-131), if any. */
export async function openShiftOf(tx: Tx, userId: string | null, branchId: string): Promise<string | null> {
  const r = await tx.query<{ id: string }>(
    `SELECT id::text FROM sales.pos_shift WHERE cashier_id = $1 AND branch_id = $2 AND status = 'OPEN' ORDER BY opened_at LIMIT 1`,
    [userId, branchId],
  );
  return r.rows[0]?.id ?? null;
}

async function run(tx: Tx, cmd: FinalizeInvoiceCommand, access: SalesAccess, deps: SalesDeps): Promise<FinalizeInvoiceResult> {
  const invoiceId = uuidv7();
  // M03 rules, checked before anything is consumed: branch active, an OPEN period of a configured financial year, sellable warehouses of this branch.
  await assertBranchActive(tx, cmd.branchId);
  const period = await assertPostingDateOpen(tx, cmd.invoiceDate);
  await assertWarehousesUsable(
    tx,
    cmd.lines.map((l) => l.warehouseId),
    { sellable: true, branchId: cmd.branchId },
  );
  // UC-132: a closed business day takes no more invoices without the right
  const closed = await tx.query(`SELECT 1 FROM sales.day_end WHERE branch_id = $1 AND business_date = $2::date`, [cmd.branchId, cmd.invoiceDate]);
  if (closed.rowCount && !access.backdateClosedDay) throw new DomainError('DAY_CLOSED', `the business day ${cmd.invoiceDate} is closed for this branch`);
  // UC-131: shift control
  const shiftControl = (await tx.query<{ shift_control: boolean }>(`SELECT shift_control FROM sales.setting`)).rows[0]?.shift_control ?? false;
  const shiftId = await openShiftOf(tx, tx.ctx.actorId, cmd.branchId);
  if (shiftControl && !shiftId) throw new DomainError('SHIFT_REQUIRED', 'open a cash shift before billing');

  // price, discount and tax (server side: client totals are never trusted)
  const d = await buildDraft(tx, cmd, access, deps);
  const customer = d.customer;
  // UC-129 / UC-207: regulatory checks before stock is touched
  await assertSaleCompliance(tx, {
    branchId: cmd.branchId,
    onDate: cmd.invoiceDate,
    farmerRef: cmd.farmerRef,
    customerId: cmd.customerId,
    lines: d.lines.map((l) => ({ skuId: l.req.skuId, qty: l.qty, crop: l.req.crop, targetPest: l.req.targetPest, dose: l.req.dose })),
    soldToday: async (skuId) =>
      (
        await tx.query<{ q: string }>(
          `SELECT coalesce(sum(l.qty_base), 0)::text AS q FROM sales.invoice_line l JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id
          WHERE i.customer_id = $1 AND i.invoice_date = $2::date AND i.status <> 'CANCELLED' AND l.sku_id = $3`,
          [cmd.customerId, cmd.invoiceDate, skuId],
        )
      ).rows[0]!.q,
    ...(access.licenceOverride && cmd.licenceOverrideReason ? { licenceOverride: { canOverride: true, reason: cmd.licenceOverrideReason } } : {}),
  });

  // tenders (UC-116): non-cash must match exactly; cash may exceed what is left (change); anything unpaid goes to credit
  const total = dec(d.doc.total);
  const tendersIn: TenderInput[] = cmd.tenders ?? (cmd.tenderMode ? [{ mode: TENDER_MODE[cmd.tenderMode], amount: d.doc.total }] : []);
  const applied: { mode: string; amount: bigint; tendered: bigint; reference: string | null; ledger: string }[] = [];
  let paid = 0n;
  // UC-135: points are a tender of their own. The value is points x the franchise point value (M03), never more than the franchise's share of the bill; the spend is a locked, append-only ledger row
  let loyaltyPoints = 0;
  let loyaltyValue = 0n;
  if (cmd.redeemPoints !== undefined) {
    if (!customer) throw new DomainError('CREDIT_NEEDS_CUSTOMER', 'points belong to a registered customer; pick the customer first');
    if (!(await getSetting<boolean>(tx, 'sales.loyalty_redeem_enabled')))
      throw new DomainError('REDEMPTION_DISABLED', 'this franchise has not switched on loyalty redemption (sales.loyalty_redeem_enabled)');
    const paise = await getSetting<number>(tx, 'sales.loyalty_point_value_paise');
    const maxPct = await getSetting<number>(tx, 'sales.loyalty_max_redeem_pct');
    const cents = cmd.redeemPoints * paise; // paise, an exact integer
    loyaltyValue = dec(`${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`);
    const capScaled = (total * BigInt(maxPct)) / 100n;
    const cap = capScaled - (capScaled % dec('0.01'));
    if (loyaltyValue > cap)
      throw new DomainError(
        'REDEEM_EXCEEDS_LIMIT',
        `points can pay at most ${maxPct}% of the bill (${toFixed(cap, 2)}); ${cmd.redeemPoints} points are worth ${toFixed(loyaltyValue, 2)}`,
        { maxValue: toFixed(cap, 2), requestedValue: toFixed(loyaltyValue, 2), maxPoints: Math.floor((Number(cap / dec('0.01')) * 100) / paise) },
      );
    loyaltyPoints = cmd.redeemPoints;
    await redeemPoints(tx, customer.id, loyaltyPoints, invoiceId);
    paid = loyaltyValue;
  }
  for (const t of tendersIn.filter((x) => x.mode !== 'CASH')) {
    if (t.mode === 'CREDIT') throw bad('tenders', 'credit is the unpaid rest of the bill, not a tender', 'NOT_SUPPORTED');
    const m = await requireEnabledPaymentMode(tx, t.mode);
    const a = dec(toFixed(dec(t.amount), 2));
    paid = add(paid, a);
    if (paid > total) throw new DomainError('OVERPAYMENT', 'non-cash payments add up to more than the bill; only cash can be given back as change');
    applied.push({ mode: t.mode, amount: a, tendered: a, reference: t.reference?.trim() || null, ledger: m.ledgerAccountId });
  }
  for (const t of tendersIn.filter((x) => x.mode === 'CASH')) {
    const m = await requireEnabledPaymentMode(tx, 'CASH');
    const handed = dec(toFixed(dec(t.amount), 2));
    const take = handed < sub(total, paid) ? handed : sub(total, paid);
    if (take <= 0n) throw new DomainError('OVERPAYMENT', 'the bill is already paid in full; cash is not needed');
    paid = add(paid, take);
    applied.push({ mode: 'CASH', amount: take, tendered: handed, reference: t.reference?.trim() || null, ledger: m.ledgerAccountId });
  }
  const credit = sub(total, paid);
  const change = applied.reduce((a, x) => add(a, sub(x.tendered, x.amount)), 0n);
  let dueDate: string | null = null;
  if (credit > 0n) {
    // UC-112: a credit sale needs a registered customer; UC-117: limit, hold and overdue under lock
    if (!customer) throw new DomainError('CREDIT_NEEDS_CUSTOMER', 'a credit sale needs a registered customer, not a walk-in');
    if (!access.credit) throw new DomainError('FORBIDDEN', 'selling on credit needs the sales.credit permission');
    await checkCredit(tx, {
      customerId: customer.id,
      amount: toFixed(credit, 4),
      override: { allowed: access.creditOverride, reason: cmd.creditOverrideReason, confirmed: cmd.confirmOverdue === true },
      onDate: cmd.invoiceDate,
    });
    dueDate = await dueDateOn(tx, customer.id, cmd.invoiceDate);
  } else if (tendersIn.length === 0 && loyaltyPoints === 0) throw new DomainError('PAYMENT_REQUIRED', 'send the payment: tenders, or tenderMode');

  const number = await allocateNumber(tx, { branchId: cmd.branchId, docType: d.docType, fy: period.fyLabel });
  const allocations: Allocation[] = await issueForSale(tx, {
    lines: d.lines.map((l) => ({
      lineId: l.lineId,
      warehouseId: l.req.warehouseId,
      skuId: l.req.skuId,
      qty: l.qty,
      ...(l.req.batchId ? { batchId: l.req.batchId } : {}),
      ...(l.req.fefoOverrideReason ? { fefoOverrideReason: l.req.fefoOverrideReason } : {}),
    })),
    canOverrideFefo: access.fefoOverride,
    sourceType: 'sales.invoice',
    sourceId: invoiceId,
    asOf: cmd.invoiceDate,
    ...(cmd.reservationId ? { reservationId: cmd.reservationId } : {}),
  });
  // UC-210: a seed lot past its validity is blocked like an expired batch
  await assertSeedLotValid(
    tx,
    allocations.map((a) => a.batchId),
    cmd.invoiceDate,
  );

  // one invoice line per batch allocation; each requested line's money is shared over its allocations exactly (cumulative rounding)
  let cost = 0n;
  const rows: {
    a: Allocation;
    lineNo: number;
    d: DraftLine;
    v: Record<'gross' | 'discount' | 'taxable' | 'cgst' | 'sgst' | 'igst' | 'total' | 'before', string>;
  }[] = [];
  const done = new Map<string, bigint>();
  for (const a of allocations) {
    const dl = d.lines.find((l) => l.lineId === a.lineId)!;
    const from = toFixed(done.get(a.lineId) ?? 0n, 6);
    const to = toFixed(add(done.get(a.lineId) ?? 0n, dec(a.qty)), 6);
    done.set(a.lineId, add(done.get(a.lineId) ?? 0n, dec(a.qty)));
    const sl = (x: string) => slice(x, dl.qty, from, to);
    const v = {
      gross: sl(dl.tax.gross),
      discount: sl(dl.tax.discount),
      taxable: sl(dl.tax.taxable),
      cgst: sl(dl.tax.cgst),
      sgst: sl(dl.tax.sgst),
      igst: sl(dl.tax.igst),
      total: sl(dl.tax.total),
      before: sl(dl.tax.taxableBeforeDiscount),
    };
    cost = add(cost, dec(toFixed(mul(dec(a.qty), dec(a.unitCost)), 4)));
    // UC-114: selling below the batch cost needs the right (the cost is only known after FEFO picked the batch; the transaction rolls back if refused)
    if (!access.belowCost && dec(a.qty) > 0n && dec(v.taxable) < dec(toFixed(mul(dec(a.qty), dec(a.unitCost)), 2)))
      throw new DomainError('BELOW_COST', `${dl.req.skuId}: the price is below the cost of the batch; this needs the sales.below_cost permission`, {
        skuId: dl.req.skuId,
      });
    rows.push({ a, lineNo: rows.length + 1, d: dl, v });
  }

  const doc = d.doc;
  const status = 'FINALIZED';
  void status;
  const tenderSummary = credit === total ? 'CREDIT' : applied.length === 1 && credit === 0n ? (LEGACY[applied[0]!.mode] ?? 'MIXED') : 'MIXED';
  await tx.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, invoice_date, subtotal, tax_total, total, tender_mode, idempotency_key, finalized_by, farmer_ref,
        customer_id, customer_name, customer_gstin, place_of_supply, is_b2b, shift_id, gross_total, discount_total, cgst_total, sgst_total, igst_total, round_off, credit_amount, due_date,
        prices_include_tax, vehicle_no, transporter, source_type, source_id, loyalty_points, loyalty_amount)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::date,$6::numeric,$7::numeric,$8::numeric,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::numeric,$20::numeric,$21::numeric,$22::numeric,$23::numeric,$24::numeric,$25::numeric,$26::date,$27,$28,$29,$30,$31,$32,$33::numeric)`,
    [
      invoiceId,
      cmd.branchId,
      number,
      d.docType,
      cmd.invoiceDate,
      doc.taxable,
      doc.tax,
      doc.total,
      tenderSummary,
      cmd.idempotencyKey,
      tx.ctx.actorId,
      cmd.farmerRef?.trim() || null,
      customer?.id ?? null,
      customer?.name ?? null,
      customer?.gstin ?? null,
      d.placeOfSupply,
      !!customer?.gstin,
      shiftId,
      doc.taxableBeforeDiscount,
      doc.discount,
      doc.cgst,
      doc.sgst,
      doc.igst,
      doc.roundOff,
      toFixed(credit, 2),
      dueDate,
      d.pricesIncludeTax,
      cmd.vehicleNo ?? null,
      cmd.transporter ?? null,
      cmd.sourceType ?? null,
      cmd.sourceId ?? null,
      loyaltyPoints,
      money(loyaltyValue),
    ],
  );
  for (const r of rows) {
    await tx.query(
      `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, batch_id, qty_base, unit_price, unit_cost, line_total, price_list_id, price_list_code, price_list_revision,
          gross_amount, discount_pct, discount_amount, taxable_value, tax_code, tax_kind, hsn_code, tax_rate_pct, cgst, sgst, igst, mrp, price_overridden, override_note, crop, target_pest, dose, bundle_sku_id, sku_code, sku_name)
       VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$9::numeric,$10::numeric,$11,$12,$13,$14::numeric,$15::numeric,$16::numeric,$17::numeric,$18,$19,$20,$21::numeric,$22::numeric,$23::numeric,$24::numeric,$25::numeric,$26,$27,$28,$29,$30,$31,(SELECT code FROM catalogue.sku WHERE id = $4),(SELECT name FROM catalogue.sku WHERE id = $4))`,
      [
        r.a.allocationId,
        invoiceId,
        r.lineNo,
        r.a.skuId,
        r.a.warehouseId,
        r.a.batchId,
        r.a.qty,
        r.d.unitPrice,
        r.a.unitCost,
        r.v.total,
        r.d.list?.id ?? null,
        r.d.list?.code ?? null,
        r.d.list?.revision ?? null,
        r.v.gross,
        r.d.discountPct,
        r.v.discount,
        r.v.taxable,
        r.d.taxCode,
        r.d.taxKind,
        r.d.hsnCode,
        r.d.ratePct,
        r.v.cgst,
        r.v.sgst,
        r.v.igst,
        r.d.mrp,
        r.d.overridden,
        r.d.req.overrideNote ?? null,
        r.d.req.crop ?? null,
        r.d.req.targetPest ?? null,
        r.d.req.dose ?? null,
        r.d.req.bundleSkuId ?? null,
      ],
    );
  }
  if (deps.onInvoiceFinalized) await deps.onInvoiceFinalized(tx, invoiceId);
  // tax summary per rate (UC-118 sales_invoice_tax)
  const byTax = new Map<string, { rate: string; taxable: bigint; cgst: bigint; sgst: bigint; igst: bigint }>();
  for (const r of rows) {
    const k = r.d.taxCode;
    const x = byTax.get(k) ?? { rate: r.d.ratePct, taxable: 0n, cgst: 0n, sgst: 0n, igst: 0n };
    x.taxable = add(x.taxable, dec(r.v.taxable));
    x.cgst = add(x.cgst, dec(r.v.cgst));
    x.sgst = add(x.sgst, dec(r.v.sgst));
    x.igst = add(x.igst, dec(r.v.igst));
    byTax.set(k, x);
  }
  for (const [code, x] of byTax)
    await tx.query(
      `INSERT INTO sales.invoice_tax (tenant_id, id, invoice_id, tax_code, rate_pct, taxable, cgst, sgst, igst) VALUES (shared.current_tenant(), $1,$2,$3,$4::numeric,$5::numeric,$6::numeric,$7::numeric,$8::numeric)`,
      [uuidv7(), invoiceId, code, x.rate, money(x.taxable), money(x.cgst), money(x.sgst), money(x.igst)],
    );
  for (const t of applied)
    await tx.query(
      `INSERT INTO sales.invoice_payment (tenant_id, id, invoice_id, mode_code, amount, tendered, reference, ledger_account_id) VALUES (shared.current_tenant(), $1,$2,$3,$4::numeric,$5::numeric,$6,$7)`,
      [uuidv7(), invoiceId, t.mode, money(t.amount), money(t.tendered), t.reference, t.ledger],
    );

  // revenue before discount, the discount as a contra, output tax, rounding; the debit side is what was paid, the credit portion (customer as party) and the discount
  const lines: PostingLine[] = [];
  for (const t of applied) lines.push({ accountId: t.ledger, debit: money(t.amount), branchId: cmd.branchId });
  // UC-135 accounting (owner-approved): points redeemed are a reduction of revenue (contra 4030), recognised when they are used
  if (loyaltyValue > 0n) lines.push({ accountCode: '4030', debit: money(loyaltyValue), branchId: cmd.branchId });
  if (credit > 0n) lines.push({ accountCode: '1100', debit: money(credit), branchId: cmd.branchId, partyType: 'CUSTOMER', partyId: customer!.id });
  if (dec(doc.discount) > 0n && dec(doc.taxableBeforeDiscount) !== dec(doc.taxable))
    lines.push({ accountCode: '4030', debit: money(sub(dec(doc.taxableBeforeDiscount), dec(doc.taxable))), branchId: cmd.branchId });
  if (dec(doc.roundOff) < 0n) lines.push({ accountCode: '6900', debit: money(-dec(doc.roundOff)), branchId: cmd.branchId });
  if (dec(doc.taxableBeforeDiscount) > 0n) lines.push({ accountCode: '4010', credit: doc.taxableBeforeDiscount, branchId: cmd.branchId });
  if (dec(doc.tax) > 0n) lines.push({ accountCode: '2200', credit: doc.tax, branchId: cmd.branchId });
  if (dec(doc.roundOff) > 0n) lines.push({ accountCode: '6900', credit: doc.roundOff, branchId: cmd.branchId });
  await postJournal(tx, { journalDate: cmd.invoiceDate, sourceType: 'sales.invoice', sourceId: invoiceId, purpose: 'SALE', lines });
  if (cost > 0n)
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
  if (credit > 0n)
    await registerReceivable(tx, {
      customerId: customer!.id,
      branchId: cmd.branchId,
      docType: 'INVOICE',
      docId: invoiceId,
      docNumber: number,
      docDate: cmd.invoiceDate,
      dueDate: dueDate!,
      amount: toFixed(credit, 4),
    });

  // UC-134: points for this purchase now, when the franchise switched it on. Same rule and same memory (accrued_points) as the recompute job, so nothing is ever credited twice.
  if (customer && (await getSetting<boolean>(tx, 'sales.loyalty_earn_on_sale'))) {
    const spend = await tx.query<{ s: string }>(
      `SELECT coalesce(sum(total), 0)::text AS s FROM sales.invoice WHERE customer_id = $1 AND status <> 'CANCELLED'`,
      [customer.id],
    );
    await accruePurchasePoints(tx, customer.id, spend.rows[0]!.s);
  }

  const result: FinalizeInvoiceResult = {
    invoiceId,
    number,
    docType: d.docType,
    subtotal: doc.taxable,
    discountTotal: doc.discount,
    taxTotal: doc.tax,
    roundOff: doc.roundOff,
    total: doc.total,
    creditAmount: money(credit),
    changeDue: money(change),
    dueDate,
    costOfSales: toFixed(cost, 4),
    lineCount: rows.length,
  };
  await writeAudit(tx, {
    action: 'sales.invoice.finalize',
    targetType: 'sales.invoice',
    targetId: invoiceId,
    detail: { number, total: result.total, credit: result.creditAmount },
  });
  await writeOutbox(tx, {
    aggregateType: 'Invoice',
    aggregateId: invoiceId,
    eventType: 'InvoiceCommitted',
    payload: {
      invoiceId,
      number,
      docType: d.docType,
      branchId: cmd.branchId,
      total: result.total,
      tenderMode: tenderSummary,
      customerId: customer?.id ?? null,
    },
  });
  return result;
}
