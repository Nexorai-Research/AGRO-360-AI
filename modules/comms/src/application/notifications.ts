import { uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { listRoles, listUsers } from '#identity';
import { ALERT_EVENTS, DEFAULT_RULES, groupDigest, passesThreshold, validateRule } from '../domain/alerts.ts';
import type { Rule } from '../domain/alerts.ts';
import { assertId, invalid, iso, notFound } from './common.ts';

// UC-245 in-app notification centre and UC-246 configurable alerts. A user sees only their own notifications (every query filters on the signed-in user); a notification older than 90 days is
// archived, never deleted. `raiseAlert` is what other modules' jobs call: it looks up the rules and creates one notification per user who should get the event on the in-app channel.
// Staff alerts on SMS / WhatsApp / e-mail are stored as rules but are not sent yet (they need a staff-address path through the providers, M14 slice 2).

export interface NotificationView {
  id: string;
  category: string;
  eventKey: string | null;
  title: string;
  body: string | null;
  link: string | null;
  severity: string;
  read: boolean;
  createdAt: string;
}
const view = (r: Record<string, unknown>): NotificationView => ({
  id: r.id as string,
  category: r.category as string,
  eventKey: (r.event_key as string | null) ?? null,
  title: r.title as string,
  body: (r.body as string | null) ?? null,
  link: (r.link as string | null) ?? null,
  severity: r.severity as string,
  read: r.read_at !== null,
  createdAt: iso(r.created_at)!,
});
const COLS = `id, category, event_key, title, body, link, severity, read_at, created_at`;
export const ARCHIVE_AFTER_DAYS = 90;

export async function listNotifications(
  tx: Tx,
  userId: string,
  f: { unreadOnly?: boolean; category?: string; limit?: number; offset?: number } = {},
): Promise<{ items: NotificationView[]; unread: number }> {
  const limit = Math.min(Math.max(f.limit ?? 30, 1), 100);
  const p: unknown[] = [userId];
  let where = `user_id = $1 AND archived_at IS NULL`;
  if (f.unreadOnly) where += ` AND read_at IS NULL`;
  if (f.category) {
    p.push(f.category);
    where += ` AND category = $${p.length}`;
  }
  p.push(limit, Math.max(f.offset ?? 0, 0));
  const r = await tx.query(
    `SELECT ${COLS} FROM comms.notification WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $${p.length - 1} OFFSET $${p.length}`,
    p,
  );
  return { items: r.rows.map(view), unread: await unreadCount(tx, userId) };
}
export async function unreadCount(tx: Tx, userId: string): Promise<number> {
  const r = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM comms.notification WHERE user_id = $1 AND read_at IS NULL AND archived_at IS NULL`, [
    userId,
  ]);
  return r.rows[0]!.n;
}
/** Marks one of the user's own notifications read. Someone else's id answers "not found", never "forbidden", so ids are not probed. */
export async function markRead(tx: Tx, userId: string, id: string): Promise<NotificationView> {
  assertId(id, 'id');
  const r = await tx.query(`UPDATE comms.notification SET read_at = coalesce(read_at, now()) WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`, [id, userId]);
  if (!r.rows[0]) throw notFound('notification');
  return view(r.rows[0]);
}
export async function markAllRead(tx: Tx, userId: string): Promise<{ marked: number }> {
  const r = await tx.query(`UPDATE comms.notification SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND archived_at IS NULL`, [userId]);
  return { marked: r.rowCount ?? 0 };
}

export interface NotifyInput {
  userId: string;
  category?: 'ALERT' | 'APPROVAL' | 'REMINDER' | 'SYSTEM';
  eventKey?: string;
  title: string;
  body?: string;
  link?: string;
  severity?: 'INFO' | 'WARNING' | 'CRITICAL';
  /** the same key for the same user is created once (a job that runs twice does not double the bell) */
  dedupeKey?: string;
}
export async function notify(tx: Tx, n: NotifyInput): Promise<{ id: string; duplicate: boolean }> {
  assertId(n.userId, 'userId');
  if (!n.title.trim()) throw invalid([{ field: 'title', message: 'is required' }]);
  const id = uuidv7();
  const r = await tx.query(
    `INSERT INTO comms.notification (tenant_id, id, user_id, category, event_key, title, body, link, severity, dedupe_key)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
    [
      id,
      n.userId,
      n.category ?? 'ALERT',
      n.eventKey ?? null,
      n.title.slice(0, 150),
      n.body?.slice(0, 1000) ?? null,
      n.link ?? null,
      n.severity ?? 'INFO',
      n.dedupeKey ?? null,
    ],
  );
  return { id: r.rows[0]?.id ?? id, duplicate: r.rows.length === 0 };
}
/** Notifications older than 90 days move to the archive (UC-245 alternative flow); nothing is deleted. */
export async function archiveOld(tx: Tx, days = ARCHIVE_AFTER_DAYS): Promise<{ archived: number }> {
  const r = await tx.query(
    `UPDATE comms.notification SET archived_at = now() WHERE archived_at IS NULL AND created_at < now() - make_interval(days => $1::int)`,
    [days],
  );
  return { archived: r.rowCount ?? 0 };
}

