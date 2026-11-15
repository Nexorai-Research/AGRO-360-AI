import { DomainError, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { renderTemplate, validateTemplate } from '../domain/template.ts';
import type { TemplateVariable } from '../domain/template.ts';

// Message templates (M14). A template has numbered versions; a version never changes (the database refuses it), so every message can say exactly which text it came from.
// Publishing a new version makes it the active one; sending uses the active version at the moment the message is created.

type Channel = 'SMS' | 'WHATSAPP' | 'EMAIL' | 'CALL';
export interface TemplateInput {
  key: string;
  channel: Channel;
  purpose: string;
  bodies: { en: string; hi?: string | null; mr?: string | null };
  variables: TemplateVariable[];
}
export interface TemplateView {
  id: string;
  key: string;
  channel: string;
  purpose: string;
  status: string;
  activeVersion: number | null;
}

/** Creates a template with its first version (version 1, active). */
export async function createTemplate(tx: Tx, i: TemplateInput): Promise<{ id: string; version: number }> {
  validateTemplate(i.bodies, i.variables);
  const purpose = (await tx.query(`SELECT 1 FROM customer.consent_purpose WHERE code = $1 AND status = 'ACTIVE'`, [i.purpose])).rows[0];
  if (!purpose)
    throw new DomainError('VALIDATION_FAILED', 'purpose: is not an active consent purpose', {
      errors: [{ field: 'purpose', message: 'is not an active consent purpose' }],
    });
  const id = uuidv7();
  const dup = (await tx.query(`SELECT 1 FROM comms.template WHERE key = $1 AND channel = $2`, [i.key, i.channel])).rows[0];
  if (dup) throw new DomainError('CONFLICT', 'a template with this key already exists for the channel');
  await tx.query(
    `INSERT INTO comms.template (tenant_id, id, key, channel, purpose, active_version, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,1,$5)`,
    [id, i.key, i.channel, i.purpose, tx.ctx.actorId],
  );
  await insertVersion(tx, id, 1, i.bodies, i.variables);
  await writeAudit(tx, { action: 'comms.template.create', targetType: 'comms.template', targetId: id, detail: { key: i.key, channel: i.channel, version: 1 } });
  return { id, version: 1 };
}

/** Adds a new version and makes it the active one. Earlier versions stay, so old messages keep pointing at the text they were sent with. */
export async function publishTemplateVersion(
  tx: Tx,
  templateId: string,
  p: { bodies: { en: string; hi?: string | null; mr?: string | null }; variables: TemplateVariable[] },
): Promise<{ version: number }> {
  validateTemplate(p.bodies, p.variables);
  const t = (await tx.query<{ status: string }>(`SELECT status FROM comms.template WHERE id = $1 FOR UPDATE`, [templateId])).rows[0];
  if (!t) throw new DomainError('NOT_FOUND', 'template not found');
  if (t.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', 'a retired template cannot get a new version');
  const next = Number(
    (await tx.query<{ v: string }>(`SELECT coalesce(max(version),0)+1 AS v FROM comms.template_version WHERE template_id = $1`, [templateId])).rows[0]!.v,
  );
  await insertVersion(tx, templateId, next, p.bodies, p.variables);
  await tx.query(`UPDATE comms.template SET active_version = $2 WHERE id = $1`, [templateId, next]);
  await writeAudit(tx, { action: 'comms.template.publish', targetType: 'comms.template', targetId: templateId, detail: { version: next } });
  return { version: next };
}

export async function retireTemplate(tx: Tx, templateId: string): Promise<void> {
  const r = await tx.query(`UPDATE comms.template SET status = 'RETIRED' WHERE id = $1 AND status = 'ACTIVE' RETURNING id`, [templateId]);
  if (r.rows.length === 0) throw new DomainError('NOT_FOUND', 'no active template with this id');
  await writeAudit(tx, { action: 'comms.template.retire', targetType: 'comms.template', targetId: templateId });
}

export async function listTemplates(tx: Tx): Promise<TemplateView[]> {
  const r = await tx.query(`SELECT id, key, channel, purpose, status, active_version FROM comms.template ORDER BY key, channel`);
  return r.rows.map((x) => ({ id: x.id, key: x.key, channel: x.channel, purpose: x.purpose, status: x.status, activeVersion: x.active_version ?? null }));
}

async function insertVersion(tx: Tx, templateId: string, version: number, bodies: object, variables: TemplateVariable[]): Promise<void> {
  await tx.query(
    `INSERT INTO comms.template_version (tenant_id, id, template_id, version, bodies, variables, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::jsonb,$5::jsonb,$6)`,
    [uuidv7(), templateId, version, JSON.stringify(bodies), JSON.stringify(variables), tx.ctx.actorId],
  );
}

/** The text a message is made from: the active version of the template, rendered in the recipient's language. Fails (before anything is queued) if the template is unknown, retired, for another purpose, or a required variable is missing. */
export async function renderActiveTemplate(
  tx: Tx,
  q: { key: string; channel: Channel; purpose: string; language: string; values: Record<string, string | number> },
): Promise<{ body: string; language: string; versionId: string }> {
  const t = (
    await tx.query<{ purpose: string; bodies: Record<string, string>; variables: TemplateVariable[]; vid: string }>(
      `SELECT t.purpose, v.bodies, v.variables, v.id AS vid FROM comms.template t JOIN comms.template_version v ON v.template_id = t.id AND v.version = t.active_version
        WHERE t.key = $1 AND t.channel = $2 AND t.status = 'ACTIVE'`,
      [q.key, q.channel],
    )
  ).rows[0];
  if (!t)
    throw new DomainError('VALIDATION_FAILED', 'templateKey: no active template with this key for the channel', {
      errors: [{ field: 'templateKey', message: 'no active template' }],
    });
  if (t.purpose !== q.purpose)
    throw new DomainError('VALIDATION_FAILED', 'purpose: does not match the purpose of the template', {
      errors: [{ field: 'purpose', message: 'does not match the template' }],
    });
  const r = renderTemplate(t.bodies, t.variables, q.values, q.language);
  return { ...r, versionId: t.vid };
}
