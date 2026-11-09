import { uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { advance, isHardBounce, maskRecipient, statusFromProvider } from '../domain/delivery-status.ts';
import type { MessageStatus } from '../domain/delivery-status.ts';
import { PROVIDER_CHANNELS } from '../domain/channels.ts';
import type { ProviderChannel } from '../domain/channels.ts';
import { assertId, invalid, iso, notFound, obj } from './common.ts';
import { handleInboundReply, isStopKeyword } from './outbox.ts';

// UC-248 delivery logs and opt-out handling, and the provider callbacks (UC-242 / 243) that update them. Every message is in the log with its status and times; the list shows masked
// recipients; a failed message can be sent again (it goes back through the consent check at send time); a hard bounce suppresses the address; a callback only moves a message forward and repeating
// one changes nothing.

export interface LogRow {
  id: string;
  channel: string;
  purpose: string;
  templateKey: string;
  recipient: string | null;
  status: string;
  suppressReason: string | null;
  error: string | null;
  attempts: number;
  cost: number | null;
  provider: string | null;
  campaignId: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
}
export async function listLogs(
  tx: Tx,
  f: { status?: string; channel?: string; campaignId?: string; q?: string; from?: string; to?: string; limit?: number; offset?: number } = {},
): Promise<{ items: LogRow[]; total: number }> {
  const w: string[] = [];
  const p: unknown[] = [];
  const bind = (v: unknown): string => (p.push(v), `$${p.length}`);
  if (f.status) w.push(`m.status = ${bind(f.status)}`);
  if (f.channel) w.push(`m.channel = ${bind(f.channel)}`);
  if (f.campaignId) w.push(`m.campaign_id = ${bind(assertId(f.campaignId, 'campaignId'))}`);
  if (f.from) w.push(`m.created_at >= ${bind(f.from)}::date`);
  if (f.to) w.push(`m.created_at < ${bind(f.to)}::date + 1`);
  // searchable by template, purpose, error and the customer's name; never by the full number (the list shows it masked)
  if (f.q)
    w.push(
      `(m.template_key ILIKE ${bind(`%${f.q.replace(/[%_]/g, '')}%`)} OR m.purpose ILIKE $${p.length} OR m.error ILIKE $${p.length} OR c.name ILIKE $${p.length})`,
    );
  const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const total = (
    await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM comms.message m JOIN customer.customer c ON c.tenant_id = m.tenant_id AND c.id = m.customer_id ${where}`,
      p,
    )
  ).rows[0]!.n;
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const r = await tx.query(
    `SELECT m.id, m.channel, m.purpose, m.template_key, m.recipient, m.status, m.suppress_reason, m.error, m.attempts, m.cost, m.provider, m.campaign_id, m.created_at, m.sent_at, m.delivered_at, m.read_at
       FROM comms.message m JOIN customer.customer c ON c.tenant_id = m.tenant_id AND c.id = m.customer_id ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT ${bind(limit)} OFFSET ${bind(Math.max(f.offset ?? 0, 0))}`,
    p,
  );
  return {
    total,
    items: r.rows.map((x) => ({
      id: x.id,
      channel: x.channel,
      purpose: x.purpose,
      templateKey: x.template_key,
      recipient: maskRecipient(x.recipient),
      status: x.status,
      suppressReason: x.suppress_reason,
      error: x.error,
      attempts: x.attempts,
      cost: x.cost === null ? null : Number(x.cost),
      provider: x.provider,
      campaignId: x.campaign_id,
      createdAt: iso(x.created_at)!,
      sentAt: iso(x.sent_at),
      deliveredAt: iso(x.delivered_at),
      readAt: iso(x.read_at),
    })),
  };
}

/** Puts a FAILED message back in the queue. It is not sent here: the next dispatch applies the consent, opt-out and quiet-hour rules again. */
export async function resendFailed(tx: Tx, id: string): Promise<{ id: string; status: string }> {
  assertId(id, 'id');
  const r = await tx.query(
    `UPDATE comms.message SET status = 'QUEUED', attempts = 0, error = NULL, failed_at = NULL, not_before = now() WHERE id = $1 AND status = 'FAILED' RETURNING id, status`,
    [id],
  );
  if (!r.rows[0]) {
    const ex = await tx.query<{ status: string }>(`SELECT status FROM comms.message WHERE id = $1`, [id]);
    if (!ex.rows[0]) throw notFound('message');
    throw invalid([{ field: 'status', message: `only a FAILED message can be sent again (this one is ${ex.rows[0].status})` }]);
  }
  await writeAudit(tx, { action: 'comms.message.resend', targetType: 'comms.message', targetId: id });
  return r.rows[0] as { id: string; status: string };
}

// ---- opt-out list ---------------------------------------------------------------------------------------------------------------------------------------------------------
export interface OptOutView {
  id: string;
  channel: string;
  address: string;
  reason: string;
  note: string | null;
  createdAt: string;
}
export async function listOptOuts(tx: Tx, f: { channel?: string; limit?: number } = {}): Promise<OptOutView[]> {
  const p: unknown[] = [];
  let w = `removed_at IS NULL`;
  if (f.channel) {
    p.push(f.channel);
    w += ` AND channel = $1`;
  }
  const r = await tx.query(
    `SELECT id, channel, address, reason, note, created_at FROM comms.opt_out WHERE ${w} ORDER BY created_at DESC LIMIT ${Math.min(Math.max(f.limit ?? 100, 1), 500)}`,
    p,
  );
  return r.rows.map((x) => ({
    id: x.id,
    channel: x.channel,
    address: maskRecipient(x.address)!,
    reason: x.reason,
    note: x.note,
    createdAt: iso(x.created_at)!,
  }));
}
export async function addOptOut(
  tx: Tx,
  body: unknown,
  reason: 'MANUAL' | 'KEYWORD' | 'LINK' | 'HARD_BOUNCE' = 'MANUAL',
): Promise<{ id: string; created: boolean }> {
  const b = obj(body);
  if (!(PROVIDER_CHANNELS as readonly string[]).includes(String(b.channel))) throw invalid([{ field: 'channel', message: 'must be SMS, WHATSAPP or EMAIL' }]);
  const address = typeof b.address === 'string' ? b.address.trim() : '';
  if (address.length < 3 || address.length > 150) throw invalid([{ field: 'address', message: 'a phone number or e-mail address is required' }]);
  const id = uuidv7();
  const r = await tx.query(
    `INSERT INTO comms.opt_out (tenant_id, id, channel, address, reason, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
    [id, b.channel, address, reason, typeof b.note === 'string' ? b.note.slice(0, 300) : null, tx.ctx.actorId],
  );
  if (r.rows[0]) await writeAudit(tx, { action: 'comms.opt_out.add', targetType: 'comms.opt_out', targetId: id, detail: { channel: b.channel, reason } });
  return { id: r.rows[0]?.id ?? id, created: r.rows.length > 0 };
}
/** Takes an address off the list. Needs the person's own request: it is recorded with a note, and consent for marketing still has to be granted again in M08. */
export async function removeOptOut(tx: Tx, id: string, note: unknown): Promise<{ removed: true }> {
  assertId(id, 'id');
  if (typeof note !== 'string' || note.trim().length < 5)
    throw invalid([{ field: 'note', message: 'say why (at least 5 characters), for example "customer asked in writing"' }]);
  const r = await tx.query(`UPDATE comms.opt_out SET removed_at = now(), note = $2 WHERE id = $1 AND removed_at IS NULL RETURNING id`, [
    id,
    note.trim().slice(0, 300),
  ]);
  if (!r.rows[0]) throw notFound('opt-out');
  await writeAudit(tx, { action: 'comms.opt_out.remove', targetType: 'comms.opt_out', targetId: id });
  return { removed: true };
}

// ---- provider callbacks ---------------------------------------------------------------------------------------------------------------------------------------------------
export interface DeliveryReport {
  providerRef: string;
  status: string;
  reason?: string;
  at?: string;
}
/** Applies delivery reports. Unknown references and unknown status words are counted, not failed (a provider may report on messages sent from elsewhere). */
export async function applyDeliveryReports(
  tx: Tx,
  provider: string,
  reports: readonly DeliveryReport[],
): Promise<{ updated: number; unchanged: number; unknown: number; suppressed: number }> {
  const out = { updated: 0, unchanged: 0, unknown: 0, suppressed: 0 };
  for (const rep of reports.slice(0, 500)) {
    const incoming = statusFromProvider(String(rep.status ?? ''));
    if (!incoming || typeof rep.providerRef !== 'string' || !rep.providerRef) {
      out.unknown++;
      continue;
    }
    const m = (
      await tx.query<{ id: string; status: MessageStatus; channel: string; recipient: string | null }>(
        `SELECT id, status, channel, recipient FROM comms.message WHERE provider_ref = $1 FOR UPDATE`,
        [rep.providerRef],
      )
    ).rows[0];
    if (!m) {
      out.unknown++;
      continue;
    }
    const next = advance(m.status, incoming);
    if (next === m.status) {
      out.unchanged++;
      continue;
    }
    const at = rep.at && !Number.isNaN(Date.parse(rep.at)) ? rep.at : null;
    await tx.query(
      `UPDATE comms.message SET status = $2, provider = coalesce(provider, $3),
              delivered_at = CASE WHEN $2 IN ('DELIVERED','READ') THEN coalesce(delivered_at, $4::timestamptz, now()) ELSE delivered_at END,
              read_at = CASE WHEN $2 = 'READ' THEN coalesce($4::timestamptz, now()) ELSE read_at END,
              failed_at = CASE WHEN $2 = 'FAILED' THEN coalesce($4::timestamptz, now()) ELSE failed_at END,
              error = CASE WHEN $2 = 'FAILED' THEN $5 ELSE error END
        WHERE id = $1`,
      [m.id, next, provider, at, typeof rep.reason === 'string' ? rep.reason.slice(0, 300) : null],
    );
    out.updated++;
    if (next === 'FAILED' && m.recipient && m.channel !== 'CALL' && rep.reason && isHardBounce(rep.reason)) {
      await addOptOut(tx, { channel: m.channel, address: m.recipient, note: 'hard bounce reported by the provider' }, 'HARD_BOUNCE');
      out.suppressed++;
    }
  }
  return out;
}

/** An inbound message from a customer. A stop word puts the address on the opt-out list for the channel at once and withdraws promotional consent in M08 (UC-243: opt-out respected immediately). */
export async function handleInbound(tx: Tx, channel: ProviderChannel, from: string, text: string): Promise<{ optedOut: boolean }> {
  if (!isStopKeyword(text)) return { optedOut: false };
  await addOptOut(tx, { channel, address: from, note: `reply: ${text.trim().slice(0, 20)}` }, 'KEYWORD');
  await handleInboundReply(tx, from, text);
  return { optedOut: true };
}
