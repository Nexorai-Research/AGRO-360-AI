import { add, dec, ratio, sub, toFixed } from '#kernel';
import type { Dec, Tx } from '#kernel';

// M07 domain rules, pure: discount allocation, apportioning a line over allocations and returns, rights and limits. No database.

export interface SalesAccess {
  /** Discount beyond the role limit (UC-114). */
  discountUnlimited: boolean;
  /** Sell below the batch cost (UC-114). */
  belowCost: boolean;
  /** Change the unit price (UC-133), and beyond the role limit. */
  priceOverride: boolean;
  priceOverrideUnlimited: boolean;
  /** Sell on credit, and above the limit with a reason (UC-117). */
  credit: boolean;
  creditOverride: boolean;
  /** Sell to a GSTIN customer as a wholesale / dealer sale (UC-136). */
  wholesale: boolean;
  /** Post an invoice dated on a closed business day (UC-132). */
  backdateClosedDay: boolean;
  /** Refund above the cash refund limit (UC-127). */
  refundUnlimited: boolean;
  /** Franchise Admin override of an expired licence (policy-gated, reason mandatory). */
  licenceOverride: boolean;
  /** Choose a later batch than FEFO with a reason (UC-069). */
  fefoOverride: boolean;
}
export const NO_SALES_ACCESS: SalesAccess = {
  discountUnlimited: false,
  belowCost: false,
  priceOverride: false,
  priceOverrideUnlimited: false,
  credit: false,
  creditOverride: false,
  wholesale: false,
  backdateClosedDay: false,
  refundUnlimited: false,
  licenceOverride: false,
  fefoOverride: false,
};
export const FULL_SALES_ACCESS: SalesAccess = Object.fromEntries(Object.keys(NO_SALES_ACCESS).map((k) => [k, true])) as unknown as SalesAccess;

export type LimitKey = 'line_discount_pct' | 'bill_discount_pct' | 'price_override_pct' | 'credit_override_amount' | 'cash_refund_amount';
/** Ports M07 needs from modules it may not import (SAD 6.3): role limits live in M02. The composition root wires the real one. */
export interface SalesDeps {
  /** The highest value of a limit among the user's roles, or null when none of their roles defines it. */
  limit(tx: Tx, userId: string | null, key: LimitKey): Promise<string | null>;
  /** Called inside the sale's own transaction once the invoice is written (plan metering, UC-012): throwing rolls the whole sale back. */
  onInvoiceFinalized?(tx: Tx, invoiceId: string): Promise<void>;
}
export const NO_LIMITS: SalesDeps = { limit: async () => null };

const money = (v: Dec): string => toFixed(v, 2);

/**
 * Splits a bill-level discount over the lines in proportion to their value after line discounts; the rounding remainder goes to the last line with room, so the shares add up to
 * the discount exactly. Returns one amount per line (2 decimals).
 */
export function allocateBillDiscount(discount: string, lineNet: readonly string[]): string[] {
  const total = lineNet.reduce((a, n) => add(a, dec(n)), 0n);
  const d = dec(discount);
  if (d <= 0n || total <= 0n) return lineNet.map(() => '0.00');
  if (d > total) throw new RangeError('discount is more than the bill');
  const out: Dec[] = lineNet.map((n) => dec(money(ratio(d, dec(n), total))));
  let diff = sub(
    d,
    out.reduce((a, x) => add(a, x), 0n),
  );
  for (let i = out.length - 1; i >= 0 && diff !== 0n; i--) {
    const room = sub(dec(lineNet[i]!), out[i]!);
    const step = diff > 0n ? (diff < room ? diff : room) : -(-diff < out[i]! ? -diff : out[i]!);
    out[i] = add(out[i]!, step);
    diff = sub(diff, step);
  }
  return out.map(money);
}

/**
 * The part of a total that belongs to quantity (from, to] of `qty`: round(total x to / qty) - round(total x from / qty). Consecutive slices add up to the total exactly, so a line
 * split over batches, or returned in several goes, never loses or gains a paisa.
 */
export function slice(total: string, qty: string, from: string, to: string): string {
  const at = (c: string): Dec => (dec(c) === dec(qty) ? dec(total) : dec(money(ratio(dec(total), dec(c), dec(qty)))));
  return money(sub(at(to), at(from)));
}

/** Is `pct` of `base` within `limitPct`? Compares `value x 100 <= limit x base` in exact decimals. */
export function withinPct(value: string, base: string, limitPct: string | null): boolean {
  if (dec(value) <= 0n) return true;
  if (limitPct === null) return false;
  return dec(value) * 100n * dec('1') <= dec(limitPct) * dec(base);
}

export const REFUND_MODES = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'WALLET', 'CREDIT_TO_ACCOUNT'] as const;
export const TENDER_MODES = ['CASH', 'UPI', 'CARD', 'CHEQUE', 'BANK_TRANSFER', 'WALLET'] as const;