// ---- UC-246 rules -----------------------------------------------------------------------------------------------------------------------------------------------------------
export interface RuleView extends Rule {
  id: string;
  label: string;
  isDefault: boolean;
}
const ruleView = (r: Record<string, unknown>): RuleView => ({
  id: r.id as string,
  eventKey: r.event_key as string,
  label: ALERT_EVENTS[r.event_key as string]?.label ?? (r.event_key as string),
  audience: r.audience as string,
  channel: r.channel as Rule['channel'],
  digest: r.digest as boolean,
  threshold: r.threshold === null ? null : Number(r.threshold),
  enabled: r.enabled as boolean,
  isDefault: r.is_default as boolean,
});
/** The franchise's default rules are created the first time they are needed (a new franchise starts with them). */
export async function ensureDefaultRules(tx: Tx): Promise<void> {
  const n = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM comms.notification_rule`)).rows[0]!.n;
  if (n > 0) return;
  for (const r of DEFAULT_RULES)
    await tx.query(
      `INSERT INTO comms.notification_rule (tenant_id, id, event_key, audience, channel, digest, threshold, enabled, is_default) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, true) ON CONFLICT DO NOTHING`,
      [uuidv7(), r.eventKey, r.audience, r.channel, r.digest, r.threshold, r.enabled],
    );
}
export async function listRules(tx: Tx): Promise<{ events: { key: string; label: string; threshold: boolean; digestAllowed: boolean }[]; rules: RuleView[] }> {
  await ensureDefaultRules(tx);
  const r = await tx.query(
    `SELECT id, event_key, audience, channel, digest, threshold, enabled, is_default FROM comms.notification_rule ORDER BY event_key, audience, channel`,
  );
  return {
    events: Object.entries(ALERT_EVENTS).map(([key, e]) => ({ key, label: e.label, threshold: e.threshold, digestAllowed: e.digestAllowed })),
    rules: r.rows.map(ruleView),
  };
}
/** Replaces the whole rules matrix (PUT). Every rule is checked first; one bad rule changes nothing. */
export async function saveRules(tx: Tx, body: unknown): Promise<{ rules: RuleView[] }> {
  const list = (body as { rules?: unknown })?.rules;
  if (!Array.isArray(list) || list.length > 300) throw invalid([{ field: 'rules', message: 'a list of up to 300 rules is required' }]);
  const errs: { field: string; message: string }[] = [];
  const ok: Rule[] = [];
  const seen = new Set<string>();
  list.forEach((x, i) => {
    const v = validateRule((x ?? {}) as Parameters<typeof validateRule>[0]);
    if (v.rule) {
      const k = `${v.rule.eventKey}|${v.rule.audience}|${v.rule.channel}`;
      if (seen.has(k)) errs.push({ field: `rules[${i}]`, message: 'the same event, audience and channel appears twice' });
      seen.add(k);
      ok.push(v.rule);
    } else errs.push(...v.errors.map((e) => ({ field: `rules[${i}].${e.field}`, message: e.message })));
  });
  if (errs.length) throw invalid(errs);
  await tx.query(`DELETE FROM comms.notification_rule`);
  for (const r of ok)
    await tx.query(
      `INSERT INTO comms.notification_rule (tenant_id, id, event_key, audience, channel, digest, threshold, enabled, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
      [uuidv7(), r.eventKey, r.audience, r.channel, r.digest, r.threshold, r.enabled, tx.ctx.actorId],
    );
  await writeAudit(tx, { action: 'comms.rules.save', targetType: 'comms.notification_rule', detail: { rules: ok.length } });
  return { rules: (await listRules(tx)).rules };
}

