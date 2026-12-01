import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { Params, branchClause, canMargin, daysIn, fieldError, isRealDate, limitOf, oneOf, pct, requireUuid, resolveRange, shiftDays, today } from './common.ts';
import type { ReportAccess } from './common.ts';

// UC-230 collection efficiency, UC-232 tax summary, UC-240 cross-branch comparison, UC-236 audit trail report.

// ---- UC-230 collection efficiency -------------------------------------------------------------------------------------------------------------------------------------
const C_DIMS = {
  branch: { key: `branch_id::text`, label: `branch` },
  village: { key: `village`, label: `village` },
  customer: { key: `customer_id::text`, label: `customer` },
} as const;
export const COLLECTION_DIMS = Object.keys(C_DIMS) as (keyof typeof C_DIMS)[];

/**
 * Collection efficiency = collected in the period / due in the period. Due = what was still unpaid at the start of the period on every credit document due on or before
 * the end of the period (so overdue brought forward counts as due again); collected = receipts less what was taken back, in the period, on those documents.
 */
export async function collectionEfficiency(
  tx: Tx,
  a: ReportAccess,
  f: { from?: string | undefined; to?: string | undefined; branchId?: string | undefined; groupBy?: string | undefined; limit?: number | undefined },
) {
  const todayIso = await today(tx);
  const r = resolveRange(f, todayIso, 30);
  const dim = oneOf(f.groupBy, COLLECTION_DIMS, 'groupBy', 'branch');
  const branchId = requireUuid(f.branchId, 'branchId');
  const limit = limitOf(f.limit, 100, 1000);
  const d = C_DIMS[dim];
  const p = new Params();
  const from = p.add(r.from);
  const to = p.add(r.to);
  const sc = branchClause(p, 'x.branch_id', a, branchId);
  const lim = p.add(limit);
  const res = await tx.query(
    `WITH docs AS (
        SELECT x.receivable_id, x.branch_id, x.branch, x.customer_id, x.customer, x.village,
               greatest(0, x.original - coalesce((SELECT sum(e.amount) FROM reporting.ds_receivable_entries e WHERE e.receivable_id = x.receivable_id AND e.entry_date < ${from}::date), 0)) AS due,
               coalesce((SELECT sum(e.amount) FROM reporting.ds_receivable_entries e WHERE e.receivable_id = x.receivable_id AND e.kind IN ('RECEIPT','UNALLOCATE') AND e.entry_date BETWEEN ${from}::date AND ${to}::date), 0) AS collected,
               coalesce((SELECT sum(e.amount) FROM reporting.ds_receivable_entries e WHERE e.receivable_id = x.receivable_id AND e.kind IN ('WRITE_OFF','SETTLEMENT','CREDIT_NOTE','CANCEL') AND e.entry_date BETWEEN ${from}::date AND ${to}::date), 0) AS adjusted,
               x.outstanding
          FROM reporting.ds_receivables x WHERE x.due_date <= ${to}::date${sc})
      SELECT ${d.key} AS key, ${d.label} AS label, round(sum(due),2)::text AS due, round(sum(collected),2)::text AS collected, round(sum(adjusted),2)::text AS adjusted,
             round(sum(outstanding),2)::text AS outstanding, count(*) FILTER (WHERE due > 0)::int AS documents
        FROM docs GROUP BY ${d.key}, ${d.label} HAVING sum(due) > 0 OR sum(collected) <> 0 ORDER BY sum(due) DESC, ${d.label} LIMIT ${lim}`,
    p.list,
  );
  const dueT = res.rows.reduce((s, x) => s + Number(x.due), 0);
  const colT = res.rows.reduce((s, x) => s + Number(x.collected), 0);
  const adjT = res.rows.reduce((s, x) => s + Number(x.adjusted), 0);
  // overdue ageing as of the end of the period, on what is still open now
  const q = new Params();
  const asOn = q.add(todayIso);
  const sc2 = branchClause(q, 'branch_id', a, branchId);
  const age = (
    await tx.query(
      `SELECT round(coalesce(sum(outstanding) FILTER (WHERE due_date >= ${asOn}::date),0),2)::text AS current_amt,
              round(coalesce(sum(outstanding) FILTER (WHERE ${asOn}::date - due_date BETWEEN 1 AND 30),0),2)::text AS d30,
              round(coalesce(sum(outstanding) FILTER (WHERE ${asOn}::date - due_date BETWEEN 31 AND 60),0),2)::text AS d60,
              round(coalesce(sum(outstanding) FILTER (WHERE ${asOn}::date - due_date BETWEEN 61 AND 90),0),2)::text AS d90,
              round(coalesce(sum(outstanding) FILTER (WHERE ${asOn}::date - due_date > 90),0),2)::text AS d90p
         FROM reporting.ds_receivables WHERE outstanding > 0${sc2}`,
      q.list,
    )
  ).rows[0]!;
  // promise fulfilment (UC-170): promises made in the period. A promise belongs to a customer, not a branch, so a branch-restricted user does not get this block.
  let promises: Record<string, unknown> | null = null;
  if (a.scope.length === 0) {
    const s = new Params();
    const x = (
      await tx.query(
        `SELECT count(*)::int AS made, count(*) FILTER (WHERE status = 'KEPT')::int AS kept, count(*) FILTER (WHERE status = 'PARTIAL')::int AS partial, count(*) FILTER (WHERE status = 'BROKEN')::int AS broken,
                count(*) FILTER (WHERE status = 'PENDING')::int AS pending, round(coalesce(sum(promised_amount) FILTER (WHERE status <> 'CANCELLED'),0),2)::text AS promised,
                round(coalesce(sum(received_amount) FILTER (WHERE status <> 'CANCELLED'),0),2)::text AS received
           FROM credit.payment_promise WHERE made_on BETWEEN ${s.add(r.from)}::date AND ${s.add(r.to)}::date`,
        s.list,
      )
    ).rows[0]!;
    const judged = x.kept + x.partial + x.broken;
    promises = {
      made: x.made,
      kept: x.kept,
      partial: x.partial,
      broken: x.broken,
      pending: x.pending,
      promised: x.promised,
      received: x.received,
      keptRatePct: pct(x.kept, judged),
    };
  }
  return {
    from: r.from,
    to: r.to,
    groupBy: dim,
    rows: res.rows.map((x) => ({
      key: x.key,
      label: x.label,
      due: x.due,
      collected: x.collected,
      adjusted: x.adjusted,
      efficiencyPct: pct(x.collected, x.due),
      outstanding: x.outstanding,
      documents: x.documents,
    })),
    totals: { due: dueT.toFixed(2), collected: colT.toFixed(2), adjusted: adjT.toFixed(2), efficiencyPct: pct(colT, dueT) },
    ageing: { notDue: age.current_amt, days1to30: age.d30, days31to60: age.d60, days61to90: age.d90, over90: age.d90p },
    promises,
    notes: [
      'Efficiency = collected / due. Due is the unpaid balance at the start of the period on every document due by the end of it. Write-offs, settlements and credit notes are shown as adjustments, not as collections.',
    ],
    asOf: new Date().toISOString(),
  };
}

