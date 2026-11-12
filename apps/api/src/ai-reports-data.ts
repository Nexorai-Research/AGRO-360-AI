// Data side of the report assistant, the strategy drafts, the health score and the weekly insight (UC-250, 379, 380, 268). Every read goes through the owning module's public port under the access
// of `Who` (a signed-in person, or the system for the scheduled weekly run); nothing here writes to another module and the AI package is never called by them.
import type { Tx } from '#kernel';
import { listBranches } from '#org';
import { listProducts } from '#catalogue';
import { searchCustomers } from '#customer';
import type { ScopeWho } from '#customer';
import {
  inventoryReport,
  ownerDashboard,
  profitability,
  purchaseAnalysis,
  salesAnalysis,
  taxSummary,
  branchComparison,
  collectionEfficiency,
} from '#reporting';
import { weeklyDemandByProduct } from '#inventory';
import { accuracyHistory, buildStrategy, healthScore, recommendReorder, resolveName, riskSummary, scoreDataQuality, weeklyInsights } from '#ai';
import type { NameCandidate, NameRef, OpsHealth, ReportFacts, ReportPlan, StrategyDraft, StrategyInput, Weekly } from '#ai';
import { has, reportAccess, scanBranch, stockAccess, today } from './ai-scan.ts';
import type { Who } from './ai-scan.ts';
import {
  factsBranches,
  factsCollections,
  factsDashboard,
  factsExpiry,
  factsLowStock,
  factsProfit,
  factsPurchases,
  factsSales,
  factsSlow,
  factsStock,
  factsTax,
} from './ai-report-facts.ts';

export interface Filters {
  branchId?: string;
  productId?: string;
  customerId?: string;
}
const num = (v: string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number): string => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));

// ---- run a planned report under the caller's own access -----------------------------------------------------------------------------------------------------
/** Runs the one governed report a plan names and returns the facts a draft is written from. The caller has already been checked for the report's permission; the report applies its own masking (cost, customers). */
export async function runReport(tx: Tx, w: Who, plan: ReportPlan, f: Filters): Promise<ReportFacts> {
  const a = reportAccess(w);
  const p = plan.params;
  const branchId = f.branchId;
  const maskCustomers = !has(w, 'customer.view');
  const limit = p.limit ? Number(p.limit) : 10;
  const keepProduct = f.productId ? { id: f.productId, kind: 'product' as const } : undefined;
  const keepCustomer = f.customerId ? { id: f.customerId, kind: 'customer' as const } : undefined;
  switch (plan.report) {
    case 'sales': {
      const keep = keepProduct ?? keepCustomer;
      const r = await salesAnalysis(tx, a, { from: p.from, to: p.to, branchId, groupBy: keep ? keep.kind : p.groupBy, limit: keep ? 2000 : limit });
      return factsSales(r, keep, maskCustomers);
    }
    case 'purchases': {
      const r = await purchaseAnalysis(tx, a, {
        from: p.from,
        to: p.to,
        branchId,
        groupBy: keepProduct ? 'product' : p.groupBy,
        limit: keepProduct ? 2000 : limit,
      });
      return factsPurchases(r, keepProduct);
    }
    case 'profit': {
      const lim = keepProduct ? 2000 : limit;
      const r = await profitability(tx, a, { from: p.from, to: p.to, branchId, groupBy: keepProduct ? 'product' : p.groupBy, limit: lim });
      return factsProfit({ ...r, truncated: r.rows.length >= lim }, keepProduct);
    }
    case 'collections': {
      const lim = keepCustomer ? 1000 : limit;
      const r = await collectionEfficiency(tx, a, { from: p.from, to: p.to, branchId, groupBy: keepCustomer ? 'customer' : p.groupBy, limit: lim });
      return factsCollections({ ...r, truncated: r.rows.length >= lim }, keepCustomer, maskCustomers);
    }
    case 'stock': {
      const r = await inventoryReport(tx, a, { type: 'stock', branchId, groupBy: 'product', limit: 5000 });
      return factsStock(r as never, f.productId);
    }
    case 'expiry': {
      const r = await inventoryReport(tx, a, { type: 'expiry', branchId, days: 90, limit: 5000 });
      return factsExpiry(r as never, f.productId);
    }
    case 'lowstock': {
      const r = await inventoryReport(tx, a, { type: 'lowstock', branchId, limit: 5000 });
      return factsLowStock(r as never, f.productId);
    }
    case 'slow': {
      const r = await inventoryReport(tx, a, { type: 'slow', branchId, days: 90, limit: 5000 });
      return factsSlow(r as never, f.productId);
    }
    case 'dashboard':
      return factsDashboard(await ownerDashboard(tx, a, { from: p.from, to: p.to, branchId }));
    case 'tax':
      return factsTax(await taxSummary(tx, a, { from: p.from, to: p.to, branchId }));
    case 'branches':
      return factsBranches(await branchComparison(tx, a, { from: p.from, to: p.to }));
    default:
      throw new Error(`no runner for report ${String(plan.report)}`);
  }
}

