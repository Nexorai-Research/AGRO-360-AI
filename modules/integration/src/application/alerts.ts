// Alerts that reach a person (UC-278, UC-276) and the platform operator's view (UC-278 status page, UC-276 backup status).
// An alert is raised from facts the platform already records (SLOs, integrity findings, backups, webhooks, connectors, sync, DR exercises); one open alert per kind and subject; it closes
// itself when the cause is gone; the first time it opens it also becomes an `AlertRaised` event, so a webhook subscription (or, later, the staff message channel) can carry it to a phone.
import { DomainError, writeAudit, writeOutbox } from '#kernel';
import type { PlatformTx, Tx } from '#kernel';
import { assertId, bad, iso, notFound, obj } from './common.ts';
import { healthView, takeSamples } from './health.ts';
import { exerciseStatus } from './backup.ts';

export type AlertKind =
  | 'SLO_BREACHED'
  | 'INTEGRITY_CRITICAL'
  | 'BACKUP_FAILED'
  | 'BACKUP_LATE'
  | 'WEBHOOK_DISABLED'
  | 'JOB_FAILING'
  | 'CONNECTOR_CIRCUIT'
  | 'SYNC_CONFLICTS'
  | 'DR_OVERDUE';
interface Cause {
  kind: AlertKind;
  subject: string;
  message: string;
  severity: 'CRITICAL' | 'WARNING';
}

/** What is wrong right now, from the records. Pure reads. */
export async function currentCauses(tx: Tx): Promise<Cause[]> {
  const out: Cause[] = [];
  const h = await healthView(tx);
  for (const s of h.services)
    if (s.state === 'BREACHED')
      out.push({
        kind: 'SLO_BREACHED',
        subject: s.service,
        message: `${s.service} availability is ${s.availability} percent, the target is ${s.objective}`,
        severity: 'CRITICAL',
      });
  const crit = Number(
    (await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.integrity_finding WHERE status <> 'RESOLVED' AND severity = 'CRITICAL'`)).rows[0]!.n,
  );
  if (crit > 0)
    out.push({
      kind: 'INTEGRITY_CRITICAL',
      subject: 'integrity',
      message: `${crit} critical integrity finding${crit === 1 ? '' : 's'} open (books or stock do not agree with their records)`,
      severity: 'CRITICAL',
    });
  const b = (
    await tx.query<{ status: string | null; any: boolean; age: string | null }>(
      `SELECT (SELECT status FROM integration.backup_job ORDER BY started_at DESC LIMIT 1) AS status, count(*) > 0 AS any,
            (extract(epoch FROM now() - max(finished_at) FILTER (WHERE status = 'COMPLETED')) / 3600)::text AS age FROM integration.backup_job`,
    )
  ).rows[0]!;
  if (b.any && b.status === 'FAILED') out.push({ kind: 'BACKUP_FAILED', subject: 'franchise-backup', message: 'the last backup failed', severity: 'CRITICAL' });
  else if (b.any && b.age !== null && Number(b.age) > 36)
    out.push({
      kind: 'BACKUP_LATE',
      subject: 'franchise-backup',
      message: `the last good backup is ${Math.round(Number(b.age))} hours old`,
      severity: 'WARNING',
    });
  for (const w of (
    await tx.query<{ id: string; name: string; disabled_reason: string | null }>(
      `SELECT id, name, disabled_reason FROM integration.webhook_subscription WHERE status = 'DISABLED' AND disabled_reason IS NOT NULL AND disabled_reason <> 'switched off by a person'`,
    )
  ).rows)
    out.push({ kind: 'WEBHOOK_DISABLED', subject: w.id, message: `webhook "${w.name}" was switched off: ${w.disabled_reason}`, severity: 'WARNING' });
  for (const j of (
    await tx.query<{ job_key: string; bad: string }>(
      `SELECT job_key, count(*) AS bad FROM integration.job_run WHERE status = 'FAILED' AND started_at > now() - interval '6 hours' GROUP BY job_key HAVING count(*) >= 3`,
    )
  ).rows)
    out.push({ kind: 'JOB_FAILING', subject: j.job_key, message: `job ${j.job_key} failed ${j.bad} times in 6 hours`, severity: 'WARNING' });
  for (const c of (
    await tx.query<{ id: string; name: string }>(`SELECT id, name FROM integration.connection WHERE status = 'ACTIVE' AND circuit_open_until > now()`)
  ).rows)
    out.push({ kind: 'CONNECTOR_CIRCUIT', subject: c.id, message: `calls to "${c.name}" are paused after repeated failures`, severity: 'WARNING' });
  const sc = Number(
    (await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.sync_conflict WHERE status = 'OPEN' AND created_at < now() - interval '24 hours'`))
      .rows[0]!.n,
  );
  if (sc > 0)
    out.push({
      kind: 'SYNC_CONFLICTS',
      subject: 'sync',
      message: `${sc} offline operation${sc === 1 ? '' : 's'} waiting for a decision for over a day`,
      severity: 'WARNING',
    });
  if ((await exerciseStatus(tx)).overdue && b.any)
    out.push({ kind: 'DR_OVERDUE', subject: 'dr', message: 'no disaster-recovery exercise has been completed in the last six months', severity: 'WARNING' });
  return out;
}

