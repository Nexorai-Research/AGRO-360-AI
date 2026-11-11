import { DomainError, UUID_RE, uuidv7, requestHash as hashOf, withPlatform, writeAudit, writeOutbox } from '#kernel';
import type { PlatformContext, Pool, Tx } from '#kernel';
import { validationError } from '../domain/franchise.ts';
import { emitTenantEvent, platformIdempotent, writePlatformAudit } from './infra.ts';
import type { Idem } from './franchise-commands.ts';

// UC-017 announcements, UC-424 branding, UC-014 support access, UC-019 data export, UC-009 terminate with export.
// Platform-side commands run on the platform role (idempotent + audited in the same transaction); franchise-side functions run in the franchise's own tenant transaction.

const bad = (field: string, message: string): never => {
  throw validationError([{ field, message }]);
};
const obj = (body: unknown, allowed: string[]): Record<string, unknown> => {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b !== 'object' || Array.isArray(b)) bad('body', 'must be an object');
  for (const k of Object.keys(b)) if (!allowed.includes(k)) bad(k, 'is not a known field');
  return b;
};
const text = (b: Record<string, unknown>, k: string, min: number, max: number, required = true): string | null => {
  const v = b[k];
  if (v == null || v === '') {
    if (required) bad(k, `is required (${min}-${max} characters)`);
    return null;
  }
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) bad(k, `must be text of ${min}-${max} characters`);
  return (v as string).trim();
};
const id = (v: string, what: string): string => {
  if (!UUID_RE.test(v)) throw new DomainError('NOT_FOUND', `${what} not found`);
  return v.toLowerCase();
};
const date = (b: Record<string, unknown>, k: string): string | null => {
  const v = b[k];
  if (v == null) return null;
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) bad(k, 'must be a date and time');
  return new Date(v as string).toISOString();
};

// ---- UC-017 announcements -----------------------------------------------------------------------------------------------------------------------
export interface AnnouncementView {
  id: string;
  title: string;
  body: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  startsAt: string;
  endsAt: string | null;
  targetTenants: string[] | null;
  status: 'DRAFT' | 'PUBLISHED' | 'WITHDRAWN';
  acknowledged?: boolean;
  ackCount?: number;
}
const AN = `a.id, a.title, a.body, a.severity, a.starts_at, a.ends_at, a.target_tenants, a.status`;
const anView = (x: Record<string, any>): AnnouncementView => ({
  id: x.id,
  title: x.title,
  body: x.body,
  severity: x.severity,
  startsAt: (x.starts_at as Date).toISOString(),
  endsAt: x.ends_at ? (x.ends_at as Date).toISOString() : null,
  targetTenants: x.target_tenants ?? null,
  status: x.status,
  ...(x.acked !== undefined ? { acknowledged: x.acked } : {}),
  ...(x.ack_count !== undefined ? { ackCount: Number(x.ack_count) } : {}),
});

