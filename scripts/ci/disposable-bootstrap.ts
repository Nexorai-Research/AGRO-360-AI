// WP-02a: the CI bootstrap. It PROVISIONS the evidence that the guard (scripts/ci/disposable-cluster.ts) VERIFIES, on a brand-new disposable cluster, and does nothing else:
//   1. examine the cluster with the guard's own read-only checks (confirmation, loopback host, PostgreSQL 16, inventories) - nothing is changed yet;
//   2. require it to be PRISTINE (only postgres/template0/template1, no agro_* role, exactly one superuser `postgres`, no marker);
//   3. require a writable export target (GITHUB_ENV) BEFORE touching the cluster;
//   4. generate a fresh 128-bit token and mask it (`::add-mask::`) before anything else can be printed;
//   5. create the marker database and set its comment to the token (two fixed statements), read the comment back;
//   6. only then export the token to the job environment. On ANY failure no token is exported; a marker this process created is removed again (nothing else is ever touched).
// It is not a database administration tool: the only statements it can build are the three in `buildBootstrapStatement`, and it never reads any ambient CI variable to decide anything.
// Trust boundary: the marker and token protect against wrong-target mistakes. They do NOT stop code that already holds PostgreSQL superuser credentials (it could create its own marker);
// the control for that is review of workflow and scripts/ci changes.
import { randomBytes } from 'node:crypto';
import { accessSync, appendFileSync, constants } from 'node:fs';
import { MARKER_DB, TOKEN_ENV, defaultConnect, examineCluster, resolveAdminUrl } from './disposable-cluster.ts';
import type { ClusterInventory, PreflightRecord, Probe } from './disposable-cluster.ts';

const TOKEN_RE = /^[0-9a-f]{32}$/;
const PRISTINE_DATABASES = ['postgres', 'template0', 'template1'];
const ADMIN_ROLE = 'postgres';
export const EXPORT_ENV = 'GITHUB_ENV';

export type BootstrapOperation = { kind: 'createMarker' } | { kind: 'commentMarker'; token: string } | { kind: 'dropOwnMarker' };

/** The complete list of statements the bootstrap can ever send. Anything else, and any token that is not 32 hex characters, fails here before a connection is used. */
export function buildBootstrapStatement(op: BootstrapOperation): string {
  switch (op.kind) {
    case 'createMarker':
      return `CREATE DATABASE ${MARKER_DB}`;
    case 'commentMarker':
      if (!TOKEN_RE.test(op.token)) throw new Error('refusing: the cluster token must be 32 lowercase hex characters');
      return `COMMENT ON DATABASE ${MARKER_DB} IS '${op.token}'`;
    case 'dropOwnMarker':
      return `DROP DATABASE IF EXISTS ${MARKER_DB} WITH (FORCE)`;
    default:
      throw new Error(`refusing: bootstrap operation "${String((op as { kind?: unknown }).kind)}" is not supported`);
  }
}

/** Why a cluster is not pristine, or null when it is exactly what a fresh PostgreSQL 16 container looks like. */
export function pristineViolation(inv: ClusterInventory): string | null {
  const names = inv.databases.map((d) => d.name);
  if (names.includes(MARKER_DB)) return `the marker database ${MARKER_DB} already exists (a second bootstrap, or a cluster that is not fresh)`;
  const extra = names.filter((n) => !PRISTINE_DATABASES.includes(n));
  if (extra.length) return `the cluster is not fresh, it already holds databases: ${extra.join(', ')}`;
  const agro = inv.roles.filter((r) => r.name.startsWith('agro_')).map((r) => r.name);
  if (agro.length) return `the cluster is not fresh, it already holds roles: ${agro.join(', ')}`;
  const login = inv.roles.filter((r) => r.login && r.name !== ADMIN_ROLE).map((r) => r.name);
  if (login.length) return `unexpected login roles: ${login.join(', ')}`;
  const supers = inv.roles.filter((r) => r.superuser).map((r) => r.name);
  if (supers.length !== 1 || supers[0] !== ADMIN_ROLE) return `superuser roles must be exactly [${ADMIN_ROLE}], found [${supers.join(', ')}]`;
  return null;
}

export interface BootstrapInput {
  env: Record<string, string | undefined>;
  connect: (url: string) => Probe | Promise<Probe>;
  resolve?: (host: string) => Promise<string[]>;
  timeoutMs?: number;
  /** Receives the guard's examination record (never contains the token). */
  log?: (record: PreflightRecord) => void;
  /** Standard output. The mask command is always the first thing printed after the token exists. */
  out: (line: string) => void;
  /** Throws unless the token can be exported. Called before the cluster is changed. */
  checkExportTarget: () => void;
  /** Hands the token to the job environment. Called last; if it throws, nothing was exported. */
  exportToken: (token: string) => void;
  newToken?: () => string;
  signal?: AbortSignal;
}
export interface BootstrapResult {
  ok: boolean;
  reason: string | null;
  markerCreated: boolean;
  markerRemoved: boolean;
  tokenExported: boolean;
  steps: string[];
}

