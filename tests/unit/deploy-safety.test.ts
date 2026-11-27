import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// WP-T3b deployment safety (findings D1 to D5), held by a static check so that nobody can quietly bring the coupling back: a routine deploy must not apply migrations, seed, load demo data or set
// database passwords, and the server compose file must not carry a committed database password. These read files only.
const read = (p: string): string => readFileSync(join(process.cwd(), p), 'utf8');
const code = (s: string): string =>
  s
    .split('\n')
    .map((l) => l.replace(/^\s*#.*$/, '').replace(/\s#\s.*$/, ''))
    .join('\n'); // shell/yaml comments out

test('D1/D2/D3/D5 deploy.sh runs no migration, no seed, no demo data and sets no database password; it only reads the migration status', () => {
  const sh = code(read('infra/aws/deploy.sh'));
  for (const bad of ['seed-dev', 'seed-directory', 'seed-demo', 'db:migrate', 'scripts/migrate.ts', 'env:seed', ['ALTER', 'ROLE'].join(' '), 'psql', '--apply'])
    assert.equal(sh.includes(bad), false, `deploy.sh must not contain "${bad}"`);
  assert.match(sh, /migrate-approved\.ts --status/, 'it checks the status read-only');
  assert.match(sh, /rollback "migration status reports a problem/, 'a changed applied migration stops the deploy');
});

test('D5 the server compose file carries no database password and does not mount the development role bootstrap', () => {
  const y = read('infra/aws/compose.yml');
  const c = code(y);
  assert.equal(/POSTGRES_PASSWORD:\s*postgres\b/.test(c), false, 'no literal superuser password');
  assert.equal(/agro_(app|relay|platform)_dev/.test(y), false, 'no committed development role password');
  assert.equal(/docker-entrypoint-initdb\.d/.test(c), false, 'the development initdb bootstrap is not mounted');
  for (const v of ['PG_APP_PASSWORD', 'PG_PLATFORM_PASSWORD', 'PG_RELAY_PASSWORD', 'PG_SUPERUSER_PASSWORD'])
    assert.match(y, new RegExp(`\\$\\{${v}:\\?`), `${v} is required, not defaulted`);
  assert.match(y, /AGRO_DEPLOY_ENV: aws-test/);
  // the migration login reaches the one-off tools container only, never api, worker or web
  const tools = y.slice(y.indexOf('  tools:'), y.indexOf('  caddy:'));
  assert.match(tools, /MIGRATION_DATABASE_URL/);
  assert.equal(y.slice(0, y.indexOf('  tools:')).includes('MIGRATION_DATABASE_URL'), false);
});

test('D1/D5 seed-dev.ts refuses on a server deployment unless the person states the consequences', () => {
  const s = read('scripts/env/seed-dev.ts');
  assert.match(s, /process\.env\.AGRO_DEPLOY_ENV && process\.env\.AGRO_ALLOW_DEV_SEED !== 'I_ACCEPT_DEMO_DATA_DEV_PASSWORDS_AND_UNAPPROVED_MIGRATIONS'/);
  assert.ok(s.indexOf('AGRO_DEPLOY_ENV') < s.indexOf('new Pool('), 'the guard runs before any connection is opened');
});

test('the controlled migration tool has no default connection and no development login', () => {
  const cli = read('scripts/ops/migrate-approved.ts');
  assert.match(cli, /MIGRATION_DATABASE_URL is required/);
  assert.equal(/postgres:\/\/[^'"`\s]+:[^'"`\s]+@/.test(cli), false, 'no connection string with credentials');
  assert.equal(/localhost:5433|PG_ADMIN_URL|PG_DEV_ADMIN_URL|dev-constants/.test(cli), false, 'it never reads the development configuration');
  const lib = read('scripts/ops/migration-control.ts');
  assert.match(lib, /SUPERUSER_REFUSED/);
  assert.match(lib, /pg_advisory_xact_lock/);
  assert.match(lib, /UNAPPROVED_PENDING/);
});

test('the assistant write path builds no SQL from input: every interpolated fragment is a module constant', () => {
  const s = read('modules/ai/src/application/assistant-proposals.ts');
  const interpolated = new Set([...s.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]!));
  for (const name of interpolated) {
    if (['COLS', 'OPEN', 'CLOSED'].includes(name)) assert.match(s, new RegExp(`^const ${name} = \``, 'm'), `${name} is a constant string`);
  }
  // a NEW interpolated name must be reviewed: this list is the whole set today (the three SQL fragments, two display limits and an id inside an error message)
  assert.deepEqual([...interpolated].sort(), ['CLOSED', 'COLS', 'MAX_DISPLAY_ROWS', 'MAX_DISPLAY_TEXT', 'OPEN', 'id']);
  assert.equal(/\bEXECUTE\s+format\(|\bformat\(/i.test(s), false, 'no format() or dynamic EXECUTE');
});
