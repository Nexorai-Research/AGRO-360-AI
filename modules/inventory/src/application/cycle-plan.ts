import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { Reader, invalid } from '../domain/inventory.ts';
import { assertInScope, audit, businessToday, inScope, notFound, warehouseFacts } from './common.ts';
import type { StockAccess } from './common.ts';
import { startCount } from './counts.ts';

// UC-315 cycle-count scheduling. A plan counts the A, B, C or all products of one warehouse every N days. A / B / C come from the last 90 days of sales value in that warehouse:
// products that make up the first 80 % are A, the next 15 % B, the rest (and unsold) C. Running the plans starts an ordinary stock count (UC-073) for the due products only, without
// freezing the warehouse, and moves the next due date on. The variance is approved like any count (UC-074).

export interface CyclePlanView {
  id: string;
  warehouseId: string;
  name: string;
  abcClass: string;
  frequencyDays: number;
  nextDue: string;
  lastCountId: string | null;
  lastRunOn: string | null;
  active: boolean;
}
const COLS = `id::text, warehouse_id::text, name, abc_class, frequency_days, to_char(next_due, 'YYYY-MM-DD') AS next_due, last_count_id::text, to_char(last_run_on, 'YYYY-MM-DD') AS last_run_on, active`;
const view = (x: Record<string, any>): CyclePlanView => ({
  id: x.id,
  warehouseId: x.warehouse_id,
  name: x.name,
  abcClass: x.abc_class,
  frequencyDays: x.frequency_days,
  nextDue: x.next_due,
  lastCountId: x.last_count_id ?? null,
  lastRunOn: x.last_run_on ?? null,
  active: x.active,
});

export async function createCyclePlan(tx: Tx, a: StockAccess, body: unknown): Promise<CyclePlanView> {
  const r = new Reader(body, ['warehouseId', 'name', 'abcClass', 'frequencyDays', 'firstDue']);
  const warehouseId = r.uuid('warehouseId');
  const name = r.text('name', 2, 80);
  const abc = r.oneOf('abcClass', ['A', 'B', 'C', 'ALL'] as const);
  const freq = r.body.frequencyDays;
  if (typeof freq !== 'number' || !Number.isInteger(freq) || freq < 1 || freq > 366) r.fail('frequencyDays', 'must be a whole number of days from 1 to 366');
  const first = r.date('firstDue', true);
  if (r.errs.length) throw invalid(r.errs);
  const f = (await warehouseFacts(tx, [warehouseId!])).get(warehouseId!);
  if (!f) throw notFound('warehouse');
  assertInScope(a.scope, f.branchId);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO inventory.cycle_plan (tenant_id, id, warehouse_id, name, abc_class, frequency_days, next_due, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7)`,
    [id, warehouseId, name, abc, freq, first ?? (await businessToday(tx)), tx.ctx.actorId],
  );
  await audit(tx, 'inventory.cycleplan.create', 'inventory.cycle_plan', id, { warehouseId, abc, frequencyDays: freq });
  return view((await tx.query(`SELECT ${COLS} FROM inventory.cycle_plan WHERE id = $1`, [id])).rows[0]!);
}

export async function listCyclePlans(tx: Tx, a: StockAccess): Promise<CyclePlanView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM inventory.cycle_plan p WHERE $1::uuid[] IS NULL OR EXISTS (SELECT 1 FROM org.warehouse w WHERE w.id = p.warehouse_id AND w.branch_id = ANY($1)) ORDER BY next_due, name`,
    [a.scope.length > 0 ? [...a.scope] : null],
  );
  return r.rows.map(view);
}

export async function setCyclePlanActive(tx: Tx, a: StockAccess, id: string, active: boolean): Promise<CyclePlanView> {
  if (!UUID_RE.test(id)) throw notFound('cycle plan');
  const p = await tx.query(`SELECT warehouse_id::text FROM inventory.cycle_plan WHERE id = $1`, [id]);
  if (!p.rows[0]) throw notFound('cycle plan');
  const f = (await warehouseFacts(tx, [p.rows[0].warehouse_id])).get(p.rows[0].warehouse_id)!;
  if (!inScope(a.scope, f.branchId)) throw notFound('cycle plan');
  await tx.query(`UPDATE inventory.cycle_plan SET active = $2 WHERE id = $1`, [id, active]);
  await audit(tx, 'inventory.cycleplan.active', 'inventory.cycle_plan', id, { active });
  return view((await tx.query(`SELECT ${COLS} FROM inventory.cycle_plan WHERE id = $1`, [id])).rows[0]!);
}

