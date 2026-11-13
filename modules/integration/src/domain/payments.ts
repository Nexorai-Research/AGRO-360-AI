// Payments (UC-271, D3402). Pure rules: the UPI link for a static QR, which status changes are allowed, and the reconciliation of a provider's settlement lines with our captured payments.
// The platform does not hold money (D3402 s3): the franchise connects its own merchant account, and nothing here touches card data.
import { dec, toFixed } from '#kernel';

export const METHODS = ['UPI', 'CARD', 'WALLET', 'NETBANKING', 'UPI_QR_MANUAL'] as const;
export const PURPOSES = ['INVOICE', 'CUSTOMER_DUES', 'ADVANCE'] as const;
/** The most one request may ask for: the UPI per-transaction ceiling. A larger amount is split or taken by another tender. */
export const MAX_AMOUNT_PAISE = 200_000_00n;
export const MAX_REQUESTS_PER_CUSTOMER_PER_HOUR = 10;

export type IntentStatus = 'CREATED' | 'PENDING' | 'CAPTURED' | 'FAILED' | 'UNKNOWN' | 'EXPIRED' | 'CANCELLED';
const NEXT: Record<IntentStatus, readonly IntentStatus[]> = {
  CREATED: ['PENDING', 'FAILED', 'UNKNOWN', 'CANCELLED'],
  PENDING: ['CAPTURED', 'FAILED', 'UNKNOWN', 'EXPIRED', 'CANCELLED'],
  UNKNOWN: ['PENDING', 'CAPTURED', 'FAILED', 'EXPIRED'],
  CAPTURED: [],
  FAILED: [],
  EXPIRED: ['CAPTURED'], // money can arrive late for a request we already closed; it is accepted and shown, never ignored
  CANCELLED: ['CAPTURED'],
};
export const canMove = (from: IntentStatus, to: IntentStatus): boolean => from === to || NEXT[from].includes(to);

/** A rupee amount with at most two decimals, greater than zero and within the ceiling; returns it normalised ("100.50"), or a reason. */
export function checkAmount(v: unknown): { ok: true; amount: string } | { ok: false; reason: string } {
  if (typeof v !== 'string' && typeof v !== 'number') return { ok: false, reason: 'must be an amount' };
  const s = String(v).trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return { ok: false, reason: 'must be rupees with at most two decimals' };
  const [whole = '0', frac = ''] = s.split('.');
  const paise = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
  if (paise <= 0n) return { ok: false, reason: 'must be more than zero' };
  if (paise > MAX_AMOUNT_PAISE) return { ok: false, reason: 'is more than the UPI limit of one request (2,00,000); split it or use another tender' };
  return { ok: true, amount: toFixed(dec(s), 2) };
}

/** The deep link / QR payload for a static UPI collection (no gateway): the customer's app opens with the payee, amount and our reference prefilled. */
export function upiLink(o: { vpa: string; payeeName: string; amount: string; reference: string }): string {
  const q = new URLSearchParams({ pa: o.vpa, pn: o.payeeName.slice(0, 40), am: o.amount, cu: 'INR', tn: `Ref ${o.reference}`, tr: o.reference });
  return `upi://pay?${q.toString()}`;
}
export const VPA = /^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,31}$/;

// ---- reconciliation ---------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface CapturedPayment {
  id: string;
  providerRef: string;
  amount: string;
  fee: string | null;
}
export interface SettlementIn {
  providerRef: string;
  amount: string;
  fee: string;
  net: string;
}
export type MatchStatus = 'MATCHED' | 'MISSING_IN_SYSTEM' | 'AMOUNT_MISMATCH' | 'FEE_DIFFERENCE';
/**
 * Compares one settlement line with the payment we recorded as captured (D3402 s5). MATCHED: same reference, same amount, and the fee agrees (or we recorded none). The net must equal
 * amount less fee, otherwise the line itself is wrong and is shown as an amount mismatch.
 */
export function matchLine(line: SettlementIn, ours: CapturedPayment | undefined): MatchStatus {
  if (!ours) return 'MISSING_IN_SYSTEM';
  if (dec(line.amount) !== dec(ours.amount)) return 'AMOUNT_MISMATCH';
  if (dec(line.net) !== dec(line.amount) - dec(line.fee)) return 'AMOUNT_MISMATCH';
  if (ours.fee !== null && dec(ours.fee) !== dec(line.fee)) return 'FEE_DIFFERENCE';
  return 'MATCHED';
}
/** Payments captured longer ago than `graceDays` with no settlement line: the provider has not paid us for them (MISSING_IN_PROVIDER). */
export function missingInProvider(
  captured: readonly (CapturedPayment & { capturedAt: Date })[],
  settledRefs: ReadonlySet<string>,
  now: Date,
  graceDays = 3,
): CapturedPayment[] {
  const cut = now.getTime() - graceDays * 86_400_000;
  return captured.filter((c) => c.capturedAt.getTime() < cut && !settledRefs.has(c.providerRef));
}

/** Total refunded may never exceed what was captured. */
export function refundAllowed(captured: string | null, alreadyRefunded: string, asking: string): boolean {
  return captured !== null && dec(asking) > 0n && dec(alreadyRefunded) + dec(asking) <= dec(captured);
}
