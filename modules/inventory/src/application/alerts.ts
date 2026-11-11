import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { getSetting } from '#org';
import { invalid } from '../domain/inventory.ts';
import { NEAR_EXPIRY_SETTING, audit, businessToday, emit, maskValue } from './common.ts';
import type { StockAccess } from './common.ts';
import { expireReservations } from './reservations.ts';

// UC-076 low-stock alerts, UC-077 near-expiry alerts, UC-078 expiry marking. An alert is opened ONCE per product and branch (per batch for expiry) and closes itself
// when the condition clears - the partial unique index alert_one_open makes duplicates impossible even under concurrency. Delivery through the configured channels
// belongs to M14 (not built): alerts are rows plus outbox events (LowStockRaised / BatchNearExpiry) that M14 will consume.

/**
 * Re-evaluates low stock for the given products and/or branches (all when omitted). "Available" counts only ACTIVE sellable warehouses, minus reservations; the level is
 * the branch rule, else the product default rule, else the product's own reorder level (M04). Returns how many alerts were opened and closed.
 */
export async function refreshLowStock(
  tx: Tx,
  p: { skuIds?: readonly string[]; branchIds?: readonly string[] } = {},
): Promise<{ opened: number; closed: number }> {
  const sku = p.skuIds && p.skuIds.length > 0 ? [...new Set(p.skuIds)] : null;
  const br = p.branchIds && p.branchIds.length > 0 ? [...new Set(p.branchIds)] : null;
  const CTE = `WITH pairs AS (
      SELECT DISTINCT bal.sku_id, w.branch_id FROM inventory.stock_balance bal JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id
       WHERE ($1::uuid[] IS NULL OR bal.sku_id = ANY($1)) AND ($2::uuid[] IS NULL OR w.branch_id = ANY($2))
      UNION
      SELECT r.sku_id, r.branch_id FROM inventory.reorder_rule r WHERE r.branch_id <> '00000000-0000-0000-0000-000000000000'
         AND ($1::uuid[] IS NULL OR r.sku_id = ANY($1)) AND ($2::uuid[] IS NULL OR r.branch_id = ANY($2))
    ), eval AS (
      SELECT pr.sku_id, pr.branch_id,
             coalesce((SELECT sum(bal.on_hand - bal.reserved) FROM inventory.stock_balance bal JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id
                        WHERE bal.sku_id = pr.sku_id AND w.branch_id = pr.branch_id AND w.sellable AND w.status = 'ACTIVE'), 0) AS available,
             coalesce(br.reorder_level, df.reorder_level, s.reorder_level) AS level
        FROM pairs pr
        JOIN catalogue.sku s ON s.tenant_id = shared.current_tenant() AND s.id = pr.sku_id
        LEFT JOIN inventory.reorder_rule br ON br.sku_id = pr.sku_id AND br.branch_id = pr.branch_id
        LEFT JOIN inventory.reorder_rule df ON df.sku_id = pr.sku_id AND df.branch_id = '00000000-0000-0000-0000-000000000000'
    )`;
  const closed = await tx.query(
    `${CTE}
     UPDATE inventory.alert a SET status = 'CLOSED', closed_at = now(), close_reason = 'RECOVERED', qty = e.available, last_seen_at = now()
       FROM eval e
      WHERE a.alert_type = 'LOW_STOCK' AND a.status = 'OPEN' AND a.sku_id = e.sku_id AND a.branch_id = e.branch_id AND (e.level IS NULL OR e.level = 0 OR e.available > e.level)`,
    [sku, br],
  );
  const opened = await tx.query<{ id: string; sku_id: string; branch_id: string; inserted: boolean }>(
    `${CTE}
     INSERT INTO inventory.alert (tenant_id, id, alert_type, sku_id, branch_id, qty, threshold)
     SELECT shared.current_tenant(), gen_random_uuid(), 'LOW_STOCK', e.sku_id, e.branch_id, e.available, e.level FROM eval e WHERE e.level IS NOT NULL AND e.level > 0 AND e.available <= e.level
     ON CONFLICT (tenant_id, alert_type, sku_id, branch_id, batch_id) WHERE status = 'OPEN'
       DO UPDATE SET qty = EXCLUDED.qty, threshold = EXCLUDED.threshold, last_seen_at = now()
     RETURNING id, sku_id, branch_id, (xmax = 0) AS inserted`,
    [sku, br],
  );
  let n = 0;
  for (const row of opened.rows)
    if (row.inserted) {
      n += 1;
      await emit(tx, 'Alert', row.id, 'LowStockRaised', { alertId: row.id, skuId: row.sku_id, branchId: row.branch_id });
    }
  return { opened: n, closed: closed.rowCount ?? 0 };
}

