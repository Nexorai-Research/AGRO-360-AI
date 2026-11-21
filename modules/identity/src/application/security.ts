import { DomainError, UUID_RE, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { isObj, validationError } from '../domain/identity.ts';

// UC-404 security-event ingestion + rule-based anomaly detection, UC-403 incident workflow. Thresholds are PROPOSED defaults (ADR 0004), not approved policy.

export const EVENT_TYPES = [
  'LOGIN_SUCCESS',
  'LOGIN_FAILED',
  'ACCOUNT_LOCKED',
  'TOKEN_REUSE',
  'PASSWORD_RESET',
  'MFA_CHANGED',
  'PERMISSION_DENIED',
  'DEVICE_REVOKED',
] as const;
export const RULES = { loginFailedWindowMinutes: 15, loginFailedCount: 5, loginFailedDistinctIps: 3 } as const;

/** IPv4 -> a.b.*.* ; IPv6 -> first two groups ; anything else fully masked. Stored in full, displayed masked (UC-031). */
export function maskIp(ip: string | null): string | null {
  if (ip === null) return null;
  ip = ip.replace(/^::ffff:/i, ''); // an IPv4 address seen through a dual-stack socket
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.*.*`;
  if (ip.includes(':')) return `${ip.split(':').slice(0, 2).join(':')}::*`;
  return '***';
}

export interface SecurityEventView {
  id: string;
  type: string;
  userId: string | null;
  /** What a person sees for the user: a fixed "001-" and the first 8 characters of the id (the full id stays in userId for filters). */
  userRef: string | null;
  ip: string | null;
  /** The full address, for the API layer to look up a place from; it is removed before anything is sent to a browser. */
  ipFull: string | null;
  at: string;
}
export const userRefOf = (id: string | null): string | null => (id ? `001-${id.slice(0, 8)}` : null);

export interface SecurityEventInput {
  type: string;
  userId?: string | null;
  ip?: string | null;
  detail?: Record<string, unknown>;
}

/** Records an event and runs the anomaly rules. Returns the id of an incident opened by a rule, if any. */
export async function recordSecurityEvent(tx: Tx, input: SecurityEventInput): Promise<{ eventId: string; incidentId: string | null }> {
  if (!(EVENT_TYPES as readonly string[]).includes(input.type)) throw validationError([{ field: 'type', message: `must be one of ${EVENT_TYPES.join(', ')}` }]);
  if (input.userId != null && !UUID_RE.test(input.userId)) throw validationError([{ field: 'userId', message: 'must be a user id (uuid)' }]);
  const ip = input.ip ?? null;
  if (ip !== null && (typeof ip !== 'string' || ip.length > 64)) throw validationError([{ field: 'ip', message: 'invalid' }]);
  const id = uuidv7();
  await tx.query(`INSERT INTO identity.security_event (tenant_id, id, type, user_id, ip, detail) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::jsonb)`, [
    id,
    input.type,
    input.userId ?? null,
    ip,
    input.detail ? JSON.stringify(input.detail) : null,
  ]);
  let incidentId: string | null = null;
  if (input.userId) {
    if (input.type === 'TOKEN_REUSE')
      incidentId = await openRuleIncident(tx, 'token_reuse', input.userId, 'HIGH', 'Refresh token reuse detected for a user session');
    if (input.type === 'LOGIN_FAILED') {
      const w = await tx.query<{ n: string; ips: string }>(
        `SELECT count(*)::text AS n, count(DISTINCT ip)::text AS ips FROM identity.security_event
          WHERE type = 'LOGIN_FAILED' AND user_id = $1 AND at > now() - ($2 * interval '1 minute')`,
        [input.userId, RULES.loginFailedWindowMinutes],
      );
      if (Number(w.rows[0]!.n) >= RULES.loginFailedCount && Number(w.rows[0]!.ips) >= RULES.loginFailedDistinctIps) {
        incidentId = await openRuleIncident(tx, 'login_failed_multi_ip', input.userId, 'MEDIUM', 'Repeated failed logins from several addresses');
      }
    }
  }
  return { eventId: id, incidentId };
}

async function openRuleIncident(tx: Tx, rule: string, userId: string, severity: string, title: string): Promise<string | null> {
  const id = uuidv7();
  const r = await tx.query(
    `INSERT INTO identity.security_incident (tenant_id, id, title, severity, source, rule, subject_user_id) VALUES (shared.current_tenant(), $1, $2, $3, 'ANOMALY_RULE', $4, $5)
     ON CONFLICT DO NOTHING RETURNING id`,
    [id, title, severity, rule, userId],
  );
  if (!r.rowCount) return null; // one open incident per rule and subject
  await writeAudit(tx, { action: 'identity.incident.open', targetType: 'identity.incident', targetId: id, detail: { rule, userId, severity } });
  await writeOutbox(tx, {
    aggregateType: 'SecurityIncident',
    aggregateId: id,
    eventType: 'LoginAnomalyDetected',
    payload: { incidentId: id, rule, userId, severity },
  });
  return id;
}

export async function listSecurityEvents(tx: Tx, f: { type?: string; userId?: string; limit?: string }): Promise<SecurityEventView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.type !== undefined) {
    if (!(EVENT_TYPES as readonly string[]).includes(f.type)) throw validationError([{ field: 'type', message: 'is not a known event type' }]);
    p.push(f.type);
    where.push(`type = $${p.length}`);
  }
  if (f.userId !== undefined) {
    if (!UUID_RE.test(f.userId)) throw validationError([{ field: 'userId', message: 'must be a uuid' }]);
    p.push(f.userId);
    where.push(`user_id = $${p.length}`);
  }
  const n = f.limit === undefined ? 100 : Number(f.limit);
  if (!Number.isInteger(n) || n < 1 || n > 200) throw validationError([{ field: 'limit', message: 'must be an integer between 1 and 200' }]);
  p.push(n);
  const r = await tx.query<{ id: string; type: string; user_id: string | null; ip: string | null; at: Date }>(
    `SELECT id, type, user_id, ip, at FROM identity.security_event ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC, id DESC LIMIT $${p.length}`,
    p,
  );
  return r.rows.map((e) => ({
    id: e.id,
    type: e.type,
    userId: e.user_id,
    userRef: userRefOf(e.user_id),
    ip: maskIp(e.ip),
    ipFull: e.ip,
    at: e.at.toISOString(),
  }));
}

// ---- incidents (UC-403) ------------------------------------------------------------------------------------------------------------------

export interface IncidentView {
  id: string;
  title: string;
  severity: string;
  status: string;
  source: string;
  rule: string | null;
  subjectUserId: string | null;
  assigneeId: string | null;
  version: number;
  createdAt: string;
  notes: { id: string; authorId: string | null; note: string; at: string }[];
}

export async function getIncident(tx: Tx, id: string): Promise<IncidentView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'incident not found');
  const r = await tx.query(
    `SELECT id, title, severity, status, source, rule, subject_user_id, assignee_id, version, created_at FROM identity.security_incident WHERE id = $1`,
    [id],
  );
  const i = r.rows[0] as Record<string, unknown> | undefined;
  if (!i) throw new DomainError('NOT_FOUND', 'incident not found');
  const notes = await tx.query<{ id: string; author_id: string | null; note: string; at: Date }>(
    `SELECT id, author_id, note, at FROM identity.incident_note WHERE incident_id = $1 ORDER BY at, id`,
    [id],
  );
  return {
    id: i.id as string,
    title: i.title as string,
    severity: i.severity as string,
    status: i.status as string,
    source: i.source as string,
    rule: (i.rule as string | null) ?? null,
    subjectUserId: (i.subject_user_id as string | null) ?? null,
    assigneeId: (i.assignee_id as string | null) ?? null,
    version: i.version as number,
    createdAt: (i.created_at as Date).toISOString(),
    notes: notes.rows.map((n) => ({ id: n.id, authorId: n.author_id, note: n.note, at: n.at.toISOString() })),
  };
}

export async function listIncidents(tx: Tx, status?: string): Promise<IncidentView[]> {
  if (status !== undefined && !['OPEN', 'INVESTIGATING', 'RESOLVED', 'CLOSED'].includes(status))
    throw validationError([{ field: 'status', message: 'is not a valid status' }]);
  const r = await tx.query<{ id: string }>(
    `SELECT id FROM identity.security_incident ${status ? 'WHERE status = $1' : ''} ORDER BY created_at DESC, id DESC LIMIT 200`,
    status ? [status] : [],
  );
  return Promise.all(r.rows.map((x) => getIncident(tx, x.id)));
}

export async function createIncident(tx: Tx, body: unknown): Promise<IncidentView> {
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const errs = [];
  for (const k of Object.keys(body)) if (!['title', 'severity', 'subjectUserId'].includes(k)) errs.push({ field: k, message: 'is not an accepted field' });
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (title.length < 5 || title.length > 200) errs.push({ field: 'title', message: 'must be 5-200 characters' });
  if (typeof body.severity !== 'string' || !['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(body.severity))
    errs.push({ field: 'severity', message: 'must be LOW, MEDIUM, HIGH or CRITICAL' });
  const subj = body.subjectUserId === undefined || body.subjectUserId === null ? null : String(body.subjectUserId);
  if (subj !== null && !UUID_RE.test(subj)) errs.push({ field: 'subjectUserId', message: 'must be a user id (uuid)' });
  if (errs.length) throw validationError(errs);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO identity.security_incident (tenant_id, id, title, severity, subject_user_id, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
    [id, title, body.severity, subj, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'identity.incident.open', targetType: 'identity.incident', targetId: id, detail: { severity: body.severity } });
  await writeOutbox(tx, {
    aggregateType: 'SecurityIncident',
    aggregateId: id,
    eventType: 'SecurityIncidentOpened',
    payload: { incidentId: id, severity: body.severity },
  });
  return getIncident(tx, id);
}

export async function transitionIncident(tx: Tx, id: string, to: unknown, expectedVersion: number): Promise<IncidentView> {
  if (typeof to !== 'string' || !['OPEN', 'INVESTIGATING', 'RESOLVED', 'CLOSED'].includes(to))
    throw validationError([{ field: 'status', message: 'must be OPEN, INVESTIGATING, RESOLVED or CLOSED' }]);
  const cur = await getIncident(tx, id);
  if (cur.version !== expectedVersion) throw new DomainError('STALE_VERSION', 'the incident was changed by someone else', { currentVersion: cur.version });
  await tx.query('SAVEPOINT inc');
  try {
    await tx.query(
      `UPDATE identity.security_incident SET status = $2, version = version + 1, updated_at = now(), closed_at = CASE WHEN $2 = 'CLOSED' THEN now() ELSE closed_at END WHERE id = $1`,
      [id, to],
    );
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT inc');
    throw e; // INVALID_TRANSITION / IMMUTABLE_RECORD are raised by the database guard and mapped by the unit of work
  }
  await writeAudit(tx, { action: 'identity.incident.transition', targetType: 'identity.incident', targetId: id, detail: { from: cur.status, to } });
  return getIncident(tx, id);
}

export async function assignIncident(tx: Tx, id: string, assigneeId: unknown): Promise<IncidentView> {
  if (typeof assigneeId !== 'string' || !UUID_RE.test(assigneeId)) throw validationError([{ field: 'assigneeId', message: 'must be a user id (uuid)' }]);
  const u = await tx.query(`SELECT 1 FROM identity.user_account WHERE id = $1 AND status = 'ACTIVE'`, [assigneeId]);
  if (!u.rowCount) throw validationError([{ field: 'assigneeId', message: 'must be an active user of this franchise' }]);
  await getIncident(tx, id);
  await tx.query(`UPDATE identity.security_incident SET assignee_id = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, assigneeId]);
  await writeAudit(tx, { action: 'identity.incident.assign', targetType: 'identity.incident', targetId: id, detail: { assigneeId } });
  return getIncident(tx, id);
}