/** ABC class of each product held in a warehouse, by the value sold there in the last 90 days. */
export async function abcClasses(tx: Tx, warehouseId: string, asOf: string): Promise<Map<string, 'A' | 'B' | 'C'>> {
  const r = await tx.query<{ sku_id: string; v: string }>(
    `SELECT h.sku_id::text, coalesce(s.v, 0)::text AS v
       FROM (SELECT DISTINCT sku_id FROM inventory.stock_balance WHERE warehouse_id = $1 AND on_hand > 0) h
       LEFT JOIN (SELECT sku_id, sum(-qty_base * coalesce(unit_cost, 0)) AS v FROM inventory.stock_movement
                   WHERE warehouse_id = $1 AND movement_type = 'SALE_ISSUE' AND business_date > $2::date - 90 AND business_date <= $2::date GROUP BY sku_id) s ON s.sku_id = h.sku_id
      ORDER BY coalesce(s.v, 0) DESC, h.sku_id`,
    [warehouseId, asOf],
  );
  const total = r.rows.reduce((t, x) => t + Number(x.v), 0);
  const out = new Map<string, 'A' | 'B' | 'C'>();
  let run = 0;
  for (const x of r.rows) {
    const v = Number(x.v);
    // a product is A while the share sold BEFORE it is still under 80 %, B under 95 %, else C; unsold products are always C
    const before = total > 0 ? run / total : 1;
    out.set(x.sku_id, v <= 0 ? 'C' : before < 0.8 ? 'A' : before < 0.95 ? 'B' : 'C');
    run += v;
  }
  return out;
}

export interface CycleRunResult {
  asOf: string;
  started: { planId: string; countId: string; number: string; products: number }[];
  skipped: { planId: string; reason: string }[];
}
/** Starts a count for every active plan whose date has come. A plan whose warehouse already has an open count, or that has nothing in its class to count, is skipped and moves on. */
export async function runCyclePlans(tx: Tx, a: StockAccess, body: unknown = {}): Promise<CycleRunResult> {
  const r = new Reader(body ?? {}, ['asOf']);
  const asOf = r.date('asOf', true) ?? (await businessToday(tx));
  if (r.errs.length) throw invalid(r.errs);
  const due = await tx.query(
    `SELECT ${COLS} FROM inventory.cycle_plan WHERE active AND next_due <= $1::date AND ($2::uuid[] IS NULL OR EXISTS (SELECT 1 FROM org.warehouse w WHERE w.id = cycle_plan.warehouse_id AND w.branch_id = ANY($2))) ORDER BY frequency_days, next_due, id FOR UPDATE`,
    [asOf, a.scope.length > 0 ? [...a.scope] : null],
  );
  const out: CycleRunResult = { asOf, started: [], skipped: [] };
  for (const p of due.rows.map(view)) {
    const classes = await abcClasses(tx, p.warehouseId, asOf);
    const skuIds = [...classes].filter(([, c]) => p.abcClass === 'ALL' || c === p.abcClass).map(([s]) => s);
    const advance = async (countId: string | null): Promise<void> => {
      await tx.query(
        `UPDATE inventory.cycle_plan SET last_run_on = $2::date, next_due = $2::date + $3::int, last_count_id = coalesce($4::uuid, last_count_id) WHERE id = $1`,
        [p.id, asOf, p.frequencyDays, countId],
      );
    };
    if (skuIds.length === 0) {
      out.skipped.push({ planId: p.id, reason: `no ${p.abcClass === 'ALL' ? '' : `class ${p.abcClass} `}products in stock to count` });
      await advance(null);
      continue;
    }
    try {
      // a savepoint keeps one plan's failure (an open count) from undoing the others
      await tx.query('SAVEPOINT cycle_plan');
      const c = await startCount(tx, a, { warehouseId: p.warehouseId, freeze: false, remarks: `Cycle count plan ${p.name} (${p.abcClass})`, skuIds });
      await tx.query('RELEASE SAVEPOINT cycle_plan');
      await advance(c.id);
      out.started.push({ planId: p.id, countId: c.id, number: c.number, products: skuIds.length });
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT cycle_plan');
      if (!(e instanceof DomainError)) throw e;
      out.skipped.push({ planId: p.id, reason: e.code });
    }
  }
  await audit(tx, 'inventory.cycleplan.run', 'inventory.cycle_plan', undefined, { asOf, started: out.started.length, skipped: out.skipped.length });
  return out;
}
