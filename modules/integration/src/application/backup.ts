// Backups, restore verification and disaster-recovery exercises (UC-276, UC-401, UC-402).
// A backup is a franchise's own data (every table with a tenant_id, read under row-level security, so no other franchise's row can get in), written as an encrypted file to a BackupStore.
// Limits that are stated, not hidden: each table is read in one statement, so a table is consistent in itself, but two tables are not read at one instant (a whole-database snapshot is the
// infrastructure backup, docs/engineering/runbook-backup-restore.md); the file is built in memory, which suits a franchise's data, not a data warehouse.
import { DomainError, withTenant, writeAudit } from '#kernel';
import type { Pool, RequestContext, Tx } from '#kernel';
import { BACKUP_FORMAT, drPassed, drift, equalManifests, keyFor, open, readCounts, seal, sha256 } from '../domain/backup.ts';
import type { Check, Manifest } from '../domain/backup.ts';
import { assertId, bad, int, iso, isoDate, notFound, obj, optText, text } from './common.ts';

/** Where the sealed files live. `location` is a reference the store understands (a path, an object key), never a credential. */
export interface BackupStore {
  put(tenantId: string, backupId: string, bytes: Buffer): Promise<string>;
  get(location: string): Promise<Buffer | null>;
  delete(location: string): Promise<void>;
}
export interface BackupDeps {
  secret: string | null;
  store: BackupStore | null;
}
const need = (d: BackupDeps): { secret: string; store: BackupStore } => {
  if (!d.secret || d.secret.length < 32 || !d.store)
    throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'backups are not configured on this server (INTEGRATION_SECRET and a backup store)');
  return { secret: d.secret, store: d.store };
};

/** Tables that hold a franchise's rows and may be read by the application role. Rebuildable noise is left out: idempotency keys and consumer bookkeeping. */
const SKIP = new Set(['shared.idempotency_record', 'shared.processed_event']);
export async function backupTables(tx: Tx): Promise<string[]> {
  const r = await tx.query<{ t: string }>(
    `SELECT c.table_schema || '.' || c.table_name AS t
       FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.column_name = 'tenant_id' AND c.table_schema NOT IN ('pg_catalog','information_schema')
        AND has_table_privilege(current_user, quote_ident(c.table_schema) || '.' || quote_ident(c.table_name), 'SELECT')
      ORDER BY 1`,
  );
  return r.rows.map((x) => x.t).filter((t) => !SKIP.has(t));
}
const ident = (qualified: string): string =>
  qualified
    .split('.')
    .map((p) => `"${p.replace(/"/g, '""')}"`)
    .join('.');

