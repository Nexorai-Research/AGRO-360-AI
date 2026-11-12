// M15 package C1 persistence (schema `ai` only): the owner's event calendar (UC-252), the applied forecast method and shadow forecasts (UC-387), data-quality snapshots (UC-381), campaign
// drafts (UC-260) and the plan-level quota (UC-270). Nothing here changes another module; the AI drafts and records, a person decides.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import type { CalendarEvent } from '../domain/planning.ts';
import { BASELINE, shadowVerdict } from '../domain/forecast-lab.ts';
import type { ShadowReport } from '../domain/forecast-lab.ts';
import type { QualityBand, QualitySource } from '../domain/quality-more.ts';

const fail = (code: string, message: string, details?: Record<string, unknown>): DomainError => new DomainError(code, message, details);
const actor = (tx: Tx): string => {
  if (!tx.ctx.actorId) throw fail('FORBIDDEN', 'an identified user is required');
  return tx.ctx.actorId;
};
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === 'string' && ISO.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const idOrNull = (b: Record<string, unknown>, k: string): string | null => {
  const v = b[k];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw fail('VALIDATION_FAILED', `${k}: must be an id`);
  return v;
};

// ---- UC-252 event calendar -------------------------------------------------------------------------------------------------------------------------------------
export interface StoredEvent extends CalendarEvent {
  note: string | null;
  active: boolean;
  createdBy: string;
  createdAt: string;
}
const EVCOLS = `id, name, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date, uplift_pct::float8 AS uplift_pct, branch_id, sku_id, note, active, created_by, created_at`;
const evview = (x: Record<string, any>): StoredEvent => ({
  id: x.id,
  name: x.name,
  startDate: x.start_date,
  endDate: x.end_date,
  upliftPct: x.uplift_pct,
  branchId: x.branch_id,
  skuId: x.sku_id,
  note: x.note,
  active: x.active,
  createdBy: x.created_by,
  createdAt: new Date(x.created_at).toISOString(),
});
/** The owner enters a festival or event with the uplift THEY expect. The AI never supplies dates or percentages of its own. */
export async function createEvent(tx: Tx, body: Record<string, unknown>): Promise<StoredEvent> {
  const allowed = ['name', 'startDate', 'endDate', 'upliftPct', 'branchId', 'skuId', 'note'];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw fail('VALIDATION_FAILED', `${k}: is not a known field`);
  if (typeof body.name !== 'string' || body.name.trim().length < 2 || body.name.length > 80) throw fail('VALIDATION_FAILED', 'name: 2 to 80 characters');
  if (!isDate(body.startDate) || !isDate(body.endDate)) throw fail('VALIDATION_FAILED', 'startDate/endDate: dates as YYYY-MM-DD');
  if (body.endDate < body.startDate) throw fail('VALIDATION_FAILED', 'endDate: cannot be before startDate');
  if (Date.parse(body.endDate) - Date.parse(body.startDate) > 120 * 86_400_000) throw fail('VALIDATION_FAILED', 'an event can last at most 121 days');
  if (typeof body.upliftPct !== 'number' || !Number.isFinite(body.upliftPct) || body.upliftPct < -90 || body.upliftPct > 500)
    throw fail('VALIDATION_FAILED', 'upliftPct: a number from -90 to 500, entered by the owner');
  if (body.note !== undefined && body.note !== null && (typeof body.note !== 'string' || body.note.length > 300))
    throw fail('VALIDATION_FAILED', 'note: up to 300 characters');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.event_calendar (tenant_id, id, name, start_date, end_date, uplift_pct, branch_id, sku_id, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4::date, $5, $6, $7, $8, $9)`,
    [
      id,
      body.name.trim(),
      body.startDate,
      body.endDate,
      body.upliftPct,
      idOrNull(body, 'branchId'),
      idOrNull(body, 'skuId'),
      (body.note as string | null | undefined) ?? null,
      actor(tx),
    ],
  );
  await writeAudit(tx, { action: 'ai.event.create', targetType: 'ai.event_calendar', targetId: id, detail: { name: body.name, upliftPct: body.upliftPct } });
  return getEvent(tx, id);
}
export async function getEvent(tx: Tx, id: string): Promise<StoredEvent> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'event not found');
  const r = await tx.query(`SELECT ${EVCOLS} FROM ai.event_calendar WHERE id = $1`, [id]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'event not found');
  return evview(r.rows[0]);
}
export async function listEvents(tx: Tx, f: { includeInactive?: boolean; from?: string; to?: string } = {}): Promise<StoredEvent[]> {
  if ((f.from !== undefined && !isDate(f.from)) || (f.to !== undefined && !isDate(f.to))) throw fail('VALIDATION_FAILED', 'from/to: dates as YYYY-MM-DD');
  const r = await tx.query(
    `SELECT ${EVCOLS} FROM ai.event_calendar WHERE ($1::boolean OR active) AND ($2::date IS NULL OR end_date >= $2::date) AND ($3::date IS NULL OR start_date <= $3::date) ORDER BY start_date, id LIMIT 500`,
    [f.includeInactive ?? false, f.from ?? null, f.to ?? null],
  );
  return r.rows.map(evview);
}
/** An event is never deleted (the plans that used it stay explainable); it is switched off and the plan stops using it. */
export async function deactivateEvent(tx: Tx, id: string): Promise<StoredEvent> {
  const e = await getEvent(tx, id);
  if (!e.active) return e;
  await tx.query(`UPDATE ai.event_calendar SET active = false WHERE id = $1`, [id]);
  await writeAudit(tx, { action: 'ai.event.deactivate', targetType: 'ai.event_calendar', targetId: id });
  return getEvent(tx, id);
}

// ---- UC-387 the method the forecast uses ---------------------------------------------------------------------------------------------------------------------------
export interface EffectiveMethod {
  method: string;
  promotionId: string | null;
  setAt: string | null;
  setBy: string | null;
}
/**
 * The method the forecast uses for a product at a branch. The baseline unless a row exists AND the promotion behind it is still APPROVED for this method, product and branch: the row alone
 * is never trusted (the database trigger also refuses a row without an approved promotion).
 */
export async function effectiveMethod(tx: Tx, skuId: string, branchId: string): Promise<EffectiveMethod> {
  const r = await tx.query<{ method_id: string; promotion_id: string; set_at: string; set_by: string }>(
    `SELECT fm.method_id, fm.promotion_id, fm.set_at, fm.set_by FROM ai.forecast_method fm
       JOIN ai.model_promotion p ON p.tenant_id = fm.tenant_id AND p.id = fm.promotion_id AND p.status = 'APPROVED' AND p.method_id = fm.method_id
       JOIN ai.model_comparison c ON c.tenant_id = p.tenant_id AND c.id = p.comparison_id AND c.subject_ref = fm.sku_id::text AND c.branch_id = fm.branch_id
      WHERE fm.sku_id = $1 AND fm.branch_id = $2`,
    [skuId, branchId],
  );
  const x = r.rows[0];
  return x
    ? { method: x.method_id, promotionId: x.promotion_id, setAt: new Date(x.set_at).toISOString(), setBy: x.set_by }
    : { method: BASELINE, promotionId: null, setAt: null, setBy: null };
}
export async function listMethods(tx: Tx, branchId?: string): Promise<(EffectiveMethod & { skuId: string; branchId: string })[]> {
  const r = await tx.query<{ sku_id: string; branch_id: string }>(
    `SELECT fm.sku_id, fm.branch_id FROM ai.forecast_method fm WHERE ($1::uuid IS NULL OR fm.branch_id = $1) ORDER BY fm.set_at DESC LIMIT 500`,
    [branchId ?? null],
  );
  const out: (EffectiveMethod & { skuId: string; branchId: string })[] = [];
  for (const x of r.rows) {
    const e = await effectiveMethod(tx, x.sku_id, x.branch_id);
    if (e.promotionId !== null) out.push({ ...e, skuId: x.sku_id, branchId: x.branch_id });
  }
  return out;
}
/** Starts using an approved method for one product at one branch. Needs an APPROVED promotion that names exactly this method, product and branch. */
export async function applyMethod(tx: Tx, skuId: string, branchId: string, promotionId: string): Promise<EffectiveMethod> {
  if (!UUID_RE.test(skuId) || !UUID_RE.test(branchId) || !UUID_RE.test(promotionId))
    throw fail('VALIDATION_FAILED', 'product, branch and promotionId must be ids');
  const p = await tx.query<{ status: string; method_id: string; subject_ref: string; branch_id: string }>(
    `SELECT p.status, p.method_id, c.subject_ref, c.branch_id FROM ai.model_promotion p JOIN ai.model_comparison c ON c.tenant_id = p.tenant_id AND c.id = p.comparison_id WHERE p.id = $1`,
    [promotionId],
  );
  const x = p.rows[0];
  if (!x) throw fail('NOT_FOUND', 'promotion not found');
  if (x.status !== 'APPROVED')
    throw fail('PROMOTION_NOT_APPROVED', `the promotion is ${x.status}; a method can only be applied after a different person approved it`);
  if (x.subject_ref !== skuId || x.branch_id !== branchId) throw fail('PROMOTION_MISMATCH', 'the approved promotion is for another product or branch');
  await tx.query(
    `INSERT INTO ai.forecast_method (tenant_id, sku_id, branch_id, method_id, promotion_id, set_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, sku_id, branch_id) DO UPDATE SET method_id = $3, promotion_id = $4, set_by = $5, set_at = now()`,
    [skuId, branchId, x.method_id, promotionId, actor(tx)],
  );
  await writeAudit(tx, {
    action: 'ai.forecast_method.apply',
    targetType: 'ai.forecast_method',
    targetId: skuId,
    detail: { branchId, method: x.method_id, promotionId },
  });
  return effectiveMethod(tx, skuId, branchId);
}
/** Back to the baseline: one call, always allowed for the owner. */
export async function resetMethod(tx: Tx, skuId: string, branchId: string): Promise<EffectiveMethod> {
  if (!UUID_RE.test(skuId) || !UUID_RE.test(branchId)) throw fail('VALIDATION_FAILED', 'product and branch must be ids');
  const r = await tx.query(`DELETE FROM ai.forecast_method WHERE sku_id = $1 AND branch_id = $2 RETURNING method_id`, [skuId, branchId]);
  if (r.rows[0])
    await writeAudit(tx, {
      action: 'ai.forecast_method.reset',
      targetType: 'ai.forecast_method',
      targetId: skuId,
      detail: { branchId, was: r.rows[0].method_id },
    });
  return effectiveMethod(tx, skuId, branchId);
}

// ---- UC-387 shadow forecasts ---------------------------------------------------------------------------------------------------------------------------------------
export interface ShadowInput {
  skuId: string;
  branchId: string;
  madeOn: string;
  targetFrom: string;
  championMethod: string;
  championValue: number;
  challengerMethod: string;
  challengerValue: number;
}
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Stores the challenger's forecast next to the champion's for the same week. Once per product, branch, challenger and week; a repeat the same day changes nothing. Returns true when it was new. */
export async function recordShadow(tx: Tx, s: ShadowInput): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO ai.shadow_forecast (tenant_id, id, sku_id, branch_id, made_on, target_from, target_to, champion_method, champion_value, challenger_method, challenger_value)
     VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5::date, $6::date, $7, $8, $9, $10) ON CONFLICT (tenant_id, sku_id, branch_id, challenger_method, target_from) DO NOTHING RETURNING id`,
    [uuidv7(), s.skuId, s.branchId, s.madeOn, s.targetFrom, addDays(s.targetFrom, 6), s.championMethod, s.championValue, s.challengerMethod, s.challengerValue],
  );
  return r.rows.length > 0;
}
export interface OpenShadow {
  id: string;
  skuId: string;
  branchId: string;
  targetFrom: string;
  targetTo: string;
}
/** Shadow rows whose week is over and that have no actual yet. */
export async function dueShadows(tx: Tx, branchId: string, today: string): Promise<OpenShadow[]> {
  const r = await tx.query<Record<string, any>>(
    `SELECT id, sku_id, branch_id, to_char(target_from,'YYYY-MM-DD') AS target_from, to_char(target_to,'YYYY-MM-DD') AS target_to FROM ai.shadow_forecast
      WHERE branch_id = $1 AND actual IS NULL AND target_to < $2::date ORDER BY target_to, id LIMIT 500`,
    [branchId, today],
  );
  return r.rows.map((x) => ({ id: x.id, skuId: x.sku_id, branchId: x.branch_id, targetFrom: x.target_from, targetTo: x.target_to }));
}
export async function scoreShadow(tx: Tx, id: string, actual: number, today: string): Promise<void> {
  if (!Number.isFinite(actual) || actual < 0) throw fail('VALIDATION_FAILED', 'actual: a number from 0');
  await tx.query(`UPDATE ai.shadow_forecast SET actual = $2, scored_on = $3::date WHERE id = $1 AND actual IS NULL`, [id, actual, today]);
}
export interface ShadowComparison extends ShadowReport {
  skuId: string | null;
  branchId: string | null;
  challenger: string;
  champion: string | null;
}
/** Which method was closer, per challenger, over the scored weeks (optionally one product at one branch). Fewer than 6 scored weeks says "too early". */
export async function shadowReport(tx: Tx, f: { skuId?: string | undefined; branchId?: string | undefined } = {}): Promise<ShadowComparison[]> {
  const r = await tx.query<Record<string, any>>(
    `SELECT challenger_method, champion_method, champion_value::float8 AS cv, challenger_value::float8 AS hv, actual::float8 AS actual
       FROM ai.shadow_forecast WHERE ($1::uuid IS NULL OR sku_id = $1) AND ($2::uuid IS NULL OR branch_id = $2) ORDER BY target_from, id LIMIT 20000`,
    [f.skuId ?? null, f.branchId ?? null],
  );
  const by = new Map<string, { champ: Set<string>; rows: { championValue: number; challengerValue: number; actual: number | null }[] }>();
  for (const x of r.rows) {
    const g = by.get(x.challenger_method) ?? { champ: new Set<string>(), rows: [] };
    g.champ.add(x.champion_method);
    g.rows.push({ championValue: x.cv, challengerValue: x.hv, actual: x.actual });
    by.set(x.challenger_method, g);
  }
  return [...by.entries()].map(([challenger, g]) => ({
    skuId: f.skuId ?? null,
    branchId: f.branchId ?? null,
    challenger,
    champion: g.champ.size === 1 ? [...g.champ][0]! : null,
    ...shadowVerdict(g.rows),
  }));
}

