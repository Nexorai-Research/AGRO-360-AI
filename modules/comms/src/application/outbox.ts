import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { consentState, dueGreetings, getPreference, inQuietHours, setConsents } from '#customer';
import { ProviderError, classify, decideAfterFailure, STALE_CLAIM_SECONDS } from '../domain/delivery.ts';
import { isHardBounce } from '../domain/delivery-status.ts';
import { renderActiveTemplate } from './templates.ts';

// M14 Communications, the slice M08 needs: a message outbox that applies consent and communication preferences BEFORE anything is sent and again AT send time, opt-out by reply keyword or
// link, the delivery log, and the consumers that turn M08 events (complaint resolved, booking confirmed) and the greeting job into messages. The actual provider (SMS / WhatsApp / e-mail
// gateway) is a port: with none configured messages stay QUEUED and are reported as such, never marked sent.

export type Channel = 'SMS' | 'WHATSAPP' | 'EMAIL' | 'CALL';
export interface MessageSender {
  /** Short provider name kept on every delivery attempt ("mock", later the real gateway). */
  readonly name?: string;
  /**
   * Sends one message; returns the provider's reference. Throwing marks the attempt as failed. Throw a `ProviderError` to say how it failed: PERMANENT (never retried),
   * TRANSIENT (retried with backoff) or UNKNOWN (the provider may have it; not retried, an operator decides). Any other error counts as TRANSIENT.
   * `idempotencyKey` is the same for every attempt of one message: an adapter whose provider supports idempotent sends must pass it on, so a retry cannot send twice.
   */
  send(m: {
    id: string;
    channel: Channel;
    recipient: string;
    body: string;
    language: string;
    idempotencyKey: string;
  }): Promise<{ providerRef: string | null; delivery?: 'DELIVERED' | 'UNDELIVERED' | 'PENDING' }>;
}
export { ProviderError };
export interface EnqueueInput {
  customerId: string;
  purpose: string;
  channel: Channel;
  templateKey: string;
  /** Inline texts (the original way). Not used when `templateVars` is given. */
  bodies?: { en: string; hi?: string | null; mr?: string | null };
  /** Render the ACTIVE version of the template `templateKey` with these values; the message records which version it used. A missing required variable fails before anything is queued. */
  templateVars?: Record<string, string | number>;
  /** a message still unsent at this time becomes EXPIRED instead of going out late */
  expiresAt?: Date;
  sourceType?: string;
  sourceId?: string;
  /** a message with the same key is created once; repeating the call (a job run twice) returns the first one */
  dedupeKey?: string;
  notBefore?: Date;
}
export interface MessageView {
  id: string;
  customerId: string;
  channel: string;
  purpose: string;
  templateKey: string;
  language: string;
  status: string;
  suppressReason: string | null;
  error: string | null;
  attempts: number;
  notBefore: string;
  createdAt: string;
  sentAt: string | null;
  deliveryStatus: string | null;
}
const WEEKLY_PURPOSES_EXEMPT = new Set(['TRANSACTIONAL']);
const istTime = (d: Date): string => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(11, 16);

/** The time `from` moves to when it falls inside quiet hours (the end of the quiet window, in IST). */
function afterQuiet(from: Date, start: string, end: string): Date {
  if (!inQuietHours(istTime(from), start, end)) return from;
  const ist = new Date(from.getTime() + 5.5 * 3_600_000);
  const [h, m] = end.split(':').map(Number) as [number, number];
  const target = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), h, m) - 5.5 * 3_600_000;
  return new Date(target <= from.getTime() ? target + 86_400_000 : target);
}

/**
 * Creates a message, or records why it was not created. Rules, in order:
 *  - the customer must be ACTIVE and have a mobile (SMS / WhatsApp / call) - else SUPPRESSED;
 *  - consent: a service purpose (required for service, e.g. TRANSACTIONAL) goes unless the customer has WITHDRAWN it; every other purpose needs an explicit grant on this channel;
 *  - promotional messages follow the customer's preferred channel, the weekly cap and quiet hours (quiet hours move the send time, they do not drop the message);
 *  - the text is picked in the customer's language, English when there is no translation.
 */
