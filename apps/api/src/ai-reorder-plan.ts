// The reorder basket (UC-253): the products of a branch that are about to run out, each with the supplier that suits it, cut to what can be sold before it expires, and the whole basket cut to the
// franchise's reorder budget with the shortfall shown. The scheduled pass proposes the funded lines each day. A proposal is only a recommendation waiting for a person: nothing is ordered.
// Reads the other modules through their public ports under the access of `Who` (a person, or the system itself for the scheduled run).
import type { Tx } from '#kernel';
import { log } from '#observability';
import { aiProductFacts } from '#catalogue';
import { weeklyDemandByProduct } from '#inventory';
import { leadDaysForProduct, onOrderQty, supplierOptions } from '#procurement';
import {
  KIND_REORDER,
  MODEL_VERSION,
  chooseSupplier,
  claimProposalRun,
  finishProposalRun,
  fitBudget,
  getActionSetting,
  logInvocation,
  notify,
  recommendReorder,
  releaseProposalRun,
  shelfLifeCap,
  storeRecommendation,
} from '#ai';
import type { Basket, BasketLine, FundedLine, ReorderResult, ShelfLifeResult, SupplierChoice } from '#ai';
import { stockAccess, today } from './ai-scan.ts';
import type { Who } from './ai-scan.ts';

/** A product is "about to run out" when its stock lasts no longer than this many days (the reorder engine decides whether to buy). */
export const DEFAULT_HORIZON_DAYS = 30;
/** At most this many proposals a day per branch, so the inbox is not flooded. */
export const MAX_PROPOSALS_PER_BRANCH = 20;

export interface PlannedLine extends FundedLine {
  supplier: SupplierChoice;
  shelf: ShelfLifeResult;
  forecast: {
    method: string | null;
    dailyDemand: number | null;
    stockoutDate: string | null;
    confidence: number | null;
    leadTimeDays: number;
    safetyDays: number;
    onOrder: number;
    onHand: number;
  };
}
export interface BasketPlan {
  branchId: string;
  asOf: string;
  horizonDays: number;
  basket: Omit<Basket, 'lines'>;
  lines: PlannedLine[];
  /** Products that were about to run out but get no line, and why (cut to nothing by the shelf life, or not enough data). */
  skipped: { skuId: string; skuName: string; reason: string }[];
  assumptions: string[];
}

