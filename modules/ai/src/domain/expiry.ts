// Expiry risk and liquidation suggestions (UC-263). Pure. Stock is sold first-expired-first-out (FEFO), so the demand of a product is spread over its batches in expiry order and what
// cannot be sold before the date is "at risk". A suggestion is advice for a person (tier T2): it never changes a price, writes stock off or moves stock. A discount is never suggested
// below cost, and when the margin is unknown the suggestion is capped and says so.
export interface BatchExposure {
  skuId: string;
  skuName: string;
  batchId: string;
  batchNo: string;
  branchId: string;
  expiryDate: string;
  daysLeft: number;
  status: string;
  qty: number;
  unitCost: number | null;
  dailyDemand: number;
}
export type ExpiryAction = 'WRITE_OFF_REVIEW' | 'DISCOUNT' | 'RETURN_OR_TRANSFER' | 'WATCH';
export interface ExpiryRisk {
  skuId: string;
  skuName: string;
  batchId: string;
  batchNo: string;
  branchId: string;
  expiryDate: string;
  daysLeft: number;
  qty: number;
  expectedSold: number;
  atRiskQty: number;
  atRiskValue: number | null;
  severity: 'EXPIRED' | 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
  action: ExpiryAction;
  /** Suggested discount for the at-risk part, in percent; null when no discount is advised. */
  discountPct: number | null;
  note: string;
}
const r2 = (n: number): number => Math.round(n * 100) / 100;

/** `marginPct` = the product's gross margin on selling price (from the price list and cost), if the caller knows it; it caps any discount so the sale stays at or above cost. */
export function assessExpiry(items: readonly BatchExposure[], opts: { marginPct?: (skuId: string) => number | null } = {}): ExpiryRisk[] {
  const groups = new Map<string, BatchExposure[]>();
  for (const b of items) {
    const k = `${b.skuId}|${b.branchId}`;
    groups.set(k, [...(groups.get(k) ?? []), b]);
  }
  const out: ExpiryRisk[] = [];
  for (const g of groups.values()) {
    g.sort((x, y) => x.daysLeft - y.daysLeft || x.batchId.localeCompare(y.batchId));
    let soldBefore = 0;
    for (const b of g) {
      const live = b.status === 'ACTIVE' && b.daysLeft > 0;
      const capacity = live ? b.dailyDemand * b.daysLeft : 0;
      const sold = Math.min(b.qty, Math.max(0, capacity - soldBefore));
      if (live) soldBefore += sold;
      const risk = r2(b.qty - sold);
      const share = b.qty > 0 ? risk / b.qty : 0;
      const severity: ExpiryRisk['severity'] =
        b.daysLeft <= 0 || b.status === 'EXPIRED'
          ? 'EXPIRED'
          : risk <= 0.005
            ? 'NONE'
            : share >= 0.6 || b.daysLeft <= 30
              ? 'HIGH'
              : share >= 0.3
                ? 'MEDIUM'
                : 'LOW';
      let action: ExpiryAction = 'WATCH';
      let discountPct: number | null = null;
      let note = 'Expected to sell before the expiry date at the current pace.';
      if (severity === 'EXPIRED') {
        action = 'WRITE_OFF_REVIEW';
        note = 'Past its expiry date: it must not be sold. A person decides write-off or return; the stock is not changed here.';
      } else if (severity !== 'NONE') {
        if (b.daysLeft > 60) {
          action = 'RETURN_OR_TRANSFER';
          note = 'Enough time to return to the supplier or move to a branch that sells it faster.';
        } else {
          action = 'DISCOUNT';
          const wanted = Math.min(40, Math.round(10 + share * 30));
          const margin = opts.marginPct?.(b.skuId) ?? null;
          if (margin === null) {
            discountPct = Math.min(wanted, 10);
            note = 'Margin is not known, so the discount is capped at 10%; check it stays above cost before applying.';
          } else {
            discountPct = Math.max(0, Math.min(wanted, Math.floor(margin)));
            note = discountPct < wanted ? `Discount limited to ${discountPct}% so the price stays at or above cost.` : 'Discount keeps the price above cost.';
            if (discountPct === 0) {
              action = 'RETURN_OR_TRANSFER';
              discountPct = null;
              note = 'No margin to discount without selling below cost; return or move the stock instead.';
            }
          }
        }
      }
      out.push({
        skuId: b.skuId,
        skuName: b.skuName,
        batchId: b.batchId,
        batchNo: b.batchNo,
        branchId: b.branchId,
        expiryDate: b.expiryDate,
        daysLeft: b.daysLeft,
        qty: b.qty,
        expectedSold: r2(sold),
        atRiskQty: risk,
        atRiskValue: b.unitCost === null ? null : r2(risk * b.unitCost),
        severity,
        action,
        discountPct,
        note,
      });
    }
  }
  const rank = { EXPIRED: 0, HIGH: 1, MEDIUM: 2, LOW: 3, NONE: 4 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.daysLeft - b.daysLeft || a.batchId.localeCompare(b.batchId));
}
