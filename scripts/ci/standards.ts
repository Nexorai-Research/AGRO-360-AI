// House-rules check for CI (job "standards"). Cheap, deterministic, no network, no database. Every check returns a list of problems (empty = pass) and every problem
// starts with a stable rule id, so it can be unit-tested on synthetic repositories and looked up in docs/ci.md.
// Usage: node scripts/ci/standards.ts [--base <git-ref>] [--commits <git-range>] [--pr-text]
//   --base      compare database/migrations with this ref and fail if an already-published migration was edited, renamed or deleted (STD-002)
//   --commits   check the commit messages in this range for AI attribution (STD-008); commits up to "noAiAttribution.enforceAfter" in docs/ci-standards.json are skipped
//   --pr-text   check the pull-request title and body, read from the environment variables PR_TITLE and PR_BODY (never from the command line) (STD-009)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { load } from 'js-yaml';

type Problems = string[];
const read = (p: string): string => readFileSync(p, 'utf8');
const rel = (root: string, p: string): string => relative(root, p).split(sep).join('/');

/** Stable rule ids (documented in docs/ci.md). */
export const RULES = {
  migrations: 'STD-001',
  appendOnly: 'STD-002',
  permissions: 'STD-003',
  unitIsolation: 'STD-004',
  noOnly: 'STD-005',
  requiredFiles: 'STD-006',
  workflows: 'STD-007',
  commits: 'STD-008',
  prText: 'STD-009',
  roleDrift: 'STD-010',
  config: 'STD-011',
} as const;
const problem = (id: string, msg: string): string => `[${id}] ${msg}`;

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

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
}

/** What git STORES for each migration (one call): true when the committed blob has CR characters. Empty when git cannot tell (not a repository, nothing tracked). */
function storedCr(root: string): Map<string, boolean> {
  const m = new Map<string, boolean>();
  const r = git(root, ['ls-files', '--eol', '--', 'database/migrations']);
  if (!r.ok) return m;
  for (const line of r.out.split('\n')) {
    const x = /^i\/(\S+)\s+w\/\S+\s+attr\/.*?\t(.+)$/.exec(line);
    if (x) m.set(x[2]!.split('/').pop()!, /^(crlf|mixed)$/.test(x[1]!));
  }
  return m;
}

/** STD-001. Migrations: NNNN_snake_case.sql, contiguous from 0001, no duplicates, LF line endings only (checksums are computed over the bytes). */
export function checkMigrations(root: string): Problems {
  const dir = join(root, 'database', 'migrations');
  const out: Problems = [];
  if (!existsSync(dir)) return [problem(RULES.migrations, 'database/migrations is missing')];
  const cr = storedCr(root);
  const files = readdirSync(dir)
    .filter((f) => !f.startsWith('.'))
    .sort();
  files.forEach((f, i) => {
    const m = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(f);
    if (!m) return void out.push(problem(RULES.migrations, `migration "${f}" must be named NNNN_snake_case.sql`));
    if (Number(m[1]) !== i + 1)
      out.push(problem(RULES.migrations, `migration numbering is not contiguous: expected ${String(i + 1).padStart(4, '0')} but found ${f}`));
    // A Windows working copy may be CRLF while the repository stores LF (.gitattributes eol=lf); judge by what git stores when it can say.
    if (cr.get(f) ?? read(join(dir, f)).includes('\r'))
      out.push(problem(RULES.migrations, `migration "${f}" contains CR characters; migrations must use LF line endings (checksums depend on the bytes)`));
  });
  return out;
}

/** STD-002. An already-published migration must never change. `changes` is the output of `git diff --name-status <base>...HEAD -- database/migrations`. */
export function checkMigrationsAppendOnly(changes: string): Problems {
  const out: Problems = [];
  for (const line of changes.split('\n').filter(Boolean)) {
    const [status, ...files] = line.split('\t');
    if (status && !status.startsWith('A'))
      out.push(problem(RULES.appendOnly, `published migration changed (${status}): ${files.join(' -> ')}; add a new migration instead`));
  }
  return out;
}

/** The permission domains = the module directories of the approved DAG (platform, identity, org, catalogue, ...). */
function permissionDomains(root: string): string[] {
  const p = join(root, 'docs', 'architecture', 'module-dag.json');
  if (existsSync(p)) {
    try {
      return Object.keys((JSON.parse(read(p)) as { directories: Record<string, string> }).directories);
    } catch {
      /* fall through to the minimal set */
    }
  }
  return ['platform', 'identity', 'org'];
}

