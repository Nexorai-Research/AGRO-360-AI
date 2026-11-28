// Controlled, approved database migrations (WP-T3b deployment safety). Nothing here runs by itself: the CLI (migrate-approved.ts) calls it when a person types the command.
//
// What it guarantees that the plain runner (packages/db migrate) does not:
//  - a file that merely EXISTS in the directory is never applied: every file to be applied must be listed, with its sha256, in an approval manifest that names the environment, the database
//    and the approver, and the manifest must list ALL pending files (so nothing unapproved rides along);
//  - everything is checked BEFORE the first statement changes anything (duplicate version prefixes, checksum drift of applied files, manifest/file mismatch, constructs that cannot be
//    applied atomically), and checked again inside the lock;
//  - one advisory lock, ONE transaction for the whole batch: either every approved file is applied or none is (the plain runner commits file by file and leaves a partial state);
//  - the target is identified (database name, environment name) before anything is applied; a superuser login is refused unless the manifest states, in writing, that it is allowed and why;
//  - an evidence record (no secrets) is returned for the caller to keep.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Authorization {
  approvedBy: string;
  role: string;
  reference: string;
  date: string;
  allowSuperuser?: boolean;
  superuserReason?: string;
}
export interface Manifest {
  schema: 1;
  environment: string;
  expectedDatabase: string;
  /** the database login the approver expects the tool to connect as (checked, not trusted from the environment) */
  expectedRole: string;
  commit: string;
  authorization: Authorization | null;
  migrations: Array<{ file: string; sha256: string }>;
}
export interface MigrationFile {
  file: string;
  sha256: string;
  sql: string;
}
export interface Finding {
  code: string;
  message: string;
}
export interface PreflightResult {
  pending: string[];
  alreadyApplied: string[];
  problems: Finding[];
  warnings: Finding[];
}
export interface Queryable {
  query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex'); // the same function the plain runner stores in schema_migrations.checksum
const prefixOf = (file: string): string => file.split('_')[0] ?? file;
const LOCK_KEY = 'agro360:approved-migrations';

/** The files of a directory, sorted by name (the order of application), with their checksums. Reads only. */
export function readMigrationDir(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => {
      const sql = readFileSync(join(dir, file), 'utf8');
      return { file, sha256: sha256(sql), sql };
    });
}

/** Structural validation of an approval manifest. It cannot prove that the approval is genuine: that is the human process around it. */
export function validateManifest(raw: unknown): { manifest: Manifest | null; problems: Finding[] } {
  const problems: Finding[] = [];
  const bad = (code: string, message: string) => problems.push({ code, message });
  if (typeof raw !== 'object' || raw === null) return { manifest: null, problems: [{ code: 'MANIFEST_SHAPE', message: 'the manifest is not an object' }] };
  const m = raw as Record<string, unknown>;
  if (m.schema !== 1) bad('MANIFEST_SHAPE', 'schema must be 1');
  for (const k of ['environment', 'expectedDatabase', 'expectedRole', 'commit'] as const)
    if (typeof m[k] !== 'string' || (m[k] as string).trim() === '') bad('MANIFEST_SHAPE', `${k} is required`);
  if (typeof m.commit === 'string' && !/^[0-9a-f]{40}$/.test(m.commit)) bad('MANIFEST_SHAPE', 'commit must be a full 40-character git commit id');
  const a = m.authorization as Record<string, unknown> | null | undefined;
  if (a === null || a === undefined) bad('NOT_AUTHORIZED', 'the manifest carries no authorization (a candidate manifest is not an approval)');
  else {
    for (const k of ['approvedBy', 'role', 'reference', 'date'])
      if (typeof a[k] !== 'string' || (a[k] as string).trim() === '') bad('NOT_AUTHORIZED', `authorization.${k} is required`);
    if (a.allowSuperuser === true && (typeof a.superuserReason !== 'string' || a.superuserReason.trim().length < 10))
      bad('NOT_AUTHORIZED', 'allowSuperuser needs a written superuserReason');
  }
  if (!Array.isArray(m.migrations) || m.migrations.length === 0) bad('MANIFEST_SHAPE', 'migrations must list at least one file');
  else
    for (const e of m.migrations as Array<Record<string, unknown>>)
      if (typeof e?.file !== 'string' || !/^[0-9]{4}_[A-Za-z0-9_]+\.sql$/.test(e.file) || typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256))
        bad('MANIFEST_SHAPE', `a migration entry needs a file name like 0101_name.sql and a 64-hex sha256: ${JSON.stringify(e)}`);
  return { manifest: problems.length === 0 ? (raw as Manifest) : null, problems };
}

