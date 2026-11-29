import type { Tx } from '#kernel';
import {
  Params,
  branchClause,
  canMargin,
  canSeeCustomers,
  changePct,
  limitOf,
  maskedCustomer,
  num,
  oneOf,
  pct,
  previousRange,
  requireUuid,
  resolveRange,
  today,
} from './common.ts';
import type { Range, ReportAccess } from './common.ts';
import { billsPerHour } from '../domain/metrics.ts';
import { customerSource, daySource, ensureSalesSummary } from './summary.ts';

// UC-226 sales analysis, UC-229 product profitability, UC-238 staff productivity, UC-239 customer analytics. All read reporting.ds_sales_lines
// (finalized invoice lines plus sales-return lines as negatives; cancelled invoices are never in it).

/** Group-by dimensions: the SQL is fixed here, a caller only picks the name. `key` identifies the group, `label` is what a person reads. */
const DIMS = {
  product: { key: `sku_id::text`, label: `product` },
  brand: { key: `coalesce(brand_id::text, '-')`, label: `brand` },
  category: { key: `coalesce(category_id::text, '-')`, label: `category` },
  village: { key: `village`, label: `village` },
  cashier: { key: `coalesce(cashier_id::text, '-')`, label: `cashier` },
  branch: { key: `branch_id::text`, label: `branch` },
  customer: { key: `coalesce(customer_id::text, 'walk-in')`, label: `customer` },
  crop: { key: `coalesce(crop, 'Unspecified')`, label: `coalesce(crop, 'Unspecified')` },
  day: { key: `to_char("date", 'YYYY-MM-DD')`, label: `to_char("date", 'YYYY-MM-DD')` },
  month: { key: `to_char("date", 'YYYY-MM')`, label: `to_char("date", 'YYYY-MM')` },
} as const;
export type SalesDim = keyof typeof DIMS;
export const SALES_DIMS = Object.keys(DIMS) as SalesDim[];

export interface SalesFilter {
  from?: string | undefined;
  to?: string | undefined;
  branchId?: string | undefined;
  groupBy?: string | undefined;
  thenBy?: string | undefined;
  limit?: number | undefined;
}
export interface SalesRow {
  key: string;
  label: string;
  key2?: string;
  label2?: string;
  quantity: string;
  netSales: string;
  discount: string;
  bills: number | null;
  avgBill: string | null;
  sharePct: string | null;
  cost: string | null;
  margin: string | null;
  marginPct: string | null;
}

export interface Tot {
  quantity: string;
  netSales: string;
  discount: string;
  bills: number;
  cost: string;
  margin: string;
}
export async function salesTotals(tx: Tx, r: Range, a: ReportAccess, branchId?: string, todayIso?: string): Promise<Tot> {
  const now = todayIso ?? (await today(tx));
  await ensureSalesSummary(tx, now);
  const p = new Params();
  const src = daySource(p, r, now);
  const scope = branchClause(p, 's.branch_id', a, branchId);
  const t = (
    await tx.query(
      `SELECT round(coalesce(sum(quantity),0),3)::text AS quantity, round(coalesce(sum(value),0),2)::text AS net_sales, round(coalesce(sum(discount),0),2)::text AS discount,
              round(coalesce(sum(cost),0),2)::text AS cost, round(coalesce(sum(margin),0),2)::text AS margin FROM ${src} WHERE true${scope}`,
      p.list,
    )
  ).rows[0]!;
  const q = new Params();
  const csrc = customerSource(q, r, now);
  const bills = (await tx.query(`SELECT coalesce(sum(bills),0)::int AS n FROM ${csrc} WHERE true${branchClause(q, 'c.branch_id', a, branchId)}`, q.list))
    .rows[0]!.n as number;
  return { quantity: t.quantity, netSales: t.net_sales, discount: t.discount, bills, cost: t.cost, margin: t.margin };
}