// ---- UC-232 tax summary -------------------------------------------------------------------------------------------------------------------------------------------------
export async function taxSummary(tx: Tx, a: ReportAccess, f: { from?: string | undefined; to?: string | undefined; branchId?: string | undefined }) {
  const r = resolveRange(f, await today(tx), 30);
  const branchId = requireUuid(f.branchId, 'branchId');
  const p = new Params();
  const w = `"date" BETWEEN ${p.add(r.from)}::date AND ${p.add(r.to)}::date${branchClause(p, 'branch_id', a, branchId)}`;
  const out = (
    await tx.query(
      `SELECT coalesce(tax_rate_pct, 0)::text AS rate, round(sum(value),2)::text AS taxable, round(sum(cgst),2)::text AS cgst, round(sum(sgst),2)::text AS sgst, round(sum(igst),2)::text AS igst,
              round(sum(cgst + sgst + igst),2)::text AS tax
         FROM reporting.ds_sales_lines WHERE ${w} GROUP BY coalesce(tax_rate_pct, 0) ORDER BY coalesce(tax_rate_pct, 0)`,
      p.list,
    )
  ).rows;
  const inn = (
    await tx.query(
      `SELECT coalesce(tax_pct, 0)::text AS rate, round(sum(value),2)::text AS taxable, round(sum(tax),2)::text AS tax
         FROM reporting.ds_purchase_lines WHERE ${w} GROUP BY coalesce(tax_pct, 0) ORDER BY coalesce(tax_pct, 0)`,
      p.list,
    )
  ).rows;
  const m = new Params();
  const wm = `"date" BETWEEN ${m.add(r.from)}::date AND ${m.add(r.to)}::date${branchClause(m, 'branch_id', a, branchId)}`;
  const month = (
    await tx.query(
      `SELECT m AS month, round(coalesce(sum(o),0),2)::text AS output_tax, round(coalesce(sum(i),0),2)::text AS input_tax FROM (
          SELECT to_char("date",'YYYY-MM') AS m, (cgst + sgst + igst) AS o, 0::numeric AS i FROM reporting.ds_sales_lines WHERE ${wm}
          UNION ALL SELECT to_char("date",'YYYY-MM'), 0, tax FROM reporting.ds_purchase_lines WHERE ${wm}) t GROUP BY m ORDER BY m`,
      m.list,
    )
  ).rows;
  const sum = (rows: Record<string, unknown>[], k: string): number => rows.reduce((s, x) => s + Number(x[k]), 0);
  const outputTax = sum(out, 'tax');
  const inputTax = sum(inn, 'tax');
  return {
    from: r.from,
    to: r.to,
    output: out.map((x) => ({ ratePct: x.rate, taxable: x.taxable, cgst: x.cgst, sgst: x.sgst, igst: x.igst, tax: x.tax })),
    input: inn.map((x) => ({ ratePct: x.rate, taxable: x.taxable, tax: x.tax })),
    months: month.map((x) => ({
      month: x.month,
      outputTax: x.output_tax,
      inputTax: x.input_tax,
      netPayable: (Number(x.output_tax) - Number(x.input_tax)).toFixed(2),
    })),
    totals: {
      outputTaxable: sum(out, 'taxable').toFixed(2),
      outputTax: outputTax.toFixed(2),
      inputTaxable: sum(inn, 'taxable').toFixed(2),
      inputTax: inputTax.toFixed(2),
      netPayable: (outputTax - inputTax).toFixed(2),
    },
    notes: [
      'Net payable is indicative: it takes all purchase tax as credit. Blocked credit, reverse charge and return filing are in the GST returns (M11).',
      'Sales are net of sales returns; purchases are net of purchase returns.',
    ],
    asOf: new Date().toISOString(),
  };
}

