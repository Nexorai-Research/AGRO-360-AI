// Reorder basket (UC-253): the shelf-life check, the supplier choice and the budget across many products. Pure. These rules only SHAPE a recommendation (a smaller quantity, a preferred
// supplier, a line left unfunded); they never create an order. Every number comes from the caller; where a fact is missing the answer says so and nothing is invented.

// ---- shelf life ---------------------------------------------------------------------------------------------------------------------------------------------
export interface ShelfLifeInput {
  quantity: number;
  /** Units sold per day at the branch. */
  dailyDemand: number;
  /** Shelf life of the product in days (from the product master); null = not recorded. */
  shelfLifeDays: number | null;
  leadTimeDays: number;
  onHand: number;
  onOrder: number;
  packSize?: number | undefined;
}
export interface ShelfLifeResult {
  state: 'OK' | 'TRIMMED' | 'NOT_NEEDED' | 'UNKNOWN';
  quantity: number;
  /** The most that can be sold before it expires; null when the shelf life is not recorded. */
  sellableBeforeExpiry: number | null;
  note: string;
}
/**
 * Do not order more than can be sold before it expires. New stock arrives after the lead time with (at best) the full shelf life, and it is sold AFTER the stock already held or ordered
 * (first expired, first out). So what can be sold from the new lot = demand x (shelf life - lead time) - what is still ahead of it when it arrives. The shelf life is assumed to be
 * counted from the day the stock is received; a supplier lot that arrives with less is not known here, and the note says so.
 */
export function shelfLifeCap(i: ShelfLifeInput): ShelfLifeResult {
  if (i.shelfLifeDays === null)
    return {
      state: 'UNKNOWN',
      quantity: i.quantity,
      sellableBeforeExpiry: null,
      note: 'The shelf life of this product is not recorded, so the quantity is not limited by expiry.',
    };
  const window = i.shelfLifeDays - i.leadTimeDays;
  const ahead = Math.max(0, i.onHand + i.onOrder - i.dailyDemand * i.leadTimeDays);
  let cap = Math.floor(Math.max(0, i.dailyDemand * Math.max(0, window) - ahead));
  if (i.packSize !== undefined && i.packSize > 1) cap = Math.floor(cap / i.packSize) * i.packSize;
  if (cap <= 0)
    return {
      state: 'NOT_NEEDED',
      quantity: 0,
      sellableBeforeExpiry: 0,
      note: `Nothing more can be sold before it expires: ${Math.round(ahead)} units are already ahead of it and the shelf life is ${i.shelfLifeDays} days.`,
    };
  if (i.quantity <= cap)
    return {
      state: 'OK',
      quantity: i.quantity,
      sellableBeforeExpiry: cap,
      note: `All ${i.quantity} units can be sold within the shelf life of ${i.shelfLifeDays} days.`,
    };
  return {
    state: 'TRIMMED',
    quantity: cap,
    sellableBeforeExpiry: cap,
    note: `Cut from ${i.quantity} to ${cap}: at ${round1(i.dailyDemand)} a day only ${cap} units can be sold within the shelf life of ${i.shelfLifeDays} days after the stock now held.`,
  };
}
const round1 = (n: number): number => Math.round(n * 10) / 10;

// ---- supplier choice ----------------------------------------------------------------------------------------------------------------------------------------
export interface SupplierOption {
  supplierId: string;
  supplierName: string;
  /** Rate on the most recent placed order for this product; null = never ordered from this supplier. */
  lastRate: number | null;
  /** Average rate of the last few orders. */
  avgRate: number | null;
  orders: number;
  /** Order date to first receipt, averaged over this supplier's received orders of the product; null when none was received. */
  observedLeadDays: number | null;
  statedLeadDays: number | null;
}
export interface SupplierChoice {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  chosen: (SupplierOption & { leadDays: number | null; why: string }) | null;
  /** The others, with why they ranked lower. */
  others: (SupplierOption & { leadDays: number | null; why: string })[];
}
/**
 * The supplier whose recent rate is lowest among those that can deliver in time. `daysUntilNeeded` is how long the shop can wait (days of cover left); a supplier whose lead time is longer
 * ranks after those that can make it, but is still chosen if nobody can (and the note says no supplier is fast enough). Only suppliers with a rate on record are considered.
 */
