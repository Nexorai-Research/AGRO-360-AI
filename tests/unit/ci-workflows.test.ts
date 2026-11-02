import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';

// The shape of the two workflows is part of the contract (docs/ci.md): the gate must depend on every job, runs must be cancellable, toolchains pinned, installs frozen.
// This reads the real files; it needs no network and no services.
interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  if?: string;
}
interface Job {
  name?: string;
  needs?: string[];
  if?: string;
  services?: Record<string, unknown>;
  strategy?: { matrix?: Record<string, unknown[]> };
  steps?: Step[];
  env?: Record<string, string>;
}
interface Workflow {
  on: Record<string, { types?: string[]; branches?: string[] }>;
  permissions: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, Job>;
}
const wf = (name: string): Workflow => load(readFileSync(join(import.meta.dirname, '..', '..', '.github', 'workflows', name), 'utf8')) as Workflow;
const ci = wf('ci.yml');
const post = wf('post-merge-tests.yml');
const allSteps = (w: Workflow): Step[] => Object.values(w.jobs).flatMap((j) => j.steps ?? []);

test('pull-request workflow: triggers on PRs, cancels superseded and closed runs, read-only token', () => {
  assert.ok(ci.on.pull_request);
  assert.ok(ci.on.pull_request!.types!.includes('closed'), 'closing a PR must cancel its checks');
  assert.equal(ci.concurrency!['cancel-in-progress'], true);
  assert.match(ci.concurrency!.group, /pull_request\.number/);
  assert.deepEqual(ci.permissions, { contents: 'read' });
  for (const [id, j] of Object.entries(ci.jobs)) assert.match(j.if ?? '', /closed/, `job ${id} must be skipped for the closed event`);
});

test('pull-request workflow: the expected jobs exist and the single gate depends on all of them', () => {
  const jobs = Object.keys(ci.jobs);
  for (const j of ['lint-format', 'standards', 'security', 'typecheck-unit', 'ai-service', 'migrations', 'gate']) assert.ok(jobs.includes(j), j);
  assert.deepEqual([...ci.jobs.gate!.needs!].sort(), jobs.filter((j) => j !== 'gate').sort());
  assert.equal(ci.jobs.gate!.name, 'Gate: unit tests');
  assert.match(ci.jobs.gate!.if ?? '', /always\(\)/, 'the gate must run even when a dependency failed');
  const gateStep = ci.jobs.gate!.steps!.find((s) => s.if)!;
  for (const r of ['failure', 'cancelled', 'skipped']) assert.match(gateStep.if!, new RegExp(r));
});

test('pull-request workflow: lint allows zero warnings; format is checked, never written; installs are frozen; no job writes to the repository', () => {
  const lint = ci.jobs['lint-format']!.steps!.map((s) => s.run ?? '').join('\n');
  assert.match(lint, /eslint \. --max-warnings 0/);
  assert.match(lint, /format:check/);
  assert.doesNotMatch(JSON.stringify(ci), /prettier --write|eslint[^"]*--fix|npm install\b/);
  for (const s of allSteps(ci).filter((s) => /npm (ci|install)/.test(s.run ?? ''))) assert.match(s.run!, /npm ci/);
});

test('pull-request workflow: unit tests run without service containers; only the migrations job has PostgreSQL', () => {
  assert.equal(ci.jobs['typecheck-unit']!.services, undefined);
  assert.equal(ci.jobs['lint-format']!.services, undefined);
  assert.ok(ci.jobs.migrations!.services!.postgres);
  const unit = ci.jobs['typecheck-unit']!.steps!.map((s) => s.run ?? '').join('\n');
  assert.match(unit, /npm run typecheck/);
  assert.match(unit, /npm run test:unit/);
});

test('security job: full-history secret scan and an audit that is not softened', () => {
  const sec = ci.jobs.security!;
  assert.equal(sec.steps![0]!.with!['fetch-depth'], 0);
  const text = sec.steps!.map((s) => s.run ?? '').join('\n');
  assert.match(text, /gitleaks[\s\S]*detect/);
  assert.match(text, /scripts\/ci\/audit\.ts/);
  assert.doesNotMatch(JSON.stringify(ci), /audit-level|continue-on-error/);
});

test('toolchains come from version files and dependency caches are lockfile-keyed', () => {
  for (const w of [ci, post]) {
    for (const s of allSteps(w).filter((x) => x.uses?.startsWith('actions/setup-node'))) {
      assert.equal(s.with!['node-version-file'], '.nvmrc');
      assert.equal(s.with!.cache, 'npm');
    }
  }
  for (const s of [...allSteps(ci), ...allSteps(post)].filter((x) => x.uses?.startsWith('actions/setup-python'))) assert.equal(s.with!.cache, 'pip');
});

test('post-merge workflow: runs on pushes to main; integration is sharded 3 ways on a template database; e2e and the gate are present', () => {
  assert.deepEqual(post.on.push!.branches, ['main']);
  const integ = post.jobs.integration!;
  assert.deepEqual(integ.strategy!.matrix!.shard, [1, 2, 3]);
  assert.ok(integ.services!.postgres);
  assert.equal(integ.env!.PG_TEMPLATE_DB, 'agro_ci_template');
  const text = integ.steps!.map((s) => s.run ?? '').join('\n');
  assert.match(text, /template-db\.ts/);
  assert.match(text, /run-suite\.ts integration --shard \$\{\{ matrix\.shard \}\}\/3/);
  assert.match(text, /junit/);
  assert.ok(post.jobs['e2e-live']);
  assert.match(post.jobs['e2e-live']!.steps!.map((s) => s.run ?? '').join('\n'), /e2e\/run\.mjs/);
  assert.deepEqual([...post.jobs['gate-e2e']!.needs!].sort(), ['e2e-live', 'integration', 'unit-results']);
  assert.deepEqual(post.jobs.notify!.needs, ['gate-e2e']);
});

test('post-merge workflow: test results and failure logs are uploaded as artifacts', () => {
  const uploads = allSteps(post).filter((s) => s.uses?.startsWith('actions/upload-artifact'));
  assert.ok(uploads.length >= 3);
  assert.ok(
    uploads.some((u) => u.if === 'always()'),
    'JUnit XML must be uploaded even when tests fail',
  );
  assert.ok(uploads.some((u) => u.if === 'failure()' && JSON.stringify(u.with).includes('api.log')));
});
