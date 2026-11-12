// UC-G12 crop distribution heatmap and predicted shortage. Pure and deterministic. The heatmap is area (acres) of active crop plans per village and crop; villages with fewer than 5 customers
// are left out (same privacy rule as UC-251). The shortage list compares expected demand with stock on hand plus open purchase orders, per branch and product. Demand = area x the franchise's own
// requirement factor (units per acre in a window of days after sowing); a factor window is spread evenly over its days, so a window that is only partly inside the horizon counts only its share.
// With no factor set the answer says so and makes no number up. Not a forecast of sales: it is the stated need of the crops that are already planned.
import { MIN_CUSTOMERS } from './village.ts';

export interface CropCell {
  village: string;
  crop: string;
  acres: number;
  plans: number;
}
export interface HeatCell {
  crop: string;
  acres: number;
  plans: number;
  /** 0 to 1: acres / the largest cell shown, for the colour. */
  intensity: number;
}
export interface HeatRow {
  village: string;
  totalAcres: number;
  cells: HeatCell[];
}
export interface CropHeatmap {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  crops: string[];
  rows: HeatRow[];
  maxAcres: number;
  suppressedVillages: number;
  rule: string;
}
export const HEATMAP_RULE = `a village is shown only with at least ${MIN_CUSTOMERS} customers who have a crop plan; smaller villages are left out so that no farmer can be identified`;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const kk = (s: string): string => s.trim().toLowerCase();

export function cropHeatmap(cells: readonly CropCell[], villageCustomers: readonly { village: string; customers: number }[]): CropHeatmap {
  const ok = new Set(villageCustomers.filter((v) => v.customers >= MIN_CUSTOMERS).map((v) => kk(v.village)));
  const suppressed = new Set(villageCustomers.filter((v) => v.customers < MIN_CUSTOMERS).map((v) => kk(v.village))).size;
  const shown = cells.filter((c) => ok.has(kk(c.village)) && c.acres > 0);
  if (shown.length === 0)
    return {
      state: 'INSUFFICIENT_DATA',
      reason: 'no village has enough customers with crop plans to be shown',
      crops: [],
      rows: [],
      maxAcres: 0,
      suppressedVillages: suppressed,
      rule: HEATMAP_RULE,
    };
  const cropTotals = new Map<string, number>();
  for (const c of shown) cropTotals.set(kk(c.crop), (cropTotals.get(kk(c.crop)) ?? 0) + c.acres);
  const names = new Map(shown.map((c) => [kk(c.crop), c.crop]));
  const crops = [...cropTotals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => names.get(k)!);
  const max = Math.max(...shown.map((c) => c.acres));
  const byVillage = new Map<string, HeatRow>();
  for (const c of shown) {
    const row = byVillage.get(kk(c.village)) ?? { village: c.village, totalAcres: 0, cells: [] };
    row.totalAcres += c.acres;
    row.cells.push({ crop: c.crop, acres: r2(c.acres), plans: c.plans, intensity: r3(c.acres / max) });
    byVillage.set(kk(c.village), row);
  }
  const rows = [...byVillage.values()]
    .map((r) => ({
      ...r,
      totalAcres: r2(r.totalAcres),
      cells: crops.map((cn) => r.cells.find((x) => kk(x.crop) === kk(cn)) ?? { crop: cn, acres: 0, plans: 0, intensity: 0 }),
    }))
    .sort((a, b) => b.totalAcres - a.totalAcres || a.village.localeCompare(b.village));
  return { state: 'OK', reason: null, crops, rows, maxAcres: r2(max), suppressedVillages: suppressed, rule: HEATMAP_RULE };
}

// ---- predicted shortage ----------------------------------------------------------------------------------------------------------------------------------------------
export interface ActivePlan {
  branchId: string;
  crop: string;
  /** YYYY-MM-DD */
  sowing: string;
  acres: number;
}
export interface RequirementFactor {
  crop: string;
  skuId: string;
  stage: string;
  fromDas: number;
  toDas: number;
  unitsPerAcre: number;
}
export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';
export interface ShortageRow {
  branchId: string;
  skuId: string;
  demand: number;
  demandInLead: number;
  onHand: number;
  onOrder: number;
  /** demand - on hand - on order; positive = a shortage. */
  gap: number;
  /** Need that falls before a new order placed today could arrive, not covered by stock and open orders. */
  shortBeforeArrival: number;
  status: 'SHORT' | 'COVERED';
  plans: number;
  confidence: Confidence;
  stages: string[];
  explanation: string;
}
export interface ShortageReport {
  state: 'OK' | 'NO_FACTORS' | 'INSUFFICIENT_DATA';
  reason: string | null;
  horizonDays: number;
  leadDays: number;
  rows: ShortageRow[];
  method: string;
}
export const SHORTAGE_METHOD =
  'Demand = acres of each active crop plan x your units-per-acre factor for the days after sowing the plan will be in during the horizon (a window is spread evenly over its days). Shortage = demand - stock on hand - open purchase orders. Confidence: HIGH from 10 plans behind the figure, MEDIUM from 3, else LOW. It is the stated need of crops already planned, not a sales forecast.';