export async function createAnnouncement(pool: Pool, ctx: PlatformContext, idem: Idem, body: unknown) {
  const b = obj(body, ['title', 'body', 'severity', 'startsAt', 'endsAt', 'targetTenants']);
  const title = text(b, 'title', 3, 150)!;
  const msg = text(b, 'body', 3, 4000)!;
  const severity = (b.severity ?? 'INFO') as string;
  if (!['INFO', 'WARNING', 'CRITICAL'].includes(severity)) bad('severity', 'must be INFO, WARNING or CRITICAL');
  const startsAt = date(b, 'startsAt');
  const endsAt = date(b, 'endsAt');
  if (startsAt && endsAt && endsAt <= startsAt) bad('endsAt', 'must be after startsAt');
  const t = b.targetTenants;
  if (t != null && (!Array.isArray(t) || t.length === 0 || t.length > 500 || t.some((x) => typeof x !== 'string' || !UUID_RE.test(x))))
    bad('targetTenants', 'must be a list of franchise ids, or left out for everyone');
  return withPlatform(pool, ctx, (tx) =>
    platformIdempotent<AnnouncementView>(tx, 'platform.announcement.create', idem.key, idem.requestHash, async () => {
      if (t) {
        const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM platform.tenant WHERE id = ANY($1::uuid[])`, [t]);
        if (Number(n.rows[0]!.n) !== new Set(t as string[]).size) bad('targetTenants', 'a franchise was not found');
      }
      const aid = uuidv7();
      await tx.query(
        `INSERT INTO platform.announcement (id, title, body, severity, starts_at, ends_at, target_tenants, created_by) VALUES ($1, $2, $3, $4, coalesce($5::timestamptz, now()), $6::timestamptz, $7::uuid[], $8)`,
        [aid, title, msg, severity, startsAt, endsAt, t ?? null, ctx.actorId],
      );
      await writePlatformAudit(tx, {
        action: 'platform.announcement.create',
        targetType: 'platform.announcement',
        targetId: aid,
        detail: { severity, targeted: Boolean(t) },
      });
      const r = await tx.query(`SELECT ${AN} FROM platform.announcement a WHERE a.id = $1`, [aid]);
      return anView(r.rows[0]!);
    }),
  );
}
async function setAnnouncementStatus(pool: Pool, ctx: PlatformContext, idem: Idem, aid: string, from: string[], to: 'PUBLISHED' | 'WITHDRAWN') {
  const key = id(aid, 'announcement');
  return withPlatform(pool, ctx, (tx) =>
    platformIdempotent<AnnouncementView>(tx, `platform.announcement.${to.toLowerCase()}`, idem.key, idem.requestHash, async () => {
      const cur = (await tx.query(`SELECT status FROM platform.announcement WHERE id = $1 FOR UPDATE`, [key])).rows[0];
      if (!cur) throw new DomainError('NOT_FOUND', 'announcement not found');
      if (!from.includes(cur.status)) throw new DomainError('INVALID_TRANSITION', `announcement is ${cur.status}`);
      await tx.query(
        `UPDATE platform.announcement SET status = $2, published_by = CASE WHEN $2 = 'PUBLISHED' THEN $3::uuid ELSE published_by END, published_at = CASE WHEN $2 = 'PUBLISHED' THEN now() ELSE published_at END WHERE id = $1`,
        [key, to, ctx.actorId],
      );
      await writePlatformAudit(tx, { action: `platform.announcement.${to.toLowerCase()}`, targetType: 'platform.announcement', targetId: key });
      return anView((await tx.query(`SELECT ${AN} FROM platform.announcement a WHERE a.id = $1`, [key])).rows[0]!);
    }),
  );
}
export const publishAnnouncement = (pool: Pool, ctx: PlatformContext, idem: Idem, aid: string) =>
  setAnnouncementStatus(pool, ctx, idem, aid, ['DRAFT'], 'PUBLISHED');
export const withdrawAnnouncement = (pool: Pool, ctx: PlatformContext, idem: Idem, aid: string) =>
  setAnnouncementStatus(pool, ctx, idem, aid, ['PUBLISHED'], 'WITHDRAWN');
export async function listAnnouncements(pool: Pool, ctx: PlatformContext): Promise<AnnouncementView[]> {
  return withPlatform(pool, ctx, async (tx) =>
    (
      await tx.query(
        `SELECT ${AN}, (SELECT count(*) FROM platform.announcement_ack k WHERE k.announcement_id = a.id) AS ack_count FROM platform.announcement a ORDER BY a.created_at DESC, a.id DESC LIMIT 200`,
      )
    ).rows.map(anView),
  );
}
/** Franchise side: what is live for this franchise now (RLS filters by status, window and target), and whether this user has acknowledged it. */
export async function myAnnouncements(tx: Tx): Promise<AnnouncementView[]> {
  const r = await tx.query(
    `SELECT ${AN}, EXISTS (SELECT 1 FROM platform.announcement_ack k WHERE k.announcement_id = a.id AND k.user_id = $1) AS acked
       FROM platform.announcement a ORDER BY CASE a.severity WHEN 'CRITICAL' THEN 0 WHEN 'WARNING' THEN 1 ELSE 2 END, a.starts_at DESC LIMIT 50`,
    [tx.ctx.actorId],
  );
  return r.rows.map(anView);
}
export async function acknowledgeAnnouncement(tx: Tx, aid: string): Promise<{ acknowledged: true }> {
  const key = id(aid, 'announcement');
  if (!tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'a signed-in user is required');
  if (!(await tx.query(`SELECT 1 FROM platform.announcement WHERE id = $1`, [key])).rows[0]) throw new DomainError('NOT_FOUND', 'announcement not found');
  await tx.query(
    `INSERT INTO platform.announcement_ack (tenant_id, announcement_id, user_id) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT DO NOTHING`,
    [key, tx.ctx.actorId],
  );
  return { acknowledged: true };
}

// ---- UC-424 branding ----------------------------------------------------------------------------------------------------------------------------
export interface Branding {
  displayName: string | null;
  tagline: string | null;
  primaryColor: string | null;
  logoUrl: string | null;
  supportEmail: string | null;
  supportPhone: string | null;
  version: number;
}
const brandView = (x: Record<string, any>): Branding => ({
  displayName: x.display_name ?? null,
  tagline: x.tagline ?? null,
  primaryColor: x.primary_color ?? null,
  logoUrl: x.logo_url ?? null,
  supportEmail: x.support_email ?? null,
  supportPhone: x.support_phone ?? null,
  version: x.version,
});
export async function setBranding(pool: Pool, ctx: PlatformContext, idem: Idem, tenantId: string, body: unknown) {
  const tid = id(tenantId, 'franchise');
  const b = obj(body, ['displayName', 'tagline', 'primaryColor', 'logoUrl', 'supportEmail', 'supportPhone']);
  const v = {
    displayName: text(b, 'displayName', 2, 80, false),
    tagline: text(b, 'tagline', 1, 120, false),
    primaryColor: text(b, 'primaryColor', 7, 7, false),
    logoUrl: text(b, 'logoUrl', 10, 500, false),
    supportEmail: text(b, 'supportEmail', 5, 120, false),
    supportPhone: text(b, 'supportPhone', 6, 20, false),
  };
  if (v.primaryColor && !/^#[0-9A-Fa-f]{6}$/.test(v.primaryColor)) bad('primaryColor', 'must be a colour like #1A7F37');
  if (v.logoUrl && !/^https:\/\/[^\s]+$/.test(v.logoUrl)) bad('logoUrl', 'must be an https link');
  if (v.supportEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.supportEmail)) bad('supportEmail', 'is not a valid email');
  if (v.supportPhone && !/^[0-9+ -]{6,20}$/.test(v.supportPhone)) bad('supportPhone', 'is not a valid phone number');
  return withPlatform(pool, ctx, (tx) =>
    platformIdempotent<Branding>(tx, 'platform.branding.set', idem.key, idem.requestHash, async () => {
      if (!(await tx.query(`SELECT 1 FROM platform.tenant WHERE id = $1`, [tid])).rows[0]) throw new DomainError('NOT_FOUND', 'franchise not found');
      const r = await tx.query(
        `INSERT INTO platform.franchise_branding (tenant_id, display_name, tagline, primary_color, logo_url, support_email, support_phone, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant_id) DO UPDATE SET display_name = EXCLUDED.display_name, tagline = EXCLUDED.tagline, primary_color = EXCLUDED.primary_color, logo_url = EXCLUDED.logo_url,
           support_email = EXCLUDED.support_email, support_phone = EXCLUDED.support_phone, updated_by = EXCLUDED.updated_by, updated_at = now(), version = platform.franchise_branding.version + 1
         RETURNING *`,
        [tid, v.displayName, v.tagline, v.primaryColor, v.logoUrl, v.supportEmail, v.supportPhone, ctx.actorId],
      );
      await writePlatformAudit(tx, {
        action: 'platform.branding.set',
        tenantId: tid,
        targetType: 'platform.franchise_branding',
        targetId: tid,
        detail: { version: r.rows[0]!.version },
      });
      return brandView(r.rows[0]!);
    }),
  );
}
/** Franchise side: its own branding, or null when none is set (the product's default look applies). */
export async function myBranding(tx: Tx): Promise<Branding | null> {
  const r = await tx.query(`SELECT * FROM platform.franchise_branding`);
  return r.rows[0] ? brandView(r.rows[0]) : null;
}

// ---- UC-014 support access ----------------------------------------------------------------------------------------------------------------------
export interface SupportAccessView {
  id: string;
  requestedBy: string;
  reason: string;
  status: 'REQUESTED' | 'APPROVED' | 'DENIED' | 'REVOKED';
  active: boolean;
  requestedAt: string;
  decidedBy: string | null;
  expiresAt: string | null;
}
const SA = `id, requested_by, reason, status, requested_at, decided_by, expires_at, (status = 'APPROVED' AND expires_at > now()) AS active`;
const saView = (x: Record<string, any>): SupportAccessView => ({
  id: x.id,
  requestedBy: x.requested_by,
  reason: x.reason,
  status: x.status,
  active: Boolean(x.active),
  requestedAt: (x.requested_at as Date).toISOString(),
  decidedBy: x.decided_by ?? null,
  expiresAt: x.expires_at ? (x.expires_at as Date).toISOString() : null,
});
export async function requestSupportAccess(pool: Pool, ctx: PlatformContext, idem: Idem, tenantId: string, body: unknown) {
  const tid = id(tenantId, 'franchise');
  const reason = text(obj(body, ['reason']), 'reason', 5, 500)!;
  return withPlatform(pool, ctx, (tx) =>
    platformIdempotent<SupportAccessView>(tx, 'platform.support.request', idem.key, idem.requestHash, async () => {
      const t = (await tx.query(`SELECT status FROM platform.tenant WHERE id = $1`, [tid])).rows[0];
      if (!t) throw new DomainError('NOT_FOUND', 'franchise not found');
      if (t.status === 'TERMINATED') throw new DomainError('INVALID_STATE', 'a terminated franchise cannot be supported');
      const open = await tx.query(
        `SELECT 1 FROM platform.support_access WHERE tenant_id = $1 AND requested_by = $2 AND (status = 'REQUESTED' OR (status = 'APPROVED' AND expires_at > now()))`,
        [tid, ctx.actorId],
      );
      if (open.rows[0]) throw new DomainError('DUPLICATE', 'you already have an open request or active access for this franchise');
      const sid = uuidv7();
      await tx.query(`INSERT INTO platform.support_access (tenant_id, id, requested_by, reason) VALUES ($1, $2, $3, $4)`, [tid, sid, ctx.actorId, reason]);
      await writePlatformAudit(tx, { action: 'platform.support.request', tenantId: tid, targetType: 'platform.support_access', targetId: sid });
      await emitTenantEvent(tx, tid, { aggregateType: 'SupportAccess', aggregateId: sid, eventType: 'SupportAccessRequested', payload: { requestId: sid } });
      return saView((await tx.query(`SELECT ${SA} FROM platform.support_access WHERE tenant_id = $1 AND id = $2`, [tid, sid])).rows[0]!);
    }),
  );
}
/** The operator's gate before any support look-in: only while the franchise approval is live. Every use is audited. */
export async function useSupportAccess(pool: Pool, ctx: PlatformContext, tenantId: string, purpose: string): Promise<{ expiresAt: string }> {
  const tid = id(tenantId, 'franchise');
  // The denial is audited and COMMITTED first; only then is the error raised (an error inside the transaction would roll the audit row back).
  const res = await withPlatform(pool, ctx, async (tx) => {
    const r = await tx.query(
      `SELECT id, expires_at FROM platform.support_access WHERE tenant_id = $1 AND requested_by = $2 AND status = 'APPROVED' AND expires_at > now() ORDER BY expires_at DESC LIMIT 1`,
      [tid, ctx.actorId],
    );
    if (!r.rows[0]) {
      await writePlatformAudit(tx, {
        action: 'platform.support.use',
        tenantId: tid,
        targetType: 'platform.support_access',
        outcome: 'DENIED',
        detail: { purpose },
      });
      return null;
    }
    await writePlatformAudit(tx, {
      action: 'platform.support.use',
      tenantId: tid,
      targetType: 'platform.support_access',
      targetId: r.rows[0].id,
      detail: { purpose },
    });
    return { expiresAt: (r.rows[0].expires_at as Date).toISOString() };
  });
  if (!res) throw new DomainError('SUPPORT_ACCESS_REQUIRED', 'the franchise has not approved support access, or it has expired');
  return res;
}
export async function endSupportAccess(pool: Pool, ctx: PlatformContext, tenantId: string, requestId: string) {
  const tid = id(tenantId, 'franchise');
  const sid = id(requestId, 'support request');
  return withPlatform(pool, ctx, async (tx) => {
    const r = await tx.query(
      `UPDATE platform.support_access SET status = 'REVOKED' WHERE tenant_id = $1 AND id = $2 AND requested_by = $3 AND status IN ('REQUESTED','APPROVED') RETURNING id`,
      [tid, sid, ctx.actorId],
    );
    if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'no open request of yours');
    await writePlatformAudit(tx, { action: 'platform.support.end', tenantId: tid, targetType: 'platform.support_access', targetId: sid });
    return { id: sid, status: 'REVOKED' as const };
  });
}
/** Franchise side. */
export async function listSupportAccess(tx: Tx): Promise<SupportAccessView[]> {
  return (await tx.query(`SELECT ${SA} FROM platform.support_access ORDER BY requested_at DESC LIMIT 100`)).rows.map(saView);
}
export async function decideSupportAccess(tx: Tx, requestId: string, body: unknown): Promise<SupportAccessView> {
  const sid = id(requestId, 'support request');
  const b = obj(body, ['approve', 'hours', 'note']);
  if (typeof b.approve !== 'boolean') bad('approve', 'must be true or false');
  const hours = b.hours == null ? 4 : b.hours;
  if (b.approve && (!Number.isInteger(hours) || (hours as number) < 1 || (hours as number) > 24)) bad('hours', 'must be a whole number from 1 to 24');
  const note = text(b, 'note', 1, 300, false);
  const cur = (await tx.query(`SELECT status FROM platform.support_access WHERE id = $1 FOR UPDATE`, [sid])).rows[0];
  if (!cur) throw new DomainError('NOT_FOUND', 'support request not found');
  if (cur.status !== 'REQUESTED') throw new DomainError('INVALID_TRANSITION', `the request is ${cur.status}`);
  if (b.approve)
    await tx.query(
      `UPDATE platform.support_access SET status = 'APPROVED', decided_by = $2, decided_at = now(), expires_at = now() + make_interval(hours => $3::int), decision_note = $4 WHERE id = $1`,
      [sid, tx.ctx.actorId, hours, note],
    );
  else
    await tx.query(`UPDATE platform.support_access SET status = 'DENIED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [
      sid,
      tx.ctx.actorId,
      note,
    ]);
  await writeAudit(tx, { action: b.approve ? 'platform.support.approve' : 'platform.support.deny', targetType: 'platform.support_access', targetId: sid });
  return saView((await tx.query(`SELECT ${SA} FROM platform.support_access WHERE id = $1`, [sid])).rows[0]!);
}
export async function revokeSupportAccess(tx: Tx, requestId: string): Promise<SupportAccessView> {
  const sid = id(requestId, 'support request');
  const r = await tx.query(`UPDATE platform.support_access SET status = 'REVOKED' WHERE id = $1 AND status = 'APPROVED' RETURNING id`, [sid]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'no approved access with that id');
  await writeAudit(tx, { action: 'platform.support.revoke', targetType: 'platform.support_access', targetId: sid });
  return saView((await tx.query(`SELECT ${SA} FROM platform.support_access WHERE id = $1`, [sid])).rows[0]!);
}

// ---- UC-019 full data export ---------------------------------------------------------------------------------------------------------------------
const SECRET_COLUMN = /(enc|hash|secret|password|token|salt)$/i;
export interface DataExport {
  exportId: string;
  purpose: 'ON_REQUEST' | 'TERMINATION';
  generatedAt: string;
  tables: { table: string; rows: number }[];
  totalRows: number;
  sha256: string;
  data: Record<string, unknown[]>;
}
const MAX_EXPORT_ROWS = 200_000;
/**
 * Every row this franchise owns, table by table, as JSON. It runs in the franchise's own tenant transaction, so row-level security alone decides what is included - another franchise's data
 * can never appear. Columns that hold secrets (encrypted values, hashes, tokens) are left out. The export is recorded (who, when, row count, checksum) and audited.
 * Limits: built in memory (a franchise above 200,000 rows is refused until file storage exists, CR-40); the file formats (CSV/XLSX/ZIP) are a presentation step on top of this.
 */
export async function exportFranchiseData(tx: Tx, body: unknown): Promise<DataExport> {
  const purpose = (obj(body, ['purpose']).purpose ?? 'ON_REQUEST') as string;
  if (!['ON_REQUEST', 'TERMINATION'].includes(purpose)) bad('purpose', 'must be ON_REQUEST or TERMINATION');
  const tabs = await tx.query<{ s: string; t: string }>(
    `SELECT c.table_schema AS s, c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.column_name = 'tenant_id' AND c.table_schema NOT IN ('platform','shared','pg_catalog','information_schema')
        AND has_table_privilege(quote_ident(c.table_schema) || '.' || quote_ident(c.table_name), 'SELECT')
      ORDER BY 1, 2`,
  );
  const cols = await tx.query<{ s: string; t: string; c: string }>(
    `SELECT table_schema AS s, table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema NOT IN ('platform','shared','pg_catalog','information_schema')`,
  );
  const secret = new Map<string, string[]>();
  for (const c of cols.rows) if (SECRET_COLUMN.test(c.c)) secret.set(`${c.s}.${c.t}`, [...(secret.get(`${c.s}.${c.t}`) ?? []), c.c]);
  const data: Record<string, unknown[]> = {};
  const tables: { table: string; rows: number }[] = [];
  let total = 0;
  for (const { s, t } of tabs.rows) {
    const name = `${s}.${t}`;
    const drop = secret.get(name) ?? [];
    const r = await tx.query<{ j: unknown }>(
      `SELECT to_jsonb(x) - $1::text[] AS j FROM ${JSON.stringify(s)}.${JSON.stringify(t)} x LIMIT ${MAX_EXPORT_ROWS + 1}`,
      [drop],
    );
    total += r.rows.length;
    if (total > MAX_EXPORT_ROWS) throw new DomainError('EXPORT_TOO_LARGE', `more than ${MAX_EXPORT_ROWS} rows; ask support for a staged export`);
    if (r.rows.length === 0) continue;
    data[name] = r.rows.map((x) => x.j);
    tables.push({ table: name, rows: r.rows.length });
  }
  const sha256 = hashOf(JSON.stringify(data));
  const exportId = uuidv7();
  await tx.query(
    `INSERT INTO platform.data_export (tenant_id, id, purpose, requested_by, table_count, row_count, sha256) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [exportId, purpose, tx.ctx.actorId, tables.length, total, sha256],
  );
  await writeAudit(tx, {
    action: 'platform.data.export',
    targetType: 'platform.data_export',
    targetId: exportId,
    detail: { purpose, tables: tables.length, rows: total },
  });
  await writeOutbox(tx, { aggregateType: 'DataExport', aggregateId: exportId, eventType: 'DataExported', payload: { exportId, purpose, rows: total } });
  return { exportId, purpose: purpose as DataExport['purpose'], generatedAt: new Date().toISOString(), tables, totalRows: total, sha256, data };
}
export async function listDataExports(
  tx: Tx,
): Promise<{ id: string; purpose: string; tableCount: number; rowCount: number; sha256: string; createdAt: string }[]> {
  const r = await tx.query(`SELECT id, purpose, table_count, row_count::text, sha256, created_at FROM platform.data_export ORDER BY created_at DESC LIMIT 50`);
  return r.rows.map((x) => ({
    id: x.id,
    purpose: x.purpose,
    tableCount: x.table_count,
    rowCount: Number(x.row_count),
    sha256: x.sha256,
    createdAt: (x.created_at as Date).toISOString(),
  }));
}

// ---- UC-009 terminate with export ---------------------------------------------------------------------------------------------------------------
export const TERMINATION_EXPORT_MAX_AGE_DAYS = 30;
/**
 * ACTIVE or SUSPENDED -> TERMINATED (irreversible). Needs: a reason, the franchise code typed back, and a TERMINATION export made in the last 30 days. Data is NOT deleted - the retention period and
 * deletion are an owner decision (M01-OD-15); the request gate refuses every call of the franchise from now on (FRANCHISE_TERMINATED).
 */
export async function terminateFranchise(pool: Pool, ctx: PlatformContext, idem: Idem, tenantId: string, body: unknown) {
  const tid = id(tenantId, 'franchise');
  const b = obj(body, ['reason', 'confirmCode', 'exportId']);
  const reason = text(b, 'reason', 5, 500)!;
  const confirm = text(b, 'confirmCode', 1, 20)!;
  const exportId = typeof b.exportId === 'string' && UUID_RE.test(b.exportId) ? b.exportId : bad('exportId', 'is required: the id of the termination export');
  return withPlatform(pool, ctx, (tx) =>
    platformIdempotent<{ id: string; status: 'TERMINATED'; version: number }>(tx, 'platform.franchise.terminate', idem.key, idem.requestHash, async () => {
      const cur = (await tx.query(`SELECT id, code, status, version FROM platform.tenant WHERE id = $1 FOR UPDATE`, [tid])).rows[0];
      if (!cur) throw new DomainError('NOT_FOUND', 'franchise not found');
      if (!['ACTIVE', 'SUSPENDED'].includes(cur.status))
        throw new DomainError('INVALID_TRANSITION', `franchise status ${cur.status} -> TERMINATED is not allowed`);
      if (confirm !== cur.code) bad('confirmCode', 'does not match the franchise code');
      const ex = await tx.query(
        `SELECT 1 FROM platform.data_export WHERE tenant_id = $1 AND id = $2 AND purpose = 'TERMINATION' AND created_at > now() - make_interval(days => $3::int)`,
        [tid, exportId, TERMINATION_EXPORT_MAX_AGE_DAYS],
      );
      if (!ex.rows[0])
        throw new DomainError('EXPORT_REQUIRED', `a termination export of the last ${TERMINATION_EXPORT_MAX_AGE_DAYS} days is required before terminating`);
      const version = cur.version + 1;
      await tx.query(
        `UPDATE platform.tenant SET status = 'TERMINATED', status_reason = $2, status_changed_at = now(), status_changed_by = $3, version = $4 WHERE id = $1`,
        [tid, reason, ctx.actorId, version],
      );
      await writePlatformAudit(tx, {
        action: 'platform.franchise.terminate',
        tenantId: tid,
        targetType: 'platform.tenant',
        targetId: tid,
        detail: { from: cur.status, reason, exportId, version },
      });
      await emitTenantEvent(tx, tid, {
        aggregateType: 'Franchise',
        aggregateId: tid,
        aggregateVersion: version,
        eventType: 'FranchiseTerminated',
        payload: { tenantId: tid, status: 'TERMINATED' },
      });
      return { id: tid, status: 'TERMINATED' as const, version };
    }),
  );
}