/** Group-bys the projection can answer. product has an exact bill count; branch, month and day take it from the customer projection; brand and category cannot count bills (a bill can hold several brands). */
const FAST = {
  product: { key: `s.sku_id::text`, label: `k.name`, ckey: null },
  brand: { key: `coalesce(k.brand_id::text, '-')`, label: `coalesce(br.name, 'No brand')`, ckey: null },
  category: { key: `coalesce(k.category_id::text, '-')`, label: `coalesce(ct.name, 'Uncategorised')`, ckey: null },
  branch: { key: `s.branch_id::text`, label: `b.name`, ckey: `c.branch_id::text` },
  month: { key: `to_char(s.day, 'YYYY-MM')`, label: `to_char(s.day, 'YYYY-MM')`, ckey: `to_char(c.day, 'YYYY-MM')` },
  day: { key: `to_char(s.day, 'YYYY-MM-DD')`, label: `to_char(s.day, 'YYYY-MM-DD')`, ckey: `to_char(c.day, 'YYYY-MM-DD')` },
} as const;

export async function salesAnalysis(tx: Tx, a: ReportAccess, f: SalesFilter) {
  const todayIso = await today(tx);
  const r = resolveRange(f, todayIso);
  const dim = oneOf(f.groupBy, SALES_DIMS, 'groupBy', 'product');
  const dim2 = f.thenBy ? oneOf(f.thenBy, SALES_DIMS, 'thenBy', 'month') : undefined;
  const branchId = requireUuid(f.branchId, 'branchId');
  const limit = limitOf(f.limit, 200, 2000);
  const margin = canMargin(a);
  const d1 = DIMS[dim];
  const d2 = dim2 ? DIMS[dim2] : undefined;
  let res: { rows: Record<string, any>[] };
  if (!dim2 && dim in FAST) {
    // closed days from the projection, today live: a year of 1,000,000 lines is a few thousand rows
    const f1 = FAST[dim as keyof typeof FAST];
    await ensureSalesSummary(tx, todayIso);
    const p = new Params();
    const src = daySource(p, r, todayIso);
    const scope = branchClause(p, 's.branch_id', a, branchId);
    const lim = p.add(limit);
    res = await tx.query(
      `SELECT ${f1.key} AS key, ${f1.label} AS label, round(sum(s.quantity),3)::text AS quantity, round(sum(s.value),2)::text AS net_sales, round(sum(s.discount),2)::text AS discount,
              ${dim === 'product' ? 'sum(s.bill_count)::int' : 'NULL::int'} AS bills, round(sum(s.cost),2)::text AS cost, round(sum(s.margin),2)::text AS margin
         FROM ${src} JOIN catalogue.sku k ON k.id = s.sku_id JOIN org.branch b ON b.id = s.branch_id
         LEFT JOIN catalogue.brand br ON br.id = k.brand_id LEFT JOIN catalogue.category ct ON ct.id = k.category_id
        WHERE true${scope} GROUP BY ${f1.key}, ${f1.label}
        ORDER BY ${dim === 'day' || dim === 'month' ? f1.key : `sum(s.value) DESC, ${f1.label}`} LIMIT ${lim}`,
      p.list,
    );
    if (f1.ckey) {
      const q = new Params();
      const csrc = customerSource(q, r, todayIso);
      const bills = new Map(
        (
          await tx.query(
            `SELECT ${f1.ckey} AS key, sum(c.bills)::int AS bills FROM ${csrc} WHERE true${branchClause(q, 'c.branch_id', a, branchId)} GROUP BY 1`,
            q.list,
          )
        ).rows.map((x) => [x.key as string, x.bills as number]),
      );
      for (const row of res.rows) row.bills = bills.get(row.key) ?? 0;
    }
  } else {
    const p = new Params();
    const where = `"date" BETWEEN ${p.add(r.from)}::date AND ${p.add(r.to)}::date${branchClause(p, 'branch_id', a, branchId)}`;
    const lim = p.add(limit);
    res = await tx.query(
      `SELECT ${d1.key} AS key, ${d1.label} AS label${d2 ? `, ${d2.key} AS key2, ${d2.label} AS label2` : ''},
              round(sum(quantity),3)::text AS quantity, round(sum(value),2)::text AS net_sales, round(sum(discount),2)::text AS discount,
              count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE')::int AS bills, round(sum(cost),2)::text AS cost, round(sum(margin),2)::text AS margin
         FROM reporting.ds_sales_lines WHERE ${where}
        GROUP BY ${d1.key}, ${d1.label}${d2 ? `, ${d2.key}, ${d2.label}` : ''}
        ORDER BY ${dim === 'day' || dim === 'month' ? `${d1.key}` : `sum(value) DESC, ${d1.label}`}${d2 ? `, ${d2.key}` : ''} LIMIT ${lim}`,
      p.list,
    );
  }
  const t = await salesTotals(tx, r, a, branchId, todayIso);
  const prev = previousRange(r);
  const pt = await salesTotals(tx, prev, a, branchId, todayIso);
  const mask = (name: string | null, id: string | null): string =>
    dim === 'customer' && !canSeeCustomers(a) ? maskedCustomer(id === 'walk-in' ? null : id) : (name ?? '');
  const rows: SalesRow[] = res.rows.map((x) => ({
    key: x.key,
    label: dim === 'customer' ? mask(x.label, x.key) : x.label,
    ...(d2 ? { key2: x.key2, label2: x.label2 } : {}),
    quantity: x.quantity,
    netSales: x.net_sales,
    discount: x.discount,
    bills: x.bills,
    avgBill: x.bills !== null && x.bills > 0 ? (Number(x.net_sales) / x.bills).toFixed(2) : null,
    sharePct: pct(x.net_sales, t.netSales),
    cost: margin ? x.cost : null,
    margin: margin ? x.margin : null,
    marginPct: margin ? pct(x.margin, x.net_sales) : null,
  }));
  return {
    from: r.from,
    to: r.to,
    groupBy: dim,
    thenBy: dim2 ?? null,
    rows,
    truncated: res.rows.length >= limit,
    totals: {
      quantity: t.quantity,
      netSales: t.netSales,
      discount: t.discount,
      bills: t.bills,
      avgBill: t.bills > 0 ? (Number(t.netSales) / t.bills).toFixed(2) : null,
      discountPct: pct(t.discount, Number(t.netSales) + Number(t.discount)),
      cost: margin ? t.cost : null,
      margin: margin ? t.margin : null,
      marginPct: margin ? pct(t.margin, t.netSales) : null,
    },
    previous: {
      from: prev.from,
      to: prev.to,
      netSales: pt.netSales,
      changePct: changePct(t.netSales, pt.netSales),
      discount: pt.discount,
      bills: pt.bills,
      margin: margin ? pt.margin : null,
    },
    asOf: new Date().toISOString(),
  };
}

