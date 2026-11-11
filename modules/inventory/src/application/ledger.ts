import { UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { invalid } from '../domain/inventory.ts';
import { MOVEMENT_TYPES } from '../domain/inventory.ts';
import { businessToday, maskValue, notFound } from './common.ts';
import type { StockAccess } from './common.ts';

// UC-067 Stock ledger, UC-068 Stock inquiry, UC-084 Item movement history. Every figure is a sum over the append-only movements (balance = sum of movements, D2705 section 9);
// values are shown only to callers with inventory.value.view, and branch-scoped users only ever see their branches (the filter is in SQL, never the UI).

export interface StockRow {
  skuId: string;
  skuCode: string;
  skuName: string;
  branchId: string;
  branchName: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseKind: string;
  sellable: boolean;
  batchId: string | null;
  batchNo: string | null;
  batchStatus: string | null;
  expiryDate: string | null;
  daysToExpiry: number | null;
  onHand: string;
  reserved: string;
  available: string;
  /** Goods dispatched between branches and not yet received (UC-087). Quantity dispatched to this branch by an inter-branch transfer and not yet received (UC-072), shown once per product and branch, on its first stock row. */
  inTransit: string;
  avgCost: string | null;
  value: string | null;
}
export interface StockFilter {
  skuId?: string | undefined;
  q?: string | undefined;
  branchId?: string | undefined;
  warehouseId?: string | undefined;
  batchId?: string | undefined;
  includeZero?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}
const uuidOrFail = (field: string, v: string | undefined): string | undefined => {
  if (v === undefined) return undefined;
  if (!UUID_RE.test(v)) throw invalid([{ field, message: 'must be an id' }]);
  return v.toLowerCase();
};
const page = (limit: number | undefined, offset: number | undefined): { limit: number; offset: number } => ({
  limit: Math.min(Math.max(Number.isFinite(limit) ? (limit as number) : 100, 1), 500),
  offset: Math.max(Number.isFinite(offset) ? (offset as number) : 0, 0),
});

export async function stockInquiry(tx: Tx, access: StockAccess, f: StockFilter): Promise<{ items: StockRow[]; total: number }> {
  const today = await businessToday(tx);
  const p: unknown[] = [today];
  const where: string[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  const sku = uuidOrFail('skuId', f.skuId);
  if (sku) where.push(`bal.sku_id = ${bind(sku)}`);
  const wh = uuidOrFail('warehouseId', f.warehouseId);
  if (wh) where.push(`bal.warehouse_id = ${bind(wh)}`);
  const br = uuidOrFail('branchId', f.branchId);
  if (br) where.push(`w.branch_id = ${bind(br)}`);
  const ba = uuidOrFail('batchId', f.batchId);
  if (ba) where.push(`bal.batch_id = ${bind(ba)}`);
  if (f.q?.trim()) where.push(`(s.code ILIKE ${bind(`%${f.q.trim().replace(/[%_\\]/g, '\\$&')}%`)} OR s.name ILIKE $${p.length})`);
  if (access.scope.length > 0) where.push(`w.branch_id = ANY(${bind([...access.scope])}::uuid[])`);
  if (!f.includeZero) where.push(`(bal.on_hand <> 0 OR bal.reserved <> 0)`);
  const W = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const FROM = `inventory.stock_balance bal
      JOIN catalogue.sku s ON s.tenant_id = bal.tenant_id AND s.id = bal.sku_id
      JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id
      JOIN org.branch br ON br.tenant_id = w.tenant_id AND br.id = w.branch_id
      LEFT JOIN inventory.batch b ON b.tenant_id = bal.tenant_id AND b.id = bal.batch_id`;
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*) FILTER (WHERE $1::date IS NOT NULL)::text AS n FROM ${FROM} ${W}`, p)).rows[0]!.n);
  const pg = page(f.limit, f.offset);
  const r = await tx.query(
    `SELECT bal.sku_id, s.code AS sku_code, s.name AS sku_name, w.branch_id, br.name AS branch_name, bal.warehouse_id, w.code AS wh_code, w.kind AS wh_kind, w.sellable,
            bal.batch_id, b.batch_no, b.status AS batch_status, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date, (b.expiry_date - $1::date) AS days_to_expiry,
            bal.on_hand::text, bal.reserved::text, (bal.on_hand - bal.reserved)::text AS available,
            (SELECT coalesce(sum(sl.qty - sl.received_qty - sl.resolved_qty), 0) FROM inventory.branch_transfer t JOIN inventory.branch_transfer_slice sl ON sl.tenant_id = t.tenant_id AND sl.transfer_id = t.id
              WHERE t.status = 'DISPATCHED' AND t.to_branch_id = w.branch_id AND sl.sku_id = bal.sku_id AND (bal.warehouse_id, bal.batch_id) = (SELECT b2.warehouse_id, b2.batch_id FROM inventory.stock_balance b2 JOIN org.warehouse w2 ON w2.tenant_id = b2.tenant_id AND w2.id = b2.warehouse_id
                   WHERE b2.sku_id = bal.sku_id AND w2.branch_id = w.branch_id ORDER BY b2.warehouse_id, b2.batch_id LIMIT 1))::text AS in_transit,
            bal.avg_cost::text, round(bal.on_hand * bal.avg_cost, 4)::text AS value
       FROM ${FROM} ${W}
      ORDER BY lower(s.name), s.code, br.name, w.code, b.expiry_date NULLS LAST, bal.batch_id
      LIMIT ${pg.limit} OFFSET ${pg.offset}`,
    p,
  );
  return {
    total,
    items: r.rows.map((x) => ({
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      branchId: x.branch_id,
      branchName: x.branch_name,
      warehouseId: x.warehouse_id,
      warehouseCode: x.wh_code,
      warehouseKind: x.wh_kind,
      sellable: x.sellable,
      batchId: x.batch_no ? x.batch_id : null,
      batchNo: x.batch_no ?? null,
      batchStatus: x.batch_status ?? null,
      expiryDate: x.expiry_date ?? null,
      daysToExpiry: x.days_to_expiry === null || x.days_to_expiry === undefined ? null : Number(x.days_to_expiry),
      onHand: x.on_hand,
      reserved: x.reserved,
      available: x.available,
      inTransit: x.in_transit,
      avgCost: maskValue(access, x.avg_cost),
      value: maskValue(access, x.value),
    })),
  };
}

// ---- ledger / movement history -------------------------------------------------------------------------------------------------------------
export interface MovementRow {
  id: string;
  postedAt: string;
  businessDate: string;
  movementType: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  branchId: string;
  warehouseId: string;
  warehouseCode: string;
  batchId: string | null;
  batchNo: string | null;
  qty: string;
  unitCost: string | null;
  value: string | null;
  /** Document that caused the movement (UC-084 "every movement links to a document"). */
  sourceType: string | null;
  sourceId: string | null;
  reasonCode: string | null;
  memo: string | null;
  postedBy: string | null;
  reversalOfId: string | null;
  /** Running balance (base unit) of the product within the selected warehouses and batch, as of this row. */
  runningBalance: string;
}
export interface LedgerFilter {
  skuId?: string | undefined;
  branchId?: string | undefined;
  warehouseId?: string | undefined;
  batchId?: string | undefined;
  type?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function ledger(tx: Tx, access: StockAccess, f: LedgerFilter): Promise<{ items: MovementRow[]; total: number; currentBalance: string | null }> {
  const errs: { field: string; message: string }[] = [];
  const p: unknown[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  const base: string[] = [];
  const outer: string[] = [];
  const sku = uuidOrFail('skuId', f.skuId);
  if (sku) base.push(`m.sku_id = ${bind(sku)}`);
  const wh = uuidOrFail('warehouseId', f.warehouseId);
  if (wh) base.push(`m.warehouse_id = ${bind(wh)}`);
  const br = uuidOrFail('branchId', f.branchId);
  if (br) base.push(`w.branch_id = ${bind(br)}`);
  const ba = uuidOrFail('batchId', f.batchId);
  if (ba) base.push(`m.batch_id = ${bind(ba)}`);
  if (access.scope.length > 0) base.push(`w.branch_id = ANY(${bind([...access.scope])}::uuid[])`);
  if (f.type !== undefined) {
    if (!(MOVEMENT_TYPES as readonly string[]).includes(f.type)) errs.push({ field: 'type', message: `must be one of ${MOVEMENT_TYPES.join(', ')}` });
    else outer.push(`t.movement_type = ${bind(f.type)}`);
  }
  for (const [k, v, op] of [
    ['from', f.from, '>='],
    ['to', f.to, '<='],
  ] as const) {
    if (v === undefined) continue;
    if (!DATE_RE.test(v)) errs.push({ field: k, message: 'must be a date like 2026-04-01' });
    else outer.push(`t.business_date ${op} ${bind(v)}::date`);
  }
  if (errs.length) throw invalid(errs);
  const BW = base.length ? `WHERE ${base.join(' AND ')}` : '';
  const OW = outer.length ? `WHERE ${outer.join(' AND ')}` : '';
  // The running balance is computed over the whole scoped history first, so filtering by date or type never distorts it.
  const CORE = `(SELECT m.*, w.branch_id, w.code AS wh_code,
                        sum(m.qty_base) OVER (PARTITION BY m.sku_id ORDER BY m.posted_at, m.id) AS running
                   FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id ${BW}) t`;
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${CORE} ${OW}`, p)).rows[0]!.n);
  const pg = page(f.limit, f.offset);
  const r = await tx.query(
    `SELECT t.id, t.posted_at, to_char(t.business_date, 'YYYY-MM-DD') AS business_date, t.movement_type, t.sku_id, s.code AS sku_code, s.name AS sku_name, t.branch_id, t.warehouse_id,
            t.wh_code, t.batch_id, b.batch_no, t.qty_base::text, t.unit_cost::text, round(t.qty_base * coalesce(t.unit_cost, 0), 4)::text AS value, t.source_type, t.source_id,
            t.reason_code, t.memo, t.posted_by, t.reversal_of_id, t.running::text AS running
       FROM ${CORE}
       JOIN catalogue.sku s ON s.tenant_id = t.tenant_id AND s.id = t.sku_id
       LEFT JOIN inventory.batch b ON b.tenant_id = t.tenant_id AND b.id = t.batch_id
       ${OW}
      ORDER BY t.posted_at DESC, t.id DESC
      LIMIT ${pg.limit} OFFSET ${pg.offset}`,
    p,
  );
  let currentBalance: string | null = null;
  if (sku) {
    const bp: unknown[] = [sku];
    const bw = [`bal.sku_id = $1`];
    if (wh) {
      bp.push(wh);
      bw.push(`bal.warehouse_id = $${bp.length}`);
    }
    if (br) {
      bp.push(br);
      bw.push(`w.branch_id = $${bp.length}`);
    }
    if (ba) {
      bp.push(ba);
      bw.push(`bal.batch_id = $${bp.length}`);
    }
    if (access.scope.length > 0) {
      bp.push([...access.scope]);
      bw.push(`w.branch_id = ANY($${bp.length}::uuid[])`);
    }
    currentBalance = (
      await tx.query<{ n: string }>(
        `SELECT coalesce(sum(bal.on_hand), 0)::text AS n FROM inventory.stock_balance bal JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id WHERE ${bw.join(' AND ')}`,
        bp,
      )
    ).rows[0]!.n;
  }
  return {
    total,
    currentBalance,
    items: r.rows.map((x) => ({
      id: x.id,
      postedAt: (x.posted_at as Date).toISOString(),
      businessDate: x.business_date,
      movementType: x.movement_type,
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      branchId: x.branch_id,
      warehouseId: x.warehouse_id,
      warehouseCode: x.wh_code,
      batchId: x.batch_no ? x.batch_id : null,
      batchNo: x.batch_no ?? null,
      qty: x.qty_base,
      unitCost: maskValue(access, x.unit_cost),
      value: maskValue(access, x.value),
      sourceType: x.source_type ?? null,
      sourceId: x.source_id ?? null,
      reasonCode: x.reason_code ?? null,
      memo: x.memo ?? null,
      postedBy: x.posted_by ?? null,
      reversalOfId: x.reversal_of_id ?? null,
      runningBalance: x.running,
    })),
  };
}

