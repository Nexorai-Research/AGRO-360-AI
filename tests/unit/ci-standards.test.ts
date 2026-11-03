import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  RULES,
  checkCommitMessages,
  checkMigrations,
  checkMigrationsAppendOnly,
  checkNoOnly,
  checkPermissions,
  checkPrText,
  checkRequiredFiles,
  checkRoleDrift,
  checkUnitIsolation,
  checkWorkflows,
  runAll,
  statementsStartingWith,
} from '../../scripts/ci/standards.ts';

// The house-rules checker is itself tested on synthetic repositories (good and bad), and the REAL repository must pass it.
// Strings that would trip the rules on this very file are assembled from parts (`${'x'}`) so the rules can stay strict for every other file.
const repoRoot = join(import.meta.dirname, '..', '..');
const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'agro-standards-'));
  dirs.push(root);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' };
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, env: gitEnv, encoding: 'utf8' }).trim();
const has = (list: string[], re: RegExp): boolean => list.some((p) => re.test(p));

test('the real repository passes every house rule', async () => {
  assert.deepEqual(await runAll(repoRoot), []);
});

test('every problem starts with a stable rule id', () => {
  const p = checkMigrations(repo({ 'database/migrations/1_a.sql': '' }));
  assert.match(p[0]!, new RegExp(`^\\[${RULES.migrations}\\] `));
  assert.equal(new Set(Object.values(RULES)).size, Object.keys(RULES).length, 'ids are unique');
});

test('migrations: naming, contiguity and LF line endings', () => {
  assert.deepEqual(checkMigrations(repo({ 'database/migrations/0001_a.sql': 'select 1;\n', 'database/migrations/0002_b_c.sql': 'select 2;\n' })), []);
  assert.match(checkMigrations(repo({ 'database/migrations/0001_a.sql': '', 'database/migrations/0003_c.sql': '' })).join(), /not contiguous/);
  assert.match(checkMigrations(repo({ 'database/migrations/1_a.sql': '' })).join(), /must be named NNNN_snake_case\.sql/);
  assert.match(checkMigrations(repo({ 'database/migrations/0001_a.sql': 'select 1;\r\n' })).join(), /LF line endings/);
  assert.match(checkMigrations(repo({})).join(), /missing/);
});

test('migrations: line endings are judged by what git STORES, not by a Windows working copy', () => {
  const root = repo({ 'database/migrations/0001_stored_lf.sql': 'select 1;\n', 'database/migrations/0002_stored_crlf.sql': 'select 2;\r\n' });
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const bad = checkMigrations(root);
  assert.equal(bad.length, 1);
  assert.match(bad[0]!, /0002_stored_crlf\.sql/);
  // the working copy of an LF-stored file turns into CRLF (what a Windows checkout can do): git still stores LF, so it is fine
  writeFileSync(join(root, 'database/migrations/0001_stored_lf.sql'), 'select 1;\r\n');
  assert.ok(!has(checkMigrations(root), /0001_stored_lf/));
});

test('published migrations are append-only: only added files are accepted', () => {
  assert.deepEqual(checkMigrationsAppendOnly('A\tdatabase/migrations/0012_x.sql\n'), []);
  assert.deepEqual(checkMigrationsAppendOnly(''), []);
  assert.match(checkMigrationsAppendOnly('M\tdatabase/migrations/0003_x.sql').join(), /published migration changed \(M\)/);
  assert.match(checkMigrationsAppendOnly('D\tdatabase/migrations/0003_x.sql').join(), /changed \(D\)/);
  assert.match(checkMigrationsAppendOnly('C100\tdatabase/migrations/0003_x.sql\tdatabase/migrations/0004_y.sql').join(), /changed \(C100\)/);
  assert.match(
    checkMigrationsAppendOnly('R100\tdatabase/migrations/0003_x.sql\tdatabase/migrations/0003_y.sql').join(),
    /0003_x\.sql -> database\/migrations\/0003_y\.sql/,
  );
});

