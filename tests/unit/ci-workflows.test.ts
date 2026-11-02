import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';

// The shape of the workflows is part of the contract (docs/ci.md): the gate must depend on every job, runs must be cancellable, toolchains pinned, installs frozen, GitHub
// context kept out of scripts. These tests read the real files; they need no network and no services. (Generic hygiene - pins, digests, timeouts, injection - is
// enforced for every workflow by scripts/ci/standards.ts and tested in ci-standards.test.ts; here only what is specific to THIS pipeline.)
interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  if?: string;
  name?: string;
}
interface Job {
  name?: string;
  needs?: string[];
  if?: string;
  env?: Record<string, string>;
  services?: Record<string, unknown>;
  strategy?: { matrix?: Record<string, unknown[]> };
  steps?: Step[];
}
interface Workflow {
  on: Record<string, { types?: string[]; branches?: string[] } | null | undefined>;
  permissions: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, Job>;
}
const root = join(import.meta.dirname, '..', '..');
const wf = (name: string): Workflow => load(readFileSync(join(root, '.github', 'workflows', name), 'utf8')) as Workflow;
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
const ci = wf('ci.yml');
const post = wf('post-merge-tests.yml');
const weekly = wf('security-scheduled.yml');
const steps = (j: Job): Step[] => j.steps ?? [];
const allSteps = (w: Workflow): Step[] => Object.values(w.jobs).flatMap(steps);
const runs = (j: Job): string =>
  steps(j)
    .map((s) => s.run ?? '')
    .join('\n');

test('pull-request workflow: cancels superseded and closed runs, re-checks edited descriptions, read-only token', () => {
  const types = ci.on.pull_request!.types!;
  for (const t of ['opened', 'synchronize', 'reopened', 'edited', 'closed']) assert.ok(types.includes(t), t);
  assert.equal(ci.concurrency!['cancel-in-progress'], true);
  assert.match(ci.concurrency!.group, /pull_request\.number/);
  assert.deepEqual(ci.permissions, { contents: 'read' });
  for (const [id, j] of Object.entries(ci.jobs)) assert.match(j.if ?? '', /closed/, `job ${id} must be skipped for the closed event`);
});

test('pull-request workflow: the single gate depends on every other job and fails on failed, cancelled and skipped', () => {
  const jobs = Object.keys(ci.jobs);
  for (const j of ['lint-format', 'standards', 'security', 'typecheck-unit', 'ai-service', 'migrations', 'gate']) assert.ok(jobs.includes(j), j);
  assert.deepEqual([...ci.jobs.gate!.needs!].sort(), jobs.filter((j) => j !== 'gate').sort());
  assert.equal(ci.jobs.gate!.name, 'Gate: unit tests');
  assert.match(ci.jobs.gate!.if ?? '', /always\(\)/, 'the gate must run even when a dependency failed');
  const gateStep = steps(ci.jobs.gate!).find((s) => s.if)!;
  for (const r of ['failure', 'cancelled', 'skipped']) assert.match(gateStep.if!, new RegExp(r));
});

test('lint has zero tolerance for warnings and runs through the npm script; format is only checked; installs are frozen', () => {
  assert.match(pkg.scripts.lint!, /--max-warnings 0/, 'the lint script itself carries --max-warnings 0, so local runs and CI cannot disagree');
  const lint = steps(ci.jobs['lint-format']!).map((s) => s.run ?? '');
  assert.ok(lint.includes('npm run lint'));
  assert.ok(lint.includes('npm run format:check'));
  assert.doesNotMatch(JSON.stringify(ci), /prettier --write|--fix|npm install\b/);
  for (const s of allSteps(ci).concat(allSteps(post))) if (/npm (ci|install)/.test(s.run ?? '')) assert.match(s.run!, /^npm ci\b/);
});

test('unit tests run without service containers; only the migrations job has PostgreSQL', () => {
  assert.equal(ci.jobs['typecheck-unit']!.services, undefined);
  assert.equal(ci.jobs['lint-format']!.services, undefined);
  assert.ok(ci.jobs.migrations!.services!.postgres);
  assert.match(runs(ci.jobs['typecheck-unit']!), /npm run typecheck[\s\S]*npm run test:unit/);
});