export async function runBootstrap(input: BootstrapInput): Promise<BootstrapResult> {
  const res: BootstrapResult = { ok: false, reason: null, markerCreated: false, markerRemoved: false, tokenExported: false, steps: [] };
  const url = resolveAdminUrl(input.env);
  let token = '';
  const scrub = (s: string): string => (token ? s.split(token).join('***') : s);
  const refuse = (why: string): BootstrapResult => {
    res.reason = scrub(why);
    return res;
  };
  const run = async <T>(fn: (p: Probe) => Promise<T>): Promise<T> => {
    const p = await input.connect(url);
    try {
      return await fn(p);
    } finally {
      await p.end().catch(() => undefined);
    }
  };
  const send = (op: BootstrapOperation): Promise<unknown> => {
    const sql = buildBootstrapStatement(op); // throws before any connection is used
    return run((p) => p.query(sql));
  };
  const checkAbort = (): void => {
    if (input.signal?.aborted) throw new Error('interrupted');
  };

  // 1. the guard's own checks, read-only
  const ex = await examineCluster({
    url,
    env: input.env,
    connect: input.connect,
    ...(input.resolve ? { resolve: input.resolve } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.log ? { log: input.log } : {}),
  });
  if (ex.refused) return refuse(ex.refused.reason ?? 'refused');
  res.steps.push('examined');
  // 2. pristine cluster
  const bad = pristineViolation(ex.inventory);
  if (bad) return refuse(`bootstrap refused: ${bad}`);
  res.steps.push('pristine');
  // 3. export target, before anything is changed
  try {
    input.checkExportTarget();
  } catch (e) {
    return refuse(`bootstrap refused: the token cannot be exported (${e instanceof Error ? e.message : String(e)}); nothing was changed`);
  }
  res.steps.push('export-target-ok');
  // 4. token, masked first
  token = (input.newToken ?? (() => randomBytes(16).toString('hex')))();
  if (!TOKEN_RE.test(token)) {
    const bogus = token;
    token = '';
    return refuse(`bootstrap refused: generated token has an invalid format (${bogus.length} characters); nothing was changed`);
  }
  input.out(`::add-mask::${token}`);
  res.steps.push('masked');
  try {
    // 5. marker + comment (+ read-back)
    checkAbort();
    await send({ kind: 'createMarker' });
    res.markerCreated = true;
    res.steps.push('marker-created');
    checkAbort();
    await send({ kind: 'commentMarker', token });
    res.steps.push('marker-commented');
    const back = await run(
      async (p) => (await p.query("SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = $1", [MARKER_DB])).rows[0]?.comment,
    );
    if (back !== token) throw new Error('the marker comment could not be read back correctly');
    res.steps.push('verified');
    // 6. export last
    checkAbort();
    input.exportToken(token);
    res.tokenExported = true;
    res.steps.push('exported');
    res.ok = true;
    return res;
  } catch (e) {
    res.reason = scrub(`bootstrap failed: ${e instanceof Error ? e.message : String(e)}`);
    // Only a marker THIS process created is removed; if another bootstrap won the race, its marker is left alone.
    if (res.markerCreated && !res.tokenExported) {
      try {
        await send({ kind: 'dropOwnMarker' });
        res.markerRemoved = true;
        res.steps.push('own-marker-removed');
      } catch (e2) {
        res.steps.push(scrub(`own-marker-removal-failed: ${e2 instanceof Error ? e2.message : String(e2)}`));
      }
    }
    return res;
  }
}

if (import.meta.main) {
  const ac = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => ac.abort());
  const target = process.env[EXPORT_ENV];
  const result = await runBootstrap({
    env: process.env,
    connect: defaultConnect,
    out: (l) => console.log(l),
    log: (r) => console.error(`[disposable-cluster-examination] ${JSON.stringify(r)}`),
    checkExportTarget: () => {
      if (!target) throw new Error(`${EXPORT_ENV} is not set`);
      accessSync(target, constants.W_OK);
    },
    exportToken: (t) => appendFileSync(target as string, `${TOKEN_ENV}=${t}\n`),
    signal: ac.signal,
  });
  console.error(`[disposable-bootstrap] ${JSON.stringify(result)}`);
  if (!result.ok) {
    console.error(`bootstrap REFUSED/FAILED: ${result.reason ?? 'unknown'}`);
    process.exit(1);
  }
  console.log('bootstrap: marker created, per-job token exported to the job environment (value masked)');
}
