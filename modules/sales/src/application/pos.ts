import { DomainError, UUID_RE, add, dec, sub, toFixed, uuidv7, writeAudit, writeOutbox, Reader } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive, getBranch } from '#org';
import { cashReceivedInShift } from '#credit';
import { cashDepositsOn } from '#finance';
import type { SalesAccess, SalesDeps } from '../domain/sales.ts';
import { previewInTx } from './finalize-invoice.ts';
import type { FinalizeInvoiceCommand } from './finalize-invoice.ts';

// UC-131 shifts and cash drawer, UC-132 day-end, UC-121 held carts, and the franchise sales settings.

const notFound = (w: string): DomainError => new DomainError('NOT_FOUND', `${w} not found`);
const inScope = (scope: readonly string[] | undefined, branchId: string, what: string): void => {
  if (scope && scope.length > 0 && !scope.includes(branchId)) throw notFound(what);
};
const money = (v: bigint): string => toFixed(v, 2);
const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

// ---- settings --------------------------------------------------------------------------------------------------------------------------
export interface SalesSettings {
  shiftControl: boolean;
  cashTolerance: string;
  returnWindowDays: number | null;
  cancelOnOriginalDate: boolean;
  version: number;
}
export async function getSalesSettings(tx: Tx): Promise<SalesSettings> {
  await tx.query(`INSERT INTO sales.setting (tenant_id) VALUES (shared.current_tenant()) ON CONFLICT DO NOTHING`);
  const x = (await tx.query(`SELECT shift_control, cash_tolerance::text, return_window_days, cancel_on_original_date, version FROM sales.setting`)).rows[0]!;
  return {
    shiftControl: x.shift_control,
    cashTolerance: x.cash_tolerance,
    returnWindowDays: x.return_window_days,
    cancelOnOriginalDate: x.cancel_on_original_date,
    version: x.version,
  };
}
export async function updateSalesSettings(tx: Tx, body: unknown, expectedVersion: number): Promise<SalesSettings> {
  const r = new Reader(body, ['shiftControl', 'cashTolerance', 'returnWindowDays', 'cancelOnOriginalDate', 'expectedVersion']);
  const shiftControl = r.bool('shiftControl');
  const cashTolerance = r.decimal('cashTolerance', { dp: 2, max: '1000000' });
  const returnWindowDays = r.int('returnWindowDays', 0, 3650, { nullable: true });
  const cancelOnOriginalDate = r.bool('cancelOnOriginalDate');
  r.done();
  const cur = await getSalesSettings(tx);
  if (cur.version !== expectedVersion)
    throw new DomainError('STALE_VERSION', 'the record was changed by someone else; reload and try again', { currentVersion: cur.version });
  await tx.query(
    `UPDATE sales.setting SET shift_control = $1, cash_tolerance = $2::numeric, return_window_days = $3, cancel_on_original_date = $4, version = version + 1, updated_at = now()`,
    [
      shiftControl ?? cur.shiftControl,
      cashTolerance ?? cur.cashTolerance,
      returnWindowDays === undefined ? cur.returnWindowDays : returnWindowDays,
      cancelOnOriginalDate ?? cur.cancelOnOriginalDate,
    ],
  );
  await writeAudit(tx, { action: 'sales.settings.update', targetType: 'sales.setting', detail: { fields: Object.keys(r.body) } });
  return getSalesSettings(tx);
}