// ---- UC-229 profitability ------------------------------------------------------------------------------------------------------------------------------------------------
const PROFIT_DIMS = {
  product: DIMS.product,
  brand: DIMS.brand,
  category: DIMS.category,
  batch: { key: `coalesce(batch_id::text, '-')`, label: `product || ' / ' || coalesce(batch_no, 'no batch')` },
} as const;
export const PROFIT_GROUPS = Object.keys(PROFIT_DIMS) as (keyof typeof PROFIT_DIMS)[];

export async function profitability(
  tx: Tx,
  a: ReportAccess,
  f: {
    from?: string | undefined;
    to?: string | undefined;
    branchId?: string | undefined;
    groupBy?: string | undefined;
    limit?: number | undefined;
    discountPct?: string | undefined;
  },
) {
  const r = resolveRange(f, await today(tx));
  const dim = oneOf(f.groupBy, PROFIT_GROUPS, 'groupBy', 'product');
  const branchId = requireUuid(f.branchId, 'branchId');
  const limit = limitOf(f.limit, 200, 2000);
  const threshold = f.discountPct === undefined ? 15 : Number(f.discountPct);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) throw new RangeError('discountPct must be 0..100');
  const p = new Params();
  const where = `"date" BETWEEN ${p.add(r.from)}::date AND ${p.add(r.to)}::date${branchClause(p, 'branch_id', a, branchId)}`;
  const d = PROFIT_DIMS[dim];
  const lim = p.add(limit);
  const res = await tx.query(
    `SELECT ${d.key} AS key, ${d.label} AS label, round(sum(quantity),3)::text AS quantity, round(sum(value),2)::text AS net_sales, round(sum(cost),2)::text AS cost,
            round(sum(margin),2)::text AS margin, round(sum(discount),2)::text AS discount
       FROM reporting.ds_sales_lines WHERE ${where} GROUP BY ${d.key}, ${d.label} ORDER BY sum(margin) DESC, ${d.label} LIMIT ${lim}`,
    p.list,
  );
  const t = await salesTotals(tx, r, a, branchId);
  // profit leakage (SRC-244): sold below cost, heavy discounting, and the cost of returns
  const q = new Params();
  const w2 = `"date" BETWEEN ${q.add(r.from)}::date AND ${q.add(r.to)}::date${branchClause(q, 'branch_id', a, branchId)}`;
  const below = (
    await tx.query(
      `SELECT sku_id::text AS key, product AS label, round(sum(quantity),3)::text AS quantity, round(sum(value),2)::text AS net_sales, round(sum(cost),2)::text AS cost, round(sum(margin),2)::text AS loss,
              count(DISTINCT doc_id)::int AS bills, round(sum(discount),2)::text AS discount
         FROM reporting.ds_sales_lines WHERE ${w2} AND kind = 'SALE' AND margin < 0 GROUP BY sku_id, product ORDER BY sum(margin) LIMIT 50`,
      q.list,
    )
  ).rows;
  const q2 = new Params();
  const w3 = `"date" BETWEEN ${q2.add(r.from)}::date AND ${q2.add(r.to)}::date${branchClause(q2, 'branch_id', a, branchId)}`;
  const thr = q2.add(threshold);
  const heavy = (
    await tx.query(
      `SELECT sku_id::text AS key, product AS label, count(*)::int AS lines, round(sum(discount),2)::text AS discount, round(sum(value + discount),2)::text AS gross,
              round(100 * sum(discount) / nullif(sum(value + discount), 0), 1)::text AS discount_pct, round(max(100 * discount / nullif(value + discount, 0)), 1)::text AS max_pct,
              round(sum(value),2)::text AS net_sales, round(sum(margin),2)::text AS margin, count(DISTINCT doc_id)::int AS bills
         FROM reporting.ds_sales_lines WHERE ${w3} AND kind = 'SALE' AND discount > 0 AND 100 * discount / nullif(value + discount, 0) >= ${thr}::numeric
        GROUP BY sku_id, product ORDER BY sum(discount) DESC LIMIT 50`,
      q2.list,
    )
  ).rows;
  // every billed line falls in one discount band (no discount, under the heavy threshold, heavy, very heavy); lines sold below cost are counted separately because a line can be both
  const qb = new Params();
  const wb = `"date" BETWEEN ${qb.add(r.from)}::date AND ${qb.add(r.to)}::date${branchClause(qb, 'branch_id', a, branchId)}`;
  const thrB = qb.add(threshold);
  const veryHeavy = Math.max(25, threshold + 10);
  const vhB = qb.add(veryHeavy);
  const bandRows = (
    await tx.query(
      `WITH l AS (SELECT discount, value, margin, doc_id, coalesce(100 * discount / nullif(value + discount, 0), 0) AS pct
                    FROM reporting.ds_sales_lines WHERE ${wb} AND kind = 'SALE')
       SELECT CASE WHEN discount <= 0 THEN 'none' WHEN pct < ${thrB}::numeric THEN 'low' WHEN pct < ${vhB}::numeric THEN 'heavy' ELSE 'severe' END AS band,
              count(*)::int AS lines, round(sum(value + discount),2)::text AS gross, round(sum(discount),2)::text AS discount, round(sum(value),2)::text AS net_sales, round(sum(margin),2)::text AS margin
         FROM l GROUP BY 1`,
      qb.list,
    )
  ).rows;
  const qc = new Params();
  const wc = `"date" BETWEEN ${qc.add(r.from)}::date AND ${qc.add(r.to)}::date${branchClause(qc, 'branch_id', a, branchId)}`;
  const costRow = (
    await tx.query(
      `SELECT count(*)::int AS lines, round(coalesce(sum(value + discount),0),2)::text AS gross, round(coalesce(sum(discount),0),2)::text AS discount, round(coalesce(sum(value),0),2)::text AS net_sales,
              round(coalesce(sum(margin),0),2)::text AS margin FROM reporting.ds_sales_lines WHERE ${wc} AND kind = 'SALE' AND margin < 0`,
      qc.list,
    )
  ).rows[0]!;
  bandRows.push({
    band: 'below',
    lines: costRow.lines,
    gross: costRow.gross,
    discount: costRow.discount,
    net_sales: costRow.net_sales,
    margin: costRow.margin,
  });
  const bandOf = (k: string) => bandRows.find((x) => x.band === k);
  const bandDefs: [string, string][] = [
    ['none', 'No discount'],
    ['low', `Under ${threshold}%`],
    ['heavy', `${threshold}% to under ${veryHeavy}%`],
    ['severe', `${veryHeavy}% or more`],
    ['below', 'Sold below cost'],
  ];
  const q3 = new Params();
  const w4 = `"date" BETWEEN ${q3.add(r.from)}::date AND ${q3.add(r.to)}::date${branchClause(q3, 'branch_id', a, branchId)}`;
  const ret = (
    await tx.query(
      `SELECT round(coalesce(sum(-value),0),2)::text AS returned_value, round(coalesce(sum(-margin),0),2)::text AS margin_lost FROM reporting.ds_sales_lines WHERE ${w4} AND kind = 'RETURN'`,
      q3.list,
    )
  ).rows[0]!;
  return {
    from: r.from,
    to: r.to,
    groupBy: dim,
    rows: res.rows.map((x) => ({
      key: x.key,
      label: x.label,
      quantity: x.quantity,
      netSales: x.net_sales,
      cost: x.cost,
      margin: x.margin,
      marginPct: pct(x.margin, x.net_sales),
      discount: x.discount,
      // the discount as a share of what the lines would have sold for without it (net + discount), the same basis the heavy-discount rule uses
      discountPct: pct(x.discount, Number(x.net_sales) + Number(x.discount)),
    })),
    totals: { netSales: t.netSales, cost: t.cost, margin: t.margin, marginPct: pct(t.margin, t.netSales) },
    leakage: {
      discountThresholdPct: threshold,
      belowCost: below.map((x) => ({
        key: x.key,
        label: x.label,
        quantity: x.quantity,
        netSales: x.net_sales,
        cost: x.cost,
        loss: x.loss,
        bills: x.bills,
        discount: x.discount,
        // price and cost of one unit, so "sold for 90 where it cost 100" can be read straight off
        unitPrice: Number(x.quantity) > 0 ? (Number(x.net_sales) / Number(x.quantity)).toFixed(2) : null,
        unitCost: Number(x.quantity) > 0 ? (Number(x.cost) / Number(x.quantity)).toFixed(2) : null,
      })),
      discountBands: [
        ...bandDefs.map(([k, label]) => ({
          key: k,
          label,
          lines: (bandOf(k)?.lines as number | undefined) ?? 0,
          gross: bandOf(k)?.gross ?? '0.00',
          discount: bandOf(k)?.discount ?? '0.00',
          netSales: bandOf(k)?.net_sales ?? '0.00',
          margin: bandOf(k)?.margin ?? '0.00',
        })),
      ],
      heavyDiscount: heavy.map((x) => ({
        key: x.key,
        label: x.label,
        lines: x.lines,
        discount: x.discount,
        gross: x.gross,
        discountPct: x.discount_pct,
        maxPct: x.max_pct,
        netSales: x.net_sales,
        margin: x.margin,
        bills: x.bills,
      })),
      returns: { returnedValue: ret.returned_value, marginLost: ret.margin_lost },
    },
    asOf: new Date().toISOString(),
  };
}