export interface AlertView {
  id: string;
  kind: string;
  subject: string;
  message: string;
  severity: string;
  status: string;
  occurrences: number;
  firstSeen: string | null;
  lastSeen: string | null;
}
const COLS = `id, kind, subject, message, severity, status, occurrences, first_seen, last_seen`;
const view = (r: Record<string, unknown>): AlertView => ({
  id: r.id as string,
  kind: r.kind as string,
  subject: r.subject as string,
  message: r.message as string,
  severity: r.severity as string,
  status: r.status as string,
  occurrences: r.occurrences as number,
  firstSeen: iso(r.first_seen),
  lastSeen: iso(r.last_seen),
});

/** Raises what is wrong, refreshes what is still wrong, and closes what is no longer wrong. Idempotent; run by the health job. */
export async function evaluateAlerts(tx: Tx): Promise<{ raised: number; refreshed: number; resolved: number }> {
  const causes = await currentCauses(tx);
  let raised = 0;
  let refreshed = 0;
  for (const c of causes) {
    const r = await tx.query<{ id: string; inserted: boolean }>(
      `INSERT INTO integration.alert (tenant_id, id, kind, subject, message, severity) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4)
       ON CONFLICT (tenant_id, kind, subject) WHERE status <> 'RESOLVED' DO UPDATE SET last_seen = now(), occurrences = integration.alert.occurrences + 1, message = EXCLUDED.message, severity = EXCLUDED.severity
       RETURNING id, (xmax = 0) AS inserted`,
      [c.kind, c.subject, c.message, c.severity],
    );
    if (r.rows[0]!.inserted) {
      raised++;
      await writeOutbox(tx, {
        aggregateType: 'alert',
        aggregateId: r.rows[0]!.id,
        eventType: 'AlertRaised',
        payload: { kind: c.kind, subject: c.subject, message: c.message, severity: c.severity },
      });
    } else refreshed++;
  }
  const keep = causes.map((c) => `${c.kind}\u0000${c.subject}`);
  const open = (await tx.query<{ id: string; kind: string; subject: string }>(`SELECT id, kind, subject FROM integration.alert WHERE status <> 'RESOLVED'`))
    .rows;
  let resolved = 0;
  for (const a of open)
    if (!keep.includes(`${a.kind}\u0000${a.subject}`)) {
      await tx.query(`UPDATE integration.alert SET status = 'RESOLVED', resolved_at = now() WHERE id = $1`, [a.id]);
      resolved++;
    }
  return { raised, refreshed, resolved };
}
export async function listAlerts(tx: Tx, status?: string): Promise<AlertView[]> {
  if (status && !['OPEN', 'ACKNOWLEDGED', 'RESOLVED'].includes(status)) throw bad('status', 'must be OPEN, ACKNOWLEDGED or RESOLVED');
  return (
    await tx.query(
      `SELECT ${COLS} FROM integration.alert WHERE ($1::text IS NULL OR status = $1) ORDER BY (severity = 'CRITICAL') DESC, last_seen DESC LIMIT 200`,
      [status ?? null],
    )
  ).rows.map(view);
}
export async function acknowledgeAlert(tx: Tx, id: string): Promise<AlertView> {
  assertId(id, 'alert');
  const r = await tx.query(`UPDATE integration.alert SET status = 'ACKNOWLEDGED', acknowledged_by = $2 WHERE id = $1 AND status = 'OPEN' RETURNING ${COLS}`, [
    id,
    tx.ctx.actorId,
  ]);
  if (!r.rows[0]) {
    if (!(await tx.query(`SELECT 1 FROM integration.alert WHERE id = $1`, [id])).rowCount) throw notFound('alert');
    throw new DomainError('INVALID_TRANSITION', 'only an open alert can be acknowledged');
  }
  await writeAudit(tx, { action: 'integration.alert.ack', targetType: 'alert', targetId: id });
  return view(r.rows[0]);
}