/**
 * An event happened (low stock, a large discount ...). Creates an in-app notification for every ACTIVE user the rules name, once per user and event instance (`dedupeKey`).
 * A rule with a digest is held back and shown as one line by `dailyDigest`. Rules for other channels are counted in `deferred`, not sent (see the note at the top).
 */
export async function raiseAlert(
  tx: Tx,
  a: { eventKey: string; title: string; body?: string; link?: string; value?: number; dedupeKey: string; severity?: 'INFO' | 'WARNING' | 'CRITICAL' },
): Promise<{ notified: number; deferred: number; digested: number }> {
  const ev = ALERT_EVENTS[a.eventKey];
  if (!ev) throw invalid([{ field: 'eventKey', message: `must be one of ${Object.keys(ALERT_EVENTS).join(', ')}` }]);
  await ensureDefaultRules(tx);
  const rules = (
    await tx.query(
      `SELECT id, event_key, audience, channel, digest, threshold, enabled, is_default FROM comms.notification_rule WHERE event_key = $1 AND enabled`,
      [a.eventKey],
    )
  ).rows.map(ruleView);
  const out = { notified: 0, deferred: 0, digested: 0 };
  const [users, roles] = await Promise.all([listUsers(tx, { status: 'ACTIVE', limit: '200' }), listRoles(tx)]);
  const keyOf = new Map(roles.map((r) => [r.id, r.systemKey ?? r.name.toLowerCase()]));
  const targets = new Set<string>();
  for (const r of rules) {
    if (!passesThreshold(r, a.value)) continue;
    if (r.channel !== 'IN_APP') {
      out.deferred++;
      continue;
    }
    if (r.digest) {
      out.digested++;
      continue;
    }
    if (r.audience.startsWith('user:')) targets.add(r.audience.slice(5));
    else for (const u of users.items) if (u.roleIds.some((id) => `role:${keyOf.get(id)}` === r.audience)) targets.add(u.id);
  }
  const active = new Set(users.items.map((u) => u.id));
  for (const userId of targets) {
    if (!active.has(userId)) continue;
    const n = await notify(tx, {
      userId,
      category: ev.category,
      eventKey: a.eventKey,
      title: a.title,
      ...(a.body ? { body: a.body } : {}),
      ...(a.link ? { link: a.link } : {}),
      severity: a.severity ?? 'INFO',
      dedupeKey: `${a.eventKey}:${a.dedupeKey}`,
    });
    if (!n.duplicate) out.notified++;
  }
  return out;
}

/** Today's alerts of one user grouped by event (the digest line the bell shows for rules in digest mode). */
export async function dailyDigest(tx: Tx, userId: string): Promise<{ eventKey: string; count: number; titles: string[] }[]> {
  const r = await tx.query<{ event_key: string; title: string }>(
    `SELECT event_key, title FROM comms.notification WHERE user_id = $1 AND archived_at IS NULL AND event_key IS NOT NULL AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' ORDER BY created_at`,
    [userId],
  );
  return groupDigest(r.rows.map((x) => ({ eventKey: x.event_key, title: x.title })));
}
