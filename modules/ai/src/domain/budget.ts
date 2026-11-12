// Procurement budget scenario across products and cash (UC-378). Takes the open reorder recommendations, ranks them by how soon the product runs out (then by margin) and funds them until the
// purchase budget or the cash headroom is reached. It shows what is NOT funded and the stock-out risk that leaves. Deterministic and read-only: it buys nothing and drafts nothing (a person
// still approves each recommendation as usual). Variables it does not support are REFUSED, never ignored (D08).
import { DomainError } from '#kernel';
import { createHash } from 'node:crypto';
import { canonicalJson } from './approval.ts';

export const BUDGET_VARIABLES = {
  budget: { min: 0, max: 1_000_000_000, label: 'Total purchase budget' },
  useCash: { label: 'Also limit by the cash headroom of the books (cash now, less the owner buffer, at the lowest point of the next 30 days)' },
  priceChangePct: { min: -50, max: 200, label: 'Purchase prices change by this percent, for every product' },
  demandMix: { label: 'Demand change in percent per product: {productId: percent, ...}' },
} as const;
export interface BudgetInputs {
  budget: number | null;
  useCash: boolean;
  priceChangePct: number;
  demandMix: Record<string, number>;
}
export function parseBudgetInputs(raw: unknown): BudgetInputs {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new DomainError('AI_ARGS_INVALID', 'the scenario must be an object');
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (!(k in BUDGET_VARIABLES)) throw new DomainError('AI_ARGS_INVALID', `unsupported variable ${k}; supported: ${Object.keys(BUDGET_VARIABLES).join(', ')}`);
  const num = (k: 'budget' | 'priceChangePct'): number | undefined => {
    const v = o[k];
    if (v === undefined || v === null) return undefined;
    const d = BUDGET_VARIABLES[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < d.min || v > d.max)
      throw new DomainError('AI_ARGS_INVALID', `${k} must be a number from ${d.min} to ${d.max}`);
    return v;
  };
  const budget = num('budget') ?? null;
  const useCash = o.useCash === undefined ? false : o.useCash;
  if (typeof useCash !== 'boolean') throw new DomainError('AI_ARGS_INVALID', 'useCash must be true or false');
  if (budget === null && !useCash)
    throw new DomainError('AI_ARGS_INVALID', 'give a budget, or set useCash to true, or both: without a limit there is nothing to fund against');
  const mix: Record<string, number> = {};
  if (o.demandMix !== undefined) {
    if (typeof o.demandMix !== 'object' || o.demandMix === null || Array.isArray(o.demandMix))
      throw new DomainError('AI_ARGS_INVALID', 'demandMix must be an object of product id to percent');
    for (const [k, v] of Object.entries(o.demandMix)) {
      if (!/^[0-9a-f-]{36}$/i.test(k)) throw new DomainError('AI_ARGS_INVALID', `demandMix: ${k} is not a product id`);
      if (typeof v !== 'number' || !Number.isFinite(v) || v < -90 || v > 300)
        throw new DomainError('AI_ARGS_INVALID', 'demandMix percent must be a number from -90 to 300');
      mix[k.toLowerCase()] = v;
    }
  }
  return { budget, useCash, priceChangePct: num('priceChangePct') ?? 0, demandMix: mix };
}

/** One open reorder recommendation with what is known about it. `unitCost` null = no purchase rate on record, so it cannot be priced. */
export interface BudgetCandidate {
  recommendationId: string;
  skuId: string;
  skuName: string;
  branchId: string;
  quantity: number;
  unitCost: number | null;
  sellingPrice: number | null;
  /** Days until the stock-out the recommendation was made for; null = unknown. */
  daysOfCover: number | null;
  leadTimeDays: number;
  safetyDays: number;
  dailyDemand: number | null;
}
export interface BudgetLine {
  recommendationId: string;
  skuId: string;
  skuName: string;
  branchId: string;
  wantedQty: number;
  fundedQty: number;
  unitCost: number | null;
  cost: number;
  marginPct: number | null;
  daysOfCover: number | null;
  status: 'FUNDED' | 'PARTIAL' | 'NOT_FUNDED' | 'NOT_PRICED' | 'NOT_NEEDED';
  /** What the shortfall means for the shelf. */
  risk: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';
  riskNote: string;
}
export interface BudgetResult {
  fingerprint: string;
  limit: { budget: number | null; cashHeadroom: number | null; applied: number; bindingLimit: 'BUDGET' | 'CASH' };
  wanted: number;
  funded: number;
  remaining: number;
  lines: BudgetLine[];
  notFunded: BudgetLine[];
  assumptions: string[];
  writes: 'NONE';
}
const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Stock-out risk of a shortfall: how long the product lasts against the time a new order takes to arrive (lead time) and the safety days. */
function riskOf(cover: number | null, lead: number, safety: number, short: boolean): { risk: BudgetLine['risk']; note: string } {
  if (!short) return { risk: 'NONE', note: 'fully funded' };
  if (cover === null) return { risk: 'MEDIUM', note: 'days of cover are not known, so the stock-out date cannot be given' };
  if (cover <= lead)
    return {
      risk: 'HIGH',
      note: `stock lasts about ${r2(cover)} days, less than the ${lead}-day lead time: it will run out before an order placed now could arrive`,
    };
  if (cover <= lead + safety) return { risk: 'MEDIUM', note: `stock lasts about ${r2(cover)} days, inside the lead time plus ${safety} safety days` };
  return { risk: 'LOW', note: `stock lasts about ${r2(cover)} days, beyond the lead time and safety days; the order can wait for the next budget` };
}

