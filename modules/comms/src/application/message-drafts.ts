import { DomainError, UUID_RE, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { enqueueMessage } from './outbox.ts';
import type { Channel } from './outbox.ts';

// A message DRAFT (UC-267, UC-269): the text, the channel, the consent purpose and the audience (customer ids only). Nothing is sent and nothing is queued by making one. A DIFFERENT
// person QUEUES it, and queueing goes through enqueueMessage, so consent, quiet hours, the weekly cap and the preferred channel are checked per customer at that moment, not when the draft
// was written. Messages that are not allowed are SUPPRESSED with a reason (counted, never hidden). Sending itself stays with the provider port of M14; none is wired, so queued stays queued.

export type MessageDraftSource = 'MANUAL' | 'AI';
export interface MessageDraftView {
  id: string;
  name: string;
  channel: Channel;
  purpose: string;
  body: string;
  audience: string[];
  audienceSize: number;
  source: MessageDraftSource;
  sourceRef: string | null;
  status: 'DRAFT' | 'QUEUED' | 'DISCARDED';
  result: { queued: number; suppressed: number; reasons: Record<string, number> } | null;
  decisionNote: string | null;
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
}
const CHANNELS: readonly string[] = ['SMS', 'WHATSAPP', 'EMAIL', 'CALL'];
const COLS = `id, name, channel, purpose, body, audience, audience_size, source, source_ref, status, result, decision_note, created_by, created_at, decided_by, decided_at`;
const view = (r: Record<string, any>): MessageDraftView => ({
  id: r.id,
  name: r.name,
  channel: r.channel,
  purpose: r.purpose,
  body: r.body,
  audience: r.audience,
  audienceSize: r.audience_size,
  source: r.source,
  sourceRef: r.source_ref,
  status: r.status,
  result: r.result,
  decisionNote: r.decision_note,
  createdBy: r.created_by,
  createdAt: new Date(r.created_at).toISOString(),
  decidedBy: r.decided_by,
  decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
});
const fail = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

export async function getMessageDraft(tx: Tx, id: string): Promise<MessageDraftView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'message draft not found');
  const r = await tx.query(`SELECT ${COLS} FROM comms.message_draft WHERE id = $1`, [id]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'message draft not found');
  return view(r.rows[0]);
}
export async function listMessageDrafts(tx: Tx, f: { status?: string; limit?: number } = {}): Promise<MessageDraftView[]> {
  const r = await tx.query(`SELECT ${COLS} FROM comms.message_draft WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC, id LIMIT $2`, [
    f.status ?? null,
    Math.min(Math.max(f.limit ?? 100, 1), 500),
  ]);
  return r.rows.map(view);
}

export async function createMessageDraft(
  tx: Tx,
  body: unknown,
  origin: { source: MessageDraftSource; sourceRef?: string | null } = { source: 'MANUAL' },
): Promise<MessageDraftView> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw fail('body', 'must be an object');
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!['name', 'channel', 'purpose', 'body', 'customerIds'].includes(k)) throw fail(k, 'is not a known field');
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (name.length < 3 || name.length > 80) throw fail('name', '3 to 80 characters');
  if (typeof o.channel !== 'string' || !CHANNELS.includes(o.channel)) throw fail('channel', `one of ${CHANNELS.join(', ')}`);
  const text = typeof o.body === 'string' ? o.body.trim() : '';
  if (text.length < 1 || text.length > 600) throw fail('body', '1 to 600 characters');
  if (typeof o.purpose !== 'string' || o.purpose.length < 2 || o.purpose.length > 40) throw fail('purpose', 'is a consent purpose code');
  const ids = o.customerIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 500) throw fail('customerIds', '1 to 500 customers');
  if (!ids.every((x) => typeof x === 'string' && UUID_RE.test(x))) throw fail('customerIds', 'must be ids');
  const audience = [...new Set(ids as string[])];
  const purpose = await tx.query(`SELECT status FROM customer.consent_purpose WHERE code = $1`, [o.purpose]);
  if (!purpose.rows[0] || purpose.rows[0].status !== 'ACTIVE') throw fail('purpose', 'is not an active consent purpose');
  const known = await tx.query(`SELECT count(*)::int AS n FROM customer.customer WHERE id = ANY($1::uuid[])`, [audience]);
  if (known.rows[0]?.n !== audience.length) throw fail('customerIds', 'one or more customers do not exist');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO comms.message_draft (tenant_id, id, name, channel, purpose, body, audience, audience_size, source, source_ref, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
    [id, name, o.channel, o.purpose, text, JSON.stringify(audience), audience.length, origin.source, origin.sourceRef ?? null, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'comms.message_draft.create',
    targetType: 'comms.message_draft',
    targetId: id,
    detail: { channel: o.channel, purpose: o.purpose, size: audience.length, source: origin.source },
  });
  await writeOutbox(tx, {
    aggregateType: 'MessageDraft',
    aggregateId: id,
    eventType: 'MessageDrafted',
    payload: { draftId: id, source: origin.source, size: audience.length },
    aggregateVersion: 1,
  });
  return getMessageDraft(tx, id);
}