const DAY = 86_400_000;
const dayNo = (iso: string): number => Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY);
const overlap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0) + 1);

export function predictShortage(i: {
  today: string;
  horizonDays: number;
  leadDays: number;
  plans: readonly ActivePlan[];
  factors: readonly RequirementFactor[];
  /** keyed `${branchId}|${skuId}` */
  onHand: ReadonlyMap<string, number>;
  onOrder: ReadonlyMap<string, number>;
}): ShortageReport {
  const base = { horizonDays: i.horizonDays, leadDays: i.leadDays, method: SHORTAGE_METHOD };
  if (i.factors.length === 0)
    return { ...base, state: 'NO_FACTORS', reason: 'no crop requirement factors are set; the franchise admin enters them under Crop map', rows: [] };
  if (i.plans.length === 0) return { ...base, state: 'INSUFFICIENT_DATA', reason: 'there are no active crop plans to work from', rows: [] };
  const t = dayNo(i.today);
  const h1 = t + i.horizonDays - 1;
  const l1 = t + Math.min(i.leadDays, i.horizonDays) - 1;
  interface Acc {
    branchId: string;
    skuId: string;
    demand: number;
    lead: number;
    plans: Set<number>;
    stages: Set<string>;
  }
  const acc = new Map<string, Acc>();
  i.plans.forEach((p, idx) => {
    const s0 = dayNo(p.sowing);
    for (const f of i.factors) {
      if (kk(f.crop) !== kk(p.crop)) continue;
      const w0 = s0 + f.fromDas;
      const w1 = s0 + f.toDas;
      const len = w1 - w0 + 1;
      const need = f.unitsPerAcre * p.acres;
      const inH = overlap(w0, w1, t, h1);
      if (inH === 0) continue;
      const key = `${p.branchId}|${f.skuId}`;
      const a = acc.get(key) ?? { branchId: p.branchId, skuId: f.skuId, demand: 0, lead: 0, plans: new Set<number>(), stages: new Set<string>() };
      a.demand += (need * inH) / len;
      a.lead += (need * overlap(w0, w1, t, l1)) / len;
      a.plans.add(idx);
      a.stages.add(f.stage);
      acc.set(key, a);
    }
  });
  if (acc.size === 0) return { ...base, state: 'INSUFFICIENT_DATA', reason: 'no active crop plan needs a factor product inside the horizon', rows: [] };
  const rows: ShortageRow[] = [...acc.entries()].map(([key, a]) => {
    const hand = i.onHand.get(key) ?? 0;
    const order = i.onOrder.get(key) ?? 0;
    const gap = r2(a.demand - hand - order);
    const before = r2(Math.max(0, a.lead - hand - order));
    const n = a.plans.size;
    const confidence: Confidence = n >= 10 ? 'HIGH' : n >= 3 ? 'MEDIUM' : 'LOW';
    const stages = [...a.stages].sort();
    return {
      branchId: a.branchId,
      skuId: a.skuId,
      demand: r2(a.demand),
      demandInLead: r2(a.lead),
      onHand: r2(hand),
      onOrder: r2(order),
      gap,
      shortBeforeArrival: before,
      status: gap > 0 ? 'SHORT' : 'COVERED',
      plans: n,
      confidence,
      stages,
      explanation:
        `${n} crop plans need ${r2(a.demand)} in the next ${i.horizonDays} days (${stages.join(', ')}); stock ${r2(hand)} and open orders ${r2(order)} leave ${gap > 0 ? `a shortage of ${gap}` : `${r2(-gap)} to spare`}. ${
          before > 0 ? `${before} of the need falls within ${i.leadDays} days, before a new order placed today could arrive.` : ''
        }`.trim(),
    };
  });
  rows.sort((a, b) => b.gap - a.gap || a.branchId.localeCompare(b.branchId) || a.skuId.localeCompare(b.skuId));
  return { ...base, state: 'OK', reason: null, rows };
}