/** Batches past their expiry date become EXPIRED and stop being sold (UC-078 step 1). Returns the batch ids that changed. */
export async function markExpiredBatches(tx: Tx, today?: string): Promise<string[]> {
  const asOf = today ?? (await businessToday(tx));
  const r = await tx.query<{ id: string; status: string }>(
    `UPDATE inventory.batch b SET status = 'EXPIRED', status_reason = 'past expiry date', status_changed_at = now(), status_changed_by = NULL, version = version + 1
       FROM (SELECT id, status FROM inventory.batch WHERE status IN ('ACTIVE','QUARANTINED') AND expiry_date IS NOT NULL AND expiry_date < $1::date FOR UPDATE) old
      WHERE b.id = old.id RETURNING b.id::text, old.status`,
    [asOf],
  );
  for (const x of r.rows) {
    await tx.query(
      `INSERT INTO inventory.batch_event (tenant_id, id, batch_id, event_type, from_status, to_status, reason) VALUES (shared.current_tenant(), $1, $2, 'EXPIRED', $3, 'EXPIRED', 'past expiry date')`,
      [uuidv7(), x.id, x.status],
    );
    await emit(tx, 'Batch', x.id, 'BatchExpired', { batchId: x.id });
  }
  return r.rows.map((x) => x.id);
}

/**
 * Near-expiry alerts (UC-077): batches that hold stock in a branch and expire within `inventory.near_expiry_days` (default 60) get one alert per batch and branch with the
 * value at risk (quantity x the average cost of that stock). Batches with no stock are ignored; alerts close when the stock is gone, the batch expires or its date moves out.
 */
export async function refreshNearExpiry(tx: Tx, today?: string): Promise<{ opened: number; closed: number }> {
  const asOf = today ?? (await businessToday(tx));
  const days = await getSetting<number>(tx, NEAR_EXPIRY_SETTING);
  const CTE = `WITH risk AS (
      SELECT bal.sku_id, w.branch_id, bal.batch_id, b.expiry_date, sum(bal.on_hand) AS qty, sum(bal.on_hand * bal.avg_cost) AS value
        FROM inventory.stock_balance bal
        JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id
        JOIN inventory.batch b ON b.tenant_id = bal.tenant_id AND b.id = bal.batch_id
       WHERE bal.on_hand > 0 AND b.status = 'ACTIVE' AND b.expiry_date IS NOT NULL AND b.expiry_date >= $1::date AND b.expiry_date <= $1::date + $2::int
       GROUP BY bal.sku_id, w.branch_id, bal.batch_id, b.expiry_date
    )`;
  const closed = await tx.query(
    `${CTE}
     UPDATE inventory.alert a SET status = 'CLOSED', closed_at = now(), last_seen_at = now(),
            close_reason = CASE WHEN EXISTS (SELECT 1 FROM inventory.batch b WHERE b.id = a.batch_id AND b.expiry_date < $1::date) THEN 'EXPIRED' ELSE 'RESOLVED' END
      WHERE a.alert_type = 'NEAR_EXPIRY' AND a.status = 'OPEN'
        AND NOT EXISTS (SELECT 1 FROM risk r WHERE r.sku_id = a.sku_id AND r.branch_id = a.branch_id AND r.batch_id = a.batch_id)`,
    [asOf, days],
  );
  const opened = await tx.query<{ id: string; sku_id: string; branch_id: string; batch_id: string; inserted: boolean }>(
    `${CTE}
     INSERT INTO inventory.alert (tenant_id, id, alert_type, sku_id, branch_id, batch_id, qty, expiry_date, value_at_risk)
     SELECT shared.current_tenant(), gen_random_uuid(), 'NEAR_EXPIRY', r.sku_id, r.branch_id, r.batch_id, r.qty, r.expiry_date, round(r.value, 4) FROM risk r
     ON CONFLICT (tenant_id, alert_type, sku_id, branch_id, batch_id) WHERE status = 'OPEN'
       DO UPDATE SET qty = EXCLUDED.qty, expiry_date = EXCLUDED.expiry_date, value_at_risk = EXCLUDED.value_at_risk, last_seen_at = now()
     RETURNING id, sku_id, branch_id, batch_id, (xmax = 0) AS inserted`,
    [asOf, days],
  );
  let n = 0;
  for (const row of opened.rows)
    if (row.inserted) {
      n += 1;
      await emit(tx, 'Alert', row.id, 'BatchNearExpiry', { alertId: row.id, skuId: row.sku_id, branchId: row.branch_id, batchId: row.batch_id });
    }
  return { opened: n, closed: closed.rowCount ?? 0 };
}