// ---- names to ids -------------------------------------------------------------------------------------------------------------------------------------------
export interface NameOutcome {
  filters: Filters;
  resolved: { kind: string; id: string; label: string }[];
  /** Things the person should know: a name that was not found, a filter the report does not have, a name they may not look up. */
  notes: string[];
  /** A name that matched several: the person is asked which. */
  ask: { kind: string; text: string; candidates: NameCandidate[] }[];
}
/**
 * Resolves the names a question gave, through the existing list ports and with the caller's own permissions: branches inside their branch scope, products with product.view, customers with
 * customer.view (a customer name is personal data: without that permission it is not looked up and not echoed).
 */
export async function resolveNames(
  tx: Tx,
  w: Who,
  subjectScope: { scope?: ScopeWho },
  allowed: readonly string[],
  names: readonly NameRef[],
): Promise<NameOutcome> {
  const out: NameOutcome = { filters: {}, resolved: [], notes: [], ask: [] };
  for (const n of names) {
    if (!allowed.includes(n.kind)) {
      out.notes.push(`This report has no ${n.kind} filter, so "${n.kind} ${n.text}" was left out.`);
      continue;
    }
    let candidates: NameCandidate[];
    if (n.kind === 'branch') {
      candidates = (await listBranches(tx, { status: 'ACTIVE', scope: w.scope })).map((b) => ({ id: b.id, label: b.name }));
    } else if (n.kind === 'product') {
      if (!has(w, 'product.view')) {
        out.notes.push('Looking a product up by name needs product access, so the product filter was left out.');
        continue;
      }
      candidates = (await listProducts(tx, { q: n.text, limit: 20 }, { canSeeCost: false, canRegulate: false })).items.map((p) => ({
        id: p.id,
        label: p.name,
        hint: p.code,
      }));
    } else {
      if (!has(w, 'customer.view')) {
        out.notes.push('Customer names need customer access, so the customer filter was left out.');
        continue;
      }
      candidates = (await searchCustomers(tx, { q: n.text, limit: 20, ...subjectScope })).map((c) => ({
        id: c.id,
        label: c.name,
        ...(c.village ? { hint: c.village } : {}),
      }));
    }
    const r = resolveName(n.text, candidates);
    if (r.state === 'RESOLVED') {
      if (n.kind === 'branch') out.filters.branchId = r.id;
      else if (n.kind === 'product') out.filters.productId = r.id;
      else out.filters.customerId = r.id;
      out.resolved.push({ kind: n.kind, id: r.id, label: r.label });
    } else if (r.state === 'AMBIGUOUS') out.ask.push({ kind: n.kind, text: n.text, candidates: r.candidates });
    else out.notes.push(`No ${n.kind} named "${n.text}" was found${n.kind === 'branch' ? ' in your branches' : ''}.`);
  }
  return out;
}

