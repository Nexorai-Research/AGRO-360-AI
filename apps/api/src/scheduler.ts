// The timer that M08 / M14 need (UC-344 SLA sweep, UC-155 greetings, queued messages): once per interval, for every ACTIVE franchise, run the same pass as POST /crm/comms/process.
// A franchise that fails is logged and skipped; the next one still runs. Off unless CRM_SCHEDULE_MINUTES is set (so tests and dev stay quiet).
import { withTenant } from '#kernel';
import type { Pool } from '#db';
import { log } from '#observability';
import { dispatchQueued, processCrmEvents, runGreetingJob } from '#comms';
import type { MessageSender } from '#comms';
import { escalateBreachedComplaints } from '#customer';
import { runExpiryAlerts } from '#compliance';
import { collectionsPass } from './collections-jobs.ts';

export async function runCrmPass(pool: Pool, platformPool: Pool, sender: MessageSender | null): Promise<number> {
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
      // M11: licence, registration, authorisation and document expiry alerts (one alert per source and lead time, so repeating is harmless)
      try {
        await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, (tx) => runExpiryAlerts(tx));
      } catch (e) {
        log('error', 'compliance expiry alerts failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
      }
      await withTenant(pool, { tenantId: t.id, actorId: null, correlationId: 'scheduler' }, async (tx) => {
        await escalateBreachedComplaints(tx);
        await processCrmEvents(tx);
        await runGreetingJob(tx);
        await dispatchQueued(tx, sender); // sends what is due, including the reminders queued just above
      });
      ok++;
    } catch (e) {
      log('error', 'crm scheduled pass failed', { tenantId: t.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return ok;
}

/** Returns a stop function. */
export function startCrmScheduler(pool: Pool, platformPool: Pool, sender: MessageSender | null, minutes: number): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return; // never overlap two passes
    running = true;
    runCrmPass(pool, platformPool, sender)
      .catch((e) => log('error', 'crm scheduler', { error: String(e) }))
      .finally(() => (running = false));
  }, minutes * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
