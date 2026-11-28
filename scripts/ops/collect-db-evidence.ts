// READ-ONLY evidence collector for the WP-T3b Database Owner request (Q1, Q2, Q3, Q5; Q4 is answered in words, see the request file).
// The Database Owner runs it against ONE environment with a read-only login and keeps the JSON it prints:
//   EVIDENCE_DATABASE_URL=postgres://<read-only login>@<host>/<db> node scripts/ops/collect-db-evidence.ts --environment <name>
// Guarantees: the whole session is `BEGIN READ ONLY` and `transaction_read_only = on` is checked before the first evidence query (otherwise it stops); only SELECTs of catalogs, the migration
// history and the WP-T3b log are issued; statement and lock timeouts are set; nothing is written, repaired or normalized; no connection string or password is printed. A statement the login
// may not run is reported as NOT VERIFIED with the database's reason, never as a clean result. The environment name is what the OPERATOR says; the database identity printed is what the
// database reports about itself.
import { parseArgs } from 'node:util';
import { Pool } from '#db';

const { values } = parseArgs({ options: { environment: { type: 'string' } } });
const url = process.env.EVIDENCE_DATABASE_URL;
if (!url || !values.environment) {
  console.error('EVIDENCE_DATABASE_URL (a read-only login) and --environment <name> are required; there is no default connection');
  process.exit(64);
}
const pool = new Pool({ connectionString: url, max: 1 });
const client = await pool.connect();
type Row = Record<string, unknown>;
const out: Record<string, unknown> = { collector: 'scripts/ops/collect-db-evidence.ts', environment: values.environment };
let code = 0;
const q = async (key: string, sql: string, params: unknown[] = []): Promise<Row[] | null> => {
  await client.query(`SAVEPOINT s_${key}`);
  try {
    const r = await client.query(sql, params);
    await client.query(`RELEASE SAVEPOINT s_${key}`);
    out[key] = { status: 'VERIFIED', rows: r.rows };
    return r.rows;
  } catch (e) {
    await client.query(`ROLLBACK TO SAVEPOINT s_${key}`);
    out[key] = { status: 'NOT VERIFIED', reason: (e as Error).message };
    return null;
  }
};
try {
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout = '15s'");
  await client.query("SET LOCAL lock_timeout = '3s'");
  const ro = (await client.query('SHOW transaction_read_only')).rows[0]?.transaction_read_only;
  if (ro !== 'on') throw new Error('the session is not read-only; stopping before any evidence query');
  out.readOnlyVerified = true;
  await q(
    'identity',
    `SELECT current_database() AS database, current_user AS login, session_user AS session_login, version() AS server_version, inet_server_port() AS port, now() AS collected_at, current_setting('TimeZone') AS time_zone,
            (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS login_is_superuser`,
  );
  await q(
    'q1_history_columns',
    `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'schema_migrations' ORDER BY ordinal_position`,
  );
  await q('q1_history_summary', `SELECT count(*)::int AS rows, min(version) AS first, max(version) AS last FROM public.schema_migrations`);
  await q(
    'q1_rows',
    `SELECT version, checksum, applied_at FROM public.schema_migrations
      WHERE version LIKE ANY (ARRAY['0078%','0079%','0080%','0081%','0088%','0099%','0100%','0101%']) OR version ~* '(assistant|proposal)' ORDER BY version`,
  );
  await q('q1_governance_marker', `SELECT environment, established_by, reference, established_at FROM public.migration_governance`);
  await q(
    'q2_tables',
    `SELECT n.nspname AS schema, c.relname AS "table", c.relkind, c.relpersistence, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls, c.reltuples::bigint AS estimated_rows
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r','p','v','m','f') AND c.relname ~* 'proposal' ORDER BY 1, 2`,
  );
  await q(
    'q3_policies',
    `SELECT schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check FROM pg_policies WHERE tablename ~* 'proposal' ORDER BY 1, 2, 3`,
  );
  await q(
    'q3_triggers',
    `SELECT c.relname AS "table", t.tgname, t.tgenabled, t.tgdeferrable, t.tginitdeferred FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relname ~* 'proposal' ORDER BY 1, 2`,
  );
  await q(
    'q3_grants',
    `SELECT table_schema, table_name, grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privileges FROM information_schema.role_table_grants WHERE table_name ~* 'proposal' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
  );
  await q(
    'q3_roles',
    `SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolconnlimit FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY rolname`,
  );
  await q(
    'q3_role_membership',
    `SELECT pg_get_userbyid(m.member) AS member, pg_get_userbyid(m.roleid) AS role FROM pg_auth_members m WHERE pg_get_userbyid(m.member) !~ '^pg_' ORDER BY 1, 2`,
  );
  await q('q3_schema_owners', `SELECT nspname, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname IN ('ai','shared','public') ORDER BY 1`);
  await q('q3_database_owner', `SELECT datname, pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database()`);
  // Q5 only when the WP-T3b event table exists. These are the same conditions the migration 0101 precheck refuses on.
  const t = await q(
    'q5_exists',
    `SELECT to_regclass('ai.assistant_write_proposal_event')::text AS event_table, to_regclass('ai.assistant_write_proposal')::text AS proposal_table`,
  );
  if (t && t[0]?.event_table && t[0]?.proposal_table) {
    await q(
      'q5_suspicious_events',
      `SELECT e.proposal_id, e.event, e.from_state, e.to_state, e.actor_id, e.failure_code, e.correlation_id, e.at, p.state AS proposal_state, p.approved_at IS NOT NULL AS proposal_was_approved
         FROM ai.assistant_write_proposal_event e LEFT JOIN ai.assistant_write_proposal p ON p.tenant_id = e.tenant_id AND p.id = e.proposal_id
        WHERE e.event IS NULL OR e.event NOT IN ('propose','approve','cancel','supersede','expire','execute_ok','execute_fail','approve_refused')
           OR (e.event = 'expire' AND (p.state IS DISTINCT FROM 'EXPIRED' OR e.to_state IS DISTINCT FROM 'EXPIRED' OR e.failure_code IS NOT NULL
                OR e.from_state IS DISTINCT FROM (CASE WHEN p.approved_at IS NULL THEN 'PENDING' ELSE 'APPROVED' END)))
        ORDER BY e.at LIMIT 200`,
    );
    await q(
      'q5_row_counts',
      `SELECT (SELECT count(*) FROM ai.assistant_write_proposal)::bigint AS proposals, (SELECT count(*) FROM ai.assistant_write_proposal_event)::bigint AS events`,
    );
    await q(
      'executed_without_execute_ok',
      `SELECT p.tenant_id, p.id AS proposal_id, p.executed_at FROM ai.assistant_write_proposal p
        WHERE p.state = 'EXECUTED' AND NOT EXISTS (SELECT 1 FROM ai.assistant_write_proposal_event e WHERE e.tenant_id = p.tenant_id AND e.proposal_id = p.id AND e.event = 'execute_ok') LIMIT 200`,
    );
  } else out.q5_suspicious_events = { status: 'NOT APPLICABLE', reason: 'the WP-T3b event table does not exist in this database (catalog query q5_exists)' };
  out.q4 = {
    status: 'NOT VERIFIED',
    reason:
      'API and job logins, pools and the credential mechanism cannot be read from the database; the Database Owner answers in words (request file section 3, Q4)',
  };
  await client.query('ROLLBACK');
} catch (e) {
  out.error = (e as Error).message;
  code = 2;
  await client.query('ROLLBACK').catch(() => undefined);
} finally {
  client.release();
  await pool.end();
}
console.log(JSON.stringify(out, null, 2));
process.exit(code);