// ---- shifts ----------------------------------------------------------------------------------------------------------------------------
export interface ShiftView {
  id: string;
  branchId: string;
  cashierId: string;
  terminal: string;
  status: string;
  openingCash: string;
  openedAt: string;
  businessDate: string;
  closedAt: string | null;
  expectedCash: string | null;
  countedCash: string | null;
  difference: string | null;
  note: string | null;
  approvedBy: string | null;
  /** Live figures while OPEN. */
  cashSales: string;
  cashReceipts: string;
  cashRefunds: string;
  cashIn: string;
  cashOut: string;
  tenderTotals: Record<string, string>;
}
async function figures(tx: Tx, shiftId: string, opening: string) {
  const one = async (sql: string): Promise<bigint> => dec((await tx.query<{ v: string }>(sql, [shiftId])).rows[0]!.v);
  // cancelled invoices and their cash are out of the drawer (the cancellation gives the money back)
  const cashSales = await one(
    `SELECT coalesce(sum(p.amount), 0)::text AS v FROM sales.invoice_payment p JOIN sales.invoice i ON i.tenant_id = p.tenant_id AND i.id = p.invoice_id WHERE i.shift_id = $1 AND i.status = 'FINALIZED' AND p.mode_code = 'CASH'`,
  );
  const cashRefunds = await one(`SELECT coalesce(sum(total), 0)::text AS v FROM sales.sales_return WHERE shift_id = $1 AND refund_mode = 'CASH'`);
  const cashIn = await one(`SELECT coalesce(sum(amount), 0)::text AS v FROM sales.cash_movement WHERE shift_id = $1 AND kind = 'CASH_IN'`);
  const cashOut = await one(`SELECT coalesce(sum(amount), 0)::text AS v FROM sales.cash_movement WHERE shift_id = $1 AND kind = 'CASH_OUT'`);
  const cashReceipts = dec(await cashReceivedInShift(tx, shiftId));
  const expected = sub(add(add(add(dec(opening), cashSales), cashReceipts), cashIn), add(add(cashRefunds, cashOut), 0n));
  const tenders = Object.fromEntries(
    (
      await tx.query<{ m: string; v: string }>(
        `SELECT p.mode_code AS m, sum(p.amount)::text AS v FROM sales.invoice_payment p JOIN sales.invoice i ON i.tenant_id = p.tenant_id AND i.id = p.invoice_id WHERE i.shift_id = $1 AND i.status = 'FINALIZED' GROUP BY p.mode_code`,
        [shiftId],
      )
    ).rows.map((x) => [x.m, x.v]),
  );
  return { cashSales, cashReceipts, cashRefunds, cashIn, cashOut, expected, tenders };
}
const SCOLS = `id::text, branch_id::text, cashier_id::text, terminal, status, opening_cash::text, opened_at, to_char(business_date,'YYYY-MM-DD') AS bd, closed_at, expected_cash::text, counted_cash::text, difference::text, close_note, approved_by::text`;
async function shiftView(tx: Tx, id: string): Promise<ShiftView> {
  const x = (await tx.query(`SELECT ${SCOLS} FROM sales.pos_shift WHERE id = $1`, [id])).rows[0];
  if (!x) throw notFound('shift');
  const f = await figures(tx, id, x.opening_cash);
  return {
    id: x.id,
    branchId: x.branch_id,
    cashierId: x.cashier_id,
    terminal: x.terminal,
    status: x.status,
    openingCash: x.opening_cash,
    openedAt: new Date(x.opened_at).toISOString(),
    businessDate: x.bd,
    closedAt: x.closed_at ? new Date(x.closed_at).toISOString() : null,
    expectedCash: x.status === 'OPEN' ? money(f.expected) : x.expected_cash,
    countedCash: x.counted_cash,
    difference: x.difference,
    note: x.close_note,
    approvedBy: x.approved_by,
    cashSales: money(f.cashSales),
    cashReceipts: money(f.cashReceipts),
    cashRefunds: money(f.cashRefunds),
    cashIn: money(f.cashIn),
    cashOut: money(f.cashOut),
    tenderTotals: f.tenders,
  };
}
export async function getShift(tx: Tx, id: string, scope?: readonly string[]): Promise<ShiftView> {
  if (!UUID_RE.test(id)) throw notFound('shift');
  const v = await shiftView(tx, id);
  inScope(scope, v.branchId, 'shift');
  return v;
}
export async function listShifts(
  tx: Tx,
  f: { branchId?: string; status?: string; mine?: boolean; scope?: readonly string[] } = {},
): Promise<Omit<ShiftView, 'cashSales'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.scope && f.scope.length) {
    p.push([...f.scope]);
    where += ` AND branch_id = ANY($${p.length}::uuid[])`;
  }
  for (const [col, v] of [
    ['branch_id::text', f.branchId],
    ['status', f.status],
  ] as const)
    if (v) {
      p.push(v);
      where += ` AND ${col} = $${p.length}`;
    }
  if (f.mine) {
    p.push(tx.ctx.actorId);
    where += ` AND cashier_id = $${p.length}`;
  }
  const ids = (await tx.query<{ id: string }>(`SELECT id::text FROM sales.pos_shift ${where} ORDER BY opened_at DESC LIMIT 200`, p)).rows;
  const out: ShiftView[] = [];
  for (const i of ids) out.push(await shiftView(tx, i.id));
  return out;
}
export async function openShift(tx: Tx, body: unknown, scope?: readonly string[]): Promise<ShiftView> {
  const r = new Reader(body, ['branchId', 'terminal', 'openingCash']);
  const branchId = r.uuid('branchId', { required: true });
  const terminal = r.str('terminal', { max: 30 }) ?? 'T1';
  const openingCash = r.decimal('openingCash', { dp: 2, required: true, max: '10000000' });
  r.done();
  inScope(scope, branchId!, 'branch');
  await assertBranchActive(tx, branchId!);
  const id = uuidv7();
  try {
    await tx.query('SAVEPOINT shift_open');
    await tx.query(
      `INSERT INTO sales.pos_shift (tenant_id, id, branch_id, cashier_id, terminal, opening_cash, business_date) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::numeric,$6::date)`,
      [id, branchId, tx.ctx.actorId, terminal, openingCash, await today(tx)],
    );
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT shift_open');
    if ((e as { code?: string }).code === '23505') throw new DomainError('SHIFT_ALREADY_OPEN', 'you already have an open shift on this terminal');
    throw e;
  }
  await writeAudit(tx, { action: 'pos.shift.open', targetType: 'sales.pos_shift', targetId: id, detail: { openingCash } });
  return shiftView(tx, id);
}
export async function addCashMovement(tx: Tx, shiftId: string, body: unknown, scope?: readonly string[]): Promise<ShiftView> {
  const r = new Reader(body, ['kind', 'amount', 'reason']);
  const kind = r.oneOf('kind', ['CASH_IN', 'CASH_OUT'] as const, true);
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true, max: '10000000' });
  const reason = r.str('reason', { min: 2, max: 200, required: true });
  r.done();
  const s = await getShift(tx, shiftId, scope);
  if (s.status !== 'OPEN') throw new DomainError('SHIFT_CLOSED', 'the shift is closed');
  if (s.cashierId !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the cashier of a shift can record cash movements in it');
  await tx.query(
    `INSERT INTO sales.cash_movement (tenant_id, id, shift_id, kind, amount, reason, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::numeric,$5,$6)`,
    [uuidv7(), shiftId, kind, amount, reason, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'pos.cash.movement', targetType: 'sales.pos_shift', targetId: shiftId, detail: { kind, amount, reason } });
  return shiftView(tx, shiftId);
}
/**
 * UC-131: close with the counted cash (given, or the sum of denomination x count). A difference above the tolerance needs a note and a manager (pos.dayend) to close it; the closer is
 * recorded as approver. Any other cashier's shift can only be closed by a manager.
 */