/** Row counts of the live tables, for the drift line of a verification. */
export async function liveCounts(tx: Tx, tables: readonly string[]): Promise<Manifest> {
  const m: Manifest = {};
  for (const t of tables) m[t] = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM ${ident(t)}`)).rows[0]!.n);
  return m;
}

export interface BackupView {
  id: string;
  kind: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  trigger: string;
  tableCount: number | null;
  rowCount: number | null;
  bytes: number | null;
  checksum: string | null;
  encrypted: boolean;
  retainUntil: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}
const BCOLS = `id, kind, status, trigger, table_count, row_count, bytes, checksum, encrypted, retain_until, error, started_at, finished_at`;
const bview = (r: Record<string, unknown>): BackupView => ({
  id: r.id as string,
  kind: r.kind as string,
  status: r.status as BackupView['status'],
  trigger: r.trigger as string,
  tableCount: (r.table_count as number | null) ?? null,
  rowCount: r.row_count === null || r.row_count === undefined ? null : Number(r.row_count),
  bytes: r.bytes === null || r.bytes === undefined ? null : Number(r.bytes),
  checksum: (r.checksum as string | null) ?? null,
  encrypted: r.encrypted as boolean,
  retainUntil: r.retain_until instanceof Date ? r.retain_until.toISOString().slice(0, 10) : ((r.retain_until as string | null) ?? null),
  error: (r.error as string | null) ?? null,
  startedAt: iso(r.started_at),
  finishedAt: iso(r.finished_at),
});

const RETAIN_DAYS = 30;

/** Makes one backup of the franchise. A failure is recorded on the job and rethrown as BACKUP_FAILED. */
export async function runBackup(pool: Pool, ctx: RequestContext, trigger: 'SCHEDULE' | 'MANUAL', d: BackupDeps): Promise<BackupView> {
  const { secret, store } = need(d);
  const id = await withTenant(pool, ctx, async (tx) => {
    const running = await tx.query(`SELECT 1 FROM integration.backup_job WHERE status = 'RUNNING' AND started_at > now() - interval '30 minutes'`);
    if ((running.rowCount ?? 0) > 0) throw new DomainError('INVALID_TRANSITION', 'a backup is already running');
    const i = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
    await tx.query(`INSERT INTO integration.backup_job (tenant_id, id, status, trigger, created_by) VALUES (shared.current_tenant(), $1, 'RUNNING', $2, $3)`, [
      i,
      trigger,
      ctx.actorId,
    ]);
    return i;
  });
  try {
    const built = await withTenant(pool, ctx, async (tx) => {
      const tables = await backupTables(tx);
      const lines: string[] = [
        JSON.stringify({ $header: { format: BACKUP_FORMAT, tenantId: ctx.tenantId, createdAt: new Date().toISOString(), tables: tables.length } }),
      ];
      const manifest: Manifest = {};
      for (const t of tables) {
        lines.push(JSON.stringify({ $table: t }));
        const rows = await tx.query<{ j: string }>(`SELECT row_to_json(x)::text AS j FROM ${ident(t)} x`);
        manifest[t] = rows.rows.length;
        for (const r of rows.rows) lines.push(r.j);
      }
      lines.push(JSON.stringify({ $trailer: manifest }));
      return { plain: Buffer.from(`${lines.join('\n')}\n`, 'utf8'), manifest };
    });
    const sealed = seal(built.plain, keyFor(secret, ctx.tenantId));
    const location = await store.put(ctx.tenantId, id, sealed);
    const rows = Object.values(built.manifest).reduce((a, b) => a + b, 0);
    return await withTenant(pool, ctx, async (tx) => {
      const r = await tx.query(
        `UPDATE integration.backup_job SET status = 'COMPLETED', manifest = $2::jsonb, table_count = $3, row_count = $4, bytes = $5, checksum = $6, location = $7,
                retain_until = current_date + $8::int, finished_at = now() WHERE id = $1 RETURNING ${BCOLS}`,
        [id, JSON.stringify(built.manifest), Object.keys(built.manifest).length, rows, sealed.length, sha256(sealed), location, RETAIN_DAYS],
      );
      await writeAudit(tx, {
        action: 'integration.backup.complete',
        targetType: 'backup_job',
        targetId: id,
        detail: { trigger, tables: Object.keys(built.manifest).length, rows, bytes: sealed.length },
      });
      return bview(r.rows[0]!);
    });
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await withTenant(pool, ctx, (tx) =>
      tx.query(`UPDATE integration.backup_job SET status = 'FAILED', error = $2, finished_at = now() WHERE id = $1`, [id, message]),
    );
    throw new DomainError('BACKUP_FAILED', message);
  }
}

export async function listBackups(tx: Tx, limit = 30): Promise<BackupView[]> {
  return (
    await tx.query(`SELECT ${BCOLS} FROM integration.backup_job ORDER BY started_at DESC, id DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 100)])
  ).rows.map(bview);
}

export interface VerificationView {
  id: string;
  backupId: string;
  status: 'PASSED' | 'FAILED';
  checks: Check[];
  drift: { table: string; backup: number; live: number }[];
  durationMs: number | null;
  verifiedAt: string | null;
}

/**
 * Proves a backup can be used (UC-401): the file is there, its checksum is the recorded one, it opens with this franchise's key, it is well formed, belongs to this franchise, and holds exactly
 * the row counts of its manifest. The result is kept, never edited. A restore into an empty database is the stronger test and is done by `restoreInto` (scripts/ops/restore-tenant.ts).
 */