/** Domains that are not a module directory but are allowed, with the module(s) that own them (docs/architecture/module-dag.json permissionDomainAliases). */
function permissionAliases(root: string): Record<string, string[]> {
  const p = join(root, 'docs', 'architecture', 'module-dag.json');
  if (existsSync(p)) {
    try {
      const a = (JSON.parse(read(p)) as { permissionDomainAliases?: Record<string, unknown> }).permissionDomainAliases ?? {};
      return Object.fromEntries(
        Object.entries(a)
          .filter(([k, v]) => !k.startsWith('_') && Array.isArray(v))
          .map(([k, v]) => [k, (v as unknown[]).map(String)]),
      );
    } catch {
      /* no aliases */
    }
  }
  return {};
}

const NAME_RULE = /^[a-z]+(\.[a-z_]+){1,3}$/;

/** The text of every SQL statement that starts with `prefix`, up to its terminating semicolon (semicolons inside single-quoted strings do not end it). */
export function statementsStartingWith(sql: string, prefix: RegExp): string[] {
  const out: string[] = [];
  const re = new RegExp(prefix.source, 'g');
  for (let m = re.exec(sql); m; m = re.exec(sql)) {
    let i = m.index;
    let inQuote = false;
    for (; i < sql.length; i++) {
      const c = sql[i];
      if (c === "'")
        inQuote = !inQuote; // an escaped quote ('') toggles twice, which is correct
      else if (c === ';' && !inQuote) break;
    }
    out.push(sql.slice(m.index, i));
    re.lastIndex = i;
  }
  return out;
}
/**
 * STD-003. Permission codes follow <domain>.<resource>.<verb>; every code a route requires, and every code a system role holds, exists in the catalogue (a migration)
 * or the platform role map. Every @RequirePermission argument must be a string literal so this check cannot be bypassed by a constant.
 */
