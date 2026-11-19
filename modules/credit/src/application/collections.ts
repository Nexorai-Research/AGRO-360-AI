import { DomainError, dec, toFixed, uuidv7, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { customerAliases, getCustomer } from '#customer';
import { holdRuleBreach, setCreditHold } from './credit.ts';
import { assertId, audit, getSettings, notFound, outstandingSql, today } from './common.ts';
import type { CreditSettings } from './common.ts';
import {
  afterQuietHours,
  parseOutcome,
  parsePromise,
  parseReassign,
  parseReminderRules,
  parseSettings,
  promiseState,
  renderReminder,
} from '../domain/collections.ts';
import type { ReminderRuleInput } from '../domain/collections.ts';

// M09 follow-up side of collections: settings (UC-163/171/172/175), promise to pay (UC-170), follow-up tasks and their efficiency (UC-169), automatic hold (UC-172) and reminders (UC-168).

// ---- settings --------------------------------------------------------------------------------------------------------------------------------------------
export async function getCreditSettings(tx: Tx): Promise<CreditSettings> {
  return getSettings(tx);
}
export async function updateCreditSettings(tx: Tx, body: unknown, expectedVersion: number): Promise<CreditSettings> {
  const patch = parseSettings(body);
  const cur = await getSettings(tx);
  if (cur.version !== expectedVersion)
    throw new DomainError('STALE_VERSION', 'the settings were changed by someone else; reload and try again', { currentVersion: cur.version });
  const next: CreditSettings = { ...cur, ...patch };
  const errors: { field: string; message: string }[] = [];
  if (next.interestEnabled && dec(next.interestRatePa) <= 0n) errors.push({ field: 'interestRatePa', message: 'must be greater than 0 to charge interest' });
  if (next.autoHoldEnabled && next.holdOverdueDays === null && next.holdOverdueAmount === null)
    errors.push({ field: 'holdOverdueDays', message: 'give the overdue days or the overdue amount that puts a customer on hold' });
  if (errors.length) throw new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
  await tx.query(
    `INSERT INTO credit.setting (tenant_id, interest_enabled, interest_rate_pa, interest_grace_days, interest_first, auto_hold_enabled, hold_overdue_days, hold_overdue_amount, hold_on_bounce,
                                bounce_charge, settlement_limit, version, updated_by)
     VALUES (shared.current_tenant(), $1,$2::numeric,$3,$4,$5,$6,$7::numeric,$8,$9::numeric,$10::numeric,2,$11)
     ON CONFLICT (tenant_id) DO UPDATE SET interest_enabled = EXCLUDED.interest_enabled, interest_rate_pa = EXCLUDED.interest_rate_pa, interest_grace_days = EXCLUDED.interest_grace_days,
       interest_first = EXCLUDED.interest_first, auto_hold_enabled = EXCLUDED.auto_hold_enabled, hold_overdue_days = EXCLUDED.hold_overdue_days,
       hold_overdue_amount = EXCLUDED.hold_overdue_amount, hold_on_bounce = EXCLUDED.hold_on_bounce, bounce_charge = EXCLUDED.bounce_charge, settlement_limit = EXCLUDED.settlement_limit,
       version = credit.setting.version + 1, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [
      next.interestEnabled,
      next.interestRatePa,
      next.interestGraceDays,
      next.interestFirst,
      next.autoHoldEnabled,
      next.holdOverdueDays,
      next.holdOverdueAmount,
      next.holdOnBounce,
      next.bounceCharge,
      next.settlementLimit,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'credit.settings.update', 'credit.setting', undefined, { fields: Object.keys(patch) });
  return getSettings(tx);
}

// ---- promise to pay (UC-170) -----------------------------------------------------------------------------------------------------------------------------
export interface PromiseView {
  id: string;
  customerId: string;
  customerName: string;
  promisedAmount: string;
  promiseDate: string;
  madeOn: string;
  status: 'PENDING' | 'KEPT' | 'PARTIAL' | 'BROKEN' | 'CANCELLED';
  receivedAmount: string;
  note: string | null;
  taskId: string | null;
  createdBy: string | null;
  installmentNo: number | null;
  installmentOf: number | null;
  remindDaysBefore: number | null;
}
const PCOLS = `p.id::text, p.customer_id::text, c.name AS customer_name, p.promised_amount::text, to_char(p.promise_date,'YYYY-MM-DD') AS promise_date,
  to_char(p.made_on,'YYYY-MM-DD') AS made_on, p.status, p.received_amount::text, p.note, p.task_id::text, p.created_by::text, p.installment_no, p.installment_of, p.remind_days_before`;
const pview = (x: Record<string, any>): PromiseView => ({
  id: x.id,
  customerId: x.customer_id,
  customerName: x.customer_name,
  promisedAmount: x.promised_amount,
  promiseDate: x.promise_date,
  madeOn: x.made_on,
  status: x.status,
  receivedAmount: x.received_amount,
  note: x.note,
  taskId: x.task_id,
  createdBy: x.created_by,
  installmentNo: x.installment_no ?? null,
  installmentOf: x.installment_of ?? null,
  remindDaysBefore: x.remind_days_before ?? null,
});
/** UC-170: a promised amount and date (the date must be in the future). A new promise replaces the customer's earlier pending one, so there is one commitment to chase. */
export async function createPromise(tx: Tx, customerId: string, body: unknown, taskId: string | null = null, onDate?: string): Promise<PromiseView> {
  assertId(customerId, 'customer');
  await getCustomer(tx, customerId);
  const p = parsePromise(body);
  const now = onDate ?? (await today(tx));
  if (p.promiseDate <= now)
    throw new DomainError('VALIDATION_FAILED', 'promiseDate: must be a future date', { errors: [{ field: 'promiseDate', message: 'must be a future date' }] });
  if (p.installments?.some((x) => x.promiseDate <= now))
    throw new DomainError('VALIDATION_FAILED', 'installments: every date must be a future date', {
      errors: [{ field: 'installments', message: 'every date must be a future date' }],
    });
  await tx.query(`UPDATE credit.payment_promise SET status = 'CANCELLED', evaluated_at = now() WHERE customer_id = $1 AND status = 'PENDING'`, [customerId]);
  // one row per instalment (a lump sum is one row); the instalments of a schedule share a schedule id and each is judged on its own date
  const parts = p.installments ?? [{ amount: p.amount, promiseDate: p.promiseDate }];
  const scheduleId = p.installments ? uuidv7() : null;
  let id = '';
  for (const [i, part] of parts.entries()) {
    const rowId = uuidv7();
    if (i === 0) id = rowId;
    await tx.query(
      `INSERT INTO credit.payment_promise (tenant_id, id, customer_id, promised_amount, promise_date, made_on, note, task_id, created_by, schedule_id, installment_no, installment_of, remind_days_before)
       VALUES (shared.current_tenant(), $1,$2,$3::numeric,$4::date,$5::date,$6,$7,$8,$9,$10,$11,$12)`,
      [
        rowId,
        customerId,
        part.amount,
        part.promiseDate,
        now,
        p.note,
        taskId,
        tx.ctx.actorId,
        scheduleId,
        p.installments ? i + 1 : null,
        p.installments ? parts.length : null,
        p.remindDaysBefore,
      ],
    );
  }
  await audit(tx, 'credit.promise.create', 'credit.promise', id, { customerId, amount: p.amount, date: p.promiseDate, installments: parts.length });
  await writeOutbox(tx, { aggregateType: 'Customer', aggregateId: customerId, eventType: 'PromiseRecorded', payload: { promiseId: id, customerId } });
  return getPromise(tx, id);
}
export async function getPromise(tx: Tx, id: string): Promise<PromiseView> {
  assertId(id, 'promise');
  const r = (
    await tx.query(
      `SELECT ${PCOLS} FROM credit.payment_promise p JOIN customer.customer c ON c.tenant_id = p.tenant_id AND c.id = p.customer_id WHERE p.id = $1`,
      [id],
    )
  ).rows[0];
  if (!r) throw notFound('promise');
  return pview(r);
}
export async function listPromises(tx: Tx, f: { customerId?: string; status?: string; dueBy?: string; limit?: number } = {}): Promise<PromiseView[]> {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.customerId) {
    assertId(f.customerId, 'customer');
    await getCustomer(tx, f.customerId);
    p.push(await customerAliases(tx, f.customerId));
    where += ` AND p.customer_id = ANY($${p.length}::uuid[])`;
  }
  if (f.status) {
    p.push(f.status.split(','));
    where += ` AND p.status = ANY($${p.length}::text[])`;
  }
  if (f.dueBy) {
    p.push(f.dueBy);
    where += ` AND p.status = 'PENDING' AND p.promise_date <= $${p.length}::date`;
  }
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const r = await tx.query(
    `SELECT ${PCOLS} FROM credit.payment_promise p JOIN customer.customer c ON c.tenant_id = p.tenant_id AND c.id = p.customer_id ${where} ORDER BY p.promise_date, p.created_at DESC LIMIT $${p.length}`,
    p,
  );
  return r.rows.map(pview);
}
export async function cancelPromise(tx: Tx, id: string): Promise<PromiseView> {
  const cur = await getPromise(tx, id);
  if (cur.status !== 'PENDING') throw new DomainError('PROMISE_NOT_OPEN', `the promise is already ${cur.status.toLowerCase()}`);
  await tx.query(`UPDATE credit.payment_promise SET status = 'CANCELLED', evaluated_at = now() WHERE id = $1`, [id]);
  await audit(tx, 'credit.promise.cancel', 'credit.promise', id);
  return getPromise(tx, id);
}
/**
 * Settles the state of every pending promise: money received from the customer (receipts, from the day the promise was made to the promised date, not cancelled by a bounce) counts
 * towards it. Kept as soon as enough came in; the day after the date it is flagged partly kept or broken, and PromiseBroken goes out for the follow-up. Safe to run any number of times.
 */
export async function evaluatePromises(tx: Tx, asOn?: string): Promise<{ kept: number; partial: number; broken: number; pending: number }> {
  const day = asOn ?? (await today(tx));
  const out = { kept: 0, partial: 0, broken: 0, pending: 0 };
  const rows = (
    await tx.query<{ id: string; customer_id: string; promised_amount: string; promise_date: string; made_on: string; received_amount: string }>(
      `SELECT id::text, customer_id::text, promised_amount::text, to_char(promise_date,'YYYY-MM-DD') AS promise_date, to_char(made_on,'YYYY-MM-DD') AS made_on, received_amount::text
         FROM credit.payment_promise WHERE status = 'PENDING' ORDER BY promise_date, id FOR UPDATE`,
    )
  ).rows;
  for (const p of rows) {
    const ids = await customerAliases(tx, p.customer_id);
    const got = (
      await tx.query<{ v: string }>(
        `SELECT coalesce(sum(r.amount), 0)::text AS v FROM credit.receipt r
          WHERE r.customer_id = ANY($1::uuid[]) AND r.receipt_date BETWEEN $2::date AND $3::date
            AND NOT EXISTS (SELECT 1 FROM credit.receipt_void v WHERE v.tenant_id = r.tenant_id AND v.receipt_id = r.id)`,
        [ids, p.made_on, p.promise_date],
      )
    ).rows[0]!.v;
    const state = promiseState(p.promised_amount, got, p.promise_date, day);
    if (state === 'PENDING') {
      out.pending++;
      if (dec(got) !== dec(p.received_amount)) await tx.query(`UPDATE credit.payment_promise SET received_amount = $2::numeric WHERE id = $1`, [p.id, got]);
      continue;
    }
    await tx.query(`UPDATE credit.payment_promise SET status = $2, received_amount = $3::numeric, evaluated_at = now() WHERE id = $1`, [p.id, state, got]);
    if (state === 'KEPT') out.kept++;
    else {
      if (state === 'PARTIAL') out.partial++;
      else out.broken++;
      await writeOutbox(tx, {
        aggregateType: 'Customer',
        aggregateId: p.customer_id,
        eventType: 'PromiseBroken',
        payload: { promiseId: p.id, customerId: p.customer_id, promised: p.promised_amount, received: got, state },
      });
    }
  }
  return out;
}

// ---- follow-up tasks (UC-169) ------------------------------------------------------------------------------------------------------------------------------
export interface TaskView {
  id: string;
  customerId: string;
  customerName: string;
  mobile: string | null;
  village: string | null;
  branchId: string;
  assignedTo: string | null;
  taskDate: string;
  overdueAmount: string;
  oldestDays: number;
  status: 'OPEN' | 'DONE';
  outcome: string | null;
  note: string | null;
  promiseId: string | null;
  closedAt: string | null;
}
const TCOLS = `t.id::text, t.customer_id::text, c.name AS customer_name, c.mobile, c.village, t.branch_id::text, t.assigned_to::text, to_char(t.task_date,'YYYY-MM-DD') AS task_date,
  t.overdue_amount::text, t.oldest_days, t.status, t.outcome, t.note, t.promise_id::text, t.closed_at`;
const tview = (x: Record<string, any>): TaskView => ({
  id: x.id,
  customerId: x.customer_id,
  customerName: x.customer_name,
  mobile: x.mobile,
  village: x.village,
  branchId: x.branch_id,
  assignedTo: x.assigned_to,
  taskDate: x.task_date,
  overdueAmount: x.overdue_amount,
  oldestDays: x.oldest_days,
  status: x.status,
  outcome: x.outcome,
  note: x.note,
  promiseId: x.promise_id,
  closedAt: x.closed_at ? new Date(x.closed_at).toISOString() : null,
});
/** The field officer responsible for a customer's village (M08 territories), or null: the task then goes to the branch manager list. */
async function officerOf(tx: Tx, customerId: string): Promise<string | null> {
  const r = await tx.query<{ user_id: string }>(
    `SELECT a.user_id::text FROM customer.customer c JOIN customer.territory_village tv ON tv.tenant_id = c.tenant_id AND tv.village_id = c.village_id
       JOIN customer.territory_assignment a ON a.tenant_id = tv.tenant_id AND a.territory_id = tv.territory_id AND a.assigned_to IS NULL
      WHERE c.id = $1 ORDER BY a.assigned_from, a.id LIMIT 1`,
    [customerId],
  );
  return r.rows[0]?.user_id ?? null;
}
/**
 * UC-169: the daily list. One OPEN task per customer who has something overdue (and no promise still waiting), with the amount and the age of the oldest due, assigned to the officer of the
 * customer's village. A task whose customer has paid everything overdue closes itself (PAID, by the system). Running it twice changes nothing.
 */
export async function generateCollectionTasks(tx: Tx, asOn?: string): Promise<{ created: number; updated: number; closed: number }> {
  const day = asOn ?? (await today(tx));
  const out = { created: 0, updated: 0, closed: 0 };
  const due = (
    await tx.query<{ cid: string; branch_id: string; amt: string; days: number }>(
      `SELECT coalesce(c.merged_into, r.customer_id)::text AS cid, (array_agg(r.branch_id ORDER BY r.due_date, r.id))[1]::text AS branch_id,
              sum(${outstandingSql('r')})::text AS amt, ($1::date - min(r.due_date))::int AS days
         FROM credit.receivable r JOIN customer.customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
        WHERE r.due_date < $1::date AND ${outstandingSql('r')} > 0 GROUP BY 1 ORDER BY 1`,
      [day],
    )
  ).rows;
  const waiting = new Set(
    (
      await tx.query<{ c: string }>(`SELECT customer_id::text AS c FROM credit.payment_promise WHERE status = 'PENDING' AND promise_date >= $1::date`, [day])
    ).rows.map((x) => x.c),
  );
  const open = new Map(
    (
      await tx.query<{ id: string; customer_id: string; assigned_to: string | null }>(
        `SELECT id::text, customer_id::text, assigned_to::text FROM credit.collection_task WHERE status = 'OPEN' FOR UPDATE`,
      )
    ).rows.map((x) => [x.customer_id, x]),
  );
  const overdueNow = new Set<string>();
  for (const d of due) {
    overdueNow.add(d.cid);
    const cur = open.get(d.cid);
    if (cur) {
      const officer = cur.assigned_to ?? (await officerOf(tx, d.cid));
      await tx.query(
        `UPDATE credit.collection_task SET overdue_amount = $2::numeric, oldest_days = $3, assigned_to = $4, task_date = $5::date, updated_at = now() WHERE id = $1`,
        [cur.id, d.amt, d.days, officer, day],
      );
      out.updated++;
      continue;
    }
    if (waiting.has(d.cid)) continue;
    await tx.query(
      `INSERT INTO credit.collection_task (tenant_id, id, customer_id, branch_id, assigned_to, task_date, overdue_amount, oldest_days) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::date,$6::numeric,$7)`,
      [uuidv7(), d.cid, d.branch_id, await officerOf(tx, d.cid), day, d.amt, d.days],
    );
    out.created++;
  }
  for (const [cid, t] of open) {
    if (overdueNow.has(cid)) continue;
    await tx.query(
      `UPDATE credit.collection_task SET status = 'DONE', outcome = 'PAID', note = 'nothing is overdue any more', closed_at = now(), updated_at = now() WHERE id = $1`,
      [t.id],
    );
    out.closed++;
  }
  return out;
}
export async function listCollectionTasks(
  tx: Tx,
  f: { status?: string; assignedTo?: string; unassigned?: boolean; customerId?: string; branchScope?: readonly string[]; limit?: number } = {},
): Promise<TaskView[]> {
  const p: unknown[] = [];
  let where = 'WHERE true';
  if (f.status) {
    p.push(f.status);
    where += ` AND t.status = $${p.length}`;
  }
  if (f.assignedTo) {
    p.push(f.assignedTo);
    where += ` AND t.assigned_to::text = $${p.length}`;
  }
  if (f.unassigned) where += ` AND t.assigned_to IS NULL`;
  if (f.customerId) {
    p.push(f.customerId);
    where += ` AND t.customer_id::text = $${p.length}`;
  }
  if (f.branchScope && f.branchScope.length) {
    p.push([...f.branchScope]);
    where += ` AND t.branch_id = ANY($${p.length}::uuid[])`;
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(
    `SELECT ${TCOLS} FROM credit.collection_task t JOIN customer.customer c ON c.tenant_id = t.tenant_id AND c.id = t.customer_id ${where}
      ORDER BY (t.status = 'OPEN') DESC, t.oldest_days DESC, t.overdue_amount DESC, t.id LIMIT $${p.length}`,
    p,
  );
  return r.rows.map(tview);
}
async function loadTask(tx: Tx, id: string, who?: { userId: string; all: boolean }, scope?: readonly string[]): Promise<TaskView> {
  assertId(id, 'task');
  const r = (
    await tx.query(
      `SELECT ${TCOLS} FROM credit.collection_task t JOIN customer.customer c ON c.tenant_id = t.tenant_id AND c.id = t.customer_id WHERE t.id = $1`,
      [id],
    )
  ).rows[0];
  if (!r) throw notFound('task');
  const t = tview(r);
  if (scope && scope.length > 0 && !scope.includes(t.branchId)) throw notFound('task');
  if (who && !who.all && t.assignedTo !== who.userId) throw notFound('task'); // an officer cannot see or close someone else's task
  return t;
}
export async function getCollectionTask(tx: Tx, id: string, who?: { userId: string; all: boolean }, scope?: readonly string[]): Promise<TaskView> {
  return loadTask(tx, id, who, scope);
}
/** UC-169: record what happened. An outcome is required; PROMISE also records the promise (UC-170), DISPUTE needs a note. */
export async function recordTaskOutcome(
  tx: Tx,
  id: string,
  body: unknown,
  who: { userId: string; all: boolean },
  scope?: readonly string[],
): Promise<TaskView> {
  const o = parseOutcome(body);
  const cur = await loadTask(tx, id, who, scope);
  if (cur.status !== 'OPEN') throw new DomainError('TASK_CLOSED', 'the task is already closed');
  let promiseId: string | null = null;
  if (o.outcome === 'PROMISE')
    promiseId = (await createPromise(tx, cur.customerId, { amount: o.promiseAmount, promiseDate: o.promiseDate, note: o.note ?? undefined }, id)).id;
  await tx.query(
    `UPDATE credit.collection_task SET status = 'DONE', outcome = $2, note = $3, promise_id = $4, closed_by = $5, closed_at = now(), updated_at = now() WHERE id = $1`,
    [id, o.outcome, o.note, promiseId, tx.ctx.actorId],
  );
  await audit(tx, 'credit.task.outcome', 'credit.task', id, { outcome: o.outcome });
  return loadTask(tx, id);
}
export async function reassignTask(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<TaskView> {
  const { assignedTo } = parseReassign(body);
  const cur = await loadTask(tx, id, undefined, scope);
  if (cur.status !== 'OPEN') throw new DomainError('TASK_CLOSED', 'the task is already closed');
  await tx.query(`UPDATE credit.collection_task SET assigned_to = $2, updated_at = now() WHERE id = $1`, [id, assignedTo]);
  await audit(tx, 'credit.task.reassign', 'credit.task', id, { assignedTo });
  return loadTask(tx, id);
}
export interface EfficiencyRow {
  assignedTo: string | null;
  open: number;
  done: number;
  paid: number;
  promise: number;
  notReachable: number;
  dispute: number;
  /** (paid + promise) / done, percent with one decimal */
  resolutionRate: string;
}
/** UC-169 acceptance: the collection efficiency report is built from the recorded outcomes of tasks closed in the period. */
export async function collectionEfficiency(
  tx: Tx,
  f: { from: string; to: string; branchScope?: readonly string[] },
): Promise<{ from: string; to: string; rows: EfficiencyRow[] }> {
  const p: unknown[] = [f.from, f.to];
  let scope = '';
  if (f.branchScope && f.branchScope.length) {
    p.push([...f.branchScope]);
    scope = ` AND t.branch_id = ANY($3::uuid[])`;
  }
  const r = await tx.query(
    `SELECT t.assigned_to::text AS who,
            count(*) FILTER (WHERE t.status = 'OPEN') AS open,
            count(*) FILTER (WHERE t.status = 'DONE' AND t.closed_at::date BETWEEN $1::date AND $2::date) AS done,
            count(*) FILTER (WHERE t.outcome = 'PAID' AND t.status = 'DONE' AND t.closed_at::date BETWEEN $1::date AND $2::date) AS paid,
            count(*) FILTER (WHERE t.outcome = 'PROMISE' AND t.status = 'DONE' AND t.closed_at::date BETWEEN $1::date AND $2::date) AS promise,
            count(*) FILTER (WHERE t.outcome = 'NOT_REACHABLE' AND t.status = 'DONE' AND t.closed_at::date BETWEEN $1::date AND $2::date) AS not_reachable,
            count(*) FILTER (WHERE t.outcome = 'DISPUTE' AND t.status = 'DONE' AND t.closed_at::date BETWEEN $1::date AND $2::date) AS dispute
       FROM credit.collection_task t WHERE true ${scope} GROUP BY t.assigned_to ORDER BY t.assigned_to NULLS FIRST`,
    p,
  );
  return {
    from: f.from,
    to: f.to,
    rows: r.rows.map((x) => {
      const done = Number(x.done);
      const good = Number(x.paid) + Number(x.promise);
      return {
        assignedTo: x.who,
        open: Number(x.open),
        done,
        paid: Number(x.paid),
        promise: Number(x.promise),
        notReachable: Number(x.not_reachable),
        dispute: Number(x.dispute),
        resolutionRate: done === 0 ? '0.0' : ((good * 1000) / done / 10).toFixed(1),
      };
    }),
  };
}

// ---- automatic hold (UC-172) ---------------------------------------------------------------------------------------------------------------------------------
/** Puts every customer who breaches the franchise's overdue rule on hold (source AUTO). Releasing is a manual, approved step. Returns the customers newly held. */
export async function applyHoldRules(tx: Tx, asOn?: string): Promise<string[]> {
  const cfg = await getSettings(tx);
  if (!cfg.autoHoldEnabled) return [];
  const day = asOn ?? (await today(tx));
  const rows = (
    await tx.query<{ cid: string; amt: string; days: number }>(
      `SELECT cid, amt, days FROM (
         SELECT coalesce(c.merged_into, r.customer_id)::text AS cid, sum(${outstandingSql('r')})::text AS amt, ($1::date - min(r.due_date))::int AS days
           FROM credit.receivable r JOIN customer.customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
           LEFT JOIN (SELECT customer_id, max(created_at AT TIME ZONE 'Asia/Kolkata')::date AS d FROM credit.hold_history WHERE source = 'OVERRIDE' GROUP BY customer_id) rel
                  ON rel.customer_id = coalesce(c.merged_into, r.customer_id)
          WHERE r.due_date < $1::date AND (rel.d IS NULL OR r.due_date >= rel.d) AND ${outstandingSql('r')} > 0 GROUP BY 1) t
        WHERE ($2::int IS NOT NULL AND days > $2::int) OR ($3::numeric IS NOT NULL AND amt::numeric > $3::numeric) ORDER BY cid`,
      [day, cfg.holdOverdueDays, cfg.holdOverdueAmount],
    )
  ).rows;
  const held = new Set((await tx.query<{ c: string }>(`SELECT customer_id::text AS c FROM credit.account WHERE hold`)).rows.map((x) => x.c));
  const out: string[] = [];
  for (const r of rows) {
    if (held.has(r.cid)) continue;
    const why = (await holdRuleBreach(tx, r.cid, day)) ?? `overdue ${r.amt}, oldest ${r.days} days`;
    await setCreditHold(tx, r.cid, true, { reason: `Automatic: ${why}` }, { source: 'AUTO' });
    out.push(r.cid);
  }
  return out;
}

// ---- reminders (UC-168) ----------------------------------------------------------------------------------------------------------------------------------------
export interface ReminderRuleView {
  id: string;
  name: string;
  offsetDays: number;
  channel: string;
  bodyEn: string;
  bodyHi: string | null;
  bodyMr: string | null;
  active: boolean;
}
export async function listReminderRules(tx: Tx): Promise<ReminderRuleView[]> {
  return (
    await tx.query(`SELECT id::text, name, offset_days, channel, body_en, body_hi, body_mr, active FROM credit.reminder_rule ORDER BY offset_days, name`)
  ).rows.map((x) => ({
    id: x.id,
    name: x.name,
    offsetDays: x.offset_days,
    channel: x.channel,
    bodyEn: x.body_en,
    bodyHi: x.body_hi,
    bodyMr: x.body_mr,
    active: x.active,
  }));
}
/** PUT of the whole rule set: rules with an id are updated, new ones are added, rules left out are switched off (their history stays). */
export async function saveReminderRules(tx: Tx, body: unknown): Promise<ReminderRuleView[]> {
  const rules: ReminderRuleInput[] = parseReminderRules(body);
  const keep = new Set<string>();
  for (const r of rules) {
    if (r.id) {
      const u = await tx.query(
        `UPDATE credit.reminder_rule SET name=$2, offset_days=$3, channel=$4, body_en=$5, body_hi=$6, body_mr=$7, active=$8, updated_at=now() WHERE id=$1`,
        [r.id, r.name, r.offsetDays, r.channel, r.bodyEn, r.bodyHi, r.bodyMr, r.active],
      );
      if (!u.rowCount)
        throw new DomainError('VALIDATION_FAILED', `rules: ${r.id} is not a reminder rule`, { errors: [{ field: 'rules', message: 'unknown rule id' }] });
      keep.add(r.id);
    } else {
      const id = uuidv7();
      await tx.query(
        `INSERT INTO credit.reminder_rule (tenant_id, id, name, offset_days, channel, body_en, body_hi, body_mr, active) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, r.name, r.offsetDays, r.channel, r.bodyEn, r.bodyHi, r.bodyMr, r.active],
      );
      keep.add(id);
    }
  }
  await tx.query(`UPDATE credit.reminder_rule SET active = false, updated_at = now() WHERE NOT (id = ANY($1::uuid[])) AND active`, [[...keep]]);
  await audit(tx, 'credit.reminders.save', 'credit.reminder_rule', undefined, { rules: rules.length });
  return listReminderRules(tx);
}
/**
 * Task 9: a promise made with "remind the customer" gets one SMS this many days before its date (a lump sum or each instalment). The row is marked so a second run sends nothing.
 */
