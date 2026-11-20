// The timer that M08 / M14 need (UC-344 SLA sweep, UC-155 greetings, queued messages): once per interval, for every ACTIVE franchise, run the same pass as POST /crm/comms/process.
// A franchise that fails is logged and skipped; the next one still runs. Off unless CRM_SCHEDULE_MINUTES is set (so tests and dev stay quiet).
import { withTenant } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { log } from '#observability';
import { inc } from './metrics.ts';
import { dispatchReliable, processCrmEvents, recoverStaleClaims, runGreetingJob } from '#comms';
import type { MessageSender } from '#comms';
import { dispatchQueuedPoSends } from '#procurement';
import { refreshProjections } from './context-projection.ts';
import { escalateBreachedComplaints } from '#customer';
import { runExpiryAlerts } from '#compliance';
import { runStockJobs } from '#inventory';
import { autoCloseDue } from '#sales';
import { collectionsPass } from './collections-jobs.ts';
import { runExceptionChecks } from './finance-checks.ts';
import { runAiPass, runWeatherScan, runWeeklyInsights } from './ai-jobs.ts';
import type { WeatherProvider } from '#ai';
import { verifyBackup, deliverDue, fanOut, purgeExpired, runBackup, runIntegrityChecks, runTenantJob, healthPass } from '#integration';
import type { BackupDeps, IntegrityCheck, WebhookDeps } from '#integration';
import { recordJob } from './telemetry.ts';

/** What the M16 jobs need from the process: the webhook sender and secret, the backup store. Absent = those jobs are not run (nothing is faked). */
export interface IntegrationRuntime {
  webhooks: WebhookDeps;
  backups: BackupDeps;
  /** Checks other modules contribute to the nightly integrity run. */
  extraChecks?: readonly IntegrityCheck[];
  /** The sender and weather service the franchise pass uses when it is started by hand from the API. */
  messageSender?: MessageSender | null;
  weather?: WeatherProvider | null;
}

