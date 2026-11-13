// Outbound webhooks (UC-273): subscriptions, the fan-out from the business events (the outbox) into deliveries, signed delivery with retries, dead letters and replay.
// Delivery is at least once: the receiver dedupes on `id` (the event id). A delivery that keeps failing becomes DEAD after six attempts and can be replayed by hand.
import { DomainError, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import {
  DISABLE_AFTER_HOURS,
  DISABLE_AFTER_STREAK,
  MAX_ATTEMPTS,
  aliasOf,
  checkUrl,
  deriveSecret,
  nextDelaySeconds,
  redact,
  sign,
  validPattern,
  matchesEvent,
} from '../domain/webhook.ts';
import { assertId, bad, iso, notFound, obj, text } from './common.ts';
import { getRateSetting } from './apikeys.ts';

/** The HTTP call, behind a port so tests use a fake and production can pin the resolved address. `status` is the HTTP status; a network error or timeout is thrown. */
export interface HttpSender {
  post(req: { url: string; headers: Record<string, string>; body: string; timeoutMs: number }): Promise<{ status: number }>;
}
export interface WebhookDeps {
  /** Server secret used to derive signing secrets (at least 32 characters); null = webhooks answer 503 and nothing is sent. */
  secret: string | null;
  /** http:// receivers and private addresses are allowed (development and tests only). */
  allowInsecure: boolean;
  sender: HttpSender | null;
}
const needSecret = (d: WebhookDeps): string => {
  if (!d.secret || d.secret.length < 32) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'webhooks are not configured on this server (INTEGRATION_SECRET)');
  return d.secret;
};

export interface SubscriptionView {
  id: string;
  name: string;
  url: string;
  eventTypes: string[];
  status: 'ACTIVE' | 'PAUSED' | 'DISABLED';
  secretVersion: number;
  failureStreak: number;
  disabledReason: string | null;
  version: number;
  createdAt: string | null;
}
const COLS = `id, name, url, event_types, status, secret_version, failure_streak, disabled_reason, version, created_at`;
const view = (r: Record<string, unknown>): SubscriptionView => ({
  id: r.id as string,
  name: r.name as string,
  url: r.url as string,
  eventTypes: r.event_types as string[],
  status: r.status as SubscriptionView['status'],
  secretVersion: r.secret_version as number,
  failureStreak: r.failure_streak as number,
  disabledReason: (r.disabled_reason as string | null) ?? null,
  version: r.version as number,
  createdAt: iso(r.created_at),
});

function parseInput(b: Record<string, unknown>, d: WebhookDeps): { name: string; url: string; eventTypes: string[] } {
  const name = text(b.name, 'name', 2, 80);
  const u = checkUrl(String(b.url ?? ''), d.allowInsecure);
  if (!u.ok) throw bad('url', u.reason);
  if (!Array.isArray(b.eventTypes) || b.eventTypes.length === 0)
    throw bad('eventTypes', 'choose at least one event type, for example InvoiceCommitted, Invoice* or *');
  const eventTypes = [...new Set(b.eventTypes.map(String))];
  for (const t of eventTypes)
    if (!validPattern(t)) throw bad('eventTypes', `"${t}" is not an event type (use a name like InvoiceCommitted, a prefix like Invoice*, or *)`);
  return { name, url: u.url.toString(), eventTypes };
}

export async function createSubscription(tx: Tx, body: unknown, d: WebhookDeps): Promise<SubscriptionView & { signingSecret: string }> {
  const secret = needSecret(d);
  const i = parseInput(obj(body), d);
  const n = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.webhook_subscription WHERE status <> 'DISABLED'`)).rows[0]!.n);
  if (n >= 20) throw new DomainError('PLAN_LIMIT_REACHED', 'at most 20 webhook subscriptions; remove one first');
  const id = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
  const r = await tx.query(
    `INSERT INTO integration.webhook_subscription (tenant_id, id, name, url, event_types, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5) RETURNING ${COLS}`,
    [id, i.name, i.url, i.eventTypes, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'integration.webhook.create',
    targetType: 'webhook_subscription',
    targetId: id,
    detail: { name: i.name, url: i.url, eventTypes: i.eventTypes },
  });
  return { ...view(r.rows[0]!), signingSecret: deriveSecret(secret, id, 1) };
}

export async function listSubscriptions(tx: Tx): Promise<SubscriptionView[]> {
  return (await tx.query(`SELECT ${COLS} FROM integration.webhook_subscription ORDER BY created_at DESC, id DESC`)).rows.map(view);
}
async function load(tx: Tx, id: string): Promise<SubscriptionView> {
  assertId(id, 'webhook');
  const r = (await tx.query(`SELECT ${COLS} FROM integration.webhook_subscription WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!r) throw notFound('webhook');
  return view(r);
}
export async function getSubscription(tx: Tx, id: string): Promise<SubscriptionView> {
  return load(tx, id);
}