// ---- UC-381 quality snapshots --------------------------------------------------------------------------------------------------------------------------------------
export interface QualitySnapshotInput {
  source: QualitySource;
  branchId: string | null;
  takenOn: string;
  score: number;
  band: QualityBand;
  checked: number;
  detail: Record<string, unknown>;
}
export async function saveQualitySnapshot(tx: Tx, s: QualitySnapshotInput): Promise<void> {
  await tx.query(
    `INSERT INTO ai.quality_snapshot (tenant_id, id, taken_on, source, branch_id, score, band, checked, detail) VALUES (shared.current_tenant(), $1, $2::date, $3, $4, $5, $6, $7, $8::jsonb)
     ON CONFLICT (tenant_id, source, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), taken_on) DO UPDATE SET score = $5, band = $6, checked = $7, detail = $8::jsonb, created_at = now()`,
    [uuidv7(), s.takenOn, s.source, s.branchId, s.score, s.band, s.checked, JSON.stringify(s.detail)],
  );
}
export interface QualitySnapshot {
  takenOn: string;
  source: string;
  branchId: string | null;
  score: number;
  band: string;
  checked: number;
  detail: Record<string, unknown>;
}
export async function qualityHistory(
  tx: Tx,
  f: { source?: string | undefined; branchId?: string | undefined; days?: number | undefined; scope?: readonly string[] | undefined },
): Promise<QualitySnapshot[]> {
  const r = await tx.query<Record<string, any>>(
    `SELECT to_char(taken_on,'YYYY-MM-DD') AS taken_on, source, branch_id, score, band, checked, detail FROM ai.quality_snapshot
      WHERE ($1::text IS NULL OR source = $1) AND ($2::uuid IS NULL OR branch_id = $2) AND ($4::uuid[] IS NULL OR branch_id IS NULL OR branch_id = ANY($4::uuid[]))
        AND taken_on > (now() AT TIME ZONE 'Asia/Kolkata')::date - $3::int ORDER BY taken_on, source, branch_id NULLS FIRST LIMIT 2000`,
    [f.source ?? null, f.branchId ?? null, Math.min(Math.max(f.days ?? 90, 1), 730), f.scope && f.scope.length ? [...f.scope] : null],
  );
  return r.rows.map((x) => ({
    takenOn: x.taken_on,
    source: x.source,
    branchId: x.branch_id,
    score: x.score,
    band: x.band,
    checked: x.checked,
    detail: x.detail,
  }));
}