export async function enqueueMessage(
  tx: Tx,
  m: EnqueueInput,
): Promise<{ id: string; status: 'QUEUED' | 'SUPPRESSED'; reason: string | null; duplicate: boolean }> {
  if (m.dedupeKey) {
    const ex = (
      await tx.query<{ id: string; status: string; suppress_reason: string | null }>(
        `SELECT id, status, suppress_reason FROM comms.message WHERE dedupe_key = $1`,
        [m.dedupeKey],
      )
    ).rows[0];
    if (ex) return { id: ex.id, status: ex.status === 'SUPPRESSED' ? 'SUPPRESSED' : 'QUEUED', reason: ex.suppress_reason, duplicate: true };
  }
  const c = (
    await tx.query<{ id: string; status: string; mobile: string | null; language: 'en' | 'hi' | 'mr' }>(
      `SELECT id, status, mobile, language FROM customer.customer WHERE id = $1`,
      [m.customerId],
    )
  ).rows[0];
  if (!c) throw new DomainError('NOT_FOUND', 'customer not found');
  const purpose = (
    await tx.query<{ required_for_service: boolean; status: string }>(`SELECT required_for_service, status FROM customer.consent_purpose WHERE code = $1`, [
      m.purpose,
    ])
  ).rows[0];
  if (!purpose || purpose.status !== 'ACTIVE')
    throw new DomainError('VALIDATION_FAILED', 'purpose: is not an active consent purpose', {
      errors: [{ field: 'purpose', message: 'is not an active consent purpose' }],
    });
  let reason: string | null = null;
  let notBefore = m.notBefore ?? new Date();
  const lang = c.language;
  let body: string;
  let usedLang: string;
  let templateVersionId: string | null = null;
  if (m.templateVars) {
    const r = await renderActiveTemplate(tx, { key: m.templateKey, channel: m.channel, purpose: m.purpose, language: lang, values: m.templateVars });
    body = r.body;
    usedLang = r.language;
    templateVersionId = r.versionId;
  } else {
    if (!m.bodies)
      throw new DomainError('VALIDATION_FAILED', 'bodies: give the texts or templateVars', {
        errors: [{ field: 'bodies', message: 'is required without templateVars' }],
      });
    body = (lang === 'hi' ? m.bodies.hi : lang === 'mr' ? m.bodies.mr : null) ?? m.bodies.en;
    usedLang = body === m.bodies.en ? 'en' : lang;
  }
  if (c.status !== 'ACTIVE') reason = 'CUSTOMER_NOT_ACTIVE';
  else if (m.channel !== 'EMAIL' && !c.mobile) reason = 'NO_RECIPIENT';
  else if (m.channel === 'EMAIL') reason = 'NO_EMAIL_ADDRESS'; // customers have no e-mail address yet
  if (!reason) {
    const state = await consentState(tx, c.id, m.purpose, m.channel);
    if (state === 'WITHDRAWN') reason = 'CONSENT_WITHDRAWN';
    else if (state === 'NONE' && !purpose.required_for_service) reason = 'NO_CONSENT';
  }
  if (!reason && !WEEKLY_PURPOSES_EXEMPT.has(m.purpose) && !purpose.required_for_service) {
    const pref = await getPreference(tx, c.id);
    if (pref.preferredChannel && pref.preferredChannel !== m.channel) reason = 'CHANNEL_PREFERENCE';
    else if (pref.maxPerWeek !== null) {
      const sent = Number(
        (
          await tx.query<{ n: string }>(
            `SELECT count(*)::text AS n FROM comms.message WHERE customer_id = $1 AND status IN ('QUEUED','PROCESSING','SENT','UNKNOWN') AND purpose = $2 AND created_at > now() - interval '7 days'`,
            [c.id, m.purpose],
          )
        ).rows[0]!.n,
      );
      if (sent >= pref.maxPerWeek) reason = 'WEEKLY_LIMIT';
    }
    if (!reason && pref.quietStart && pref.quietEnd) notBefore = afterQuiet(notBefore, pref.quietStart, pref.quietEnd);
  }
  const id = uuidv7();
  await tx.query(
    `INSERT INTO comms.message (tenant_id, id, customer_id, channel, purpose, template_key, language, recipient, body, status, suppress_reason, source_type, source_id, dedupe_key, not_before, expires_at, template_version_id)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      id,
      c.id,
      m.channel,
      m.purpose,
      m.templateKey,
      usedLang,
      reason ? null : c.mobile,
      body,
      reason ? 'SUPPRESSED' : 'QUEUED',
      reason,
      m.sourceType ?? null,
      m.sourceId ?? null,
      m.dedupeKey ?? null,
      notBefore,
      m.expiresAt ?? null,
      templateVersionId,
    ],
  );
  return { id, status: reason ? 'SUPPRESSED' : 'QUEUED', reason, duplicate: false };
}

// ---- dispatch: claim -> send -> record ----------------------------------------------------------------------------------------------------------------------------------------
// A message moves QUEUED -> PROCESSING when ONE worker claims it, then to SENT / back to QUEUED (retry) / FAILED / UNKNOWN. The claim is committed BEFORE the provider is called, so
// two workers never send the same message, and a worker that dies mid-send leaves a PROCESSING row that `recoverStaleClaims` turns into UNKNOWN (never a blind second send).
// Delivery is at least once by design; exactly once is not claimed. The provider gets the message id as an idempotency key on every attempt.
interface Due {
  id: string;
  customer_id: string;
  channel: Channel;
  purpose: string;
  recipient: string | null;
  body: string;
  language: string;
  attempts: number;
}
export type InTx = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
export const SEND_TIMEOUT_MS = 15_000;
const redact = (s: string): string => s.replace(/\d{8,}/g, '[number]').slice(0, 300); // an error text must never carry a phone number

/** Takes the due messages: expired ones become EXPIRED, ones whose consent is gone become SUPPRESSED (checked again here), the rest become PROCESSING. */
async function claimDue(tx: Tx, limit: number): Promise<{ claimed: Due[]; suppressed: number; expired: number }> {
  const rows = (
    await tx.query<Due & { is_expired: boolean }>(
      `SELECT id, customer_id, channel, purpose, recipient, body, language, attempts, (expires_at IS NOT NULL AND expires_at <= clock_timestamp()) AS is_expired
         FROM comms.message WHERE status = 'QUEUED' AND not_before <= clock_timestamp() ORDER BY not_before, id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    )
  ).rows;
  const out = { claimed: [] as Due[], suppressed: 0, expired: 0 };
  for (const m of rows) {
    if (m.is_expired) {
      await tx.query(`UPDATE comms.message SET status = 'EXPIRED', status_changed_at = now() WHERE id = $1`, [m.id]);
      out.expired++;
      continue;
    }
    const purpose = (
      await tx.query<{ required_for_service: boolean }>(`SELECT required_for_service FROM customer.consent_purpose WHERE code = $1`, [m.purpose])
    ).rows[0];
    // UC-248: an address on the channel's opt-out list is never contacted, whatever the consent says
    if (m.recipient && m.channel !== 'CALL') {
      const listed = await tx.query(`SELECT 1 FROM comms.opt_out WHERE channel = $1 AND lower(address) = lower($2) AND removed_at IS NULL`, [
        m.channel,
        m.recipient,
      ]);
      if (listed.rows.length) {
        await tx.query(`UPDATE comms.message SET status = 'SUPPRESSED', suppress_reason = 'OPTED_OUT', status_changed_at = now() WHERE id = $1`, [m.id]);
        out.suppressed++;
        continue;
      }
    }
    const state = await consentState(tx, m.customer_id, m.purpose, m.channel);
    if (state === 'WITHDRAWN' || (state === 'NONE' && !purpose?.required_for_service) || !m.recipient) {
      await tx.query(`UPDATE comms.message SET status = 'SUPPRESSED', suppress_reason = $2, status_changed_at = now() WHERE id = $1`, [
        m.id,
        state === 'WITHDRAWN' ? 'CONSENT_WITHDRAWN' : !m.recipient ? 'NO_RECIPIENT' : 'NO_CONSENT',
      ]);
      out.suppressed++;
      continue;
    }
    await tx.query(`UPDATE comms.message SET status = 'PROCESSING', claimed_at = now(), status_changed_at = now() WHERE id = $1`, [m.id]);
    out.claimed.push(m);
  }
  return out;
}