export function checkPermissions(root: string): Problems {
  const out: Problems = [];
  const catalogue = new Set<string>();
  const aliases = permissionAliases(root);
  const migDir = join(root, 'database', 'migrations');
  if (existsSync(migDir)) {
    for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql'))) {
      const sql = read(join(migDir, f));
      // tuples ('code', 'module', 'description') of the INSERT statements only (other statements in the file have tuples of their own)
      for (const stmt of statementsStartingWith(sql, /INSERT INTO identity\.permission/))
        for (const m of stmt.matchAll(/\(\s*'([^']+)'\s*,\s*'([a-z_]+)'\s*,\s*'/g)) {
          const code = m[1]!;
          const module = m[2]!;
          if (!NAME_RULE.test(code))
            out.push(problem(RULES.permissions, `${f}: permission "${code}" does not follow <domain>.<resource>.<verb> (lower case, 2-4 dot-separated parts)`));
          else if (code.split('.')[0] !== module && !aliases[code.split('.')[0]!]?.includes(module))
            out.push(problem(RULES.permissions, `${f}: permission "${code}" is registered under module "${module}" (its domain must match)`));
          else catalogue.add(code);
        }
    }
  }
  const domains = [...permissionDomains(root), ...Object.keys(aliases)];
  const authz = join(root, 'packages', 'authz', 'src', 'index.ts');
  const staticCodes = new Set<string>();
  if (existsSync(authz))
    for (const m of read(authz).matchAll(/'([a-z]+\.[a-z_]+(?:\.[a-z_]+)*)'/g)) if (domains.includes(m[1]!.split('.')[0]!)) staticCodes.add(m[1]!);
  const known = new Set([...catalogue, ...staticCodes]);
  for (const code of staticCodes)
    if (!NAME_RULE.test(code)) out.push(problem(RULES.permissions, `permission "${code}" in packages/authz does not follow <domain>.<resource>.<verb>`));

  for (const f of walk(join(root, 'apps', 'api', 'src'), (p) => p.endsWith('.ts'))) {
    const text = read(f);
    if (/@RequirePermission\(\s*(?!')/.test(text))
      out.push(
        problem(
          RULES.permissions,
          `${rel(root, f)}: @RequirePermission must be given a single-quoted string literal (a constant or template would bypass the catalogue check)`,
        ),
      );
    for (const m of text.matchAll(/@RequirePermission\(\s*'([^']+)'\s*\)/g))
      if (!known.has(m[1]!))
        out.push(
          problem(RULES.permissions, `${rel(root, f)}: route requires unknown permission "${m[1]}" (add it to a migration catalogue or the platform role map)`),
        );
  }

  const roles = join(root, 'modules', 'identity', 'src', 'domain', 'identity.ts');
  if (existsSync(roles)) {
    const block = /export const SYSTEM_ROLES[^]*?\n\];/m.exec(read(roles))?.[0] ?? '';
    for (const m of block.matchAll(/'([a-z_]+\.[a-z_]+\.[a-z_]+)'/g))
      if (!catalogue.has(m[1]!)) out.push(problem(RULES.permissions, `system role grants "${m[1]}" which is not in the permission catalogue`));
  }
  return out;
}

/**
 * STD-010. The franchise roles are defined twice: SYSTEM_ROLES (the directory seed) and ROLE_PERMISSIONS (the token-role fallback in packages/authz). They must grant the same
 * non-platform permissions, otherwise the same user is allowed or refused depending on which path resolved the request.
 */
export async function checkRoleDrift(root: string): Promise<Problems> {
  const a = join(root, 'packages', 'authz', 'src', 'index.ts');
  const b = join(root, 'modules', 'identity', 'src', 'domain', 'identity.ts');
  if (!existsSync(a) || !existsSync(b)) return [];
  const out: Problems = [];
  const authz = (await import(pathToFileURL(a).href)) as { ROLE_PERMISSIONS: Record<string, readonly string[]> };
  const identity = (await import(pathToFileURL(b).href)) as { SYSTEM_ROLES: { key: string; permissions: readonly string[] }[] };
  const tenantCodes = (list: readonly string[]): string[] => list.filter((c) => !c.startsWith('platform.')).sort();
  for (const r of identity.SYSTEM_ROLES) {
    const fallback = authz.ROLE_PERMISSIONS[r.key];
    if (!fallback) {
      out.push(problem(RULES.roleDrift, `system role "${r.key}" has no entry in ROLE_PERMISSIONS (packages/authz)`));
      continue;
    }
    const want = tenantCodes(r.permissions);
    const have = tenantCodes(fallback);
    const missing = want.filter((c) => !have.includes(c));
    const extra = have.filter((c) => !want.includes(c));
    if (missing.length || extra.length)
      out.push(
        problem(
          RULES.roleDrift,
          `role "${r.key}" differs between SYSTEM_ROLES and ROLE_PERMISSIONS (missing in ROLE_PERMISSIONS: ${missing.join(', ') || '-'}; extra: ${extra.join(', ') || '-'})`,
        ),
      );
  }
  const known = new Set(identity.SYSTEM_ROLES.map((r) => r.key));
  for (const key of Object.keys(authz.ROLE_PERMISSIONS))
    if (!key.startsWith('platform_') && !known.has(key)) out.push(problem(RULES.roleDrift, `ROLE_PERMISSIONS has role "${key}" which is not a system role`));
  return out;
}

/** STD-004. Unit tests (tests/unit, tests/architecture) must never touch a real service: no database helper, pg/ioredis/bullmq, or Keycloak/API URLs. */
export function checkUnitIsolation(root: string): Problems {
  const out: Problems = [];
  const banned = /helpers\/db\.ts|from '#db'|from 'pg'|from 'ioredis'|from 'bullmq'|PG_ADMIN_URL|localhost:\d{4}|createTestDb|seedWorld/;
  for (const f of [...walk(join(root, 'tests', 'unit'), (p) => p.endsWith('.ts')), ...walk(join(root, 'tests', 'architecture'), (p) => p.endsWith('.ts'))]) {
    const m = banned.exec(read(f));
    if (m) out.push(problem(RULES.unitIsolation, `${rel(root, f)}: unit tests must not touch a real service (found "${m[0]}"); move it to tests/integration`));
  }
  return out;
}

/** STD-005. `.only` left in a test silently skips the rest of the suite. */
export function checkNoOnly(root: string): Problems {
  const out: Problems = [];
  const files = [...walk(join(root, 'tests'), (p) => p.endsWith('.ts')), ...walk(join(root, 'apps'), (p) => /[\\/]test[\\/].*\.ts$/.test(p))];
  for (const f of files)
    if (/\b(?:test|it|describe|suite)\.only\s*\(|\{\s*only\s*:\s*true/.test(read(f)))
      out.push(problem(RULES.noOnly, `${rel(root, f)}: contains .only (would skip the other tests)`));
  return out;
}

const REQUIRED = [
  'README.md',
  'CONTRIBUTING.md',
  'docs/ci.md',
  'docs/PROGRESS.md',
  'scripts/docs/progress.ts',
  'docs/architecture/module-dag.json',
  'docs/architecture/conformance-register.md',
  '.nvmrc',
  '.gitattributes',
  'package-lock.json',
  '.github/workflows/ci.yml',
  '.github/workflows/post-merge-tests.yml',
  '.github/audit-ignore.json',
];
/** STD-006 */
export function checkRequiredFiles(root: string): Problems {
  return REQUIRED.filter((f) => !existsSync(join(root, f))).map((f) => problem(RULES.requiredFiles, `required file is missing: ${f}`));
}

type Job = { 'runs-on'?: unknown; 'timeout-minutes'?: unknown; permissions?: unknown; steps?: { uses?: string; run?: string }[]; uses?: string };
const INJECTION =
  /\$\{\{\s*github\.(?:event\.(?:pull_request\.(?:title|body|head\.ref|head\.label)|head_commit\.(?:message|author\.(?:name|email))|commits|issue\.(?:title|body)|comment\.body|review\.body)|head_ref|base_ref)\b/;
const IMAGE = /\b(?:ghcr\.io|docker\.io|quay\.io|gcr\.io|mcr\.microsoft\.com)\/[\w./-]+(?::[\w.-]+)?(@sha256:[0-9a-f]{64})?/g;
/**
 * STD-007. Workflows: least-privilege token (no write-all), a timeout on every job, third-party code pinned to an immutable reference (action commit SHA, container image
 * digest), no pull_request_target, and no untrusted GitHub context pasted into a shell script (command injection).
 */
export function checkWorkflows(root: string): Problems {
  const out: Problems = [];
  for (const f of walk(join(root, '.github', 'workflows'), (p) => /\.ya?ml$/.test(p))) {
    const name = rel(root, f);
    let doc: { on?: unknown; permissions?: unknown; jobs?: Record<string, Job> };
    try {
      doc = load(read(f)) as typeof doc;
    } catch (e) {
      out.push(problem(RULES.workflows, `${name}: not valid YAML (${(e as Error).message.split('\n')[0]})`));
      continue;
    }
    if (!doc || typeof doc !== 'object' || !doc.jobs) {
      out.push(problem(RULES.workflows, `${name}: no jobs`));
      continue;
    }
    if (doc.permissions === undefined) out.push(problem(RULES.workflows, `${name}: set top-level "permissions:" (least privilege)`));
    if (doc.permissions === 'write-all') out.push(problem(RULES.workflows, `${name}: top-level permissions must not be write-all`));
    const triggers = typeof doc.on === 'string' ? [doc.on] : Array.isArray(doc.on) ? (doc.on as string[]) : Object.keys((doc.on ?? {}) as object);
    if (triggers.includes('pull_request_target'))
      out.push(problem(RULES.workflows, `${name}: pull_request_target runs with secrets on untrusted code; use pull_request`));
    for (const [id, job] of Object.entries(doc.jobs)) {
      if (job['runs-on'] !== undefined && job['timeout-minutes'] === undefined)
        out.push(problem(RULES.workflows, `${name}: job "${id}" has no timeout-minutes`));
      if (job.permissions === 'write-all') out.push(problem(RULES.workflows, `${name}: job "${id}" must not use permissions: write-all`));
      for (const ref of [job.uses, ...(job.steps ?? []).map((st) => st.uses)].filter((u): u is string => typeof u === 'string')) {
        if (ref.startsWith('./') || ref.startsWith('docker://')) continue;
        if (!/@[0-9a-f]{40}$/.test(ref))
          out.push(problem(RULES.workflows, `${name}: action "${ref}" in job "${id}" must be pinned to a full commit sha (tags can be moved)`));
      }
      for (const run of (job.steps ?? []).map((st) => st.run).filter((r): r is string => typeof r === 'string')) {
        const inj = INJECTION.exec(run);
        if (inj)
          out.push(problem(RULES.workflows, `${name}: job "${id}" pastes "${inj[0]}" into a shell script; pass it through an env: variable and quote "$VAR"`));
        for (const img of run.matchAll(IMAGE))
          if (!img[1]) out.push(problem(RULES.workflows, `${name}: job "${id}" runs container image "${img[0]}" without an @sha256 digest`));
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
const hasAttribution = (text: string): boolean => AI_PATTERNS.some((re) => re.test(text));
const APPEAL = ' (if this is a false positive, for example a collaborator who is named like a tool, reword the text)';

/** STD-008. Commit messages must not carry AI attribution. `grandfathered` holds commits that predate the rule. */
export function checkCommitMessages(commits: Commit[], grandfathered: ReadonlySet<string> = new Set()): Problems {
  return commits
    .filter((c) => !grandfathered.has(c.sha) && hasAttribution(c.message))
    .map((c) => problem(RULES.commits, `commit ${c.sha.slice(0, 8)} carries AI attribution; remove it from the commit message${APPEAL}`));
}
/** STD-009. The same rule for the pull-request title and body. */
export function checkPrText(title: string, body: string): Problems {
  return [title, body].some(hasAttribution) ? [problem(RULES.prText, `the pull-request title or description carries AI attribution; remove it${APPEAL}`)] : [];
}

interface CiConfig {
  enforceAfter?: string;
  grandfathered: string[];
}
/** docs/ci-standards.json, read once. A broken file is reported, never silently ignored. */
function loadConfig(root: string, problems: Problems): CiConfig {
  const p = join(root, 'docs', 'ci-standards.json');
  if (!existsSync(p)) return { grandfathered: [] };
  try {
    const n = (JSON.parse(read(p)) as { noAiAttribution?: { enforceAfter?: string; grandfathered?: string[] } }).noAiAttribution ?? {};
    return { ...(n.enforceAfter ? { enforceAfter: n.enforceAfter } : {}), grandfathered: n.grandfathered ?? [] };
  } catch (e) {
    problems.push(problem(RULES.config, `docs/ci-standards.json is not valid JSON (${(e as Error).message})`));
    return { grandfathered: [] };
  }
}

export async function runAll(root: string, opts: { base?: string; commits?: string; prText?: { title: string; body: string } } = {}): Promise<Problems> {
  const out: Problems = [
    ...checkMigrations(root),
    ...checkPermissions(root),
    ...(await checkRoleDrift(root)),
    ...checkNoOnly(root),
    ...checkUnitIsolation(root),
    ...checkRequiredFiles(root),
    ...checkWorkflows(root),
  ];
  if (opts.base) {
    const d = git(root, ['diff', '--name-status', `${opts.base}...HEAD`, '--', 'database/migrations']);
    if (!d.ok) out.push(problem(RULES.appendOnly, `could not diff migrations against ${opts.base}`));
    else out.push(...checkMigrationsAppendOnly(d.out));
  }
  if (opts.commits) {
    const cfg = loadConfig(root, out);
    if (cfg.enforceAfter && !git(root, ['cat-file', '-e', `${cfg.enforceAfter}^{commit}`]).ok)
      out.push(
        problem(
          RULES.config,
          `noAiAttribution.enforceAfter "${cfg.enforceAfter}" is not a commit of this repository, so the rule would apply to the whole history`,
        ),
      );
    const log = git(root, ['log', '--format=%H%x1f%B%x1e', opts.commits]);
    if (!log.ok) out.push(problem(RULES.commits, `could not read commits ${opts.commits}`));
    else {
      const commits = log.out
        .split('\x1e')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => {
          const [sha, ...rest] = x.split('\x1f');
          return { sha: sha!.trim(), message: rest.join('\x1f') };
        });
      // only the (small) range is examined; "predates the rule" is asked per commit instead of listing the whole history
      const old = new Set(
        commits
          .filter(
            (c) =>
              cfg.grandfathered.includes(c.sha) || (cfg.enforceAfter !== undefined && git(root, ['merge-base', '--is-ancestor', c.sha, cfg.enforceAfter]).ok),
          )
          .map((c) => c.sha),
      );
      out.push(...checkCommitMessages(commits, old));
    }
  }
  if (opts.prText) out.push(...checkPrText(opts.prText.title, opts.prText.body));
  return out;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const { values } = parseArgs({ options: { base: { type: 'string' }, commits: { type: 'string' }, 'pr-text': { type: 'boolean', default: false } } });
  const problems = await runAll(join(import.meta.dirname, '..', '..'), {
    ...(values.base ? { base: values.base } : {}),
    ...(values.commits ? { commits: values.commits } : {}),
    ...(values['pr-text'] ? { prText: { title: process.env.PR_TITLE ?? '', body: process.env.PR_BODY ?? '' } } : {}),
  });
  if (problems.length) {
    console.error(`standards: ${problems.length} problem(s)\n` + problems.map((p) => ` - ${p}`).join('\n'));
    process.exit(1);
  }
  console.log('standards: all house rules pass');
}