// ---- weekly insight (UC-268) -----------------------------------------------------------------------------------------------------------------------------------
export async function weeklyFor(tx: Tx, w: Who, branchId: string): Promise<{ weekly: Weekly; notScanned: string[] }> {
  const s = await scanBranch(tx, w, branchId);
  const t = s.today;
  let thisWeek: number | null = null;
  let lastWeek: number | null = null;
  if (has(w, 'reports.sales')) {
    const a = reportAccess(w);
    thisWeek = Number((await salesAnalysis(tx, a, { from: addDays(t, -6), to: t, branchId, groupBy: 'branch', limit: 1 })).totals.netSales);
    lastWeek = Number((await salesAnalysis(tx, a, { from: addDays(t, -13), to: addDays(t, -7), branchId, groupBy: 'branch', limit: 1 })).totals.netSales);
  } else s.digest.notScanned.push('sales (needs reports.sales)');
  const weekly = weeklyInsights({
    weekEnd: t,
    salesThisWeek: thisWeek,
    salesLastWeek: lastWeek,
    movers: s.movers,
    digest: s.digest,
    overdueTotal: s.overdueTotal,
    cash: s.cash,
  });
  return { weekly, notScanned: s.digest.notScanned };
}

// ---- shop operations health score (SRC-259) ------------------------------------------------------------------------------------------------------------------
export async function healthFor(tx: Tx, w: Who, branchId: string): Promise<{ health: OpsHealth; asOf: string }> {
  const day = await today(tx);
  let products: number | null = null;
  let stockoutRisk: number | null = null;
  let dataQualityAvg: number | null = null;
  let batches: number | null = null;
  let expiredOrSoon: number | null = null;
  if (has(w, 'inventory.view')) {
    const prod = await weeklyDemandByProduct(tx, stockAccess(w), { branchId, periods: 60, limit: 40 });
    if (prod.items.length > 0) {
      let risk = 0;
      const q: number[] = [];
      for (const p of prod.items) {
        const start = p.history.findIndex((x) => x !== null);
        const history = start < 0 ? [] : p.history.slice(start);
        const r = recommendReorder({ history, periodDays: 7, onHand: p.onHand, reserved: p.reserved, onOrder: 0, leadTimeDays: 7, safetyDays: 3, today: day });
        // may run out before a new order could arrive: the cover is no longer than the lead time plus the safety days
        if (r.state === 'RECOMMEND' && r.daysOfCover !== null && r.daysOfCover <= 10) risk++;
        q.push(scoreDataQuality({ history, onHand: p.onHand, reserved: p.reserved }).score);
      }
      products = prod.items.length;
      stockoutRisk = risk;
      dataQualityAvg = q.reduce((s, x) => s + x, 0) / q.length;
    }
    const a = reportAccess(w);
    const st = await inventoryReport(tx, a, { type: 'stock', branchId, groupBy: 'product', limit: 5000 });
    const total = (st.rows as { batches: number }[]).reduce((s, x) => s + x.batches, 0);
    if (total > 0) {
      const ex = await inventoryReport(tx, a, { type: 'expiry', branchId, days: 30, limit: 5000 });
      const b = (ex as { buckets: { expired: { batches: number }; within30: { batches: number } } }).buckets;
      batches = total;
      expiredOrSoon = b.expired.batches + b.within30.batches;
    }
  }
  let efficiency: number | null = null;
  if (has(w, 'reports.receivables')) {
    const c = await collectionEfficiency(tx, reportAccess(w), { from: addDays(day, -29), to: day, branchId, groupBy: 'branch', limit: 1000 });
    efficiency = num(c.totals.efficiencyPct);
  }
  const acc = await accuracyHistory(tx, branchId, 90);
  const last = acc.length ? acc[acc.length - 1]! : null;
  const risks = await riskSummary(tx, { scope: w.scope, perms: w.perms });
  const health = healthScore({
    products,
    stockoutRisk,
    batches,
    expiredOrSoon,
    collectionEfficiencyPct: efficiency,
    forecastWape: last?.wape ?? null,
    dataQualityAvg,
    openHigh: risks.open.HIGH ?? 0,
    openMedium: risks.open.MEDIUM ?? 0,
  });
  return { health, asOf: day };
}

