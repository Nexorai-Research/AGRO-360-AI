import type { Tx } from '#kernel';
import { Params, branchClause, can, canMargin, changePct, limitOf, oneOf, pct, previousRange, requireUuid, resolveRange, shiftDays, today } from './common.ts';
import type { ReportAccess } from './common.ts';

// UC-227 purchase analysis, UC-228 inventory reports, UC-237 expiry and damage loss. Reads reporting.ds_purchase_lines, ds_stock and ds_stock_movements.

const canValue = (a: ReportAccess): boolean => canMargin(a) || can(a, 'inventory.value.view');

// ---- UC-227 purchase analysis --------------------------------------------------------------------------------------------------------------------------------------
const P_DIMS = {
  supplier: { key: `supplier_id::text`, label: `supplier` },
  brand: { key: `coalesce(brand_id::text, '-')`, label: `brand` },
  product: { key: `coalesce(sku_id::text, '-')`, label: `product` },
  category: { key: `category`, label: `category` },
  branch: { key: `branch_id::text`, label: `branch` },
  month: { key: `to_char("date", 'YYYY-MM')`, label: `to_char("date", 'YYYY-MM')` },
  day: { key: `to_char("date", 'YYYY-MM-DD')`, label: `to_char("date", 'YYYY-MM-DD')` },
} as const;
export const PURCHASE_DIMS = Object.keys(P_DIMS) as (keyof typeof P_DIMS)[];

async function purchaseTotal(tx: Tx, a: ReportAccess, from: string, to: string, branchId?: string): Promise<{ value: string; bills: number }> {
  const p = new Params();
  const w = `"date" BETWEEN ${p.add(from)}::date AND ${p.add(to)}::date${branchClause(p, 'branch_id', a, branchId)}`;
  const t = (
    await tx.query(
      `SELECT round(coalesce(sum(value),0),2)::text AS value, count(DISTINCT doc_id) FILTER (WHERE kind = 'BILL')::int AS bills FROM reporting.ds_purchase_lines WHERE ${w}`,
      p.list,
    )
  ).rows[0]!;
  return { value: t.value, bills: t.bills };
}

export async function purchaseAnalysis(
  tx: Tx,
  a: ReportAccess,
  f: { from?: string | undefined; to?: string | undefined; branchId?: string | undefined; groupBy?: string | undefined; limit?: number | undefined },
) {
  const r = resolveRange(f, await today(tx));
  const dim = oneOf(f.groupBy, PURCHASE_DIMS, 'groupBy', 'supplier');
  const branchId = requireUuid(f.branchId, 'branchId');
  const limit = limitOf(f.limit, 200, 2000);
  const d = P_DIMS[dim];
  const p = new Params();
  const w = `"date" BETWEEN ${p.add(r.from)}::date AND ${p.add(r.to)}::date${branchClause(p, 'branch_id', a, branchId)}`;
  const lim = p.add(limit);
  const res = await tx.query(
    `SELECT ${d.key} AS key, ${d.label} AS label, round(sum(quantity),3)::text AS quantity, round(sum(value),2)::text AS value, round(sum(tax),2)::text AS tax,
            count(DISTINCT doc_id) FILTER (WHERE kind = 'BILL')::int AS bills
       FROM reporting.ds_purchase_lines WHERE ${w} GROUP BY ${d.key}, ${d.label}
      ORDER BY ${dim === 'month' || dim === 'day' ? d.key : `sum(value) DESC, ${d.label}`} LIMIT ${lim}`,
    p.list,
  );
  const t = await purchaseTotal(tx, a, r.from, r.to, branchId);
  const prev = previousRange(r);
  const pt = await purchaseTotal(tx, a, prev.from, prev.to, branchId);
  // price variance (the price actually paid against the order rate, and its spread over the period) for products bought in the period
  const q = new Params();
  const w2 = `"date" BETWEEN ${q.add(r.from)}::date AND ${q.add(r.to)}::date${branchClause(q, 'branch_id', a, branchId)}`;
  const variance = (
    await tx.query(
      `SELECT sku_id::text AS key, product AS label, round(min(unit_cost),4)::text AS min_rate, round(max(unit_cost),4)::text AS max_rate,
              round(sum(value) / nullif(sum(quantity),0),4)::text AS avg_rate, round(avg(po_rate),4)::text AS avg_po_rate, round(sum(variance),2)::text AS billed_variance,
              count(DISTINCT supplier_id)::int AS suppliers
         FROM reporting.ds_purchase_lines WHERE ${w2} AND kind = 'BILL' AND quantity > 0 GROUP BY sku_id, product
        HAVING max(unit_cost) > min(unit_cost) OR sum(variance) <> 0 ORDER BY (max(unit_cost) - min(unit_cost)) / nullif(min(unit_cost),0) DESC NULLS LAST LIMIT 50`,
      q.list,
    )
  ).rows;
  return {
    from: r.from,
    to: r.to,
    groupBy: dim,
    rows: res.rows.map((x) => ({
      key: x.key,
      label: x.label,
      quantity: x.quantity,
      value: x.value,
      tax: x.tax,
      bills: x.bills,
      avgRate: Number(x.quantity) > 0 ? (Number(x.value) / Number(x.quantity)).toFixed(4) : null,
      sharePct: pct(x.value, t.value),
    })),
    truncated: res.rows.length >= limit,
    totals: { value: t.value, bills: t.bills },
    previous: { from: prev.from, to: prev.to, value: pt.value, changePct: changePct(t.value, pt.value) },
    priceVariance: variance.map((x) => ({
      key: x.key,
      label: x.label,
      minRate: x.min_rate,
      maxRate: x.max_rate,
      avgRate: x.avg_rate,
      avgOrderRate: x.avg_po_rate,
      spreadPct: Number(x.min_rate) > 0 ? changePct(x.max_rate, x.min_rate) : null,
      billedVariance: x.billed_variance,
      suppliers: x.suppliers,
    })),
    asOf: new Date().toISOString(),
  };
}