/** UC-084: the movement history of one product. */
export async function productMovements(tx: Tx, access: StockAccess, skuId: string, f: Omit<LedgerFilter, 'skuId'>) {
  if (!UUID_RE.test(skuId)) throw notFound('product');
  const exists = await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [skuId]);
  if (!exists.rows[0]) throw notFound('product');
  return ledger(tx, access, { ...f, skuId });
}

// ---- batches (UC-069 batch picker, UC-078 expired list) --------------------------------------------------------------------------------------
export interface BatchRow {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  batchNo: string;
  mfgDate: string | null;
  expiryDate: string | null;
  daysToExpiry: number | null;
  status: string;
  statusReason: string | null;
  onHand: string;
  available: string;
  unitCost: string | null;
  valueAtRisk: string | null;
  version: number;
}
export interface BatchFilter {
  skuId?: string | undefined;
  warehouseId?: string | undefined;
  status?: string | undefined;
  /** Only batches with stock that expire on or before today + N days (near-expiry list). */
  expiringWithinDays?: number | undefined;
  /** Only batches past expiry that still hold stock. */
  expired?: boolean | undefined;
  withStockOnly?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}
export async function listBatches(tx: Tx, access: StockAccess, f: BatchFilter): Promise<{ items: BatchRow[]; total: number }> {
  const today = await businessToday(tx);
  const p: unknown[] = [today];
  const where: string[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  const sku = uuidOrFail('skuId', f.skuId);
  if (sku) where.push(`b.sku_id = ${bind(sku)}`);
  const wh = uuidOrFail('warehouseId', f.warehouseId);
  const stockJoinFilter: string[] = [];
  if (wh) stockJoinFilter.push(`bal.warehouse_id = ${bind(wh)}`);
  if (access.scope.length > 0) stockJoinFilter.push(`w.branch_id = ANY(${bind([...access.scope])}::uuid[])`);
  if (f.status !== undefined) {
    if (!['ACTIVE', 'QUARANTINED', 'EXPIRED', 'CLOSED'].includes(f.status))
      throw invalid([{ field: 'status', message: 'must be ACTIVE, QUARANTINED, EXPIRED or CLOSED' }]);
    where.push(`b.status = ${bind(f.status)}`);
  }
  if (f.expired) where.push(`b.expiry_date < $1::date`);
  if (f.expiringWithinDays !== undefined)
    where.push(`b.expiry_date IS NOT NULL AND b.expiry_date >= $1::date AND b.expiry_date <= $1::date + ${bind(Math.trunc(f.expiringWithinDays))}::int`);
  const stock = `(SELECT bal.batch_id, sum(bal.on_hand) AS on_hand, sum(bal.on_hand - bal.reserved) AS available, avg(bal.avg_cost) FILTER (WHERE bal.on_hand > 0) AS cost
                    FROM inventory.stock_balance bal JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id
                   ${stockJoinFilter.length ? 'WHERE ' + stockJoinFilter.join(' AND ') : ''} GROUP BY bal.batch_id) st`;
  if (f.withStockOnly || f.expired || f.expiringWithinDays !== undefined) where.push(`coalesce(st.on_hand, 0) > 0`);
  else if (wh || access.scope.length > 0) where.push(`st.batch_id IS NOT NULL`);
  const W = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const FROM = `inventory.batch b JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id LEFT JOIN ${stock} ON st.batch_id = b.id`;
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*) FILTER (WHERE $1::date IS NOT NULL)::text AS n FROM ${FROM} ${W}`, p)).rows[0]!.n);
  const pg = page(f.limit, f.offset);
  const r = await tx.query(
    `SELECT b.id, b.sku_id, s.code AS sku_code, s.name AS sku_name, b.batch_no, to_char(b.mfg_date, 'YYYY-MM-DD') AS mfg_date, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date,
            (b.expiry_date - $1::date) AS days_to_expiry, b.status, b.status_reason, coalesce(st.on_hand, 0)::text AS on_hand, coalesce(st.available, 0)::text AS available,
            coalesce(b.unit_cost, st.cost)::text AS unit_cost, round(coalesce(st.on_hand, 0) * coalesce(st.cost, b.unit_cost, 0), 4)::text AS value_at_risk, b.version
       FROM ${FROM} ${W}
      ORDER BY b.expiry_date NULLS LAST, lower(s.name), b.batch_no
      LIMIT ${pg.limit} OFFSET ${pg.offset}`,
    p,
  );
  return {
    total,
    items: r.rows.map((x) => ({
      id: x.id,
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      batchNo: x.batch_no,
      mfgDate: x.mfg_date ?? null,
      expiryDate: x.expiry_date ?? null,
      daysToExpiry: x.days_to_expiry === null || x.days_to_expiry === undefined ? null : Number(x.days_to_expiry),
      status: x.status,
      statusReason: x.status_reason ?? null,
      onHand: x.on_hand,
      available: x.available,
      unitCost: maskValue(access, x.unit_cost),
      valueAtRisk: maskValue(access, x.value_at_risk),
      version: x.version,
    })),
  };
}

export interface QuickStock {
  productId: string;
  branchId: string;
  onHand: string;
  available: string;
  batches: {
    warehouseId: string;
    batchId: string | null;
    batchNo: string | null;
    expiryDate: string | null;
    onHand: string;
    available: string;
    sellable: boolean;
  }[];
}
/** UC-068 POS quick stock: what a product has on the shelf at one branch. Only sellable warehouses count towards the totals; cost and value are never included. */
export async function quickStock(tx: Tx, scope: readonly string[], productId: string, branchId: string): Promise<QuickStock> {
  const r = await stockInquiry(tx, { canSeeValue: false, scope }, { skuId: productId, branchId });
  const sum = (k: 'onHand' | 'available'): string =>
    r.items
      .filter((x) => x.sellable)
      .reduce((a, x) => a + Number(x[k]), 0)
      .toFixed(6);
  return {
    productId,
    branchId,
    onHand: sum('onHand'),
    available: sum('available'),
    batches: r.items.map((x) => ({
      warehouseId: x.warehouseId,
      batchId: x.batchId,
      batchNo: x.batchNo,
      expiryDate: x.expiryDate,
      onHand: x.onHand,
      available: x.available,
      sellable: x.sellable,
    })),
  };
}