// ---- UC-240 cross-branch comparison ----------------------------------------------------------------------------------------------------------------------------------
export async function branchComparison(tx: Tx, a: ReportAccess, f: { from?: string | undefined; to?: string | undefined }) {
  const todayIso = await today(tx);
  const r = resolveRange(f, todayIso, 30);
  const margin = canMargin(a);
  const days = daysIn(r);
  const bp = new Params();
  const bsc = branchClause(bp, 'id', a);
  const branches = (await tx.query(`SELECT id::text AS id, name, code FROM org.branch WHERE status = 'ACTIVE'${bsc} ORDER BY name`, bp.list)).rows;
  const range = (p: Params): string => `"date" BETWEEN ${p.add(r.from)}::date AND ${p.add(r.to)}::date`;
  const sp = new Params();
  const sales = new Map(
    (
      await tx.query(
        `SELECT branch_id::text AS id, round(sum(value),2)::text AS net_sales, round(sum(discount),2)::text AS discount, round(sum(cost),2)::text AS cost, round(sum(margin),2)::text AS margin,
                count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE')::int AS bills, round(coalesce(-sum(value) FILTER (WHERE kind = 'RETURN'),0),2)::text AS returns,
                round(coalesce(sum(value) FILTER (WHERE kind = 'SALE'),0),2)::text AS gross_sales
           FROM reporting.ds_sales_lines WHERE ${range(sp)}${branchClause(sp, 'branch_id', a)} GROUP BY branch_id`,
        sp.list,
      )
    ).rows.map((x) => [x.id as string, x]),
  );
  const pp = new Params();
  const purchases = new Map(
    (
      await tx.query(
        `SELECT branch_id::text AS id, round(sum(value),2)::text AS v FROM reporting.ds_purchase_lines WHERE ${range(pp)}${branchClause(pp, 'branch_id', a)} GROUP BY branch_id`,
        pp.list,
      )
    ).rows.map((x) => [x.id as string, x.v as string]),
  );
  const tp = new Params();
  const stock = new Map(
    (
      await tx.query(
        `SELECT branch_id::text AS id, round(sum(value),2)::text AS v, count(DISTINCT sku_id) FILTER (WHERE quantity > 0)::int AS skus FROM reporting.ds_stock WHERE true${branchClause(tp, 'branch_id', a)} GROUP BY branch_id`,
        tp.list,
      )
    ).rows.map((x) => [x.id as string, x]),
  );
  const rp = new Params();
  const today$ = rp.add(todayIso);
  const recv = new Map(
    (
      await tx.query(
        `SELECT branch_id::text AS id, round(coalesce(sum(outstanding),0),2)::text AS outstanding, round(coalesce(sum(outstanding) FILTER (WHERE due_date < ${today$}::date),0),2)::text AS overdue
           FROM reporting.ds_receivables WHERE outstanding > 0${branchClause(rp, 'branch_id', a)} GROUP BY branch_id`,
        rp.list,
      )
    ).rows.map((x) => [x.id as string, x]),
  );
  // Approved and paid expenses of the dates chosen. What an expense costs the branch is its amount plus the tax that cannot be claimed back (tax that is claimable goes to the input-tax account, not
  // to the expense, as in the voucher). An expense with no branch is not lost: it is shown on its own row and counted in the total.
  const ep = new Params();
  const expenses = new Map(
    (
      await tx.query(
        `SELECT coalesce(branch_id::text, 'none') AS id, round(sum(amount + CASE WHEN input_tax_eligible THEN 0 ELSE tax_amount END),2)::text AS v FROM finance.expense
          WHERE status IN ('APPROVED','PAID') AND expense_date BETWEEN ${ep.add(r.from)}::date AND ${ep.add(r.to)}::date${branchClause(ep, 'branch_id', a)} GROUP BY coalesce(branch_id::text, 'none')`,
        ep.list,
      )
    ).rows.map((x) => [x.id as string, x.v as string]),
  );
  const cp = new Params();
  const collected = new Map(
    (
      await tx.query(
        `SELECT branch_id::text AS id, round(sum(amount),2)::text AS v FROM credit.receipt r0 WHERE NOT EXISTS (SELECT 1 FROM credit.receipt_void v WHERE v.tenant_id = r0.tenant_id AND v.receipt_id = r0.id) AND receipt_date BETWEEN ${cp.add(r.from)}::date AND ${cp.add(r.to)}::date${branchClause(cp, 'branch_id', a)} GROUP BY branch_id`,
        cp.list,
      )
    ).rows.map((x) => [x.id as string, x.v as string]),
  );
  const unassigned = expenses.get('none');
  // a person limited to some branches (a.scope) never sees expenses that belong to no branch: the query above already leaves them out for such a person
  const shown: { id: string | null; name: string; code: string | null }[] = [
    ...branches.map((b) => ({ id: b.id as string, name: b.name as string, code: b.code as string })),
    ...(unassigned ? [{ id: null, name: 'Not assigned to a branch', code: null }] : []),
  ];
  const rows = shown.map((b) => {
    const key = b.id ?? 'none';
    const s = b.id ? sales.get(b.id) : undefined;
    const st = b.id ? stock.get(b.id) : undefined;
    const rc = b.id ? recv.get(b.id) : undefined;
    const net = s?.net_sales ?? '0.00';
    const cost = s?.cost ?? '0.00';
    const stockValue = st?.v ?? '0.00';
    return {
      branchId: b.id,
      branch: b.name,
      code: b.code,
      netSales: net,
      bills: (s?.bills as number | undefined) ?? 0,
      avgBill: s && s.bills > 0 ? (Number(s.gross_sales) / s.bills).toFixed(2) : null,
      discountPct: s ? pct(s.discount, Number(net) + Number(s.discount)) : null,
      returnPct: s ? pct(s.returns, s.gross_sales) : null,
      cost: margin ? cost : null,
      margin: margin ? (s?.margin ?? '0.00') : null,
      marginPct: margin && s ? pct(s.margin, net) : null,
      purchases: (b.id ? purchases.get(b.id) : undefined) ?? '0.00',
      stockValue: margin ? stockValue : null,
      // period stock turns: cost of goods sold in the period over the stock held now (not annualised)
      stockTurns: margin && Number(stockValue) > 0 ? (Number(cost) / Number(stockValue)).toFixed(2) : null,
      receivables: rc?.outstanding ?? '0.00',
      overdue: rc?.overdue ?? '0.00',
      receivableDays: rc && Number(net) > 0 ? Math.round((Number(rc.outstanding) / Number(net)) * days).toString() : null,
      collections: (b.id ? collected.get(b.id) : undefined) ?? '0.00',
      expenses: expenses.get(key) ?? '0.00',
      expensePct: pct(expenses.get(key) ?? '0', net),
    };
  });
  // the row for expenses with no branch always comes last and has no rank
  const real = rows.filter((x) => x.branchId !== null).sort((m, n) => Number(n.netSales) - Number(m.netSales) || m.branch.localeCompare(n.branch));
  const ranked = [
    ...real.map((x, i) => ({ rank: (i + 1) as number | null, ...x })),
    ...rows.filter((x) => x.branchId === null).map((x) => ({ rank: null as number | null, ...x })),
  ];
  const total = (k: 'netSales' | 'purchases' | 'receivables' | 'collections' | 'expenses'): string => ranked.reduce((s, x) => s + Number(x[k]), 0).toFixed(2);
  return {
    from: r.from,
    to: r.to,
    rows: ranked,
    totals: {
      netSales: total('netSales'),
      purchases: total('purchases'),
      receivables: total('receivables'),
      collections: total('collections'),
      expenses: total('expenses'),
    },
    notes: [
      'Stock turns = cost of goods sold in the period / stock value now. Expenses are approved and paid expenses (the amount plus any tax that cannot be claimed back), by expense date.',
      ...(unassigned ? [`${unassigned} of expenses are not assigned to a branch; they are shown on their own row and counted in the total.`] : []),
    ],
    asOf: new Date().toISOString(),
  };
}

