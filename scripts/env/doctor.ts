// Environment doctor: verifies every tool, service, login and dev dataset needed to start implementation.
// Usage: npm run env:doctor            -> one pass, exit code 1 if any CRITICAL check fails
//        npm run env:doctor -- --wait  -> keep retrying service checks up to 5 minutes (used after `env:up`)
import { execSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Queue, Worker } from 'bullmq';
import { Pool } from '#db';
import { DEV_PASSWORD, JAEGER, KEYCLOAK, MAILPIT, PG, REDIS, S3, TENANTS, TENANT_A } from './dev-constants.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
interface Result {
  group: string;
  name: string;
  ok: boolean;
  detail: string;
  critical: boolean;
}
const wait = process.argv.includes('--wait');

const sh = (cmd: string): string => execSync(cmd, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tcp = (host: string, port: number, send: string, expect: RegExp): Promise<string> =>
  new Promise((resolve, reject) => {
    const s = net.createConnection({ host, port }, () => s.write(send));
    s.setTimeout(3000, () => {
      s.destroy();
      reject(new Error('timeout'));
    });
    s.on('data', (d) => {
      const t = d.toString();
      s.end();
      if (expect.test(t)) resolve(t.trim());
      else reject(new Error(`unexpected reply: ${t.slice(0, 40)}`));
    });
    s.on('error', reject);
  });
const get = async (url: string, init?: RequestInit): Promise<Response> => fetch(url, { ...init, signal: AbortSignal.timeout(4000) });
const decodeJwt = (jwt: string): Record<string, any> => JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8'));

async function tooling(): Promise<Result[]> {
  const r: Result[] = [];
  const add = (name: string, ok: boolean, detail: string, critical = true) => r.push({ group: 'Tooling', name, ok, detail, critical });
  const major = Number(process.versions.node.split('.')[0]);
  add('Node.js >= 24', major >= 24, `v${process.versions.node}`);
  try {
    add('npm', true, sh('npm --version'));
  } catch {
    add('npm', false, 'not found');
  }
  try {
    add('git', true, sh('git --version'));
  } catch {
    add('git', false, 'not found');
  }
  try {
    add('Docker daemon', true, `server ${sh('docker info --format {{.ServerVersion}}')}, compose ${sh('docker compose version --short')}`);
  } catch {
    add('Docker daemon', false, 'not running — start Docker Desktop');
  }
  const py = spawnSync('python', ['--version'], { encoding: 'utf8' });
  const pyOk = py.status === 0 && /3\.(1[1-9]|[2-9]\d)/.test(py.stdout + py.stderr);
  add('Python >= 3.11 (AI tier)', pyOk, (py.stdout + py.stderr).trim() || 'not found', false);
  const venv = join(root, 'services', 'ai', '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  if (existsSync(venv)) {
    const chk = spawnSync(
      venv,
      ['-c', 'import fastapi, pydantic, uvicorn, pytest, httpx; print("fastapi", fastapi.__version__, "pydantic", pydantic.__version__)'],
      { encoding: 'utf8' },
    );
    add(
      'AI service venv + packages',
      chk.status === 0,
      chk.status === 0 ? chk.stdout.trim() : ((chk.stderr || 'import failed').trim().split('\n').pop() ?? ''),
      false,
    );
  } else add('AI service venv + packages', false, 'services/ai/.venv missing (run: npm run env:python)', false);
  for (const pkg of ['@nestjs/core', 'bullmq', 'ioredis', 'jose', 'pg', 'typescript', 'eslint', 'prettier']) {
    add(
      `npm package ${pkg}`,
      existsSync(join(root, 'node_modules', pkg, 'package.json')),
      existsSync(join(root, 'node_modules', pkg, 'package.json')) ? 'installed' : 'missing (run: npm install)',
    );
  }
  return r;
}

async function services(): Promise<Result[]> {
  const r: Result[] = [];
  const run = async (name: string, fn: () => Promise<string>, critical = true) => {
    try {
      r.push({ group: 'Services', name, ok: true, detail: await fn(), critical });
    } catch (e) {
      r.push({ group: 'Services', name, ok: false, detail: (e as Error).message, critical });
    }
  };
  await run('PostgreSQL 16 (5433) + dev database', async () => {
    const pool = new Pool({ connectionString: PG.adminUrl, max: 1, connectionTimeoutMillis: 3000 });
    try {
      const v = (await pool.query<{ version: string }>('select version()')).rows[0]!.version.split(' ').slice(0, 2).join(' ');
      const role = (
        await pool.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }>(
          `select rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname = $1`,
          [PG.appUser],
        )
      ).rows[0];
      if (!role || role.rolsuper || role.rolbypassrls || !role.rolcanlogin)
        throw new Error('app role missing or unsafe (must be login, non-superuser, no BYPASSRLS)');
      const m = Number((await pool.query<{ n: string }>(`select count(*)::text as n from public.schema_migrations`)).rows[0]!.n);
      if (m < 5) throw new Error(`only ${m} migrations applied (run: npm run env:seed)`);
      return `${v}; app role safe; ${m} migrations applied`;
    } finally {
      await pool.end();
    }
  });
  await run('PostgreSQL app role can log in and RLS isolates tenants', async () => {
    const app = new Pool({
      host: PG.host,
      port: PG.port,
      user: PG.appUser,
      password: PG.appPassword,
      database: PG.database,
      max: 1,
      connectionTimeoutMillis: 3000,
    });
    try {
      const count = async (tenant: string | null): Promise<number> => {
        const c = await app.connect();
        try {
          await c.query('BEGIN');
          if (tenant) await c.query(`select set_config('app.tenant_id', $1, true)`, [tenant]);
          const n = Number((await c.query<{ n: string }>('select count(*)::text as n from catalogue.sku')).rows[0]!.n);
          await c.query('ROLLBACK');
          return n;
        } finally {
          c.release();
        }
      };
      const [none, a, b] = [await count(null), await count(TENANT_A.tenant), await count(TENANTS[1]!.tenant)];
      if (none !== 0 || a < 1 || b < 1) throw new Error(`unexpected visibility none=${none} A=${a} B=${b} (seed missing?)`);
      return `no tenant -> 0 rows; tenant A -> ${a}; tenant B -> ${b}`;
    } finally {
      await app.end();
    }
  });
  await run('Dev seed (2 demo tenants)', async () => {
    const pool = new Pool({ connectionString: PG.adminUrl, max: 1 });
    try {
      const n = Number((await pool.query<{ n: string }>(`select count(*)::text as n from platform.tenant where code in ('demo-a','demo-b')`)).rows[0]!.n);
      if (n !== 2) throw new Error(`found ${n}/2 demo tenants (run: npm run env:seed)`);
      return 'demo-a, demo-b present';
    } finally {
      await pool.end();
    }
  });
  await run('Redis 7 (6380)', async () => `reply ${await tcp(REDIS.host, REDIS.port, 'PING\r\n', /^\+PONG/)}`);
  await run('BullMQ job round-trip through Redis', async () => {
    const connection = { host: REDIS.host, port: REDIS.port, maxRetriesPerRequest: null as null };
    const name = `doctor-${Date.now()}`;
    const queue = new Queue(name, { connection });
    let worker: Worker | undefined;
    try {
      const done = new Promise<number>((resolve, reject) => {
        worker = new Worker(name, async (job) => (job.data as { n: number }).n * 2, { connection });
        worker.on('completed', (_job, result) => resolve(result as number));
        worker.on('failed', (_job, err) => reject(err));
        setTimeout(() => reject(new Error('job did not complete in 10s')), 10_000);
      });
      await queue.add('t', { n: 21 });
      const result = await done;
      if (result !== 42) throw new Error(`unexpected result ${result}`);
      return 'enqueued -> processed -> result 42';
    } finally {
      await worker?.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
    }
  });
  await run('S3-compatible storage (9000) + buckets', async () => {
    // S3Mock initialises lazily on its first request (creates the initial buckets), which can take several seconds.
    const res = await fetch(`${S3.url}/`, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const missing = S3.buckets.filter((b) => !xml.includes(`<Name>${b}</Name>`));
    if (missing.length) throw new Error(`missing buckets: ${missing.join(', ')}`);
    return S3.buckets.join(', ');
  });
  await run('Keycloak 26 realm "agro360" (8081)', async () => {
    const res = await get(`${KEYCLOAK.baseUrl}/realms/${KEYCLOAK.realm}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`realm not found (HTTP ${res.status}) — run: npm run env:keycloak`);
    return `issuer ${((await res.json()) as any).issuer}`;
  });
  await run('Keycloak login yields tenant/role/audience claims', async () => {
    const res = await get(`${KEYCLOAK.baseUrl}/realms/${KEYCLOAK.realm}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'password', client_id: KEYCLOAK.webClient, username: 'a.cashier', password: DEV_PASSWORD, scope: 'openid' }),
    });
    if (!res.ok) throw new Error(`token request failed: HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
    const claims = decodeJwt(((await res.json()) as any).access_token);
    const aud = ([] as string[]).concat(claims.aud ?? []);
    if (claims.tid !== TENANT_A.tenant) throw new Error(`tid claim is "${claims.tid}", expected tenant A`);
    if (!(claims.roles ?? []).includes('cashier')) throw new Error(`roles claim missing cashier: ${JSON.stringify(claims.roles)}`);
    if (!aud.includes(KEYCLOAK.apiClient)) throw new Error(`audience missing ${KEYCLOAK.apiClient}: ${JSON.stringify(aud)}`);
    if (!(claims.branch_scope ?? []).includes(TENANT_A.branch)) throw new Error('branch_scope claim missing');
    return `a.cashier -> tid ok, roles ${JSON.stringify(claims.roles)}, aud ok, branch_scope ok`;
  });
  await run(
    'Mailpit SMTP 1025 + UI (8025)',
    async () => {
      const greet = await tcp('localhost', MAILPIT.smtpPort, 'QUIT\r\n', /^220/);
      const res = await get(`${MAILPIT.api}/api/v1/info`);
      if (!res.ok) throw new Error(`UI HTTP ${res.status}`);
      return `SMTP "${greet.slice(0, 24)}..."; UI ${MAILPIT.api}`;
    },
    false,
  );
  await run(
    'Tracing: OTLP (4318) -> Jaeger query API',
    async () => {
      const traceId = randomBytes(16).toString('hex');
      const now = Date.now();
      const body = {
        resourceSpans: [
          {
            resource: { attributes: [{ key: 'service.name', value: { stringValue: 'agro360-doctor' } }] },
            scopeSpans: [
              {
                scope: { name: 'doctor' },
                spans: [
                  {
                    traceId,
                    spanId: randomBytes(8).toString('hex'),
                    name: 'doctor-check',
                    kind: 1,
                    startTimeUnixNano: String(now * 1_000_000),
                    endTimeUnixNano: String((now + 5) * 1_000_000),
                  },
                ],
              },
            ],
          },
        ],
      };
      const post = await get(`${JAEGER.otlpHttp}/v1/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!post.ok) throw new Error(`OTLP export HTTP ${post.status}`);
      for (let i = 0; i < 15; i++) {
        const q = await get(`${JAEGER.ui}/api/traces/${traceId}`);
        if (q.ok) return `span exported via OTLP and found in Jaeger (UI ${JAEGER.ui})`;
        await new Promise((res) => setTimeout(res, 1000));
      }
      throw new Error('trace not visible in Jaeger within 15s');
    },
    false,
  );
  return r;
}

