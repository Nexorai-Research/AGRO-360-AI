import { uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseEvent, parseGreeting, renderTemplate } from '../domain/privacy.ts';
import { assertId, audit, fieldError, notFound, staleVersion, today } from './common.ts';
import { consentState } from './customers.ts';

// UC-G01 local agricultural event calendar and UC-155 greetings. M08 decides WHO is due a greeting today and with WHAT text (consent already applied); the message itself is queued and
// delivered by M14 (the comms outbox, which applies consent and preferences a second time at send time).

export interface EventView {
  id: string;
  title: string;
  kind: string;
  startDate: string;
  endDate: string;
  villageId: string | null;
  territoryId: string | null;
  notes: string | null;
  source: string;
  status: string;
  version: number;
}
const ECOLS = `id, title, kind, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date, village_id, territory_id, notes, source, status, version`;
const eview = (r: Record<string, unknown>): EventView => ({
  id: r.id as string,
  title: r.title as string,
  kind: r.kind as string,
  startDate: r.start_date as string,
  endDate: r.end_date as string,
  villageId: r.village_id as string | null,
  territoryId: r.territory_id as string | null,
  notes: r.notes as string | null,
  source: r.source as string,
  status: r.status as string,
  version: r.version as number,
});
export async function listEvents(tx: Tx, f: { from?: string; to?: string; kind?: string; includeCancelled?: boolean } = {}): Promise<EventView[]> {
  const p: unknown[] = [];
  const w: string[] = [];
  if (!f.includeCancelled) w.push(`status = 'ACTIVE'`);
  if (f.from) {
    p.push(f.from);
    w.push(`end_date >= $${p.length}::date`);
  }
  if (f.to) {
    p.push(f.to);
    w.push(`start_date <= $${p.length}::date`);
  }
  if (f.kind) {
    p.push(f.kind);
    w.push(`kind = $${p.length}`);
  }
  return (
    await tx.query(`SELECT ${ECOLS} FROM customer.agri_event ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY start_date, id LIMIT 500`, p)
  ).rows.map(eview);
}
async function checkPlace(tx: Tx, villageId: unknown, territoryId: unknown): Promise<void> {
  if (villageId && !(await tx.query(`SELECT 1 FROM customer.village WHERE id = $1`, [villageId])).rowCount)
    throw fieldError('villageId', 'is not a village of this franchise');
  if (territoryId && !(await tx.query(`SELECT 1 FROM customer.territory WHERE id = $1`, [territoryId])).rowCount)
    throw fieldError('territoryId', 'is not a territory of this franchise');
}
export async function createEvent(tx: Tx, body: unknown): Promise<EventView> {
  const i = parseEvent(body, 'create');
  await checkPlace(tx, i.villageId, i.territoryId);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.agri_event (tenant_id, id, title, kind, start_date, end_date, village_id, territory_id, notes, source, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10)`,
    [id, i.title, i.kind, i.startDate, i.endDate, i.villageId ?? null, i.territoryId ?? null, i.notes ?? null, i.source ?? 'ENTERED_BY_STAFF', tx.ctx.actorId],
  );
  await audit(tx, 'customer.event.create', 'customer.agri_event', id, { kind: i.kind });
  return eview((await tx.query(`SELECT ${ECOLS} FROM customer.agri_event WHERE id = $1`, [id])).rows[0]!);
}
export async function updateEvent(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<EventView> {
  assertId(id, 'event');
  const i = parseEvent(body, 'update');
  const cur = (await tx.query(`SELECT ${ECOLS} FROM customer.agri_event WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('event');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  await checkPlace(tx, i.villageId, i.territoryId);
  const m = {
    title: i.title ?? cur.title,
    kind: i.kind ?? cur.kind,
    start: i.startDate ?? cur.start_date,
    end: i.endDate ?? cur.end_date,
    village: i.villageId !== undefined ? i.villageId : cur.village_id,
    territory: i.territoryId !== undefined ? i.territoryId : cur.territory_id,
    notes: i.notes !== undefined ? i.notes : cur.notes,
    source: i.source ?? cur.source,
    status: i.status ?? cur.status,
  };
  if (m.end < m.start) throw fieldError('endDate', 'cannot be before the start date');
  if (m.village && m.territory) throw fieldError('villageId', 'name a village or a territory, not both');
  await tx.query(
    `UPDATE customer.agri_event SET title = $2, kind = $3, start_date = $4::date, end_date = $5::date, village_id = $6, territory_id = $7, notes = $8, source = $9, status = $10, version = version + 1 WHERE id = $1`,
    [id, m.title, m.kind, m.start, m.end, m.village, m.territory, m.notes, m.source, m.status],
  );
  await audit(tx, 'customer.event.update', 'customer.agri_event', id, { fields: Object.keys(i) });
  return eview((await tx.query(`SELECT ${ECOLS} FROM customer.agri_event WHERE id = $1`, [id])).rows[0]!);
}