export async function verifyBackup(tx: Tx, backupId: string, d: BackupDeps): Promise<VerificationView> {
  const { secret, store } = need(d);
  assertId(backupId, 'backup');
  const t0 = Date.now();
  const b = (
    await tx.query<{ status: string; location: string | null; checksum: string | null; manifest: Manifest | null }>(
      `SELECT status, location, checksum, manifest FROM integration.backup_job WHERE id = $1`,
      [backupId],
    )
  ).rows[0];
  if (!b) throw notFound('backup');
  if (b.status !== 'COMPLETED' || !b.location || !b.manifest) throw new DomainError('INVALID_TRANSITION', 'only a completed backup can be verified');
  const checks: Check[] = [];
  const push = (name: string, ok: boolean, detail?: string): boolean => {
    checks.push({ name, ok, ...(detail ? { detail } : {}) });
    return ok;
  };
  let live: Manifest = {};
  const file = await store.get(b.location);
  let plain: Buffer | null = null;
  if (push('file present', !!file, file ? undefined : 'the store has no file at the recorded location') && file) {
    if (push('checksum equals the recorded one', sha256(file) === b.checksum)) {
      try {
        plain = open(file, keyFor(secret, tx.ctx.tenantId));
        push('opens with this franchise key', true);
      } catch {
        push('opens with this franchise key', false, 'authentication of the file failed (wrong key or damaged)');
      }
    }
  }
  if (plain) {
    const got = readCounts(plain);
    push('well formed (header, tables, trailer)', got.wellFormed);
    push('belongs to this franchise', got.tenantId === tx.ctx.tenantId);
    push(
      'row counts equal the manifest',
      equalManifests(got.counts, b.manifest),
      equalManifests(got.counts, b.manifest) ? undefined : 'the rows in the file differ from the recorded counts',
    );
    push('trailer equals the rows read', got.trailer !== null && equalManifests(got.trailer, got.counts));
    live = await liveCounts(tx, Object.keys(b.manifest));
  }
  const status = checks.every((c) => c.ok) ? 'PASSED' : 'FAILED';
  const dr = plain ? drift(b.manifest, live) : [];
  const ms = Date.now() - t0;
  const r = await tx.query<{ id: string; verified_at: Date }>(
    `INSERT INTO integration.restore_verification (tenant_id, id, backup_id, status, checks, drift, duration_ms, verified_by)
     VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3::jsonb, $4::jsonb, $5, $6) RETURNING id, verified_at`,
    [backupId, status, JSON.stringify(checks), JSON.stringify(dr), ms, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'integration.backup.verify',
    targetType: 'backup_job',
    targetId: backupId,
    outcome: status === 'PASSED' ? 'SUCCESS' : 'FAILED',
    detail: { checks: checks.filter((c) => !c.ok).map((c) => c.name) },
  });
  return { id: r.rows[0]!.id, backupId, status, checks, drift: dr, durationMs: ms, verifiedAt: iso(r.rows[0]!.verified_at) };
}

export async function listVerifications(tx: Tx, backupId?: string): Promise<VerificationView[]> {
  if (backupId) assertId(backupId, 'backup');
  return (
    await tx.query(
      `SELECT id, backup_id, status, checks, drift, duration_ms, verified_at FROM integration.restore_verification WHERE ($1::uuid IS NULL OR backup_id = $1) ORDER BY verified_at DESC, id DESC LIMIT 50`,
      [backupId ?? null],
    )
  ).rows.map((x) => ({
    id: x.id,
    backupId: x.backup_id,
    status: x.status,
    checks: x.checks,
    drift: x.drift ?? [],
    durationMs: x.duration_ms,
    verifiedAt: iso(x.verified_at),
  }));
}

/** The decrypted file of a backup, for the restore tool. The caller must be the franchise's own session (permission integration.backup.manage). */
export async function readBackup(tx: Tx, backupId: string, d: BackupDeps): Promise<Buffer> {
  const { secret, store } = need(d);
  assertId(backupId, 'backup');
  const b = (
    await tx.query<{ status: string; location: string | null; checksum: string | null }>(
      `SELECT status, location, checksum FROM integration.backup_job WHERE id = $1`,
      [backupId],
    )
  ).rows[0];
  if (!b) throw notFound('backup');
  if (b.status !== 'COMPLETED' || !b.location) throw new DomainError('INVALID_TRANSITION', 'only a completed backup can be read');
  const file = await store.get(b.location);
  if (!file || sha256(file) !== b.checksum) throw new DomainError('BACKUP_CORRUPT', 'the stored file is missing or does not match its checksum');
  await writeAudit(tx, { action: 'integration.backup.read', targetType: 'backup_job', targetId: backupId });
  return open(file, keyFor(secret, tx.ctx.tenantId));
}

/**
 * Restore into an EMPTY database (a recovery environment or a drill), never into a live one. `db.query` must run as a role that may switch off foreign-key triggers
 * (`session_replication_role = replica`, a superuser); rows are inserted with json_populate_record, so column order and types come from the target table. Returns the rows written per table.
 */
