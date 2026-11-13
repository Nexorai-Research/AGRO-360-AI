// The job runner (UC-278). One place decides whether a job runs for a franchise, runs it, and writes down what happened. The timer (apps/api/src/scheduler.ts) and the "run now" endpoint both
// go through runTenantJob, so a suspended franchise is skipped everywhere (CR-022) and every run is visible in the history.
import { DomainError, withTenant, writeAudit } from '#kernel';
import type { Pool, RequestContext, Tx } from '#kernel';
import { STALE_RUN_MINUTES, decideRun, jobDef, JOB_DEFS } from '../domain/jobs.ts';
import type { SkipReason, TenantStatus } from '../domain/jobs.ts';
import { assertId, bad, iso, int, obj } from './common.ts';

export interface JobOutcome {
  jobKey: string;
  status: 'OK' | 'FAILED' | 'SKIPPED';
  skipReason?: SkipReason;
  runId: string;
  result?: unknown;
  error?: string;
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/**
 * Runs `work` for one franchise unless the rules say not to. Three short transactions: decide and claim, the work itself, and the result. A failing job is recorded and returned, never thrown,
 * so one franchise or one job cannot stop the rest of a pass. `work` receives its own tenant transaction; whatever it writes commits only if it finishes.
 */
export async function runTenantJob(
  pool: Pool,
  tenantId: string,
  jobKey: string,
  trigger: 'SCHEDULE' | 'MANUAL',
  work: (tx: Tx) => Promise<unknown>,
  actorId: string | null = null,
  now: Date = new Date(),
  opts: { ignoreInterval?: boolean } = {},
): Promise<JobOutcome> {
  const def = jobDef(jobKey);
  if (!def) throw new DomainError('NOT_FOUND', `unknown job ${jobKey}`);
  const ctx: RequestContext = { tenantId, actorId, correlationId: `job:${jobKey}` };
  const claim = await withTenant(pool, ctx, async (tx) => {
    const st = (await tx.query<{ status: TenantStatus }>(`SELECT status FROM platform.tenant WHERE id = shared.current_tenant()`)).rows[0]?.status ?? null;
    const setting = (
      await tx.query<{ enabled: boolean; interval_minutes: number | null }>(
        `SELECT enabled, interval_minutes FROM integration.job_setting WHERE job_key = $1`,
        [jobKey],
      )
    ).rows[0];
    const last = (
      await tx.query<{ started_at: Date }>(
        `SELECT started_at FROM integration.job_run WHERE job_key = $1 AND status IN ('OK','FAILED') ORDER BY started_at DESC LIMIT 1`,
        [jobKey],
      )
    ).rows[0];
    const running = (
      await tx.query(`SELECT 1 FROM integration.job_run WHERE job_key = $1 AND status = 'RUNNING' AND started_at > $2`, [
        jobKey,
        new Date(now.getTime() - STALE_RUN_MINUTES * 60_000),
      ])
    ).rowCount;
    const d = decideRun({
      tenantStatus: st,
      setting: setting ? { enabled: setting.enabled, intervalMinutes: setting.interval_minutes } : null,
      defaultIntervalMinutes: def.defaultIntervalMinutes,
      lastStartedAt: last?.started_at ?? null,
      runningNow: (running ?? 0) > 0,
      trigger,
      now,
      ...(opts.ignoreInterval ? { ignoreInterval: true } : {}),
    });
    const id = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
    if (!d.run) {
      // A skip because the job is not due is the normal state of a fast timer: not written down, or the history would be all noise.
      if (d.reason !== 'NOT_DUE')
        await tx.query(
          `INSERT INTO integration.job_run (tenant_id, id, job_key, trigger, status, skip_reason, started_at, finished_at, duration_ms)
           VALUES (shared.current_tenant(), $1, $2, $3, 'SKIPPED', $4, $5, $5, 0)`,
          [id, jobKey, trigger, d.reason, now],
        );
      return { run: false as const, id, reason: d.reason };
    }
    await tx.query(
      `INSERT INTO integration.job_run (tenant_id, id, job_key, trigger, status, started_at) VALUES (shared.current_tenant(), $1, $2, $3, 'RUNNING', $4)`,
      [id, jobKey, trigger, now],
    );
    return { run: true as const, id };
  });
  if (!claim.run) return { jobKey, status: 'SKIPPED', skipReason: claim.reason, runId: claim.id };

  const t0 = Date.now();
  let result: unknown;
  let error: string | null = null;
  try {
    result = await withTenant(pool, ctx, work);
  } catch (e) {
    error = msg(e);
  }
  const ms = Date.now() - t0;
  const idle = !error && !!def.quiet && typeof result === 'object' && result !== null && (result as { idle?: unknown }).idle === true;
  await withTenant(pool, ctx, (tx) =>
    idle
      ? tx.query(`DELETE FROM integration.job_run WHERE id = $1`, [claim.id])
      : tx.query(`UPDATE integration.job_run SET status = $2, finished_at = now(), duration_ms = $3, result = $4::jsonb, error = $5 WHERE id = $1`, [
          claim.id,
          error ? 'FAILED' : 'OK',
          ms,
          error ? null : JSON.stringify(result === undefined ? null : result),
          error,
        ]),
  );
  return error ? { jobKey, status: 'FAILED', runId: claim.id, error } : { jobKey, status: 'OK', runId: claim.id, result };
}

export interface JobRow {
  key: string;
  title: string;
  owner: string;
  enabled: boolean;
  intervalMinutes: number;
  defaultIntervalMinutes: number;
  lastRun: { id: string; status: string; startedAt: string | null; finishedAt: string | null; durationMs: number | null; error: string | null } | null;
}
export async function listJobs(tx: Tx): Promise<JobRow[]> {
  const settings = new Map(
    (await tx.query<{ job_key: string; enabled: boolean; interval_minutes: number | null }>(`SELECT * FROM integration.job_setting`)).rows.map((r) => [
      r.job_key,
      r,
    ]),
  );
  const last = new Map(
    (
      await tx.query<{
        id: string;
        job_key: string;
        status: string;
        started_at: Date;
        finished_at: Date | null;
        duration_ms: number | null;
        error: string | null;
      }>(
        `SELECT DISTINCT ON (job_key) id, job_key, status, started_at, finished_at, duration_ms, error FROM integration.job_run ORDER BY job_key, started_at DESC`,
      )
    ).rows.map((r) => [r.job_key, r]),
  );
  return JOB_DEFS.map((d) => {
    const s = settings.get(d.key);
    const l = last.get(d.key);
    return {
      key: d.key,
      title: d.title,
      owner: d.owner,
      enabled: s?.enabled ?? true,
      intervalMinutes: s?.interval_minutes ?? d.defaultIntervalMinutes,
      defaultIntervalMinutes: d.defaultIntervalMinutes,
      lastRun: l
        ? { id: l.id, status: l.status, startedAt: iso(l.started_at), finishedAt: iso(l.finished_at), durationMs: l.duration_ms, error: l.error }
        : null,
    };
  });
}

export async function setJobSetting(tx: Tx, jobKey: string, body: unknown): Promise<JobRow[]> {
  if (!jobDef(jobKey)) throw new DomainError('NOT_FOUND', 'job not found');
  const b = obj(body);
  const enabled = b.enabled === undefined ? true : b.enabled;
  if (typeof enabled !== 'boolean') throw bad('enabled', 'must be true or false');
  const every = b.intervalMinutes === undefined || b.intervalMinutes === null ? null : int(b.intervalMinutes, 'intervalMinutes', 5, 10080);
  await tx.query(
    `INSERT INTO integration.job_setting (tenant_id, job_key, enabled, interval_minutes, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)
     ON CONFLICT (tenant_id, job_key) DO UPDATE SET enabled = $2, interval_minutes = $3, updated_by = $4, updated_at = now()`,
    [jobKey, enabled, every, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.job.setting', targetType: 'job', detail: { jobKey, enabled, intervalMinutes: every } });
  return listJobs(tx);
}

const RUN_COLS = `id, job_key, trigger, status, skip_reason, started_at, finished_at, duration_ms, result, error`;
const runView = (x: Record<string, unknown>) => ({
  id: x.id as string,
  jobKey: x.job_key as string,
  trigger: x.trigger as string,
  status: x.status as string,
  skipReason: (x.skip_reason as string | null) ?? null,
  startedAt: iso(x.started_at),
  finishedAt: iso(x.finished_at),
  durationMs: x.duration_ms as number | null,
  result: x.result as unknown,
  error: (x.error as string | null) ?? null,
});
export async function listRuns(tx: Tx, f: { jobKey?: string; status?: string; limit?: number }) {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const r = await tx.query(
    `SELECT ${RUN_COLS} FROM integration.job_run WHERE ($1::text IS NULL OR job_key = $1) AND ($2::text IS NULL OR status = $2) ORDER BY started_at DESC, id DESC LIMIT $3`,
    [f.jobKey ?? null, f.status ?? null, limit],
  );
  return r.rows.map(runView);
}

export async function getRun(tx: Tx, id: string) {
  assertId(id, 'run');
  const r = (await tx.query(`SELECT ${RUN_COLS} FROM integration.job_run WHERE id = $1`, [id])).rows[0];
  if (!r) throw new DomainError('NOT_FOUND', 'run not found');
  return runView(r);
}
