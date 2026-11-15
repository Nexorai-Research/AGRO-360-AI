import { add, dec, mul, ratio, sub, toFixed } from '#kernel';
import type { Dec } from '#kernel';

// M11 tax engine, pure part (UC-118 / D3102): GST for a sales document from amounts, rates and the place of supply. No database, no clock, so every combination is unit-tested.
// All amounts are exact decimals; each line is rounded to the paisa (2 decimals, half away from zero) so the printed lines add up to the printed totals.
// What is NOT here: the rate itself (M03 org.tax_rate by document date, resolved through M04 taxFor), reverse charge, TCS, cess - they are M11 slices that are not built.

export type TaxKind = 'GST' | 'EXEMPT' | 'NIL' | 'NON_GST';
export interface TaxLineInput {
  /** qty x typed unit price, to the paisa. Includes tax when the document says prices include tax. */
  gross: string;
  /** Discount in the same basis as `gross` (inclusive of tax when prices include tax). */
  discount: string;
  /** GST percent of the line; ignored (treated as 0) for EXEMPT, NIL and NON_GST. */
  ratePct: string;
  kind: TaxKind;
}
export interface TaxLineResult {
  gross: string;
  discount: string;
  /** Value of supply after discount, excluding tax. */
  taxable: string;
  /** Value of supply before discount, excluding tax: revenue (4010) is booked here and the discount (4030) is the difference to `taxable`. */
  taxableBeforeDiscount: string;
  cgst: string;
  sgst: string;
  igst: string;
  tax: string;
  /** taxable + tax: what the customer pays for the line. */
  total: string;
}
export interface TaxOptions {
  /** CGST + SGST (true) or IGST (false). */
  intraState: boolean;
  pricesIncludeTax: boolean;
}

const HUNDRED = dec('100');
const money = (v: Dec): string => toFixed(v, 2);
const effectiveRate = (l: Pick<TaxLineInput, 'ratePct' | 'kind'>): Dec => (l.kind === 'GST' ? dec(l.ratePct) : 0n);

/** Intra-state tax is split in two equal halves; the odd paisa stays with CGST (half rounds up; M06 rounds the same way; pinned by tests/unit/gst-engine.test.ts). Inter-state is all IGST. */
export function splitGst(tax: string, intraState: boolean): { cgst: string; sgst: string; igst: string } {
  if (!intraState) return { cgst: '0.00', sgst: '0.00', igst: money(dec(tax)) };
  const cgst = toFixed(mul(dec(tax), dec('0.5')), 2);
  return { cgst, sgst: money(sub(dec(tax), dec(cgst))), igst: '0.00' };
}

export function computeTaxLine(l: TaxLineInput, o: TaxOptions): TaxLineResult {
  const gross = dec(money(dec(l.gross)));
  const discount = dec(money(dec(l.discount)));
  if (gross < 0n || discount < 0n) throw new RangeError('amounts must not be negative');
  if (discount > gross) throw new RangeError('discount is more than the line value');
  const net = sub(gross, discount);
  const rate = effectiveRate(l);
  let taxable: Dec;
  let taxableBefore: Dec;
  let tax: Dec;
  if (o.pricesIncludeTax) {
    // the typed price already holds the tax: taxable = amount x 100 / (100 + rate), tax is what is left
    const den = add(HUNDRED, rate);
    taxable = dec(money(ratio(net, HUNDRED, den)));
    tax = sub(net, taxable);
    taxableBefore = dec(money(ratio(gross, HUNDRED, den)));
  } else {
    taxable = net;
    tax = dec(money(ratio(net, rate, HUNDRED)));
    taxableBefore = gross;
  }
  const g = splitGst(money(tax), o.intraState);
  return {
    gross: money(gross),
    discount: money(discount),
    taxable: money(taxable),
    taxableBeforeDiscount: money(taxableBefore),
    ...g,
    tax: money(tax),
    total: money(add(taxable, tax)),
  };
}

