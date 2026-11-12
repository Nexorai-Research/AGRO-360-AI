// The timer that M08 / M14 need (UC-344 SLA sweep, UC-155 greetings, queued messages): once per interval, for every ACTIVE franchise, run the same pass as POST /crm/comms/process.
// A franchise that fails is logged and skipped; the next one still runs. Off unless CRM_SCHEDULE_MINUTES is set (so tests and dev stay quiet).
import { withTenant } from '#kernel';
import type { Pool } from '#db';
import { log } from '#observability';
import { dispatchQueued, processCrmEvents, runGreetingJob } from '#comms';
import type { MessageSender } from '#comms';
import { dispatchQueuedPoSends } from '#procurement';
import { escalateBreachedComplaints } from '#customer';
import { runExpiryAlerts } from '#compliance';
import { runStockJobs } from '#inventory';
import { collectionsPass } from './collections-jobs.ts';
import { runExceptionChecks } from './finance-checks.ts';
import { runAiPass, runWeatherScan, runWeeklyInsights } from './ai-jobs.ts';
import type { WeatherProvider } from '#ai';

export async function runCrmPass(pool: Pool, platformPool: Pool, sender: MessageSender | null, weather: WeatherProvider | null = null): Promise<number> {
  const tenants = await platformPool.query<{ id: string }>(`SELECT id FROM platform.tenant WHERE status = 'ACTIVE'`);
  let ok = 0;
  for (const t of tenants.rows) {
    try {
      // M09 first, in its own transaction: promises, hold rules, follow-up list, interest draft (never posted), due reminders. A failure here must not stop the CRM jobs below.
      try {
        await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => collectionsPass(tx));
      } catch (e) {
        log('error', 'collections scheduled pass failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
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
      await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, async (tx) => {
        await escalateBreachedComplaints(tx);
        await processCrmEvents(tx);
        await runGreetingJob(tx);
        await dispatchQueued(tx, sender); // sends what is due, including the reminders queued just above
        await dispatchQueuedPoSends(
          tx,
          sender ? (m) => sender.send({ id: m.subject, channel: m.channel, recipient: m.recipient, body: m.body, language: 'en' }) : null,
        );
      });
      ok++;
    } catch (e) {
      log('error', 'crm scheduled pass failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return ok;
}

/** Returns a stop function. */
export function startCrmScheduler(
  pool: Pool,
  platformPool: Pool,
  sender: MessageSender | null,
  minutes: number,
  weather: WeatherProvider | null = null,
): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return; // never overlap two passes
    running = true;
    runCrmPass(pool, platformPool, sender, weather)
      .catch((e) => log('error', 'crm scheduler', { error: String(e) }))
      .finally(() => (running = false));
  }, minutes * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