// ---- UC-260 campaign drafts ----------------------------------------------------------------------------------------------------------------------------------------
export const CHANNELS = ['SMS', 'WHATSAPP', 'EMAIL', 'CALL'] as const;
export interface AudienceMember {
  customerId: string;
  state: string;
  daysSincePurchase: number | null;
}
export interface CampaignDraft {
  id: string;
  name: string;
  channel: string;
  status: 'DRAFT' | 'APPROVED' | 'DISCARDED';
  criteria: Record<string, unknown>;
  audience: AudienceMember[];
  audienceSize: number;
  excluded: Record<string, number>;
  approvedIds: string[] | null;
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
  notice: string;
}
export const DRAFT_NOTICE =
  'This is a DRAFT list for a person to review. Nothing was sent. Sending, message templates and the final consent check at send time belong to messaging (M14), which is outside the AI.';
const CAMPCOLS = `id, name, channel, status, criteria, audience, audience_size, excluded, approved_ids, created_by, created_at, decided_by, decided_at, note`;
const cview = (x: Record<string, any>): CampaignDraft => ({
  id: x.id,
  name: x.name,
  channel: x.channel,
  status: x.status,
  criteria: x.criteria,
  audience: x.audience,
  audienceSize: x.audience_size,
  excluded: x.excluded,
  approvedIds: x.approved_ids,
  createdBy: x.created_by,
  createdAt: new Date(x.created_at).toISOString(),
  decidedBy: x.decided_by,
  decidedAt: x.decided_at ? new Date(x.decided_at).toISOString() : null,
  note: x.note,
  notice: DRAFT_NOTICE,
});
export async function createCampaignDraft(
  tx: Tx,
  d: { name: unknown; channel: unknown; criteria: Record<string, unknown>; audience: AudienceMember[]; excluded: Record<string, number> },
): Promise<CampaignDraft> {
  if (typeof d.name !== 'string' || d.name.trim().length < 3 || d.name.length > 80) throw fail('VALIDATION_FAILED', 'name: 3 to 80 characters');
  if (typeof d.channel !== 'string' || !(CHANNELS as readonly string[]).includes(d.channel))
    throw fail('VALIDATION_FAILED', `channel: one of ${CHANNELS.join(', ')}`);
  if (d.audience.length > 5000) throw fail('VALIDATION_FAILED', 'the audience is too large for one draft (5000 at most); narrow it by branch');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.campaign_draft (tenant_id, id, name, channel, criteria, audience, audience_size, excluded, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::jsonb, $5::jsonb, $6, $7::jsonb, $8)`,
    [id, d.name.trim(), d.channel, JSON.stringify(d.criteria), JSON.stringify(d.audience), d.audience.length, JSON.stringify(d.excluded), actor(tx)],
  );
  await writeAudit(tx, { action: 'ai.campaign.draft', targetType: 'ai.campaign_draft', targetId: id, detail: { channel: d.channel, size: d.audience.length } });
  return getCampaignDraft(tx, id);
}
export async function getCampaignDraft(tx: Tx, id: string): Promise<CampaignDraft> {
  if (!UUID_RE.test(id)) throw fail('NOT_FOUND', 'draft not found');
  const r = await tx.query(`SELECT ${CAMPCOLS} FROM ai.campaign_draft WHERE id = $1`, [id]);
  if (!r.rows[0]) throw fail('NOT_FOUND', 'draft not found');
  return cview(r.rows[0]);
}
export async function listCampaignDrafts(tx: Tx, status?: string): Promise<Omit<CampaignDraft, 'audience'>[]> {
  const r = await tx.query(`SELECT ${CAMPCOLS} FROM ai.campaign_draft WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC, id LIMIT 100`, [
    status ?? null,
  ]);
  return r.rows.map((x) => {
    const { audience: _a, ...rest } = cview(x);
    return rest;
  });
}
/**
 * A DIFFERENT person approves or discards the draft (also a database CHECK). On approval the consent is checked AGAIN by the caller (`stillConsenting`): a customer who withdrew since the
 * draft is dropped from the approved list. Approval hands nothing to M14 and sends nothing; it records that a person reviewed the list.
 */
export async function decideCampaignDraft(
  tx: Tx,
  id: string,
  body: { decision?: unknown; note?: unknown },
  stillConsenting: ReadonlySet<string>,
): Promise<CampaignDraft> {
  if (body.decision !== 'APPROVED' && body.decision !== 'DISCARDED') throw fail('VALIDATION_FAILED', 'decision: APPROVED or DISCARDED');
  if (typeof body.note !== 'string' || body.note.trim().length < 3 || body.note.length > 500)
    throw fail('VALIDATION_FAILED', 'note: a reason of 3 to 500 characters is required');
  const cur = await tx.query<Record<string, any>>(`SELECT ${CAMPCOLS} FROM ai.campaign_draft WHERE id = $1 FOR UPDATE`, [
    UUID_RE.test(id) ? id : '00000000-0000-0000-0000-000000000000',
  ]);
  const x = cur.rows[0];
  if (!x) throw fail('NOT_FOUND', 'draft not found');
  if (x.status !== 'DRAFT') throw fail('INVALID_TRANSITION', `the draft is ${x.status}`);
  if (x.created_by === actor(tx)) throw fail('APPROVAL_SAME_PERSON', 'the person who asked for the draft cannot decide it');
  const approved =
    body.decision === 'APPROVED' ? (x.audience as AudienceMember[]).filter((m) => stillConsenting.has(m.customerId)).map((m) => m.customerId) : null;
  await tx.query(`UPDATE ai.campaign_draft SET status = $2, decided_by = $3, decided_at = now(), note = $4, approved_ids = $5::jsonb WHERE id = $1`, [
    id,
    body.decision,
    actor(tx),
    body.note.trim(),
    approved === null ? null : JSON.stringify(approved),
  ]);
  await writeAudit(tx, {
    action: 'ai.campaign.' + body.decision.toLowerCase(),
    targetType: 'ai.campaign_draft',
    targetId: id,
    detail: { note: body.note.trim(), approved: approved?.length ?? 0, droppedSinceDraft: approved === null ? 0 : x.audience_size - approved.length },
  });
  return getCampaignDraft(tx, id);
}

// ---- UC-270 plan-level quota ---------------------------------------------------------------------------------------------------------------------------------------
export interface PlanQuota {
  quota: number | null;
  syncedAt: string | null;
}
export async function getPlanQuota(tx: Tx): Promise<PlanQuota> {
  const r = await tx.query<{ quota: number | null; synced_at: string }>(`SELECT quota, synced_at FROM ai.plan_quota`);
  const x = r.rows[0];
  return x ? { quota: x.quota, syncedAt: new Date(x.synced_at).toISOString() } : { quota: null, syncedAt: null };
}
/** Stores what the franchise's plan allows (null = the plan sets no AI limit). The API layer reads it from M01 and passes it in, because M15 imports no other module. */
export async function syncPlanQuota(tx: Tx, quota: number | null): Promise<PlanQuota> {
  if (quota !== null && (!Number.isSafeInteger(quota) || quota < 0)) throw fail('VALIDATION_FAILED', 'quota: a whole number from 0, or null');
  await tx.query(
    `INSERT INTO ai.plan_quota (tenant_id, quota) VALUES (shared.current_tenant(), $1) ON CONFLICT (tenant_id) DO UPDATE SET quota = $1, synced_at = now()`,
    [quota],
  );
  return getPlanQuota(tx);
}

// ---- UC-270 evaluation report as CSV -------------------------------------------------------------------------------------------------------------------------------
const cell = (v: unknown): string => {
  const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // a cell that starts with = + - @ could run as a formula when opened in a spreadsheet: it is prefixed with an apostrophe
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
/** One flat CSV for a spreadsheet or a printout: a section name, then a header row and the rows of each section. */
export function sectionsToCsv(sections: readonly { title: string; columns: readonly string[]; rows: readonly (readonly unknown[])[] }[]): string {
  const lines: string[] = [];
  for (const s of sections) {
    lines.push(cell(s.title));
    lines.push(s.columns.map(cell).join(','));
    for (const r of s.rows) lines.push(r.map(cell).join(','));
    lines.push('');
  }
  return lines.join('\r\n');
}

/** The latest week a challenger already has a shadow row for, so the daily job records one NON-overlapping week at a time (overlapping weeks would count the same sales twice as evidence). */
export async function latestShadowTarget(tx: Tx, skuId: string, branchId: string, challenger: string): Promise<string | null> {
  const r = await tx.query<{ d: string | null }>(
    `SELECT to_char(max(target_from),'YYYY-MM-DD') AS d FROM ai.shadow_forecast WHERE sku_id = $1 AND branch_id = $2 AND challenger_method = $3`,
    [skuId, branchId, challenger],
  );
  return r.rows[0]?.d ?? null;
}
