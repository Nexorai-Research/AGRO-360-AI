// M02 consumer: keeps the identity provider in step with the franchise directory (create + invite, disable + revoke sessions, enable).
// Runs on the "domain-events" queue fed by the outbox relay. Delivery is at-least-once; handleIdentityEvent is exactly-once in effect (processed_event).
import { Worker } from 'bullmq';
import type { ConnectionOptions } from 'bullmq';
import { Pool } from '#db';
import { handleIdentityEvent } from '#identity';
import type { OutboxEnvelope } from '#identity';
import { KeycloakAdmin } from '#keycloak';
import { log } from '#observability';

export function startIdentityConsumer(connection: ConnectionOptions, env: NodeJS.ProcessEnv): { close(): Promise<void> } | null {
  if (!env.KEYCLOAK_ADMIN_PASSWORD) {
    log('warn', 'identity consumer disabled: KEYCLOAK_ADMIN_PASSWORD is not set');
    return null;
  }
  const idp = new KeycloakAdmin({
    baseUrl: env.KEYCLOAK_URL ?? 'http://localhost:8081',
    realm: env.KEYCLOAK_REALM ?? 'agro360',
    adminUser: env.KEYCLOAK_ADMIN_USER ?? 'admin',
    adminPassword: env.KEYCLOAK_ADMIN_PASSWORD,
  });
  // The consumer acts through the ordinary tenant role: RLS confines every handler transaction to the event's franchise.
  const pool = new Pool({
    connectionString:
      env.DATABASE_URL ??
      `postgres://${env.PG_APP_USER ?? 'agro_app'}:${encodeURIComponent(env.PG_APP_PASSWORD ?? 'agro_app_dev')}@${env.PG_HOST ?? 'localhost'}:${env.PG_PORT ?? '5433'}/${env.PG_DATABASE ?? 'agro360'}`,
    max: 4,
  });
  const worker = new Worker(
    'domain-events',
    async (job) => {
      const r = await handleIdentityEvent(pool, idp, job.data as OutboxEnvelope);
      if (r !== 'ignored') log('info', 'identity event', { type: job.name, result: r });
    },
    { connection, concurrency: 2 },
  );
  worker.on('failed', (job, e) => log('error', 'identity event failed', { type: job?.name, error: String(e.message).slice(0, 200) }));
  return {
    async close() {
      await worker.close();
      await pool.end();
    },
  };
}