export async function runPromiseReminders(tx: Tx, enqueue: ReminderEnqueue, now: Date = new Date()): Promise<{ queued: number; suppressed: number }> {
  const day = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const out = { queued: 0, suppressed: 0 };
  const rows = (
    await tx.query<Record<string, any>>(
      `SELECT p.id::text, coalesce(c.merged_into, p.customer_id)::text AS customer_id, p.promised_amount::text AS amount, to_char(p.promise_date,'DD-MM-YYYY') AS due, coalesce(s.name, c.name) AS name
         FROM credit.payment_promise p JOIN customer.customer c ON c.tenant_id = p.tenant_id AND c.id = p.customer_id
         LEFT JOIN customer.customer s ON s.tenant_id = c.tenant_id AND s.id = c.merged_into
        WHERE p.status = 'PENDING' AND p.remind_days_before IS NOT NULL AND p.reminded_at IS NULL AND p.promise_date >= $1::date
          AND (p.promise_date - p.remind_days_before) <= $1::date
        ORDER BY p.promise_date, p.id`,
      [day],
    )
  ).rows;
  for (const x of rows) {
    const amount = `Rs. ${toFixed(dec(x.amount), 2)}`;
    const res = await enqueue({
      customerId: x.customer_id,
      channel: 'SMS',
      templateKey: 'credit.promise.reminder',
      bodies: {
        en: `Dear ${x.name}, a gentle reminder: you promised to pay ${amount} on ${x.due}. Thank you.`,
        hi: `${x.name} जी, याद दिलाना चाहते हैं: आपने ${x.due} को ${amount} देने का वादा किया है। धन्यवाद।`,
        mr: `${x.name}, आठवण: तुम्ही ${x.due} रोजी ${amount} भरण्याचे कबूल केले आहे. धन्यवाद.`,
      },
      sourceId: x.id,
      dedupeKey: `credit.promise.reminder:${x.id}`,
      notBefore: afterQuietHours(now),
    });
    await tx.query(`UPDATE credit.payment_promise SET reminded_at = now() WHERE id = $1`, [x.id]);
    if (res.status === 'QUEUED') out.queued++;
    else out.suppressed++;
  }
  return out;
}
/** What the job hands to M14: one message per rule and open item. Returns how it went (QUEUED or SUPPRESSED with the reason). */
export type ReminderEnqueue = (m: {
  customerId: string;
  channel: 'SMS' | 'WHATSAPP';
  templateKey: string;
  bodies: { en: string; hi: string | null; mr: string | null };
  sourceId: string;
  dedupeKey: string;
  notBefore: Date;
}) => Promise<{ id: string; status: 'QUEUED' | 'SUPPRESSED'; reason: string | null }>;
/**
 * UC-168: for each active rule, the open items whose reminder day (due date + offset) has come - today or up to two days back, so a missed run catches up - get one polite message in
 * the customer's language. A customer with a promise to pay that has not yet passed is not reminded. Quiet hours (9 PM to 8 AM) move the send time. Every decision is logged once per rule
 * and item; running the job twice sends nothing twice.
 */