/** Constructs that cannot run inside the one transaction of a batch. Line comments are ignored. */
export function nonAtomicConstructs(sql: string): string[] {
  const code = sql
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');
  const found: string[] = [];
  if (/\bCONCURRENTLY\b/i.test(code)) found.push('CONCURRENTLY');
  if (/^\s*(BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK)\s*;/im.test(code)) found.push('transaction control (BEGIN, COMMIT, ROLLBACK)');
  if (/\b(VACUUM|CREATE\s+DATABASE|DROP\s+DATABASE|ALTER\s+SYSTEM)\b/i.test(code))
    found.push('a statement that cannot run in a transaction (VACUUM, CREATE/DROP DATABASE, ALTER SYSTEM)');
  return found;
}

/**
 * Pure check of the files against the recorded history and (when given) the manifest. `applied` maps version to the stored checksum.
 * Problems stop an apply; warnings are shown. With no manifest only the history is checked (the read-only status).
 */
export function preflight(files: MigrationFile[], applied: Map<string, string>, manifest: Manifest | null): PreflightResult {
  const problems: Finding[] = [];
  const warnings: Finding[] = [];
  const onDisk = new Map(files.map((f) => [f.file, f]));
  const alreadyApplied: string[] = [];
  const pending: string[] = [];
  for (const f of files) {
    const stored = applied.get(f.file);
    if (stored === undefined) pending.push(f.file);
    else {
      alreadyApplied.push(f.file);
      if (stored !== f.sha256)
        problems.push({
          code: 'CHECKSUM_MISMATCH',
          message: `${f.file} was changed after it was applied (stored ${stored.slice(0, 12)}…, file ${f.sha256.slice(0, 12)}…): fix forward with a new file`,
        });
    }
  }
  for (const v of applied.keys())
    if (!onDisk.has(v))
      warnings.push({ code: 'APPLIED_WITHOUT_FILE', message: `${v} is recorded as applied but has no file in this tree (another branch applied it)` });
  const byPrefix = new Map<string, string[]>();
  for (const f of files) byPrefix.set(prefixOf(f.file), [...(byPrefix.get(prefixOf(f.file)) ?? []), f.file]);
  for (const [p, names] of byPrefix)
    if (names.length > 1 && names.some((n) => pending.includes(n)))
      problems.push({ code: 'DUPLICATE_VERSION_PREFIX', message: `number ${p} is used by ${names.join(', ')}` });
  const lastApplied = [...alreadyApplied].sort().pop();
  for (const p of pending)
    if (lastApplied && p < lastApplied) warnings.push({ code: 'OUT_OF_ORDER', message: `${p} sorts before the already applied ${lastApplied}` });
  for (const p of pending) {
    const bad = nonAtomicConstructs(onDisk.get(p)!.sql);
    if (bad.length) problems.push({ code: 'NOT_ATOMIC', message: `${p} contains ${bad.join('; ')}: it cannot be applied in the one transaction of a batch` });
  }
  if (manifest) {
    const listed = manifest.migrations.map((m) => m.file);
    if (new Set(listed).size !== listed.length) problems.push({ code: 'MANIFEST_DUPLICATE', message: 'a file is listed twice in the manifest' });
    if (listed.join('\n') !== [...listed].sort().join('\n'))
      problems.push({ code: 'MANIFEST_ORDER', message: 'the manifest must list the files in the order of application (sorted by name)' });
    for (const e of manifest.migrations) {
      const f = onDisk.get(e.file);
      if (!f) problems.push({ code: 'MANIFEST_FILE_MISSING', message: `${e.file} is in the manifest but not in the migrations directory` });
      else if (f.sha256 !== e.sha256)
        problems.push({
          code: 'MANIFEST_CHECKSUM_MISMATCH',
          message: `${e.file}: the file is ${f.sha256.slice(0, 12)}…, the approval is for ${e.sha256.slice(0, 12)}…`,
        });
    }
    for (const p of pending)
      if (!listed.includes(p))
        problems.push({
          code: 'UNAPPROVED_PENDING',
          message: `${p} is pending but not approved by the manifest: nothing is applied until the whole pending set is approved`,
        });
    for (const e of manifest.migrations)
      if (applied.has(e.file)) warnings.push({ code: 'ALREADY_APPLIED', message: `${e.file} is in the manifest but already applied (skipped)` });
  }
  return { pending, alreadyApplied, problems, warnings };
}

