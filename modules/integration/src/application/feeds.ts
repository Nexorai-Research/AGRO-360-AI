// Inbound catalogue feeds (UC-412, UC-419), operator-assisted tasks (UC-417, UC-418) and the import wizard (UC-277).
// Feeds are staged and compared, never applied by themselves; what is applied, and how, is the API layer's port (M04). A task is a checklist a person works through for a portal that has no API.
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { diffLine, matchLine, parseFeed, touchesRegulated } from '../domain/feed.ts';
import type { FeedLine, KnownProduct } from '../domain/feed.ts';
import { assertId, bad, iso, isoDate, notFound, obj, optText, text } from './common.ts';

export interface CataloguePort {
  products(tx: Tx): Promise<KnownProduct[]>;
  current(tx: Tx, skuId: string): Promise<{ mrp: string | null; hsn: string | null }>;
}
export interface FeedApplier {
  /** Applies what is safe to apply by itself and returns the fields it left for a person (regulated attributes, tax, a new product). */
  apply(
    tx: Tx,
    item: {
      id: string;
      skuId: string | null;
      kind: 'PRODUCT' | 'PRICE';
      diff: Record<string, { from: unknown; to: unknown }>;
      payload: FeedLine & { price?: string };
    },
  ): Promise<{ applied: string[]; manual: string[] }>;
}

