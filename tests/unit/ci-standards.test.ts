import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  checkCommitMessages,
  checkMigrations,
  checkMigrationsAppendOnly,
  checkNoOnly,
  checkPermissions,
  checkRequiredFiles,
  checkUnitIsolation,
  checkWorkflows,
  runAll,
} from '../../scripts/ci/standards.ts';

// The house-rules checker is itself tested on synthetic repositories (good and bad), and the REAL repository must pass it.
const repoRoot = join(import.meta.dirname, '..', '..');
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'agro-standards-'));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

test('the real repository passes every house rule', () => {
  assert.deepEqual(runAll(repoRoot), []);
});

test('migrations: naming, contiguity and LF line endings', () => {
  assert.deepEqual(checkMigrations(repo({ 'database/migrations/0001_a.sql': 'select 1;\n', 'database/migrations/0002_b_c.sql': 'select 2;\n' })), []);
  assert.match(checkMigrations(repo({ 'database/migrations/0001_a.sql': '', 'database/migrations/0003_c.sql': '' })).join(), /not contiguous/);
  assert.match(checkMigrations(repo({ 'database/migrations/1_a.sql': '' })).join(), /must be named NNNN_snake_case\.sql/);
  assert.match(checkMigrations(repo({ 'database/migrations/0001_a.sql': 'select 1;\r\n' })).join(), /LF line endings/);
  assert.match(checkMigrations(repo({})).join(), /missing/);
});

test('published migrations are append-only: only added files are accepted', () => {
  assert.deepEqual(checkMigrationsAppendOnly('A\tdatabase/migrations/0012_x.sql\n'), []);
  assert.deepEqual(checkMigrationsAppendOnly(''), []);
  assert.match(checkMigrationsAppendOnly('M\tdatabase/migrations/0003_x.sql').join(), /published migration changed \(M\)/);
  assert.match(checkMigrationsAppendOnly('D\tdatabase/migrations/0003_x.sql').join(), /changed \(D\)/);
  assert.match(
    checkMigrationsAppendOnly('R100\tdatabase/migrations/0003_x.sql\tdatabase/migrations/0003_y.sql').join(),
    /0003_x\.sql -> database\/migrations\/0003_y\.sql/,
  );
});

test('permissions: routes may only require catalogue codes; codes follow the naming rule; system roles grant catalogue codes only', () => {
  const sql = `INSERT INTO identity.permission (code, module, description) VALUES\n  ('identity.user.manage', 'identity', 'x'),\n  ('org.config.view', 'org', 'y');\n`;
  const ok = repo({
    'database/migrations/0001_a.sql': sql,
    'apps/api/src/x.controller.ts': `@RequirePermission('identity.user.manage')\n@RequirePermission('org.config.view')\n`,
  });
  assert.deepEqual(checkPermissions(ok), []);
  const unknown = repo({ 'database/migrations/0001_a.sql': sql, 'apps/api/src/x.controller.ts': `@RequirePermission('identity.nothing.here')` });
  assert.match(checkPermissions(unknown).join(), /unknown permission "identity\.nothing\.here"/);
  const badName = repo({
    'database/migrations/0001_a.sql': `INSERT INTO identity.permission (code, module, description) VALUES ('onlyone', 'identity', 'x');`,
  });
  assert.deepEqual(checkPermissions(badName), [], 'a code without a dot is not even parsed as a permission');
  const badRole = repo({
    'database/migrations/0001_a.sql': sql,
    'modules/identity/src/domain/identity.ts': `export const SYSTEM_ROLES = [\n  { key: 'a', name: 'A', permissions: ['identity.user.manage', 'org.ghost.view'] },\n];\n`,
  });
  assert.match(checkPermissions(badRole).join(), /system role grants "org\.ghost\.view"/);
});

test('tests: no .only, and unit tests do not touch real services', () => {
  assert.deepEqual(checkNoOnly(repo({ 'tests/unit/a.test.ts': `test('x', () => {});` })), []);
  assert.match(checkNoOnly(repo({ 'tests/unit/a.test.ts': `test${'.only'}('x', () => {});` })).join(), /contains \.only/);
  assert.match(checkNoOnly(repo({ 'apps/api/test/a.test.ts': `describe${'.only'}('x', () => {});` })).join(), /contains \.only/);
  assert.deepEqual(checkUnitIsolation(repo({ 'tests/unit/a.test.ts': `import { x } from '../../scripts/x.ts';` })), []);
  assert.match(
    checkUnitIsolation(repo({ 'tests/unit/a.test.ts': `import { create${'TestDb'} } from '../helpers/${'db'}.ts';` })).join(),
    /must not touch a real service/,
  );
  assert.match(checkUnitIsolation(repo({ 'tests/architecture/a.test.ts': `fetch('http://local${'host:4000'}/x')` })).join(), /localhost/);
  assert.match(checkUnitIsolation(repo({ 'tests/unit/a.test.ts': `import { Pool } from '${'p'}g';` })).join(), /pg/);
});

test('required files are reported one by one', () => {
  const missing = checkRequiredFiles(repo({ 'README.md': '' }));
  assert.ok(missing.includes('required file is missing: CONTRIBUTING.md'));
  assert.ok(missing.includes('required file is missing: .github/audit-ignore.json'));
  assert.deepEqual(checkRequiredFiles(repoRoot), []);
});

test('workflows: permissions, timeouts and pinned actions', () => {
  const good = `name: w\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - uses: actions/checkout@v4\n      - uses: ./local-action\n`;
  assert.deepEqual(checkWorkflows(repo({ '.github/workflows/w.yml': good })), []);
  assert.match(checkWorkflows(repo({ '.github/workflows/w.yml': good.replace('permissions:\n  contents: read\n', '') })).join(), /permissions/);
  assert.match(checkWorkflows(repo({ '.github/workflows/w.yml': good.replace('    timeout-minutes: 5\n', '') })).join(), /job "a" has no timeout-minutes/);
  assert.match(checkWorkflows(repo({ '.github/workflows/w.yml': good.replace('checkout@v4', 'checkout@main') })).join(), /must be pinned/);
  assert.deepEqual(checkWorkflows(repo({ '.github/workflows/w.yml': good.replace('checkout@v4', `checkout@${'a'.repeat(40)}`) })), []);
  assert.match(checkWorkflows(repo({ '.github/workflows/w.yml': 'jobs: [unclosed' })).join(), /not valid YAML/);
});

test('commit messages: AI attribution is rejected, grandfathered commits are skipped', () => {
  const clean = { sha: 'a'.repeat(40), message: 'feat(org): add branches\n\nBody text.' };
  assert.deepEqual(checkCommitMessages([clean]), []);
  for (const message of [
    'fix: x\n\nCo-Authored-By: Claude Sonnet <noreply@anthropic.com>',
    'fix: x\n\nco-authored-by: GitHub Copilot <c@example.com>',
    'fix: x\n\nGenerated with Claude Code',
    'fix: x 🤖',
  ]) {
    assert.match(checkCommitMessages([{ sha: 'b'.repeat(40), message }]).join(), /carries AI attribution/, message);
  }
  const old = { sha: 'c'.repeat(40), message: 'old\n\nCo-Authored-By: Claude <noreply@anthropic.com>' };
  assert.deepEqual(checkCommitMessages([old], new Set([old.sha])), []);
  assert.equal(checkCommitMessages([old, clean]).length, 1);
});
