// Approval policy (UC-383) and the risk register with investigation cases (UC-385, UC-389). Persists in schema `ai` only.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { POLICY_ACTION_NAMES } from '../domain/actions.ts';
import { emitAi } from './events.ts';

const fail = (code: string, message: string, details?: Record<string, unknown>): DomainError => new DomainError(code, message, details);
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};

// ---- UC-383 approval policy -----------------------------------------------------------------------------------------------------------------------------
export const POLICY_ACTIONS: readonly string[] = POLICY_ACTION_NAMES;
export interface ApprovalPolicy {
  action: string;
  /** The person who approves must not be the one the recommendation was asked by. */
  requireDistinctActor: boolean;
  /** Minutes an approval stays valid, 1 to 15. */
  ttlMinutes: number;
  /** Above this size (units, or percent for a price action) the approver must hold ai.governance.manage (the owner); null = no extra rule. The name keeps its first meaning (a quantity). */
  ownerAboveQty: number | null;
  /** UC-383: a second person must also approve (always). A T3 action needs two people whatever the policy says. */
  requireSecondApprover: boolean;
  /** UC-383: a second person must also approve above this size; null = no such limit. */
  secondApproverAbove: number | null;
  version: number;
  /** True when no row exists yet and the defaults apply. */
  isDefault: boolean;
}
const DEFAULT_POLICY = (action: string): ApprovalPolicy => ({
  action,
  requireDistinctActor: false,
  ttlMinutes: 10,
  ownerAboveQty: null,
  requireSecondApprover: false,
  secondApproverAbove: null,
  version: 1,
  isDefault: true,
});

export async function getPolicy(tx: Tx, action: string): Promise<ApprovalPolicy> {
  const r = await tx.query<{
    require_distinct_actor: boolean;
    ttl_minutes: number;
    owner_above_qty: string | null;
    require_second_approver: boolean;
    second_approver_above: string | null;
    version: number;
  }>(
    `SELECT require_distinct_actor, ttl_minutes, owner_above_qty::text, require_second_approver, second_approver_above::text, version FROM ai.approval_policy WHERE action = $1`,
    [action],
  );
  const x = r.rows[0];
  return x
    ? {
        action,
        requireDistinctActor: x.require_distinct_actor,
        ttlMinutes: x.ttl_minutes,
        ownerAboveQty: x.owner_above_qty === null ? null : Number(x.owner_above_qty),
        requireSecondApprover: x.require_second_approver,
        secondApproverAbove: x.second_approver_above === null ? null : Number(x.second_approver_above),
        version: x.version,
        isDefault: false,
      }
    : DEFAULT_POLICY(action);
}
export async function listPolicies(tx: Tx): Promise<ApprovalPolicy[]> {
  return Promise.all(POLICY_ACTIONS.map((a) => getPolicy(tx, a)));
}
/**
 * A policy can only make approval STRICTER. There is no field that switches approval off, the life of an approval cannot exceed 15 minutes (also a database CHECK), and the
 * policy is versioned so two owners cannot overwrite each other.
 */