export function fundBudget(
  candidates: readonly BudgetCandidate[],
  inputs: BudgetInputs,
  cashHeadroom: number | null,
  extraAssumptions: readonly string[] = [],
): BudgetResult {
  if (inputs.useCash && cashHeadroom === null)
    throw new DomainError('AI_ARGS_INVALID', 'the cash headroom is not available (no cash or bank account in the books)');
  const caps: { v: number; which: 'BUDGET' | 'CASH' }[] = [];
  if (inputs.budget !== null) caps.push({ v: inputs.budget, which: 'BUDGET' });
  if (inputs.useCash && cashHeadroom !== null) caps.push({ v: Math.max(0, cashHeadroom), which: 'CASH' });
  const bind = caps.reduce((a, b) => (b.v < a.v ? b : a));
  const assumptions = [
    ...extraAssumptions,
    'Products are funded in order of days of cover (soonest to run out first), then by margin; a product that does not fit in the money left is funded for as many whole units as fit.',
    'A draft requisition is NOT made by this scenario; each funded recommendation is still approved by a person as usual.',
  ];
  if (inputs.priceChangePct !== 0) assumptions.push(`Purchase prices are changed by ${inputs.priceChangePct}% for every product.`);
  const f = (p: number): number => 1 + p / 100;
  const prepared = candidates.map((c) => {
    const mix = inputs.demandMix[c.skuId.toLowerCase()];
    const dem = mix === undefined ? 1 : f(mix);
    let qty = c.quantity;
    let cover = c.daysOfCover;
    if (mix !== undefined) {
      if (c.dailyDemand !== null && c.dailyDemand > 0) {
        // stock position = what the recommendation covers less its quantity; a different demand changes both the need and the cover
        const position = c.dailyDemand * (c.leadTimeDays + c.safetyDays) - c.quantity;
        qty = Math.max(0, Math.round(c.dailyDemand * dem * (c.leadTimeDays + c.safetyDays) - position));
        cover = cover === null ? null : cover / dem;
      } else assumptions.push(`${c.skuName}: the demand change was not applied because the recommendation has no daily demand.`);
    }
    const unit = c.unitCost === null ? null : c.unitCost * f(inputs.priceChangePct);
    const margin = unit !== null && c.sellingPrice !== null && c.sellingPrice > 0 ? ((c.sellingPrice - unit) / c.sellingPrice) * 100 : null;
    return { c, qty, cover, unit, margin };
  });
  if (Object.keys(inputs.demandMix).length > 0)
    assumptions.push(
      "A demand change re-sizes the quantity from the recommendation's own daily demand, lead time and safety days; pack-size and minimum-order rounding are not applied again.",
    );
  prepared.sort(
    (a, b) =>
      (a.cover ?? Infinity) - (b.cover ?? Infinity) ||
      (b.margin ?? -Infinity) - (a.margin ?? -Infinity) ||
      a.c.recommendationId.localeCompare(b.c.recommendationId),
  );
  let left = bind.v;
  let wanted = 0;
  const lines: BudgetLine[] = [];
  for (const p of prepared) {
    const base = {
      recommendationId: p.c.recommendationId,
      skuId: p.c.skuId,
      skuName: p.c.skuName,
      branchId: p.c.branchId,
      wantedQty: p.qty,
      unitCost: p.unit === null ? null : r2(p.unit),
      marginPct: p.margin === null ? null : r2(p.margin),
      daysOfCover: p.cover === null ? null : r2(p.cover),
    };
    if (p.qty <= 0) {
      lines.push({ ...base, fundedQty: 0, cost: 0, status: 'NOT_NEEDED', risk: 'NONE', riskNote: 'with this demand the product no longer needs an order' });
      continue;
    }
    if (p.unit === null) {
      const rk = riskOf(p.cover, p.c.leadTimeDays, p.c.safetyDays, true);
      lines.push({
        ...base,
        fundedQty: 0,
        cost: 0,
        status: 'NOT_PRICED',
        risk: rk.risk,
        riskNote: `no purchase rate on record, so it cannot be priced or funded. ${rk.note}`,
      });
      continue;
    }
    const full = p.qty * p.unit;
    wanted += full;
    const funded = full <= left + 1e-9 ? p.qty : Math.max(0, Math.floor(left / p.unit));
    const cost = funded * p.unit;
    left -= cost;
    const status: BudgetLine['status'] = funded >= p.qty ? 'FUNDED' : funded > 0 ? 'PARTIAL' : 'NOT_FUNDED';
    const rk = riskOf(p.cover, p.c.leadTimeDays, p.c.safetyDays, funded < p.qty);
    lines.push({
      ...base,
      fundedQty: funded,
      cost: r2(cost),
      status,
      risk: rk.risk,
      riskNote: funded < p.qty ? `${p.qty - funded} of ${p.qty} units unfunded. ${rk.note}` : rk.note,
    });
  }
  const funded = r2(lines.reduce((s, l) => s + l.cost, 0));
  const fingerprint = createHash('sha256').update(canonicalJson({ candidates, inputs, cashHeadroom })).digest('hex').slice(0, 16);
  return {
    fingerprint,
    limit: { budget: inputs.budget, cashHeadroom: cashHeadroom === null ? null : r2(cashHeadroom), applied: r2(bind.v), bindingLimit: bind.which },
    wanted: r2(wanted),
    funded,
    remaining: r2(bind.v - funded),
    lines,
    notFunded: lines.filter((l) => l.status === 'NOT_FUNDED' || l.status === 'PARTIAL' || l.status === 'NOT_PRICED'),
    assumptions,
    writes: 'NONE',
  };
}
