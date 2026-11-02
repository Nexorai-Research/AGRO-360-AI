// House-rules check for CI (job "standards"). Cheap, deterministic, no network, no database. Each check returns a list of problems (empty = pass) so it can be
// unit-tested on synthetic repositories. Usage: node scripts/ci/standards.ts [--base <git-ref>] [--commits <git-range>]
//   --base     compare database/migrations with this ref and fail if an already-published migration was edited, renamed or deleted
//   --commits  check commit messages in this range for AI attribution (only commits after "noAiAttribution.enforceAfter" in docs/ci-standards.json)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { load } from 'js-yaml';

type Problems = string[];
const read = (p: string): string => readFileSync(p, 'utf8');
const rel = (root: string, p: string): string => relative(root, p).split(sep).join('/');

function walk(dir: string, accept: (p: string) => boolean, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e === '.git' || e === 'dist' || e === '.venv') continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, accept, out);
    else if (accept(p)) out.push(p);
  }
  return out;
}

/** True when git stores the file with CR characters. null when git cannot tell (not a repository, untracked file). */
function storedWithCr(root: string, file: string): boolean | null {
  const r = spawnSync('git', ['ls-files', '--eol', '--', file], { cwd: root, encoding: 'utf8' });
  const line = r.status === 0 ? r.stdout.trim() : '';
  return line ? /\bi\/(crlf|mixed)\b/.test(line) : null;
}

/** Migrations: NNNN_snake_case.sql, contiguous from 0001, no duplicates, LF line endings only (checksums are computed over the bytes). */
export function checkMigrations(root: string): Problems {
  const dir = join(root, 'database', 'migrations');
  const out: Problems = [];
  if (!existsSync(dir)) return ['database/migrations is missing'];
  const files = readdirSync(dir)
    .filter((f) => !f.startsWith('.'))
    .sort();
  files.forEach((f, i) => {
    const m = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(f);
    if (!m) return void out.push(`migration "${f}" must be named NNNN_snake_case.sql`);
    if (Number(m[1]) !== i + 1) out.push(`migration numbering is not contiguous: expected ${String(i + 1).padStart(4, '0')} but found ${f}`);
    if (storedWithCr(root, `database/migrations/${f}`) ?? read(join(dir, f)).includes('\r'))
      out.push(`migration "${f}" contains CR characters; migrations must use LF line endings (checksums depend on the bytes)`);
  });
  return out;
}

/** An already-published migration must never change. `changes` is the output of `git diff --name-status <base>...HEAD -- database/migrations`. */
export function checkMigrationsAppendOnly(changes: string): Problems {
  const out: Problems = [];
  for (const line of changes.split('\n').filter(Boolean)) {
    const [status, ...files] = line.split('\t');
    if (status && !status.startsWith('A')) out.push(`published migration changed (${status}): ${files.join(' -> ')}; add a new migration instead`);
  }
  return out;
}