test('SQL statements are split at semicolons outside quotes', () => {
  const sql = `INSERT INTO identity.permission (code, module, description) VALUES ('a.b.c', 'a', 'one; two'), ('a.b.d', 'a', 'it''s; fine');\nSELECT 1;`;
  const [first, ...rest] = statementsStartingWith(sql, /INSERT INTO identity\.permission/);
  assert.equal(rest.length, 0);
  assert.ok(first!.includes("'it''s; fine'") && !first!.includes('SELECT 1'));
});

const CATALOGUE = `INSERT INTO identity.permission (code, module, description) VALUES\n  ('identity.user.manage', 'identity', 'users; roles'),\n  ('org.config.view', 'org', 'y');\nINSERT INTO identity.role_limit_key VALUES ('line_discount_pct', 'x', 'y');\n`;
const DAG = JSON.stringify({ directories: { platform: 'M01', identity: 'M02', org: 'M03', procurement: 'M06' } });

test('permissions: routes may only require catalogue codes; other tuples in the same file are ignored', () => {
  const ok = repo({
    'database/migrations/0001_a.sql': CATALOGUE,
    'apps/api/src/x.controller.ts': `@RequirePermission('identity.user.manage')\n@RequirePermission('org.config.view')\n`,
  });
  assert.deepEqual(checkPermissions(ok), []);
  const unknown = repo({ 'database/migrations/0001_a.sql': CATALOGUE, 'apps/api/src/x.controller.ts': `@RequirePermission('identity.nothing.here')` });
  assert.match(checkPermissions(unknown).join(), /unknown permission "identity\.nothing\.here"/);
});

test('permissions: malformed catalogue entries are reported loudly, not ignored', () => {
  const bad = (code: string, module = 'org') =>
    repo({ 'database/migrations/0001_a.sql': `INSERT INTO identity.permission (code, module, description) VALUES ('${code}', '${module}', 'x');` });
  assert.match(checkPermissions(bad('Org.Bad.Code')).join(), /does not follow <domain>\.<resource>\.<verb>/);
  assert.match(checkPermissions(bad('onlyone')).join(), /does not follow/);
  assert.match(checkPermissions(bad('a.b.c.d.e')).join(), /does not follow/);
  assert.match(checkPermissions(bad('org.thing.view', 'identity')).join(), /registered under module "identity"/);
});

test('permissions: a literal is required, domains come from the module DAG, system roles must use catalogue codes', () => {
  const nonLiteral = repo({ 'database/migrations/0001_a.sql': CATALOGUE, 'apps/api/src/x.controller.ts': `@RequirePermission(PERMS.USER_MANAGE)` });
  assert.match(checkPermissions(nonLiteral).join(), /single-quoted string literal/);
  const fromDag = repo({
    'docs/architecture/module-dag.json': DAG,
    'packages/authz/src/index.ts': `export const R = { buyer: ['procurement.po.create'] };`,
    'apps/api/src/x.controller.ts': `@RequirePermission('procurement.po.create')`,
  });
  assert.deepEqual(checkPermissions(fromDag), [], 'a module listed in the DAG may keep its permission in the platform role map');
  const notInDag = repo({ 'docs/architecture/module-dag.json': DAG, 'apps/api/src/x.controller.ts': `@RequirePermission('billing.invoice.view')` });
  assert.match(checkPermissions(notInDag).join(), /unknown permission "billing\.invoice\.view"/);
  const badRole = repo({
    'database/migrations/0001_a.sql': CATALOGUE,
    'modules/identity/src/domain/identity.ts': `export const SYSTEM_ROLES = [\n  { key: 'a', name: 'A', permissions: ['identity.user.manage', 'org.ghost.view'] },\n];\n`,
  });
  assert.match(checkPermissions(badRole).join(), /system role grants "org\.ghost\.view"/);
});

