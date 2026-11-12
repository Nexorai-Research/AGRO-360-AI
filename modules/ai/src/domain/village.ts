// Village-level demand (UC-251 SRC-203, UC-252 SRC-208). A village is shown only when enough different customers and bills stand behind it, so that no individual can be picked out of the
// figures: fewer than 5 customers or fewer than 10 bills and the village is left out. Nothing here carries a customer id or name. To keep a left-out village from being worked out by
// subtraction, no franchise total is printed next to the villages and shares are shares OF THE VILLAGES SHOWN. Pure.
export const MIN_CUSTOMERS = 5;
export const MIN_BILLS = 10;

/** One village as the sales view groups it: counts of DIFFERENT customers and bills, and the units. */
export interface VillageRow {
  village: string;
  units: number;
  customers: number;
  bills: number;
}
export interface VillageShown {
  village: string;
  units: number;
  customers: number;
  bills: number;
  /** Share of the units of the villages shown (not of the franchise total). */
  sharePct: number;
}
export interface VillageDemand {
  villages: VillageShown[];
  /** How many villages were left out for being too small; no figure about them is given. */
  suppressedVillages: number;
  rule: string;
}
export const SUPPRESSION_RULE = `a village is shown only with at least ${MIN_CUSTOMERS} different customers and ${MIN_BILLS} bills; smaller villages are left out so that no individual can be identified`;

export function suppressVillages(rows: readonly VillageRow[], min: { customers?: number; bills?: number } = {}): VillageDemand {
  // The rule can be made stricter by the caller, never looser.
  const mc = Math.max(MIN_CUSTOMERS, min.customers ?? MIN_CUSTOMERS);
  const mb = Math.max(MIN_BILLS, min.bills ?? MIN_BILLS);
  const shown = rows.filter((r) => r.customers >= mc && r.bills >= mb && r.units > 0);
  const suppressed = rows.length - shown.length;
  const total = shown.reduce((s, r) => s + r.units, 0);
  return {
    villages: shown
      .map((r) => ({
        village: r.village,
        units: Math.round(r.units * 100) / 100,
        customers: r.customers,
        bills: r.bills,
        sharePct: total === 0 ? 0 : Math.round((r.units / total) * 1000) / 10,
      }))
      .sort((a, b) => b.units - a.units || a.village.localeCompare(b.village)),
    suppressedVillages: suppressed,
    rule: SUPPRESSION_RULE,
  };
}

export interface VillageEstimate {
  village: string;
  expected: number;
  low: number | null;
  high: number | null;
  sharePct: number;
}
/** Splits an expected demand among the villages shown by their share of the same window last year. The split adds up to the expected demand of the villages shown, not of the whole branch. */
export function villageEstimate(expected: number, low: number | null, high: number | null, last: VillageDemand): VillageEstimate[] {
  const r1 = (n: number): number => Math.round(n * 10) / 10;
  return last.villages.map((v) => ({
    village: v.village,
    sharePct: v.sharePct,
    expected: r1((expected * v.sharePct) / 100),
    low: low === null ? null : r1((low * v.sharePct) / 100),
    high: high === null ? null : r1((high * v.sharePct) / 100),
  }));
}
