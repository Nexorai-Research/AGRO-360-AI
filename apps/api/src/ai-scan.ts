// The franchise scan behind the daily digest, the weekly insights, the risk register and the scheduled run (UC-371, UC-268, UC-385). Reads every part of the business through the owning module's
// public port, under the access of `Who` (a signed-in person, or the system itself for a scheduled run), and builds the digest. A part `Who` may not see is named in notScanned, never dropped silently.
import type { Tx } from '#kernel';
import { adjustmentSignals, expiryExposure, weeklyDemandByProduct } from '#inventory';
import { salesSignals } from '#sales';
import { leadDaysForProduct, onOrderQty, payablesDue } from '#procurement';
import { openComplianceAlerts } from '#compliance';
import { openSecurityIncidents } from '#identity';
import { cashPosition, customerSignals } from '#reporting';
import type { ReportAccess } from '#reporting';
import {
  assessCashFlow,
  assessExpiry,
  afterHours,
  buildDigest,
  creditExtension,
  refundPatterns,
  stockAdjustmentPatterns,
  unusualDiscounts,
  churnRisk,
  collectionPriority,
  getSetting,
  detectDrift,
  recommendReorder,
  rollingBacktest,
  seasonalAnomaly,
  summariseAccuracy,
} from '#ai';
import type { BranchAccuracy, CreditCustomer, Exception, ProductAccuracy, StockScanItem, TxFinding } from '#ai';

/** The access a scan runs under. For a signed-in person it is their own; for a scheduled run it is the system's (see systemWho). */
export interface Who {
  perms: readonly string[];
  scope: readonly string[];
  roles: readonly string[];
  userId?: string | undefined;
}
export const has = (w: Who, p: string): boolean => w.perms.includes(p);
export const stockAccess = (w: Who) => ({ canSeeValue: has(w, 'inventory.value.view'), scope: w.scope });
export const reportAccess = (w: Who): ReportAccess => ({ scope: w.scope, perms: w.perms, roles: w.roles, ...(w.userId ? { userId: w.userId } : {}) });
/**
 * The system itself, for scheduled runs: it may READ the parts a scan needs and nothing else (no write permission of any module). What it finds goes into the risk register and the inbox, which
 * show each finding only to people who hold the permission the finding needs (KIND_PERMISSION), so a scheduled run exposes nothing a scan by a person would not.
 */
export const SYSTEM_PERMS = [
  'inventory.view',
  'reports.receivables',
  'reports.financial',
  'reports.sales',
  'customer.view',
  'purchase.view',
  'compliance.registers.view',
  'identity.security.manage',
] as const;
export const systemWho = (): Who => ({ perms: [...SYSTEM_PERMS], scope: [], roles: [] });

export async function cashRiskFor(tx: Tx, w: Who, buffer: number | null) {
  const cp = await cashPosition(tx, reportAccess(w));
  const pay = await payablesDue(tx, { scope: w.scope });
  return assessCashFlow({ cashAndBank: cp.cashAndBank, receivables: cp.receivables, payables: pay, collectedShare: cp.collectedShare90, buffer });
}

export const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d;