export async function savePolicy(tx: Tx, action: string, body: Record<string, unknown>, expectedVersion: number): Promise<ApprovalPolicy> {
  if (!POLICY_ACTIONS.includes(action)) throw fail('NOT_FOUND', 'policy not found');
  const allowed = ['requireDistinctActor', 'ttlMinutes', 'ownerAboveQty', 'requireSecondApprover', 'secondApproverAbove'];
  for (const k of Object.keys(body))
    if (!allowed.includes(k)) throw fail('VALIDATION_FAILED', `${k}: is not a known field (approval itself cannot be switched off)`);
  const cur = await getPolicy(tx, action);
  if (cur.version !== expectedVersion) throw fail('VERSION_CONFLICT', 'the policy was changed by someone else; reload and try again');
  const distinct = body.requireDistinctActor === undefined ? cur.requireDistinctActor : body.requireDistinctActor;
  const ttl = body.ttlMinutes === undefined ? cur.ttlMinutes : body.ttlMinutes;
  const above = body.ownerAboveQty === undefined ? cur.ownerAboveQty : body.ownerAboveQty;
  const second = body.requireSecondApprover === undefined ? cur.requireSecondApprover : body.requireSecondApprover;
  const secondAbove = body.secondApproverAbove === undefined ? cur.secondApproverAbove : body.secondApproverAbove;
  if (typeof second !== 'boolean') throw fail('VALIDATION_FAILED', 'requireSecondApprover: must be true or false');
  if (secondAbove !== null && (typeof secondAbove !== 'number' || !Number.isFinite(secondAbove) || secondAbove <= 0 || secondAbove > 1_000_000_000))
    throw fail('VALIDATION_FAILED', 'secondApproverAbove: a number above 0, or null');
  if (typeof distinct !== 'boolean') throw fail('VALIDATION_FAILED', 'requireDistinctActor: must be true or false');
  if (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > 15) throw fail('VALIDATION_FAILED', 'ttlMinutes: a whole number from 1 to 15');
  if (above !== null && (typeof above !== 'number' || !Number.isFinite(above) || above <= 0 || above > 1_000_000_000))
    throw fail('VALIDATION_FAILED', 'ownerAboveQty: a number above 0, or null');
  await tx.query(
    `INSERT INTO ai.approval_policy (tenant_id, action, require_distinct_actor, ttl_minutes, owner_above_qty, require_second_approver, second_approver_above, version, updated_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $6, $7, 2, $5)
     ON CONFLICT (tenant_id, action) DO UPDATE SET require_distinct_actor = $2, ttl_minutes = $3, owner_above_qty = $4, require_second_approver = $6, second_approver_above = $7,
       version = ai.approval_policy.version + 1, updated_by = $5, updated_at = now()`,
    [action, distinct, ttl, above, actor(tx), second, secondAbove],
  );
  await writeAudit(tx, {
    action: 'ai.policy.update',
    targetType: 'ai.approval_policy',
    detail: { action, requireDistinctActor: distinct, ttlMinutes: ttl, ownerAboveQty: above, requireSecondApprover: second, secondApproverAbove: secondAbove },
  });
  return getPolicy(tx, action);
}

// ---- UC-385 risk register, UC-389 investigation workspace ---------------------------------------------------------------------------------------------------
export const RISK_KINDS = [
  'STOCKOUT',
  'EXPIRY',
  'CASH_FLOW',
  'COLLECTION',
  'CHURN',
  'PRICE_ANOMALY',
  'SEASONAL_ANOMALY',
  'DATA_QUALITY',
  'DRIFT',
  'CASE_OVERDUE',
  'COMPLIANCE',
  'SECURITY',
  'TRANSACTION',
  'CREDIT_EXTENSION',
] as const;
/**
 * A finding can carry names and money (a collection case names the customer and the amount), so it is only shown to people who may see what it is made of. The permission comes from the
 * KIND, not from whoever ran the scan, so a scheduled run and a manager's scan give the same visibility.
 */
export const KIND_PERMISSION: Readonly<Record<string, string | null>> = {
  STOCKOUT: 'inventory.view',
  EXPIRY: 'inventory.view',
  SEASONAL_ANOMALY: 'inventory.view',
  DRIFT: 'inventory.view',
  DATA_QUALITY: 'inventory.view',
  PRICE_ANOMALY: 'purchase.view',
  COLLECTION: 'reports.receivables',
  CHURN: 'customer.view',
  CASH_FLOW: 'reports.financial',
  CASE_OVERDUE: null,
  COMPLIANCE: 'compliance.registers.view',
  SECURITY: 'identity.security.manage',
  // what staff did (discounts, refunds, adjustments, hours) is for the owner and the accountant; credit given names customers and amounts
  TRANSACTION: 'reports.financial',
  CREDIT_EXTENSION: 'reports.receivables',
};
/** Who is asking: the branches they work in (empty = all) and the permissions they hold (undefined = internal call, no filter). A plain list of branch ids is accepted as the scope. */
export interface Viewer {
  scope?: readonly string[] | undefined;
  perms?: readonly string[] | undefined;
}
export const asViewer = (v?: readonly string[] | Viewer): Viewer => (Array.isArray(v) ? { scope: v as readonly string[] } : ((v as Viewer | undefined) ?? {}));
const mayView = (v: Viewer, needs: string | null | undefined): boolean => !v.perms || !needs || v.perms.includes(needs);
export type RiskStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'DISMISSED';
export interface RiskSignal {
  id: string;
  kind: string;
  severity: string;
  subjectRef: string;
  branchId: string | null;
  title: string;
  detail: Record<string, unknown>;
  status: RiskStatus;
  assignee: string | null;
  dueDate: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}
