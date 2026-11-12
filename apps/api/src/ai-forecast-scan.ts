// M15 package C1 wiring (UC-381, UC-387, UC-270): the pieces that read other modules' public ports and feed M15's pure engines, used by both the HTTP controller and the scheduled pass.
// Nothing here writes to another module. The plan quota is read from M01 (entitlements) and stored in M15's own table, because M15 imports no other module.
import type { Tx } from '#kernel';
import { priceQualityCounts } from '#catalogue';
import { customerQualityCounts } from '#customer';
import { soldBetween, weeklyDemandByProduct } from '#inventory';
import { supplierQualityCounts } from '#procurement';
import { loadEntitlements } from '#platform';
import {
  BASELINE,
  dueShadows,
  effectiveMethod,
  forecastWith,
  latestShadowTarget,
  recordShadow,
  rollUpBranch,
  scoreCustomers,
  scorePrices,
  raiseRisks,
  saveQualitySnapshot,
  scoreShadow,
  scoreSuppliers,
  scoreDataQuality,
  syncPlanQuota,
} from '#ai';
import type { BranchStockQuality, SourceScore } from '#ai';
import { has, stockAccess, today } from './ai-scan.ts';
import type { Who } from './ai-scan.ts';

export const PLAN_QUOTA_KEY = 'limit.ai_quota_units';

/**
 * Reads what the franchise's plan allows for AI (limit.ai_quota_units, counted as AI calls a month) and stores it for the quota check. A plan that does not define the key, or no plan at all,
 * means NO plan limit (the key was never set), not zero; an unlimited plan (null) is also no limit. The effective quota is then the lower of this and the franchise's own setting.
 */
export async function syncPlanQuotaFromPlan(tx: Tx) {
  const e = (await loadEntitlements(tx, tx.ctx.tenantId)).entitlements.get(PLAN_QUOTA_KEY);
  const limit = !e || e.kind !== 'LIMIT' || e.source === 'DEFAULT_DENY' || e.limit === undefined || e.limit === null ? null : e.limit;
  return syncPlanQuota(tx, limit);
}

/** The forecaster to hand to the reorder engine: only when an APPROVED promotion adopted a method for this product and branch. Otherwise undefined, and the engine uses the baseline. */
export async function adoptedForecaster(tx: Tx, skuId: string, branchId: string, history: readonly (number | null)[], asOf: string) {
  const m = await effectiveMethod(tx, skuId, branchId);
  if (m.method === BASELINE) return undefined;
  return (horizon: number): { method: string; values: number[] } | null => {
    const v = forecastWith(m.method, history, horizon, 52, asOf);
    return v === null ? null : { method: m.method, values: v };
  };
}

// ---- UC-381 quality ---------------------------------------------------------------------------------------------------------------------------------------------
/** Stock-history quality of one branch: the mean score of its best-selling products, with the weakest named. */
export async function branchStockQuality(tx: Tx, w: Who, branchId: string, branchName: string, limit = 40): Promise<BranchStockQuality> {
  const d = await weeklyDemandByProduct(tx, stockAccess(w), { branchId, periods: 52, limit });
  const items = d.items.map((p) => {
    const start = p.history.findIndex((x) => x !== null);
    const q = scoreDataQuality({ history: start < 0 ? [] : p.history.slice(start), onHand: p.onHand, reserved: p.reserved });
    return { skuId: p.skuId, skuName: p.skuName, score: q.score, usable: q.usableForForecast, issues: q.issues.map((i) => i.code) };
  });
  return rollUpBranch(branchId, branchName, items);
}
export interface OtherQuality {
  sources: SourceScore[];
  notScanned: string[];
}
/** Customers, prices and suppliers. A source the caller may not see is named in notScanned, never dropped silently. */
export async function otherSourcesQuality(tx: Tx, w: Who): Promise<OtherQuality> {
  const sources: SourceScore[] = [];
  const notScanned: string[] = [];
  if (has(w, 'customer.view')) sources.push(scoreCustomers(await customerQualityCounts(tx)));
  else notScanned.push('customers (needs customer.view)');
  if (has(w, 'inventory.value.view')) sources.push(scorePrices(await priceQualityCounts(tx)));
  else notScanned.push('prices (needs inventory.value.view, because a price below cost reveals the cost)');
  if (has(w, 'purchase.view')) sources.push(scoreSuppliers(await supplierQualityCounts(tx)));
  else notScanned.push('suppliers (needs purchase.view)');
  return { sources, notScanned };
}

// ---- UC-387 shadow ------------------------------------------------------------------------------------------------------------------------------------------------
export const CHALLENGER = 'gbm';
export interface ShadowRun {
  considered: number;
  recorded: number;
  skipped: number;
  scored: number;
}
/**
 * One shadow pass for a branch: for the best-selling products with enough own history, store the gradient-boosted challenger's forecast for the coming week next to the champion's (the
 * method in force: the approved one, else the baseline), one non-overlapping week at a time; then score every shadow week that is over, from the stock ledger. The forecast anyone sees is NOT
 * touched: the table and the reorder engine read effectiveMethod, which ignores shadow rows.
 */
