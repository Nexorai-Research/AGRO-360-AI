// Business Context Engine, data side (Prompt 12). Every element is read through the OWNING module's public port or governed M13 report, under the access of `Who` (the signed-in person), and wrapped
// in an envelope that says where it came from, how fresh it is and whether it is complete. Tenant-wide aggregates may be served from the stored projection (context-projection.ts), and then say so and
// say how old and how far behind they are. Nothing here writes business data, and a part the person may not see is returned as DENIED, never dropped. The tenant comes from the signed-in session
// (the transaction), never from the request.
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { log } from '#observability';
import { listBranches } from '#org';
import { getProduct, listProducts } from '#catalogue';
import { getCustomer, searchCustomers } from '#customer';
import {
  inventoryReport,
  ownerDashboard,
  salesAnalysis,
  absentElement,
  boundedLimit,
  completenessOf,
  elementFromProjection,
  elementOf,
  isUuid,
  isProjected,
  limitRows,
  resolveEntity,
} from '#reporting';
import type { Candidate, ContextElement, ContextKind, Resolution } from '#reporting';
import { has, reportAccess } from './ai-scan.ts';
import { SPECS, pendingSince, readProjection } from './context-projection.ts';
import type { ProjectedKind } from './context-projection.ts';
import type { Who } from './ai-scan.ts';

export interface ContextFilters {
  branchId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  /** auto = the stored projection when the person may be given it, else live; live = always read the owner now (use this before a consequential decision). */
  source?: 'auto' | 'live' | undefined;
}
const invalid = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

/**
 * A branch id from the request: must be an id, and must be a branch of this franchise that the person may work in. Anything else is "not found" (a branch of another franchise and a branch outside
 * the person's scope look the same, so existence is not revealed).
 */
export async function checkBranch(tx: Tx, w: Who, branchId: string | undefined): Promise<string | undefined> {
  if (branchId === undefined || branchId === '') return undefined;
  if (!isUuid(branchId)) throw invalid('branchId', 'must be an id');
  const mine = await listBranches(tx, { scope: w.scope });
  if (!mine.some((b) => b.id === branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
  return branchId;
}

/**
 * Runs one element. No permission -> DENIED. A mistake in the REQUEST (bad date, unknown branch) stops the whole call with the owner's own error. Any other failure becomes ERROR with a plain note:
 * the cause goes to the log, not to the caller, and the element is never presented as empty-but-fine.
 */
async function guarded<T>(kind: ContextKind, allowed: boolean, denyNote: string, fn: () => Promise<ContextElement<T>>): Promise<ContextElement<T | never>> {
  const now = new Date().toISOString();
  if (!allowed) return absentElement(kind, 'DENIED', now, denyNote);
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DomainError && (e.code === 'VALIDATION_FAILED' || e.code === 'NOT_FOUND')) throw e;
    if (e instanceof RangeError) throw invalid('request', e.message);
    log('warn', 'context element failed', { kind, error: e instanceof Error ? e.name : 'unknown' });
    return absentElement(kind, 'ERROR', now, 'the source could not be read; try again');
  }
}

/** An id that matches no record gives an empty list (so the answer is NOT_FOUND), not an error. */
const notFoundAsEmpty = (e: unknown): never[] => {
  if (e instanceof DomainError && e.code === 'NOT_FOUND') return [];
  throw e;
};

// ---- elements -----------------------------------------------------------------------------------------------------------------------------------------------------------
/** Branches the person may work in; only what is needed to understand the business (no GSTIN, phone, address or manager). */
export async function branchesElement(tx: Tx, w: Who): Promise<ContextElement> {
  return guarded('organisation.branches', true, '', async () => {
    const rows = await listBranches(tx, { status: 'ACTIVE', scope: w.scope });
    const now = new Date().toISOString();
    if (rows.length === 0) return absentElement('organisation.branches', 'MISSING', now, 'no active branch in your scope');
    return elementOf('organisation.branches', {
      data: rows.map((b) => ({ id: b.id, code: b.code, name: b.name, timezone: b.timezone, isHeadOffice: b.isHeadOffice })),
      sourceAsOf: now,
      processedAt: now,
    });
  });
}

export async function dashboardElement(tx: Tx, w: Who, f: ContextFilters): Promise<ContextElement> {
  return guarded('business.dashboard', has(w, 'reports.sales'), 'needs reports.sales', async () => {
    const r = await ownerDashboard(tx, reportAccess(w), { from: f.from, to: f.to, branchId: f.branchId });
    return elementOf('business.dashboard', {
      data: r,
      sourceAsOf: r.asOf,
      processedAt: new Date().toISOString(),
      notes: ['figures follow the M13 metric definitions'],
    });
  });
}