type ProviderResult = { ok: true; providerRef: string | null; delivery: string | null; ms: number } | { ok: false; error: unknown; ms: number };
/** The provider call. No answer within the timeout is an UNKNOWN outcome (the provider may have accepted it), not a plain failure. */
async function callProvider(sender: MessageSender, m: Due, timeoutMs: number): Promise<ProviderResult> {
  const t0 = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([
      sender.send({ id: m.id, channel: m.channel, recipient: m.recipient as string, body: m.body, language: m.language, idempotencyKey: m.id }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ProviderError('UNKNOWN', `provider did not answer within ${Math.round(timeoutMs / 1000)}s; the outcome is unknown`)),
          timeoutMs,
        );
      }),
    ]);
    return { ok: true, providerRef: r.providerRef, delivery: r.delivery ?? null, ms: Date.now() - t0 };
  } catch (error) {
    return { ok: false, error, ms: Date.now() - t0 };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Writes the attempt row and moves the message to its next state. */
async function recordOutcome(tx: Tx, m: Due, provider: string, res: ProviderResult): Promise<'SENT' | 'QUEUED' | 'FAILED' | 'UNKNOWN'> {
  const attemptNo = m.attempts + 1;
  const attempt = (outcome: string, errorClass: string | null, error: string | null, ref: string | null) =>
    tx.query(
      `INSERT INTO comms.delivery_attempt (tenant_id, id, message_id, attempt_no, provider, outcome, error_class, error, provider_ref, latency_ms)
       VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [uuidv7(), m.id, attemptNo, provider, outcome, errorClass, error, ref, res.ms],
    );
  if (res.ok) {
    await attempt('ACCEPTED', null, null, res.providerRef);
    await tx.query(
      `UPDATE comms.message SET status = 'SENT', sent_at = now(), provider_ref = $2, attempts = attempts + 1, error = NULL, failure_class = NULL, claimed_at = NULL, status_changed_at = now(),
                                delivery_status = $3, delivered_at = CASE WHEN $3 = 'DELIVERED' THEN now() END WHERE id = $1`,
      [m.id, res.providerRef, res.delivery],
    );
    return 'SENT';
  }
  const kind = classify(res.error);
  const hint = res.error instanceof ProviderError ? res.error.retryAfterSeconds : undefined;
  const d = decideAfterFailure(kind, attemptNo, hint);
  const text = redact(String((res.error as Error)?.message ?? res.error));
  await attempt(kind === 'PERMANENT' ? 'REJECTED' : kind === 'UNKNOWN' ? 'UNKNOWN' : 'TRANSIENT_FAILURE', kind, text, null);
  await tx.query(
    `UPDATE comms.message SET status = $2, attempts = attempts + 1, error = $3, failure_class = $4, claimed_at = NULL, status_changed_at = now(),
                              not_before = CASE WHEN $5::int IS NULL THEN not_before ELSE now() + ($5::int * interval '1 second') END WHERE id = $1`,
    [m.id, d.status, text, d.failureClass, d.delaySeconds],
  );
  // UC-248: a hard bounce that ends the retries also puts the address on the opt-out list for good
  if (d.status === 'FAILED' && m.recipient && m.channel !== 'CALL' && isHardBounce(text))
    await tx.query(
      `INSERT INTO comms.opt_out (tenant_id, id, channel, address, reason) VALUES (shared.current_tenant(), $1, $2, $3, 'HARD_BOUNCE') ON CONFLICT DO NOTHING`,
      [uuidv7(), m.channel, m.recipient],
    );
  return d.status;
}

/**
 * Sends what is due inside the caller's transaction (the original entry point, kept for the API and the tests). Consent is checked AGAIN here, so a withdrawal made after the message
 * was queued stops it (UC-147). A failure is classified (see domain/delivery.ts): permanent = FAILED at once, transient = retried with growing waits and FAILED after the last attempt,
 * unknown = UNKNOWN for an operator. For the worker use `dispatchReliable`, which does not hold the transaction open while the provider is called.
 */
export async function dispatchQueued(
  tx: Tx,
  sender: MessageSender | null,
  limit = 50,
): Promise<{ sent: number; failed: number; suppressed: number; waiting: number }> {
  const out = { sent: 0, failed: 0, suppressed: 0, waiting: 0 };
  if (!sender) {
    out.waiting = Number(
      (
        await tx.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM (SELECT 1 FROM comms.message WHERE status = 'QUEUED' AND not_before <= clock_timestamp() LIMIT $1) q`,
          [limit],
        )
      ).rows[0]!.n,
    );
    return out;
  }
  const c = await claimDue(tx, limit);
  out.suppressed = c.suppressed;
  for (const m of c.claimed) {
    const res = await callProvider(sender, m, SEND_TIMEOUT_MS);
    const next = await recordOutcome(tx, m, sender.name ?? 'unknown', res);
    if (next === 'SENT') out.sent++;
    else out.failed++;
  }
  return out;
}