export async function updateSubscription(tx: Tx, id: string, body: unknown, expectedVersion: number, d: WebhookDeps): Promise<SubscriptionView> {
  const cur = await load(tx, id);
  if (cur.version !== expectedVersion) throw new DomainError('STALE_VERSION', 'the webhook changed; reload and try again');
  const b = obj(body);
  const i = parseInput({ name: b.name ?? cur.name, url: b.url ?? cur.url, eventTypes: b.eventTypes ?? cur.eventTypes }, d);
  const r = await tx.query(
    `UPDATE integration.webhook_subscription SET name = $2, url = $3, event_types = $4, version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [id, i.name, i.url, i.eventTypes],
  );
  await writeAudit(tx, { action: 'integration.webhook.update', targetType: 'webhook_subscription', targetId: id, detail: i });
  return view(r.rows[0]!);
}

export async function setSubscriptionStatus(tx: Tx, id: string, to: 'ACTIVE' | 'PAUSED' | 'DISABLED'): Promise<SubscriptionView> {
  const cur = await load(tx, id);
  if (cur.status === to) return cur;
  const r = await tx.query(
    `UPDATE integration.webhook_subscription SET status = $2, failure_streak = CASE WHEN $2 = 'ACTIVE' THEN 0 ELSE failure_streak END, failing_since = CASE WHEN $2 = 'ACTIVE' THEN NULL ELSE failing_since END,
            disabled_reason = CASE WHEN $2 = 'DISABLED' THEN 'switched off by a person' ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
    [id, to],
  );
  await writeAudit(tx, { action: `integration.webhook.${to.toLowerCase()}`, targetType: 'webhook_subscription', targetId: id });
  return view(r.rows[0]!);
}

/** A new signing secret; the old one stops working at once. */
export async function rotateSecret(tx: Tx, id: string, d: WebhookDeps): Promise<{ id: string; secretVersion: number; signingSecret: string }> {
  const secret = needSecret(d);
  await load(tx, id);
  const r = await tx.query<{ secret_version: number }>(
    `UPDATE integration.webhook_subscription SET secret_version = secret_version + 1, version = version + 1, updated_at = now() WHERE id = $1 RETURNING secret_version`,
    [id],
  );
  const v = r.rows[0]!.secret_version;
  await writeAudit(tx, { action: 'integration.webhook.rotate', targetType: 'webhook_subscription', targetId: id, detail: { secretVersion: v } });
  return { id, secretVersion: v, signingSecret: deriveSecret(secret, id, v) };
}

/** The event names this franchise's system has produced so far, for the screen that builds a subscription. */
export async function listEventTypes(tx: Tx): Promise<string[]> {
  return (await tx.query<{ event_type: string }>(`SELECT DISTINCT event_type FROM shared.outbox_message ORDER BY 1 LIMIT 500`)).rows.map((r) => r.event_type);
}

// ---- fan-out ---------------------------------------------------------------------------------------------------------------------------------------------------
export function envelope(ev: {
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
  createdAt: Date;
}): Record<string, unknown> {
  return {
    id: ev.id,
    type: ev.eventType,
    alias: aliasOf(ev.eventType),
    occurredAt: ev.createdAt.toISOString(),
    aggregate: { type: ev.aggregateType, id: ev.aggregateId },
    data: redact(ev.payload),
  };
}