export async function closeShift(tx: Tx, shiftId: string, body: unknown, who: { isManager: boolean }, scope?: readonly string[]): Promise<ShiftView> {
  const r = new Reader(body, ['countedCash', 'denominations', 'note']);
  const counted = r.decimal('countedCash', { dp: 2, max: '100000000' });
  const note = r.str('note', { max: 500, nullable: true });
  let denoms: Record<string, number> | null = null;
  if (r.has('denominations')) {
    const d = r.body.denominations;
    if (typeof d !== 'object' || d === null || Array.isArray(d)) r.fail('denominations', 'must be an object of note value -> count');
    else {
      denoms = {};
      for (const [k, v] of Object.entries(d as Record<string, unknown>))
        if (!/^\d{1,5}$/.test(k) || typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 100000) r.fail('denominations', `invalid entry ${k}`);
        else denoms[k] = v;
    }
  }
  if (counted === undefined && !denoms) r.fail('countedCash', 'send countedCash or denominations');
  r.done();
  const row = (await tx.query(`SELECT ${SCOLS} FROM sales.pos_shift WHERE id = $1 FOR UPDATE`, [shiftId])).rows[0];
  if (!row) throw notFound('shift');
  inScope(scope, row.branch_id, 'shift');
  if (row.status !== 'OPEN') throw new DomainError('SHIFT_CLOSED', 'the shift is already closed');
  if (row.cashier_id !== tx.ctx.actorId && !who.isManager) throw new DomainError('FORBIDDEN', 'only the cashier or a manager can close this shift');
  const total = denoms ? Object.entries(denoms).reduce((a, [k, v]) => add(a, dec(k) * BigInt(v)), 0n) : dec(counted!);
  const f = await figures(tx, shiftId, row.opening_cash);
  const diff = sub(total, f.expected);
  const tol = dec((await getSalesSettings(tx)).cashTolerance);
  const over = (diff < 0n ? -diff : diff) > tol;
  if (over && (!note || note.length < 5))
    throw new DomainError(
      'CASH_DIFFERENCE_NEEDS_REASON',
      `the counted cash differs from the expected ${money(f.expected)} by ${money(diff)}; a reason is required`,
      { expected: money(f.expected), difference: money(diff) },
    );
  if (over && !who.isManager)
    throw new DomainError('CASH_DIFFERENCE_NEEDS_APPROVAL', 'a difference above the tolerance must be closed by a manager', {
      expected: money(f.expected),
      difference: money(diff),
    });
  await tx.query(
    `UPDATE sales.pos_shift SET status = 'CLOSED', closed_at = now(), expected_cash = $2::numeric, counted_cash = $3::numeric, difference = $4::numeric, denominations = $5::jsonb, close_note = $6, approved_by = $7 WHERE id = $1`,
    [shiftId, money(f.expected), money(total), money(diff), denoms ? JSON.stringify(denoms) : null, note ?? null, over ? tx.ctx.actorId : null],
  );
  await writeAudit(tx, {
    action: 'pos.shift.close',
    targetType: 'sales.pos_shift',
    targetId: shiftId,
    detail: { expected: money(f.expected), counted: money(total), difference: money(diff), approved: over },
  });
  return shiftView(tx, shiftId);
}