function print(results: Result[]): boolean {
  let group = '';
  for (const x of results) {
    if (x.group !== group) {
      group = x.group;
      console.log(`\n== ${group}`);
    }
    console.log(`  ${x.ok ? 'PASS' : x.critical ? 'FAIL' : 'WARN'}  ${x.name.padEnd(54)} ${x.detail}`);
  }
  const failed = results.filter((x) => !x.ok && x.critical);
  const warned = results.filter((x) => !x.ok && !x.critical);
  console.log(
    `\n${results.length - failed.length - warned.length}/${results.length} passed, ${failed.length} critical failure(s), ${warned.length} warning(s)`,
  );
  console.log(failed.length === 0 ? 'ENVIRONMENT READY' : 'ENVIRONMENT NOT READY');
  return failed.length === 0;
}

const deadline = Date.now() + 5 * 60_000;
let results: Result[];
for (;;) {
  results = [...(await tooling()), ...(await services())];
  const ok = results.every((x) => x.ok || !x.critical);
  if (ok || !wait || Date.now() > deadline) break;
  console.log(
    `waiting for services... (${results
      .filter((x) => !x.ok && x.critical)
      .map((x) => x.name)
      .join('; ')})`,
  );
  await new Promise((res) => setTimeout(res, 8000));
}
process.exit(print(results) ? 0 : 1);
