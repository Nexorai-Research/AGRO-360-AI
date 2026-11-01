// Live end-to-end proof of the platform foundation against the running dev stack (not part of CI):
//   Keycloak token -> API (/me, authorization) and outbox row -> worker relay -> BullMQ job.
// Usage: start `npm run api:dev` and `npm run worker:dev` first, then `node scripts/env/e2e-foundation.ts`.
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { Pool } from '#db';
import { uuidv7, withTenant, writeOutbox } from '#kernel';
import { DEV_PASSWORD, KEYCLOAK, PG, REDIS, TENANT_A } from './dev-constants.ts';

const API = process.env.API_URL ?? 'http://localhost:4000/api/v1';
let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
};

async function token(username: string): Promise<string> {
  const r = await fetch(`${KEYCLOAK.baseUrl}/realms/${KEYCLOAK.realm}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'agro360-web', username, password: DEV_PASSWORD, scope: 'openid' }),
  });
  return ((await r.json()) as { access_token: string }).access_token;
}
const get = (path: string, t?: string) => fetch(`${API}${path}`, { headers: t ? { Authorization: `Bearer ${t}` } : {} });

console.log('== API with real Keycloak tokens');
check('health/ready (database reachable)', (await get('/health/ready')).status === 200);
check('no token -> 401', (await get('/me')).status === 401);
const cashier = await get('/me', await token('a.cashier'));
const me = (await cashier.json()) as { tenantId: string; roles: string[] };
check('a.cashier -> 200 with tenant of demo-a', cashier.status === 200 && me.tenantId === TENANT_A.tenant, `tenant ${me.tenantId}`);
const b = (await (await get('/me', await token('b.owner'))).json()) as { tenantId: string };
check('b.owner sees a different tenant than a.cashier', b.tenantId !== me.tenantId);
check('platform.admin (no tenant, no tenant permissions) -> 403', (await get('/me', await token('platform.admin'))).status === 403);

console.log('== Outbox -> worker -> BullMQ');
const app = new Pool({ host: PG.host, port: PG.port, user: PG.appUser, password: PG.appPassword, database: PG.database, max: 2 });
const aggregateId = uuidv7();
const key = `e2e:${aggregateId}`;
await withTenant(app, { tenantId: TENANT_A.tenant, actorId: null, correlationId: 'e2e-foundation' }, (tx) =>
  writeOutbox(tx, { aggregateType: 'E2eProbe', aggregateId, eventType: 'e2e.probe', orderingKey: key, payload: { hello: 'world' } }),
);
const redis = new Redis({ host: REDIS.host, port: REDIS.port, maxRetriesPerRequest: null });
const queue = new Queue('domain-events', { connection: redis });
let job: { name: string; data: { payload: { hello: string } } } | undefined;
for (let i = 0; i < 20 && !job; i++) {
  await new Promise((r) => setTimeout(r, 500));
  const jobs = await queue.getJobs(['waiting', 'active', 'completed', 'delayed'], 0, 200);
  job = jobs.find((j) => j.data?.ordering_key === key) as typeof job;
}
check('worker relayed the outbox row into the domain-events queue', job?.name === 'e2e.probe' && job.data.payload.hello === 'world');
await queue.close();
redis.disconnect();
await app.end();
console.log(failed === 0 ? '\nFOUNDATION E2E OK' : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
