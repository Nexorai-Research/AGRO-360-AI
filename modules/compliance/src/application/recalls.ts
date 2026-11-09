import { DomainError, Reader, add, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, fieldError, nextNo, notFound, staleVersion } from './common.ts';
import { openQuarantine } from './quarantine.ts';

// UC-323 recall notices, from the notice to the closing evidence. The scope is a list of products (all batches) or batches. The system finds the stock and the sales through the documents, quarantines
// the stock through M05 (UC-327), logs every notification and every return, and shows progress as units: found (sold net + on hand), quarantined, returned, unresolved. A recall closes only when
// nothing is unresolved, or when the closer accepts the remainder in writing. Customer names are masked unless the caller may see personal data.

export interface RecallView {
  id: string;
  caseNo: string;
  title: string;
  source: 'MANUFACTURER' | 'REGULATOR' | 'INTERNAL';
  noticeRef: string | null;
  reason: string;
  severity: string;
  status: 'OPEN' | 'IN_PROGRESS' | 'CLOSED';
  openedAt: string;
  closedAt: string | null;
  closeNote: string | null;
  unresolvedAccepted: boolean;
  version: number;
}
const COLS = `id::text, case_no, title, source, notice_ref, reason, severity, status, opened_at, closed_at, close_note, unresolved_accepted, version`;
const view = (x: Record<string, unknown>): RecallView => ({
  id: x.id as string,
  caseNo: x.case_no as string,
  title: x.title as string,
  source: x.source as RecallView['source'],
  noticeRef: (x.notice_ref as string | null) ?? null,
  reason: x.reason as string,
  severity: x.severity as string,
  status: x.status as RecallView['status'],
  openedAt: (x.opened_at as Date).toISOString(),
  closedAt: x.closed_at ? (x.closed_at as Date).toISOString() : null,
  closeNote: (x.close_note as string | null) ?? null,
  unresolvedAccepted: x.unresolved_accepted as boolean,
  version: x.version as number,
});
async function action(
  tx: Tx,
  recallId: string,
  kind: string,
  f: { batchId?: string | null; customerId?: string | null; qty?: string | null; channel?: string | null; note?: string | null } = {},
): Promise<void> {
  await tx.query(
    `INSERT INTO compliance.recall_action (tenant_id, id, recall_id, kind, batch_id, customer_id, qty, channel, note, actor_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7, $8, $9)`,
    [uuidv7(), recallId, kind, f.batchId ?? null, f.customerId ?? null, f.qty ?? null, f.channel ?? null, f.note ?? null, tx.ctx.actorId],
  );
}
export async function listRecalls(tx: Tx, f: { status?: string } = {}): Promise<RecallView[]> {
  const r = await tx.query(`SELECT ${COLS} FROM compliance.recall_case WHERE ($1::text IS NULL OR status = $1) ORDER BY opened_at DESC LIMIT 200`, [
    f.status ?? null,
  ]);
  return r.rows.map(view);
}
async function lockRecall(tx: Tx, id: string, version?: number): Promise<RecallView> {
  assertId(id, 'recall');
  const r = await tx.query(`SELECT ${COLS} FROM compliance.recall_case WHERE id = $1 FOR UPDATE`, [id]);
  if (!r.rows[0]) throw notFound('recall');
  const v = view(r.rows[0]);
  if (version !== undefined && v.version !== version) throw staleVersion(v.version);
  return v;
}
interface ScopeIn {
  skuId: string;
  batchId: string | null;
}
function parseScope(r: Reader, key: string): ScopeIn[] {
  const out: ScopeIn[] = [];
  (r.arr(key, 100, { required: true, min: 1 }) ?? []).forEach((raw, i) => {
    const s = new Reader(raw, ['skuId', 'batchId'], `${key}[${i}]`);
    const skuId = s.uuid('skuId', { required: true });
    const batchId = s.uuid('batchId', { nullable: true });
    r.errs.push(...s.errs);
    if (skuId) out.push({ skuId, batchId: batchId ?? null });
  });
  return out;
}
async function addScope(tx: Tx, recallId: string, list: ScopeIn[], userId?: string): Promise<number> {
  let n = 0;
  for (const s of list) {
    if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [s.skuId])).rows[0]) throw fieldError('scope', 'a product in the scope was not found');
    if (s.batchId) {
      const b = await tx.query<{ sku_id: string }>(`SELECT sku_id::text FROM inventory.batch WHERE id = $1`, [s.batchId]);
      if (!b.rows[0] || b.rows[0].sku_id !== s.skuId) throw fieldError('scope', 'a batch in the scope does not belong to its product');
    }
    const ins = await tx.query(
      `INSERT INTO compliance.recall_scope (tenant_id, id, recall_id, sku_id, batch_id, added_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
      [uuidv7(), recallId, s.skuId, s.batchId, userId ?? null],
    );
    if (ins.rows[0]) n++;
  }
  return n;
}
export async function openRecall(tx: Tx, body: unknown, userId?: string): Promise<RecallDetail> {
  const r = new Reader(body, ['title', 'source', 'noticeRef', 'reason', 'severity', 'scope']);
  const title = r.str('title', { min: 2, max: 200, required: true });
  const source = r.oneOf('source', ['MANUFACTURER', 'REGULATOR', 'INTERNAL'] as const, true);
  const noticeRef = r.str('noticeRef', { min: 1, max: 200, nullable: true });
  const reason = r.str('reason', { min: 3, max: 1000, required: true });
  const severity = r.oneOf('severity', ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const) ?? 'MEDIUM';
  const scope = parseScope(r, 'scope');
  r.done();
  const id = uuidv7();
  const no = await nextNo(tx, 'RECALL', 'RC');
  await tx.query(
    `INSERT INTO compliance.recall_case (tenant_id, id, case_no, title, source, notice_ref, reason, severity, opened_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, no, title, source, noticeRef ?? null, reason, severity, userId ?? null],
  );
  await addScope(tx, id, scope, userId);
  await action(tx, id, 'SCOPE', { note: `recall opened with ${scope.length} scope line(s)` });
  await audit(tx, 'compliance.recall.open', 'compliance.recall_case', id, { caseNo: no, severity });
  await emit(tx, 'compliance.recall_case', id, 'RecallOpened', { recallId: id, severity });
  return getRecall(tx, id, { showPersonal: false });
}
/** Amend the scope (add, or deactivate a line) with a note; every change is an action in the log. */
export async function amendScope(tx: Tx, id: string, body: unknown, version: number, userId?: string): Promise<RecallDetail> {
  const r = new Reader(body, ['add', 'removeScopeIds', 'note']);
  const add2 = r.has('add') ? parseScope(r, 'add') : [];
  const rem = (r.arr('removeScopeIds', 100) ?? []).filter((x): x is string => typeof x === 'string');
  const note = r.str('note', { min: 3, max: 500, required: true });
  r.done();
  const rc = await lockRecall(tx, id, version);
  if (rc.status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the recall is closed');
  const added = await addScope(tx, id, add2, userId);
  for (const sid of rem) {
    assertId(sid, 'scope line');
    await tx.query(`UPDATE compliance.recall_scope SET active = false WHERE id = $1 AND recall_id = $2`, [sid, id]);
  }
  await tx.query(`UPDATE compliance.recall_case SET version = version + 1 WHERE id = $1`, [id]);
  await action(tx, id, 'SCOPE', { note: `${note} (added ${added}, removed ${rem.length})` });
  await audit(tx, 'compliance.recall.scope', 'compliance.recall_case', id, { added, removed: rem.length });
  return getRecall(tx, id, { showPersonal: false });
}

export interface RecallBatch {
  batchId: string;
  skuId: string;
  sku: string;
  batchNo: string;
  status: string;
  onHand: string;
  soldNet: string;
  quarantined: boolean;
  customers: { customerId: string | null; name: string; qty: string }[];
}
export interface RecallMetrics {
  found: string;
  onHand: string;
  soldNet: string;
  quarantinedUnits: string;
  returned: string;
  unresolved: string;
  notified: number;
  customersAffected: number;
}
export interface RecallDetail extends RecallView {
  scope: { id: string; skuId: string; sku: string; batchId: string | null; batchNo: string | null }[];
  batches: RecallBatch[];
  metrics: RecallMetrics;
  actions: { kind: string; batchId: string | null; customerId: string | null; qty: string | null; channel: string | null; note: string | null; at: string }[];
}
const mask = (n: string | null): string => (n && n.trim() ? `${n.trim()[0]}${'*'.repeat(Math.min(n.trim().length - 1, 6))}` : 'Walk-in');

export async function getRecall(tx: Tx, id: string, o: { showPersonal: boolean }): Promise<RecallDetail> {
  const rc = await lockRecall(tx, id).then((v) => v);
  const scope = await tx.query(
    `SELECT sc.id::text, sc.sku_id::text, k.code, sc.batch_id::text, b.batch_no FROM compliance.recall_scope sc JOIN catalogue.sku k ON k.tenant_id = sc.tenant_id AND k.id = sc.sku_id
       LEFT JOIN inventory.batch b ON b.tenant_id = sc.tenant_id AND b.id = sc.batch_id WHERE sc.recall_id = $1 AND sc.active ORDER BY k.code, b.batch_no`,
    [id],
  );
  const bt = await tx.query(
    `SELECT DISTINCT b.id::text AS batch_id, b.sku_id::text, k.code, b.batch_no, b.status FROM inventory.batch b JOIN catalogue.sku k ON k.tenant_id = b.tenant_id AND k.id = b.sku_id
       JOIN compliance.recall_scope sc ON sc.tenant_id = b.tenant_id AND sc.sku_id = b.sku_id AND (sc.batch_id IS NULL OR sc.batch_id = b.id) WHERE sc.recall_id = $1 AND sc.active ORDER BY k.code, b.batch_no`,
    [id],
  );
  const batches: RecallBatch[] = [];
  let onHand = 0n,
    soldNet = 0n,
    quarUnits = 0n;
  const customers = new Set<string>();
  for (const b of bt.rows) {
    const oh = (await tx.query<{ q: string }>(`SELECT coalesce(sum(on_hand), 0)::text AS q FROM inventory.stock_balance WHERE batch_id = $1`, [b.batch_id]))
      .rows[0]!.q;
    const sales = await tx.query(
      `SELECT i.customer_id::text, i.customer_name, sum(l.qty_base)::text AS q FROM sales.invoice_line l JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id
        WHERE l.batch_id = $1 AND i.status <> 'CANCELLED' GROUP BY i.customer_id, i.customer_name ORDER BY i.customer_name`,
      [b.batch_id],
    );
    const back = await tx.query<{ q: string }>(`SELECT coalesce(sum(qty_base), 0)::text AS q FROM sales.sales_return_line WHERE batch_id = $1`, [b.batch_id]);
    const sold = sub(
      sales.rows.reduce((a, x) => add(a, dec(x.q)), 0n),
      dec(back.rows[0]!.q),
    );
    const quarantined = b.status === 'QUARANTINED';
    onHand = add(onHand, dec(oh));
    soldNet = add(soldNet, sold);
    if (quarantined) quarUnits = add(quarUnits, dec(oh));
    for (const s of sales.rows) customers.add(s.customer_id ?? `walkin:${s.customer_name ?? ''}`);
    batches.push({
      batchId: b.batch_id,
      skuId: b.sku_id,
      sku: b.code,
      batchNo: b.batch_no,
      status: b.status,
      onHand: oh,
      soldNet: toFixed(sold, 3),
      quarantined,
      customers: sales.rows.map((s) => ({
        customerId: o.showPersonal ? (s.customer_id ?? null) : null,
        name: o.showPersonal ? (s.customer_name ?? 'Walk-in') : mask(s.customer_name),
        qty: s.q,
      })),
    });
  }
  const acts = await tx.query(
    `SELECT kind, batch_id::text, customer_id::text, qty::text, channel, note, at FROM compliance.recall_action WHERE recall_id = $1 ORDER BY at, id`,
    [id],
  );
  const returned = acts.rows.filter((a) => a.kind === 'RETURN').reduce((a, x) => add(a, dec(x.qty ?? '0')), 0n);
  const unresolved = soldNet > returned ? sub(soldNet, returned) : 0n;
  return {
    ...rc,
    scope: scope.rows.map((s) => ({ id: s.id, skuId: s.sku_id, sku: s.code, batchId: s.batch_id ?? null, batchNo: s.batch_no ?? null })),
    batches,
    metrics: {
      found: toFixed(add(onHand, soldNet), 3),
      onHand: toFixed(onHand, 3),
      soldNet: toFixed(soldNet, 3),
      quarantinedUnits: toFixed(quarUnits, 3),
      returned: toFixed(returned, 3),
      unresolved: toFixed(unresolved, 3),
      notified: acts.rows.filter((a) => a.kind === 'NOTIFY').length,
      customersAffected: customers.size,
    },
    actions: acts.rows.map((a) => ({
      kind: a.kind,
      batchId: a.batch_id ?? null,
      customerId: o.showPersonal ? (a.customer_id ?? null) : null,
      qty: a.qty ?? null,
      channel: a.channel ?? null,
      note: a.note ?? null,
      at: (a.at as Date).toISOString(),
    })),
  };
}
/** Quarantine every batch in scope that is still on sale (M05 blocks it; a case is opened for each). */
export async function quarantineRecall(tx: Tx, id: string, userId?: string): Promise<{ quarantined: number; detail: RecallDetail }> {
  const rc = await lockRecall(tx, id);
  if (rc.status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the recall is closed');
  const d = await getRecall(tx, id, { showPersonal: false });
  let n = 0;
  for (const b of d.batches) {
    if (b.status !== 'ACTIVE') continue;
    await openQuarantine(
      tx,
      { batchId: b.batchId, reasonCode: 'RECALL', reason: `recall ${rc.caseNo}: ${rc.reason}`.slice(0, 500) },
      { sourceType: 'compliance.recall_case', sourceId: id },
      userId,
    );
    await action(tx, id, 'QUARANTINE', { batchId: b.batchId, qty: b.onHand, note: `batch ${b.batchNo} quarantined` });
    n++;
  }
  if (rc.status === 'OPEN') await tx.query(`UPDATE compliance.recall_case SET status = 'IN_PROGRESS', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'compliance.recall.quarantine', 'compliance.recall_case', id, { batches: n });
  return { quarantined: n, detail: await getRecall(tx, id, { showPersonal: false }) };
}
/** Log that customers were told (the approved template and the channel are named; sending is done by the communications module). One action per customer id given, or one general entry. */
export async function logNotification(tx: Tx, id: string, body: unknown): Promise<RecallDetail> {
  const r = new Reader(body, ['customerIds', 'channel', 'template', 'note']);
  const ids = (r.arr('customerIds', 500) ?? []).filter((x): x is string => typeof x === 'string');
  const channel = r.str('channel', { min: 2, max: 40, required: true });
  const template = r.str('template', { min: 2, max: 120, required: true });
  const note = r.str('note', { min: 1, max: 500, nullable: true });
  r.done();
  const rc = await lockRecall(tx, id);
  if (rc.status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the recall is closed');
  for (const c of ids) assertId(c, 'customer');
  const text = `template ${template}${note ? `: ${note}` : ''}`;
  if (!ids.length) await action(tx, id, 'NOTIFY', { channel, note: text });
  for (const c of ids) await action(tx, id, 'NOTIFY', { customerId: c, channel, note: text });
  if (rc.status === 'OPEN') await tx.query(`UPDATE compliance.recall_case SET status = 'IN_PROGRESS', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'compliance.recall.notify', 'compliance.recall_case', id, { customers: ids.length, channel });
  return getRecall(tx, id, { showPersonal: false });
}
/** Units coming back (from a customer or from the shelf) or a claim on the supplier. */
export async function recordReturn(tx: Tx, id: string, body: unknown): Promise<RecallDetail> {
  const r = new Reader(body, ['kind', 'batchId', 'customerId', 'qty', 'note']);
  const kind = r.oneOf('kind', ['RETURN', 'CLAIM', 'NOTE'] as const, true);
  const batchId = r.uuid('batchId', { nullable: true });
  const customerId = r.uuid('customerId', { nullable: true });
  const qty = r.decimal('qty', { dp: 6, positive: true, nullable: true });
  const note = r.str('note', { min: 2, max: 1000, nullable: true });
  if (kind === 'RETURN' && !qty) r.fail('qty', 'is required for a return');
  r.done();
  const rc = await lockRecall(tx, id);
  if (rc.status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the recall is closed');
  await action(tx, id, kind!, { batchId: batchId ?? null, customerId: customerId ?? null, qty: qty ?? null, note: note ?? null });
  return getRecall(tx, id, { showPersonal: false });
}
export async function closeRecall(tx: Tx, id: string, body: unknown, version: number): Promise<RecallDetail> {
  const r = new Reader(body, ['note', 'acceptUnresolved']);
  const note = r.str('note', { min: 3, max: 1000, required: true });
  const accept = r.bool('acceptUnresolved') ?? false;
  r.done();
  const rc = await lockRecall(tx, id, version);
  if (rc.status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the recall is already closed');
  const d = await getRecall(tx, id, { showPersonal: false });
  if (dec(d.metrics.unresolved) > 0n && !accept)
    throw new DomainError('RECALL_UNRESOLVED', `${d.metrics.unresolved} unit(s) are not yet returned; return them, or close with acceptUnresolved and a note`, {
      unresolved: d.metrics.unresolved,
    });
  await tx.query(
    `UPDATE compliance.recall_case SET status = 'CLOSED', closed_by = $2, closed_at = now(), close_note = $3, unresolved_accepted = $4, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, note, dec(d.metrics.unresolved) > 0n],
  );
  await action(tx, id, 'CLOSE', { note });
  await audit(tx, 'compliance.recall.close', 'compliance.recall_case', id, { unresolved: d.metrics.unresolved });
  await emit(tx, 'compliance.recall_case', id, 'RecallClosed', { recallId: id });
  return getRecall(tx, id, { showPersonal: false });
}
