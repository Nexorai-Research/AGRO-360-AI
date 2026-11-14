// WP-01: the ONE place that may reach a PostgreSQL server for tests and CI tooling with privileged statements (create/drop databases, role logins).
//
// Why it exists: PostgreSQL roles are cluster-global. Applying the migrations or running the test helper creates/alters the roles agro_app, agro_relay and agro_platform for EVERY
// database of the server, so a database-NAME check cannot make a run safe. Before the first privileged statement of a process this module runs a read-only preflight (P1-P10 of the
// approved specification) and refuses - fail closed - unless the target is positively identified as a disposable test cluster. After that, only a closed set of typed operations can
// be executed; callers never pass SQL.
//
// Scope: tests, scripts/ci and test helpers. Development scripts (scripts/env/*, scripts/evidence.ts) are NOT test entry points and deliberately do not use this module.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Pool } from '#db';
import { isThrowawayDbName, THROWAWAY_PREFIXES } from './db-names.ts';

/** P1. The exact sentence the owner approved; "true" or "1" is not accepted so it cannot be set by accident. */
export const CONFIRM_VALUE = 'disposable-cluster-roles-may-be-reset';
/** P5. The database whose existence marks a cluster as a dedicated test cluster. */
export const MARKER_DB = 'agro_disposable_marker';
/** P6. The token is generated when the disposable cluster is started and read from this environment variable. */
export const TOKEN_ENV = 'AGRO_TEST_CLUSTER_TOKEN';
export const CONFIRM_ENV = 'AGRO_TEST_DB_CONFIRM';
/** The disposable cluster of the local runbook listens here (never the development database port). */
export const DEFAULT_TEST_ADMIN_URL = 'postgres://postgres:postgres@127.0.0.1:55433/postgres';
/** The only roles the tooling may manage (P9 role inventory) and the only PostgreSQL role allowed besides them. */
export const APPROVED_ROLES = ['agro_app', 'agro_relay', 'agro_platform'] as const;
export type ApprovedRole = (typeof APPROVED_ROLES)[number];
const ADMIN_ROLE = 'postgres';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const BASE_DATABASES = new Set(['postgres', 'template0', 'template1', MARKER_DB]);
/** P8: defence in depth only. */
const DENY = /prod|production|stage|staging|uat|live|rds\.amazonaws\.com|azure|cloud/i;
const TOKEN_RE = /^[0-9a-f]{32}$/;
const ROLE_PASSWORDS: Record<ApprovedRole, string> = { agro_app: 'agro_app_dev', agro_relay: 'agro_relay_dev', agro_platform: 'agro_platform_dev' };

export interface Probe {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}
export interface PreflightCheck {
  id: string;
  ok: boolean;
  detail: string;
}
export interface PreflightRecord {
  verdict: 'SAFE' | 'REFUSED';
  reason: string | null;
  host: string;
  port: string;
  user: string;
  version: string | null;
  marker: 'present' | 'missing' | 'not-checked';
  token: 'valid' | 'invalid' | 'missing' | 'not-checked';
  databases: string[];
  roles: { name: string; login: boolean; superuser: boolean }[];
  checks: PreflightCheck[];
}
export interface PreflightInput {
  url: string;
  env: Record<string, string | undefined>;
  /** Opens a connection for READ-ONLY probes. Only called after every check that needs no connection has passed. */
  connect: (url: string) => Probe | Promise<Probe>;
  resolve?: (host: string) => Promise<string[]>;
  timeoutMs?: number;
  /** Receives the one structured preflight record (P10). */
  log?: (record: PreflightRecord) => void;
}

export class UnsafeClusterError extends Error {
  readonly record: PreflightRecord;
  constructor(record: PreflightRecord) {
    super(
      `REFUSED: ${record.reason ?? 'unsafe database target'} (host ${record.host}:${record.port}). Tests may only run against a disposable cluster: see docs/qa/disposable-test-database.md`,
    );
    this.record = record;
  }
}