// ---- greeting rules -------------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface GreetingRuleView {
  id: string;
  name: string;
  occasion: string;
  eventKind: string | null;
  month: number | null;
  day: number | null;
  channel: string;
  templateEn: string;
  templateHi: string | null;
  templateMr: string | null;
  active: boolean;
  version: number;
}
const GCOLS = `id, name, occasion, event_kind, month, day, channel, template_en, template_hi, template_mr, active, version`;
const gview = (r: Record<string, unknown>): GreetingRuleView => ({
  id: r.id as string,
  name: r.name as string,
  occasion: r.occasion as string,
  eventKind: r.event_kind as string | null,
  month: r.month as number | null,
  day: r.day as number | null,
  channel: r.channel as string,
  templateEn: r.template_en as string,
  templateHi: r.template_hi as string | null,
  templateMr: r.template_mr as string | null,
  active: r.active as boolean,
  version: r.version as number,
});
export async function listGreetingRules(tx: Tx): Promise<GreetingRuleView[]> {
  return (await tx.query(`SELECT ${GCOLS} FROM customer.greeting_rule ORDER BY lower(name)`)).rows.map(gview);
}
export async function createGreetingRule(tx: Tx, body: unknown): Promise<GreetingRuleView> {
  const i = parseGreeting(body, 'create');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO customer.greeting_rule (tenant_id, id, name, occasion, event_kind, month, day, channel, template_en, template_hi, template_mr, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      id,
      i.name,
      i.occasion,
      i.eventKind ?? null,
      i.month ?? null,
      i.day ?? null,
      i.channel,
      i.templateEn,
      i.templateHi ?? null,
      i.templateMr ?? null,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'customer.greeting.create', 'customer.greeting_rule', id, { occasion: i.occasion });
  return gview((await tx.query(`SELECT ${GCOLS} FROM customer.greeting_rule WHERE id = $1`, [id])).rows[0]!);
}
export async function updateGreetingRule(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<GreetingRuleView> {
  assertId(id, 'greeting rule');
  const i = parseGreeting(body, 'update');
  const cur = (await tx.query(`SELECT ${GCOLS} FROM customer.greeting_rule WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('greeting rule');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const occasion = i.occasion ?? cur.occasion;
  const eventKind = i.eventKind !== undefined ? i.eventKind : cur.event_kind;
  const month = i.month !== undefined ? i.month : cur.month;
  const day = i.day !== undefined ? i.day : cur.day;
  if (occasion === 'DATE' && (month == null || day == null)) throw fieldError('month', 'a date greeting needs month and day');
  if (occasion === 'EVENT' && !eventKind) throw fieldError('eventKind', 'an event greeting needs the kind of event');
  await tx.query(
    `UPDATE customer.greeting_rule SET name = $2, occasion = $3, event_kind = $4, month = $5, day = $6, channel = $7, template_en = $8, template_hi = $9, template_mr = $10, active = $11, version = version + 1 WHERE id = $1`,
    [
      id,
      i.name ?? cur.name,
      occasion,
      eventKind,
      month,
      day,
      i.channel ?? cur.channel,
      i.templateEn ?? cur.template_en,
      i.templateHi !== undefined ? i.templateHi : cur.template_hi,
      i.templateMr !== undefined ? i.templateMr : cur.template_mr,
      i.active ?? cur.active,
    ],
  );
  await audit(tx, 'customer.greeting.update', 'customer.greeting_rule', id, { fields: Object.keys(i) });
  return gview((await tx.query(`SELECT ${GCOLS} FROM customer.greeting_rule WHERE id = $1`, [id])).rows[0]!);
}

export interface DueGreeting {
  ruleId: string;
  ruleName: string;
  customerId: string;
  channel: 'SMS' | 'WHATSAPP' | 'EMAIL';
  language: 'en' | 'hi' | 'mr';
  body: string;
  /** one greeting per rule, customer and date - the outbox uses it to make the job safe to repeat */
  dedupeKey: string;
}
/**
 * Who is due which greeting on `onDate`. Only ACTIVE customers with a mobile who have a PROMOTIONAL consent for the rule's channel (UC-155: consent required) are returned; the rest are
 * counted as skipped. Birthday rules look at the customer's birth date; event rules at active calendar events running that day (limited to the event's village or territory);
 * date rules at a fixed month and day.
 */
export async function dueGreetings(tx: Tx, onDate?: string): Promise<{ onDate: string; due: DueGreeting[]; skippedNoConsent: number }> {
  const date = onDate ?? (await today(tx));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const due: DueGreeting[] = [];
  let skipped = 0;
  for (const rule of (await listGreetingRules(tx)).filter((x) => x.active)) {
    let ids: { id: string; name: string; language: string }[] = [];
    if (rule.occasion === 'BIRTHDAY')
      ids = (
        await tx.query(
          `SELECT id, name, language FROM customer.customer WHERE status = 'ACTIVE' AND birth_date IS NOT NULL AND extract(month FROM birth_date) = $1 AND extract(day FROM birth_date) = $2`,
          [m, d],
        )
      ).rows as typeof ids;
    else if (rule.occasion === 'DATE') {
      if (rule.month === m && rule.day === d)
        ids = (await tx.query(`SELECT id, name, language FROM customer.customer WHERE status = 'ACTIVE'`)).rows as typeof ids;
    } else {
      const events = await tx.query<{ village_id: string | null; territory_id: string | null }>(
        `SELECT village_id, territory_id FROM customer.agri_event WHERE status = 'ACTIVE' AND kind = $1 AND start_date <= $2::date AND end_date >= $2::date`,
        [rule.eventKind, date],
      );
      const seen = new Set<string>();
      for (const e of events.rows) {
        const rows = e.village_id
          ? (await tx.query(`SELECT id, name, language FROM customer.customer WHERE status = 'ACTIVE' AND village_id = $1`, [e.village_id])).rows
          : e.territory_id
            ? (
                await tx.query(
                  `SELECT c.id, c.name, c.language FROM customer.customer c JOIN customer.territory_village tv ON tv.tenant_id = c.tenant_id AND tv.village_id = c.village_id WHERE c.status = 'ACTIVE' AND tv.territory_id = $1`,
                  [e.territory_id],
                )
              ).rows
            : (await tx.query(`SELECT id, name, language FROM customer.customer WHERE status = 'ACTIVE'`)).rows;
        for (const r of rows) {
          if (seen.has(r.id as string)) continue;
          seen.add(r.id as string);
          ids.push(r as (typeof ids)[number]);
        }
      }
    }
    for (const c of ids) {
      if ((await consentState(tx, c.id, 'PROMOTIONAL', rule.channel)) !== 'GRANTED') {
        skipped++;
        continue;
      }
      const lang = (c.language === 'hi' && rule.templateHi ? 'hi' : c.language === 'mr' && rule.templateMr ? 'mr' : 'en') as DueGreeting['language'];
      const tpl = lang === 'hi' ? rule.templateHi! : lang === 'mr' ? rule.templateMr! : rule.templateEn;
      due.push({
        ruleId: rule.id,
        ruleName: rule.name,
        customerId: c.id,
        channel: rule.channel as DueGreeting['channel'],
        language: lang,
        body: renderTemplate(tpl, c.name),
        dedupeKey: `greeting:${rule.id}:${date}:${c.id}`,
      });
    }
  }
  return { onDate: date, due, skippedNoConsent: skipped };
}