export async function addIncidentNote(tx: Tx, id: string, note: unknown): Promise<IncidentView> {
  if (typeof note !== 'string' || note.trim().length < 1 || note.trim().length > 2000)
    throw validationError([{ field: 'note', message: 'must be 1-2000 characters' }]);
  await getIncident(tx, id);
  await tx.query(`INSERT INTO identity.incident_note (tenant_id, id, incident_id, author_id, note) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    uuidv7(),
    id,
    tx.ctx.actorId,
    note.trim(),
  ]);
  await writeAudit(tx, { action: 'identity.incident.note', targetType: 'identity.incident', targetId: id, detail: { length: note.trim().length } });
  return getIncident(tx, id);
}

// ---- franchise audit viewer ----------------------------------------------------------------------------------------------------------------
export interface AuditEventView {
  id: string;
  at: string;
  actorId: string | null;
  /** The person behind actorId (their directory record), so the trail can show a name instead of an id. */
  actorName: string | null;
  actorUsername: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: string;
  correlationId: string | null;
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;

/** Read-only view of this franchise's audit trail (RLS limits it to the caller's tenant). `detail` is not returned: it can hold values the viewer need not see. */
export async function listAuditEvents(
  tx: Tx,
  q: { actor?: string; action?: string; entity?: string; from?: string; to?: string; limit?: string; cursor?: string },
): Promise<{ items: AuditEventView[]; next_cursor: string | null }> {
  const errs: { field: string; message: string }[] = [];
  const where: string[] = [];
  const p: unknown[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  if (q.actor !== undefined) {
    if (!UUID_RE.test(q.actor)) errs.push({ field: 'actor', message: 'must be a user id (uuid)' });
    else {
      // events store the sign-in subject; the user list shows the directory id: accept either
      const a = bind(q.actor);
      where.push(
        `(e.actor_id = ${a}::uuid OR e.actor_id IN (SELECT keycloak_sub FROM identity.user_account WHERE id = ${a}::uuid AND keycloak_sub IS NOT NULL))`,
      );
    }
  }
  if (q.action !== undefined) {
    if (!/^[a-z][a-z0-9_.]{1,80}$/.test(q.action)) errs.push({ field: 'action', message: 'is not a valid action code' });
    else where.push(`e.action = ${bind(q.action)}`);
  }
  if (q.entity !== undefined) {
    if (!/^[A-Za-z][A-Za-z0-9_.]{1,60}$/.test(q.entity)) errs.push({ field: 'entity', message: 'is not a valid entity name' });
    else where.push(`e.target_type = ${bind(q.entity)}`);
  }
  for (const [field, op] of [
    ['from', '>='],
    ['to', '<'],
  ] as const) {
    const v = q[field];
    if (v === undefined) continue;
    if (!ISO_DATE.test(v) || Number.isNaN(Date.parse(v))) errs.push({ field, message: 'must be an ISO-8601 date or timestamp (with offset)' });
    else where.push(`e.at ${op} ${bind(v)}::timestamptz`);
  }
  let limit = 50;
  if (q.limit !== undefined) {
    const n = Number(q.limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) errs.push({ field: 'limit', message: 'must be an integer between 1 and 200' });
    else limit = n;
  }
  if (q.cursor !== undefined) {
    try {
      const c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as { t: string; id: string };
      if (typeof c.t !== 'string' || Number.isNaN(Date.parse(c.t)) || !UUID_RE.test(c.id)) throw new Error('bad');
      where.push(`(e.at, e.id) < (${bind(c.t)}::timestamptz, ${bind(c.id)}::uuid)`);
    } catch {
      errs.push({ field: 'cursor', message: 'is not a valid cursor' });
    }
  }
  if (errs.length) throw validationError(errs);
  const r = await tx.query<{
    id: string;
    at: Date;
    actor_id: string | null;
    actor_name: string | null;
    actor_username: string | null;
    action: string;
    target_type: string;
    target_id: string | null;
    outcome: string;
    correlation_id: string | null;
  }>(
    `SELECT e.id, e.at, e.actor_id, u.full_name AS actor_name, u.username AS actor_username, e.action, e.target_type, e.target_id, e.outcome, e.correlation_id
       FROM shared.audit_event e
       LEFT JOIN identity.user_account u ON u.id = e.actor_id OR u.keycloak_sub = e.actor_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.at DESC, e.id DESC LIMIT ${bind(limit + 1)}`,
    p,
  );
  const rows = r.rows.slice(0, limit);
  const last = rows[rows.length - 1];
  return {
    items: rows.map((e) => ({
      id: e.id,
      at: e.at.toISOString(),
      actorId: e.actor_id,
      actorName: e.actor_name,
      actorUsername: e.actor_username,
      action: e.action,
      targetType: e.target_type,
      targetId: e.target_id,
      outcome: e.outcome,
      correlationId: e.correlation_id,
    })),
    next_cursor: r.rows.length > limit && last ? Buffer.from(JSON.stringify({ t: last.at.toISOString(), id: last.id })).toString('base64url') : null,
  };
}