export async function runShadow(tx: Tx, w: Who, branchId: string, limit = 20): Promise<ShadowRun> {
  const day = await today(tx);
  const d = await weeklyDemandByProduct(tx, stockAccess(w), { branchId, periods: 60, limit });
  const out: ShadowRun = { considered: d.items.length, recorded: 0, skipped: 0, scored: 0 };
  for (const p of d.items) {
    const start = p.history.findIndex((x) => x !== null);
    const h = start < 0 ? [] : p.history.slice(start);
    const m = await effectiveMethod(tx, p.skuId, branchId);
    const champ = forecastWith(m.method, h, 1, 52, d.asOf);
    const chal = forecastWith(CHALLENGER, h, 1, 52, d.asOf);
    const last = await latestShadowTarget(tx, p.skuId, branchId, CHALLENGER);
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    if (
      champ === null ||
      chal === null ||
      m.method === CHALLENGER ||
      (last !== null && last > new Date(Date.parse(`${day}T00:00:00Z`) - 5 * 86_400_000).toISOString().slice(0, 10))
    ) {
      out.skipped++;
      continue;
    }
    const isNew = await recordShadow(tx, {
      skuId: p.skuId,
      branchId,
      madeOn: day,
      targetFrom: next,
      championMethod: m.method,
      championValue: champ[0] as number,
      challengerMethod: CHALLENGER,
      challengerValue: chal[0] as number,
    });
    if (isNew) out.recorded++;
    else out.skipped++;
  }
  for (const s of await dueShadows(tx, branchId, day)) {
    const sold = await soldBetween(tx, stockAccess(w), { skuId: s.skuId, branchId, from: s.targetFrom, to: s.targetTo });
    if (!sold.complete) continue;
    await scoreShadow(tx, s.id, sold.units, day);
    out.scored++;
  }
  return out;
}

// ---- scheduled work (UC-381 quality snapshots, UC-387 shadow) ---------------------------------------------------------------------------------------------------
/** What the scheduled quality job may read: the pass's system access plus the two permissions the price and supplier sources need (read only). */
export const qualityWho = (w: Who): Who => ({ ...w, perms: [...new Set([...w.perms, 'inventory.value.view', 'purchase.view', 'customer.view'])] });

const qualityRisk = (source: string, branchId: string | null, score: number, issues: string[]) => ({
  kind: 'DATA_QUALITY',
  severity: 'MEDIUM',
  subjectRef: source,
  branchId,
  title: `Data quality of ${source.toLowerCase().replace('_', ' ')} is poor (${score}/100)`,
  detail: { score, issues, link: '/ai/data-quality/dashboard' },
  dedupeKey: `DATA_QUALITY:${source}:${branchId ?? 'all'}`,
});
/** Stock-history quality of one branch for the day. A POOR score becomes a DATA_QUALITY signal in the risk register (shown to people who hold inventory.view). */
export async function qualityBranchWork(tx: Tx, w: Who, day: string, branch: { id: string; name: string }): Promise<Record<string, unknown>> {
  const q = await branchStockQuality(tx, qualityWho(w), branch.id, branch.name);
  if (q.score === null || q.band === null) return { source: 'STOCK_HISTORY', products: 0, score: null };
  await saveQualitySnapshot(tx, {
    source: 'STOCK_HISTORY',
    branchId: branch.id,
    takenOn: day,
    score: q.score,
    band: q.band,
    checked: q.products,
    detail: { usable: q.usable, poor: q.poor, worst: q.worst },
  });
  if (q.band === 'POOR')
    await raiseRisks(tx, [
      qualityRisk(
        'STOCK_HISTORY',
        branch.id,
        q.score,
        q.worst.flatMap((x) => x.issues),
      ),
    ]);
  return { source: 'STOCK_HISTORY', products: q.products, score: q.score, band: q.band };
}
/** Customers, prices and suppliers for the day (franchise-wide, so one run with no branch). */
export async function qualityFranchiseWork(tx: Tx, w: Who, day: string): Promise<Record<string, unknown>> {
  const o = await otherSourcesQuality(tx, qualityWho(w));
  const done: Record<string, unknown> = {};
  for (const s of o.sources) {
    if (s.state !== 'OK' || s.score === null || s.band === null) {
      done[s.source] = s.reason;
      continue;
    }
    await saveQualitySnapshot(tx, {
      source: s.source,
      branchId: null,
      takenOn: day,
      score: s.score,
      band: s.band,
      checked: s.checked,
      detail: { issues: s.issues },
    });
    if (s.band === 'POOR')
      await raiseRisks(tx, [
        qualityRisk(
          s.source,
          null,
          s.score,
          s.issues.map((i) => i.code),
        ),
      ]);
    done[s.source] = s.score;
  }
  return { ...done, notScanned: o.notScanned };
}