test('permissions: a non-module domain is accepted only when the DAG file lists it as an alias of the owning module', () => {
  const sql = (code: string, module: string) => `INSERT INTO identity.permission (code, module, description) VALUES ('${code}', '${module}', 'x');`;
  const dag = (aliases: unknown) => JSON.stringify({ directories: { catalogue: 'M04', org: 'M03' }, permissionDomainAliases: aliases });
  const withAlias = repo({
    'docs/architecture/module-dag.json': dag({ product: ['catalogue'] }),
    'database/migrations/0001_a.sql': sql('product.view', 'catalogue'),
    'apps/api/src/x.controller.ts': `@RequirePermission('product.view')`,
  });
  assert.deepEqual(checkPermissions(withAlias), []);
  const wrongOwner = repo({
    'docs/architecture/module-dag.json': dag({ product: ['catalogue'] }),
    'database/migrations/0001_a.sql': sql('product.view', 'org'),
  });
  assert.match(checkPermissions(wrongOwner).join(), /registered under module "org"/);
  const noAlias = repo({ 'docs/architecture/module-dag.json': dag({}), 'database/migrations/0001_a.sql': sql('product.view', 'catalogue') });
  assert.match(checkPermissions(noAlias).join(), /registered under module "catalogue"/);
});

test('role drift: SYSTEM_ROLES and the token-role fallback must grant the same tenant permissions', async () => {
  const mk = (fallback: string, roles: string) =>
    repo({
      'packages/authz/src/index.ts': `export const ROLE_PERMISSIONS = ${fallback};`,
      'modules/identity/src/domain/identity.ts': `export const SYSTEM_ROLES = ${roles};`,
    });
  const roles = `[{ key: 'cashier', permissions: ['identity.session.view', 'org.config.view'] }]`;
  assert.deepEqual(
    await checkRoleDrift(mk(`{ cashier: ['org.config.view', 'identity.session.view', 'platform.diagnostics.use'], platform_admin: ['platform.x.y'] }`, roles)),
    [],
    'order and platform.* do not matter',
  );
  assert.match((await checkRoleDrift(mk(`{ cashier: ['identity.session.view'] }`, roles))).join(), /missing in ROLE_PERMISSIONS: org\.config\.view/);
  assert.match(
    (await checkRoleDrift(mk(`{ cashier: ['identity.session.view', 'org.config.view', 'org.tax.manage'] }`, roles))).join(),
    /extra: org\.tax\.manage/,
  );
  assert.match((await checkRoleDrift(mk(`{}`, roles))).join(), /has no entry in ROLE_PERMISSIONS/);
  assert.match(
    (await checkRoleDrift(mk(`{ cashier: ['identity.session.view', 'org.config.view'], ghost: ['a.b.c'] }`, roles))).join(),
    /role "ghost" which is not a system role/,
  );
  assert.deepEqual(await checkRoleDrift(repo({})), []);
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
  assert.ok(missing.some((p) => p.endsWith('required file is missing: CONTRIBUTING.md')));
  assert.ok(missing.some((p) => p.endsWith('required file is missing: .github/audit-ignore.json')));
  assert.deepEqual(checkRequiredFiles(repoRoot), []);
});

const SHA = 'a'.repeat(40);
const wf = (over: { top?: string; job?: string; step?: string } = {}): string =>
  `name: w\n${over.top ?? 'permissions:\n  contents: read\n'}on:\n  pull_request:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n${over.job ?? ''}    steps:\n      - uses: actions/checkout@${SHA}\n      - uses: ./local-action\n${over.step ?? ''}`;
const check = (text: string): string[] => checkWorkflows(repo({ '.github/workflows/w.yml': text }));

test('workflows: permissions, timeouts, immutable pins, no write-all, no pull_request_target', () => {
  assert.deepEqual(check(wf()), []);
  assert.match(check(wf({ top: '' })).join(), /permissions/);
  assert.match(check(wf({ top: 'permissions: write-all\n' })).join(), /must not be write-all/);
  assert.match(check(wf({ job: '    permissions: write-all\n' })).join(), /job "a" must not use permissions: write-all/);
  assert.match(check(wf().replace('    timeout-minutes: 5\n', '')).join(), /job "a" has no timeout-minutes/);
  assert.match(check(wf().replace(`@${SHA}`, '@v4')).join(), /must be pinned to a full commit sha/);
  assert.match(check(wf().replace(`@${SHA}`, '@main')).join(), /must be pinned/);
  assert.match(check(wf().replace('pull_request:', 'pull_request_target:')).join(), /pull_request_target/);
  assert.match(check('jobs: [unclosed').join(), /not valid YAML/);
});