export async function restoreInto(db: { query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> }, plain: Buffer): Promise<Manifest> {
  const written: Manifest = {};
  // generated and "always" identity columns cannot be written; they are recomputed by the database, so they are left out of the column list
  const insertSql = new Map<string, string>();
  const sqlFor = async (t: string): Promise<string> => {
    const have = insertSql.get(t);
    if (have) return have;
    const [schema, name] = t.split('.') as [string, string];
    const cols = (
      (await db.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND is_generated = 'NEVER' AND coalesce(identity_generation, '') <> 'ALWAYS' ORDER BY ordinal_position`,
        [schema, name],
      )) as { rows: { column_name: string }[] }
    ).rows.map((r) => `"${r.column_name.replace(/"/g, '""')}"`);
    if (cols.length === 0) throw new DomainError('BACKUP_CORRUPT', `table ${t} does not exist in this database`);
    const sql = `INSERT INTO ${ident(t)} (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM json_populate_record(NULL::${ident(t)}, $1::json)`;
    insertSql.set(t, sql);
    return sql;
  };
  await db.query('SET session_replication_role = replica');
  let table: string | null = null;
  for (const line of plain.toString('utf8').split('\n')) {
    if (line === '') continue;
    const o = JSON.parse(line) as Record<string, unknown>;
    if (o.$header || o.$trailer) continue;
    if (typeof o.$table === 'string') {
      if (!/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/.test(o.$table)) throw new DomainError('BACKUP_CORRUPT', 'a table name in the backup is not valid');
      table = o.$table;
      written[table] = 0;
      continue;
    }
    if (!table) throw new DomainError('BACKUP_CORRUPT', 'a row appears before its table');
    await db.query(await sqlFor(table), [line]);
    written[table] = (written[table] ?? 0) + 1;
  }
  await db.query('SET session_replication_role = DEFAULT');
  return written;
}

// ---- disaster-recovery exercises (UC-402) ---------------------------------------------------------------------------------------------------------------------------
export const DR_SCENARIOS = ['DATABASE_LOSS', 'REGION_OUTAGE', 'CORRUPTION', 'RANSOMWARE', 'ACCIDENTAL_DELETE', 'PROVIDER_OUTAGE'] as const;
export interface ExerciseView {
  id: string;
  scenario: string;
  title: string;
  plannedFor: string;
  status: 'PLANNED' | 'COMPLETED' | 'CANCELLED';
  rtoTargetMin: number;
  rpoTargetMin: number;
  rtoActualMin: number | null;
  rpoActualMin: number | null;
  passed: boolean | null;
  backupId: string | null;
  findings: string | null;
  actions: { text: string; owner: string; due: string | null; done: boolean }[];
  completedAt: string | null;
}
const ECOLS = `id, scenario, title, planned_for, status, rto_target_min, rpo_target_min, rto_actual_min, rpo_actual_min, passed, backup_id, findings, actions, completed_at`;
const eview = (r: Record<string, unknown>): ExerciseView => ({
  id: r.id as string,
  scenario: r.scenario as string,
  title: r.title as string,
  plannedFor: r.planned_for instanceof Date ? r.planned_for.toISOString().slice(0, 10) : String(r.planned_for),
  status: r.status as ExerciseView['status'],
  rtoTargetMin: r.rto_target_min as number,
  rpoTargetMin: r.rpo_target_min as number,
  rtoActualMin: (r.rto_actual_min as number | null) ?? null,
  rpoActualMin: (r.rpo_actual_min as number | null) ?? null,
  passed: (r.passed as boolean | null) ?? null,
  backupId: (r.backup_id as string | null) ?? null,
  findings: (r.findings as string | null) ?? null,
  actions: (r.actions as ExerciseView['actions']) ?? [],
  completedAt: iso(r.completed_at),
});