export async function runReminders(tx: Tx, enqueue: ReminderEnqueue, now: Date = new Date()): Promise<{ queued: number; suppressed: number }> {
  const day = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10); // the India business date of `now`
  const out = { queued: 0, suppressed: 0 };
  const rows = (
    await tx.query<Record<string, any>>(
      `SELECT rule.id::text AS rule_id, rule.name AS rule_name, rule.channel, rule.body_en, rule.body_hi, rule.body_mr, r.id::text AS receivable_id, coalesce(c.merged_into, r.customer_id)::text AS customer_id,
              coalesce(r.doc_number, 'your account') AS doc_number, to_char(r.due_date,'DD-MM-YYYY') AS due, ${outstandingSql('r')}::text AS amount, coalesce(s.name, c.name) AS name
         FROM credit.reminder_rule rule
         CROSS JOIN credit.receivable r
         JOIN customer.customer c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
         LEFT JOIN customer.customer s ON s.tenant_id = c.tenant_id AND s.id = c.merged_into
        WHERE rule.active AND ${outstandingSql('r')} > 0
          AND (r.due_date + rule.offset_days) BETWEEN ($1::date - 2) AND $1::date
          AND NOT EXISTS (SELECT 1 FROM credit.reminder_log l WHERE l.tenant_id = rule.tenant_id AND l.rule_id = rule.id AND l.receivable_id = r.id)
        ORDER BY r.due_date, r.id, rule.id`,
      [day],
    )
  ).rows;
  const waiting = new Set(
    (
      await tx.query<{ c: string }>(`SELECT customer_id::text AS c FROM credit.payment_promise WHERE status = 'PENDING' AND promise_date >= $1::date`, [day])
    ).rows.map((x) => x.c),
  );
  for (const x of rows) {
    let status: 'QUEUED' | 'SUPPRESSED';
    let reason: string | null;
    let messageId: string | null = null;
    if (waiting.has(x.customer_id)) {
      status = 'SUPPRESSED';
      reason = 'PROMISE_TO_PAY';
    } else {
      const v = { name: x.name, amount: `Rs. ${toFixed(dec(x.amount), 2)}`, dueDate: x.due, invoice: x.doc_number };
      const res = await enqueue({
        customerId: x.customer_id,
        channel: x.channel,
        templateKey: `credit.reminder.${x.rule_id}`,
        bodies: {
          en: renderReminder(x.body_en, v),
          hi: x.body_hi ? renderReminder(x.body_hi, v) : null,
          mr: x.body_mr ? renderReminder(x.body_mr, v) : null,
        },
        sourceId: x.receivable_id,
        dedupeKey: `credit.reminder:${x.rule_id}:${x.receivable_id}`,
        notBefore: afterQuietHours(now),
      });
      status = res.status;
      reason = res.reason;
      messageId = res.id;
    }
    await tx.query(
      `INSERT INTO credit.reminder_log (tenant_id, id, rule_id, receivable_id, customer_id, run_date, status, reason, message_id) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5::date,$6,$7,$8)`,
      [uuidv7(), x.rule_id, x.receivable_id, x.customer_id, day, status, reason, messageId],
    );
    if (status === 'QUEUED') out.queued++;
    else out.suppressed++;
  }
  return out;
}
export interface ReminderLogRow {
  id: string;
  ruleName: string;
  customerId: string;
  customerName: string;
  docNumber: string | null;
  runDate: string;
  status: string;
  reason: string | null;
  messageId: string | null;
}
export async function reminderLog(tx: Tx, f: { customerId?: string; limit?: number } = {}): Promise<ReminderLogRow[]> {
  const p: unknown[] = [];
  let where = '';
  if (f.customerId) {
    p.push(await customerAliases(tx, f.customerId));
    where = `WHERE l.customer_id = ANY($1::uuid[])`;
  }
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const r = await tx.query(
    `SELECT l.id::text, rule.name AS rule_name, l.customer_id::text, c.name AS customer_name, v.doc_number, to_char(l.run_date,'YYYY-MM-DD') AS run_date, l.status, l.reason, l.message_id::text
       FROM credit.reminder_log l JOIN credit.reminder_rule rule ON rule.tenant_id = l.tenant_id AND rule.id = l.rule_id
       JOIN customer.customer c ON c.tenant_id = l.tenant_id AND c.id = l.customer_id JOIN credit.receivable v ON v.tenant_id = l.tenant_id AND v.id = l.receivable_id
       ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT $${p.length}`,
    p,
  );
  return r.rows.map((x) => ({
    id: x.id,
    ruleName: x.rule_name,
    customerId: x.customer_id,
    customerName: x.customer_name,
    docNumber: x.doc_number,
    runDate: x.run_date,
    status: x.status,
    reason: x.reason,
    messageId: x.message_id,
  }));
}