const isLoopbackAddress = (a: string): boolean => a === '::1' || /^127\./.test(a) || a === '::ffff:127.0.0.1';
const strip = (h: string): string => h.replace(/^\[|\]$/g, '');

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  const timeout = new Promise<never>((_, rej) => {
    t = setTimeout(() => rej(new Error(`${what} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

export interface ClusterInventory {
  version: string;
  databases: { name: string; comment: string | null }[];
  roles: { name: string; login: boolean; superuser: boolean }[];
}
/** Either a refusal (already logged) or the checked target plus what the server reported. */
export type Examination =
  { refused: PreflightRecord } | { refused?: undefined; host: string; port: string; user: string; checks: PreflightCheck[]; inventory: ClusterInventory };

/** PostgreSQL major version the disposable clusters use (CI service container and `db:test:up`). Anything else is REFUSED. */
export const REQUIRED_PG_MAJOR = 16;
export const isRequiredPgVersion = (version: string): boolean => new RegExp(`^PostgreSQL ${REQUIRED_PG_MAJOR}(\\.|\\s)`).test(version);

/**
 * Checks that need no server evidence (P1 confirmation, P8 denylist, P2 host, P3 resolution) and then reads the cluster with READ-ONLY probes (version, databases, roles).
 * Nothing is connected to until the first four pass. The policy is identical everywhere: it never looks at the runner, the build system or any other ambient signal.
 * Shared by the guard (`preflight`) and by the CI bootstrap, so both judge the target the same way.
 */
export async function examineCluster(input: PreflightInput): Promise<Examination> {
  const checks: PreflightCheck[] = [];
  let u: URL;
  try {
    u = new URL(input.url);
  } catch {
    const r = record('REFUSED', 'the database URL is not valid', '?', '?', '?', checks);
    input.log?.(r);
    return { refused: r };
  }
  const host = strip(u.hostname);
  const port = u.port || '5432';
  const user = decodeURIComponent(u.username);
  const dbName = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const refuse = (id: string, detail: string, extra: Partial<PreflightRecord> = {}): Examination => {
    checks.push({ id, ok: false, detail });
    const r = { ...record('REFUSED', `${id}: ${detail}`, host, port, user, checks), ...extra };
    input.log?.(r);
    return { refused: r };
  };
  const ok = (id: string, detail: string): void => void checks.push({ id, ok: true, detail });

  // P1 explicit confirmation (before anything else, no connection)
  if (input.env[CONFIRM_ENV] !== CONFIRM_VALUE) return refuse('P1', `${CONFIRM_ENV} must equal the approved confirmation sentence`);
  ok('P1', 'confirmation present');

  // P8 denylist (host, database and user only - never the password)
  for (const [what, v] of [
    ['host', host],
    ['database', dbName],
    ['user', user],
  ] as const)
    if (DENY.test(v)) return refuse('P8', `${what} "${v}" looks like a development/staging/production/cloud target`);
  ok('P8', 'no denylisted identifier in host, database or user');

  // P2 host allow-list (loopback only)
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) return refuse('P2', `host "${host}" is not loopback`);
  ok('P2', `host ${host} allowed`);

  // P3 resolution (every address must be loopback)
  let addrs: string[];
  try {
    addrs = isIP(host) ? [host] : await (input.resolve ?? defaultResolve)(host);
  } catch (e) {
    return refuse('P3', `host could not be resolved (${e instanceof Error ? e.message : String(e)})`);
  }
  if (addrs.length === 0) return refuse('P3', 'host resolved to no address');
  const badAddr = addrs.find((a) => !isLoopbackAddress(a));
  if (badAddr) return refuse('P3', `host resolves to the non-loopback address ${badAddr}`);
  ok('P3', `resolved to ${addrs.join(', ')}`);

  // from here on evidence must come from the server: read-only probes only
  const timeoutMs = input.timeoutMs ?? 5000;
  let probe: Probe | undefined;
  try {
    probe = await withTimeout(Promise.resolve(input.connect(input.url)), timeoutMs, 'connection');
    const version = String((await withTimeout(probe.query('SELECT version() AS v'), timeoutMs, 'version probe')).rows[0]?.v ?? '');
    if (!isRequiredPgVersion(version))
      return refuse('PV', `PostgreSQL major version ${REQUIRED_PG_MAJOR} is required, the server reports "${version.slice(0, 40)}"`, { version });
    ok('PV', `PostgreSQL ${REQUIRED_PG_MAJOR}`);
    // PR: the session must be the approved administrator (`postgres`, a superuser). Read-only probe; anything else is refused before the inventories are read.
    const who = (await withTimeout(probe.query(`SELECT current_user AS u, current_setting('is_superuser') AS su`), timeoutMs, 'session probe')).rows[0];
    const sessionUser = String(who?.u ?? '');
    const sessionSuper = String(who?.su ?? '') === 'on';
    if (sessionUser !== ADMIN_ROLE || !sessionSuper)
      return refuse(
        'PR',
        `the session must be the superuser "${ADMIN_ROLE}", it is "${sessionUser.slice(0, 40)}" (superuser: ${sessionSuper ? 'yes' : 'no'})`,
        { version },
      );
    ok('PR', `session user ${ADMIN_ROLE} (superuser)`);
    const dbRows = (
      await withTimeout(
        probe.query(`SELECT d.datname AS name, shobj_description(d.oid, 'pg_database') AS comment FROM pg_database d`),
        timeoutMs,
        'database probe',
      )
    ).rows;
    const roleRows = (
      await withTimeout(
        probe.query(`SELECT rolname AS name, rolcanlogin AS login, rolsuper AS superuser FROM pg_roles WHERE rolname !~ '^pg_'`),
        timeoutMs,
        'role probe',
      )
    ).rows;
    const inventory: ClusterInventory = {
      version,
      databases: dbRows
        .map((r) => ({ name: String(r.name), comment: r.comment == null ? null : String(r.comment) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      roles: roleRows
        .map((r) => ({ name: String(r.name), login: r.login === true, superuser: r.superuser === true }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
    return { host, port, user, checks, inventory };
  } catch (e) {
    return refuse('P10', `evidence missing: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await probe?.end().catch(() => undefined);
  }
}

/**
 * The guard's preflight (P1-P10 + PV). It only ever issues SELECT statements. Any failed probe, timeout or missing evidence gives REFUSED. One policy for local and CI:
 * the confirmation, the marker database and the token that matches its comment are always required. The guard verifies evidence and never creates it (the bootstrap does).
 */
export async function preflight(input: PreflightInput): Promise<PreflightRecord> {
  const ex = await examineCluster(input);
  if (ex.refused) return ex.refused;
  const { host, port, user, checks, inventory } = ex;
  const databases = inventory.databases.map((d) => d.name);
  const extra: Partial<PreflightRecord> = { version: inventory.version, databases, roles: inventory.roles };
  const fail = (id: string, detail: string): PreflightRecord => {
    checks.push({ id, ok: false, detail });
    const r = { ...record('REFUSED', `${id}: ${detail}`, host, port, user, checks), ...extra };
    input.log?.(r);
    return r;
  };
  const ok = (id: string, detail: string): void => void checks.push({ id, ok: true, detail });
  // P5 marker + P6 token
  const marker = inventory.databases.find((d) => d.name === MARKER_DB);
  const token = input.env[TOKEN_ENV] ?? '';
  extra.marker = marker ? 'present' : 'missing';
  extra.token = !token ? 'missing' : marker && marker.comment === token && TOKEN_RE.test(token) ? 'valid' : 'invalid';
  if (!marker) return fail('P5', `the dedicated marker database ${MARKER_DB} does not exist`);
  ok('P5', 'marker present');
  if (extra.token !== 'valid') return fail('P6', `cluster identity token is ${extra.token} (${TOKEN_ENV} must equal the comment on ${MARKER_DB})`);
  ok('P6', 'token valid');
  // P7 empty-cluster rule
  const unexpected = databases.filter((n) => !BASE_DATABASES.has(n) && !isThrowawayDbName(n));
  if (unexpected.length) return fail('P7', `the cluster contains databases that are not part of a disposable test cluster: ${unexpected.join(', ')}`);
  ok('P7', 'no application database present');
  // P9 role isolation
  const loginRoles = inventory.roles.filter((r) => r.login).map((r) => r.name);
  const badLogin = loginRoles.filter((n) => n !== ADMIN_ROLE && !(APPROVED_ROLES as readonly string[]).includes(n));
  if (badLogin.length) return fail('P9', `unexpected login roles (shared instance?): ${badLogin.join(', ')}`);
  const supers = inventory.roles.filter((r) => r.superuser).map((r) => r.name);
  if (supers.length !== 1 || supers[0] !== ADMIN_ROLE) return fail('P9', `superuser roles must be exactly [${ADMIN_ROLE}], found [${supers.join(', ')}]`);
  ok('P9', 'role inventory matches the approved set');
  const r = { ...record('SAFE', null, host, port, user, checks), ...extra };
  input.log?.(r);
  return r;
}

function record(verdict: 'SAFE' | 'REFUSED', reason: string | null, host: string, port: string, user: string, checks: PreflightCheck[]): PreflightRecord {
  return { verdict, reason, host, port, user, version: null, marker: 'not-checked', token: 'not-checked', databases: [], roles: [], checks: [...checks] };
}
async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

/** Throws UnsafeClusterError unless the preflight says SAFE. */
export async function assertSafeCluster(input: PreflightInput): Promise<PreflightRecord> {
  const r = await preflight(input);
  if (r.verdict !== 'SAFE') throw new UnsafeClusterError(r);
  return r;
}

// ---- the closed set of administrative operations ----------------------------------------------------------------------------------------------------------------------
export type AdminOperation =
  | { kind: 'ensureAppRole' }
  | { kind: 'enableLogin'; role: string }
  | { kind: 'createDatabase'; name: string; template?: string }
  | { kind: 'dropDatabase'; name: string };

/** Maps an operation to its fixed SQL. Unsupported operations, unapproved roles and non-throwaway names fail HERE, before any SQL exists. */
export function buildAdminStatement(op: AdminOperation): string {
  switch (op.kind) {
    case 'ensureAppRole':
      return `DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agro_app') THEN
        CREATE ROLE agro_app LOGIN PASSWORD '${ROLE_PASSWORDS.agro_app}' NOSUPERUSER NOBYPASSRLS;
      ELSE ALTER ROLE agro_app LOGIN PASSWORD '${ROLE_PASSWORDS.agro_app}' NOSUPERUSER NOBYPASSRLS; END IF; END $$`;
    case 'enableLogin': {
      if (op.role !== 'agro_relay' && op.role !== 'agro_platform')
        throw new Error(`refusing: role "${String(op.role)}" is not an approved role that may be given a login`);
      return `ALTER ROLE ${op.role} LOGIN PASSWORD '${ROLE_PASSWORDS[op.role]}'`;
    }
    case 'createDatabase': {
      requireThrowaway(op.name, 'database to create');
      if (op.template !== undefined) requireThrowaway(op.template, 'template database');
      return `CREATE DATABASE "${op.name}"${op.template !== undefined ? ` TEMPLATE "${op.template}"` : ''}`;
    }
    case 'dropDatabase':
      requireThrowaway(op.name, 'database to drop');
      return `DROP DATABASE IF EXISTS "${op.name}" WITH (FORCE)`;
    default:
      throw new Error(`refusing: administrative operation "${String((op as { kind?: unknown }).kind)}" is not supported`);
  }
}
function requireThrowaway(name: string, what: string): void {
  if (!isThrowawayDbName(name))
    throw new Error(`refusing to use "${name}" as a ${what}: throw-away databases must be named ${THROWAWAY_PREFIXES.map((p) => `${p}*`).join(', ')}`);
}

export interface AdminOps {
  readonly record: PreflightRecord;
  /** Connection string of a database on the verified cluster (same host, port and credentials as the admin URL). */
  urlFor(db: string): string;
  hostPort(): { host: string; port: number };
  ensureAppRole(): Promise<void>;
  enableRelayLogin(): Promise<void>;
  enablePlatformLogin(): Promise<void>;
  createDatabase(name: string, template?: string): Promise<void>;
  /**
   * Creates the template database `name` (agro_ci_* only). If it already exists it is replaced ONLY when this process created it (recorded, and still the same database);
   * an existing database of unknown or foreign origin is never dropped: the call is refused.
   */
  recreateTemplate(name: string): Promise<void>;
  /** Drops a database that THIS process created and that is still the same database it created; anything else is refused. */
  dropOwnDatabase(name: string): Promise<void>;
  sessionCount(name: string): Promise<number>;
  waitUntilUnused(name: string): Promise<void>;
  databaseExists(name: string): Promise<boolean>;
  created(): readonly string[];
}
export interface OpenOptions {
  url?: string;
  env?: Record<string, string | undefined>;
  /** Test seam: a fake pool factory. Default: node-postgres via #db. */
  connect?: (url: string) => Probe | Promise<Probe>;
  resolve?: (host: string) => Promise<string[]>;
  log?: (record: PreflightRecord) => void;
  timeoutMs?: number;
}
export const defaultConnect = (url: string): Probe => new Pool({ connectionString: url, max: 1 }) as unknown as Probe;

export function resolveAdminUrl(env: Record<string, string | undefined> = process.env): string {
  return env.PG_ADMIN_URL ?? DEFAULT_TEST_ADMIN_URL;
}

/** Runs the preflight and, only when SAFE, returns the typed operations. Every operation uses a short-lived single connection (nothing keeps the process alive). */
export async function openAdminOps(opts: OpenOptions = {}): Promise<AdminOps> {
  const env = opts.env ?? process.env;
  const url = opts.url ?? resolveAdminUrl(env);
  const connect = opts.connect ?? defaultConnect;
  const rec = await assertSafeCluster({
    url,
    env,
    connect,
    ...(opts.resolve ? { resolve: opts.resolve } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    log: opts.log ?? ((r) => console.error(`[disposable-cluster-preflight] ${JSON.stringify(r)}`)),
  });
  // Ownership record: database name -> its OID, written only after THIS process's own CREATE succeeded. CREATE is atomic per name, so of several processes
  // racing for one name exactly one gets a record. Nothing is persisted: another process, a crashed predecessor or an earlier cluster incarnation has no record here.
  const created = new Map<string, string>();
  const run = async <T>(fn: (p: Probe) => Promise<T>): Promise<T> => {
    const p = await connect(url);
    try {
      return await fn(p);
    } finally {
      await p.end().catch(() => undefined);
    }
  };
  const exec = (op: AdminOperation): Promise<unknown> => {
    const sql = buildAdminStatement(op); // throws before any connection is opened
    return run((p) => p.query(sql));
  };
  const u = new URL(url);
  const oidOf = (name: string): Promise<string | null> =>
    run(async (p) => {
      const row = (await p.query('SELECT oid::text AS oid FROM pg_database WHERE datname = $1', [name])).rows[0];
      return row?.oid == null ? null : String(row.oid);
    });
  /** Registers a database this process has just created. If its identity cannot be read back, nothing is recorded (no false ownership). */
  const register = async (name: string): Promise<void> => {
    const oid = await oidOf(name);
    if (oid === null)
      throw new Error(`ownership of "${name}" could not be established (identity not readable after creation); it was NOT recorded as created by this process`);
    created.set(name, oid);
  };
  /**
   * The one place that decides whether a drop is allowed: the name is on the record AND it is still the same database (same OID) right now.
   * The record is CLAIMED (removed) before anything else happens, so a second, concurrent call for the same name finds no record and is refused: it can never reach
   * the DROP and delete whatever another process created under that name in the meantime. The record is put back only if this call fails before the database is gone.
   */
  const dropIfOwned = async (name: string): Promise<void> => {
    const recorded = created.get(name);
    if (recorded === undefined) throw new Error(`refusing to drop "${name}": it was not created by this process`);
    created.delete(name);
    const restore = (): void => {
      if (!created.has(name)) created.set(name, recorded);
    };
    let now: string | null;
    try {
      now = await oidOf(name);
    } catch (e) {
      restore(); // nothing was dropped: ownership is unchanged, the caller may retry
      throw e;
    }
    if (now === null) return; // already gone: nothing to drop, the record stays cleared
    if (now !== recorded) throw new Error(`refusing to drop "${name}": it is no longer the database this process created (its identity changed)`);
    try {
      await exec({ kind: 'dropDatabase', name });
    } catch (e) {
      restore(); // the DROP failed: the database is still ours
      throw e;
    }
  };
  const databaseExists = (name: string): Promise<boolean> =>
    run(async (p) => (await p.query('SELECT 1 AS x FROM pg_database WHERE datname = $1', [name])).rows.length > 0);
  const sessionCount = (name: string): Promise<number> =>
    run(async (p) => Number((await p.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [name])).rows[0]?.n ?? 0));
  return {
    record: rec,
    urlFor(db) {
      const x = new URL(url);
      x.pathname = `/${db}`;
      return x.toString();
    },
    hostPort: () => ({ host: strip(u.hostname), port: Number(u.port || 5432) }),
    async ensureAppRole() {
      await exec({ kind: 'ensureAppRole' });
    },
    async enableRelayLogin() {
      await exec({ kind: 'enableLogin', role: 'agro_relay' });
    },
    async enablePlatformLogin() {
      await exec({ kind: 'enableLogin', role: 'agro_platform' });
    },
    async createDatabase(name, template) {
      await exec(template === undefined ? { kind: 'createDatabase', name } : { kind: 'createDatabase', name, template });
      await register(name); // only reached when OUR create succeeded; a failed or lost race never records anything
    },
    async recreateTemplate(name) {
      requireThrowaway(name, 'template database');
      if (!name.startsWith('agro_ci_')) throw new Error(`refusing: template databases must be named agro_ci_*, got "${name}"`);
      if (await databaseExists(name)) {
        if (!created.has(name))
          throw new Error(
            `refusing to replace "${name}": it already exists and was not created by this process (unknown or foreign origin). Use another template name, or recreate the disposable cluster.`,
          );
        await dropIfOwned(name);
      }
      await exec({ kind: 'createDatabase', name }); // atomic: if another process creates the name first this fails and nothing is recorded
      await register(name);
    },
    async dropOwnDatabase(name) {
      await dropIfOwned(name);
    },
    sessionCount,
    async waitUntilUnused(name) {
      for (let i = 0; i < 200; i++) {
        if ((await sessionCount(name)) === 0) return;
        await new Promise((res) => setTimeout(res, 25));
      }
    },
    databaseExists,
    created: () => [...created.keys()],
  };
}

let shared: Promise<AdminOps> | undefined;
/** The process-wide operations object: the preflight runs once, before the first privileged statement of the process. */
export function getAdminOps(): Promise<AdminOps> {
  shared ??= openAdminOps();
  return shared;
}