export interface RiskNote {
  id: string;
  actorId: string;
  note: string;
  createdAt: string;
}
const COLS = `id, kind, severity, subject_ref, branch_id, title, detail, status, assignee, to_char(due_date,'YYYY-MM-DD') AS due_date, resolution_note, needs_permission, created_at, updated_at, version`;
const view = (x: Record<string, any>): RiskSignal => ({
  id: x.id,
  kind: x.kind,
  severity: x.severity,
  subjectRef: x.subject_ref,
  branchId: x.branch_id,
  title: x.title,
  detail: x.detail,
  status: x.status,
  assignee: x.assignee,
  dueDate: x.due_date,
  resolutionNote: x.resolution_note,
  createdAt: new Date(x.created_at).toISOString(),
  updatedAt: new Date(x.updated_at).toISOString(),
  version: x.version,
});
const inScope = (scope: readonly string[] | undefined, branchId: string | null): boolean =>
  !scope || scope.length === 0 || branchId === null || scope.includes(branchId);

export interface RaiseInput {
  kind: string;
  severity: string;
  subjectRef: string;
  branchId: string | null;
  title: string;
  detail: Record<string, unknown>;
  dedupeKey: string;
}
/**
 * Puts findings into the register. A finding that is already OPEN or ACKNOWLEDGED under the same key is not added again (its severity and text are refreshed), so a daily scan never piles up
 * copies. A finding that was resolved or dismissed and comes back is raised again as a new signal.
 */
