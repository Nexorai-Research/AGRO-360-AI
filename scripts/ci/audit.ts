// Dependency audit gate (CI job "security" and the weekly security-scheduled run). Fails on HIGH or CRITICAL advisories; the severity bar is never lowered. A known
// advisory may be ignored only through .github/audit-ignore.json, and every entry needs a written reason (and may carry an expiry date and a package), so ignoring
// something is always a visible, reviewable decision. Scope: ALL dependencies, development tools included (a vulnerable build tool is still a supply-chain risk).
// Exit codes: 0 = clean, 1 = findings (or a broken ignore list), 2 = the audit itself could not run (registry unreachable, timeout) - never confused with a finding.
// Usage: node scripts/ci/audit.ts            (runs `npm audit --json`)
//        node scripts/ci/audit.ts --file x   (evaluates a saved `npm audit --json` output; used by the tests)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface IgnoreEntry {
  id: string;
  reason: string;
  /** Last day (YYYY-MM-DD) the exception is valid. */
  until?: string;
  /** Optional: limit the exception to one package. */
  package?: string;
}
export interface Finding {
  id: string;
  package: string;
  severity: string;
  title: string;
  url: string;
}
interface Via {
  source?: number | string;
  name?: string;
  title?: string;
  url?: string;
  severity?: string;
}
interface AuditJson {
  vulnerabilities?: Record<string, { name: string; severity: string; via: (string | Via)[] }>;
  error?: { code?: string; summary?: string };
}

/** The audit could not produce a report (network, registry, timeout, malformed output). Not a vulnerability. */
export class AuditUnavailable extends Error {}

const BAR = new Set(['high', 'critical']);

/** The advisory id (GHSA-xxxx-xxxx-xxxx, or the npm advisory number) of a `via` entry. */
export const advisoryId = (v: Via): string => /GHSA-[\w-]+/.exec(v.url ?? '')?.[0] ?? String(v.source ?? v.url ?? v.title ?? 'unknown');

/** True for a real calendar date written YYYY-MM-DD (Date.parse alone accepts impossible days such as 2026-02-31). */
export function isCalendarDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function validateIgnoreList(list: unknown, now: Date): { entries: IgnoreEntry[]; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(list)) return { entries: [], errors: ['audit-ignore.json must be a JSON array'] };
  const entries: IgnoreEntry[] = [];
  for (const [i, e] of list.entries()) {
    const x = e as Partial<IgnoreEntry> | null;
    if (!x || typeof x.id !== 'string' || x.id.trim() === '') errors.push(`ignore entry #${i + 1}: "id" is required`);
    else if (typeof x.reason !== 'string' || x.reason.trim().length < 20)
      errors.push(`ignore entry ${x.id}: a written "reason" of at least 20 characters is required`);
    else if (x.until !== undefined && !isCalendarDate(x.until)) errors.push(`ignore entry ${x.id}: "until" must be a real date written YYYY-MM-DD`);
    else if (x.until !== undefined && new Date(`${x.until}T23:59:59Z`) < now)
      errors.push(`ignore entry ${x.id}: expired on ${x.until}; fix the dependency or renew the decision`);
    else if (x.package !== undefined && (typeof x.package !== 'string' || x.package.trim() === ''))
      errors.push(`ignore entry ${x.id}: "package" must be a package name`);
    else entries.push({ id: x.id, reason: x.reason, ...(x.until ? { until: x.until } : {}), ...(x.package ? { package: x.package } : {}) });
  }
  return { entries, errors };
}

/** Parses the output of `npm audit --json`. Anything that is not a JSON report is "the audit could not run". */
export function parseAuditOutput(raw: string): AuditJson {
  let report: AuditJson;
  try {
    report = JSON.parse(raw) as AuditJson;
  } catch {
    throw new AuditUnavailable(`npm audit did not return a JSON report (${raw.trim().slice(0, 120) || 'empty output'})`);
  }
  if (report.error) throw new AuditUnavailable(`npm audit failed: ${report.error.code ?? ''} ${report.error.summary ?? ''}`.trim());
  return report;
}

