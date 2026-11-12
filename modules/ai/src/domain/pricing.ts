// Pricing suggestions with legal and margin safeguards (UC-262, SRC-130). Pure and rule-based (D3303: rules within the floor margin and legal limits; no model decides a price).
// A suggestion is advice for a person (tier T2): it never changes a price list. Hard limits come first and cannot be talked round by demand signals:
//   1. a subsidized or fixed-price product is never suggested a change;
//   2. the price never goes above the MRP (legal ceiling) and never below the floor margin (cost based);
//   3. no cost = no margin judgement = INSUFFICIENT_DATA.
export interface PriceInput {
  price: number;
  mrp: number | null;
  /** Unit cost; null when unknown or the caller may not see it. */
  cost: number | null;
  /** Subsidized or otherwise fixed: the price is not ours to change. */
  locked: boolean;
  /** Smallest gross margin on selling price the franchise accepts, in percent; null = not set (then cost is the floor and the note says so). */
  floorMarginPct: number | null;
  /** Units sold in the last 4 weeks and the 4 weeks before. */
  units4w: number;
  unitsPrev4w: number;
  onHand: number;
}
export type PriceReason = 'BELOW_FLOOR' | 'ABOVE_MRP' | 'STRONG_DEMAND' | 'SLOW_MOVING' | 'NO_CHANGE' | 'LOCKED' | 'CANNOT_REACH_FLOOR';
export interface PriceSuggestion {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: PriceReason | null;
  note: string;
  currentPrice: number;
  suggestedPrice: number | null;
  currentMarginPct: number | null;
  suggestedMarginPct: number | null;
  floorPrice: number | null;
  mrp: number | null;
  /** True when the suggestion corrects a rule breach (price over MRP or under the floor), not just an optimisation. */
  mustFix: boolean;
  assumptions: string[];
}
const r2 = (n: number): number => Math.round(n * 100) / 100;
const up2 = (n: number): number => Math.ceil(n * 100 - 1e-9) / 100;
const marginPct = (price: number, cost: number): number => (price > 0 ? r2(((price - cost) / price) * 100) : 0);

export function suggestPrice(i: PriceInput): PriceSuggestion {
  const blank = {
    currentPrice: i.price,
    suggestedPrice: null,
    currentMarginPct: null,
    suggestedMarginPct: null,
    floorPrice: null,
    mrp: i.mrp,
    mustFix: false,
    assumptions: [] as string[],
  };
  if (i.locked) return { ...blank, state: 'OK', reason: 'LOCKED', note: 'This product has a fixed price (subsidized or controlled); it is not changed.' };
  if (!(i.price > 0) || i.cost === null || !(i.cost >= 0))
    return { ...blank, state: 'INSUFFICIENT_DATA', reason: null, note: 'The price or the cost is not known, so a margin cannot be judged.' };
  const floorPct = i.floorMarginPct ?? 0;
  const assumptions = [
    i.floorMarginPct === null
      ? 'No floor margin is set for this franchise: cost is used as the floor (0% margin).'
      : `Floor margin ${floorPct}% on the selling price.`,
  ];
  const floorPrice = up2(i.cost / (1 - floorPct / 100));
  const cur = marginPct(i.price, i.cost);
  const base = { ...blank, floorPrice, currentMarginPct: cur, assumptions };
  const done = (price: number | null, reason: PriceReason, note: string, mustFix = false): PriceSuggestion => ({
    ...base,
    state: 'OK',
    reason,
    note,
    suggestedPrice: price,
    suggestedMarginPct: price === null ? null : marginPct(price, i.cost as number),
    mustFix,
  });
  if (i.mrp !== null && i.price > i.mrp)
    return done(i.mrp, 'ABOVE_MRP', `The price is above the MRP ${i.mrp}, which is the legal ceiling. Bring it to the MRP.`, true);
  if (i.price < floorPrice) {
    if (i.mrp !== null && floorPrice > i.mrp)
      return done(i.mrp, 'CANNOT_REACH_FLOOR', `Even at the MRP ${i.mrp} the margin stays below the floor; review the purchase cost or the supplier.`, true);
    return done(floorPrice, 'BELOW_FLOOR', `The margin ${cur}% is below the floor. ${floorPrice} is the lowest price that meets it.`, true);
  }
  if (i.unitsPrev4w >= 8 && i.units4w >= i.unitsPrev4w * 1.3) {
    const target = r2(i.price * 1.02);
    if (i.mrp === null || target <= i.mrp)
      return done(
        target,
        'STRONG_DEMAND',
        `Sales rose ${Math.round((i.units4w / i.unitsPrev4w - 1) * 100)}% on the 4 weeks before; a 2% rise is within the MRP. The effect on sales is not predicted.`,
      );
  }
  if (i.unitsPrev4w >= 8 && i.units4w <= i.unitsPrev4w * 0.6 && i.onHand > 0) {
    const target = Math.max(floorPrice, r2(i.price * 0.97));
    if (target < i.price)
      return done(
        target,
        'SLOW_MOVING',
        `Sales fell ${Math.round((1 - i.units4w / i.unitsPrev4w) * 100)}% on the 4 weeks before and stock is held; a small cut stays above the floor. The effect on sales is not predicted.`,
      );
  }
  return done(null, 'NO_CHANGE', 'The price is within the MRP and above the floor margin, and demand is steady.');
}
