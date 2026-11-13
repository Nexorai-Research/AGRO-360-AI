// Inbound catalogue feeds (UC-412, UC-419, D3405 s6). A feed line is matched to a product, compared field by field, and shown as a PROPOSED change. Nothing is applied until a person approves;
// a change to a regulated attribute needs a compliance reviewer as well; a price in a feed only ever becomes a draft price change.

export interface FeedLine {
  externalRef: string;
  barcode?: string | undefined;
  code?: string | undefined;
  name?: string | undefined;
  localName?: string | undefined;
  hsn?: string | undefined;
  mrp?: string | undefined;
  /** A proposed selling price (price feeds): only ever becomes a draft price change. */
  price?: string | undefined;
  ingredient?: string | undefined;
  registrationNo?: string | undefined;
  manufacturer?: string | undefined;
}
export interface KnownProduct {
  id: string;
  code: string;
  name: string;
  localName: string | null;
  barcodes: readonly string[];
}
export type MatchKind = 'BARCODE' | 'CODE' | 'NAME' | 'NEW' | 'AMBIGUOUS';
const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Barcode first, then product code, then an exact name; two products with the same barcode or name are AMBIGUOUS and a person chooses. No fuzzy guessing: a wrong match corrupts the master. */
export function matchLine(l: FeedLine, products: readonly KnownProduct[]): { kind: MatchKind; skuId: string | null } {
  const by = (pred: (p: KnownProduct) => boolean) => products.filter(pred);
  if (l.barcode) {
    const m = by((p) => p.barcodes.includes(l.barcode!));
    if (m.length === 1) return { kind: 'BARCODE', skuId: m[0]!.id };
    if (m.length > 1) return { kind: 'AMBIGUOUS', skuId: null };
  }
  if (l.code) {
    const m = by((p) => p.code.toLowerCase() === l.code!.toLowerCase());
    if (m.length === 1) return { kind: 'CODE', skuId: m[0]!.id };
    if (m.length > 1) return { kind: 'AMBIGUOUS', skuId: null };
  }
  if (l.name) {
    const n = norm(l.name);
    const m = by((p) => norm(p.name) === n);
    if (m.length === 1) return { kind: 'NAME', skuId: m[0]!.id };
    if (m.length > 1) return { kind: 'AMBIGUOUS', skuId: null };
  }
  return { kind: 'NEW', skuId: null };
}

/** Attributes whose change needs a compliance reviewer in addition to the catalogue owner (D3103): they decide what may be sold and to whom. */
export const REGULATED_FIELDS = ['ingredient', 'registrationNo', 'hsn'] as const;
export const touchesRegulated = (diff: Record<string, unknown>): boolean => REGULATED_FIELDS.some((f) => f in diff);

/** Fields of a matched product that the feed would change. `mrp` is compared by the caller (it lives in the price tables). */
export function diffLine(l: FeedLine, p: KnownProduct, current: { mrp?: string | null; hsn?: string | null }): Record<string, { from: unknown; to: unknown }> {
  const d: Record<string, { from: unknown; to: unknown }> = {};
  if (l.name && norm(l.name) !== norm(p.name)) d.name = { from: p.name, to: l.name };
  if (l.localName && l.localName !== (p.localName ?? '')) d.localName = { from: p.localName, to: l.localName };
  if (l.hsn && l.hsn !== (current.hsn ?? '')) d.hsn = { from: current.hsn ?? null, to: l.hsn };
  if (l.mrp && l.mrp !== (current.mrp ?? '')) d.mrp = { from: current.mrp ?? null, to: l.mrp };
  if (l.price) d.price = { from: null, to: l.price };
  if (l.ingredient) d.ingredient = { from: null, to: l.ingredient };
  if (l.registrationNo) d.registrationNo = { from: null, to: l.registrationNo };
  return d;
}

/** Parses a feed document (a JSON array of lines) into validated lines, reporting the lines it could not use. */
export function parseFeed(rows: unknown): { lines: FeedLine[]; errors: { index: number; message: string }[] } {
  const lines: FeedLine[] = [];
  const errors: { index: number; message: string }[] = [];
  if (!Array.isArray(rows)) return { lines, errors: [{ index: -1, message: 'the feed must be a list of products' }] };
  const seen = new Set<string>();
  rows.slice(0, 5000).forEach((r, index) => {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return errors.push({ index, message: 'must be an object' });
    const o = r as Record<string, unknown>;
    const str = (k: string, max = 200): string | undefined =>
      typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim().slice(0, max) : undefined;
    const ref = str('externalRef', 100) ?? str('code', 100) ?? str('barcode', 100) ?? str('name', 100);
    if (!ref) return errors.push({ index, message: 'needs an externalRef, a code or a barcode' });
    if (seen.has(ref)) return errors.push({ index, message: `"${ref}" appears twice in the feed` });
    const mrp = str('mrp', 20);
    if (mrp !== undefined && !/^\d{1,9}(\.\d{1,2})?$/.test(mrp)) return errors.push({ index, message: 'mrp must be rupees with at most two decimals' });
    const price = str('price', 20);
    if (price !== undefined && !/^\d{1,9}(\.\d{1,2})?$/.test(price)) return errors.push({ index, message: 'price must be rupees with at most two decimals' });
    const hsn = str('hsn', 8);
    if (hsn !== undefined && !/^\d{4}(\d{2}(\d{2})?)?$/.test(hsn)) return errors.push({ index, message: 'hsn must be 4, 6 or 8 digits' });
    seen.add(ref);
    lines.push({
      externalRef: ref,
      barcode: str('barcode', 60),
      code: str('code', 60),
      name: str('name'),
      localName: str('localName'),
      hsn,
      mrp,
      price,
      ingredient: str('ingredient'),
      registrationNo: str('registrationNo', 60),
      manufacturer: str('manufacturer'),
    });
  });
  return { lines, errors };
}
