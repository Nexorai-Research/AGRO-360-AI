// Dependency audit gate (CI job "security"). Fails on HIGH or CRITICAL advisories; the severity bar is never lowered. A known advisory may be ignored only through
// .github/audit-ignore.json, and every entry needs a written reason (and may carry an expiry date), so ignoring something is always a visible, reviewable decision.
// Usage: node scripts/ci/audit.ts            (runs `npm audit --json`)
//        node scripts/ci/audit.ts --file x   (evaluates a saved `npm audit --json` output; used by the tests)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface IgnoreEntry {
  id: string;
  reason: string;
  until?: string;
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

const BAR = new Set(['high', 'critical']);

/** The advisory id (GHSA-xxxx-xxxx-xxxx, or the npm advisory number) of a `via` entry. */
export const advisoryId = (v: Via): string => /GHSA-[\w-]+/.exec(v.url ?? '')?.[0] ?? String(v.source ?? v.url ?? v.title ?? 'unknown');

export function validateIgnoreList(list: unknown, now: Date): { entries: IgnoreEntry[]; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(list)) return { entries: [], errors: ['audit-ignore.json must be a JSON array'] };
  const entries: IgnoreEntry[] = [];
  for (const [i, e] of list.entries()) {
    const x = e as Partial<IgnoreEntry>;
    if (!x || typeof x.id !== 'string' || x.id.trim() === '') errors.push(`ignore entry #${i + 1}: "id" is required`);
    else if (typeof x.reason !== 'string' || x.reason.trim().length < 20)
      errors.push(`ignore entry ${x.id}: a written "reason" of at least 20 characters is required`);
    else if (x.until !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(x.until) || Number.isNaN(Date.parse(x.until))))
      errors.push(`ignore entry ${x.id}: "until" must be YYYY-MM-DD`);
    else if (x.until !== undefined && new Date(`${x.until}T23:59:59Z`) < now)
      errors.push(`ignore entry ${x.id}: expired on ${x.until}; fix the dependency or renew the decision`);
    else entries.push({ id: x.id, reason: x.reason, ...(x.until ? { until: x.until } : {}) });
  }
  return { entries, errors };
}

/** High / critical advisories in an `npm audit --json` report that are not covered by the ignore list. */
export function evaluate(report: AuditJson, ignore: readonly IgnoreEntry[]): { blocking: Finding[]; ignored: Finding[]; unusedIgnores: string[] } {
  if (report.error) throw new Error(`npm audit failed: ${report.error.code ?? ''} ${report.error.summary ?? ''}`.trim());
  const ids = new Set(ignore.map((i) => i.id));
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
  const used = new Set(all.map((f) => f.id));
  return { blocking: all.filter((f) => !ids.has(f.id)), ignored: all.filter((f) => ids.has(f.id)), unusedIgnores: [...ids].filter((i) => !used.has(i)) };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const root = join(import.meta.dirname, '..', '..');
  const ignorePath = join(root, '.github', 'audit-ignore.json');
  const { entries, errors } = validateIgnoreList(existsSync(ignorePath) ? JSON.parse(readFileSync(ignorePath, 'utf8')) : [], new Date());
  if (errors.length) {
    console.error(errors.map((e) => ` - ${e}`).join('\n'));
    process.exit(1);
  }
  const fileArg = process.argv.indexOf('--file');
  let raw: string;
  if (fileArg >= 0) raw = readFileSync(process.argv[fileArg + 1]!, 'utf8');
  else {
    const r = spawnSync('npm audit --json', { cwd: root, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024 });
    raw = r.stdout;
  }
  const res = evaluate(JSON.parse(raw) as AuditJson, entries);
  for (const f of res.ignored) console.log(`ignored (${entries.find((e) => e.id === f.id)!.reason}): ${f.severity} ${f.id} ${f.package}`);
  for (const id of res.unusedIgnores) console.log(`note: ignore entry ${id} matches no current advisory; remove it`);
  if (res.blocking.length) {
    console.error(`audit: ${res.blocking.length} high/critical advisory(ies) not covered by an ignore reason:`);
    for (const f of res.blocking) console.error(` - ${f.severity} ${f.id} in ${f.package}: ${f.title} ${f.url}`);
    process.exit(1);
  }
  console.log('audit: no high or critical advisories');
}