/** Turns new business events into deliveries, once per event and subscription. The outbox row is marked as handled by the consumer "webhooks" in the same transaction. */
export async function fanOut(tx: Tx, limit = 200): Promise<{ events: number; deliveries: number }> {
  const subs = (await tx.query<{ id: string; event_types: string[] }>(`SELECT id, event_types FROM integration.webhook_subscription WHERE status = 'ACTIVE'`))
    .rows;
  const ev = (
    await tx.query<{ id: string; event_type: string; aggregate_type: string; aggregate_id: string; payload: unknown; created_at: Date }>(
      `SELECT o.id, o.event_type, o.aggregate_type, o.aggregate_id, o.payload, o.created_at FROM shared.outbox_message o
        WHERE NOT EXISTS (SELECT 1 FROM shared.processed_event p WHERE p.consumer = 'webhooks' AND p.event_id = o.id)
        ORDER BY o.created_at, o.id LIMIT $1 FOR UPDATE OF o SKIP LOCKED`,
      [limit],
    )
  ).rows;
  let deliveries = 0;
  for (const e of ev) {
    for (const s of subs) {
      if (!matchesEvent(s.event_types, e.event_type)) continue;
      const r = await tx.query(
        `INSERT INTO integration.webhook_delivery (tenant_id, id, subscription_id, event_id, event_type, payload)
         VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4::jsonb) ON CONFLICT (tenant_id, subscription_id, event_id) DO NOTHING`,
        [
          s.id,
          e.id,
          e.event_type,
          JSON.stringify(
            envelope({
              id: e.id,
              eventType: e.event_type,
              aggregateType: e.aggregate_type,
              aggregateId: e.aggregate_id,
              payload: e.payload,
              createdAt: e.created_at,
            }),
          ),
        ],
      );
      deliveries += r.rowCount ?? 0;
    }
    await tx.query(
      `INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'webhooks', $1) ON CONFLICT DO NOTHING`,
      [e.id],
    );
  }
  return { events: ev.length, deliveries };
}

// ---- delivery --------------------------------------------------------------------------------------------------------------------------------------------------
export interface DeliverResult {
  attempted: number;
  delivered: number;
  failed: number;
  dead: number;
  deferredByRate: number;
}
const TIMEOUT_MS = 8000;