test('workflows: container images need a digest and untrusted GitHub context may not be pasted into a script', () => {
  const run = (cmd: string): string => wf({ step: `      - run: ${JSON.stringify(cmd)}\n` });
  assert.deepEqual(check(run('docker run ghcr.io/x/y:v1@sha256:' + 'b'.repeat(64) + ' detect')), []);
  assert.match(check(run('docker run ghcr.io/x/y:v1 detect')).join(), /without an @sha256 digest/);
  assert.match(check(run('docker run ghcr.io/x/y detect')).join(), /without an @sha256 digest/);
  assert.match(check(run('echo ${{ github.event.pull_request.title }}')).join(), /pastes .* into a shell script/);
  assert.match(check(run('git diff origin/${{ github.base_ref }}')).join(), /base_ref/);
  assert.match(check(run('echo ${{ github.head_ref }}')).join(), /head_ref/);
  assert.deepEqual(check(run('echo "$BASE_REF" ${{ github.sha }} ${{ matrix.shard }}')), [], 'safe context values are fine');
});

test('commit messages and PR text: AI attribution is rejected, grandfathered commits are skipped', () => {
  const clean = { sha: 'a'.repeat(40), message: 'feat(org): add branches\n\nBody text.' };
  assert.deepEqual(checkCommitMessages([clean]), []);
  for (const message of [
    'fix: x\n\nCo-Authored-By: Claude Sonnet <noreply@anthropic.com>',
    'fix: x\n\nco-authored-by: GitHub Copilot <c@example.com>',
    'fix: x\n\nGenerated with Claude Code',
    'fix: x 🤖',
  ]) {
    assert.match(checkCommitMessages([{ sha: 'b'.repeat(40), message }]).join(), /\[STD-008\] commit bbbbbbbb carries AI attribution/, message);
    assert.match(checkPrText('Title', message).join(), /\[STD-009\]/, message);
  }
  assert.deepEqual(checkPrText('Add CI', 'Adds the pipeline.'), []);
  const old = { sha: 'c'.repeat(40), message: 'old\n\nCo-Authored-By: Claude <noreply@anthropic.com>' };
  assert.deepEqual(checkCommitMessages([old], new Set([old.sha])), []);
  assert.equal(checkCommitMessages([old, clean]).length, 1);
});

test('commit range: commits up to enforceAfter and the listed ones are skipped; a broken config is reported', async () => {
  const cfg = (c: object | string): string => (typeof c === 'string' ? c : JSON.stringify(c));
  const root = repo({ 'a.txt': '1' });
  git(root, 'init', '-q');
  const commit = (msg: string, file: string): string => {
    writeFileSync(join(root, file), msg);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', msg);
    return git(root, 'rev-parse', 'HEAD');
  };
  const old = commit('old work\n\nCo-Authored-By: Claude <noreply@anthropic.com>', 'a.txt');
  const bad = commit('new work\n\nGenerated with Claude Code', 'b.txt');
  commit('clean work', 'c.txt');
  const run = async (c: object | string) => {
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'ci-standards.json'), cfg(c));
    return (await runAll(root, { commits: 'HEAD' })).filter((p) => /STD-008|STD-011/.test(p)); // "HEAD" = all three commits
  };
  // enforceAfter = the old commit: only the bad commit AFTER it is reported
  const p1 = await run({ noAiAttribution: { enforceAfter: old } });
  assert.equal(p1.length, 1);
  assert.ok(p1[0]!.includes(bad.slice(0, 8)));
  // the explicit list also exempts a commit
  assert.equal((await run({ noAiAttribution: { enforceAfter: old, grandfathered: [bad] } })).length, 0);
  // an unknown enforceAfter is a configuration error (otherwise the whole history would be judged silently)
  assert.match((await run({ noAiAttribution: { enforceAfter: 'f'.repeat(40) } })).join(), /\[STD-011\] .* is not a commit/);
  assert.match((await run('{ not json')).join(), /\[STD-011\] docs\/ci-standards\.json is not valid JSON/);
});