test('GitHub context never reaches a shell script; the standards job gets it through the environment', () => {
  for (const w of [ci, post, weekly])
    for (const j of Object.values(w.jobs)) for (const s of steps(j)) assert.doesNotMatch(s.run ?? '', /\$\{\{\s*github\.(base_ref|head_ref|event\.)/, s.run);
  const std = ci.jobs.standards!;
  assert.equal(std.env!.BASE_REF, '${{ github.base_ref }}');
  assert.match(std.env!.PR_TITLE!, /pull_request\.title/);
  assert.match(std.env!.PR_BODY!, /pull_request\.body/);
  assert.match(runs(std), /standards\.ts --base "origin\/\$BASE_REF" --commits "origin\/\$BASE_REF\.\.HEAD" --pr-text/);
  assert.match(runs(std), /npm run docs:check/);
});

test('security: gitleaks (pinned image) scans the PR commits, the audit still runs when the scan fails, neither is softened', () => {
  const sec = ci.jobs.security!;
  assert.equal(steps(sec)[0]!.with!['fetch-depth'], 0);
  const scan = steps(sec).find((s) => /gitleaks/.test(s.run ?? ''))!;
  assert.match(scan.run!, /gitleaks:v[\d.]+@sha256:[0-9a-f]{64}/);
  assert.match(scan.run!, /--log-opts="origin\/\$\{BASE_REF\}\.\.HEAD"/);
  const audit = steps(sec).find((s) => /audit\.ts/.test(s.run ?? ''))!;
  assert.match(audit.if ?? '', /!cancelled\(\)/);
  assert.doesNotMatch(JSON.stringify([ci, weekly]), /audit-level|continue-on-error/);
});

test('a weekly run scans the whole history and re-audits the dependencies', () => {
  assert.ok(weekly.on.schedule, 'has a schedule');
  assert.match(JSON.stringify(weekly.on.schedule), /\d+ \d+ \* \* \d/);
  const text = runs(weekly.jobs.sweep!);
  assert.match(text, /--log-opts="--all"/);
  assert.match(text, /audit\.ts/);
  assert.deepEqual(weekly.permissions, { contents: 'read' });
});

test('toolchains come from version files; the Python tools are installed against the pinned constraints; Dependabot keeps pins current', () => {
  for (const w of [ci, post, weekly])
    for (const s of allSteps(w).filter((x) => x.uses?.startsWith('actions/setup-node'))) {
      assert.equal(s.with!['node-version-file'], '.nvmrc');
      assert.ok(s.with!.cache === 'npm' || s.with!.cache === undefined);
    }
  for (const s of [...allSteps(ci), ...allSteps(post)].filter((x) => x.uses?.startsWith('actions/setup-python'))) assert.equal(s.with!.cache, 'pip');
  for (const s of [...allSteps(ci), ...allSteps(post)].filter((x) => /pip install/.test(x.run ?? '')))
    assert.match(s.run!, /-c services\/ai\/constraints\.txt/);
  assert.ok(existsSync(join(root, 'services', 'ai', 'constraints.txt')));
  const dependabot = load(readFileSync(join(root, '.github', 'dependabot.yml'), 'utf8')) as { updates: { 'package-ecosystem': string }[] };
  assert.ok(dependabot.updates.some((u) => u['package-ecosystem'] === 'github-actions'));
});

test('post-merge workflow: every merge is tested; integration is sharded 3 ways on a template database; options travel in NODE_OPTIONS', () => {
  assert.deepEqual(post.on.push!.branches, ['main']);
  assert.match(post.concurrency!.group, /github\.sha/, 'a group per commit, otherwise a quick second merge replaces the pending run of the first');
  const integ = post.jobs.integration!;
  assert.deepEqual(integ.strategy!.matrix!.shard, [1, 2, 3]);
  assert.ok(integ.services!.postgres);
  assert.equal(integ.env!.PG_TEMPLATE_DB, 'agro_ci_template');
  assert.match(runs(integ), /template-db\.ts/);
  const tests = steps(integ).find((s) => s.run === 'npm run test:integration')!;
  assert.match(tests.env!.NODE_OPTIONS!, /--test-shard=\$\{\{ matrix\.shard \}\}\/3/);
  assert.match(tests.env!.NODE_OPTIONS!, /--test-reporter=junit/);
  const summary = steps(integ).find((s) => /junit-summary/.test(s.run ?? ''))!;
  assert.equal(summary.if, 'always()');
  assert.match(summary.run!, /--max-skipped 1/, 'the one known skip (PgBouncer) is the whole allowance');
});

test('post-merge workflow: the live end-to-end job waits for the worker and keeps logs on failure or cancellation; the gate needs everything', () => {
  const e2e = post.jobs['e2e-live']!;
  assert.match(runs(e2e), /outbox relay started/);
  assert.match(runs(e2e), /e2e\/run\.mjs/);
  const logs = steps(e2e).find((s) => s.uses?.startsWith('actions/upload-artifact'))!;
  assert.equal(logs.if, 'failure() || cancelled()');
  assert.deepEqual([...post.jobs['gate-e2e']!.needs!].sort(), ['e2e-live', 'integration', 'unit-ai', 'unit-node']);
  assert.deepEqual(post.jobs.notify!.needs, ['gate-e2e']);
  assert.match(runs(post.jobs.notify!), /actions\/runs\/\$\{GITHUB_RUN_ID\}/, 'the Slack message links to the run');
});

test('post-merge workflow: reports are published as a run summary and kept as artifacts for a limited time', () => {
  const uploads = allSteps(post).filter((s) => s.uses?.startsWith('actions/upload-artifact'));
  assert.ok(uploads.length >= 4);
  for (const u of uploads) assert.ok(typeof u.with!['retention-days'] === 'number', 'artifacts expire');
  assert.ok(
    uploads.some((u) => u.if === 'always()'),
    'JUnit XML must be uploaded even when tests fail',
  );
  assert.ok(Object.values(post.jobs).filter((j) => /junit-summary/.test(runs(j))).length >= 3, 'integration, unit and AI results each write a summary');
});
