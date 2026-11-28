// Controlled migrations: the ONLY supported way to change the schema of a shared or persistent database (see docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md).
//
//   node --import ./scripts/dev/register.mjs scripts/ops/migrate-approved.ts --status                      read-only: history, pending files, problems (exit 0 ok, 3 pending only, 2 problems)
//   node --import ./scripts/dev/register.mjs scripts/ops/migrate-approved.ts --propose --env <name> --commit <sha>     prints a CANDIDATE manifest (no authorization) for the pending files
//   node --import ./scripts/dev/register.mjs scripts/ops/migrate-approved.ts --dry-run --manifest <file>               checks the manifest against the database, changes nothing
//   node --import ./scripts/dev/register.mjs scripts/ops/migrate-approved.ts --apply   --manifest <file>               applies the approved files in ONE transaction
//
// Environment: MIGRATION_DATABASE_URL (required, no default: this tool never falls back to a development login), MIGRATION_TARGET_ENV (required for --apply and --dry-run).
// It prints no connection string and no password. Nothing here is run by deploy.sh, a seed, a test or an application start.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Pool } from '#db';
import {
  applyApproved,
  candidateManifest,
  gitCommitCheck,
  identityOf,
  loadApplied,
  preflight,
  readMigrationDir,
  validateManifest,
} from './migration-control.ts';
import type { CommitCheck, Manifest } from './migration-control.ts';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..', '..');
const DIR = join(ROOT, 'database', 'migrations');
const commitCheck = (m: Manifest): CommitCheck => gitCommitCheck(ROOT, m);
const { values } = parseArgs({
  options: {
    status: { type: 'boolean' },
    propose: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    apply: { type: 'boolean' },
    manifest: { type: 'string' },
    env: { type: 'string' },
    commit: { type: 'string' },
    'evidence-out': { type: 'string' },
  },
});
const modes = ['status', 'propose', 'dry-run', 'apply'].filter((m) => values[m as 'status']);
if (modes.length !== 1) {
  console.error('choose exactly one of --status, --propose, --dry-run, --apply');
  process.exit(64);
}
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('MIGRATION_DATABASE_URL is required (this tool has no default connection by design)');
  process.exit(64);
}
const mode = modes[0]!;
const pool = new Pool({ connectionString: url, max: 1 });
const client = await pool.connect();
let code = 0;
try {
  const files = readMigrationDir(DIR);
  if (mode !== 'apply') await client.query('BEGIN READ ONLY'); // everything but --apply is read-only, enforced by the database
  const id = await identityOf(client);
  const applied = await loadApplied(client);
  const print = (o: unknown) => console.log(JSON.stringify(o, null, 2));
  const target = { database: id.database, role: id.role, superuser: id.isSuperuser, serverVersion: id.serverVersion };
  if (mode === 'status') {
    const r = preflight(files, applied, null);
    print({ target, applied: r.alreadyApplied.length, pending: r.pending, problems: r.problems, warnings: r.warnings });
    code = r.problems.length ? 2 : r.pending.length ? 3 : 0;
  } else if (mode === 'propose') {
    if (!values.env || !values.commit) throw new Error('--propose needs --env and --commit');
    print({
      note: 'CANDIDATE ONLY: no authorization. A human approver must complete "authorization" before this can be applied.',
      target,
      manifest: candidateManifest(files, applied, values.env, id.database, values.commit, id.role),
    });
  } else {
    if (!values.manifest) throw new Error(`--${mode} needs --manifest`);
    const targetEnv = process.env.MIGRATION_TARGET_ENV;
    if (!targetEnv) throw new Error('MIGRATION_TARGET_ENV is required: name the environment this run is for');
    const { manifest, problems } = validateManifest(JSON.parse(readFileSync(values.manifest, 'utf8')));
    if (!manifest) {
      print({ target, problems });
      code = 2;
    } else if (mode === 'dry-run') {
      const r = preflight(files, applied, manifest);
      const wrong = [
        ...(targetEnv !== manifest.environment
          ? [{ code: 'ENVIRONMENT_MISMATCH', message: `run for "${targetEnv}", manifest for "${manifest.environment}"` }]
          : []),
        ...(id.database !== manifest.expectedDatabase
          ? [{ code: 'DATABASE_MISMATCH', message: `connected to "${id.database}", manifest for "${manifest.expectedDatabase}"` }]
          : []),
        ...(id.role !== manifest.expectedRole
          ? [{ code: 'ROLE_MISMATCH', message: `connected as "${id.role}", manifest for "${manifest.expectedRole}"` }]
          : []),
        ...(commitCheck(manifest as Manifest)().status === 'MISMATCH'
          ? [{ code: 'COMMIT_MISMATCH', message: commitCheck(manifest as Manifest)().detail }]
          : []),
        ...(id.isSuperuser && manifest.authorization?.allowSuperuser !== true
          ? [{ code: 'SUPERUSER_REFUSED', message: `login "${id.role}" is a superuser and the manifest does not allow it` }]
          : []),
      ];
      print({ target, wouldApply: r.pending, problems: [...r.problems, ...wrong], warnings: r.warnings });
      code = r.problems.length || wrong.length ? 2 : 0;
    } else {
      const evidence = await applyApproved(client, files, manifest as Manifest, targetEnv, commitCheck(manifest as Manifest));
      print(evidence);
      if (values['evidence-out']) writeFileSync(values['evidence-out'], JSON.stringify(evidence, null, 2));
    }
  }
  if (mode !== 'apply') await client.query('ROLLBACK');
} catch (e) {
  console.error(`REFUSED: ${(e as Error).message}`);
  code = 2;
} finally {
  client.release();
  await pool.end();
}
process.exit(code);