/** Reads every part of the franchise `w` may see for one branch and builds the digest. */
export async function scanBranch(tx: Tx, w: Who, branchId: string, opts: { hidden?: ReadonlySet<string> } = {}) {
  const notScanned: string[] = [];
  const day = await today(tx);
  const settings = await getSetting(tx);
  let stock: StockScanItem[] = [];
  let seasonal: { skuId: string; skuName: string; ratio: number; direction: 'ABOVE' | 'BELOW'; detail: string }[] = [];
  let movers: { skuName: string; thisWeek: number; lastWeek: number }[] = [];
  if (has(w, 'inventory.view')) {
    const prod = await weeklyDemandByProduct(tx, stockAccess(w), { branchId, periods: 60, limit: 40 });
    for (const p of prod.items) {
      // weeks before the product's first movement are time before there was any history, not gaps in it
      const start = p.history.findIndex((x) => x !== null);
      const history = start < 0 ? [] : p.history.slice(start);
      const base = { history, periodDays: 7, onHand: p.onHand, reserved: p.reserved, onOrder: 0, leadTimeDays: 7, safetyDays: 3, today: day };
      let result = recommendReorder(base);
      let lead = 7;
      if (result.state === 'RECOMMEND' && result.daysOfCover !== null && result.daysOfCover <= 40) {
        // close to running out: now count what is already on its way and the supplier's real lead time
        const open = await onOrderQty(tx, p.skuId, branchId);
        lead = (await leadDaysForProduct(tx, p.skuId))?.days ?? 7;
        result = recommendReorder({ ...base, onOrder: Number(open.purchaseOrders) + Number(open.requisitions), leadTimeDays: lead });
      }
      stock.push({ skuId: p.skuId, skuName: p.skuName, result, leadTimeDays: lead, safetyDays: 3 });
      const sa = seasonalAnomaly(history);
      if (sa.state === 'OK' && sa.anomaly && sa.ratio !== null && sa.direction)
        seasonal.push({ skuId: p.skuId, skuName: p.skuName, ratio: sa.ratio, direction: sa.direction, detail: sa.detail });
      const known = p.history.slice(-2);
      if (known.every((x) => x !== null)) movers.push({ skuName: p.skuName, thisWeek: known[1] as number, lastWeek: known[0] as number });
    }
  } else {
    notScanned.push('stock (needs inventory.view)');
    stock = [];
    seasonal = [];
    movers = [];
  }
  let expiry: ReturnType<typeof assessExpiry> = [];
  if (has(w, 'inventory.view')) expiry = assessExpiry((await expiryExposure(tx, stockAccess(w), { branchId, withinDays: 120 })).items);
  else notScanned.push('expiry (needs inventory.view)');
  let collections: ReturnType<typeof collectionPriority> = [];
  let inactive = 0;
  let atRisk = 0;
  let overdueTotal: number | null = null;
  let creditCustomers: CreditCustomer[] = [];
  if (has(w, 'reports.receivables')) {
    const sig = await customerSignals(tx, reportAccess(w));
    creditCustomers = sig.items.map((c) => ({
      customerId: c.customerId,
      label: c.label,
      creditLimit: c.creditLimit,
      outstanding: c.outstanding,
      oldestOverdueDays: c.oldestOverdueDays,
    }));
    collections = collectionPriority(sig.items);
    overdueTotal = sig.items.reduce((s, c) => s + c.overdue, 0);
    if (has(w, 'customer.view')) {
      const ch = sig.items.map(churnRisk);
      inactive = ch.filter((c) => c.state === 'INACTIVE').length;
      atRisk = ch.filter((c) => c.state === 'AT_RISK').length;
    } else notScanned.push('customer churn (needs customer.view)');
  } else notScanned.push('collections and churn (needs reports.receivables)');
  let cash: ReturnType<typeof assessCashFlow> | null = null;
  if (has(w, 'reports.financial') && has(w, 'reports.receivables')) cash = await cashRiskFor(tx, w, settings.minCashBuffer);
  else notScanned.push('cash flow (needs reports.financial)');
  // other modules' findings: compliance alerts (M11) and open security incidents (M02), listed here and worked there
  const extra: Exception[] = [];
  if (has(w, 'compliance.registers.view')) {
    for (const c of await openComplianceAlerts(tx, 30))
      extra.push({
        kind: 'COMPLIANCE',
        severity: c.daysLeft <= 7 ? 'HIGH' : 'MEDIUM',
        title: c.daysLeft < 0 ? `${c.title}: past its date by ${-c.daysLeft} days` : `${c.title}: ${c.daysLeft} days left`,
        detail: `${c.sourceType.toLowerCase().replace('_', ' ')} due ${c.dueDate}. Acknowledge and renew it in compliance; nothing was changed.`,
        subjectRef: c.sourceId,
        branchId: null,
        link: '/compliance/alerts',
        dedupeKey: `COMPLIANCE:${c.id}`,
        facts: { dueDate: c.dueDate, daysLeft: c.daysLeft, source: c.sourceType },
      });
  } else notScanned.push('compliance alerts (needs compliance.registers.view)');
  if (has(w, 'identity.security.manage')) {
    for (const i of await openSecurityIncidents(tx))
      extra.push({
        kind: 'SECURITY',
        severity: i.severity === 'CRITICAL' || i.severity === 'HIGH' ? 'HIGH' : i.severity === 'MEDIUM' ? 'MEDIUM' : 'LOW',
        title: `Security incident (${i.severity.toLowerCase()}): ${i.title}`,
        detail: `${i.status.toLowerCase()} since ${i.openedOn}, raised by ${i.source === 'ANOMALY_RULE' ? 'an automatic rule' : 'a person'}. Work it in security; nothing was changed.`,
        subjectRef: i.id,
        branchId: null,
        link: '/security/incidents',
        dedupeKey: `SECURITY:${i.id}`,
        facts: { severity: i.severity, status: i.status },
      });
  } else notScanned.push('security incidents (needs identity.security.manage)');
  // what was billed, discounted, refunded, adjusted and given on credit: patterns for a person to look at. Staff behaviour is for the owner and the accountant (reports.financial).
  const findings: TxFinding[] = [];
  if (has(w, 'reports.financial') && has(w, 'reports.sales')) {
    const ss = await salesSignals(tx, w.scope, 30);
    findings.push(
      ...unusualDiscounts(ss.invoices),
      ...refundPatterns(ss.refunds),
      ...afterHours(ss.invoices, ss.refunds, {
        ...(settings.openHour !== null ? { open: settings.openHour } : {}),
        ...(settings.closeHour !== null ? { close: settings.closeHour } : {}),
      }),
    );
    if (has(w, 'reports.receivables'))
      findings.push(
        ...creditExtension(
          creditCustomers,
          ss.invoices.filter((i) => i.creditAmount > 0),
        ),
      );
    else notScanned.push('credit extension (needs reports.receivables)');
  } else notScanned.push('billing, discount, refund and credit patterns (needs reports.financial and reports.sales)');
  if (has(w, 'reports.financial') && has(w, 'inventory.view'))
    findings.push(...stockAdjustmentPatterns((await adjustmentSignals(tx, stockAccess({ ...w, perms: [...w.perms, 'inventory.value.view'] }), 30)).items));
  else notScanned.push('stock adjustment patterns (needs reports.financial and inventory.view)');
  for (const f of findings)
    extra.push({
      kind: f.kind,
      severity: f.severity,
      title: f.title,
      detail: f.detail,
      subjectRef: f.subjectRef,
      branchId: f.branchId,
      link: '/ai/anomalies/transactions',
      dedupeKey: f.dedupeKey,
      facts: f.facts,
    });
  const digest = buildDigest(
    { branchId, stock, expiry, collections, inactiveCustomers: inactive, atRiskCustomers: atRisk, cash, seasonal, extra },
    { notScanned, ...(opts.hidden ? { hidden: opts.hidden } : {}) },
  );
  return { digest, today: day, movers, overdueTotal, cash, scanned: { products: stock.length, batches: expiry.length } };
}

export interface BranchAccuracyResult {
  asOf: string;
  summary: BranchAccuracy;
  items: ProductAccuracy[];
  drifted: { skuId: string; skuName: string; drift: ReturnType<typeof detectDrift>; history: (number | null)[] }[];
}
/** Back-tests the top products of a branch and finds the ones whose recent error is clearly worse. Used by the overview route and by the scheduled snapshot and drift jobs. */
export async function branchAccuracy(tx: Tx, w: Who, branchId: string, limit = 40): Promise<BranchAccuracyResult> {
  const d = await weeklyDemandByProduct(tx, stockAccess(w), { branchId, periods: 52, limit });
  const items: ProductAccuracy[] = [];
  const drifted: BranchAccuracyResult['drifted'] = [];
  for (const p of d.items) {
    const start = p.history.findIndex((x) => x !== null);
    const h = start < 0 ? [] : p.history.slice(start);
    items.push({ skuId: p.skuId, skuName: p.skuName, accuracy: rollingBacktest(h, 52) });
    const drift = detectDrift(h, 52);
    if (drift.drifted) drifted.push({ skuId: p.skuId, skuName: p.skuName, drift, history: h });
  }
  return { asOf: d.asOf, summary: summariseAccuracy(items), items, drifted };
}