/** The worker's dispatch: claim in one short transaction, call the provider with no transaction open, record the result in another. Safe to run in several workers at once. */
export async function dispatchReliable(
  inTx: InTx,
  sender: MessageSender,
  opts: { limit?: number; timeoutMs?: number } = {},
): Promise<{ sent: number; failed: number; unknown: number; suppressed: number; expired: number }> {
  const c = await inTx((tx) => claimDue(tx, opts.limit ?? 50));
  const out = { sent: 0, failed: 0, unknown: 0, suppressed: c.suppressed, expired: c.expired };
  for (const m of c.claimed) {
    const res = await callProvider(sender, m, opts.timeoutMs ?? SEND_TIMEOUT_MS);
    const next = await inTx((tx) => recordOutcome(tx, m, sender.name ?? 'unknown', res));
    if (next === 'SENT') out.sent++;
    else if (next === 'UNKNOWN') out.unknown++;
    else out.failed++;
  }
  return out;
}

/** Messages claimed long ago by a worker that never reported back. The provider may or may not have them, so they become UNKNOWN; nothing is sent again by this call. */
export async function recoverStaleClaims(tx: Tx, olderThanSeconds = STALE_CLAIM_SECONDS): Promise<number> {
  const rows = (
    await tx.query<{ id: string; attempts: number }>(
      `SELECT id, attempts FROM comms.message WHERE status = 'PROCESSING' AND claimed_at < clock_timestamp() - ($1::int * interval '1 second') ORDER BY claimed_at FOR UPDATE SKIP LOCKED`,
      [olderThanSeconds],
    )
  ).rows;
  for (const m of rows) {
    await tx.query(
      `INSERT INTO comms.delivery_attempt (tenant_id, id, message_id, attempt_no, provider, outcome, error_class, error)
       VALUES (shared.current_tenant(), $1,$2,$3,'unknown','UNKNOWN','UNKNOWN','worker stopped while sending; outcome unknown')`,
      [uuidv7(), m.id, m.attempts + 1],
    );
    await tx.query(
      `UPDATE comms.message SET status = 'UNKNOWN', failure_class = 'UNKNOWN', attempts = attempts + 1, claimed_at = NULL, status_changed_at = now(), error = 'worker stopped while sending; outcome unknown' WHERE id = $1`,
      [m.id],
    );
  }
  if (rows.length) await writeAudit(tx, { action: 'comms.message.stale_recovered', targetType: 'comms.message', detail: { count: rows.length } });
  return rows.length;
}