export async function planReorderBasket(tx: Tx, w: Who, branchId: string, opts: { horizonDays?: number } = {}): Promise<BasketPlan> {
  const day = await today(tx);
  const horizon = opts.horizonDays ?? DEFAULT_HORIZON_DAYS;
  const demand = await weeklyDemandByProduct(tx, stockAccess(w), { branchId, periods: 60, limit: 40 });
  const skipped: BasketPlan['skipped'] = [];
  interface Cand {
    skuId: string;
    skuName: string;
    result: ReorderResult;
    leadTimeDays: number;
    safetyDays: number;
    onOrder: number;
    onHand: number;
  }
  const cands: Cand[] = [];
  for (const p of demand.items) {
    const start = p.history.findIndex((x) => x !== null);
    const history = start < 0 ? [] : p.history.slice(start);
    const base = { history, periodDays: 7, onHand: p.onHand, reserved: p.reserved, onOrder: 0, leadTimeDays: 7, safetyDays: 3, today: day };
    let result = recommendReorder(base);
    if (result.state !== 'RECOMMEND' || (result.daysOfCover !== null && result.daysOfCover > horizon)) continue;
    // close to running out: count what is already on its way and the supplier's real lead time
    const open = await onOrderQty(tx, p.skuId, branchId);
    const lead = (await leadDaysForProduct(tx, p.skuId))?.days ?? 7;
    const onOrder = Number(open.purchaseOrders) + Number(open.requisitions);
    result = recommendReorder({ ...base, onOrder, leadTimeDays: lead });
    if (result.state !== 'RECOMMEND') continue;
    cands.push({ skuId: p.skuId, skuName: p.skuName, result, leadTimeDays: lead, safetyDays: 3, onOrder, onHand: p.onHand });
  }
  const facts = new Map(
    (
      await aiProductFacts(
        tx,
        cands.map((c) => c.skuId),
      )
    ).map((f) => [f.skuId, f]),
  );
  const set = await getActionSetting(tx);
  const lines: BasketLine[] = [];
  const extra = new Map<string, { supplier: SupplierChoice; shelf: ShelfLifeResult; cand: Cand }>();
  for (const c of cands) {
    const months = facts.get(c.skuId)?.shelfLifeMonths ?? null;
    const shelf = shelfLifeCap({
      quantity: c.result.quantity,
      dailyDemand: c.result.dailyDemand ?? 0,
      shelfLifeDays: months === null ? null : months * 30,
      leadTimeDays: c.leadTimeDays,
      onHand: c.onHand,
      onOrder: c.onOrder,
    });
    if (shelf.state === 'NOT_NEEDED') {
      skipped.push({ skuId: c.skuId, skuName: c.skuName, reason: shelf.note });
      continue;
    }
    const supplier = chooseSupplier(await supplierOptions(tx, c.skuId, w.scope), c.result.daysOfCover);
    lines.push({
      skuId: c.skuId,
      skuName: c.skuName,
      branchId,
      quantity: shelf.quantity,
      unitCost: supplier.chosen ? (supplier.chosen.avgRate ?? supplier.chosen.lastRate) : null,
      daysOfCover: c.result.daysOfCover,
    });
    extra.set(c.skuId, { supplier, shelf, cand: c });
  }
  const basket = fitBudget(lines, set.reorderBudget);
  const planned: PlannedLine[] = basket.lines.map((l) => {
    const e = extra.get(l.skuId)!;
    return {
      ...l,
      supplier: e.supplier,
      shelf: e.shelf,
      forecast: {
        method: e.cand.result.method,
        dailyDemand: e.cand.result.dailyDemand,
        stockoutDate: e.cand.result.stockoutDate,
        confidence: e.cand.result.confidence,
        leadTimeDays: e.cand.leadTimeDays,
        safetyDays: e.cand.safetyDays,
        onOrder: e.cand.onOrder,
        onHand: e.cand.onHand,
      },
    };
  });
  const { lines: _lines, ...basketTotals } = basket;
  return {
    branchId,
    asOf: day,
    horizonDays: horizon,
    basket: basketTotals,
    lines: planned,
    skipped,
    assumptions: [
      `Products whose stock lasts ${horizon} days or less are considered; the reorder engine decides the quantity (lead time, safety stock, stock already on order).`,
      'The shelf life is taken from the product master and counted from the day the stock is received; a lot that arrives with less is not known here.',
      "The cost of a line is the chosen supplier's recent rate; a product with no supplier history has no cost and is not checked against the budget.",
    ],
  };
}

/** Stores the funded lines of a plan as reorder recommendations (T2). Lines already open are counted, not duplicated. Returns what was done. */
export async function proposeBasket(tx: Tx, plan: BasketPlan): Promise<{ created: string[]; alreadyOpen: number; notFunded: number }> {
  const created: string[] = [];
  let alreadyOpen = 0;
  let notFunded = 0;
  for (const l of plan.lines) {
    if (l.fundedQty <= 0 || l.status === 'COST_UNKNOWN' || l.status === 'UNFUNDED') {
      notFunded++;
      continue;
    }
    if (created.length + alreadyOpen >= MAX_PROPOSALS_PER_BRANCH) break;
    // a savepoint per line: an ALREADY_OPEN or a failed line undoes only itself
    await tx.query('SAVEPOINT ai_prop');
    try {
      const rec = await storeRecommendation(tx, {
        kind: KIND_REORDER,
        branchId: plan.branchId,
        subjectRef: l.skuId,
        tool: 'ai.reorder_basket',
        confidence: l.forecast.confidence,
        payload: {
          skuId: l.skuId,
          branchId: plan.branchId,
          quantity: String(l.fundedQty),
          leadTimeDays: l.forecast.leadTimeDays,
          safetyDays: l.forecast.safetyDays,
          dailyDemand: l.forecast.dailyDemand,
          stockoutDate: l.forecast.stockoutDate,
          method: l.forecast.method,
          neededBy: l.forecast.stockoutDate,
          ...(l.supplier.chosen ? { supplierId: l.supplier.chosen.supplierId } : {}),
        },
        evidence: [
          { source: 'ai.reorder_basket', asOf: plan.asOf, model: MODEL_VERSION },
          { shelfLife: l.shelf.note, state: l.shelf.state },
          { supplier: l.supplier.chosen ? l.supplier.chosen.why : l.supplier.reason },
          { budget: l.note, status: l.status, wantedQty: l.quantity, fundedQty: l.fundedQty },
        ],
      });
      await tx.query('RELEASE SAVEPOINT ai_prop');
      created.push(rec.id);
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT ai_prop');
      if (e instanceof Error && 'code' in e && (e as { code?: string }).code === 'ALREADY_OPEN') alreadyOpen++;
      else throw e;
    }
  }
  return { created, alreadyOpen, notFunded };
}