/** DRAFT -> QUEUED by a different person than the author. Each customer goes through enqueueMessage; the counts are kept on the draft. */
export async function queueMessageDraft(tx: Tx, id: string): Promise<MessageDraftView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'message draft not found');
  const h = await tx.query<{ status: string; created_by: string; audience: string[]; channel: Channel; purpose: string; body: string }>(
    `SELECT status, created_by::text, audience, channel, purpose, body FROM comms.message_draft WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const d = h.rows[0];
  if (!d) throw new DomainError('NOT_FOUND', 'message draft not found');
  if (d.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${d.status.toLowerCase()} message draft cannot be queued`);
  if (d.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL', 'a different person than the author must queue the message');
  let queued = 0;
  const reasons: Record<string, number> = {};
  for (const customerId of d.audience) {
    const m = await enqueueMessage(tx, {
      customerId,
      purpose: d.purpose,
      channel: d.channel,
      templateKey: 'DRAFT_MESSAGE',
      bodies: { en: d.body },
      sourceType: 'comms.message_draft',
      sourceId: id,
      dedupeKey: `message-draft:${id}:${customerId}`,
    });
    if (m.status === 'QUEUED') queued++;
    else {
      const why = m.reason ?? 'SUPPRESSED';
      reasons[why] = (reasons[why] ?? 0) + 1;
    }
  }
  const result = { queued, suppressed: d.audience.length - queued, reasons };
  await tx.query(`UPDATE comms.message_draft SET status = 'QUEUED', result = $2::jsonb, decided_by = $3, decided_at = now() WHERE id = $1`, [
    id,
    JSON.stringify(result),
    tx.ctx.actorId,
  ]);
  await writeAudit(tx, { action: 'comms.message_draft.queue', targetType: 'comms.message_draft', targetId: id, detail: result });
  return getMessageDraft(tx, id);
}

export async function discardMessageDraft(tx: Tx, id: string, body: unknown): Promise<MessageDraftView> {
  const o = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  for (const k of Object.keys(o)) if (k !== 'reason') throw fail(k, 'is not a known field');
  const reason = typeof o.reason === 'string' ? o.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) throw fail('reason', 'is required, 3 to 500 characters');
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'message draft not found');
  const h = await tx.query<{ status: string }>(`SELECT status FROM comms.message_draft WHERE id = $1 FOR UPDATE`, [id]);
  const d = h.rows[0];
  if (!d) throw new DomainError('NOT_FOUND', 'message draft not found');
  if (d.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${d.status.toLowerCase()} message draft cannot be discarded`);
  await tx.query(`UPDATE comms.message_draft SET status = 'DISCARDED', decision_note = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [
    id,
    reason,
    tx.ctx.actorId,
  ]);
  await writeAudit(tx, { action: 'comms.message_draft.discard', targetType: 'comms.message_draft', targetId: id, detail: { reason } });
  return getMessageDraft(tx, id);
}