export function chooseSupplier(options: readonly SupplierOption[], daysUntilNeeded: number | null): SupplierChoice {
  const usable = options.filter((o) => o.lastRate !== null && o.orders > 0);
  if (usable.length === 0)
    return {
      state: 'INSUFFICIENT_DATA',
      reason: 'No supplier has a placed order for this product, so there is no rate or lead time to choose from.',
      chosen: null,
      others: [],
    };
  const rows = usable.map((o) => {
    const lead = o.observedLeadDays ?? o.statedLeadDays;
    return { ...o, leadDays: lead, late: daysUntilNeeded !== null && lead !== null && lead > daysUntilNeeded };
  });
  rows.sort(
    (a, b) =>
      Number(a.late) - Number(b.late) ||
      (a.avgRate ?? a.lastRate!) - (b.avgRate ?? b.lastRate!) ||
      (a.leadDays ?? 999) - (b.leadDays ?? 999) ||
      a.supplierName.localeCompare(b.supplierName),
  );
  const best = rows[0]!;
  const why = (r: (typeof rows)[number], isBest: boolean): string => {
    const rate = `rate ${r.avgRate ?? r.lastRate} (last ${r.lastRate}) over ${r.orders} order${r.orders === 1 ? '' : 's'}`;
    const lead = r.leadDays === null ? 'lead time not known' : `lead time ${r.leadDays} days${r.observedLeadDays !== null ? ' (observed)' : ' (as stated)'}`;
    const late = r.late ? '; too slow for the days of cover left' : '';
    const tag = isBest ? (best.late ? 'Chosen although no supplier is fast enough' : 'Lowest rate among suppliers that can deliver in time') : 'Ranked lower';
    return `${tag}: ${rate}; ${lead}${late}.`;
  };
  const strip = (r: (typeof rows)[number], isBest: boolean) => {
    const { late: _l, ...rest } = r;
    return { ...rest, why: why(r, isBest) };
  };
  return { state: 'OK', reason: null, chosen: strip(best, true), others: rows.slice(1).map((r) => strip(r, false)) };
}

// ---- budget across products -----------------------------------------------------------------------------------------------------------------------------------
export interface BasketLine {
  skuId: string;
  skuName: string;
  branchId: string;
  quantity: number;
  /** Expected cost per unit (the chosen supplier's rate, else the stock's average cost); null = unknown. */
  unitCost: number | null;
  /** Days of stock left; the most urgent product is funded first. */
  daysOfCover: number | null;
  packSize?: number | undefined;
  moq?: number | undefined;
}
export type FundStatus = 'FUNDED' | 'TRIMMED' | 'UNFUNDED' | 'COST_UNKNOWN';
export interface FundedLine extends BasketLine {
  fundedQty: number;
  cost: number | null;
  status: FundStatus;
  shortfallQty: number;
  shortfallValue: number | null;
  note: string;
}
export interface Basket {
  budget: number | null;
  wantedValue: number;
  fundedValue: number;
  /** What the budget could not cover (value of the quantity left out), shown to the person. */
  shortfallValue: number;
  lines: FundedLine[];
  /** Lines whose cost is unknown: they are not counted against the budget and are not funded by themselves while a budget is set. */
  unknownCost: number;
  note: string;
}
const r2 = (n: number): number => Math.round(n * 100) / 100;
/**
 * A franchise budget that trims a basket of reorder recommendations. The most urgent product (fewest days of cover) is funded first; a line that does not fit is cut down to what the rest
 * of the budget buys (whole packs, and not below the supplier minimum), or left out. The value left out is the shortfall and is shown, never hidden. No budget set = every line is funded.
 */
