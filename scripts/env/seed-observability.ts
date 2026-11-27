// DEV ONLY: fills platform.app_event with ~45 days of believable, clearly synthetic usage for the demo franchise users, so the User Application Observability screens have something to show.
// Each user gets a different pattern (steady, struggling, slow connection, narrow use, gone quiet, never signed in). Re-running first removes rows this script wrote earlier (correlation_id 'seed-obs').
import { Pool, assertDeveloperDatabase } from '#db';

const url = process.env.PG_DEV_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/agro360';
const pool = new Pool({ connectionString: url, max: 1 });
await assertDeveloperDatabase(pool, process.env.AGRO_DEV_DB_TOKEN); // only YOUR marked developer database
let s = 12345;
const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;

type Pattern = { days: number; idle: number; per: number; screens: string[]; err: number; slow: number; deny: number; bad: number; surface?: 'MOBILE' };
const PATTERNS: Record<string, Pattern> = {
  'a.owner': {
    days: 40,
    idle: 0,
    per: 40,
    screens: ['/home', '/sales', '/inventory', '/reports', '/customers', '/finance', '/purchase'],
    err: 0.01,
    slow: 0.03,
    deny: 0,
    bad: 0.01,
  },
  'a.manager': {
    days: 30,
    idle: 1,
    per: 28,
    screens: ['/home', '/inventory', '/purchase', '/products', '/sales'],
    err: 0.015,
    slow: 0.05,
    deny: 0.01,
    bad: 0.03,
  },
  'a.cashier': { days: 24, idle: 2, per: 22, screens: ['/sales', '/customers', '/sales'], err: 0.05, slow: 0.2, deny: 0.06, bad: 0.1, surface: 'MOBILE' },
  'a.keeper': { days: 5, idle: 21, per: 12, screens: ['/inventory'], err: 0.01, slow: 0.02, deny: 0.0, bad: 0.02 },
};
try {
  const t = await pool.query<{ id: string }>(`SELECT id FROM platform.tenant WHERE code = 'demo-a'`);
  const tenant = t.rows[0]?.id;
  if (!tenant) throw new Error('demo-a franchise not found (run npm run env:setup first)');
  await pool.query('BEGIN');
  await pool.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
  await pool.query(`DELETE FROM platform.app_event WHERE tenant_id = $1 AND correlation_id = 'seed-obs'`, [tenant]).catch(() => undefined);
  const users = await pool.query<{ id: string; username: string; full_name: string }>(
    `SELECT id, username, full_name FROM identity.user_account WHERE tenant_id = $1`,
    [tenant],
  );
  let n = 0;
  for (const u of users.rows) {
    const p = PATTERNS[u.username];
    if (!p) continue; // the others (for example the accountant) never signed in
    for (let d = p.idle; d < p.idle + p.days; d++) {
      if (rnd() < 0.25 && u.username !== 'a.owner') continue;
      const start = Date.now() - d * 86_400_000 - Math.floor(rnd() * 3 * 3_600_000);
      const visits = 1 + Math.floor(rnd() * 2);
      for (let v = 0; v < visits; v++) {
        let at = start + v * 5 * 3_600_000;
        const session = `seed${u.username}${d}${v}`.slice(0, 24);
        const surface = p.surface && rnd() < 0.7 ? p.surface : 'WEB';
        for (let i = 0; i < Math.round(p.per * (0.5 + rnd())); i++) {
          at += Math.floor(rnd() * 90_000) + 4000;
          const route = pick(p.screens);
          const r = rnd();
          const row = (type: string, sev: string, o: { status?: number; ms?: number; msg?: string; web?: boolean; method?: string }) =>
            pool.query(
              `INSERT INTO platform.app_event (tenant_id, id, surface, event_type, severity, user_id, user_name, session_key, route, method, status_code, duration_ms, message, correlation_id, occurred_at)
               VALUES ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'seed-obs', to_timestamp($13 / 1000.0))`,
              [
                tenant,
                o.web ? surface : surface === 'MOBILE' ? 'MOBILE' : 'API',
                type,
                sev,
                u.id,
                u.full_name,
                session,
                route,
                o.method ?? null,
                o.status ?? null,
                o.ms ?? null,
                o.msg ?? null,
                at,
              ],
            );
          n++;
          if (i % 6 === 0) {
            await row('PAGE_VIEW', 'INFO', { web: true, ms: 200 + Math.floor(rnd() * 900) });
            continue;
          }
          if (r < p.err) await row('ERROR', 'ERROR', { status: 500, ms: 300 + Math.floor(rnd() * 900), msg: 'HTTP 500', method: 'POST' });
          else if (r < p.err + p.deny) await row('WARNING', 'WARN', { status: 403, ms: 40, msg: 'HTTP 403', method: 'GET' });
          else if (r < p.err + p.deny + p.bad) await row('WARNING', 'WARN', { status: 422, ms: 60, msg: 'HTTP 422', method: 'POST' });
          else if (r < p.err + p.deny + p.bad + p.slow) await row('SLOW', 'WARN', { status: 200, ms: 2100 + Math.floor(rnd() * 3500), method: 'GET' });
          else await row('REQUEST', 'INFO', { status: 200, ms: 25 + Math.floor(rnd() * 400), method: pick(['GET', 'GET', 'POST']) });
        }
      }
    }
  }
  await pool.query('COMMIT');
  console.log(`seeded ${n} synthetic observability events for demo-a`);
} catch (e) {
  await pool.query('ROLLBACK').catch(() => undefined);
  throw e;
} finally {
  await pool.end();
}