export interface BatchView {
  id: string;
  source: string;
  kind: string;
  status: string;
  itemCount: number;
  createdAt: string | null;
}
export async function stageFeed(
  tx: Tx,
  port: CataloguePort,
  body: unknown,
): Promise<{ batch: BatchView; byMatch: Record<string, number>; regulated: number; unchanged: number; errors: { index: number; message: string }[] }> {
  const b = obj(body);
  const source = text(b.source, 'source', 2, 120);
  const kind = b.kind === 'PRICE' ? 'PRICE' : b.kind === undefined || b.kind === 'PRODUCT' ? 'PRODUCT' : null;
  if (!kind) throw bad('kind', 'must be PRODUCT or PRICE');
  const { lines, errors } = parseFeed(b.lines);
  if (lines.length === 0) throw bad('lines', errors[0]?.message ?? 'send at least one product');
  const products = await port.products(tx);
  const batchId = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
  await tx.query(
    `INSERT INTO integration.feed_batch (tenant_id, id, source, kind, item_count, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
    [batchId, source, kind, lines.length, tx.ctx.actorId],
  );
  const byMatch: Record<string, number> = {};
  let regulated = 0;
  let unchanged = 0;
  for (const l of lines) {
    const m = matchLine(l, products);
    byMatch[m.kind] = (byMatch[m.kind] ?? 0) + 1;
    const p = m.skuId ? products.find((x) => x.id === m.skuId)! : null;
    const diff = p ? diffLine(l, p, await port.current(tx, p.id)) : {};
    const reg = touchesRegulated(diff);
    const nothing = !!p && Object.keys(diff).length === 0;
    if (reg) regulated++;
    if (nothing) unchanged++;
    // an AMBIGUOUS line cannot be approved as it is: a person picks the product first (it stays PENDING with no sku)
    await tx.query(
      `INSERT INTO integration.feed_item (tenant_id, id, batch_id, external_ref, payload, match_kind, sku_id, diff, regulated, status, note)
       VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3::jsonb, $4, $5, $6::jsonb, $7, $8, $9)`,
      [
        batchId,
        l.externalRef,
        JSON.stringify(l),
        m.kind,
        m.skuId,
        JSON.stringify(diff),
        reg,
        nothing ? 'REJECTED' : 'PENDING',
        nothing ? 'nothing to change' : null,
      ],
    );
  }
  await writeAudit(tx, { action: 'integration.feed.stage', targetType: 'feed_batch', targetId: batchId, detail: { source, kind, lines: lines.length } });
  return { batch: (await listBatches(tx)).find((x) => x.id === batchId)!, byMatch, regulated, unchanged, errors };
}
export async function listBatches(tx: Tx): Promise<BatchView[]> {
  return (await tx.query(`SELECT id, source, kind, status, item_count, created_at FROM integration.feed_batch ORDER BY created_at DESC LIMIT 100`)).rows.map(
    (r) => ({ id: r.id, source: r.source, kind: r.kind, status: r.status, itemCount: r.item_count, createdAt: iso(r.created_at) }),
  );
}
export interface FeedItemView {
  id: string;
  batchId: string;
  externalRef: string;
  matchKind: string;
  skuId: string | null;
  diff: Record<string, { from: unknown; to: unknown }>;
  regulated: boolean;
  status: string;
  note: string | null;
  result: unknown;
  payload: unknown;
}
export async function listFeedItems(tx: Tx, batchId: string, status?: string): Promise<FeedItemView[]> {
  assertId(batchId, 'batch');
  return (
    await tx.query(
      `SELECT id, batch_id, external_ref, match_kind, sku_id, diff, regulated, status, note, result, payload FROM integration.feed_item WHERE batch_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY external_ref LIMIT 1000`,
      [batchId, status ?? null],
    )
  ).rows.map((r) => ({
    id: r.id,
    batchId: r.batch_id,
    externalRef: r.external_ref,
    matchKind: r.match_kind,
    skuId: r.sku_id,
    diff: r.diff,
    regulated: r.regulated,
    status: r.status,
    note: r.note,
    result: r.result,
    payload: r.payload,
  }));
}
/** Approve or reject one proposed change. A change that touches a regulated attribute also needs `product.regulated`. Approval applies what is safe and records what is left for a person. */
export async function decideFeedItem(tx: Tx, id: string, approve: boolean, body: unknown, perms: readonly string[], applier: FeedApplier) {
  assertId(id, 'feed item');
  const note = optText(obj(body).note, 'note', 300);
  const r = (
    await tx.query<{
      batch_id: string;
      external_ref: string;
      payload: FeedLine & { price?: string };
      match_kind: string;
      sku_id: string | null;
      diff: Record<string, { from: unknown; to: unknown }>;
      regulated: boolean;
      status: string;
    }>(
      `SELECT i.batch_id, i.external_ref, i.payload, i.match_kind, i.sku_id, i.diff, i.regulated, i.status FROM integration.feed_item i WHERE i.id = $1 FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!r) throw notFound('feed item');
  if (r.status !== 'PENDING') throw new DomainError('INVALID_TRANSITION', `an item that is ${r.status.toLowerCase()} cannot be decided`);
  if (!approve) {
    if (!note) throw bad('note', 'say why it is rejected');
    await tx.query(`UPDATE integration.feed_item SET status = 'REJECTED', decided_by = $2, decided_at = now(), note = $3 WHERE id = $1`, [
      id,
      tx.ctx.actorId,
      note,
    ]);
    return { status: 'REJECTED' as const, applied: [] as string[], manual: [] as string[] };
  }
  if (r.match_kind === 'AMBIGUOUS') throw new DomainError('AMBIGUOUS_MATCH', 'two products match this line; reject it and import it by hand');
  if (r.regulated && !perms.includes('product.regulated'))
    throw new DomainError('FORBIDDEN', 'a change to a regulated attribute needs the product.regulated permission as well');
  const batch = (await tx.query<{ kind: 'PRODUCT' | 'PRICE' }>(`SELECT kind FROM integration.feed_batch WHERE id = $1`, [r.batch_id])).rows[0]!;
  const out = await applier.apply(tx, { id, skuId: r.sku_id, kind: batch.kind, diff: r.diff, payload: r.payload });
  await tx.query(`UPDATE integration.feed_item SET status = $2, decided_by = $3, decided_at = now(), note = $4, result = $5::jsonb WHERE id = $1`, [
    id,
    out.manual.length ? 'APPROVED' : 'APPLIED',
    tx.ctx.actorId,
    note,
    JSON.stringify(out),
  ]);
  await writeAudit(tx, { action: 'integration.feed.approve', targetType: 'feed_item', targetId: id, detail: { applied: out.applied, manual: out.manual } });
  return { status: out.manual.length ? ('APPROVED' as const) : ('APPLIED' as const), ...out };
}