export function fitBudget(lines: readonly BasketLine[], budget: number | null): Basket {
  const order = [...lines].sort(
    (a, b) => (a.daysOfCover ?? Infinity) - (b.daysOfCover ?? Infinity) || a.skuName.localeCompare(b.skuName) || a.skuId.localeCompare(b.skuId),
  );
  let left = budget;
  let wanted = 0;
  let funded = 0;
  let short = 0;
  let unknown = 0;
  const out: FundedLine[] = [];
  for (const l of order) {
    if (l.unitCost === null) {
      unknown++;
      const free = budget === null;
      out.push({
        ...l,
        fundedQty: free ? l.quantity : 0,
        cost: null,
        status: free ? 'FUNDED' : 'COST_UNKNOWN',
        shortfallQty: free ? 0 : l.quantity,
        shortfallValue: null,
        note: free
          ? 'No budget is set, so the quantity stands (its cost is not known).'
          : 'The cost is not known, so it cannot be checked against the budget; a person decides.',
      });
      continue;
    }
    const want = r2(l.quantity * l.unitCost);
    wanted += want;
    if (left === null || want <= left + 1e-9) {
      if (left !== null) left = r2(left - want);
      funded += want;
      out.push({ ...l, fundedQty: l.quantity, cost: want, status: 'FUNDED', shortfallQty: 0, shortfallValue: 0, note: 'Within the budget.' });
      continue;
    }
    // does not fit: the whole packs the rest of the budget buys, not below the supplier minimum
    const step = l.packSize !== undefined && l.packSize > 1 ? l.packSize : 1;
    let q = l.unitCost > 0 ? Math.floor(left / l.unitCost / step) * step : 0;
    if (l.moq !== undefined && q < l.moq) q = 0;
    if (q >= 1) {
      const c = r2(q * l.unitCost);
      left = r2(left - c);
      funded += c;
      short += r2(want - c);
      out.push({
        ...l,
        fundedQty: q,
        cost: c,
        status: 'TRIMMED',
        shortfallQty: l.quantity - q,
        shortfallValue: r2(want - c),
        note: `Cut from ${l.quantity} to ${q} to stay within the budget; ${l.quantity - q} units (${r2(want - c)}) are left out.`,
      });
    } else {
      short += want;
      out.push({
        ...l,
        fundedQty: 0,
        cost: 0,
        status: 'UNFUNDED',
        shortfallQty: l.quantity,
        shortfallValue: want,
        note: `Left out: the budget left (${left}) does not buy a whole order of this product.`,
      });
    }
  }
  return {
    budget,
    wantedValue: r2(wanted),
    fundedValue: r2(funded),
    shortfallValue: r2(short),
    lines: out,
    unknownCost: unknown,
    note:
      budget === null
        ? 'No reorder budget is set for this franchise, so nothing was trimmed.'
        : short > 0
          ? `The budget ${budget} covers ${r2(funded)} of ${r2(wanted)}; ${r2(short)} is left out, most urgent products first.`
          : `The whole basket (${r2(wanted)}) is within the budget ${budget}.`,
  };
}

// ---- transfer cost (UC-386) ---------------------------------------------------------------------------------------------------------------------------------------
export interface TransferCost {
  state: 'OK' | 'NOT_SET';
  perUnit: number | null;
  total: number | null;
  /** Said with every figure: there is no distance data between branches, so the cost is the franchise's own cost per unit moved. */
  assumption: string;
}
export function transferCost(quantity: number, perUnit: number | null): TransferCost {
  const assumption =
    'There is no distance data between branches, so the cost is the franchise setting "transfer cost per unit" times the quantity; it is not a freight quote.';
  if (perUnit === null) return { state: 'NOT_SET', perUnit: null, total: null, assumption: assumption + ' The setting is not set, so no cost is shown.' };
  return { state: 'OK', perUnit, total: r2(quantity * perUnit), assumption };
}

// ---- where expiring stock can go (UC-263) -------------------------------------------------------------------------------------------------------------------
export interface BranchCapacity {
  branchId: string;
  branchName: string;
  onHand: number;
  reserved: number;
  dailyDemand: number;
}
export interface TransferTarget {
  toBranchId: string;
  toBranchName: string;
  /** How many of the at-risk units that branch can sell before the expiry date, after its own stock. */
  quantity: number;
  note: string;
}
/**
 * The other branch that can sell the most of an at-risk batch before it expires: its daily sales times the days left after the move (`transitDays`, assumed), less the free stock it already
 * holds. Null when no branch you can see sells it fast enough; the answer then says so instead of naming a branch that would only move the problem.
 */
export function pickTransferTarget(
  item: { branchId: string; atRiskQty: number; daysLeft: number },
  branches: readonly BranchCapacity[],
  transitDays = 3,
): TransferTarget | null {
  let best: TransferTarget | null = null;
  for (const b of branches) {
    if (b.branchId === item.branchId || b.dailyDemand <= 0) continue;
    const free = Math.max(0, b.onHand - b.reserved);
    const absorb = Math.floor(b.dailyDemand * Math.max(0, item.daysLeft - transitDays) - free);
    const q = Math.min(Math.floor(item.atRiskQty), absorb);
    if (q >= 1 && (best === null || q > best.quantity))
      best = {
        toBranchId: b.branchId,
        toBranchName: b.branchName,
        quantity: q,
        note: `${b.branchName} sells ${Math.round(b.dailyDemand * 10) / 10} a day and holds ${Math.round(free)} free, so it can sell about ${q} of them in the ${item.daysLeft - transitDays} days left after ${transitDays} days in transit (assumed).`,
      };
  }
  return best;
}