export async function salesElement(tx: Tx, w: Who, f: ContextFilters): Promise<ContextElement> {
  const limit = boundedLimit(f.limit, 20, 100);
  return guarded('sales.performance', has(w, 'reports.sales'), 'needs reports.sales', async () => {
    const r = await salesAnalysis(tx, reportAccess(w), { from: f.from, to: f.to, branchId: f.branchId, groupBy: 'product', limit });
    return elementOf('sales.performance', { data: r, sourceAsOf: r.asOf, processedAt: new Date().toISOString(), truncated: r.rows.length >= limit });
  });
}

export async function stockElement(tx: Tx, w: Who, f: ContextFilters): Promise<ContextElement> {
  const limit = boundedLimit(f.limit, 50, 200);
  return guarded('inventory.stock', has(w, 'inventory.view'), 'needs inventory.view', async () => {
    const r = await inventoryReport(tx, reportAccess(w), { type: 'stock', branchId: f.branchId, groupBy: 'product', limit });
    const notes = has(w, 'inventory.value.view') ? [] : ['stock value is withheld: needs inventory.value.view'];
    return elementOf('inventory.stock', { data: r, sourceAsOf: r.asOf, processedAt: new Date().toISOString(), truncated: r.rows.length >= limit, notes });
  });
}

export async function expiryElement(tx: Tx, w: Who, f: ContextFilters): Promise<ContextElement> {
  const limit = boundedLimit(f.limit, 50, 200);
  return guarded('inventory.expiry', has(w, 'inventory.view'), 'needs inventory.view', async () => {
    const r = await inventoryReport(tx, reportAccess(w), { type: 'expiry', branchId: f.branchId, days: 90, limit });
    return elementOf('inventory.expiry', { data: r, sourceAsOf: r.asOf, processedAt: new Date().toISOString(), truncated: r.rows.length >= limit });
  });
}

// ---- finance, tax, compliance, payroll and communications: live or from the stored projection ---------------------------------------------------------------------
export const PROJECTED: readonly ProjectedKind[] = [
  'finance.position',
  'finance.payables',
  'finance.reconciliation',
  'tax.summary',
  'compliance.alerts',
  'payroll.outlook',
  'comms.delivery',
];

/**
 * One of the tenant-wide aggregates. The caller needs every permission in the kind's spec (what the aggregate contains decides it). The stored projection is used only when the caller may see every
 * branch (it was computed for the whole franchise) and `source` is not `live`; otherwise the owner is read now under the caller's own scope. A projection that is missing, failed or quarantined falls
 * back to a live read and says so.
 */
export async function projectedElement(tx: Tx, w: Who, kind: ProjectedKind, source: 'auto' | 'live' = 'auto'): Promise<ContextElement> {
  const spec = SPECS[kind];
  const now = () => new Date().toISOString();
  const missing = spec.perms.filter((p) => !has(w, p));
  if (missing.length > 0) return absentElement(kind, 'DENIED', now(), `needs ${spec.perms.join(' and ')}`);
  if (spec.unscopedOnly && w.scope.length > 0) return absentElement(kind, 'DENIED', now(), 'needs access to all branches');
  return guarded(kind, true, '', async () => {
    let why = source === 'live' ? 'live read requested' : w.scope.length > 0 ? 'live read: limited to your branches' : '';
    if (source === 'auto' && w.scope.length === 0 && isProjected(kind)) {
      const row = await readProjection(tx, kind);
      if (row && row.status === 'OK' && row.projectedAt && row.data) {
        const pend = await pendingSince(tx, row.sourceEventId);
        const d = row.data as { value: unknown; truncated?: boolean };
        return elementFromProjection(kind, {
          data: d.value,
          projectedAt: row.projectedAt,
          processedAt: now(),
          pendingEvents: pend.count,
          lagSeconds: pend.lagSeconds,
          ...(d.truncated ? { truncated: true } : {}),
        });
      }
      why = `live read: projection ${row ? row.status.toLowerCase() : 'not built yet'}`;
    }
    const r = await spec.compute(tx, w);
    const t = now();
    return elementOf(kind, { data: r.data, sourceAsOf: t, processedAt: t, ...(r.truncated ? { truncated: true } : {}), ...(why ? { notes: [why] } : {}) });
  });
}

