import { DomainError, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { consentState } from '#customer';
import { planCampaign } from '../domain/alerts.ts';
import type { Candidate } from '../domain/alerts.ts';
import { renderTemplate, sendBlock } from '../domain/templates.ts';
import { assertId, invalid, iso, notFound, obj } from './common.ts';
import { getTemplate } from './template-catalogue.ts';
import { enqueueMessage } from './outbox.ts';
import type { Channel } from './outbox.ts';

// UC-247 bulk campaigns. The recipients are a customer segment (M08 UC-156, evaluated by the API and passed in). Only customers with an explicit grant for the purpose and channel, with an
// address, who are not on the opt-out list are included; the rest are counted by reason. A campaign larger than the approval size needs someone else to approve it. Sending goes in throttled
// batches, and every message still goes through the consent, opt-out and quiet-hour checks at send time, so a customer who withdraws after the plan is still not messaged.

/** Campaigns of more recipients than this need an approval by a second person (UC-247 validation). The franchise can change it later (setting pending, M14-OD-03). */
export const APPROVAL_THRESHOLD = 500;

export interface CampaignView {
  id: string;
  name: string;
  purpose: string;
  channel: string;
  templateId: string;
  segmentId: string | null;
  status: string;
  scheduledFor: string | null;
  eligible: number;
  excluded: Record<string, number>;
  estimatedCost: number;
  batchSize: number;
  createdAt: string;
  approvedAt: string | null;
  sentAt: string | null;
  version: number;
}
const COLS = `id, name, purpose, channel, template_id, segment_id, status, scheduled_for, eligible, excluded, estimated_cost, batch_size, created_at, approved_at, sent_at, version`;
const view = (r: Record<string, unknown>): CampaignView => ({
  id: r.id as string,
  name: r.name as string,
  purpose: r.purpose as string,
  channel: r.channel as string,
  templateId: r.template_id as string,
  segmentId: (r.segment_id as string | null) ?? null,
  status: r.status as string,
  scheduledFor: iso(r.scheduled_for),
  eligible: r.eligible as number,
  excluded: r.excluded as Record<string, number>,
  estimatedCost: Number(r.estimated_cost),
  batchSize: r.batch_size as number,
  createdAt: iso(r.created_at)!,
  approvedAt: iso(r.approved_at),
  sentAt: iso(r.sent_at),
  version: r.version as number,
});
export async function getCampaign(tx: Tx, id: string): Promise<CampaignView> {
  assertId(id, 'id');
  const r = await tx.query(`SELECT ${COLS} FROM comms.campaign WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('campaign');
  return view(r.rows[0]);
}
export async function listCampaigns(tx: Tx): Promise<CampaignView[]> {
  return (await tx.query(`SELECT ${COLS} FROM comms.campaign ORDER BY created_at DESC LIMIT 200`)).rows.map(view);
}

export interface Member {
  id: string;
  mobile: string | null;
}
/** Plans and stores a campaign as a draft. Nothing is sent. `previewOnly` returns the same plan without storing it (UC-247: preview the count of consented recipients and the cost). */
export async function createCampaign(
  tx: Tx,
  body: unknown,
  members: readonly Member[],
  opts: { previewOnly?: boolean; approvalThreshold?: number } = {},
): Promise<CampaignView | { eligible: number; excluded: Record<string, number>; estimatedCost: number; needsApproval: boolean; batches: number }> {
  const b = obj(body);
  const errs: { field: string; message: string }[] = [];
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (name.length < 2 || name.length > 100) errs.push({ field: 'name', message: 'is required (2 to 100 characters)' });
  const purpose = typeof b.purpose === 'string' ? b.purpose.trim().toUpperCase() : '';
  if (!purpose) errs.push({ field: 'purpose', message: 'is required (the consent purpose, for example PROMOTIONAL)' });
  if (!['SMS', 'WHATSAPP', 'EMAIL'].includes(String(b.channel))) errs.push({ field: 'channel', message: 'must be SMS, WHATSAPP or EMAIL' });
  const batchSize = b.batchSize === undefined ? 200 : Number(b.batchSize);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 2000) errs.push({ field: 'batchSize', message: 'must be a whole number from 1 to 2000' });
  const scheduledFor = b.scheduledFor === undefined || b.scheduledFor === null ? null : String(b.scheduledFor);
  if (scheduledFor && Number.isNaN(Date.parse(scheduledFor))) errs.push({ field: 'scheduledFor', message: 'must be a date and time' });
  if (typeof b.templateId !== 'string') errs.push({ field: 'templateId', message: 'is required' });
  if (errs.length) throw invalid(errs);

  const t = await getTemplate(tx, b.templateId as string);
  if (t.channel !== b.channel) throw invalid([{ field: 'templateId', message: `is a ${t.channel} template, the campaign channel is ${String(b.channel)}` }]);
  const block = sendBlock(t);
  if (block) throw invalid([{ field: 'templateId', message: block }]);
  const cfg = (
    await tx.query<{ enabled: boolean; cost_per_message: string }>(`SELECT enabled, cost_per_message FROM comms.channel_config WHERE channel = $1`, [b.channel])
  ).rows[0];
  if (!cfg || !cfg.enabled)
    throw invalid([{ field: 'channel', message: `${String(b.channel)} is not set up for this franchise, so a campaign cannot be planned on it` }]);

  const ids = members.map((m) => m.id);
  const opted = new Set<string>();
  if (ids.length) {
    const o = await tx.query<{ address: string }>(`SELECT lower(address) AS address FROM comms.opt_out WHERE channel = $1 AND removed_at IS NULL`, [b.channel]);
    for (const x of o.rows) opted.add(x.address);
  }
  const candidates: Candidate[] = [];
  for (const m of members) {
    const address = b.channel === 'EMAIL' ? null : m.mobile; // customers carry a mobile number; e-mail campaigns wait for an e-mail on the customer (M14-OD-05)
    candidates.push({
      customerId: m.id,
      hasAddress: !!address,
      optedOut: !!address && opted.has(address.toLowerCase()),
      consented: !!address && (await consentState(tx, m.id, purpose, b.channel as string)) === 'GRANTED',
    });
  }
  const plan = planCampaign(candidates, {
    costPerMessage: Number(cfg.cost_per_message),
    approvalThreshold: opts.approvalThreshold ?? APPROVAL_THRESHOLD,
    batchSize,
  });
  if (opts.previewOnly)
    return {
      eligible: plan.eligible.length,
      excluded: plan.excluded,
      estimatedCost: plan.estimatedCost,
      needsApproval: plan.needsApproval,
      batches: plan.batches,
    };

  const id = uuidv7();
  const variables = obj(b.variables);
  await tx.query(
    `INSERT INTO comms.campaign (tenant_id, id, name, purpose, channel, template_id, segment_id, status, scheduled_for, eligible, excluded, estimated_cost, batch_size, variables, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13::jsonb, $14)`,
    [
      id,
      name,
      purpose,
      b.channel,
      t.id,
      typeof b.segmentId === 'string' ? b.segmentId : null,
      plan.needsApproval ? 'PENDING_APPROVAL' : 'APPROVED',
      scheduledFor,
      plan.eligible.length,
      JSON.stringify(plan.excluded),
      plan.estimatedCost,
      batchSize,
      JSON.stringify(variables),
      tx.ctx.actorId,
    ],
  );
  for (const c of plan.eligible)
    await tx.query(`INSERT INTO comms.campaign_recipient (tenant_id, campaign_id, customer_id) VALUES (shared.current_tenant(), $1, $2)`, [id, c]);
  await writeAudit(tx, {
    action: 'comms.campaign.create',
    targetType: 'comms.campaign',
    targetId: id,
    detail: { eligible: plan.eligible.length, excluded: plan.excluded, needsApproval: plan.needsApproval },
  });
  return getCampaign(tx, id);
}

/** A second person approves a large campaign (the creator cannot approve their own). */
async function lockCampaign(tx: Tx, id: string): Promise<void> {
  assertId(id, 'id');
  await tx.query(`SELECT 1 FROM comms.campaign WHERE id = $1 FOR UPDATE`, [id]);
}
export async function approveCampaign(tx: Tx, id: string): Promise<CampaignView> {
  await lockCampaign(tx, id);
  const c = await getCampaign(tx, id);
  if (c.status !== 'PENDING_APPROVAL')
    throw invalid([{ field: 'status', message: `only a campaign waiting for approval can be approved (this one is ${c.status})` }]);
  const by = (await tx.query<{ created_by: string | null }>(`SELECT created_by FROM comms.campaign WHERE id = $1`, [id])).rows[0]!.created_by;
  if (by && tx.ctx.actorId === by) throw new DomainError('SELF_APPROVAL', 'a campaign needs to be approved by someone other than the person who prepared it');
  await tx.query(`UPDATE comms.campaign SET status = 'APPROVED', approved_by = $2, approved_at = now(), version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
  ]);
  await writeAudit(tx, { action: 'comms.campaign.approve', targetType: 'comms.campaign', targetId: id });
  return getCampaign(tx, id);
}
export async function cancelCampaign(tx: Tx, id: string): Promise<CampaignView> {
  await lockCampaign(tx, id);
  const c = await getCampaign(tx, id);
  if (['SENT', 'CANCELLED'].includes(c.status)) throw invalid([{ field: 'status', message: `a ${c.status} campaign cannot be cancelled` }]);
  await tx.query(`UPDATE comms.campaign SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await writeAudit(tx, { action: 'comms.campaign.cancel', targetType: 'comms.campaign', targetId: id });
  return getCampaign(tx, id);
}

/**
 * Sends the next batch of an approved campaign: one message per pending recipient, in the customer's language (English when the template has no translation), through the normal outbox.
 * Returns how many are left; call it again (or let the job do it) until none are. A scheduled campaign waits for its time.
 */
export async function sendCampaignBatch(tx: Tx, id: string): Promise<{ queued: number; suppressed: number; remaining: number; status: string }> {
  // a batch and a cancel (or a second batch) of the same campaign take turns, so a cancelled campaign is never switched back to SENDING / SENT
  await lockCampaign(tx, id);
  const c = await getCampaign(tx, id);
  if (!['APPROVED', 'SENDING'].includes(c.status))
    throw invalid([{ field: 'status', message: `a campaign must be approved before it is sent (this one is ${c.status})` }]);
  if (c.scheduledFor && Date.parse(c.scheduledFor) > Date.now())
    throw invalid([{ field: 'scheduledFor', message: `this campaign is scheduled for ${c.scheduledFor}` }]);
  const t = await getTemplate(tx, c.templateId);
  const block = sendBlock(t);
  if (block) throw invalid([{ field: 'templateId', message: block }]);
  const vars = obj((await tx.query<{ variables: unknown }>(`SELECT variables FROM comms.campaign WHERE id = $1`, [id])).rows[0]!.variables);
  const cost = Number(
    (await tx.query<{ c: string }>(`SELECT cost_per_message AS c FROM comms.channel_config WHERE channel = $1`, [c.channel])).rows[0]?.c ?? 0,
  );
  // the template in each language (the approved one); English is the fallback
  const langs = (
    await tx.query<{ id: string; language: string; body: string }>(
      `SELECT id, language, body FROM comms.message_template WHERE event_key = $1 AND channel = $2 AND status = 'APPROVED'`,
      [t.eventKey, t.channel],
    )
  ).rows;
  const body = (lang: string): string | null => (langs.find((x) => x.language === lang) ?? langs.find((x) => x.language === 'en'))?.body ?? null;
  const batch = (
    await tx.query<{ customer_id: string; name: string }>(
      `SELECT r.customer_id, cu.name FROM comms.campaign_recipient r JOIN customer.customer cu ON cu.tenant_id = r.tenant_id AND cu.id = r.customer_id
      WHERE r.campaign_id = $1 AND r.outcome = 'PENDING' ORDER BY r.customer_id LIMIT $2 FOR UPDATE OF r SKIP LOCKED`,
      [id, c.batchSize],
    )
  ).rows;
  const out = { queued: 0, suppressed: 0 };
  for (const m of batch) {
    const values = { ...(vars as Record<string, string | number>), customer_name: m.name };
    const render = (lang: string): string | null => {
      const raw = body(lang);
      return raw === null ? null : renderTemplate(raw, values as Record<string, string | number>, 'text');
    };
    let en: string | null;
    try {
      en = render('en');
    } catch (e) {
      throw invalid([{ field: 'variables', message: (e as Error).message }]);
    }
    if (en === null) throw invalid([{ field: 'templateId', message: 'the English template is needed as the fallback' }]);
    const r = await enqueueMessage(tx, {
      customerId: m.customer_id,
      purpose: c.purpose,
      channel: c.channel as Channel,
      templateKey: t.eventKey,
      bodies: { en, hi: render('hi'), mr: render('mr') },
      sourceType: 'campaign',
      sourceId: id,
      dedupeKey: `campaign:${id}:${m.customer_id}`,
      ...(c.scheduledFor ? { notBefore: new Date(c.scheduledFor) } : {}),
    });
    await tx.query(`UPDATE comms.message SET campaign_id = $2, template_id = $3, cost = $4 WHERE id = $1`, [r.id, id, t.id, cost]);
    await tx.query(`UPDATE comms.campaign_recipient SET outcome = $3, reason = $4, message_id = $5 WHERE campaign_id = $1 AND customer_id = $2`, [
      id,
      m.customer_id,
      r.status === 'QUEUED' ? 'QUEUED' : 'SUPPRESSED',
      r.reason,
      r.id,
    ]);
    if (r.status === 'QUEUED') out.queued++;
    else out.suppressed++;
  }
  const remaining = (
    await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM comms.campaign_recipient WHERE campaign_id = $1 AND outcome = 'PENDING'`, [id])
  ).rows[0]!.n;
  const status = remaining === 0 ? 'SENT' : 'SENDING';
  await tx.query(`UPDATE comms.campaign SET status = $2, sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE sent_at END, version = version + 1 WHERE id = $1`, [
    id,
    status,
  ]);
  await writeAudit(tx, { action: 'comms.campaign.batch', targetType: 'comms.campaign', targetId: id, detail: { ...out, remaining } });
  return { ...out, remaining, status };
}