// ---- monthly strategy and quarterly roadmap (UC-268) -----------------------------------------------------------------------------------------------------
/** The last two FULL calendar months (or quarters) before `day`: the one just ended and the one before it. */
export function strategyPeriods(
  kind: 'MONTHLY' | 'QUARTERLY',
  day: string,
): { current: { from: string; to: string }; previous: { from: string; to: string }; label: string } {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const span = kind === 'MONTHLY' ? 1 : 3;
  const startMonthIndex = kind === 'MONTHLY' ? m - 1 : Math.floor((m - 1) / 3) * 3; // 0-based month the current month/quarter began
  const range = (back: number): { from: string; to: string } => {
    const first = new Date(Date.UTC(y, startMonthIndex - back * span, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + span, 0));
    return { from: iso(first), to: iso(last) };
  };
  const current = range(1);
  const label = kind === 'MONTHLY' ? current.from.slice(0, 7) : `${current.from.slice(0, 4)}-Q${Math.floor((Number(current.from.slice(5, 7)) - 1) / 3) + 1}`;
  return { current, previous: range(2), label };
}
export async function strategyFor(tx: Tx, w: Who, branchId: string, kind: 'MONTHLY' | 'QUARTERLY'): Promise<StrategyDraft> {
  const day = await today(tx);
  const per = strategyPeriods(kind, day);
  const a = reportAccess(w);
  const input: StrategyInput = {
    kind,
    periodLabel: per.label,
    asOf: day,
    salesCurrent: null,
    salesPrevious: null,
    marginPctCurrent: null,
    marginPctPrevious: null,
    lowStockProducts: null,
    stockValue: null,
    slowStockValue: null,
    expiringValue: null,
    collectionEfficiencyPct: null,
    overdueTotal: null,
  };
  if (has(w, 'reports.sales')) {
    const cur = await salesAnalysis(tx, a, { ...per.current, branchId, groupBy: 'branch', limit: 1 });
    const prev = await salesAnalysis(tx, a, { ...per.previous, branchId, groupBy: 'branch', limit: 1 });
    input.salesCurrent = Number(cur.totals.netSales);
    input.salesPrevious = Number(prev.totals.netSales);
    input.marginPctCurrent = num(cur.totals.marginPct);
    input.marginPctPrevious = num(prev.totals.marginPct);
  }
  if (has(w, 'inventory.view')) {
    const low = await inventoryReport(tx, a, { type: 'lowstock', branchId, limit: 5000 });
    input.lowStockProducts = low.rows.length;
    const st = (await inventoryReport(tx, a, { type: 'stock', branchId, groupBy: 'product', limit: 5000 })) as { totals: { value: string | null } };
    input.stockValue = num(st.totals.value);
    if (input.stockValue !== null) {
      const slow = (await inventoryReport(tx, a, { type: 'slow', branchId, days: 90, limit: 5000 })) as { rows: { value: string | null }[] };
      input.slowStockValue = slow.rows.reduce((s, x) => s + Number(x.value ?? 0), 0);
      const ex = (await inventoryReport(tx, a, { type: 'expiry', branchId, days: 30, limit: 5000 })) as {
        buckets: { expired: { value: string | null }; within30: { value: string | null } };
      };
      input.expiringValue = Number(ex.buckets.expired.value ?? 0) + Number(ex.buckets.within30.value ?? 0);
    }
  }
  if (has(w, 'reports.receivables')) {
    const c = await collectionEfficiency(tx, a, { from: addDays(day, -29), to: day, branchId, groupBy: 'branch', limit: 1000 });
    input.collectionEfficiencyPct = num(c.totals.efficiencyPct);
    input.overdueTotal = Number(c.ageing.days1to30) + Number(c.ageing.days31to60) + Number(c.ageing.days61to90) + Number(c.ageing.over90);
  }
  return buildStrategy(input);
}