/** An operator settles an UNKNOWN message. RETRY accepts the risk of a duplicate message; MARK_SENT says the provider did get it; FAIL gives up. A note is required and audited. */
export async function resolveUnknown(tx: Tx, id: string, action: 'RETRY' | 'MARK_SENT' | 'FAIL', note: string): Promise<void> {
  if (note.trim().length < 3) throw new DomainError('VALIDATION_FAILED', 'note: explain the decision', { errors: [{ field: 'note', message: 'is required' }] });
  const to = action === 'RETRY' ? 'QUEUED' : action === 'MARK_SENT' ? 'SENT' : 'FAILED';
  const r = await tx.query(
    `UPDATE comms.message SET status = $2, status_changed_at = now(), not_before = CASE WHEN $2 = 'QUEUED' THEN now() ELSE not_before END,
                              sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE sent_at END, failure_class = CASE WHEN $2 = 'QUEUED' THEN NULL ELSE failure_class END
      WHERE id = $1 AND status = 'UNKNOWN' RETURNING id`,
    [id, to],
  );
  if (r.rows.length === 0) throw new DomainError('INVALID_TRANSITION', 'only a message in the UNKNOWN state can be resolved');
  await writeAudit(tx, { action: 'comms.message.resolve_unknown', targetType: 'comms.message', targetId: id, detail: { action, note: note.slice(0, 200) } });
}