// ---- day-end (UC-132) --------------------------------------------------------------------------------------------------------------------
export async function dayEndSummary(tx: Tx, branchId: string, date: string, scope?: readonly string[]) {
  inScope(scope, branchId, 'branch');
  await getBranch(tx, branchId); // another franchise's (or an unknown) branch is NOT_FOUND, not an empty day
  const one = async (sql: string): Promise<Record<string, string>> => (await tx.query(sql, [branchId, date])).rows[0] ?? {};
  const inv = await one(
    `SELECT count(*)::text AS invoices, coalesce(sum(total),0)::text AS sales, coalesce(sum(discount_total),0)::text AS discounts, coalesce(sum(credit_amount),0)::text AS "creditSales" FROM sales.invoice WHERE branch_id = $1 AND invoice_date = $2::date AND status = 'FINALIZED'`,
  );
  const canc = await one(
    `SELECT count(*)::text AS cancelled, coalesce(sum(total),0)::text AS "cancelledValue" FROM sales.invoice WHERE branch_id = $1 AND invoice_date = $2::date AND status = 'CANCELLED'`,
  );
  const ret = await one(
    `SELECT count(*)::text AS returns, coalesce(sum(total),0)::text AS "returnsValue" FROM sales.sales_return WHERE branch_id = $1 AND return_date = $2::date`,
  );
  const tenders = (
    await tx.query(
      `SELECT p.mode_code AS m, sum(p.amount)::text AS v FROM sales.invoice_payment p JOIN sales.invoice i ON i.tenant_id = p.tenant_id AND i.id = p.invoice_id WHERE i.branch_id = $1 AND i.invoice_date = $2::date AND i.status = 'FINALIZED' GROUP BY p.mode_code ORDER BY p.mode_code`,
      [branchId, date],
    )
  ).rows;
  const sh = await one(
    `SELECT count(*) FILTER (WHERE status = 'OPEN')::text AS "openShifts", count(*) FILTER (WHERE status = 'CLOSED')::text AS "closedShifts", coalesce(sum(difference) FILTER (WHERE status = 'CLOSED'),0)::text AS "cashDifference" FROM sales.pos_shift WHERE branch_id = $1 AND business_date = $2::date`,
  );
  // UC-132 "cash deposited to the bank": contra vouchers (M10 UC-184) from the cash ledger to a bank ledger at this branch on this day
  const dep = await cashDepositsOn(tx, { branchId, date });
  return {
    branchId,
    businessDate: date,
    ...inv,
    ...canc,
    ...ret,
    byTender: Object.fromEntries(tenders.map((t) => [t.m, t.v])),
    ...sh,
    cashDeposited: dep.amount,
    cashDeposits: String(dep.count),
  };
}
/** `opts.auto`: the scheduled close (dayend-schedule.ts) - the day is recorded as closed automatically, on behalf of the person who set the schedule up. */
export async function closeDay(tx: Tx, body: unknown, scope?: readonly string[], opts: { auto?: { actorId: string } } = {}) {
  const r = new Reader(body, ['branchId', 'businessDate', 'note']);
  const branchId = r.uuid('branchId', { required: true });
  const businessDate = r.date('businessDate', { required: true });
  const note = r.str('note', { max: 500, nullable: true });
  r.done();
  inScope(scope, branchId!, 'branch');
  await assertBranchActive(tx, branchId!);
  if ((await tx.query(`SELECT 1 FROM sales.day_end WHERE branch_id = $1 AND business_date = $2::date`, [branchId, businessDate])).rowCount)
    throw new DomainError('DAY_ALREADY_CLOSED', 'the day is already closed');
  const open = (await tx.query(`SELECT count(*)::int AS n FROM sales.pos_shift WHERE branch_id = $1 AND status = 'OPEN'`, [branchId])).rows[0]!.n;
  if (open > 0) throw new DomainError('OPEN_SHIFTS', `${open} shift(s) are still open; close them before the day-end`, { open });
  const summary = await dayEndSummary(tx, branchId!, businessDate!);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO sales.day_end (tenant_id, id, branch_id, business_date, summary, note, closed_by, source) VALUES (shared.current_tenant(), $1,$2,$3::date,$4::jsonb,$5,$6,$7)`,
    [id, branchId, businessDate, JSON.stringify(summary), note ?? null, opts.auto?.actorId ?? tx.ctx.actorId, opts.auto ? 'AUTO' : 'MANUAL'],
  );
  await writeAudit(tx, { action: 'pos.dayend', targetType: 'sales.day_end', targetId: id, detail: { branchId, businessDate } });
  await writeOutbox(tx, { aggregateType: 'DayEnd', aggregateId: id, eventType: 'DayClosed', payload: { branchId, businessDate } });
  return { id, ...summary };
}
/** Day-end summaries stored before the keys were unified carry snake_case names; every reader gets the camelCase ones. */
const camelKeys = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()), v]));
export interface DayEndRow {
  id: string;
  branchId: string;
  businessDate: string;
  summary: Record<string, unknown>;
  note: string | null;
  closedBy: string;
  closedAt: Date;
  source: 'MANUAL' | 'AUTO';
}
export async function listDayEnds(tx: Tx, branchId?: string, scope?: readonly string[]): Promise<DayEndRow[]> {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (scope && scope.length) {
    p.push([...scope]);
    where += ` AND branch_id = ANY($${p.length}::uuid[])`;
  }
  if (branchId) {
    p.push(branchId);
    where += ` AND branch_id::text = $${p.length}`;
  }
  return (
    await tx.query<DayEndRow>(
      `SELECT id::text, branch_id::text AS "branchId", to_char(business_date,'YYYY-MM-DD') AS "businessDate", summary, note, closed_by::text AS "closedBy", closed_at AS "closedAt", source FROM sales.day_end ${where} ORDER BY business_date DESC LIMIT 100`,
      p,
    )
  ).rows.map((r) => ({ ...r, summary: camelKeys(r.summary as Record<string, unknown>) }));
}

// ---- held carts (UC-121) ----------------------------------------------------------------------------------------------------------------
export async function holdCart(tx: Tx, body: unknown, scope?: readonly string[]) {
  const r = new Reader(body, ['branchId', 'label', 'cart']);
  const branchId = r.uuid('branchId', { required: true });
  const label = r.str('label', { max: 60, required: true });
  const cart = r.body.cart;
  if (typeof cart !== 'object' || cart === null || Array.isArray(cart) || JSON.stringify(cart).length > 100_000) r.fail('cart', 'must be a cart object');
  r.done();
  inScope(scope, branchId!, 'branch');
  const id = uuidv7();
  await tx.query(`INSERT INTO sales.held_cart (tenant_id, id, branch_id, cashier_id, label, cart) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::jsonb)`, [
    id,
    branchId,
    tx.ctx.actorId,
    label,
    JSON.stringify(cart),
  ]);
  return { id, label };
}
export async function listHeldCarts(tx: Tx, branchId?: string, scope?: readonly string[]) {
  await tx.query(`DELETE FROM sales.held_cart WHERE expires_at < now()`); // older than 24 hours: gone
  const p: unknown[] = [tx.ctx.actorId];
  let where = 'WHERE cashier_id = $1';
  if (scope && scope.length) {
    p.push([...scope]);
    where += ` AND branch_id = ANY($${p.length}::uuid[])`;
  }
  if (branchId) {
    p.push(branchId);
    where += ` AND branch_id::text = $${p.length}`;
  }
  return (await tx.query(`SELECT id::text, branch_id::text, label, created_at, expires_at FROM sales.held_cart ${where} ORDER BY created_at DESC`, p)).rows;
}
export async function deleteHeldCart(tx: Tx, id: string): Promise<void> {
  if (!UUID_RE.test(id)) throw notFound('held cart');
  const r = await tx.query(`DELETE FROM sales.held_cart WHERE id = $1 AND cashier_id = $2`, [id, tx.ctx.actorId]);
  if (!r.rowCount) throw notFound('held cart');
}
/** Resume: the cart as saved, and a fresh price / tax preview of it - held carts never reserve stock and prices may have changed (UC-121). */
export async function resumeHeldCart(tx: Tx, id: string, access: SalesAccess, deps: SalesDeps, scope?: readonly string[]) {
  if (!UUID_RE.test(id)) throw notFound('held cart');
  const c = (await tx.query(`SELECT branch_id::text, cart, expires_at FROM sales.held_cart WHERE id = $1 AND cashier_id = $2`, [id, tx.ctx.actorId])).rows[0];
  if (!c || new Date(c.expires_at) < new Date()) throw notFound('held cart');
  inScope(scope, c.branch_id, 'held cart');
  const cart = c.cart as Omit<FinalizeInvoiceCommand, 'idempotencyKey' | 'branchId'>;
  let preview: unknown = null;
  let problem: string | null = null;
  try {
    preview = await previewInTx(tx, { ...cart, branchId: c.branch_id }, access, deps);
  } catch (e) {
    if (e instanceof DomainError) problem = e.message;
    else throw e;
  }
  return { id, branchId: c.branch_id, cart, preview, problem };
}