export interface TaxDocumentResult {
  lines: TaxLineResult[];
  gross: string;
  discount: string;
  taxableBeforeDiscount: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  tax: string;
  /** Sum of the line totals, before rounding. */
  subtotal: string;
  /** Rounding to the rupee when the franchise rounds invoice totals (M03 sales.round_to_rupee); 0 otherwise. Can be negative. */
  roundOff: string;
  /** What the customer pays. */
  total: string;
}

export function computeTaxDocument(lines: readonly TaxLineInput[], o: TaxOptions & { roundToRupee: boolean }): TaxDocumentResult {
  const res = lines.map((l) => computeTaxLine(l, o));
  const sum = (pick: (r: TaxLineResult) => string): Dec => res.reduce((a, r) => add(a, dec(pick(r))), 0n);
  const subtotal = sum((r) => r.total);
  let roundOff = 0n;
  if (o.roundToRupee) {
    const rounded = dec(toFixed(subtotal, 0));
    roundOff = sub(rounded, subtotal);
  }
  return {
    lines: res,
    gross: money(sum((r) => r.gross)),
    discount: money(sum((r) => r.discount)),
    taxableBeforeDiscount: money(sum((r) => r.taxableBeforeDiscount)),
    taxable: money(sum((r) => r.taxable)),
    cgst: money(sum((r) => r.cgst)),
    sgst: money(sum((r) => r.sgst)),
    igst: money(sum((r) => r.igst)),
    tax: money(sum((r) => r.tax)),
    subtotal: money(subtotal),
    roundOff: money(roundOff),
    total: money(add(subtotal, roundOff)),
  };
}

/**
 * Place of supply (UC-118). A registered buyer (GSTIN) is supplied in the state of the GSTIN; a counter sale to anyone else is supplied where the goods are handed over, the branch state.
 * PROPOSED reading of "customer state or branch state for walk-in" (M07-OD-03): a farmer registered in another state who buys at the counter is still a supply in the branch state.
 */
export function placeOfSupply(p: { buyerGstin?: string | null; branchState: string }): string {
  return p.buyerGstin && /^[0-9]{2}/.test(p.buyerGstin) ? p.buyerGstin.slice(0, 2) : p.branchState;
}

/** GSTIN structure (UC-136): 15 characters, valid state code, embedded PAN. The checksum character is not verified (no verified checksum rule is in the source). */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export function isValidGstin(v: string): boolean {
  if (!GSTIN_PATTERN.test(v)) return false;
  const state = Number(v.slice(0, 2));
  return state >= 1 && state <= 99;
}

/** Amount in words, Indian grouping (lakh, crore): "Rupees One Thousand Two Hundred Thirty Four and Fifty Paise Only". Required on a GST invoice (UC-118). */
export function amountInWords(amount: string): string {
  const [rupeesPart = '0', paisePart = '00'] = toFixed(dec(amount), 2).replace('-', '').split('.');
  const rupees = BigInt(rupeesPart);
  const paise = Number(paisePart);
  const ones = [
    '',
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Six',
    'Seven',
    'Eight',
    'Nine',
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const below100 = (n: number): string => (n < 20 ? ones[n]! : `${tens[Math.floor(n / 10)]!}${n % 10 ? ` ${ones[n % 10]!}` : ''}`);
  const below1000 = (n: number): string => {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return [h ? `${ones[h]!} Hundred` : '', r ? below100(r) : ''].filter(Boolean).join(' ');
  };
  const words = (n: bigint): string => {
    if (n === 0n) return 'Zero';
    const parts: string[] = [];
    const crore = n / 10_000_000n;
    const lakh = (n / 100_000n) % 100n;
    const thousand = (n / 1000n) % 100n;
    const rest = Number(n % 1000n);
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${below100(Number(lakh))} Lakh`);
    if (thousand) parts.push(`${below100(Number(thousand))} Thousand`);
    if (rest) parts.push(below1000(rest));
    return parts.join(' ');
  };
  const r = `Rupees ${words(rupees)}`;
  return paise ? `${r} and ${below100(paise)} Paise Only` : `${r} Only`;
}