/** Stops a message that has not been picked up yet. A message already PROCESSING or SENT cannot be taken back. */
export async function cancelMessage(tx: Tx, id: string): Promise<void> {
  const r = await tx.query(`UPDATE comms.message SET status = 'CANCELLED', status_changed_at = now() WHERE id = $1 AND status = 'QUEUED' RETURNING id`, [id]);
  if (r.rows.length === 0) throw new DomainError('INVALID_TRANSITION', 'only a queued message can be cancelled');
  await writeAudit(tx, { action: 'comms.message.cancel', targetType: 'comms.message', targetId: id });
}

export interface DeliveryAttemptView {
  attemptNo: number;
  provider: string;
  outcome: string;
  errorClass: string | null;
  error: string | null;
  providerRef: string | null;
  latencyMs: number | null;
  at: string;
}
export async function listAttempts(tx: Tx, messageId: string): Promise<DeliveryAttemptView[]> {
  const r = await tx.query(
    `SELECT attempt_no, provider, outcome, error_class, error, provider_ref, latency_ms, created_at FROM comms.delivery_attempt WHERE message_id = $1 ORDER BY attempt_no`,
    [messageId],
  );
  return r.rows.map((x) => ({
    attemptNo: x.attempt_no,
    provider: x.provider,
    outcome: x.outcome,
    errorClass: x.error_class ?? null,
    error: x.error ?? null,
    providerRef: x.provider_ref ?? null,
    latencyMs: x.latency_ms ?? null,
    at: new Date(x.created_at).toISOString(),
  }));
}

export async function listMessages(tx: Tx, f: { customerId?: string; status?: string; purpose?: string; limit?: number } = {}): Promise<MessageView[]> {
  const p: unknown[] = [];
  const w: string[] = [];
  for (const [k, col] of [
    ['customerId', 'customer_id::text'],
    ['status', 'status'],
    ['purpose', 'purpose'],
  ] as const)
    if (f[k]) {
      p.push(f[k]);
      w.push(`${col} = $${p.length}`);
    }
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const r = await tx.query(
    `SELECT id, customer_id, channel, purpose, template_key, language, status, suppress_reason, error, attempts, not_before, created_at, sent_at, delivery_status FROM comms.message ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY created_at DESC, id DESC LIMIT $${p.length}`,
    p,
  );
  return r.rows.map((x) => ({
    id: x.id,
    customerId: x.customer_id,
    channel: x.channel,
    purpose: x.purpose,
    templateKey: x.template_key,
    language: x.language,
    status: x.status,
    suppressReason: x.suppress_reason,
    error: x.error,
    attempts: x.attempts,
    notBefore: new Date(x.not_before).toISOString(),
    createdAt: new Date(x.created_at).toISOString(),
    sentAt: x.sent_at ? new Date(x.sent_at).toISOString() : null,
    deliveryStatus: x.delivery_status ?? null,
  }));
}
export async function deliverySummary(tx: Tx): Promise<Record<string, number>> {
  const r = await tx.query<{ status: string; n: string }>(`SELECT status, count(*)::text AS n FROM comms.message GROUP BY status`);
  return Object.fromEntries(r.rows.map((x) => [x.status, Number(x.n)]));
}