// ---- the combined business context -------------------------------------------------------------------------------------------------------------------------------
export async function businessContext(tx: Tx, w: Who, f: ContextFilters) {
  const branchId = await checkBranch(tx, w, f.branchId);
  const ff = { ...f, branchId };
  // sequential on purpose: one transaction, one connection
  const elements: ContextElement[] = [];
  for (const make of [
    () => branchesElement(tx, w),
    () => dashboardElement(tx, w, ff),
    () => salesElement(tx, w, ff),
    () => stockElement(tx, w, ff),
    () => expiryElement(tx, w, ff),
    ...PROJECTED.map((k) => () => projectedElement(tx, w, k, ff.source)),
  ])
    elements.push(await make());
  return {
    asOf: new Date().toISOString(),
    scope: { branchId: branchId ?? null, branchScope: w.scope.length > 0 ? 'RESTRICTED' : 'ALL_BRANCHES' },
    elements,
    completeness: completenessOf(elements),
  };
}

// ---- entity lookup: products and customers, ambiguity made visible ------------------------------------------------------------------------------------------
export interface EntityLookup<R> {
  element: ContextElement<R[]>;
  /** Present when a query was given: RESOLVED only for an id or a unique code; AMBIGUOUS lists the candidates and picks none. */
  resolution: Resolution<Candidate> | null;
}

export async function productLookup(tx: Tx, w: Who, q: string | undefined, limit?: number): Promise<EntityLookup<Record<string, unknown>>> {
  const n = boundedLimit(limit, 25, 100);
  const query = (q ?? '').trim();
  if (query.length > 80) throw invalid('q', 'is too long');
  const element = await guarded('product.catalogue', has(w, 'product.view'), 'needs product.view', async () => {
    const access = { canSeeCost: false, canRegulate: false };
    const found = isUuid(query) ? await getProduct(tx, query, access).then((p) => [p], notFoundAsEmpty) : null;
    const r = found ? { items: found } : await listProducts(tx, { ...(query ? { q: query } : {}), status: 'ACTIVE', limit: n + 1 }, access);
    const { rows, truncated } = limitRows(r.items, n);
    const now = new Date().toISOString();
    const data = rows.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      category: p.categoryName,
      brand: p.brandName,
      baseUom: p.baseUomCode,
      packSize: p.packSize,
      batchTracked: p.batchTracked,
      expiryTracked: p.expiryTracked,
      status: p.status,
    }));
    return elementOf('product.catalogue', {
      data,
      sourceAsOf: now,
      processedAt: now,
      truncated,
      notes: ['cost and regulated flags are not part of this context'],
    });
  });
  const resolution =
    query && element.status === 'AVAILABLE'
      ? resolveEntity(
          query,
          ((element.data ?? []) as { id: string; code: string; name: string }[]).map((p) => ({ id: p.id, code: p.code, name: p.name })),
        )
      : null;
  return { element: element as ContextElement<Record<string, unknown>[]>, resolution };
}

/** Customers are personal data: only id, code, name, category, village and status are given; no phone, GSTIN or address. A person limited to a territory gets DENIED here rather than a partial list. */
export async function customerLookup(tx: Tx, w: Who, q: string | undefined, limit?: number): Promise<EntityLookup<Record<string, unknown>>> {
  const n = boundedLimit(limit, 25, 100);
  const query = (q ?? '').trim();
  if (query.length > 80) throw invalid('q', 'is too long');
  const allowed = has(w, 'customer.view') && !has(w, 'customer.scope.territory');
  const note = has(w, 'customer.view') ? 'customer context is not available to a territory-limited role' : 'needs customer.view';
  const element = await guarded('customer.directory', allowed, note, async () => {
    const rows = isUuid(query)
      ? await getCustomer(tx, query).then((c) => [c], notFoundAsEmpty)
      : await searchCustomers(tx, { ...(query ? { q: query } : {}), status: 'ACTIVE', limit: n + 1 });
    const { rows: shown, truncated } = limitRows(rows, n);
    const now = new Date().toISOString();
    const data = shown.map((c) => ({ id: c.id, code: c.code, name: c.name, category: c.categoryName, village: c.village, status: c.status }));
    return elementOf('customer.directory', {
      data,
      sourceAsOf: now,
      processedAt: now,
      truncated,
      notes: ['contact and tax details are not part of this context'],
    });
  });
  const resolution =
    query && element.status === 'AVAILABLE'
      ? resolveEntity(
          query,
          ((element.data ?? []) as { id: string; code: string; name: string }[]).map((c) => ({ id: c.id, code: c.code, name: c.name })),
        )
      : null;
  return { element: element as ContextElement<Record<string, unknown>[]>, resolution };
}