/** The recorded history; an absent table is an empty history (a database not yet provisioned). Read-only. */
export async function loadApplied(db: Queryable): Promise<Map<string, string>> {
  const has = await db.query(`SELECT to_regclass('public.schema_migrations')::text AS t`);
  if (has.rows[0]?.t == null) return new Map();
  const r = await db.query('SELECT version, checksum FROM public.schema_migrations');
  return new Map(r.rows.map((x) => [String(x.version), String(x.checksum)]));
}

export interface Identity {
  database: string;
  role: string;
  isSuperuser: boolean;
  serverVersion: string;
}
export async function identityOf(db: Queryable): Promise<Identity> {
  const r = await db.query(
    `SELECT current_database() AS database, current_user AS role, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su, current_setting('server_version') AS v`,
  );
  const x = r.rows[0]!;
  return { database: String(x.database), role: String(x.role), isSuperuser: x.su === true, serverVersion: String(x.v) };
}

export interface Evidence {
  at: string;
  environment: string;
  database: string;
  role: string;
  superuser: boolean;
  serverVersion: string;
  commit: string;
  commitIdentity: string;
  approvedBy: string;
  reference: string;
  applied: Array<{ file: string; sha256: string }>;
  skipped: string[];
}

/**
 * Applies the approved pending files in ONE transaction under one advisory lock. `db` must be a single connection (a pool client). Throws, with nothing applied, if anything is wrong.
 * `targetEnv` is the name the OPERATOR says this run is for (MIGRATION_TARGET_ENV); it must equal the manifest's environment.
 */
export type CommitCheck = () => { status: 'VERIFIED' | 'NOT VERIFIED' | 'MISMATCH'; detail: string };