/** Sends the deliveries that are due, oldest first, at most `webhookPerMinute` a minute for the franchise. Each attempt is written down before the next starts. */
export async function deliverDue(tx: Tx, d: WebhookDeps, at?: Date, jitter: () => number = Math.random): Promise<DeliverResult> {
  // the database clock decides what is due (deliveries are stamped with it), so a web server whose clock differs by a second cannot hold a delivery back
  const now = at ?? (await tx.query<{ t: Date }>(`SELECT clock_timestamp() AS t`)).rows[0]!.t;
  const secret = needSecret(d);
  const out: DeliverResult = { attempted: 0, delivered: 0, failed: 0, dead: 0, deferredByRate: 0 };
  if (!d.sender) return out;
  const rate = await getRateSetting(tx);
  const sentLastMinute = Number(
    (await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.webhook_delivery WHERE last_attempt_at > $1`, [new Date(now.getTime() - 60_000)]))
      .rows[0]!.n,
  );
  const room = Math.max(0, rate.webhookPerMinute - sentLastMinute);
  const due = (
    await tx.query<{
      id: string;
      subscription_id: string;
      payload: unknown;
      attempts: number;
      event_id: string;
      event_type: string;
      url: string;
      secret_version: number;
      sub_status: string;
    }>(
      `SELECT d.id, d.subscription_id, d.payload, d.attempts, d.event_id, d.event_type, s.url, s.secret_version, s.status AS sub_status
         FROM integration.webhook_delivery d JOIN integration.webhook_subscription s ON s.tenant_id = d.tenant_id AND s.id = d.subscription_id
        WHERE d.status = 'PENDING' AND d.next_attempt_at <= $1 AND s.status = 'ACTIVE' ORDER BY d.next_attempt_at, d.id LIMIT $2 FOR UPDATE OF d SKIP LOCKED`,
      [now, Math.min(room, 50)],
    )
  ).rows;
  const waiting = Number(
    (
      await tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM integration.webhook_delivery d JOIN integration.webhook_subscription s ON s.tenant_id = d.tenant_id AND s.id = d.subscription_id WHERE d.status = 'PENDING' AND d.next_attempt_at <= $1 AND s.status = 'ACTIVE'`,
        [now],
      )
    ).rows[0]!.n,
  );
  out.deferredByRate = Math.max(0, waiting - due.length);
  for (const x of due) {
    const body = JSON.stringify(x.payload);
    const ts = Math.floor(now.getTime() / 1000);
    const sig = sign(deriveSecret(secret, x.subscription_id, x.secret_version), ts, body);
    let status: number | null = null;
    let error: string | null = null;
    try {
      const r = await d.sender.post({
        url: x.url,
        headers: {
          'content-type': 'application/json',
          'user-agent': 'agro360-webhooks/1',
          'x-agro360-event': x.event_type,
          'x-agro360-delivery': x.id,
          'x-agro360-event-id': x.event_id,
          'x-agro360-timestamp': String(ts),
          'x-agro360-signature': sig,
        },
        body,
        timeoutMs: TIMEOUT_MS,
      });
      status = r.status;
      if (status < 200 || status >= 300) error = `receiver answered ${status}`;
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    }
    out.attempted++;
    const attempts = x.attempts + 1;
    if (!error) {
      out.delivered++;
      await tx.query(
        `UPDATE integration.webhook_delivery SET status = 'DELIVERED', attempts = $2, last_attempt_at = $3, last_status = $4, last_error = NULL, delivered_at = $3 WHERE id = $1`,
        [x.id, attempts, now, status],
      );
      await tx.query(
        `UPDATE integration.webhook_subscription SET failure_streak = 0, failing_since = NULL WHERE id = $1 AND (failure_streak > 0 OR failing_since IS NOT NULL)`,
        [x.subscription_id],
      );
      continue;
    }
    const wait = attempts >= MAX_ATTEMPTS ? null : nextDelaySeconds(attempts, jitter());
    if (wait === null) {
      out.dead++;
      await tx.query(
        `UPDATE integration.webhook_delivery SET status = 'DEAD', attempts = $2, last_attempt_at = $3, last_status = $4, last_error = $5 WHERE id = $1`,
        [x.id, attempts, now, status, error],
      );
    } else {
      out.failed++;
      await tx.query(
        `UPDATE integration.webhook_delivery SET attempts = $2, last_attempt_at = $3, last_status = $4, last_error = $5, next_attempt_at = $6 WHERE id = $1`,
        [x.id, attempts, now, status, error, new Date(now.getTime() + wait * 1000)],
      );
    }
    const sub = (
      await tx.query<{ failure_streak: number; failing_since: Date }>(
        `UPDATE integration.webhook_subscription SET failure_streak = failure_streak + 1, failing_since = coalesce(failing_since, $2) WHERE id = $1 RETURNING failure_streak, failing_since`,
        [x.subscription_id, now],
      )
    ).rows[0]!;
    const hours = (now.getTime() - sub.failing_since.getTime()) / 3_600_000;
    const reason =
      sub.failure_streak >= DISABLE_AFTER_STREAK
        ? `${sub.failure_streak} deliveries in a row failed`
        : hours >= DISABLE_AFTER_HOURS
          ? `no delivery succeeded for ${DISABLE_AFTER_HOURS} hours`
          : null;
    if (reason) {
      const off = await tx.query<{ name: string }>(
        `UPDATE integration.webhook_subscription SET status = 'DISABLED', disabled_reason = $2, version = version + 1, updated_at = now() WHERE id = $1 AND status = 'ACTIVE' RETURNING name`,
        [x.subscription_id, reason],
      );
      if (off.rows[0]) {
        // the alert: an audit record, and an event any consumer (the staff message channel, a monitoring subscription) can act on
        await writeAudit(tx, {
          action: 'integration.webhook.auto_disabled',
          targetType: 'webhook_subscription',
          targetId: x.subscription_id,
          outcome: 'FAILED',
          detail: { reason },
        });
        await writeOutbox(tx, {
          aggregateType: 'webhook_subscription',
          aggregateId: x.subscription_id,
          eventType: 'WebhookDisabled',
          payload: { subscriptionId: x.subscription_id, name: off.rows[0].name, reason },
        });
      }
    }
  }
  return out;
}

