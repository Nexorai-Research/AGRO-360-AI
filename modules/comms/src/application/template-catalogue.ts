import { uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { EVENT_SCHEMAS, pickTemplate, renderTemplate, sendBlock, validateTemplate } from '../domain/templates.ts';
import type { StoredTemplate } from '../domain/templates.ts';
import { assertId, invalid, iso, notFound, obj } from './common.ts';

// UC-241 message templates. One row per version: editing creates the next DRAFT version and the approved one keeps being used until the new one is approved (then it is retired). A
// WhatsApp template also carries the provider's approval status; a message with a template that is not fully approved is blocked with a clear reason.

export interface TemplateView extends StoredTemplate {
  providerTemplateId: string | null;
  providerNote: string | null;
  approvedAt: string | null;
  createdAt: string;
}
const COLS = `id, event_key, channel, language, version, subject, body, status, provider_template_id, provider_status, provider_note, approved_at, created_at`;
const view = (r: Record<string, unknown>): TemplateView => ({
  id: r.id as string,
  eventKey: r.event_key as string,
  channel: r.channel as string,
  language: r.language as string,
  version: r.version as number,
  subject: (r.subject as string | null) ?? null,
  body: r.body as string,
  status: r.status as string,
  providerTemplateId: (r.provider_template_id as string | null) ?? null,
  providerStatus: r.provider_status as string,
  providerNote: (r.provider_note as string | null) ?? null,
  approvedAt: iso(r.approved_at),
  createdAt: iso(r.created_at)!,
});

export async function listTemplates(tx: Tx, f: { eventKey?: string; channel?: string; language?: string; status?: string } = {}): Promise<TemplateView[]> {
  const w: string[] = [];
  const p: unknown[] = [];
  for (const [col, v] of [
    ['event_key', f.eventKey],
    ['channel', f.channel],
    ['language', f.language],
    ['status', f.status],
  ] as const)
    if (v) {
      p.push(v);
      w.push(`${col} = $${p.length}`);
    }
  const r = await tx.query(
    `SELECT ${COLS} FROM comms.message_template ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY event_key, channel, language, version DESC LIMIT 500`,
    p,
  );
  return r.rows.map(view);
}
export async function getTemplate(tx: Tx, id: string): Promise<TemplateView> {
  assertId(id, 'id');
  const r = await tx.query(`SELECT ${COLS} FROM comms.message_template WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('template');
  return view(r.rows[0]);
}

/** A new template (version 1) or, when the same event / channel / language exists, its next DRAFT version. */
export async function createTemplate(tx: Tx, body: unknown): Promise<TemplateView> {
  const b = obj(body);
  const input = {
    eventKey: String(b.eventKey ?? ''),
    channel: String(b.channel ?? ''),
    language: String(b.language ?? 'en'),
    subject: typeof b.subject === 'string' && b.subject.trim() ? b.subject.trim() : null,
    body: typeof b.body === 'string' ? b.body : '',
  };
  const errs = validateTemplate(input);
  if (errs.length) throw invalid(errs);
  const prev = (
    await tx.query<{ v: number }>(
      `SELECT coalesce(max(version), 0)::int AS v FROM comms.message_template WHERE event_key = $1 AND channel = $2 AND language = $3`,
      [input.eventKey, input.channel, input.language],
    )
  ).rows[0]!;
  const draft = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM comms.message_template WHERE event_key = $1 AND channel = $2 AND language = $3 AND status = 'DRAFT'`,
    [input.eventKey, input.channel, input.language],
  );
  if (Number(draft.rows[0]!.n) > 0) throw invalid([{ field: 'eventKey', message: 'a draft of this template already exists; edit or approve it first' }]);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO comms.message_template (tenant_id, id, event_key, channel, language, version, subject, body, status, provider_status, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, 'DRAFT', $8, $9)`,
    [
      id,
      input.eventKey,
      input.channel,
      input.language,
      prev.v + 1,
      input.subject,
      input.body,
      input.channel === 'WHATSAPP' ? 'PENDING' : 'NOT_REQUIRED',
      tx.ctx.actorId,
    ],
  );
  await writeAudit(tx, {
    action: 'comms.template.create',
    targetType: 'comms.message_template',
    targetId: id,
    detail: { eventKey: input.eventKey, channel: input.channel, language: input.language, version: prev.v + 1 },
  });
  return getTemplate(tx, id);
}

/** Edits a DRAFT in place. An approved template is never edited: create the next version instead. */
export async function updateDraft(tx: Tx, id: string, body: unknown): Promise<TemplateView> {
  const t = await getTemplate(tx, id);
  if (t.status !== 'DRAFT') throw invalid([{ field: 'status', message: 'only a draft can be edited; create a new version of an approved template' }]);
  const b = obj(body);
  const next = {
    eventKey: t.eventKey,
    channel: t.channel,
    language: t.language,
    subject: b.subject === undefined ? t.subject : typeof b.subject === 'string' && b.subject.trim() ? b.subject.trim() : null,
    body: typeof b.body === 'string' ? b.body : t.body,
  };
  const errs = validateTemplate(next);
  if (errs.length) throw invalid(errs);
  await tx.query(`UPDATE comms.message_template SET subject = $2, body = $3 WHERE id = $1`, [id, next.subject, next.body]);
  await writeAudit(tx, { action: 'comms.template.edit', targetType: 'comms.message_template', targetId: id });
  return getTemplate(tx, id);
}

/** Approves a draft; the previous approved version of the same template is retired. A WhatsApp template stays unusable until the provider approves it too. */
export async function approveTemplate(tx: Tx, id: string): Promise<TemplateView> {
  const t = await getTemplate(tx, id);
  if (t.status !== 'DRAFT') throw invalid([{ field: 'status', message: 'only a draft can be approved' }]);
  await tx.query(`UPDATE comms.message_template SET status = 'RETIRED' WHERE event_key = $1 AND channel = $2 AND language = $3 AND status = 'APPROVED'`, [
    t.eventKey,
    t.channel,
    t.language,
  ]);
  await tx.query(`UPDATE comms.message_template SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [id, tx.ctx.actorId]);
  await writeAudit(tx, { action: 'comms.template.approve', targetType: 'comms.message_template', targetId: id, detail: { version: t.version } });
  return getTemplate(tx, id);
}
export async function retireTemplate(tx: Tx, id: string): Promise<TemplateView> {
  const t = await getTemplate(tx, id);
  if (t.status === 'RETIRED') return t;
  await tx.query(`UPDATE comms.message_template SET status = 'RETIRED' WHERE id = $1`, [id]);
  await writeAudit(tx, { action: 'comms.template.retire', targetType: 'comms.message_template', targetId: id });
  return getTemplate(tx, id);
}