// ---- UC-238 staff productivity -------------------------------------------------------------------------------------------------------------------------------------------
export async function staffProductivity(tx: Tx, a: ReportAccess, f: { from?: string | undefined; to?: string | undefined; branchId?: string | undefined }) {
  const r = resolveRange(f, await today(tx));
  const branchId = requireUuid(f.branchId, 'branchId');
  const p = new Params();
  const where = `"date" BETWEEN ${p.add(r.from)}::date AND ${p.add(r.to)}::date${branchClause(p, 'branch_id', a, branchId)}`;
  const sales = (
    await tx.query(
      // net sales: return rows carry negative values, so the plain sum takes them off, as the sales report does
      `SELECT cashier_id::text AS id, cashier AS name, count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE')::int AS bills, round(coalesce(sum(value),0),2)::text AS sales,
              round(coalesce(sum(discount),0),2)::text AS discount, count(DISTINCT doc_id) FILTER (WHERE kind = 'RETURN')::int AS returns
         FROM reporting.ds_sales_lines WHERE ${where} GROUP BY cashier_id, cashier`,
      p.list,
    )
  ).rows;
  const q = new Params();
  const w2 = `invoice_date BETWEEN ${q.add(r.from)}::date AND ${q.add(r.to)}::date${branchClause(q, 'branch_id', a, branchId)}`;
  const voids = new Map<string, number>(
    (
      await tx.query(
        `SELECT coalesce(cancelled_by, finalized_by)::text AS id, count(*)::int AS n FROM sales.invoice WHERE status = 'CANCELLED' AND ${w2} GROUP BY 1`,
        q.list,
      )
    ).rows.map((x) => [x.id as string, x.n as number]),
  );
  const s = new Params();
  const w3 = `business_date BETWEEN ${s.add(r.from)}::date AND ${s.add(r.to)}::date${branchClause(s, 'branch_id', a, branchId)}`;
  const hours = new Map<string, number>(
    (
      await tx.query(
        `SELECT cashier_id::text AS id, sum(extract(epoch FROM (coalesce(closed_at, now()) - opened_at)) / 3600)::numeric(12,2)::text AS h FROM sales.pos_shift WHERE ${w3} GROUP BY 1`,
        s.list,
      )
    ).rows.map((x) => [x.id as string, Number(x.h)]),
  );
  const ids = new Set<string>([...sales.map((x) => x.id as string).filter(Boolean), ...voids.keys()]);
  const names = new Map<string, string>(sales.map((x) => [x.id as string, x.name as string]));
  const rows = [...ids].map((id) => {
    const x = sales.find((y) => y.id === id);
    const bills = (x?.bills as number | undefined) ?? 0;
    const value = num(x?.sales);
    const h = hours.get(id) ?? 0;
    return {
      userId: id,
      name: names.get(id) ?? 'Unknown',
      bills,
      netSales: value,
      avgBill: bills > 0 ? (Number(value) / bills).toFixed(2) : null,
      discount: num(x?.discount),
      discountPct: pct(num(x?.discount), Number(value) + Number(num(x?.discount))),
      returns: (x?.returns as number | undefined) ?? 0,
      voids: voids.get(id) ?? 0,
      shiftHours: h > 0 ? h.toFixed(2) : null,
      billsPerHour: billsPerHour(bills, h),
      // The invoice stores no draft-start time (M07), so the average billing time cannot be measured yet.
      avgBillingMinutes: null as string | null,
    };
  });
  rows.sort((m, n) => Number(n.netSales) - Number(m.netSales) || m.name.localeCompare(n.name));
  return {
    from: r.from,
    to: r.to,
    rows,
    notes: ['Average billing time needs the time a bill was started; the invoice does not store it yet, so it is not shown.'],
    asOf: new Date().toISOString(),
  };
}