export interface DeliveryView {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  status: 'PENDING' | 'DELIVERED' | 'DEAD';
  attempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string | null;
}
const dview = (r: Record<string, unknown>): DeliveryView => ({
  id: r.id as string,
  subscriptionId: r.subscription_id as string,
  eventId: r.event_id as string,
  eventType: r.event_type as string,
  status: r.status as DeliveryView['status'],
  attempts: r.attempts as number,
  nextAttemptAt: iso(r.next_attempt_at),
  lastAttemptAt: iso(r.last_attempt_at),
  lastStatus: (r.last_status as number | null) ?? null,
  lastError: (r.last_error as string | null) ?? null,
  deliveredAt: iso(r.delivered_at),
  createdAt: iso(r.created_at),
});
const DCOLS = `id, subscription_id, event_id, event_type, status, attempts, next_attempt_at, last_attempt_at, last_status, last_error, delivered_at, created_at`;
export async function listDeliveries(tx: Tx, f: { subscriptionId?: string; status?: string; limit?: number }): Promise<DeliveryView[]> {
  if (f.subscriptionId) assertId(f.subscriptionId, 'webhook');
  if (f.status && !['PENDING', 'DELIVERED', 'DEAD'].includes(f.status)) throw bad('status', 'must be PENDING, DELIVERED or DEAD');
  const r = await tx.query(
    `SELECT ${DCOLS} FROM integration.webhook_delivery WHERE ($1::uuid IS NULL OR subscription_id = $1) AND ($2::text IS NULL OR status = $2) ORDER BY created_at DESC, id DESC LIMIT $3`,
    [f.subscriptionId ?? null, f.status ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map(dview);
}
/** A dead delivery goes back to the queue and is tried again at once with the same event id (the receiver dedupes). */
export async function replayDelivery(tx: Tx, id: string): Promise<DeliveryView> {
  assertId(id, 'delivery');
  const r = await tx.query(
    `UPDATE integration.webhook_delivery SET status = 'PENDING', attempts = 0, next_attempt_at = now(), last_error = NULL WHERE id = $1 AND status = 'DEAD' RETURNING ${DCOLS}`,
    [id],
  );
  if (!r.rows[0]) {
    const ex = (await tx.query(`SELECT ${DCOLS} FROM integration.webhook_delivery WHERE id = $1`, [id])).rows[0];
    if (!ex) throw notFound('delivery');
    throw new DomainError('INVALID_TRANSITION', 'only a dead delivery can be replayed');
  }
  await writeAudit(tx, { action: 'integration.webhook.replay', targetType: 'webhook_delivery', targetId: id });
  return dview(r.rows[0]);
}

/** A signed test event to one subscription, sent now and not queued; the answer tells the owner whether the receiver accepts and verifies it. */
export async function sendTest(
  tx: Tx,
  id: string,
  d: WebhookDeps,
  now: Date = new Date(),
): Promise<{ delivered: boolean; status: number | null; error: string | null }> {
  const secret = needSecret(d);
  if (!d.sender) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'no HTTP sender is configured');
  const s = (await tx.query<{ url: string; secret_version: number }>(`SELECT url, secret_version FROM integration.webhook_subscription WHERE id = $1`, [id]))
    .rows[0];
  if (!s) throw notFound('webhook');
  const eventId = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
  const body = JSON.stringify({
    id: eventId,
    type: 'integration.webhook.test',
    occurredAt: now.toISOString(),
    aggregate: { type: 'webhook', id },
    data: { message: 'test event' },
  });
  const ts = Math.floor(now.getTime() / 1000);
  try {
    const r = await d.sender.post({
      url: s.url,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'agro360-webhooks/1',
        'x-agro360-event': 'integration.webhook.test',
        'x-agro360-event-id': eventId,
        'x-agro360-timestamp': String(ts),
        'x-agro360-signature': sign(deriveSecret(secret, id, s.secret_version), ts, body),
      },
      body,
      timeoutMs: TIMEOUT_MS,
    });
    return {
      delivered: r.status >= 200 && r.status < 300,
      status: r.status,
      error: r.status >= 200 && r.status < 300 ? null : `receiver answered ${r.status}`,
    };
  } catch (e) {
    return { delivered: false, status: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
  }
}