export async function planExercise(tx: Tx, body: unknown): Promise<ExerciseView> {
  const b = obj(body);
  if (!(DR_SCENARIOS as readonly string[]).includes(String(b.scenario))) throw bad('scenario', `must be one of ${DR_SCENARIOS.join(', ')}`);
  const title = text(b.title, 'title', 3, 150);
  const plannedFor = isoDate(b.plannedFor, 'plannedFor');
  const rto = int(b.rtoTargetMin, 'rtoTargetMin', 1, 10080);
  const rpo = int(b.rpoTargetMin, 'rpoTargetMin', 0, 10080);
  const r = await tx.query(
    `INSERT INTO integration.dr_exercise (tenant_id, id, scenario, title, planned_for, rto_target_min, rpo_target_min, created_by)
     VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6) RETURNING ${ECOLS}`,
    [b.scenario, title, plannedFor, rto, rpo, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'integration.dr.plan',
    targetType: 'dr_exercise',
    targetId: r.rows[0]!.id as string,
    detail: { scenario: b.scenario, plannedFor },
  });
  return eview(r.rows[0]!);
}
export async function listExercises(tx: Tx): Promise<ExerciseView[]> {
  return (await tx.query(`SELECT ${ECOLS} FROM integration.dr_exercise ORDER BY planned_for DESC, id DESC LIMIT 100`)).rows.map(eview);
}
/** Records what happened. The verdict is computed from the numbers, not typed: back in service within the RTO and no more data lost than the RPO. */
export async function completeExercise(tx: Tx, id: string, body: unknown): Promise<ExerciseView> {
  assertId(id, 'exercise');
  const b = obj(body);
  const cur = (
    await tx.query<{ status: string; rto_target_min: number; rpo_target_min: number }>(
      `SELECT status, rto_target_min, rpo_target_min FROM integration.dr_exercise WHERE id = $1 FOR UPDATE`,
      [id],
    )
  ).rows[0];
  if (!cur) throw notFound('exercise');
  if (cur.status !== 'PLANNED') throw new DomainError('INVALID_TRANSITION', `an exercise that is ${cur.status.toLowerCase()} cannot be completed`);
  const rto = int(b.rtoActualMin, 'rtoActualMin', 0, 100000);
  const rpo = int(b.rpoActualMin, 'rpoActualMin', 0, 100000);
  const findings = optText(b.findings, 'findings', 2000);
  let backupId: string | null = null;
  if (b.backupId !== undefined && b.backupId !== null) {
    assertId(b.backupId, 'backup');
    backupId = b.backupId as string;
    if (!(await tx.query(`SELECT 1 FROM integration.backup_job WHERE id = $1`, [backupId])).rowCount) throw notFound('backup');
  }
  const actions = Array.isArray(b.actions)
    ? b.actions.slice(0, 30).map((a, i) => {
        const o = obj(a);
        return {
          text: text(o.text, `actions[${i}].text`, 3, 300),
          owner: text(o.owner, `actions[${i}].owner`, 2, 80),
          due: o.due ? isoDate(o.due, `actions[${i}].due`) : null,
          done: o.done === true,
        };
      })
    : [];
  const passed = drPassed({ rtoTarget: cur.rto_target_min, rpoTarget: cur.rpo_target_min, rtoActual: rto, rpoActual: rpo });
  const r = await tx.query(
    `UPDATE integration.dr_exercise SET status = 'COMPLETED', rto_actual_min = $2, rpo_actual_min = $3, passed = $4, backup_id = $5, findings = $6, actions = $7::jsonb,
            completed_by = $8, completed_at = now() WHERE id = $1 RETURNING ${ECOLS}`,
    [id, rto, rpo, passed, backupId, findings, JSON.stringify(actions), tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'integration.dr.complete',
    targetType: 'dr_exercise',
    targetId: id,
    outcome: passed ? 'SUCCESS' : 'FAILED',
    detail: { rto, rpo, passed },
  });
  return eview(r.rows[0]!);
}
export async function cancelExercise(tx: Tx, id: string): Promise<ExerciseView> {
  assertId(id, 'exercise');
  const r = await tx.query(`UPDATE integration.dr_exercise SET status = 'CANCELLED' WHERE id = $1 AND status = 'PLANNED' RETURNING ${ECOLS}`, [id]);
  if (!r.rows[0]) {
    if (!(await tx.query(`SELECT 1 FROM integration.dr_exercise WHERE id = $1`, [id])).rowCount) throw notFound('exercise');
    throw new DomainError('INVALID_TRANSITION', 'only a planned exercise can be cancelled');
  }
  return eview(r.rows[0]);
}
/** Months since the last completed exercise that passed, for the overview. */
export async function exerciseStatus(tx: Tx): Promise<{ lastCompletedAt: string | null; lastPassed: boolean | null; overdue: boolean }> {
  const r = (
    await tx.query<{ completed_at: Date; passed: boolean }>(
      `SELECT completed_at, passed FROM integration.dr_exercise WHERE status = 'COMPLETED' ORDER BY completed_at DESC LIMIT 1`,
    )
  ).rows[0];
  const overdue = !r || Date.now() - r.completed_at.getTime() > 183 * 86400_000;
  return { lastCompletedAt: iso(r?.completed_at ?? null), lastPassed: r?.passed ?? null, overdue };
}
