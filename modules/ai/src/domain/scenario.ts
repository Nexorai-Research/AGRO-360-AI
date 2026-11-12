// What-if scenarios (UC-378, SRC-210/215/243) and dry-run of an action (UC-384). Deterministic: the same inputs and the same versions give the same result, so a scenario can be repeated
// and checked. It only recomputes the reorder engine with changed assumptions; it never writes to a domain module. Variables the engine does not support are REFUSED, not ignored
// (D08): silently dropping "price +5%" would make the answer look like it included it.
import { DomainError } from '#kernel';
import { createHash } from 'node:crypto';
import { canonicalJson } from './approval.ts';
import { recommendReorder } from './reorder.ts';
import type { ReorderInput, ReorderResult } from './reorder.ts';

export const SCENARIO_VARIABLES = {
  leadTimeDeltaDays: { min: -30, max: 90, label: 'Supplier lead time changes by this many days' },
  safetyDeltaDays: { min: -30, max: 90, label: 'Safety days change by this many days' },
  demandChangePct: { min: -90, max: 300, label: 'Demand changes by this percent from now on' },
  purchaseQty: { min: 0, max: 1_000_000, label: 'This many units are bought and arrive with the lead time' },
  purchasePriceChangePct: { min: -50, max: 200, label: 'The purchase price changes by this percent (needs the product cost)' },
} as const;
export type ScenarioChanges = Partial<Record<keyof typeof SCENARIO_VARIABLES, number>>;

export function parseChanges(raw: unknown): ScenarioChanges {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new DomainError('AI_ARGS_INVALID', 'changes must be an object');
  const out: ScenarioChanges = {};
  for (const [k, v] of Object.entries(raw)) {
    const def = (SCENARIO_VARIABLES as Record<string, { min: number; max: number }>)[k];
    if (!def) throw new DomainError('AI_ARGS_INVALID', `unsupported variable ${k}; supported: ${Object.keys(SCENARIO_VARIABLES).join(', ')}`);
    if (typeof v !== 'number' || !Number.isFinite(v) || v < def.min || v > def.max)
      throw new DomainError('AI_ARGS_INVALID', `${k} must be a number from ${def.min} to ${def.max}`);
    (out as Record<string, number>)[k] = v;
  }
  if (Object.keys(out).length === 0) throw new DomainError('AI_ARGS_INVALID', 'give at least one change');
  return out;
}

export interface Outcome {
  state: ReorderResult['state'];
  reason: string | null;
  dailyDemand: number | null;
  daysOfCover: number | null;
  stockoutDate: string | null;
  /** Units the engine would ask to buy under these assumptions. */
  neededQuantity: number;
}
const outcome = (r: ReorderResult): Outcome => ({
  state: r.state,
  reason: r.reason,
  dailyDemand: r.dailyDemand,
  daysOfCover: r.daysOfCover,
  stockoutDate: r.stockoutDate,
  neededQuantity: r.quantity,
});

export interface ScenarioResult {
  /** Hash of the inputs and the changes: the same hash means the same question. */
  fingerprint: string;
  baseline: Outcome;
  scenario: Outcome;
  /** If purchaseQty was given: cover and stock-out date once that stock has arrived; null otherwise. */
  withPurchase: { arrivesOn: string; daysOfCover: number | null; stockoutDate: string | null; stillShort: number } | null;
  /** What the purchase costs at the usual unit cost and at the changed price; null when no quantity or no unit cost was given. */
  cost: { unitCost: number; scenarioUnitCost: number; baseline: number; scenario: number; difference: number } | null;
  assumptions: string[];
  /** Nothing is written by a scenario. */
  writes: 'NONE';
}
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function runScenario(base: ReorderInput, changes: ScenarioChanges, opts: { unitCost?: number | null } = {}): ScenarioResult {
  const unitCost = opts.unitCost ?? null;
  if (changes.purchasePriceChangePct !== undefined && (unitCost === null || !(unitCost > 0)))
    throw new DomainError(
      'AI_ARGS_INVALID',
      'purchasePriceChangePct needs the product unit cost, which is not known here; use /ai/scenarios/product with purchase access',
    );
  const f = 1 + (changes.demandChangePct ?? 0) / 100;
  const lead = Math.max(0, base.leadTimeDays + (changes.leadTimeDeltaDays ?? 0));
  const safety = Math.max(0, base.safetyDays + (changes.safetyDeltaDays ?? 0));
  const baseline = recommendReorder(base);
  const scenarioInput: ReorderInput = { ...base, history: base.history.map((x) => (x === null ? null : x * f)), leadTimeDays: lead, safetyDays: safety };
  const scenario = recommendReorder(scenarioInput);
  const assumptions = Object.entries(changes).map(([k, v]) => `${SCENARIO_VARIABLES[k as keyof typeof SCENARIO_VARIABLES].label}: ${v}`);
  let withPurchase: ScenarioResult['withPurchase'] = null;
  if (changes.purchaseQty !== undefined && scenario.dailyDemand !== null && scenario.state !== 'INSUFFICIENT_DATA') {
    const free = base.onHand - base.reserved;
    const arrives = addDays(base.today, lead);
    // Stock before arrival must last the lead time; after arrival the purchase and the open orders are added.
    const total = free + base.onOrder + changes.purchaseQty;
    const cover = scenario.dailyDemand > 0 ? Math.round((total / scenario.dailyDemand) * 1000) / 1000 : null;
    const need = scenario.dailyDemand * (lead + safety);
    withPurchase = {
      arrivesOn: arrives,
      daysOfCover: cover,
      stockoutDate: cover === null ? null : addDays(base.today, Math.floor(cover)),
      stillShort: Math.max(0, Math.round((need - total) * 1000) / 1000),
    };
    if (scenario.dailyDemand > 0 && free / scenario.dailyDemand < lead)
      assumptions.push(`Stock on hand runs out before the purchase arrives (${lead} days); sales are lost in between.`);
  }
  let cost: ScenarioResult['cost'] = null;
  if (unitCost !== null && unitCost > 0 && changes.purchaseQty !== undefined) {
    const sc = unitCost * (1 + (changes.purchasePriceChangePct ?? 0) / 100);
    const r2 = (n: number): number => Math.round(n * 100) / 100;
    cost = {
      unitCost: r2(unitCost),
      scenarioUnitCost: r2(sc),
      baseline: r2(unitCost * changes.purchaseQty),
      scenario: r2(sc * changes.purchaseQty),
      difference: r2((sc - unitCost) * changes.purchaseQty),
    };
  } else if (changes.purchasePriceChangePct !== undefined)
    assumptions.push('A price change was given without a purchase quantity: it changes no stock result, so no cost is shown.');
  const fingerprint = createHash('sha256')
    .update(canonicalJson(unitCost === null ? { base, changes } : { base, changes, unitCost }))
    .digest('hex')
    .slice(0, 16);
  return { fingerprint, baseline: outcome(baseline), scenario: outcome(scenario), withPurchase, cost, assumptions, writes: 'NONE' };
}