/** The daily/hourly job body for one franchise. The scheduler that calls it per franchise is M16 (not built); until then it is an authorised API call (POST /inventory/jobs/run). */
export async function runStockJobs(
  tx: Tx,
): Promise<{ expired: number; reservationsExpired: number; lowStock: { opened: number; closed: number }; nearExpiry: { opened: number; closed: number } }> {
  const expired = await markExpiredBatches(tx);
  const reservations = await expireReservations(tx); // UC-312
  const nearExpiry = await refreshNearExpiry(tx);
  const lowStock = await refreshLowStock(tx);
  await audit(tx, 'inventory.jobs.run', 'inventory.alert', undefined, { expired: expired.length, lowOpened: lowStock.opened, nearOpened: nearExpiry.opened });
  return { expired: expired.length, reservationsExpired: reservations.expired, lowStock, nearExpiry };
}

export interface AlertRow {
  id: string;
  type: 'LOW_STOCK' | 'NEAR_EXPIRY';
  status: 'OPEN' | 'CLOSED';
  skuId: string;
  skuCode: string;
  skuName: string;
  branchId: string;
  branchName: string;
  batchId: string | null;
  batchNo: string | null;
  qty: string;
  threshold: string | null;
  expiryDate: string | null;
  daysLeft: number | null;
  valueAtRisk: string | null;
  openedAt: string;
  closedAt: string | null;
  closeReason: string | null;
  /** UC-077 step 3: what the user can do about it. */
  suggestions: string[];
}
export async function listAlerts(
  tx: Tx,
  access: StockAccess,
  f: { type?: string | undefined; status?: string | undefined; branchId?: string | undefined; limit?: number | undefined; offset?: number | undefined },
): Promise<{ items: AlertRow[]; total: number }> {
  const today = await businessToday(tx);
  const p: unknown[] = [today];
  const where: string[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  if (f.type !== undefined) {
    if (!['LOW_STOCK', 'NEAR_EXPIRY'].includes(f.type)) throw invalid([{ field: 'type', message: 'must be LOW_STOCK or NEAR_EXPIRY' }]);
    where.push(`a.alert_type = ${bind(f.type)}`);
  }
  const status = f.status ?? 'OPEN';
  if (!['OPEN', 'CLOSED'].includes(status)) throw invalid([{ field: 'status', message: 'must be OPEN or CLOSED' }]);
  where.push(`a.status = ${bind(status)}`);
  if (f.branchId !== undefined) {
    if (!UUID_RE.test(f.branchId)) throw invalid([{ field: 'branchId', message: 'must be an id' }]);
    where.push(`a.branch_id = ${bind(f.branchId.toLowerCase())}`);
  }
  if (access.scope.length > 0) where.push(`a.branch_id = ANY(${bind([...access.scope])}::uuid[])`);
  const W = `WHERE ${where.join(' AND ')}`;
  const FROM = `inventory.alert a JOIN catalogue.sku s ON s.tenant_id = a.tenant_id AND s.id = a.sku_id JOIN org.branch br ON br.tenant_id = a.tenant_id AND br.id = a.branch_id
      LEFT JOIN inventory.batch b ON b.tenant_id = a.tenant_id AND b.id = a.batch_id`;
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*) FILTER (WHERE $1::date IS NOT NULL)::text AS n FROM ${FROM} ${W}`, p)).rows[0]!.n);
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  const offset = Math.max(f.offset ?? 0, 0);
  const r = await tx.query(
    `SELECT a.id, a.alert_type, a.status, a.sku_id, s.code AS sku_code, s.name AS sku_name, a.branch_id, br.name AS branch_name, b.batch_no, a.batch_id, a.qty::text, a.threshold::text,
            to_char(a.expiry_date, 'YYYY-MM-DD') AS expiry_date, (a.expiry_date - $1::date) AS days_left, a.value_at_risk::text, a.opened_at, a.closed_at, a.close_reason
       FROM ${FROM} ${W}
      ORDER BY CASE WHEN a.alert_type = 'NEAR_EXPIRY' THEN a.expiry_date END NULLS LAST, a.opened_at DESC, a.id
      LIMIT ${limit} OFFSET ${offset}`,
    p,
  );
  return {
    total,
    items: r.rows.map((x) => ({
      id: x.id,
      type: x.alert_type,
      status: x.status,
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      branchId: x.branch_id,
      branchName: x.branch_name,
      batchId: x.batch_no ? x.batch_id : null,
      batchNo: x.batch_no ?? null,
      qty: x.qty,
      threshold: x.threshold ?? null,
      expiryDate: x.expiry_date ?? null,
      daysLeft: x.days_left === null || x.days_left === undefined ? null : Number(x.days_left),
      valueAtRisk: maskValue(access, x.value_at_risk),
      openedAt: (x.opened_at as Date).toISOString(),
      closedAt: x.closed_at ? (x.closed_at as Date).toISOString() : null,
      closeReason: x.close_reason ?? null,
      suggestions: x.alert_type === 'NEAR_EXPIRY' ? ['TRANSFER_TO_ANOTHER_BRANCH', 'RETURN_TO_SUPPLIER', 'PROMOTION'] : ['CREATE_PURCHASE_ORDER'],
    })),
  };
}

export function assertAlertId(id: string): void {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'alert not found');
}