// ---- UC-239 customer analytics ----------------------------------------------------------------------------------------------------------------------------------------
export async function customerAnalytics(
  tx: Tx,
  a: ReportAccess,
  f: { from?: string | undefined; to?: string | undefined; branchId?: string | undefined; limit?: number | undefined },
) {
  const r = resolveRange(f, await today(tx), 90);
  const branchId = requireUuid(f.branchId, 'branchId');
  const limit = limitOf(f.limit, 20, 200);
  const named = canSeeCustomers(a);
  // first purchase over all time (within the user's branches) decides new vs returning
  const p = new Params();
  const sc = branchClause(p, 'branch_id', a, branchId);
  const from = p.add(r.from);
  const to = p.add(r.to);
  const lim = p.add(limit);
  const base = `
    WITH life AS (
      SELECT customer_id, min("date") FILTER (WHERE kind = 'SALE') AS first_date, max("date") FILTER (WHERE kind = 'SALE') AS last_date,
             sum(value) AS life_spend, count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE') AS life_bills
        FROM reporting.ds_sales_lines WHERE customer_id IS NOT NULL${sc} GROUP BY customer_id),
    per AS (
      SELECT customer_id, max(customer) AS customer, max(village) AS village, sum(value) AS spend, count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE') AS bills
        FROM reporting.ds_sales_lines WHERE customer_id IS NOT NULL AND "date" BETWEEN ${from}::date AND ${to}::date${sc} GROUP BY customer_id)`;
  const sum = (
    await tx.query(
      `${base}
       SELECT count(*)::int AS customers, count(*) FILTER (WHERE l.first_date BETWEEN ${from}::date AND ${to}::date)::int AS new_customers,
              round(coalesce(sum(per.spend),0),2)::text AS spend, coalesce(sum(per.bills),0)::int AS bills
         FROM per JOIN life l ON l.customer_id = per.customer_id WHERE per.bills > 0`,
      p.list.slice(0, -1),
    )
  ).rows[0]!;
  const walk = (
    await tx.query(
      `SELECT round(coalesce(sum(value),0),2)::text AS v FROM reporting.ds_sales_lines WHERE customer_id IS NULL AND "date" BETWEEN ${from}::date AND ${to}::date${sc}`,
      p.list.slice(0, -1),
    )
  ).rows[0]!.v as string;
  const top = (
    await tx.query(
      `${base}
       SELECT per.customer_id::text AS id, per.customer AS name, per.village, round(per.spend,2)::text AS spend, per.bills::int AS bills,
              round(l.life_spend,2)::text AS life_spend, l.life_bills::int AS life_bills, l.first_date::text AS first_date, l.last_date::text AS last_date
         FROM per JOIN life l ON l.customer_id = per.customer_id WHERE per.bills > 0 ORDER BY per.spend DESC, per.customer LIMIT ${lim}`,
      p.list,
    )
  ).rows;
  const cats = new Map<string, string[]>();
  if (top.length) {
    const q = new Params();
    const ids = q.add(top.map((x) => x.id));
    const rows = (
      await tx.query(
        `SELECT customer_id::text AS id, category, sum(value) AS v FROM reporting.ds_sales_lines
          WHERE customer_id = ANY(${ids}::uuid[]) AND "date" BETWEEN ${q.add(r.from)}::date AND ${q.add(r.to)}::date${branchClause(q, 'branch_id', a, branchId)}
          GROUP BY customer_id, category ORDER BY sum(value) DESC`,
        q.list,
      )
    ).rows;
    for (const x of rows) cats.set(x.id, [...(cats.get(x.id) ?? []), x.category].slice(0, 3));
  }
  const customers = sum.customers as number;
  const topRows = top.map((x) => ({
    customerId: named ? x.id : null,
    label: named ? x.name : maskedCustomer(x.id),
    village: x.village,
    spend: x.spend,
    bills: x.bills,
    avgBill: x.bills > 0 ? (Number(x.spend) / x.bills).toFixed(2) : null,
    lifetimeSpend: x.life_spend,
    lifetimeBills: x.life_bills,
    firstPurchase: x.first_date,
    lastPurchase: x.last_date,
    sharePct: pct(x.spend, sum.spend),
    topCategories: cats.get(x.id) ?? [],
  }));
  const share = (n: number): string | null =>
    pct(
      topRows.slice(0, n).reduce((s, x) => s + Number(x.spend), 0),
      sum.spend,
    );
  // revenue by village and by crop
  const v = new Params();
  const w = `"date" BETWEEN ${v.add(r.from)}::date AND ${v.add(r.to)}::date${branchClause(v, 'branch_id', a, branchId)}`;
  const villages = (
    await tx.query(
      `SELECT village AS label, count(DISTINCT customer_id)::int AS customers, round(sum(value),2)::text AS net_sales FROM reporting.ds_sales_lines WHERE ${w} GROUP BY village ORDER BY sum(value) DESC, village LIMIT 25`,
      v.list,
    )
  ).rows;
  const crops = (
    await tx.query(
      `SELECT coalesce(crop, 'Unspecified') AS label, round(sum(value),2)::text AS net_sales FROM reporting.ds_sales_lines WHERE ${w} AND kind = 'SALE' GROUP BY 1 ORDER BY sum(value) DESC LIMIT 25`,
      v.list,
    )
  ).rows;
  return {
    from: r.from,
    to: r.to,
    summary: {
      customers,
      newCustomers: sum.new_customers as number,
      returningCustomers: customers - (sum.new_customers as number),
      newSharePct: pct(sum.new_customers, customers),
      bills: sum.bills as number,
      avgBillsPerCustomer: customers > 0 ? ((sum.bills as number) / customers).toFixed(2) : null,
      avgSpendPerCustomer: customers > 0 ? (Number(sum.spend) / customers).toFixed(2) : null,
      avgBillValue: (sum.bills as number) > 0 ? (Number(sum.spend) / (sum.bills as number)).toFixed(2) : null,
      namedCustomerSales: sum.spend as string,
      walkInSales: walk,
    },
    top: topRows,
    concentration: {
      top5SharePct: share(5),
      top10SharePct: share(10),
      note: 'Share of named-customer sales taken by the biggest customers; a high share is a dependency risk.',
    },
    villages: villages.map((x) => ({
      label: x.label,
      customers: x.customers,
      netSales: x.net_sales,
      sharePct: pct(x.net_sales, Number(sum.spend) + Number(walk)),
    })),
    crops: crops.map((x) => ({ label: x.label, netSales: x.net_sales })),
    masked: !named,
    asOf: new Date().toISOString(),
  };
}