// ---- UC-228 inventory reports ----------------------------------------------------------------------------------------------------------------------------------------
export const INVENTORY_TYPES = ['stock', 'expiry', 'ageing', 'movement', 'slow', 'lowstock'] as const;
export type InventoryType = (typeof INVENTORY_TYPES)[number];
const S_DIMS = {
  product: { key: `sku_id::text`, label: `product` },
  category: { key: `category`, label: `category` },
  brand: { key: `coalesce(brand_id::text, '-')`, label: `brand` },
  branch: { key: `branch_id::text`, label: `branch` },
  warehouse: { key: `warehouse_id::text`, label: `branch || ' / ' || warehouse` },
} as const;
const M_DIMS = {
  product: { key: `sku_id::text`, label: `product` },
  category: { key: `category`, label: `category` },
  brand: { key: `coalesce(brand_id::text, '-')`, label: `brand` },
  branch: { key: `branch_id::text`, label: `branch` },
} as const;

export interface InventoryFilter {
  type: string;
  from?: string | undefined;
  to?: string | undefined;
  branchId?: string | undefined;
  groupBy?: string | undefined;
  days?: number | undefined;
  limit?: number | undefined;
}

export async function inventoryReport(tx: Tx, a: ReportAccess, f: InventoryFilter) {
  const type = oneOf(f.type, INVENTORY_TYPES, 'type', 'stock');
  const todayIso = await today(tx);
  const branchId = requireUuid(f.branchId, 'branchId');
  const limit = limitOf(f.limit, 500, 5000);
  const value = canValue(a);
  const asOf = new Date().toISOString();
  const p = new Params();
  const scope = branchClause(p, 'branch_id', a, branchId);

  if (type === 'stock') {
    const dim = oneOf(f.groupBy, Object.keys(S_DIMS) as (keyof typeof S_DIMS)[], 'groupBy', 'product');
    const d = S_DIMS[dim];
    const lim = p.add(limit);
    const res = await tx.query(
      `SELECT ${d.key} AS key, ${d.label} AS label, round(sum(quantity),3)::text AS quantity, round(sum(reserved),3)::text AS reserved, round(sum(value),2)::text AS value, count(DISTINCT batch_id)::int AS batches
         FROM reporting.ds_stock WHERE quantity <> 0${scope} GROUP BY ${d.key}, ${d.label} ORDER BY sum(value) DESC, ${d.label} LIMIT ${lim}`,
      p.list,
    );
    const tot = res.rows.reduce((s, x) => s + Number(x.value), 0);
    return {
      type,
      groupBy: dim,
      asOn: todayIso,
      rows: res.rows.map((x) => ({
        key: x.key,
        label: x.label,
        quantity: x.quantity,
        reserved: x.reserved,
        available: (Number(x.quantity) - Number(x.reserved)).toFixed(3),
        batches: x.batches,
        value: value ? x.value : null,
      })),
      totals: { value: value ? tot.toFixed(2) : null },
      asOf,
    };
  }

  if (type === 'expiry') {
    const days = f.days ?? 90;
    if (!Number.isInteger(days) || days < 1 || days > 730) throw new RangeError('days must be 1..730');
    const lim = p.add(limit);
    const lastDay = p.add(shiftDays(todayIso, days));
    const res = await tx.query(
      `SELECT sku_id::text AS sku_id, product, batch_no, branch, warehouse, expiry::text AS expiry, (expiry - ${p.add(todayIso)}::date)::int AS days_left, batch_status AS status,
              round(sum(quantity),3)::text AS quantity, round(sum(value),2)::text AS value
         FROM reporting.ds_stock WHERE quantity > 0 AND expiry IS NOT NULL AND expiry <= ${lastDay}::date${scope}
        GROUP BY sku_id, product, batch_no, branch, warehouse, expiry, batch_status ORDER BY expiry, product LIMIT ${lim}`,
      p.list,
    );
    const bucket = (lo: number, hi: number): { qty: number; val: number } => {
      const rows = res.rows.filter((x) => x.days_left >= lo && x.days_left <= hi);
      return { qty: rows.length, val: rows.reduce((s, x) => s + Number(x.value), 0) };
    };
    const b = { expired: bucket(-100000, -1), d30: bucket(0, 30), d60: bucket(31, 60), d90: bucket(61, 90) };
    return {
      type,
      asOn: todayIso,
      withinDays: days,
      rows: res.rows.map((x) => ({
        skuId: x.sku_id,
        product: x.product,
        batchNo: x.batch_no,
        branch: x.branch,
        warehouse: x.warehouse,
        expiry: x.expiry,
        daysLeft: x.days_left,
        status: x.status,
        quantity: x.quantity,
        value: value ? x.value : null,
      })),
      buckets: {
        expired: { batches: b.expired.qty, value: value ? b.expired.val.toFixed(2) : null },
        within30: { batches: b.d30.qty, value: value ? b.d30.val.toFixed(2) : null },
        within60: { batches: b.d60.qty, value: value ? b.d60.val.toFixed(2) : null },
        within90: { batches: b.d90.qty, value: value ? b.d90.val.toFixed(2) : null },
      },
      asOf,
    };
  }

  if (type === 'ageing') {
    const lim = p.add(limit);
    const today$ = p.add(todayIso);
    const age = `(${today$}::date - received_date)`;
    const res = await tx.query(
      `SELECT sku_id::text AS key, product AS label,
              round(coalesce(sum(value) FILTER (WHERE ${age} <= 30),0),2)::text AS b30, round(coalesce(sum(value) FILTER (WHERE ${age} BETWEEN 31 AND 60),0),2)::text AS b60,
              round(coalesce(sum(value) FILTER (WHERE ${age} BETWEEN 61 AND 90),0),2)::text AS b90, round(coalesce(sum(value) FILTER (WHERE ${age} BETWEEN 91 AND 180),0),2)::text AS b180,
              round(coalesce(sum(value) FILTER (WHERE ${age} > 180),0),2)::text AS b180p, round(coalesce(sum(value) FILTER (WHERE received_date IS NULL),0),2)::text AS unknown,
              round(sum(value),2)::text AS total, round(sum(quantity),3)::text AS quantity
         FROM reporting.ds_stock WHERE quantity > 0${scope} GROUP BY sku_id, product ORDER BY sum(value) DESC LIMIT ${lim}`,
      p.list,
    );
    const sum = (k: string): string => res.rows.reduce((s, x) => s + Number(x[k]), 0).toFixed(2);
    return {
      type,
      asOn: todayIso,
      rows: res.rows.map((x) => ({
        key: x.key,
        label: x.label,
        quantity: x.quantity,
        upTo30: value ? x.b30 : null,
        d31to60: value ? x.b60 : null,
        d61to90: value ? x.b90 : null,
        d91to180: value ? x.b180 : null,
        over180: value ? x.b180p : null,
        unknownAge: value ? x.unknown : null,
        total: value ? x.total : null,
      })),
      buckets: value
        ? {
            upTo30: sum('b30'),
            d31to60: sum('b60'),
            d61to90: sum('b90'),
            d91to180: sum('b180'),
            over180: sum('b180p'),
            unknownAge: sum('unknown'),
            total: sum('total'),
          }
        : null,
      asOf,
    };
  }

  if (type === 'movement') {
    const r = resolveRange(f, todayIso);
    const dim = oneOf(f.groupBy, Object.keys(M_DIMS) as (keyof typeof M_DIMS)[], 'groupBy', 'product');
    const d = M_DIMS[dim];
    const from = p.add(r.from);
    const to = p.add(r.to);
    const lim = p.add(limit);
    const res = await tx.query(
      `SELECT ${d.key} AS key, ${d.label} AS label,
              round(coalesce(sum(quantity) FILTER (WHERE "date" < ${from}::date),0),3)::text AS opening,
              round(coalesce(sum(quantity) FILTER (WHERE "date" BETWEEN ${from}::date AND ${to}::date AND quantity > 0),0),3)::text AS qty_in,
              round(coalesce(-sum(quantity) FILTER (WHERE "date" BETWEEN ${from}::date AND ${to}::date AND quantity < 0),0),3)::text AS qty_out,
              round(coalesce(sum(quantity) FILTER (WHERE "date" <= ${to}::date),0),3)::text AS closing,
              round(coalesce(sum(value) FILTER (WHERE "date" <= ${to}::date),0),2)::text AS closing_value
         FROM reporting.ds_stock_movements WHERE "date" <= ${to}::date${scope} GROUP BY ${d.key}, ${d.label}
       HAVING sum(quantity) FILTER (WHERE "date" <= ${to}::date) <> 0 OR sum(quantity) FILTER (WHERE "date" BETWEEN ${from}::date AND ${to}::date) <> 0 ORDER BY ${d.label} LIMIT ${lim}`,
      p.list,
    );
    return {
      type,
      from: r.from,
      to: r.to,
      groupBy: dim,
      rows: res.rows.map((x) => ({
        key: x.key,
        label: x.label,
        opening: x.opening,
        in: x.qty_in,
        out: x.qty_out,
        closing: x.closing,
        closingValue: value ? x.closing_value : null,
      })),
      asOf,
    };
  }

  if (type === 'slow') {
    const days = f.days ?? 90;
    if (!Number.isInteger(days) || days < 7 || days > 730) throw new RangeError('days must be 7..730');
    const since = p.add(shiftDays(todayIso, -days));
    const lim = p.add(limit);
    const res = await tx.query(
      `SELECT s.sku_id::text AS key, s.product AS label, round(sum(s.quantity),3)::text AS quantity, round(sum(s.value),2)::text AS value,
              (SELECT max(m."date") FROM reporting.ds_stock_movements m WHERE m.sku_id = s.sku_id AND m.movement_type = 'SALE_ISSUE')::text AS last_sale
         FROM reporting.ds_stock s WHERE s.quantity > 0${scope.replaceAll('branch_id', 's.branch_id')}
          AND NOT EXISTS (SELECT 1 FROM reporting.ds_stock_movements m WHERE m.sku_id = s.sku_id AND m.movement_type = 'SALE_ISSUE' AND m."date" >= ${since}::date)
        GROUP BY s.sku_id, s.product ORDER BY sum(s.value) DESC LIMIT ${lim}`,
      p.list,
    );
    return {
      type,
      asOn: todayIso,
      noSaleDays: days,
      rows: res.rows.map((x) => ({ key: x.key, label: x.label, quantity: x.quantity, value: value ? x.value : null, lastSale: x.last_sale })),
      asOf,
    };
  }

  // lowstock
  const lim = p.add(limit);
  const res = await tx.query(
    `SELECT sku_id::text AS key, product AS label, round(sum(quantity),3)::text AS quantity, max(reorder_level)::text AS reorder_level
       FROM reporting.ds_stock WHERE reorder_level > 0${scope} GROUP BY sku_id, product HAVING sum(quantity) <= max(reorder_level) ORDER BY sum(quantity) - max(reorder_level), product LIMIT ${lim}`,
    p.list,
  );
  return {
    type: 'lowstock' as const,
    asOn: todayIso,
    rows: res.rows.map((x) => ({
      key: x.key,
      label: x.label,
      quantity: x.quantity,
      reorderLevel: x.reorder_level,
      shortfall: (Number(x.reorder_level) - Number(x.quantity)).toFixed(3),
    })),
    asOf,
  };
}

