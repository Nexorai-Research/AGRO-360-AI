import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-259): what M09 already knows about a customer's collection, so the AI list can point at it. Nothing is written and nothing is created: the open follow-up task and the
// active promise stay M09's records and are worked there.
export interface CollectionLink {
  customerId: string;
  /** The open follow-up task, if any. `assignee` is the user id the task is assigned to (null = the branch manager's list). */
  task: { id: string; assignee: string | null; taskDate: string; overdueAmount: number } | null;
  /** The promise to pay that is still pending, if any. */
  promise: { id: string; amount: number; date: string; status: string } | null;
}
/** The open task and the pending promise of each customer. Branch scope applies to tasks; a promise is shown for a customer the caller already sees. */
export async function collectionLinks(tx: Tx, customerIds: readonly string[], scope: readonly string[] = []): Promise<Map<string, CollectionLink>> {
  const out = new Map<string, CollectionLink>();
  for (const id of customerIds) out.set(id, { customerId: id, task: null, promise: null });
  if (customerIds.length === 0) return out;
  const ids = [...customerIds];
  const sc = scope.length ? [...scope] : null;
  const t = await tx.query<{ id: string; customer_id: string; assigned_to: string | null; task_date: string; overdue_amount: string }>(
    `SELECT DISTINCT ON (customer_id) id, customer_id, assigned_to, to_char(task_date,'YYYY-MM-DD') AS task_date, overdue_amount::text
       FROM credit.collection_task WHERE status = 'OPEN' AND customer_id = ANY($1::uuid[]) AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))
      ORDER BY customer_id, task_date DESC, id`,
    [ids, sc],
  );
  for (const x of t.rows) out.get(x.customer_id)!.task = { id: x.id, assignee: x.assigned_to, taskDate: x.task_date, overdueAmount: Number(x.overdue_amount) };
  const p = await tx.query<{ id: string; customer_id: string; promised_amount: string; promise_date: string; status: string }>(
    `SELECT DISTINCT ON (customer_id) id, customer_id, promised_amount::text, to_char(promise_date,'YYYY-MM-DD') AS promise_date, status
       FROM credit.payment_promise WHERE status = 'PENDING' AND customer_id = ANY($1::uuid[]) ORDER BY customer_id, promise_date, id`,
    [ids],
  );
  for (const x of p.rows) out.get(x.customer_id)!.promise = { id: x.id, amount: Number(x.promised_amount), date: x.promise_date, status: x.status };
  return out;
}

export interface ReceiptRhythm {
  customerId: string;
  receipts: number;
  /** Receipts per weekday, index 0 = Monday ... 6 = Sunday (in the shop's time zone, by the receipt date). */
  byWeekday: number[];
}
/** The customer's own past receipts by weekday (last `days` days, default 365), for the best day to chase. */
export async function receiptRhythm(tx: Tx, customerIds: readonly string[], scope: readonly string[] = [], days = 365): Promise<Map<string, ReceiptRhythm>> {
  const out = new Map<string, ReceiptRhythm>();
  for (const id of customerIds) out.set(id, { customerId: id, receipts: 0, byWeekday: [0, 0, 0, 0, 0, 0, 0] });
  if (customerIds.length === 0) return out;
  const r = await tx.query<{ customer_id: string; dow: number; n: string }>(
    `SELECT customer_id, (extract(isodow FROM receipt_date)::int - 1) AS dow, count(*)::text AS n
       FROM credit.receipt WHERE customer_id = ANY($1::uuid[]) AND receipt_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - $3::int
        AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))
      GROUP BY customer_id, dow`,
    [[...customerIds], scope.length ? [...scope] : null, Math.min(Math.max(Math.trunc(days), 30), 1100)],
  );
  for (const x of r.rows) {
    const v = out.get(x.customer_id)!;
    v.byWeekday[x.dow] = Number(x.n);
    v.receipts += Number(x.n);
  }
  return out;
}