// ---- opt-out (UC-147: reply keyword or link) ------------------------------------------------------------------------------------------------------------------------------------
const STOP_WORDS = new Set(['STOP', 'UNSUBSCRIBE', 'STOPALL', 'CANCEL', 'END', 'QUIT', 'OPTOUT']);
export const isStopKeyword = (text: string): boolean => STOP_WORDS.has(text.trim().toUpperCase());
async function withdrawPromotional(tx: Tx, customerId: string, source: 'OPT_OUT_KEYWORD' | 'OPT_OUT_LINK'): Promise<void> {
  const channels = ['SMS', 'WHATSAPP', 'EMAIL', 'CALL'] as const;
  await setConsents(tx, customerId, { consents: channels.map((channel) => ({ purpose: 'PROMOTIONAL', channel, granted: false, source })) });
  // anything promotional still waiting is dropped on the spot
  await tx.query(
    `UPDATE comms.message SET status = 'SUPPRESSED', suppress_reason = 'CONSENT_WITHDRAWN' WHERE customer_id = $1 AND status = 'QUEUED' AND purpose <> 'TRANSACTIONAL'`,
    [customerId],
  );
}
/** A reply from a mobile number. STOP-type words withdraw every promotional consent of the customer(s) on that number. Returns how many customers were affected. */
export async function handleInboundReply(tx: Tx, mobile: string, text: string): Promise<{ withdrawn: number }> {
  if (!isStopKeyword(text)) return { withdrawn: 0 };
  const ids = (await tx.query<{ id: string }>(`SELECT id FROM customer.customer WHERE mobile = $1 AND status = 'ACTIVE'`, [mobile])).rows;
  for (const c of ids) await withdrawPromotional(tx, c.id, 'OPT_OUT_KEYWORD');
  if (ids.length) await writeAudit(tx, { action: 'comms.opt_out.keyword', targetType: 'customer.customer', detail: { customers: ids.length } });
  return { withdrawn: ids.length };
}
/** The opt-out link of a customer: a signed token, no login. */
export function optOutToken(secret: string, tenantId: string, customerId: string): string {
  const body = `${tenantId}.${customerId}`;
  return `${body}.${createHmac('sha256', secret).update(`optout:${body}`).digest('base64url')}`;
}
export function readOptOutToken(secret: string, token: string): { tenantId: string; customerId: string } | null {
  const [tenantId, customerId, sig] = token.split('.');
  if (!tenantId || !customerId || !sig) return null;
  const want = createHmac('sha256', secret).update(`optout:${tenantId}.${customerId}`).digest('base64url');
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)) ? { tenantId, customerId } : null;
}
export async function applyOptOutLink(tx: Tx, customerId: string): Promise<void> {
  await withdrawPromotional(tx, customerId, 'OPT_OUT_LINK');
  await writeAudit(tx, { action: 'comms.opt_out.link', targetType: 'customer.customer', targetId: customerId });
}

// ---- consumers: M08 events and the greeting job -> messages ---------------------------------------------------------------------------------------------------------------------------
/**
 * Reads the CRM events that have not been handled yet (tracked in shared.processed_event under this consumer's name, so a repeat run does nothing twice) and queues the customer messages
 * they call for: a resolved complaint notifies the customer (UC-151), a confirmed booking confirms it (UC-343). Both are service messages.
 */