// ---- UC-236 audit trail report ------------------------------------------------------------------------------------------------------------------------------------------
export async function auditReport(
  tx: Tx,
  f: {
    from?: string | undefined;
    to?: string | undefined;
    actor?: string | undefined;
    action?: string | undefined;
    entity?: string | undefined;
    outcome?: string | undefined;
    limit?: number | undefined;
  },
) {
  const todayIso = await today(tx);
  const r = resolveRange(f, todayIso, 7);
  const limit = limitOf(f.limit, 200, 5000);
  const actor = requireUuid(f.actor, 'actor');
  if (f.outcome !== undefined && !/^[A-Za-z_]{1,20}$/.test(f.outcome)) throw fieldError('outcome', 'is not valid');
  if (f.action !== undefined && !/^[a-z0-9_.\-:]{1,80}$/i.test(f.action)) throw fieldError('action', 'is not valid');
  if (f.entity !== undefined && !/^[a-z0-9_.\-:]{1,80}$/i.test(f.entity)) throw fieldError('entity', 'is not valid');
  if (!isRealDate(r.from) || !isRealDate(r.to)) throw new DomainError('VALIDATION_FAILED', 'dates are not valid');
  const p = new Params();
  let w = `e.at >= (${p.add(r.from)}::date::timestamp AT TIME ZONE 'Asia/Kolkata') AND e.at < ((${p.add(shiftDays(r.to, 1))}::date)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
  if (actor) w += ` AND e.actor_id = ${p.add(actor)}::uuid`;
  if (f.action) w += ` AND e.action LIKE ${p.add(`${f.action.replace(/[%_\\]/g, (c) => `\\${c}`)}%`)}`;
  if (f.entity) w += ` AND e.target_type = ${p.add(f.entity)}`;
  if (f.outcome) w += ` AND upper(e.outcome) = upper(${p.add(f.outcome)})`;
  const lim = p.add(limit);
  const items = (
    await tx.query(
      `SELECT e.id::text AS id, e.at, e.actor_id::text AS actor_id, u.full_name AS actor_name, e.action, e.target_type, e.target_id::text AS target_id, e.outcome, e.correlation_id, e.detail
         FROM shared.audit_event e LEFT JOIN identity.user_account u ON u.tenant_id = e.tenant_id AND (u.id = e.actor_id OR u.keycloak_sub = e.actor_id) WHERE ${w} ORDER BY e.at DESC, e.id DESC LIMIT ${lim}`,
      p.list,
    )
  ).rows;
  const q = new Params();
  const w2 = w.replace(/\$(\d+)/g, (_m, n: string) => q.add(p.list[Number(n) - 1]));
  const summary = (
    await tx.query(
      `SELECT split_part(e.action, '.', 1) || '.' || split_part(e.action, '.', 2) AS area, count(*)::int AS n, count(*) FILTER (WHERE upper(e.outcome) <> 'SUCCESS')::int AS failed
         FROM shared.audit_event e WHERE ${w2} GROUP BY 1 ORDER BY n DESC LIMIT 30`,
      q.list,
    )
  ).rows;
  return {
    from: r.from,
    to: r.to,
    items: items.map((x) => ({
      id: x.id,
      at: (x.at as Date).toISOString(),
      actorId: x.actor_id,
      actorName: x.actor_name ?? null,
      action: x.action,
      targetType: x.target_type,
      targetId: x.target_id,
      outcome: x.outcome,
      correlationId: x.correlation_id,
      detail: x.detail ?? null,
    })),
    truncated: items.length >= limit,
    summary: summary.map((x) => ({ area: x.area, events: x.n, failed: x.failed })),
    notes: ['The audit trail is append-only; nothing in this report can be edited. Names and values are recorded as written at the time.'],
    asOf: new Date().toISOString(),
  };
}