export async function runCrmPass(
  pool: Pool,
  platformPool: Pool,
  sender: MessageSender | null,
  weather: WeatherProvider | null = null,
  integration: IntegrationRuntime | null = null,
): Promise<number> {
  const tenants = await platformPool.query<{ id: string }>(`SELECT id FROM platform.tenant WHERE status = 'ACTIVE'`);
  let ok = 0;
  for (const t of tenants.rows) {
    try {
      // M16 (UC-278): the runner re-checks the franchise status (a franchise suspended since the list was read is skipped, CR-022), honours the franchise's own "switch this job off" and writes the
      // run to the history. The franchise timer already paces this pass, so it is not skipped as "not due".
      const t0 = Date.now();
      const r = await runTenantJob(pool, t.id, 'crm.pass', 'SCHEDULE', async () => crmTenantPass(pool, t.id, sender, weather), null, new Date(), {
        ignoreInterval: true,
      });
      inc('agro360_job_runs_total', { job: 'crm.pass', status: r.status });
      if (r.status !== 'SKIPPED')
        recordJob(t.id, 'crm.pass', r.status === 'OK', Date.now() - t0, r.status === 'FAILED' ? String(r.error ?? 'job failed') : undefined);
      if (r.status === 'FAILED') log('error', 'crm scheduled pass failed', { tenantId: t.id, error: r.error });
      else if (r.status === 'OK') ok++;
      // automatic day-end: branches whose closing time has passed are closed (their own job row, so it shows in the job history and can be switched off)
      await runTenantJob(
        pool,
        t.id,
        'sales.dayend',
        'SCHEDULE',
        async (tx) => {
          const d = await autoCloseDue(tx);
          return { ...d, idle: d.closed === 0 && d.blocked === 0 };
        },
        null,
        new Date(),
        { ignoreInterval: true },
      ).catch((e: unknown) => log('error', 'automatic day-end failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) }));
      if (r.status !== 'SKIPPED' && integration) await integrationJobs(pool, t.id, integration);
    } catch (e) {
      log('error', 'crm scheduled pass failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return ok;
}

/** The M16 jobs of one franchise. Each has its own interval (domain/jobs.ts), its own history row, and a failure in one never stops the next. */
export async function integrationJobs(pool: Pool, tenantId: string, rt: IntegrationRuntime): Promise<void> {
  const run = (key: string, work: (tx: Tx) => Promise<unknown>) =>
    runTenantJob(pool, tenantId, key, 'SCHEDULE', work).then((r) => {
      if (r.status !== 'SKIPPED') inc('agro360_job_runs_total', { job: key, status: r.status });
      if (r.status === 'FAILED') log('error', `job ${key} failed`, { tenantId, error: r.error });
    });
  await run('webhooks.fanout', async (tx) => {
    const r = await fanOut(tx);
    return { ...r, idle: r.events === 0 };
  });
  await run('webhooks.deliver', async (tx) => {
    const r = await deliverDue(tx, rt.webhooks);
    return { ...r, idle: r.attempted === 0 && r.deferredByRate === 0 };
  });
  await run('health.sample', (tx) => healthPass(tx));
  await run('integrity.check', async (tx) => runIntegrityChecks(tx, 'SCHEDULE', rt.extraChecks ?? []));
  if (rt.backups.store && rt.backups.secret)
    await runTenantJob(pool, tenantId, 'backup.run', 'SCHEDULE', async () => {
      const b = await runBackup(pool, { tenantId, actorId: null, correlationId: 'job:backup.run' }, 'SCHEDULE', rt.backups);
      const v = await withTenant(pool, { tenantId, actorId: null, correlationId: 'job:backup.verify' }, (tx) => verifyBackup(tx, b.id, rt.backups));
      return { backupId: b.id, rows: b.rowCount, bytes: b.bytes, verification: v.status };
    }).then((r) => {
      if (r.status === 'FAILED') log('error', 'job backup.run failed', { tenantId, error: r.error });
    });
  await run('retention.purge', async (tx) =>
    purgeExpired(tx, async (locations) => {
      for (const l of locations) await rt.backups.store?.delete(l);
    }),
  );
}

/** The work of the franchise pass, unchanged: every module's step has its own transaction so one failure never stops the others. */
export async function crmTenantPass(pool: Pool, tenantId: string, sender: MessageSender | null, weather: WeatherProvider | null): Promise<void> {
  const t = { id: tenantId };
  // M09 first, in its own transaction: promises, hold rules, follow-up list, interest draft (never posted), due reminders. A failure here must not stop the CRM jobs below.
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => collectionsPass(tx));
  } catch (e) {
    log('error', 'collections scheduled pass failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  // M13: keep the Business Context projections current (derived data; each read is recomputed from the owners, so repeating is safe; a failing one is retried and then quarantined)
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => refreshProjections(tx));
  } catch (e) {
    log('error', 'context projection refresh failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  // M05: expire batches and reservations, open/close low-stock and near-expiry alerts (UC-076/077/312). Idempotent, so every pass is safe.
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => runStockJobs(tx));
  } catch (e) {
    log('error', 'stock jobs failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  // M11: licence, registration, authorisation and document expiry alerts (one alert per source and lead time, so repeating is harmless)
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => runExpiryAlerts(tx));
  } catch (e) {
    log('error', 'compliance expiry alerts failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  // M10: the control-account and books-balance checks raise one exception per cause and close the ones that now agree (UC-368). Idempotent.
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => runExceptionChecks(tx));
  } catch (e) {
    log('error', 'finance exception checks failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  // M15: the daily scan into the risk register and the inbox, the accuracy snapshot, the drift scan and the reminders for late cases. Claimed once a day per branch; a franchise with AI switched off or
  // out of quota is skipped. Read-only for every other module.
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => runAiPass(tx));
  } catch (e) {
    log('error', 'ai scheduled pass failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  // M15: weather alerts (UC-257): a fresh forecast for each branch with a location, the rules, one notice per alert and day. No provider or a failing one means no alert and a log entry.
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => runWeatherScan(tx, weather));
  } catch (e) {
    log('error', 'ai weather scan failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  // M15: the weekly insight and the shop health score, once a week per branch, delivered to the inbox.
  try {
    await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => runWeeklyInsights(tx));
  } catch (e) {
    log('error', 'ai weekly insights failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
  }
  const ctx = { tenantId: t.id, actorId: null, correlationId: 'scheduler' };
  await withTenant(pool, ctx, async (tx) => {
    await escalateBreachedComplaints(tx);
    await processCrmEvents(tx);
    await runGreetingJob(tx);
    await recoverStaleClaims(tx); // a message claimed by a worker that died becomes UNKNOWN (never sent twice by itself)
    await dispatchQueuedPoSends(
      tx,
      sender
        ? (m) => sender.send({ id: m.subject, channel: m.channel, recipient: m.recipient, body: m.body, language: 'en', idempotencyKey: m.subject })
        : null,
    );
  });
  // sends what is due, including the reminders queued just above; the provider is called with no database transaction open
  if (sender) await dispatchReliable((fn) => withTenant(pool, ctx, fn), sender);
}

/** Returns a stop function. */
export function startCrmScheduler(
  pool: Pool,
  platformPool: Pool,
  sender: MessageSender | null,
  minutes: number,
  weather: WeatherProvider | null = null,
  integration: IntegrationRuntime | null = null,
): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return; // never overlap two passes
    running = true;
    runCrmPass(pool, platformPool, sender, weather, integration)
      .catch((e) => log('error', 'crm scheduler', { error: String(e) }))
      .finally(() => (running = false));
  }, minutes * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