export async function processCrmEvents(tx: Tx, limit = 100): Promise<{ handled: number; queued: number }> {
  const consumer = 'comms.crm';
  const ev = (
    await tx.query<{ id: string; event_type: string; payload: Record<string, string> }>(
      `SELECT o.id, o.event_type, o.payload FROM shared.outbox_message o WHERE o.event_type IN ('ComplaintResolved','BookingConfirmed')
        AND NOT EXISTS (SELECT 1 FROM shared.processed_event p WHERE p.consumer = $1 AND p.event_id = o.id) ORDER BY o.created_at LIMIT $2`,
      [consumer, limit],
    )
  ).rows;
  let queued = 0;
  for (const e of ev) {
    if (e.event_type === 'ComplaintResolved' && e.payload.customerId) {
      const r = await enqueueMessage(tx, {
        customerId: e.payload.customerId,
        purpose: 'TRANSACTIONAL',
        channel: 'SMS',
        templateKey: 'complaint.resolved',
        bodies: {
          en: `Your complaint ${e.payload.ticketNo} has been resolved. Please contact the shop if the problem continues.`,
          hi: `आपकी शिकायत ${e.payload.ticketNo} का समाधान हो गया है। समस्या बनी रहे तो दुकान से संपर्क करें।`,
          mr: `तुमची तक्रार ${e.payload.ticketNo} सोडवली आहे. समस्या कायम राहिल्यास दुकानाशी संपर्क करा.`,
        },
        sourceType: 'Complaint',
        sourceId: e.payload.complaintId as string,
        dedupeKey: `complaint-resolved:${e.id}`,
      });
      if (r.status === 'QUEUED') queued++;
    } else if (e.event_type === 'BookingConfirmed' && e.payload.customerId) {
      const when = new Date(e.payload.startsAt as string);
      const r = await enqueueMessage(tx, {
        customerId: e.payload.customerId,
        purpose: 'TRANSACTIONAL',
        channel: 'SMS',
        templateKey: 'booking.confirmed',
        bodies: {
          en: `Your consultation is confirmed for ${when.toISOString().slice(0, 10)} at ${istTime(when)} IST.`,
          hi: `आपका परामर्श ${when.toISOString().slice(0, 10)} को ${istTime(when)} बजे (IST) तय हो गया है।`,
          mr: `तुमचा सल्ला ${when.toISOString().slice(0, 10)} रोजी ${istTime(when)} वाजता (IST) निश्चित झाला आहे.`,
        },
        sourceType: 'Booking',
        sourceId: e.payload.bookingId as string,
        dedupeKey: `booking-confirmed:${e.id}`,
      });
      if (r.status === 'QUEUED') queued++;
    }
    await tx.query(`INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT DO NOTHING`, [
      consumer,
      e.id,
    ]);
  }
  return { handled: ev.length, queued };
}
/** The greeting job (UC-155): everyone M08 says is due a greeting today becomes a message; consent and preferences are applied again by `enqueueMessage`. Safe to run twice a day. */
export async function runGreetingJob(
  tx: Tx,
  onDate?: string,
): Promise<{ onDate: string; due: number; queued: number; suppressed: number; skippedNoConsent: number }> {
  const g = await dueGreetings(tx, onDate);
  let queued = 0;
  let suppressed = 0;
  for (const d of g.due) {
    const r = await enqueueMessage(tx, {
      customerId: d.customerId,
      purpose: 'PROMOTIONAL',
      channel: d.channel,
      templateKey: `greeting:${d.ruleName}`.slice(0, 60),
      bodies: { en: d.body, ...(d.language === 'hi' ? { hi: d.body } : {}), ...(d.language === 'mr' ? { mr: d.body } : {}) },
      sourceType: 'GreetingRule',
      sourceId: d.ruleId,
      dedupeKey: d.dedupeKey,
    });
    if (r.duplicate) continue;
    if (r.status === 'QUEUED') queued++;
    else suppressed++;
  }
  return { onDate: g.onDate, due: g.due.length, queued, suppressed, skippedNoConsent: g.skippedNoConsent };
}

/** Logs a message whose text must never be stored (a sign-in code): the row says it happened and how it ended, the body is a placeholder. */
export async function recordUnstoredDelivery(
  tx: Tx,
  p: { customerId: string; channel: Channel; purpose: string; templateKey: string; ok: boolean; error?: string },
): Promise<void> {
  await tx.query(
    `INSERT INTO comms.message (tenant_id, id, customer_id, channel, purpose, template_key, language, body, status, error, sent_at, attempts) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,'en','[not stored]',$6,$7, CASE WHEN $6 = 'SENT' THEN now() END, 1)`,
    [uuidv7(), p.customerId, p.channel, p.purpose, p.templateKey, p.ok ? 'SENT' : 'FAILED', p.error ?? null],
  );
}

/** Delivery state of the given messages (id -> status, reason, error, attempts, sent time): lets other modules show their delivery log without reading comms tables. */
export async function messagesByIds(
  tx: Tx,
  ids: string[],
): Promise<Map<string, { status: string; channel: string; suppressReason: string | null; error: string | null; attempts: number; sentAt: string | null }>> {
  const out = new Map<
    string,
    { status: string; channel: string; suppressReason: string | null; error: string | null; attempts: number; sentAt: string | null }
  >();
  if (ids.length === 0) return out;
  const r = await tx.query(`SELECT id::text, status, channel, suppress_reason, error, attempts, sent_at FROM comms.message WHERE id = ANY($1::uuid[])`, [ids]);
  for (const x of r.rows)
    out.set(x.id, {
      status: x.status,
      channel: x.channel,
      suppressReason: x.suppress_reason,
      error: x.error,
      attempts: x.attempts,
      sentAt: x.sent_at ? new Date(x.sent_at).toISOString() : null,
    });
  return out;
}