/** Permission codes follow <domain>.<resource>.<verb>; every code a route requires, and every code a system role holds, must exist in the catalogue. */
export function checkPermissions(root: string): Problems {
  const out: Problems = [];
  const catalogue = new Set<string>();
  const migDir = join(root, 'database', 'migrations');
  if (existsSync(migDir)) {
    for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql'))) {
      const sql = read(join(migDir, f));
      if (!/INSERT INTO identity\.permission/.test(sql)) continue;
      // tuples ('code', 'module', 'description'): descriptions may contain ';', so the whole file is scanned, not one statement
      for (const m of sql.matchAll(/\(\s*'([a-z_]+(?:\.[a-z_]+)+)'\s*,\s*'([a-z_]+)'\s*,\s*'/g)) if (m[1]!.split('.')[0] === m[2]) catalogue.add(m[1]!);
    }
  }
  const authz = join(root, 'packages', 'authz', 'src', 'index.ts');
  const staticCodes = new Set<string>();
  if (existsSync(authz))
    for (const m of read(authz).matchAll(/'((?:platform|identity|org|catalogue|inventory|sales|finance)\.[a-z_]+(?:\.[a-z_]+)*)'/g)) staticCodes.add(m[1]!);
  const known = new Set([...catalogue, ...staticCodes]);

  for (const code of known) if (!/^[a-z]+(\.[a-z_]+){1,3}$/.test(code)) out.push(`permission "${code}" does not follow <domain>.<resource>.<verb>`);

  for (const f of walk(join(root, 'apps', 'api', 'src'), (p) => p.endsWith('.ts')))
    for (const m of read(f).matchAll(/@RequirePermission\(\s*'([^']+)'\s*\)/g))
      if (!known.has(m[1]!))
        out.push(`${rel(root, f)}: route requires unknown permission "${m[1]}" (add it to a migration catalogue or the platform role map)`);

  const roles = join(root, 'modules', 'identity', 'src', 'domain', 'identity.ts');
  if (existsSync(roles)) {
    const block = /export const SYSTEM_ROLES[^]*?\n\];/m.exec(read(roles))?.[0] ?? '';
    for (const m of block.matchAll(/'([a-z_]+\.[a-z_]+\.[a-z_]+)'/g))
      if (!catalogue.has(m[1]!)) out.push(`system role grants "${m[1]}" which is not in the permission catalogue`);
  }
  return out;
}

/** Unit tests (tests/unit, tests/architecture) must never touch a real service: no database helper, pg/ioredis/bullmq, or Keycloak/API URLs. Anything that does belongs to the integration suite. */
export function checkUnitIsolation(root: string): Problems {
  const out: Problems = [];
  const banned = /helpers\/db\.ts|from '#db'|from 'pg'|from 'ioredis'|from 'bullmq'|PG_ADMIN_URL|localhost:\d{4}|createTestDb|seedWorld/;
  for (const f of [...walk(join(root, 'tests', 'unit'), (p) => p.endsWith('.ts')), ...walk(join(root, 'tests', 'architecture'), (p) => p.endsWith('.ts'))]) {
    const m = banned.exec(read(f));
    if (m) out.push(`${rel(root, f)}: unit tests must not touch a real service (found "${m[0]}"); move it to tests/integration`);
  }
  return out;
}

/** `.only` left in a test silently skips the rest of the suite. */
export function checkNoOnly(root: string): Problems {
  const out: Problems = [];
  const files = [...walk(join(root, 'tests'), (p) => p.endsWith('.ts')), ...walk(join(root, 'apps'), (p) => /[\\/]test[\\/].*\.ts$/.test(p))];
  for (const f of files)
    if (/\b(?:test|it|describe|suite)\.only\s*\(|\{\s*only\s*:\s*true/.test(read(f))) out.push(`${rel(root, f)}: contains .only (would skip the other tests)`);
  return out;
}

const REQUIRED = [
  'README.md',
  'CONTRIBUTING.md',
  'docs/ci.md',
  'docs/architecture/module-dag.json',
  'docs/architecture/conformance-register.md',
  '.nvmrc',
  '.gitattributes',
  'package-lock.json',
  '.github/workflows/ci.yml',
  '.github/workflows/post-merge-tests.yml',
  '.github/audit-ignore.json',
];
export function checkRequiredFiles(root: string): Problems {
  return REQUIRED.filter((f) => !existsSync(join(root, f))).map((f) => `required file is missing: ${f}`);
}

/** Workflows: least-privilege token, actions pinned to a version tag/sha (never a branch), every job has a timeout. */
export function checkWorkflows(root: string): Problems {
  const out: Problems = [];
  for (const f of walk(join(root, '.github', 'workflows'), (p) => /\.ya?ml$/.test(p))) {
    const name = rel(root, f);
    let doc: { permissions?: unknown; jobs?: Record<string, { 'runs-on'?: unknown; 'timeout-minutes'?: unknown; steps?: { uses?: string }[]; uses?: string }> };
    try {
      doc = load(read(f)) as typeof doc;
    } catch (e) {
      out.push(`${name}: not valid YAML (${(e as Error).message.split('\n')[0]})`);
      continue;
    }
    if (!doc || typeof doc !== 'object' || !doc.jobs) {
      out.push(`${name}: no jobs`);
      continue;
    }
    if (doc.permissions === undefined) out.push(`${name}: set top-level "permissions:" (least privilege)`);
    for (const [id, job] of Object.entries(doc.jobs)) {
      if (job['runs-on'] !== undefined && job['timeout-minutes'] === undefined) out.push(`${name}: job "${id}" has no timeout-minutes`);
      const refs = [job.uses, ...(job.steps ?? []).map((st) => st.uses)].filter((u): u is string => typeof u === 'string');
      for (const ref of refs) {
        if (ref.startsWith('./') || ref.startsWith('docker://')) continue;
        if (!/@(v?\d[\w.-]*|[0-9a-f]{40})$/.test(ref)) out.push(`${name}: action "${ref}" in job "${id}" must be pinned to a version tag or commit sha`);
      }
    }
  }
  return out;
}

export interface Commit {
  sha: string;
  message: string;
}
const AI_PATTERNS = [
  /co-authored-by:[^\n]*(claude|anthropic|chatgpt|openai|copilot|gemini|codex)/i,
  /generated (with|by)[^\n]*(claude|chatgpt|copilot|gemini)/i,
  /noreply@anthropic\.com/i,
  /🤖/u,
];
/** Commit messages must not carry AI attribution. Commits made before the rule was introduced are grandfathered via `enforceAfter` (a sha); `grandfathered` is the set of such shas. */
export function checkCommitMessages(commits: Commit[], grandfathered: ReadonlySet<string> = new Set()): Problems {
  const out: Problems = [];
  for (const c of commits) {
    if (grandfathered.has(c.sha)) continue;
    if (AI_PATTERNS.some((re) => re.test(c.message))) out.push(`commit ${c.sha.slice(0, 8)} carries AI attribution; remove it from the commit message`);
  }
  return out;
}

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
}

export function runAll(root: string, opts: { base?: string; commits?: string } = {}): Problems {
  const out: Problems = [
    ...checkMigrations(root),
    ...checkPermissions(root),
    ...checkNoOnly(root),
    ...checkUnitIsolation(root),
    ...checkRequiredFiles(root),
    ...checkWorkflows(root),
  ];
  if (opts.base) {
    const d = git(root, ['diff', '--name-status', `${opts.base}...HEAD`, '--', 'database/migrations']);
    if (!d.ok) out.push(`could not diff migrations against ${opts.base}`);
    else out.push(...checkMigrationsAppendOnly(d.out));
  }
  if (opts.commits) {
    const cfgPath = join(root, 'docs', 'ci-standards.json');
    const enforceAfter: string | undefined = existsSync(cfgPath)
      ? (JSON.parse(read(cfgPath)) as { noAiAttribution?: { enforceAfter?: string; grandfathered?: string[] } }).noAiAttribution?.enforceAfter
      : undefined;
    const extra: string[] = existsSync(cfgPath)
      ? ((JSON.parse(read(cfgPath)) as { noAiAttribution?: { grandfathered?: string[] } }).noAiAttribution?.grandfathered ?? [])
      : [];
    const grandfathered = new Set<string>(extra);
    if (enforceAfter) for (const sha of git(root, ['rev-list', enforceAfter]).out.split('\n').filter(Boolean)) grandfathered.add(sha);
    const log = git(root, ['log', '--format=%H%x1f%B%x1e', opts.commits]);
    if (!log.ok) out.push(`could not read commits ${opts.commits}`);
    else
      out.push(
        ...checkCommitMessages(
          log.out
            .split('\x1e')
            .map((x) => x.trim())
            .filter(Boolean)
            .map((x) => {
              const [sha, ...rest] = x.split('\x1f');
              return { sha: sha!.trim(), message: rest.join('\x1f') };
            }),
          grandfathered,
        ),
      );
  }
  return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const arg = (n: string): string | undefined => {
    const i = process.argv.indexOf(n);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const problems = runAll(join(import.meta.dirname, '..', '..'), { base: arg('--base'), commits: arg('--commits') });
  if (problems.length) {
    console.error(`standards: ${problems.length} problem(s)\n` + problems.map((p) => ` - ${p}`).join('\n'));
    process.exit(1);
  }
  console.log('standards: all house rules pass');
}