export async function raiseRisks(tx: Tx, items: readonly RaiseInput[]): Promise<{ created: number; refreshed: number }> {
  let created = 0;
  let refreshed = 0;
  for (const i of items) {
    if (!(RISK_KINDS as readonly string[]).includes(i.kind)) throw fail('VALIDATION_FAILED', `kind: ${i.kind} is not a known risk kind`);
    const upd = await tx.query(
      `UPDATE ai.risk_signal SET severity = $2, title = $3, detail = $4::jsonb, updated_at = now(), version = version + 1
        WHERE dedupe_key = $1 AND status IN ('OPEN','ACKNOWLEDGED') RETURNING id`,
      [i.dedupeKey, i.severity, i.title.slice(0, 200), JSON.stringify(i.detail)],
    );
    if (upd.rows[0]) {
      refreshed++;
      continue;
    }
    const sid = uuidv7();
    await tx.query(
      `INSERT INTO ai.risk_signal (tenant_id, id, kind, severity, subject_ref, branch_id, title, detail, dedupe_key, needs_permission)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
      [sid, i.kind, i.severity, i.subjectRef, i.branchId, i.title.slice(0, 200), JSON.stringify(i.detail), i.dedupeKey, KIND_PERMISSION[i.kind] ?? null],
    );
    created++;
    await emitAi(tx, 'risk_signal', sid, 'RiskSignalRaised', { signalId: sid, kind: i.kind, severity: i.severity, branchId: i.branchId });
    if (i.kind === 'DRIFT') await emitAi(tx, 'risk_signal', sid, 'DriftDetected', { signalId: sid, skuId: i.subjectRef, branchId: i.branchId });
  }
  if (created + refreshed > 0) await writeAudit(tx, { action: 'ai.risk.scan', targetType: 'ai.risk_signal', detail: { created, refreshed } });
  return { created, refreshed };
}
export async function listRisks(
  tx: Tx,
  f: { status?: string | undefined; kind?: string | undefined; severity?: string | undefined; limit?: number | undefined },
  who?: readonly string[] | Viewer,
): Promise<RiskSignal[]> {
  const v = asViewer(who);
  const r = await tx.query(
    `SELECT ${COLS} FROM ai.risk_signal WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR kind = $2) AND ($3::text IS NULL OR severity = $3)
        AND ($4::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($4::uuid[]))
        AND ($6::text[] IS NULL OR needs_permission IS NULL OR needs_permission = ANY($6::text[]))
      ORDER BY CASE severity WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END, created_at DESC LIMIT $5`,
    [
      f.status ?? null,
      f.kind ?? null,
      f.severity ?? null,
      v.scope && v.scope.length ? v.scope : null,
      Math.min(Math.max(f.limit ?? 100, 1), 500),
      v.perms ? [...v.perms] : null,
    ],
  );
  return r.rows.map(view);
}
async function load(tx: Tx, rid: string, who: readonly string[] | Viewer | undefined, lock = false): Promise<RiskSignal> {
  const v = asViewer(who);
  if (!UUID_RE.test(rid)) throw fail('NOT_FOUND', 'risk signal not found');
  const r = await tx.query(`SELECT ${COLS} FROM ai.risk_signal WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [rid]);
  const x = r.rows[0];
  if (!x || !inScope(v.scope, x.branch_id) || !mayView(v, x.needs_permission)) throw fail('NOT_FOUND', 'risk signal not found');
  return view(x);
}
export async function getRisk(tx: Tx, rid: string, scope?: readonly string[] | Viewer): Promise<RiskSignal & { notes: RiskNote[] }> {
  const s = await load(tx, rid, scope);
  const n = await tx.query<{ id: string; actor_id: string; note: string; created_at: string }>(
    `SELECT id, actor_id, note, created_at FROM ai.risk_note WHERE signal_id = $1 ORDER BY created_at, id`,
    [rid],
  );
  return { ...s, notes: n.rows.map((x) => ({ id: x.id, actorId: x.actor_id, note: x.note, createdAt: new Date(x.created_at).toISOString() })) };
}
/** The investigation timeline (UC-389): append-only notes by named people. */
export async function addRiskNote(tx: Tx, rid: string, note: unknown, scope?: readonly string[] | Viewer): Promise<RiskNote> {
  if (typeof note !== 'string' || note.trim().length < 1 || note.length > 1000) throw fail('VALIDATION_FAILED', 'note: 1 to 1000 characters');
  const s = await load(tx, rid, scope, true);
  if (s.status === 'RESOLVED' || s.status === 'DISMISSED') throw fail('INVALID_TRANSITION', `the case is ${s.status}; no more notes`);
  const id = uuidv7();
  await tx.query(`INSERT INTO ai.risk_note (tenant_id, id, signal_id, actor_id, note) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    id,
    rid,
    actor(tx),
    note.trim(),
  ]);
  await writeAudit(tx, { action: 'ai.risk.note', targetType: 'ai.risk_signal', targetId: rid });
  return { id, actorId: actor(tx), note: note.trim(), createdAt: new Date().toISOString() };
}
const NEXT: Record<RiskStatus, RiskStatus[]> = {
  OPEN: ['ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'],
  ACKNOWLEDGED: ['RESOLVED', 'DISMISSED'],
  RESOLVED: [],
  DISMISSED: [],
};
/** Acknowledge (takes ownership), resolve or dismiss. Closing needs a written reason; a closed case stays closed (a returning problem becomes a new signal). */
export async function setRiskStatus(tx: Tx, rid: string, body: { status?: unknown; note?: unknown }, scope?: readonly string[] | Viewer): Promise<RiskSignal> {
  const to = body.status;
  if (typeof to !== 'string' || !['ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'].includes(to))
    throw fail('VALIDATION_FAILED', 'status: ACKNOWLEDGED, RESOLVED or DISMISSED');
  const closing = to === 'RESOLVED' || to === 'DISMISSED';
  if (closing && (typeof body.note !== 'string' || body.note.trim().length < 3 || body.note.length > 500))
    throw fail('VALIDATION_FAILED', 'note: a reason of 3 to 500 characters is required to close a case');
  const s = await load(tx, rid, scope, true);
  if (!NEXT[s.status].includes(to as RiskStatus)) throw fail('INVALID_TRANSITION', `the case is ${s.status}; it cannot become ${to}`);
  await tx.query(
    `UPDATE ai.risk_signal SET status = $2, assignee = CASE WHEN $2 = 'ACKNOWLEDGED' THEN $3::uuid ELSE assignee END, resolution_note = $4, closed_by = CASE WHEN $5::boolean THEN $3::uuid ELSE closed_by END, updated_at = now(), version = version + 1 WHERE id = $1`,
    [rid, to, actor(tx), closing ? (body.note as string).trim() : null, closing],
  );
  await writeAudit(tx, {
    action: 'ai.risk.' + to.toLowerCase(),
    targetType: 'ai.risk_signal',
    targetId: rid,
    detail: closing ? { note: (body.note as string).trim() } : {},
  });
  return load(tx, rid, scope);
}
export async function riskSummary(tx: Tx, who?: readonly string[] | Viewer): Promise<{ open: Record<string, number>; total: number }> {
  const v = asViewer(who);
  const r = await tx.query<{ severity: string; n: string }>(
    `SELECT severity, count(*)::text AS n FROM ai.risk_signal WHERE status IN ('OPEN','ACKNOWLEDGED') AND ($1::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($1::uuid[])) AND ($2::text[] IS NULL OR needs_permission IS NULL OR needs_permission = ANY($2::text[])) GROUP BY 1`,
    [v.scope && v.scope.length ? v.scope : null, v.perms ? [...v.perms] : null],
  );
  const open: Record<string, number> = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const x of r.rows) open[x.severity] = Number(x.n);
  return { open, total: open.HIGH! + open.MEDIUM! + open.LOW! };
}

/**
 * Reopens a closed case (UC-389). A closed case is a decision someone took, so putting it back needs a DIFFERENT person than the one who closed it, with a written reason; the earlier reason is
 * kept in the timeline. If the same problem was raised again in the meantime (a new open case under the same key), reopening is refused: work that one.
 */
export async function reopenRisk(tx: Tx, rid: string, body: { note?: unknown }, scope?: readonly string[] | Viewer): Promise<RiskSignal> {
  if (typeof body.note !== 'string' || body.note.trim().length < 3 || body.note.length > 500)
    throw fail('VALIDATION_FAILED', 'note: a reason of 3 to 500 characters is required to reopen a case');
  const s = await load(tx, rid, scope, true);
  if (s.status !== 'RESOLVED' && s.status !== 'DISMISSED') throw fail('INVALID_TRANSITION', `the case is ${s.status}; only a closed case can be reopened`);
  const c = await tx.query<{ closed_by: string | null; dedupe_key: string }>(`SELECT closed_by, dedupe_key FROM ai.risk_signal WHERE id = $1`, [rid]);
  if (c.rows[0]!.closed_by === actor(tx)) throw fail('APPROVAL_SAME_PERSON', 'the person who closed the case cannot reopen it; ask someone else to');
  const twin = await tx.query(`SELECT id FROM ai.risk_signal WHERE dedupe_key = $1 AND status IN ('OPEN','ACKNOWLEDGED') AND id <> $2`, [
    c.rows[0]!.dedupe_key,
    rid,
  ]);
  if (twin.rows[0]) throw fail('ALREADY_OPEN', 'the same problem was raised again and is open: work that case', { openCaseId: twin.rows[0].id });
  await tx.query(`INSERT INTO ai.risk_note (tenant_id, id, signal_id, actor_id, note) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    uuidv7(),
    rid,
    actor(tx),
    `Reopened: ${body.note.trim()} (it was ${s.status.toLowerCase()}: ${s.resolutionNote ?? 'no reason recorded'})`.slice(0, 1000),
  ]);
  await tx.query(
    `UPDATE ai.risk_signal SET status = 'OPEN', resolution_note = NULL, closed_by = NULL, assignee = NULL, reopened_count = reopened_count + 1, updated_at = now(), version = version + 1 WHERE id = $1`,
    [rid],
  );
  await writeAudit(tx, { action: 'ai.risk.reopen', targetType: 'ai.risk_signal', targetId: rid, detail: { note: body.note.trim(), previous: s.status } });
  return load(tx, rid, scope);
}
