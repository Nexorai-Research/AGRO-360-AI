// Service health and SLOs (UC-278, UC-407): the franchise's own view of whether the platform is doing its work for it. A sample is one yes/no check; the SLO says what share of samples must be yes.
import { DomainError, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import {
  BACKUP_MAX_AGE_HOURS,
  DEFAULT_OBJECTIVE,
  DEFAULT_WINDOW_DAYS,
  JOB_FAIL_RATE_OK,
  OUTBOX_LAG_OK_SECONDS,
  SERVICES,
  WEBHOOK_DEAD_OK,
  evaluate,
} from '../domain/slo.ts';
import type { Service, SloStatus } from '../domain/slo.ts';
import { bad, int, iso, obj } from './common.ts';

interface Probe {
  service: Service;
  ok: boolean;
  latencyMs: number | null;
  detail: string;
}

/** One pass of the checks. Each service answers on its own; a failing probe is a sample with ok = false, never an exception. */
export async function takeSamples(tx: Tx): Promise<Probe[]> {
  const out: Probe[] = [];
  const t0 = Date.now();
  await tx.query('SELECT 1');
  const dbMs = Date.now() - t0;
  out.push({ service: 'database', ok: dbMs < 2000, latencyMs: dbMs, detail: `${dbMs} ms` });

  const lag = Number(
    (
      await tx.query<{ s: string | null }>(
        `SELECT extract(epoch FROM now() - min(created_at))::text AS s FROM shared.outbox_message WHERE published_at IS NULL`,
      )
    ).rows[0]!.s ?? 0,
  );
  out.push({
    service: 'outbox',
    ok: lag <= OUTBOX_LAG_OK_SECONDS,
    latencyMs: null,
    detail: lag > 0 ? `oldest unpublished event is ${Math.round(lag)} s old` : 'nothing waiting',
  });

  const jr = (
    await tx.query<{ n: string; bad: string }>(
      `SELECT count(*) AS n, count(*) FILTER (WHERE status = 'FAILED') AS bad FROM integration.job_run WHERE started_at > now() - interval '24 hours' AND status IN ('OK','FAILED')`,
    )
  ).rows[0]!;
  const n = Number(jr.n);
  out.push({ service: 'jobs', ok: n === 0 || Number(jr.bad) / n <= JOB_FAIL_RATE_OK, latencyMs: null, detail: `${jr.bad} of ${n} runs failed in 24 hours` });

  const dead = Number(
    (
      await tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM integration.webhook_delivery WHERE status = 'DEAD' AND last_attempt_at > now() - interval '24 hours'`,
      )
    ).rows[0]!.n,
  );
  out.push({ service: 'webhooks', ok: dead <= WEBHOOK_DEAD_OK, latencyMs: null, detail: `${dead} deliveries gave up in 24 hours` });

  // Backups are sampled only for a franchise that has ever made one; "no backup configured" is a different statement from "backups are failing".
  const b = (
    await tx.query<{ age: string | null; any: boolean }>(
      `SELECT (extract(epoch FROM now() - max(finished_at) FILTER (WHERE status = 'COMPLETED')) / 3600)::text AS age, count(*) > 0 AS any FROM integration.backup_job`,
    )
  ).rows[0]!;
  if (b.any)
    out.push({
      service: 'backups',
      ok: b.age !== null && Number(b.age) <= BACKUP_MAX_AGE_HOURS,
      latencyMs: null,
      detail: b.age === null ? 'no backup has completed' : `last good backup ${Math.round(Number(b.age))} h ago`,
    });

  for (const p of out)
    await tx.query(
      `INSERT INTO integration.service_sample (tenant_id, id, service, ok, latency_ms, detail) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4)`,
      [p.service, p.ok, p.latencyMs, p.detail],
    );
  return out;
}

export interface ServiceHealth extends SloStatus {
  service: Service;
  windowDays: number;
  latest: { ok: boolean; detail: string | null; at: string | null } | null;
  isDefaultTarget: boolean;
}
export async function healthView(tx: Tx): Promise<{ services: ServiceHealth[]; overall: 'HEALTHY' | 'DEGRADED' | 'NO_DATA' }> {
  const targets = new Map(
    (
      await tx.query<{ service: Service; objective: string; window_days: number }>(`SELECT service, objective::text, window_days FROM integration.slo_target`)
    ).rows.map((r) => [r.service, r]),
  );
  const services: ServiceHealth[] = [];
  for (const svc of SERVICES) {
    const t = targets.get(svc);
    const windowDays = t?.window_days ?? DEFAULT_WINDOW_DAYS;
    const rows = (
      await tx.query<{ ok: boolean; latency_ms: number | null; detail: string | null; at: Date }>(
        `SELECT ok, latency_ms, detail, at FROM integration.service_sample WHERE service = $1 AND at > now() - make_interval(days => $2) ORDER BY at DESC`,
        [svc, windowDays],
      )
    ).rows;
    const s = evaluate(
      rows.map((r) => ({ ok: r.ok, latencyMs: r.latency_ms })),
      t ? Number(t.objective) : DEFAULT_OBJECTIVE,
    );
    const l = rows[0];
    services.push({ ...s, service: svc, windowDays, isDefaultTarget: !t, latest: l ? { ok: l.ok, detail: l.detail, at: iso(l.at) } : null });
  }
  const seen = services.filter((s) => s.state !== 'NO_DATA');
  const overall = seen.length === 0 ? 'NO_DATA' : seen.some((s) => s.state === 'BREACHED' || s.latest?.ok === false) ? 'DEGRADED' : 'HEALTHY';
  return { services, overall };
}

export async function setSloTarget(tx: Tx, service: string, body: unknown): Promise<ServiceHealth[]> {
  if (!(SERVICES as readonly string[]).includes(service)) throw new DomainError('NOT_FOUND', 'service not found');
  const b = obj(body);
  const objective = Number(b.objective);
  if (!Number.isFinite(objective) || objective < 50 || objective > 100) throw bad('objective', 'must be a percentage from 50 to 100');
  const days = b.windowDays === undefined ? DEFAULT_WINDOW_DAYS : int(b.windowDays, 'windowDays', 1, 90);
  await tx.query(
    `INSERT INTO integration.slo_target (tenant_id, service, objective, window_days, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)
     ON CONFLICT (tenant_id, service) DO UPDATE SET objective = $2, window_days = $3, updated_by = $4, updated_at = now()`,
    [service, objective.toFixed(3), days, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.slo.set', targetType: 'slo_target', detail: { service, objective, windowDays: days } });
  return (await healthView(tx)).services;
}