// ---- operator-assisted tasks (UC-417, UC-418) -------------------------------------------------------------------------------------------------------------------
export interface TaskView {
  id: string;
  portal: string;
  title: string;
  payload: unknown;
  checklist: { text: string; done: boolean }[];
  status: string;
  dueOn: string | null;
  assignedTo: string | null;
  evidenceRef: string | null;
  createdAt: string | null;
  completedAt: string | null;
}
const TCOLS = `id, portal, title, payload, checklist, status, due_on::text, assigned_to, evidence_ref, created_at, completed_at`;
const tview = (r: Record<string, unknown>): TaskView => ({
  id: r.id as string,
  portal: r.portal as string,
  title: r.title as string,
  payload: r.payload,
  checklist: r.checklist as TaskView['checklist'],
  status: r.status as string,
  dueOn: (r.due_on as string | null) ?? null,
  assignedTo: (r.assigned_to as string | null) ?? null,
  evidenceRef: (r.evidence_ref as string | null) ?? null,
  createdAt: iso(r.created_at),
  completedAt: iso(r.completed_at),
});

export async function createTask(tx: Tx, body: unknown): Promise<TaskView> {
  const b = obj(body);
  const checklist = (Array.isArray(b.checklist) ? b.checklist : [])
    .slice(0, 30)
    .map((x, i) => ({ text: text(typeof x === 'string' ? x : obj(x).text, `checklist[${i}]`, 2, 200), done: false }));
  if (b.assignedTo !== undefined && b.assignedTo !== null) assertId(b.assignedTo, 'assignedTo');
  const r = await tx.query(
    `INSERT INTO integration.assisted_task (tenant_id, id, portal, title, payload, checklist, due_on, assigned_to, created_by) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3::jsonb, $4::jsonb, $5, $6, $7) RETURNING ${TCOLS}`,
    [
      text(b.portal, 'portal', 2, 80),
      text(b.title, 'title', 3, 150),
      JSON.stringify(obj(b.payload)),
      JSON.stringify(checklist),
      b.dueOn ? isoDate(b.dueOn, 'dueOn') : null,
      b.assignedTo ?? null,
      tx.ctx.actorId,
    ],
  );
  await writeAudit(tx, { action: 'integration.task.create', targetType: 'assisted_task', targetId: r.rows[0]!.id as string });
  return tview(r.rows[0]!);
}
export async function listTasks(tx: Tx, status?: string): Promise<TaskView[]> {
  if (status && !['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'].includes(status)) throw bad('status', 'is not a task status');
  return (
    await tx.query(
      `SELECT ${TCOLS} FROM integration.assisted_task WHERE ($1::text IS NULL OR status = $1) ORDER BY (status IN ('OPEN','IN_PROGRESS')) DESC, due_on NULLS LAST, created_at DESC LIMIT 200`,
      [status ?? null],
    )
  ).rows.map(tview);
}
/** Ticks checklist items. The first tick moves the task to IN_PROGRESS. */
export async function tickTask(tx: Tx, id: string, body: unknown): Promise<TaskView> {
  assertId(id, 'task');
  const cur = (
    await tx.query<{ checklist: { text: string; done: boolean }[]; status: string }>(
      `SELECT checklist, status FROM integration.assisted_task WHERE id = $1 FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!cur) throw notFound('task');
  if (!['OPEN', 'IN_PROGRESS'].includes(cur.status))
    throw new DomainError('INVALID_TRANSITION', `a task that is ${cur.status.toLowerCase()} cannot be changed`);
  const done = Array.isArray(obj(body).done) ? (obj(body).done as unknown[]).map(Number) : [];
  for (const i of done) if (!Number.isInteger(i) || i < 0 || i >= cur.checklist.length) throw bad('done', 'is not an item of the checklist');
  const next = cur.checklist.map((c, i) => (done.includes(i) ? { ...c, done: true } : c));
  const r = await tx.query(
    `UPDATE integration.assisted_task SET checklist = $2::jsonb, status = 'IN_PROGRESS', assigned_to = coalesce(assigned_to, $3) WHERE id = $1 RETURNING ${TCOLS}`,
    [id, JSON.stringify(next), tx.ctx.actorId],
  );
  return tview(r.rows[0]!);
}
/** Done needs the evidence (the acknowledgement number or file reference from the portal) and every checklist item ticked. */
export async function completeTask(tx: Tx, id: string, body: unknown): Promise<TaskView> {
  assertId(id, 'task');
  const cur = (
    await tx.query<{ checklist: { done: boolean }[]; status: string }>(`SELECT checklist, status FROM integration.assisted_task WHERE id = $1 FOR UPDATE`, [id])
  ).rows[0];
  if (!cur) throw notFound('task');
  if (!['OPEN', 'IN_PROGRESS'].includes(cur.status))
    throw new DomainError('INVALID_TRANSITION', `a task that is ${cur.status.toLowerCase()} cannot be completed`);
  if (cur.checklist.some((c) => !c.done)) throw new DomainError('CHECKLIST_INCOMPLETE', 'tick every item of the checklist first');
  const evidence = text(obj(body).evidenceRef, 'evidenceRef', 3, 200);
  const r = await tx.query(
    `UPDATE integration.assisted_task SET status = 'DONE', evidence_ref = $2, completed_by = $3, completed_at = now() WHERE id = $1 RETURNING ${TCOLS}`,
    [id, evidence, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.task.complete', targetType: 'assisted_task', targetId: id, detail: { evidenceRef: evidence } });
  return tview(r.rows[0]!);
}
export async function cancelTask(tx: Tx, id: string): Promise<TaskView> {
  assertId(id, 'task');
  const r = await tx.query(`UPDATE integration.assisted_task SET status = 'CANCELLED' WHERE id = $1 AND status IN ('OPEN','IN_PROGRESS') RETURNING ${TCOLS}`, [
    id,
  ]);
  if (!r.rows[0]) {
    if (!(await tx.query(`SELECT 1 FROM integration.assisted_task WHERE id = $1`, [id])).rowCount) throw notFound('task');
    throw new DomainError('INVALID_TRANSITION', 'only an open task can be cancelled');
  }
  return tview(r.rows[0]);
}

// ---- import wizard (UC-277, Doc 24) ----------------------------------------------------------------------------------------------------------------------------------
/** What the wizard can import: each entry delegates to the owning module's own validate/commit, so the wizard adds the order, the record and the checklist, not another importer. */
export interface ImportEntity {
  key: string;
  title: string;
  /** Entities that should be imported before this one (a customer's village, a product's category). */
  after: readonly string[];
  permission: string;
  validate(tx: Tx, body: unknown): Promise<{ jobRef: string; summary: Record<string, unknown>; errors: number }>;
  commit(tx: Tx, jobRef: string, body: unknown): Promise<Record<string, unknown>>;
}
export interface SessionView {
  id: string;
  entity: string;
  filename: string | null;
  status: string;
  jobRef: string | null;
  summary: Record<string, unknown>;
  createdAt: string | null;
  committedAt: string | null;
}
const SCOLS = `id, entity, filename, status, job_ref, summary, created_at, committed_at`;
const sview = (r: Record<string, unknown>): SessionView => ({
  id: r.id as string,
  entity: r.entity as string,
  filename: (r.filename as string | null) ?? null,
  status: r.status as string,
  jobRef: (r.job_ref as string | null) ?? null,
  summary: (r.summary as Record<string, unknown>) ?? {},
  createdAt: iso(r.created_at),
  committedAt: iso(r.committed_at),
});

export async function importPlan(tx: Tx, entities: readonly ImportEntity[], perms: readonly string[]) {
  const done = new Set(
    (await tx.query<{ entity: string }>(`SELECT DISTINCT entity FROM integration.import_session WHERE status = 'COMMITTED'`)).rows.map((r) => r.entity),
  );
  return entities.map((e) => ({
    key: e.key,
    title: e.title,
    allowed: perms.includes(e.permission),
    committed: done.has(e.key),
    waitingFor: e.after.filter((a) => !done.has(a)),
  }));
}
/** Step 1: validate only. Nothing is written to the owning module's data; the summary shows what would happen and which lines have errors. */
export async function validateImport(tx: Tx, entities: readonly ImportEntity[], perms: readonly string[], body: unknown): Promise<SessionView> {
  const b = obj(body);
  const e = entities.find((x) => x.key === b.entity);
  if (!e) throw bad('entity', `must be one of ${entities.map((x) => x.key).join(', ')}`);
  if (!perms.includes(e.permission)) throw new DomainError('FORBIDDEN', `importing ${e.title} needs ${e.permission}`);
  const v = await e.validate(tx, b.data);
  const r = await tx.query(
    `INSERT INTO integration.import_session (tenant_id, id, entity, filename, status, job_ref, summary, created_by) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6) RETURNING ${SCOLS}`,
    [e.key, optText(b.filename, 'filename', 200), 'VALIDATED', v.jobRef, JSON.stringify({ ...v.summary, errors: v.errors }), tx.ctx.actorId],
  );
  return sview(r.rows[0]!);
}
/** Step 2: commit what step 1 validated. Refused while the entity it depends on has not been imported (unless the person confirms), and a session commits once. */
export async function commitImport(tx: Tx, entities: readonly ImportEntity[], perms: readonly string[], id: string, body: unknown): Promise<SessionView> {
  assertId(id, 'import session');
  const s = (
    await tx.query<{ entity: string; status: string; job_ref: string }>(
      `SELECT entity, status, job_ref FROM integration.import_session WHERE id = $1 FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!s) throw notFound('import session');
  if (s.status !== 'VALIDATED') throw new DomainError('INVALID_TRANSITION', `a session that is ${s.status.toLowerCase()} cannot be committed`);
  const e = entities.find((x) => x.key === s.entity);
  if (!e) throw notFound('importer');
  if (!perms.includes(e.permission)) throw new DomainError('FORBIDDEN', `importing ${e.title} needs ${e.permission}`);
  const plan = (await importPlan(tx, entities, perms)).find((p) => p.key === e.key)!;
  if (plan.waitingFor.length > 0 && obj(body).confirmOrder !== true)
    throw new DomainError('IMPORT_ORDER', `import ${plan.waitingFor.join(', ')} first, or confirm that this is intended (confirmOrder)`, {
      waitingFor: plan.waitingFor,
    });
  const out = await e.commit(tx, s.job_ref, obj(body).data ?? {});
  const r = await tx.query(
    `UPDATE integration.import_session SET status = 'COMMITTED', summary = summary || $2::jsonb, committed_by = $3, committed_at = now() WHERE id = $1 RETURNING ${SCOLS}`,
    [id, JSON.stringify({ result: out }), tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.import.commit', targetType: 'import_session', targetId: id, detail: { entity: e.key } });
  return sview(r.rows[0]!);
}
export async function listImportSessions(tx: Tx): Promise<SessionView[]> {
  return (await tx.query(`SELECT ${SCOLS} FROM integration.import_session ORDER BY created_at DESC LIMIT 100`)).rows.map(sview);
}
export async function abandonImport(tx: Tx, id: string): Promise<SessionView> {
  assertId(id, 'import session');
  const r = await tx.query(`UPDATE integration.import_session SET status = 'ABANDONED' WHERE id = $1 AND status = 'VALIDATED' RETURNING ${SCOLS}`, [id]);
  if (!r.rows[0]) throw new DomainError('INVALID_TRANSITION', 'only a validated session can be abandoned');
  return sview(r.rows[0]);
}