/** High / critical advisories in an `npm audit --json` report that are not covered by the ignore list. */
export function evaluate(report: AuditJson, ignore: readonly IgnoreEntry[]): { blocking: Finding[]; ignored: Finding[]; unusedIgnores: string[] } {
  if (report.error) throw new AuditUnavailable(`npm audit failed: ${report.error.code ?? ''} ${report.error.summary ?? ''}`.trim());
  const seen = new Map<string, Finding>();
  for (const v of Object.values(report.vulnerabilities ?? {}))
    for (const via of v.via) {
      if (typeof via === 'string') continue; // a chain link; the advisory itself appears under the package that owns it
      const severity = (via.severity ?? v.severity).toLowerCase();
      if (!BAR.has(severity)) continue;
      const f: Finding = { id: advisoryId(via), package: via.name ?? v.name, severity, title: via.title ?? '', url: via.url ?? '' };
      seen.set(`${f.id}|${f.package}`, f);
    }
  const all = [...seen.values()];
  const covers = (i: IgnoreEntry, f: Finding): boolean => i.id === f.id && (i.package === undefined || i.package === f.package);
  return {
    blocking: all.filter((f) => !ignore.some((i) => covers(i, f))),
    ignored: all.filter((f) => ignore.some((i) => covers(i, f))),
    unusedIgnores: ignore.filter((i) => !all.some((f) => covers(i, f))).map((i) => i.id),
  };
}

/** Runs `npm audit --json` once; a registry hiccup is retried once before it is reported as "could not run". */
function runNpmAudit(root: string): string {
  let last = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = spawnSync('npm audit --json', { cwd: root, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
    last = r.error ? String(r.error.message) : r.stdout;
    try {
      parseAuditOutput(last);
      return last;
    } catch (e) {
      if (!(e instanceof AuditUnavailable)) throw e;
      if (attempt === 2) throw e;
    }
  }
  return last;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const root = join(import.meta.dirname, '..', '..');
  const annotate = (level: 'warning' | 'error', msg: string): void => console.log(process.env.GITHUB_ACTIONS ? `::${level}::${msg}` : `${level}: ${msg}`);
  const ignorePath = join(root, '.github', 'audit-ignore.json');
  let rawIgnore: unknown = [];
  try {
    if (existsSync(ignorePath)) rawIgnore = JSON.parse(readFileSync(ignorePath, 'utf8'));
  } catch (e) {
    console.error(`audit: .github/audit-ignore.json is not valid JSON (${(e as Error).message})`);
    process.exit(1);
  }
  const { entries, errors } = validateIgnoreList(rawIgnore, new Date());
  if (errors.length) {
    console.error(errors.map((e) => ` - ${e}`).join('\n'));
    process.exit(1);
  }
  let res: ReturnType<typeof evaluate>;
  try {
    const fileArg = process.argv.indexOf('--file');
    res = evaluate(parseAuditOutput(fileArg >= 0 ? readFileSync(process.argv[fileArg + 1]!, 'utf8') : runNpmAudit(root)), entries);
  } catch (e) {
    if (e instanceof AuditUnavailable) {
      console.error(`audit: COULD NOT RUN (not a vulnerability): ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  for (const f of res.ignored) console.log(`ignored (${entries.find((e) => e.id === f.id)!.reason}): ${f.severity} ${f.id} ${f.package}`);
  for (const id of res.unusedIgnores) annotate('warning', `audit ignore entry ${id} matches no current advisory; remove it from .github/audit-ignore.json`);
  if (res.blocking.length) {
    console.error(`audit: ${res.blocking.length} high/critical advisory(ies) not covered by an ignore reason:`);
    for (const f of res.blocking) console.error(` - ${f.severity} ${f.id} in ${f.package}: ${f.title} ${f.url}`);
    process.exit(1);
  }
  console.log('audit: no high or critical advisories');
}
