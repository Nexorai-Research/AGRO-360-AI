import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { makeTile } from '../domain/tiles.ts';
import type { Tile } from '../domain/tiles.ts';
import {
  Params,
  branchClause,
  can,
  canSeeCustomers,
  fieldError,
  maskedCustomer,
  oneOf,
  pct,
  previousRange,
  requireUuid,
  resolveRange,
  shiftDays,
  today,
} from './common.ts';
import type { Range, ReportAccess } from './common.ts';
import { salesTotals } from './sales.ts';
import { collectionEfficiency } from './finance.ts';
import { customerSource, daySource } from './summary.ts';
import { currentSeasonToDate } from './seasons.ts';

// UC-223 owner dashboard, UC-224 branch manager dashboard, UC-225 platform dashboard. A tile carries value, period, as-of and a drill-down link; data that cannot be answered shows
// "insufficient data", never a made-up number. A tile whose permission the caller lacks is left out. Every figure comes from the same ds_* views the reports use, so tile = report.

export const DASH_PERIODS = ['today', 'week', 'month', 'quarter', 'year'] as const;
export type DashPeriod = (typeof DASH_PERIODS)[number];

/** The calendar period that contains today (IST). week starts Monday, quarter and year follow the calendar. */
export function periodRange(period: DashPeriod, todayIso: string): Range {
  const y = Number(todayIso.slice(0, 4));
  const m = Number(todayIso.slice(5, 7));
  if (period === 'today') return { from: todayIso, to: todayIso };
  if (period === 'week') {
    const dow = (new Date(`${todayIso}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
    return { from: shiftDays(todayIso, -dow), to: todayIso };
  }
  if (period === 'month') return { from: `${todayIso.slice(0, 7)}-01`, to: todayIso };
  if (period === 'quarter') {
    const qm = Math.floor((m - 1) / 3) * 3 + 1;
    return { from: `${y}-${String(qm).padStart(2, '0')}-01`, to: todayIso };
  }
  return { from: `${y}-01-01`, to: todayIso };
}

interface TileSpec {
  id: string;
  label: string;
  permission: string;
  link: string;
  value: string | null | undefined;
  unit: 'money' | 'count' | 'percent';
  previous?: string | null | undefined;
}
const toTile = (
  s: TileSpec,
  period: Range,
  asOf: string,
): Tile & { unit: TileSpec['unit']; permission: string; previous: string | null; changePct: string | null } => {
  const t = makeTile({ id: s.id, label: s.label, value: s.value, period, asOf, link: s.link });
  const prev = s.previous ?? null;
  const change =
    t.value !== null && prev !== null && Number(prev) !== 0
      ? (Math.round(((Number(t.value) - Number(prev)) / Math.abs(Number(prev))) * 1000) / 10).toFixed(1)
      : null;
  return { ...t, unit: s.unit, permission: s.permission, previous: prev, changePct: change };
};
const visible = <T extends { permission: string }>(tiles: T[], a: ReportAccess): Omit<T, 'permission'>[] =>
  tiles.filter((t) => can(a, t.permission)).map(({ permission: _p, ...rest }) => rest);

export async function ownerDashboard(
  tx: Tx,
  a: ReportAccess,
  f: { period?: string | undefined; from?: string | undefined; to?: string | undefined; branchId?: string | undefined },
) {
  const todayIso = await today(tx);
  const period = oneOf(f.period, DASH_PERIODS, 'period', 'month');
  const range = f.from || f.to ? resolveRange(f, todayIso) : periodRange(period, todayIso);
  const prev = previousRange(range);
  const branchId = requireUuid(f.branchId, 'branchId');
  const asOf = new Date().toISOString();
  const cur = await salesTotals(tx, range, a, branchId, todayIso);
  const before = await salesTotals(tx, prev, a, branchId, todayIso);

  const p = new Params();
  const sc = branchClause(p, 'branch_id', a, branchId);
  const stock = (await tx.query(`SELECT round(coalesce(sum(value),0),2)::text AS value, count(*)::int AS rows FROM reporting.ds_stock WHERE true${sc}`, p.list))
    .rows[0]!;
  const low = (
    await tx.query(
      `SELECT count(*)::int AS n FROM (SELECT sku_id FROM reporting.ds_stock WHERE reorder_level > 0${sc} GROUP BY sku_id HAVING sum(quantity) <= max(reorder_level)) t`,
      p.list,
    )
  ).rows[0]!.n as number;
  const e = new Params();
  const esc = branchClause(e, 'branch_id', a, branchId);
  const expiring = (
    await tx.query(
      `SELECT round(coalesce(sum(value) FILTER (WHERE expiry >= ${e.add(todayIso)}::date AND expiry <= ${e.add(shiftDays(todayIso, 30))}::date),0),2)::text AS d30,
              round(coalesce(sum(value) FILTER (WHERE expiry < ${e.add(todayIso)}::date),0),2)::text AS expired
         FROM reporting.ds_stock WHERE quantity > 0 AND expiry IS NOT NULL${esc}`,
      e.list,
    )
  ).rows[0]!;
  const r = new Params();
  const rsc = branchClause(r, 'branch_id', a, branchId);
  const recv = (
    await tx.query(
      `SELECT round(coalesce(sum(outstanding),0),2)::text AS outstanding, round(coalesce(sum(outstanding) FILTER (WHERE due_date < ${r.add(todayIso)}::date),0),2)::text AS overdue
         FROM reporting.ds_receivables WHERE outstanding > 0${rsc}`,
      r.list,
    )
  ).rows[0]!;
  const pu = new Params();
  const pw = `"date" BETWEEN ${pu.add(range.from)}::date AND ${pu.add(range.to)}::date${branchClause(pu, 'branch_id', a, branchId)}`;
  const purchases = (await tx.query(`SELECT round(coalesce(sum(value),0),2)::text AS v FROM reporting.ds_purchase_lines WHERE ${pw}`, pu.list)).rows[0]!
    .v as string;
  const pp = new Params();
  const ppw = `"date" BETWEEN ${pp.add(prev.from)}::date AND ${pp.add(prev.to)}::date${branchClause(pp, 'branch_id', a, branchId)}`;
  const purchasesBefore = (await tx.query(`SELECT round(coalesce(sum(value),0),2)::text AS v FROM reporting.ds_purchase_lines WHERE ${ppw}`, pp.list)).rows[0]!
    .v as string;
  const cash = new Params();
  const cashRow = (
    await tx.query(
      `SELECT count(DISTINCT a.id)::int AS accounts, round(coalesce(sum(l.debit - l.credit),0),2)::text AS balance
         FROM finance.account a LEFT JOIN finance.journal_line l ON l.tenant_id = a.tenant_id AND l.account_id = a.id${branchClause(cash, 'l.branch_id', a, branchId)}
        WHERE a.cash_bank IS NOT NULL AND a.active`,
      cash.list,
    )
  ).rows[0]!;
  const eff = await collectionEfficiency(tx, a, { from: range.from, to: range.to, ...(branchId ? { branchId } : {}), groupBy: 'branch', limit: 1000 });

  const link = (path: string): string => `/api/v1/reports/${path}`;
  const specs: TileSpec[] = [
    {
      id: 'net_sales',
      label: 'Net sales',
      permission: 'reports.sales',
      link: link('sales/analysis'),
      value: cur.netSales,
      previous: before.netSales,
      unit: 'money',
    },
    {
      id: 'bills',
      label: 'Bills',
      permission: 'reports.sales',
      link: link('sales/analysis'),
      value: String(cur.bills),
      previous: String(before.bills),
      unit: 'count',
    },
    {
      id: 'gross_margin',
      label: 'Gross margin',
      permission: 'reports.financial',
      link: link('profitability'),
      value: cur.margin,
      previous: before.margin,
      unit: 'money',
    },
    {
      id: 'margin_pct',
      label: 'Margin %',
      permission: 'reports.financial',
      link: link('profitability'),
      value: pct(cur.margin, cur.netSales) ?? undefined,
      previous: pct(before.margin, before.netSales),
      unit: 'percent',
    },
    {
      id: 'discount_rate',
      label: 'Discount %',
      permission: 'reports.sales',
      link: link('sales/analysis'),
      value: pct(cur.discount, Number(cur.netSales) + Number(cur.discount)) ?? undefined,
      previous: pct(before.discount, Number(before.netSales) + Number(before.discount)),
      unit: 'percent',
    },
    {
      id: 'purchases',
      label: 'Purchases',
      permission: 'reports.purchase',
      link: link('purchases/analysis'),
      value: purchases,
      previous: purchasesBefore,
      unit: 'money',
    },
    {
      id: 'receivables_outstanding',
      label: 'Receivables outstanding',
      permission: 'reports.receivables',
      link: link('collections/efficiency'),
      value: recv.outstanding,
      unit: 'money',
    },
    {
      id: 'receivables_overdue',
      label: 'Overdue receivables',
      permission: 'reports.receivables',
      link: link('collections/efficiency'),
      value: recv.overdue,
      unit: 'money',
    },
    {
      id: 'collection_efficiency',
      label: 'Collection efficiency %',
      permission: 'reports.receivables',
      link: link('collections/efficiency'),
      value: eff.totals.efficiencyPct ?? undefined,
      unit: 'percent',
    },
    {
      id: 'stock_value',
      label: 'Stock value',
      permission: 'reports.financial',
      link: link('inventory/stock'),
      value: stock.rows > 0 ? stock.value : undefined,
      unit: 'money',
    },
    { id: 'low_stock_count', label: 'Low-stock products', permission: 'reports.sales', link: link('inventory/lowstock'), value: String(low), unit: 'count' },
    {
      id: 'expiry_exposure',
      label: 'Expiring in 30 days (value)',
      permission: 'reports.financial',
      link: link('inventory/expiry'),
      value: expiring.d30,
      unit: 'money',
    },
    {
      id: 'expired_stock',
      label: 'Expired stock (value)',
      permission: 'reports.financial',
      link: link('inventory/expiry'),
      value: expiring.expired,
      unit: 'money',
    },
    {
      id: 'cash_position',
      label: 'Cash and bank',
      permission: 'reports.financial',
      link: link('branches/comparison'),
      value: cashRow.accounts > 0 ? cashRow.balance : undefined,
      unit: 'money',
    },
  ];
  const tiles = visible(
    specs.map((s) => toTile(s, range, asOf)),
    a,
  );

  // trend and rankings
  // trend and rankings come from the projection (closed days) plus today's live lines
  const t = new Params();
  const trendSrc = daySource(t, { from: shiftDays(todayIso, -13), to: todayIso }, todayIso);
  const trend = (
    await tx.query(
      `SELECT to_char(s.day,'YYYY-MM-DD') AS day, round(sum(s.value),2)::text AS net_sales FROM ${trendSrc} WHERE true${branchClause(t, 's.branch_id', a, branchId)} GROUP BY 1 ORDER BY 1`,
      t.list,
    )
  ).rows;
  const tp = new Params();
  const src = daySource(tp, range, todayIso);
  const scope = branchClause(tp, 's.branch_id', a, branchId);
  const topProducts = (
    await tx.query(
      `SELECT s.sku_id::text AS id, k.name AS label, round(sum(s.value),2)::text AS net_sales FROM ${src} JOIN catalogue.sku k ON k.id = s.sku_id
        WHERE true${scope} GROUP BY s.sku_id, k.name ORDER BY sum(s.value) DESC, k.name LIMIT 5`,
      tp.list,
    )
  ).rows;
  const tc = new Params();
  const csrc = customerSource(tc, range, todayIso);
  const topCustomers = (
    await tx.query(
      `SELECT c.customer_id::text AS id, cu.name AS label, round(sum(c.value),2)::text AS net_sales FROM ${csrc} JOIN customer.customer cu ON cu.id = c.customer_id
        WHERE c.customer_id <> '00000000-0000-0000-0000-000000000000'::uuid${branchClause(tc, 'c.branch_id', a, branchId)} GROUP BY c.customer_id, cu.name ORDER BY sum(c.value) DESC, cu.name LIMIT 5`,
      tc.list,
    )
  ).rows;
  const branches =
    a.scope.length === 1 || branchId
      ? []
      : (
          await tx.query(
            `SELECT s.branch_id::text AS id, b.name AS label, round(sum(s.value),2)::text AS net_sales FROM ${src} JOIN org.branch b ON b.id = s.branch_id
              WHERE true${scope} GROUP BY s.branch_id, b.name ORDER BY sum(s.value) DESC LIMIT 10`,
            tp.list,
          )
        ).rows;
  const season = can(a, 'reports.sales') ? await currentSeasonToDate(tx, a, todayIso, branchId) : null;
  return {
    period: range.from === range.to && range.from === todayIso ? 'today' : f.from || f.to ? 'custom' : period,
    from: range.from,
    to: range.to,
    previous: prev,
    asOf,
    tiles,
    trend: can(a, 'reports.sales') ? trend.map((x) => ({ day: x.day, netSales: x.net_sales })) : [],
    topProducts: can(a, 'reports.sales') ? topProducts.map((x) => ({ id: x.id, label: x.label, netSales: x.net_sales })) : [],
    topCustomers: can(a, 'reports.sales')
      ? topCustomers.map((x) => ({ id: canSeeCustomers(a) ? x.id : null, label: canSeeCustomers(a) ? x.label : maskedCustomer(x.id), netSales: x.net_sales }))
      : [],
    branches: can(a, 'reports.sales') ? branches.map((x) => ({ id: x.id, label: x.label, netSales: x.net_sales })) : [],
    seasonToDate: season,
  };
}

// ---- UC-224 branch manager dashboard -------------------------------------------------------------------------------------------------------------------------------------
export async function branchDashboard(tx: Tx, a: ReportAccess, f: { branchId?: string | undefined }) {
  let branchId = requireUuid(f.branchId, 'branchId');
  if (!branchId) {
    if (a.scope.length === 1) branchId = a.scope[0];
    else throw fieldError('branchId', 'is required');
  }
  if (a.scope.length > 0 && !a.scope.includes(branchId!)) throw new DomainError('NOT_FOUND', 'branch not found');
  const b = (await tx.query(`SELECT id::text AS id, name, code FROM org.branch WHERE id = $1`, [branchId])).rows[0];
  if (!b) throw new DomainError('NOT_FOUND', 'branch not found');
  const todayIso = await today(tx);
  const yesterday = shiftDays(todayIso, -1);
  const asOf = new Date().toISOString();
  const day = { from: todayIso, to: todayIso };
  const one = await salesTotals(tx, day, a, branchId, todayIso);
  const prevDay = await salesTotals(tx, { from: yesterday, to: yesterday }, a, branchId, todayIso);
  const hours = (
    await tx.query(
      `SELECT date_part('hour', finalized_at AT TIME ZONE 'Asia/Kolkata')::int AS h, count(*)::int AS bills, round(sum(total),2)::text AS total
         FROM sales.invoice WHERE branch_id = $1 AND status = 'FINALIZED' AND invoice_date = $2::date GROUP BY 1 ORDER BY 1`,
      [branchId, todayIso],
    )
  ).rows;
  const shifts = (await tx.query(`SELECT count(*)::int AS n FROM sales.pos_shift WHERE branch_id = $1 AND status = 'OPEN'`, [branchId])).rows[0]!.n as number;
  // An approval request stores no branch (M02), so the branch is read from the object it is about. The reference type names the table (schema.table); only tables
  // that carry a branch_id are known here. A request about anything else is counted as unattributed, never guessed.
  const approvalRows = (
    await tx.query<{ branch: string; unattributed: string }>(
      `WITH p AS (SELECT reference_type, reference_id FROM identity.approval_request WHERE status = 'PENDING')
       SELECT count(*) FILTER (WHERE
                (p.reference_type = 'sales.invoice' AND EXISTS (SELECT 1 FROM sales.invoice t WHERE t.id = p.reference_id AND t.branch_id = $1))
             OR (p.reference_type = 'sales.sales_return' AND EXISTS (SELECT 1 FROM sales.sales_return t WHERE t.id = p.reference_id AND t.branch_id = $1))
             OR (p.reference_type = 'credit.receipt' AND EXISTS (SELECT 1 FROM credit.receipt t WHERE t.id = p.reference_id AND t.branch_id = $1))
             OR (p.reference_type = 'procurement.purchase_order' AND EXISTS (SELECT 1 FROM procurement.purchase_order t WHERE t.id = p.reference_id AND t.branch_id = $1))
             OR (p.reference_type = 'inventory.stock_adjustment' AND EXISTS (SELECT 1 FROM inventory.stock_adjustment t WHERE t.id = p.reference_id AND t.branch_id = $1))
             OR (p.reference_type = 'inventory.stock_transfer' AND EXISTS (SELECT 1 FROM inventory.stock_transfer t WHERE t.id = p.reference_id AND t.branch_id = $1))
             OR (p.reference_type = 'inventory.stock_count' AND EXISTS (SELECT 1 FROM inventory.stock_count t WHERE t.id = p.reference_id AND t.branch_id = $1)))::text AS branch,
              count(*) FILTER (WHERE p.reference_type NOT IN ('sales.invoice','sales.sales_return','credit.receipt','procurement.purchase_order','inventory.stock_adjustment','inventory.stock_transfer','inventory.stock_count'))::text AS unattributed
         FROM p`,
      [branchId],
    )
  ).rows[0]!;
  const approvals = Number(approvalRows.branch);
  const approvalsUnattributed = Number(approvalRows.unattributed);
  // deliveries still on the road: delivery challans (M07 UC-126) dispatched from this branch and neither delivered, returned nor cancelled
  const deliveries = (await tx.query(`SELECT count(*)::int AS n FROM sales.delivery_challan WHERE branch_id = $1 AND status = 'DISPATCHED'`, [branchId]))
    .rows[0]!.n as number;
  const promises = (
    await tx.query(
      `SELECT count(*)::int AS n FROM credit.payment_promise p WHERE p.status = 'PENDING' AND p.promise_date <= $2::date
          AND EXISTS (SELECT 1 FROM credit.receivable r WHERE r.tenant_id = p.tenant_id AND r.customer_id = p.customer_id AND r.branch_id = $1)`,
      [branchId, todayIso],
    )
  ).rows[0]!.n as number;
  const alerts = (
    await tx.query(
      `SELECT count(*) FILTER (WHERE alert_type = 'LOW_STOCK')::int AS low, count(*) FILTER (WHERE alert_type = 'NEAR_EXPIRY')::int AS near FROM inventory.alert WHERE branch_id = $1 AND status = 'OPEN'`,
      [branchId],
    )
  ).rows[0]!;
  const stock = (
    await tx.query(`SELECT round(coalesce(sum(value),0),2)::text AS v, count(*)::int AS n FROM reporting.ds_stock WHERE branch_id = $1`, [branchId])
  ).rows[0]!;
  const recv = (
    await tx.query(
      `SELECT round(coalesce(sum(outstanding),0),2)::text AS outstanding, round(coalesce(sum(outstanding) FILTER (WHERE due_date < $2::date),0),2)::text AS overdue FROM reporting.ds_receivables WHERE branch_id = $1 AND outstanding > 0`,
      [branchId, todayIso],
    )
  ).rows[0]!;
  const top = (
    await tx.query(
      `SELECT sku_id::text AS id, product AS label, round(sum(quantity),3)::text AS quantity, round(sum(value),2)::text AS net_sales FROM reporting.ds_sales_lines WHERE branch_id = $1 AND "date" = $2::date AND kind = 'SALE' GROUP BY sku_id, product ORDER BY sum(value) DESC LIMIT 5`,
      [branchId, todayIso],
    )
  ).rows;
  const link = (path: string): string => `/api/v1/reports/${path}?branchId=${branchId}`;
  const specs: TileSpec[] = [
    {
      id: 'net_sales',
      label: "Today's net sales",
      permission: 'reports.sales',
      link: link('sales/analysis'),
      value: one.netSales,
      previous: prevDay.netSales,
      unit: 'money',
    },
    {
      id: 'bills',
      label: "Today's bills",
      permission: 'reports.sales',
      link: link('sales/analysis'),
      value: String(one.bills),
      previous: String(prevDay.bills),
      unit: 'count',
    },
    { id: 'open_shifts', label: 'Open POS shifts', permission: 'reports.sales', link: link('staff/productivity'), value: String(shifts), unit: 'count' },
    { id: 'pending_approvals', label: 'Approvals waiting', permission: 'reports.sales', link: '/api/v1/approvals', value: String(approvals), unit: 'count' },
    {
      id: 'promises_due',
      label: 'Payment promises due',
      permission: 'reports.receivables',
      link: link('collections/efficiency'),
      value: String(promises),
      unit: 'count',
    },
    {
      id: 'low_stock_alerts',
      label: 'Low-stock alerts',
      permission: 'reports.sales',
      link: link('inventory/lowstock'),
      value: String(alerts.low),
      unit: 'count',
    },
    {
      id: 'near_expiry_alerts',
      label: 'Near-expiry alerts',
      permission: 'reports.sales',
      link: link('inventory/expiry'),
      value: String(alerts.near),
      unit: 'count',
    },
    {
      id: 'receivables_overdue',
      label: 'Overdue receivables',
      permission: 'reports.receivables',
      link: link('collections/efficiency'),
      value: recv.overdue,
      unit: 'money',
    },
    {
      id: 'stock_value',
      label: 'Stock value',
      permission: 'reports.financial',
      link: link('inventory/stock'),
      value: stock.n > 0 ? stock.v : undefined,
      unit: 'money',
    },
    {
      id: 'deliveries_pending',
      label: 'Deliveries pending',
      permission: 'reports.sales',
      link: link('sales/analysis'),
      value: String(deliveries),
      unit: 'count',
    },
  ];
  const tiles = visible(
    specs.map((s) => toTile(s, day, asOf)),
    a,
  );
  const byHour = Array.from({ length: 24 }, (_x, h) => {
    const x = hours.find((y) => y.h === h);
    return { hour: h, bills: x?.bills ?? 0, total: x?.total ?? '0.00' };
  });
  return {
    branch: { id: b.id, name: b.name, code: b.code },
    date: todayIso,
    asOf,
    tiles,
    salesByHour: can(a, 'reports.sales') ? byHour : [],
    topProducts: can(a, 'reports.sales') ? top.map((x) => ({ id: x.id, label: x.label, quantity: x.quantity, netSales: x.net_sales })) : [],
    notes:
      approvalsUnattributed > 0
        ? [`${approvalsUnattributed} pending approval(s) are about records that carry no branch and are not counted here; see the approvals inbox.`]
        : [],
  };
}

// ---- UC-225 platform super admin dashboard -------------------------------------------------------------------------------------------------------------------------------
export interface PlatformQuery {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
/** Franchise health across the platform. Runs on the platform connection (no tenant set); it reads only platform.* tables and never a franchise's business data. */
export async function platformDashboard(tx: PlatformQuery) {
  const asOf = new Date().toISOString();
  const status = (await tx.query(`SELECT status, count(*)::int AS n FROM platform.tenant GROUP BY status ORDER BY status`)).rows;
  const month = (
    await tx.query(
      `SELECT count(*) FILTER (WHERE created_at >= date_trunc('month', now()))::int AS new_this_month, count(*) FILTER (WHERE created_at >= date_trunc('month', now()) - interval '1 month' AND created_at < date_trunc('month', now()))::int AS new_last_month FROM platform.tenant`,
    )
  ).rows[0]!;
  const plans = (
    await tx.query(
      `SELECT s.plan_code AS plan, count(*)::int AS franchises FROM platform.tenant t
         JOIN LATERAL (SELECT plan_code FROM platform.subscription x WHERE x.tenant_id = t.id AND x.effective_from <= now() ORDER BY x.effective_from DESC, x.created_at DESC LIMIT 1) s ON true
        WHERE t.status = 'ACTIVE' GROUP BY s.plan_code ORDER BY franchises DESC, plan`,
    )
  ).rows;
  const usage = (
    await tx.query(
      `SELECT metric, sum(quantity)::bigint::text AS total, count(DISTINCT tenant_id)::int AS franchises FROM platform.usage_counter WHERE period = date_trunc('month', now())::date GROUP BY metric ORDER BY metric`,
    )
  ).rows;
  const failing = (
    await tx.query(
      `SELECT t.id::text AS id, t.code, t.name, count(*)::int AS failed_steps, max(s.last_error) AS last_error FROM platform.provisioning_step s JOIN platform.tenant t ON t.id = s.tenant_id
        WHERE s.status = 'FAILED' GROUP BY t.id, t.code, t.name ORDER BY t.code LIMIT 20`,
    )
  ).rows;
  const recent = (await tx.query(`SELECT id::text AS id, code, name, status, created_at FROM platform.tenant ORDER BY created_at DESC LIMIT 5`)).rows;
  const count = (s: string): number => (status.find((x) => x.status === s)?.n as number | undefined) ?? 0;
  return {
    asOf,
    franchises: {
      total: status.reduce((s, x) => s + (x.n as number), 0),
      active: count('ACTIVE'),
      suspended: count('SUSPENDED'),
      draft: count('DRAFT'),
      terminated: count('TERMINATED'),
    },
    growth: { newThisMonth: month.new_this_month, newLastMonth: month.new_last_month },
    plans: plans.map((x) => ({ plan: x.plan, franchises: x.franchises })),
    usageThisMonth: usage.map((x) => ({ metric: x.metric, total: x.total, franchises: x.franchises })),
    provisioningFailures: failing.map((x) => ({ franchiseId: x.id, code: x.code, name: x.name, failedSteps: x.failed_steps, lastError: x.last_error ?? null })),
    recentFranchises: recent.map((x) => ({ id: x.id, code: x.code, name: x.name, status: x.status, createdAt: (x.created_at as Date).toISOString() })),
    unavailable: [
      { id: 'ai_usage_cost', label: 'AI usage and cost', reason: 'Needs the AI service metering (M15).' },
      { id: 'subscription_revenue', label: 'Subscription revenue', reason: 'Subscription billing is an open commercial decision (M01-OD).' },
    ],
  };
}