/** The campaign report (UC-247 acceptance): recipients by outcome and messages by delivery status, with the cost so far. */
export async function campaignReport(
  tx: Tx,
  id: string,
): Promise<{
  campaign: CampaignView;
  recipients: Record<string, number>;
  messages: Record<string, number>;
  cost: number;
  suppressedReasons: Record<string, number>;
}> {
  const campaign = await getCampaign(tx, id);
  const rec = await tx.query<{ outcome: string; n: number }>(
    `SELECT outcome, count(*)::int AS n FROM comms.campaign_recipient WHERE campaign_id = $1 GROUP BY outcome`,
    [id],
  );
  const msg = await tx.query<{ status: string; n: number; cost: string }>(
    `SELECT status, count(*)::int AS n, coalesce(sum(cost), 0)::text AS cost FROM comms.message WHERE campaign_id = $1 GROUP BY status`,
    [id],
  );
  const why = await tx.query<{ r: string; n: number }>(
    `SELECT coalesce(suppress_reason, 'UNKNOWN') AS r, count(*)::int AS n FROM comms.message WHERE campaign_id = $1 AND status = 'SUPPRESSED' GROUP BY 1`,
    [id],
  );
  return {
    campaign,
    recipients: Object.fromEntries(rec.rows.map((x) => [x.outcome, x.n])),
    messages: Object.fromEntries(msg.rows.map((x) => [x.status, x.n])),
    // cost counts messages that actually left (sent or beyond); a suppressed message cost nothing
    cost: msg.rows.filter((x) => ['SENT', 'DELIVERED', 'READ', 'FAILED'].includes(x.status)).reduce((s, x) => s + Number(x.cost), 0),
    suppressedReasons: Object.fromEntries(why.rows.map((x) => [x.r, x.n])),
  };
}