/**
 * The daily pass for one branch (UC-253 scheduled runs): plan the basket and propose the funded lines. Claimed once a branch and day (unless forced); runs in a savepoint; a failure gives the
 * claim back so the next pass tries again. The recommendations are only PROPOSALS awaiting a person; nothing is ordered, and a notice names no product, supplier or amount.
 */
export async function runReorderProposals(
  tx: Tx,
  w: Who,
  branch: { id: string; name: string },
  day: string,
  opts: { force?: boolean } = {},
): Promise<{ job: string; branchId: string; outcome: 'OK' | 'ERROR' | 'ALREADY_DONE'; detail?: Record<string, unknown> }> {
  const job = 'REORDER_PROPOSALS';
  const claimed = await claimProposalRun(tx, branch.id, day);
  if (!claimed && !opts.force) return { job, branchId: branch.id, outcome: 'ALREADY_DONE' };
  await tx.query('SAVEPOINT ai_proposals');
  try {
    const plan = await planReorderBasket(tx, w, branch.id);
    const r = await proposeBasket(tx, plan);
    const detail = {
      wanted: plan.lines.length,
      created: r.created.length,
      alreadyOpen: r.alreadyOpen,
      notFunded: r.notFunded,
      skipped: plan.skipped.length,
      budgetSet: plan.basket.budget !== null,
      shortfall: plan.basket.shortfallValue > 0,
    };
    let notices = 0;
    if (
      r.created.length > 0 &&
      (await notify(tx, {
        kind: 'DIGEST',
        severity: 'MEDIUM',
        title: `${branch.name}: ${r.created.length} reorder proposal${r.created.length === 1 ? '' : 's'} waiting for a person`,
        body: 'Products about to run out have a reorder proposal. Open the recommendations, check them, and approve or reject; nothing has been ordered.',
        link: '/ai/recommendations',
        branchId: branch.id,
        needsPermission: 'ai.recommendation.view',
        dedupeKey: `REORDER:${branch.id}:${day}`,
      }))
    )
      notices++;
    await tx.query('RELEASE SAVEPOINT ai_proposals');
    await finishProposalRun(tx, branch.id, day, { ...detail, notices });
    await logInvocation(tx, {
      tool: 'ai.job.reorder_proposals',
      outcome: 'OK',
      input: { branchId: branch.id, day },
      output: detail,
      summary: `REORDER_PROPOSALS ${JSON.stringify(detail).slice(0, 200)}`,
    });
    return { job, branchId: branch.id, outcome: 'OK', detail: { ...detail, notices } };
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT ai_proposals');
    const msg = e instanceof Error ? e.message : String(e);
    log('error', 'ai job failed', { job, branchId: branch.id, error: msg });
    if (claimed) await releaseProposalRun(tx, branch.id, day);
    return { job, branchId: branch.id, outcome: 'ERROR', detail: { error: msg.slice(0, 300) } };
  }
}
