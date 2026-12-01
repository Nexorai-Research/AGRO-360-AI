// What the Compliance, Accounting, Complaints, Customers and Products dashboards show, worked out from the API answers. Pure; the screens only paint
// what these say. Money is added in paise (whole numbers).

const paise = (v) => Math.round(Number(v || 0) * 100);

/** How many of a list there are per value of `keyOf`, the most frequent first. */
export function countBy(list, keyOf, top = 8) {
  const by = new Map();
  for (const x of list ?? []) {
    const k = keyOf(x);
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  return [...by]
    .map(([name, total]) => ({ name, total }))
    .sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name)))
    .slice(0, top);
}

// short names people know in capitals (UPI, GST, A4, GRN), so "upi" or "Gst" never reaches the screen
const ACRONYMS = new Set([
  'upi',
  'gst',
  'gstin',
  'hsn',
  'sac',
  'igst',
  'cgst',
  'sgst',
  'tds',
  'tcs',
  'rcm',
  'grn',
  'po',
  'pos',
  'csv',
  'pdf',
  'a4',
  'a5',
  'sms',
  'otp',
  'neft',
  'rtgs',
  'imps',
  'fifo',
  'fefo',
  'lifo',
  'mrp',
  'pan',
  'ifsc',
  'api',
  'ai',
  'id',
]);
/** "ESCALATED_SUPPLIER" -> "Escalated supplier", "BANK_TRANSFER" -> "Bank transfer", "upi" -> "UPI": the API keeps codes, the screen reads as words. */
export const words = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/[a-z0-9]+/g, (w) => (ACRONYMS.has(w) ? w.toUpperCase() : w))
    .replace(/^[a-z]/, (c) => c.toUpperCase());

/** The licence register: which need renewing, and which run out first. A revoked licence is not one to renew. */
export function licenceModel(licences, { top = 8 } = {}) {
  const live = (licences ?? []).filter((l) => l.recordStatus !== 'REVOKED');
  return {
    total: live.length,
    expired: live.filter((l) => l.state === 'EXPIRED').length,
    expiring: live.filter((l) => l.state === 'EXPIRING').length,
    soonest: [...live].sort((a, b) => a.daysToExpiry - b.daysToExpiry).slice(0, top),
  };
}

const heads = (x) => (paise(x?.igst) + paise(x?.cgst) + paise(x?.sgst)) / 100;

/** The month's GSTR-3B working: sales on which tax is due and exempt sales, the tax on them, the credit against it and what is left to pay. */
export function gstModel(gstr3b) {
  return {
    taxable: Number(gstr3b?.outward?.taxable ?? 0),
    exempt: Number(gstr3b?.exempt?.taxable ?? 0),
    liability: heads(gstr3b?.liability),
    credit: heads(gstr3b?.itc?.net),
    payable: Number(gstr3b?.payable?.total ?? 0),
  };
}

/** Open complaint tickets: late ones, serious ones, those nobody holds, and the oldest. */
export function complaintModel(tickets, { top = 8 } = {}) {
  const list = tickets ?? [];
  return {
    open: list.length,
    late: list.filter((t) => t.overdue).length,
    serious: list.filter((t) => t.severity === 'HIGH' || t.severity === 'CRITICAL').length,
    unassigned: list.filter((t) => !t.assigneeUserId).length,
    withSupplier: list.filter((t) => t.status === 'ESCALATED_SUPPLIER').length,
    byCategory: countBy(list, (t) => words(t.category)),
    bySeverity: countBy(list, (t) => words(t.severity)),
    // late ones first, then the longest waiting
    oldest: [...list].sort((a, b) => Number(b.overdue) - Number(a.overdue) || String(a.createdAt).localeCompare(String(b.createdAt))).slice(0, top),
  };
}

/** What can be missing on a product. The dashboard counts with these and the product list filters with the same ones, so a link opens what it counted. */
export const PRODUCT_GAPS = {
  noPrice: { label: 'Without selling price', has: (p) => p.status === 'ACTIVE' && Boolean(p.sellable) && !(Number(p.sellingPrice) > 0) },
  noReorderLevel: { label: 'Without reorder level', has: (p) => p.status === 'ACTIVE' && !(Number(p.reorderLevel) > 0) },
  blocked: { label: 'Banned or blocked', has: (p) => p.status !== 'ARCHIVED' && Boolean(p.banned || p.saleBlocked) },
};

/** The product list: what is on sale and what is missing before it can be sold properly. Archived products are left out. */
export function productModel(products, { top = 8 } = {}) {
  const list = (products ?? []).filter((p) => p.status !== 'ARCHIVED');
  const active = list.filter((p) => p.status === 'ACTIVE');
  const noPrice = list.filter(PRODUCT_GAPS.noPrice.has);
  return {
    active: active.length,
    inactive: list.length - active.length,
    missingHsn: active.filter((p) => !p.hsnCode).length,
    noPrice: noPrice.length,
    noReorderLevel: list.filter(PRODUCT_GAPS.noReorderLevel.has).length,
    blocked: list.filter(PRODUCT_GAPS.blocked.has).length,
    byCategory: countBy(active, (p) => p.categoryName ?? 'No category', top),
    byType: countBy(active, (p) => (p.regulatedType === 'NONE' ? 'Not regulated' : words(p.regulatedType))),
    unpriced: noPrice.slice(0, top),
  };
}

/** Customers per category (the report lists every category, also the empty ones). */
export function categoryModel(report, { top = 8 } = {}) {
  const rows = report?.items ?? [];
  return {
    total: rows.reduce((a, r) => a + Number(r.customers || 0), 0),
    categories: rows
      .map((r) => ({ name: r.name, total: Number(r.customers || 0), spend: Number(r.spendLast12Months || 0) }))
      .filter((r) => r.total > 0)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .slice(0, top),
  };
}