// ---- UC-237 expiry and damage loss ----------------------------------------------------------------------------------------------------------------------------------
const L_DIMS = {
  product: { key: `sku_id::text`, label: `product` },
  brand: { key: `coalesce(brand_id::text, '-')`, label: `brand` },
  category: { key: `category`, label: `category` },
  branch: { key: `branch_id::text`, label: `branch` },
  reason: { key: `coalesce(reason_code, movement_type)`, label: `coalesce(reason_code, movement_type)` },
  month: { key: `to_char("date", 'YYYY-MM')`, label: `to_char("date", 'YYYY-MM')` },
} as const;
export const LOSS_DIMS = Object.keys(L_DIMS) as (keyof typeof L_DIMS)[];
/** A movement counts as a loss when it is a damage / expiry write-off or a loss-reason stock decrease. */
const LOSS_SQL = `(movement_type = 'DAMAGE_WRITEOFF' OR (movement_type = 'ADJUST_MINUS' AND coalesce(reason_code, '') IN ('DAMAGE','THEFT','SAMPLE','LEAKAGE','EXPIRED')))`;

export async function lossReport(
  tx: Tx,
  a: ReportAccess,
  f: { from?: string | undefined; to?: string | undefined; branchId?: string | undefined; groupBy?: string | undefined; limit?: number | undefined },
) {
  const r = resolveRange(f, await today(tx), 90);
  const dim = oneOf(f.groupBy, LOSS_DIMS, 'groupBy', 'product');
  const branchId = requireUuid(f.branchId, 'branchId');
  const limit = limitOf(f.limit, 200, 2000);
  const d = L_DIMS[dim];
  const p = new Params();
  const w = `"date" BETWEEN ${p.add(r.from)}::date AND ${p.add(r.to)}::date AND ${LOSS_SQL}${branchClause(p, 'branch_id', a, branchId)}`;
  const lim = p.add(limit);
  const res = await tx.query(
    `SELECT ${d.key} AS key, ${d.label} AS label, round(abs(sum(quantity)),3)::text AS quantity, round(abs(sum(value)),2)::text AS value, count(*)::int AS movements
       FROM reporting.ds_stock_movements WHERE ${w} GROUP BY ${d.key}, ${d.label} ORDER BY abs(sum(value)) DESC, ${d.label} LIMIT ${lim}`,
    p.list,
  );
  const q = new Params();
  const w2 = `"date" BETWEEN ${q.add(r.from)}::date AND ${q.add(r.to)}::date AND ${LOSS_SQL}${branchClause(q, 'branch_id', a, branchId)}`;
  const tot = (
    await tx.query(
      `SELECT round(coalesce(abs(sum(value)),0),2)::text AS value, round(coalesce(abs(sum(quantity)),0),3)::text AS quantity FROM reporting.ds_stock_movements WHERE ${w2}`,
      q.list,
    )
  ).rows[0]!;
  const s = new Params();
  const w3 = `"date" BETWEEN ${s.add(r.from)}::date AND ${s.add(r.to)}::date AND kind = 'RETURN'${branchClause(s, 'branch_id', a, branchId)}`;
  const rec = (await tx.query(`SELECT round(coalesce(-sum(value),0),2)::text AS v FROM reporting.ds_purchase_lines WHERE ${w3}`, s.list)).rows[0]!.v as string;
  const sales = new Params();
  const w4 = `"date" BETWEEN ${sales.add(r.from)}::date AND ${sales.add(r.to)}::date AND kind = 'SALE'${branchClause(sales, 'branch_id', a, branchId)}`;
  const soldCost = (await tx.query(`SELECT round(coalesce(sum(cost),0),2)::text AS v FROM reporting.ds_sales_lines WHERE ${w4}`, sales.list)).rows[0]!
    .v as string;
  return {
    from: r.from,
    to: r.to,
    groupBy: dim,
    rows: res.rows.map((x) => ({
      key: x.key,
      label: x.label,
      quantity: x.quantity,
      value: x.value,
      movements: x.movements,
      sharePct: pct(x.value, tot.value),
    })),
    truncated: res.rows.length >= limit,
    totals: {
      lossValue: tot.value,
      lossQuantity: tot.quantity,
      returnedToSuppliers: rec,
      netLoss: Math.max(0, Number(tot.value) - Number(rec)).toFixed(2),
      lossPctOfCostSold: pct(tot.value, soldCost),
    },
    notes: [
      'Loss = damage and expiry write-offs plus stock decreases for damage, theft, sample or leakage. Returned to suppliers = purchase returns booked in the period.',
    ],
    asOf: new Date().toISOString(),
  };
}