export async function applyApproved(
  db: Queryable,
  files: MigrationFile[],
  manifest: Manifest,
  targetEnv: string,
  commitCheck?: CommitCheck,
): Promise<Evidence> {
  const { problems: shape } = validateManifest(manifest);
  if (shape.length) throw new Error(`MANIFEST_INVALID: ${shape.map((p) => p.message).join('; ')}`);
  if (targetEnv !== manifest.environment)
    throw new Error(`ENVIRONMENT_MISMATCH: this run is for "${targetEnv}", the manifest approves "${manifest.environment}"`);
  const id = await identityOf(db);
  if (id.database !== manifest.expectedDatabase)
    throw new Error(`DATABASE_MISMATCH: connected to "${id.database}", the manifest approves "${manifest.expectedDatabase}"`);
  if (id.role !== manifest.expectedRole) throw new Error(`ROLE_MISMATCH: connected as "${id.role}", the manifest approves "${manifest.expectedRole}"`);
  const commit = commitCheck ? commitCheck() : { status: 'NOT VERIFIED' as const, detail: 'no commit check was supplied' };
  if (commit.status === 'MISMATCH') throw new Error(`COMMIT_MISMATCH: ${commit.detail}`);
  if (id.isSuperuser && manifest.authorization?.allowSuperuser !== true)
    throw new Error(
      `SUPERUSER_REFUSED: the login "${id.role}" is a superuser; the manifest does not state that this is allowed (authorization.allowSuperuser with a reason)`,
    );
  const early = preflight(files, await loadApplied(db), manifest);
  if (early.problems.length) throw new Error(`PREFLIGHT_FAILED: ${early.problems.map((p) => `${p.code}: ${p.message}`).join(' | ')}`);
  await db.query('BEGIN');
  try {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [LOCK_KEY]);
    await db.query(
      `CREATE TABLE IF NOT EXISTS public.schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    // the marker that makes the plain runner and the development seeds refuse this database from now on (packages/db assertNotGoverned): written in the same transaction, so a failed batch leaves none
    await db.query(`CREATE TABLE IF NOT EXISTS public.migration_governance (
      only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row), environment text NOT NULL, established_by text NOT NULL, reference text NOT NULL, established_at timestamptz NOT NULL DEFAULT now())`);
    await db.query('INSERT INTO public.migration_governance (environment, established_by, reference) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [
      manifest.environment,
      manifest.authorization!.approvedBy,
      manifest.authorization!.reference,
    ]);
    const again = preflight(files, await loadApplied(db), manifest); // inside the lock: someone else may have applied meanwhile
    if (again.problems.length) throw new Error(`PREFLIGHT_FAILED: ${again.problems.map((p) => `${p.code}: ${p.message}`).join(' | ')}`);
    const byName = new Map(files.map((f) => [f.file, f]));
    const applied: Evidence['applied'] = [];
    for (const name of again.pending) {
      const f = byName.get(name)!;
      try {
        await db.query(f.sql);
        await db.query('INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2)', [f.file, f.sha256]);
      } catch (e) {
        throw new Error(`MIGRATION_FAILED: ${name}: ${(e as Error).message} (the whole batch is rolled back)`, { cause: e });
      }
      applied.push({ file: f.file, sha256: f.sha256 });
    }
    const after = await loadApplied(db);
    for (const a of applied) if (after.get(a.file) !== a.sha256) throw new Error(`VERIFY_FAILED: ${a.file} is not recorded with its checksum`);
    await db.query('COMMIT');
    return {
      at: new Date().toISOString(),
      environment: manifest.environment,
      database: id.database,
      role: id.role,
      superuser: id.isSuperuser,
      serverVersion: id.serverVersion,
      commit: manifest.commit,
      commitIdentity: `${commit.status}: ${commit.detail}`,
      approvedBy: manifest.authorization!.approvedBy,
      reference: manifest.authorization!.reference,
      applied,
      skipped: again.alreadyApplied.filter((f) => manifest.migrations.some((m) => m.file === f)),
    };
  } catch (e) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw e;
  }
}

/** A CANDIDATE manifest for the pending files. It has no authorization: it is not an approval and `applyApproved` refuses it until a human has completed it. */
export function candidateManifest(
  files: MigrationFile[],
  applied: Map<string, string>,
  environment: string,
  database: string,
  commit: string,
  role: string,
): Manifest {
  return {
    schema: 1,
    environment,
    expectedDatabase: database,
    expectedRole: role,
    commit,
    authorization: null,
    migrations: files.filter((f) => !applied.has(f.file)).map((f) => ({ file: f.file, sha256: f.sha256 })),
  };
}

/**
 * Approved commit identity (not taken from an environment variable): when git metadata exists, the working tree must be AT the manifest's commit, the migrations directory must have no local
 * change, and every approved file must equal its blob at that commit. Without git metadata (a deployed image) it says NOT VERIFIED and the evidence records that: only the file checksums bind the content.
 */
export function gitCommitCheck(root: string, m: Manifest): CommitCheck {
  const git = (args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  return () => {
    let head: string;
    try {
      head = git(['rev-parse', 'HEAD']);
    } catch {
      return { status: 'NOT VERIFIED', detail: 'no git metadata here; only the sha256 of each approved file binds the content' };
    }
    if (head !== m.commit) return { status: 'MISMATCH', detail: `the working tree is at ${head.slice(0, 12)}, the manifest approves ${m.commit.slice(0, 12)}` };
    if (git(['status', '--porcelain', '--', 'database/migrations'])) return { status: 'MISMATCH', detail: 'the migrations directory has uncommitted changes' };
    for (const e of m.migrations) {
      let blob: string;
      try {
        blob = execFileSync('git', ['show', `${m.commit}:database/migrations/${e.file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return { status: 'MISMATCH', detail: `${e.file} does not exist at commit ${m.commit.slice(0, 12)}` };
      }
      if (createHash('sha256').update(blob).digest('hex') !== e.sha256)
        return { status: 'MISMATCH', detail: `${e.file} differs from its content at the approved commit` };
    }
    return { status: 'VERIFIED', detail: `HEAD ${head.slice(0, 12)}, ${m.migrations.length} approved file(s) equal their blobs` };
  };
}