// ---- platform operator ---------------------------------------------------------------------------------------------------------------------------------------------------------
export const FULL_LATE_HOURS = 26;
export const WAL_LATE_MINUTES = 15;
export async function reportInfraBackup(tx: PlatformTx, body: unknown) {
  const b = obj(body);
  if (!['FULL', 'DIFF', 'WAL'].includes(String(b.kind))) throw bad('kind', 'must be FULL, DIFF or WAL');
  if (typeof b.ok !== 'boolean') throw bad('ok', 'must be true or false');
  const size = b.sizeBytes === undefined || b.sizeBytes === null ? null : Number(b.sizeBytes);
  if (size !== null && (!Number.isInteger(size) || size < 0)) throw bad('sizeBytes', 'must be a whole number of bytes');
  const detail = typeof b.detail === 'string' ? b.detail.slice(0, 300) : null;
  await tx.query(`INSERT INTO integration.infra_backup_report (id, kind, ok, size_bytes, detail, reported_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`, [
    b.kind,
    b.ok,
    size,
    detail,
    tx.ctx.actorId,
  ]);
  return infraBackupStatus(tx);
}
export interface InfraBackupStatus {
  state: 'OK' | 'LATE' | 'FAILED' | 'NO_REPORTS';
  full: { lastOkAt: string | null; lastAt: string | null; lastOk: boolean | null };
  wal: { lastOkAt: string | null; lastAt: string | null; lastOk: boolean | null };
  problems: string[];
}
export async function infraBackupStatus(tx: PlatformTx, now: Date = new Date()): Promise<InfraBackupStatus> {
  const one = async (kinds: string[]) => {
    const last = (
      await tx.query<{ ok: boolean; reported_at: Date }>(
        `SELECT ok, reported_at FROM integration.infra_backup_report WHERE kind = ANY($1::text[]) ORDER BY reported_at DESC LIMIT 1`,
        [kinds],
      )
    ).rows[0];
    const lastOk = (
      await tx.query<{ reported_at: Date }>(
        `SELECT reported_at FROM integration.infra_backup_report WHERE kind = ANY($1::text[]) AND ok ORDER BY reported_at DESC LIMIT 1`,
        [kinds],
      )
    ).rows[0];
    return {
      lastOkAt: iso(lastOk?.reported_at ?? null),
      lastAt: iso(last?.reported_at ?? null),
      lastOk: last?.ok ?? null,
      okTime: lastOk?.reported_at ?? null,
    };
  };
  const full = await one(['FULL']);
  const wal = await one(['WAL']);
  const problems: string[] = [];
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.infra_backup_report`)).rows[0]!.n);
  if (total === 0)
    return {
      state: 'NO_REPORTS',
      full: strip(full),
      wal: strip(wal),
      problems: ['no backup has ever been reported; the whole-database backup is not running or not reporting'],
    };
  if (full.lastOk === false) problems.push('the last full backup failed');
  if (!full.okTime || now.getTime() - full.okTime.getTime() > FULL_LATE_HOURS * 3_600_000)
    problems.push(`no good full backup in the last ${FULL_LATE_HOURS} hours`);
  if (wal.lastOk === false) problems.push('WAL archiving reported a failure');
  if (!wal.okTime || now.getTime() - wal.okTime.getTime() > WAL_LATE_MINUTES * 60_000)
    problems.push(`no WAL archive report in the last ${WAL_LATE_MINUTES} minutes (point-in-time recovery is at risk)`);
  const failed = full.lastOk === false || wal.lastOk === false;
  return { state: problems.length === 0 ? 'OK' : failed ? 'FAILED' : 'LATE', full: strip(full), wal: strip(wal), problems };
}
const strip = (x: { lastOkAt: string | null; lastAt: string | null; lastOk: boolean | null }) => ({ lastOkAt: x.lastOkAt, lastAt: x.lastAt, lastOk: x.lastOk });

/** One page for the platform operator: numbers across all franchises (from a function that returns counts only) and the infrastructure backup state. */
export async function platformStatus(tx: PlatformTx, now: Date = new Date()) {
  const counts = (await tx.query<{ s: Record<string, unknown> }>(`SELECT integration.platform_status() AS s`)).rows[0]!.s;
  const backups = await infraBackupStatus(tx, now);
  const problems: string[] = [...backups.problems];
  const n = (k: string): number => Number(counts[k] ?? 0);
  if (n('openCriticalFindings') > 0)
    problems.push(`${n('openCriticalFindings')} critical integrity finding(s) in ${n('franchisesWithCriticalFindings')} franchise(s)`);
  if (n('franchisesWithFailingJobs') > 0) problems.push(`jobs failed in ${n('franchisesWithFailingJobs')} franchise(s) in the last 24 hours`);
  if (n('outboxOldestSeconds') > 600) problems.push(`business events have been waiting ${Math.round(n('outboxOldestSeconds') / 60)} minutes to be published`);
  if (n('franchisesWithoutRecentBackup') > 0) problems.push(`${n('franchisesWithoutRecentBackup')} franchise(s) have no good backup in 36 hours`);
  return { overall: problems.length === 0 ? 'HEALTHY' : 'ATTENTION', problems, counts, backups, at: now.toISOString() };
}

/** The health job: take the samples, then raise or close alerts from what they and the other records show. */
export async function healthPass(tx: Tx): Promise<{ samples: number; alerts: { raised: number; refreshed: number; resolved: number } }> {
  const samples = (await takeSamples(tx)).length;
  return { samples, alerts: await evaluateAlerts(tx) };
}
