import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { LANGUAGES } from '../domain/customer.ts';
import { CHANNELS, parsePreference, parsePurpose, parseWording } from '../domain/privacy.ts';
import { audit, emit, fieldError, notFound, staleVersion } from './common.ts';
import { getCustomer } from './customers.ts';

// UC-346 consent purposes with wording versions and a coverage report, UC-347 communication preferences. The consent history itself (append-only, latest row wins) is in customers.ts.

export interface PurposeView {
  code: string;
  name: string;
  description: string | null;
  requiredForService: boolean;
  status: string;
  wordingVersion: number | null;
  wording: Record<string, string>;
}
export async function listPurposes(tx: Tx): Promise<PurposeView[]> {
  const p = await tx.query(`SELECT code, name, description, required_for_service, status FROM customer.consent_purpose ORDER BY code`);
  const w = await tx.query(
    `SELECT w.purpose, w.version, w.language, w.wording FROM customer.consent_wording w WHERE w.version = (SELECT max(version) FROM customer.consent_wording x WHERE x.purpose = w.purpose)`,
  );
  return p.rows.map((x) => {
    const mine = w.rows.filter((r) => r.purpose === x.code);
    return {
      code: x.code as string,
      name: x.name as string,
      description: x.description as string | null,
      requiredForService: x.required_for_service as boolean,
      status: x.status as string,
      wordingVersion: mine[0] ? (mine[0].version as number) : null,
      wording: Object.fromEntries(mine.map((r) => [r.language as string, r.wording as string])),
    };
  });
}
export async function savePurpose(tx: Tx, body: unknown): Promise<PurposeView[]> {
  const i = parsePurpose(body);
  // a code that already exists is a duplicate, not an edit: overwriting would silently rename a purpose customers have already consented to
  const made = await tx.query(
    `INSERT INTO customer.consent_purpose (tenant_id, code, name, description, required_for_service) VALUES (shared.current_tenant(), $1,$2,$3,$4)
     ON CONFLICT (tenant_id, code) DO NOTHING RETURNING code`,
    [i.code, i.name, i.description, i.requiredForService],
  );
  if (!made.rowCount) throw new DomainError('DUPLICATE', `a consent purpose with the code ${i.code} already exists`);
  await audit(tx, 'customer.consent_purpose.save', 'customer.consent_purpose', undefined, { code: i.code });
  return listPurposes(tx);
}
export async function setPurposeStatus(tx: Tx, code: string, status: unknown): Promise<PurposeView[]> {
  if (status !== 'ACTIVE' && status !== 'INACTIVE') throw fieldError('status', 'must be ACTIVE or INACTIVE');
  if (['TRANSACTIONAL', 'PROMOTIONAL', 'DATA_ADVISORY'].includes(code) && status === 'INACTIVE')
    throw new DomainError('INVALID_TRANSITION', 'the three default purposes cannot be switched off');
  if (!(await tx.query(`UPDATE customer.consent_purpose SET status = $2 WHERE code = $1 RETURNING code`, [code, status])).rowCount)
    throw notFound('consent purpose');
  await audit(tx, 'customer.consent_purpose.status', 'customer.consent_purpose', undefined, { code, status });
  return listPurposes(tx);
}
/** A new wording version. Old versions stay (they are the evidence behind the consents given under them); the next consent captured stores the new version number. */
export async function publishWording(tx: Tx, code: string, body: unknown): Promise<PurposeView[]> {
  const w = parseWording(body);
  if (!(await tx.query(`SELECT 1 FROM customer.consent_purpose WHERE code = $1`, [code])).rowCount) throw notFound('consent purpose');
  const next =
    ((await tx.query<{ v: number | null }>(`SELECT max(version) AS v FROM customer.consent_wording WHERE purpose = $1`, [code])).rows[0]!.v ?? 0) + 1;
  for (const lang of LANGUAGES) {
    const text = w[lang];
    if (text)
      await tx.query(
        `INSERT INTO customer.consent_wording (tenant_id, purpose, version, language, wording, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5)`,
        [code, next, lang, text, tx.ctx.actorId],
      );
  }
  await audit(tx, 'customer.consent_wording.publish', 'customer.consent_purpose', undefined, { code, version: next });
  return listPurposes(tx);
}
export async function wordingHistory(tx: Tx, code: string): Promise<{ version: number; language: string; wording: string; effectiveFrom: string }[]> {
  const r = await tx.query(
    `SELECT version, language, wording, to_char(effective_from,'YYYY-MM-DD') AS effective_from FROM customer.consent_wording WHERE purpose = $1 ORDER BY version DESC, language`,
    [code],
  );
  return r.rows.map((x) => ({ version: x.version, language: x.language, wording: x.wording, effectiveFrom: x.effective_from }));
}

