// Worker: relays the transactional outbox to BullMQ (queue "domain-events"). Consumers are added with their modules.
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from '#db';
import { relayOnce } from '#outbox';
import type { OutboxMessage } from '#outbox';
import { log, startTracing } from '#observability';
import { startIdentityConsumer } from './identity-consumer.ts';

const env = process.env;
const relayUrl =
  env.RELAY_DATABASE_URL ??
  `postgres://agro_relay:${encodeURIComponent(env.PG_RELAY_PASSWORD ?? 'agro_relay_dev')}@${env.PG_HOST ?? 'localhost'}:${env.PG_PORT ?? '5433'}/${env.PG_DATABASE ?? 'agro360'}`;
const redisUrl = new URL(env.REDIS_URL ?? 'redis://localhost:6380');
const intervalMs = Number(env.RELAY_INTERVAL_MS ?? 1000);

const tracing = startTracing('agro360-worker');
const pool = new Pool({ connectionString: relayUrl, max: 2 });
const connection = new Redis({ host: redisUrl.hostname, port: Number(redisUrl.port || 6379), maxRetriesPerRequest: null });
const queue = new Queue('domain-events', { connection });
const identityConsumer = startIdentityConsumer(connection, env);

/** jobId (BullMQ forbids ':' in it) makes the publish idempotent: re-relaying a message that was already queued does not create a second job. */
const publish = async (m: OutboxMessage) => {
  await queue.add(m.event_type, m, { jobId: `${m.tenant_id}_${m.id}`, removeOnComplete: 1000, removeOnFail: 5000 });
};

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    stopping = true;
  });
}
log('info', 'outbox relay started', { intervalMs });
while (!stopping) {
  try {
    const r = await relayOnce(pool, publish);
    if (r.published || r.failed) log('info', 'relay pass', { ...r });
    if (r.published === 0) await new Promise((res) => setTimeout(res, intervalMs));
  } catch (e) {
    log('error', 'relay pass failed', { error: String((e as Error).message) });
    await new Promise((res) => setTimeout(res, intervalMs * 5));
  }
}
await identityConsumer?.close();
await queue.close();
connection.disconnect();
await pool.end();
await tracing.shutdown();
