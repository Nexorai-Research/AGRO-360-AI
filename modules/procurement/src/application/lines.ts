import { DomainError, add, dec, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { assertBaseQuantityFits, getTracking, taxFor, toBaseQuantity } from '#catalogue';
import { lineTaxable, netUnitCost, splitGst, taxOn, trimZeros } from '../domain/procurement.ts';

export interface PricedLine {
  skuId: string;
  enteredUomId: string | null;
  enteredQty: string | null;
  qty: string; // base units
  rate: string; // per base unit
  discountPct: string;
  netUnitCost: string;
  taxable: string;
  taxCode: string | null;
  taxPct: string;
  taxAmount: string;
  lineTotal: string;
}

/**
 * One purchase line, priced: quantity converted to the base unit (M04 UC-051, a precision error refuses the line), the product must be an ACTIVE purchasable one (UC-049),
 * GST taken from the product's HSN/tax category on the DOCUMENT date (UC-053; a product without either is HSN_MISSING - the rate is never guessed). Rates are per base unit.
 */
export async function priceLine(
  tx: Tx,
  p: { skuId: string; qty: string; uomId?: string; rate: string; discountPct: string; onDate: string; field?: string },
): Promise<PricedLine> {
  const field = p.field ?? 'lines';
  const trk = await getTracking(tx, p.skuId);
  if (trk.status !== 'ACTIVE' || !trk.purchasable)
    throw new DomainError(
      'PRODUCT_INACTIVE',
      `${field}: product ${trk.code} cannot be purchased (${trk.status.toLowerCase()}${trk.purchasable ? '' : ', not purchasable'})`,
      {
        errors: [{ field, message: `product ${trk.code} cannot be purchased` }],
      },
    );
  let qty = p.qty;
  let enteredQty: string | null = null;
  // one line cannot be larger than ten million units: 1,000,000,000 is a slipped key, not an order
  if (dec(p.qty) > dec('10000000'))
    throw new DomainError('VALIDATION_FAILED', `${field}.qty: must not exceed 10,000,000`, {
      errors: [{ field: `${field}.qty`, message: 'must not exceed 10,000,000' }],
    });
  if (!p.uomId) await assertBaseQuantityFits(tx, { skuId: p.skuId, qty: p.qty, field: `${field}.qty` });
  if (p.uomId) {
    enteredQty = trimZeros(p.qty);
    qty = (await toBaseQuantity(tx, { skuId: p.skuId, uomId: p.uomId, qty: enteredQty })).baseQty;
  }
  const net = netUnitCost(p.rate, p.discountPct);
  const taxable = lineTaxable(qty, net);
  const t = await taxFor(tx, p.skuId, p.onDate);
  const taxCode: string | null = t.taxCode;
  const taxPct = t.kind === 'GST' ? t.ratePct : '0.0000';
  const tax = taxOn(taxable, taxPct);
  return {
    skuId: p.skuId,
    enteredUomId: p.uomId ?? null,
    enteredQty,
    qty,
    rate: p.rate,
    discountPct: p.discountPct,
    netUnitCost: net,
    taxable,
    taxCode,
    taxPct,
    taxAmount: tax,
    lineTotal: toFixed(add(dec(taxable), dec(tax)), 4),
  };
}

export interface Totals {
  subtotal: string;
  taxTotal: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
}
export function totalsOf(lines: { taxable: string; taxAmount: string }[], intraState: boolean): Totals {
  let sub = 0n,
    tax = 0n;
  for (const l of lines) {
    sub = add(sub, dec(l.taxable));
    tax = add(tax, dec(l.taxAmount));
  }
  const taxStr = toFixed(tax, 4);
  const g = splitGst(taxStr, intraState);
  return { subtotal: toFixed(sub, 4), taxTotal: taxStr, ...g, total: toFixed(add(sub, tax), 4) };
}

/** The last posted purchase rate of a product from a supplier (UC-108): only posted bills count, no history returns null - never a made-up figure. */
export async function lastPostedRate(tx: Tx, supplierId: string, skuId: string): Promise<string | null> {
  const r = await tx.query<{ rate: string }>(
    `SELECT l.rate::text AS rate FROM procurement.purchase_bill_line l JOIN procurement.purchase_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id
      WHERE b.status = 'POSTED' AND b.supplier_id = $1 AND l.sku_id = $2 ORDER BY b.invoice_date DESC, b.posted_at DESC LIMIT 1`,
    [supplierId, skuId],
  );
  return r.rows[0]?.rate ?? null;
}