/** Records the provider's decision on a WhatsApp template (UC-243): from the provider console or a webhook. */
export async function setProviderStatus(tx: Tx, id: string, body: unknown): Promise<TemplateView> {
  const t = await getTemplate(tx, id);
  if (t.channel !== 'WHATSAPP') throw invalid([{ field: 'channel', message: 'only a WhatsApp template has a provider approval' }]);
  const b = obj(body);
  if (!['PENDING', 'APPROVED', 'REJECTED'].includes(String(b.status))) throw invalid([{ field: 'status', message: 'must be PENDING, APPROVED or REJECTED' }]);
  const pid = typeof b.providerTemplateId === 'string' && b.providerTemplateId.trim() ? b.providerTemplateId.trim().slice(0, 120) : t.providerTemplateId;
  if (b.status === 'APPROVED' && !pid) throw invalid([{ field: 'providerTemplateId', message: 'is needed to mark the template approved by the provider' }]);
  await tx.query(`UPDATE comms.message_template SET provider_status = $2, provider_template_id = $3, provider_note = $4 WHERE id = $1`, [
    id,
    b.status,
    pid,
    typeof b.note === 'string' ? b.note.slice(0, 300) : null,
  ]);
  await writeAudit(tx, { action: 'comms.template.provider_status', targetType: 'comms.message_template', targetId: id, detail: { status: b.status } });
  return getTemplate(tx, id);
}

/** Renders a template with sample data (or the given values) without sending anything (UC-241 preview). */
export async function previewTemplate(
  tx: Tx,
  id: string,
  values?: unknown,
): Promise<{ subject: string | null; body: string; variables: Record<string, string | number> }> {
  const t = await getTemplate(tx, id);
  const sample: Record<string, string | number> = Object.fromEntries((EVENT_SCHEMAS[t.eventKey] ?? []).map((v) => [v, `<${v}>`]));
  const given = obj(values);
  for (const [k, v] of Object.entries(given)) if (k in sample && (typeof v === 'string' || typeof v === 'number')) sample[k] = v;
  const mode = t.channel === 'EMAIL' ? 'html' : 'text';
  try {
    return { subject: t.subject ? renderTemplate(t.subject, sample, 'text') : null, body: renderTemplate(t.body, sample, mode), variables: sample };
  } catch (e) {
    throw invalid([{ field: 'values', message: (e as Error).message }]);
  }
}

/**
 * The text to send for an event: the newest APPROVED template in the language (English when there is none), rendered with the values. Throws a clear error when no usable template
 * exists (UC-243: a template that is not approved blocks the message).
 */
export async function composeFromTemplate(
  tx: Tx,
  q: { eventKey: string; channel: string; language: string; values: Record<string, string | number> },
): Promise<{ templateId: string; subject: string | null; body: string }> {
  const all = (
    await tx.query(`SELECT ${COLS} FROM comms.message_template WHERE event_key = $1 AND channel = $2 AND status = 'APPROVED'`, [q.eventKey, q.channel])
  ).rows.map(view);
  const t = pickTemplate(all, q.eventKey, q.channel, q.language);
  if (!t) throw invalid([{ field: 'template', message: `no approved ${q.channel} template for ${q.eventKey}` }]);
  const block = sendBlock(t);
  if (block) throw invalid([{ field: 'template', message: `${q.eventKey} ${q.channel}: ${block}` }]);
  const mode = q.channel === 'EMAIL' ? 'html' : 'text';
  try {
    return { templateId: t.id, subject: t.subject ? renderTemplate(t.subject, q.values, 'text') : null, body: renderTemplate(t.body, q.values, mode) };
  } catch (e) {
    throw invalid([{ field: 'values', message: (e as Error).message }]);
  }
}
