import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { consentState, dueGreetings, getPreference, inQuietHours, setConsents } from '#customer';
import { MAX_ATTEMPTS, isHardBounce, isTransientError, retryDelayMinutes } from '../domain/delivery.ts';

// M14 Communications, the slice M08 needs: a message outbox that applies consent and communication preferences BEFORE anything is sent and again AT send time, opt-out by reply keyword or
// link, the delivery log, and the consumers that turn M08 events (complaint resolved, booking confirmed) and the greeting job into messages. The actual provider (SMS / WhatsApp / e-mail
// gateway) is a port: with none configured messages stay QUEUED and are reported as such, never marked sent.

export type Channel = 'SMS' | 'WHATSAPP' | 'EMAIL' | 'CALL';
export interface MessageSender {
  /** Sends one message; returns the provider's reference. Throwing marks the attempt as failed (retried, then FAILED). */
  send(m: { id: string; channel: Channel; recipient: string; body: string; language: string }): Promise<{ providerRef: string | null }>;
}
export interface EnqueueInput {
  customerId: string;
  purpose: string;
  channel: Channel;
  templateKey: string;
  bodies: { en: string; hi?: string | null; mr?: string | null };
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
  const body = (lang === 'hi' ? m.bodies.hi : lang === 'mr' ? m.bodies.mr : null) ?? m.bodies.en;
  const usedLang = body === m.bodies.en ? 'en' : lang;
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
            `SELECT count(*)::text AS n FROM comms.message WHERE customer_id = $1 AND status IN ('QUEUED','SENT') AND purpose = $2 AND created_at > now() - interval '7 days'`,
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
    `INSERT INTO comms.message (tenant_id, id, customer_id, channel, purpose, template_key, language, recipient, body, status, suppress_reason, source_type, source_id, dedupe_key, not_before)
     VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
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
    ],
  );
  return { id, status: reason ? 'SUPPRESSED' : 'QUEUED', reason, duplicate: false };
}

/**
 * Sends what is due. Consent is checked AGAIN here, so a withdrawal made after the message was queued stops it (UC-147: withdrawal stops promotional messages - at once, well inside 24 hours).
 * A failure is retried up to 3 times, 10 minutes apart, then the message is FAILED and the error is kept for the delivery log (UC-155: failed sends are logged).
 */
export async function dispatchQueued(
  tx: Tx,
  sender: MessageSender | null,
  limit = 50,
): Promise<{ sent: number; failed: number; suppressed: number; waiting: number }> {
  const out = { sent: 0, failed: 0, suppressed: 0, waiting: 0 };
  const rows = (
    await tx.query<{
      id: string;
      customer_id: string;
      channel: Channel;
      purpose: string;
      recipient: string | null;
      body: string;
      language: string;
      attempts: number;
    }>(
      `SELECT id, customer_id, channel, purpose, recipient, body, language, attempts FROM comms.message WHERE status = 'QUEUED' AND not_before <= clock_timestamp() ORDER BY not_before, id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    )
  ).rows;
  if (!sender) {
    out.waiting = rows.length;
    return out;
  }
  for (const m of rows) {
    const purpose = (
      await tx.query<{ required_for_service: boolean }>(`SELECT required_for_service FROM customer.consent_purpose WHERE code = $1`, [m.purpose])
    ).rows[0];
    // UC-248: an address on the channel's opt-out list is never contacted, whatever the consent says
    if (m.recipient && m.channel !== 'CALL') {
      const out1 = await tx.query(`SELECT 1 FROM comms.opt_out WHERE channel = $1 AND lower(address) = lower($2) AND removed_at IS NULL`, [
        m.channel,
        m.recipient,
      ]);
      if (out1.rows.length) {
        await tx.query(`UPDATE comms.message SET status = 'SUPPRESSED', suppress_reason = 'OPTED_OUT' WHERE id = $1`, [m.id]);
        out.suppressed++;
        continue;
      }
    }
    const state = await consentState(tx, m.customer_id, m.purpose, m.channel);
    if (state === 'WITHDRAWN' || (state === 'NONE' && !purpose?.required_for_service) || !m.recipient) {
      await tx.query(`UPDATE comms.message SET status = 'SUPPRESSED', suppress_reason = $2 WHERE id = $1`, [
        m.id,
        state === 'WITHDRAWN' ? 'CONSENT_WITHDRAWN' : !m.recipient ? 'NO_RECIPIENT' : 'NO_CONSENT',
      ]);
      out.suppressed++;
      continue;
    }
    try {
      const r = await sender.send({ id: m.id, channel: m.channel, recipient: m.recipient, body: m.body, language: m.language });
      await tx.query(`UPDATE comms.message SET status = 'SENT', sent_at = now(), provider_ref = $2, attempts = attempts + 1, error = NULL WHERE id = $1`, [
        m.id,
        r.providerRef,
      ]);
      out.sent++;
    } catch (e) {
      // D3403 section 6: retry only a transient failure, with backoff; a rejected number or template fails at once; a hard bounce also suppresses the address for good (UC-248)
      const msg = String((e as Error).message ?? e).slice(0, 300);
      const delay = isTransientError(msg) ? retryDelayMinutes(m.attempts + 1) : null;
      const last = delay === null || m.attempts + 1 >= MAX_ATTEMPTS;
      await tx.query(
        `UPDATE comms.message SET status = $2, attempts = attempts + 1, error = $3, failed_at = CASE WHEN $2 = 'FAILED' THEN now() ELSE failed_at END,
                not_before = now() + make_interval(mins => $4::int) WHERE id = $1`,
        [m.id, last ? 'FAILED' : 'QUEUED', msg, delay ?? 0],
      );
      if (last && m.recipient && m.channel !== 'CALL' && isHardBounce(msg))
        await tx.query(
          `INSERT INTO comms.opt_out (tenant_id, id, channel, address, reason) VALUES (shared.current_tenant(), $1, $2, $3, 'HARD_BOUNCE') ON CONFLICT DO NOTHING`,
          [uuidv7(), m.channel, m.recipient],
        );
      out.failed++;
    }
  }
  return out;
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
    `SELECT id, customer_id, channel, purpose, template_key, language, status, suppress_reason, error, attempts, not_before, created_at, sent_at FROM comms.message ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY created_at DESC, id DESC LIMIT $${p.length}`,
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