/** UC-346 coverage: for each active purpose and channel, how many active customers have said yes, said no, or never been asked. */
export async function consentCoverage(tx: Tx): Promise<{
  activeCustomers: number;
  rows: { purpose: string; channel: string; granted: number; withdrawn: number; notAsked: number; coveragePct: number }[];
}> {
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM customer.customer WHERE status = 'ACTIVE'`)).rows[0]!.n);
  const r = await tx.query(
    `WITH latest AS (SELECT DISTINCT ON (c.customer_id, c.purpose, c.channel) c.customer_id, c.purpose, c.channel, c.granted FROM customer.consent c
                       JOIN customer.customer k ON k.tenant_id = c.tenant_id AND k.id = c.customer_id AND k.status = 'ACTIVE' ORDER BY c.customer_id, c.purpose, c.channel, c.captured_at DESC, c.id DESC)
     SELECT purpose, channel, count(*) FILTER (WHERE granted) AS granted, count(*) FILTER (WHERE NOT granted) AS withdrawn FROM latest GROUP BY purpose, channel`,
  );
  const by = new Map(r.rows.map((x) => [`${x.purpose}/${x.channel}`, x]));
  const rows = [];
  for (const p of (await listPurposes(tx)).filter((x) => x.status === 'ACTIVE'))
    for (const ch of CHANNELS) {
      const x = by.get(`${p.code}/${ch}`);
      const granted = x ? Number(x.granted) : 0;
      const withdrawn = x ? Number(x.withdrawn) : 0;
      rows.push({
        purpose: p.code,
        channel: ch,
        granted,
        withdrawn,
        notAsked: total - granted - withdrawn,
        coveragePct: total ? Math.round((granted / total) * 1000) / 10 : 0,
      });
    }
  return { activeCustomers: total, rows };
}

// ---- UC-347 preferences --------------------------------------------------------------------------------------------------------------------------------------------------------
export interface PreferenceView {
  customerId: string;
  preferredChannel: string | null;
  quietStart: string | null;
  quietEnd: string | null;
  maxPerWeek: number | null;
  language: string;
  version: number;
}
export async function getPreference(tx: Tx, customerId: string): Promise<PreferenceView> {
  const c = await getCustomer(tx, customerId);
  const r = (
    await tx.query(
      `SELECT preferred_channel, to_char(quiet_start,'HH24:MI') AS quiet_start, to_char(quiet_end,'HH24:MI') AS quiet_end, max_per_week, version FROM customer.communication_preference WHERE customer_id = $1`,
      [customerId],
    )
  ).rows[0];
  return {
    customerId,
    preferredChannel: r?.preferred_channel ?? null,
    quietStart: r?.quiet_start ?? null,
    quietEnd: r?.quiet_end ?? null,
    maxPerWeek: r?.max_per_week ?? null,
    language: c.language,
    version: r?.version ?? 0,
  };
}
/** Language is the customer's own field (it drives templates); channel, quiet hours and the weekly cap are kept here. Every change is audited and announced. */
export async function setPreference(tx: Tx, customerId: string, body: unknown, expectedVersion: number): Promise<PreferenceView> {
  const i = parsePreference(body);
  const cur = await getPreference(tx, customerId);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const m = {
    preferredChannel: i.preferredChannel !== undefined ? i.preferredChannel : cur.preferredChannel,
    quietStart: i.quietStart !== undefined ? i.quietStart : cur.quietStart,
    quietEnd: i.quietEnd !== undefined ? i.quietEnd : cur.quietEnd,
    maxPerWeek: i.maxPerWeek !== undefined ? i.maxPerWeek : cur.maxPerWeek,
  };
  await tx.query(
    `INSERT INTO customer.communication_preference (tenant_id, customer_id, preferred_channel, quiet_start, quiet_end, max_per_week, updated_by) VALUES (shared.current_tenant(), $1,$2,$3::time,$4::time,$5,$6)
     ON CONFLICT (tenant_id, customer_id) DO UPDATE SET preferred_channel = $2, quiet_start = $3::time, quiet_end = $4::time, max_per_week = $5, version = customer.communication_preference.version + 1, updated_by = $6, updated_at = now()`,
    [customerId, m.preferredChannel, m.quietStart, m.quietEnd, m.maxPerWeek, tx.ctx.actorId],
  );
  await audit(tx, 'customer.preference.update', 'customer.customer', customerId, { fields: Object.keys(i) });
  await emit(tx, 'Customer', customerId, 'CommunicationPreferenceChanged', { customerId });
  return getPreference(tx, customerId);
}
