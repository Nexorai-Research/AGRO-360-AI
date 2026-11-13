// Generates docs/PROGRESS.md from the per-module trackers (docs/modules/Mxx-status.md), the ADRs and the conformance register, so the overview of what is
// completed / pending / blocked is never written by hand. Run `npm run docs:progress` after changing a tracker; a unit test fails when the file is stale.
// Usage: node scripts/docs/progress.ts [--check]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', '..');
const docs = join(root, 'docs');

type Bucket = 'DONE' | 'PARTIAL' | 'PENDING' | 'BLOCKED' | 'OTHER';
interface Row {
  uc: string;
  title: string;
  bucket: Bucket;
  raw: string;
  note: string;
}

const bucketOf = (s: string): Bucket => {
  const t = s.trim().toUpperCase();
  if (t.startsWith('DONE')) return 'DONE';
  if (t.startsWith('PARTIAL')) return 'PARTIAL';
  if (t.startsWith('PENDING')) return 'PENDING';
  if (t.startsWith('BLOCKED')) return 'BLOCKED';
  return 'OTHER';
};
const clean = (s: string): string => s.replace(/`/g, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
const short = (s: string, n = 230): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}...` : s);

/** UC rows of a tracker: `| UC-xxx | Title | Release | Status | Notes |`. */
export function parseTracker(md: string): Row[] {
  const rows: Row[] = [];
  for (const line of md.split('\n')) {
    if (!/^\|\s*UC-[A-Z0-9-]+/.test(line)) continue;
    const c = line
      .split('|')
      .slice(1, -1)
      .map((x) => x.trim());
    if (c.length < 5) continue;
    rows.push({ uc: c[0]!, title: clean(c[1]!), bucket: bucketOf(c[3]!), raw: clean(c[3]!), note: clean(c.slice(4).join(' | ')) });
  }
  return rows;
}

const MODULE_NAMES: Record<string, string> = {
  M01: 'Platform & Franchise Management',
  M02: 'Identity, Access & Security',
  M03: 'Organisation & Configuration',
  M04: 'Product Catalogue & Pricing',
  M05: 'Inventory, Batch & Warehouse',
  M06: 'Procurement & Suppliers',
  M07: 'Sales, POS & Billing',
  M08: 'Customer',
  M09: 'Credit & Collections',
  M10: 'Accounting & Finance',
  M11: 'Compliance & Tax',
  M12: 'Workforce & Payroll',
  M13: 'Reports & Analytics',
  M15: 'AI & Intelligence',
  M16: 'Integration, Portals & Platform Reliability',
};

export function build(): string {
  const dir = join(docs, 'modules');
  const files = readdirSync(dir)
    .filter((f) => /^M\d\d-status\.md$/.test(f))
    .sort();
  const modules = files.map((f) => ({ id: f.slice(0, 3), rows: parseTracker(readFileSync(join(dir, f), 'utf8')), file: f }));

  const out: string[] = [];
  out.push('# AGRO 360 AI - implementation progress');
  out.push('');
  out.push(
    '> **Generated** by `npm run docs:progress` from the module trackers in `docs/modules/`. Do not edit by hand: change the tracker (or an ADR / the conformance register) and regenerate. A test fails if this file is stale.',
  );
  out.push('');
  out.push(
    'Nothing here is ACCEPTED: acceptance needs named owner approval (Execution Governance step 6). DONE = implemented and covered by automated tests; BLOCKED = needs another module or an owner decision.',
  );
  out.push('');
  out.push('## Modules at a glance');
  out.push('');
  out.push('| Module | Use cases | Done | Partial | Pending | Blocked | Tracker |');
  out.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
  let tot = { n: 0, d: 0, p: 0, e: 0, b: 0 };
  for (const m of modules) {
    const c = (b: Bucket): number => m.rows.filter((r) => r.bucket === b).length;
    out.push(
      `| ${m.id} ${MODULE_NAMES[m.id] ?? ''} | ${m.rows.length} | ${c('DONE')} | ${c('PARTIAL')} | ${c('PENDING')} | ${c('BLOCKED')} | [${m.file}](modules/${m.file}) |`,
    );
    tot = { n: tot.n + m.rows.length, d: tot.d + c('DONE'), p: tot.p + c('PARTIAL'), e: tot.e + c('PENDING'), b: tot.b + c('BLOCKED') };
  }
  out.push(`| **Tracked so far** | **${tot.n}** | **${tot.d}** | **${tot.p}** | **${tot.e}** | **${tot.b}** | |`);
  out.push('');
  const started = new Set(modules.map((m) => m.id));
  const notStarted = Array.from({ length: 16 }, (_, i) => `M${String(i + 1).padStart(2, '0')}`).filter((id) => !started.has(id));
  out.push(
    `Modules without a tracker yet (not started): ${notStarted.join(', ')}. The full scope is in \`06_Modules/README.md\` of the documentation pack (445 use cases).`,
  );
  out.push('');

  for (const m of modules) {
    out.push(`## ${m.id} ${MODULE_NAMES[m.id] ?? ''}`);
    out.push('');
    const done = m.rows.filter((r) => r.bucket === 'DONE');
    const open = m.rows.filter((r) => r.bucket !== 'DONE');
    out.push(`**Completed (${done.length}):** ${done.length ? done.map((r) => `${r.uc} ${r.title}`).join('; ') : 'none yet'}`);
    out.push('');
    if (open.length) {
      out.push(`**Pending / partial / blocked (${open.length}):**`);
      out.push('');
      for (const r of open) out.push(`- **${r.uc} ${r.title}** - ${r.bucket}${r.raw.toUpperCase() === r.bucket ? '' : ` (${r.raw})`}: ${short(r.note)}`);
      out.push('');
    }
  }

  // ADRs
  out.push('## Architecture decisions awaiting owner approval');
  out.push('');
  const adrs = readdirSync(join(docs, 'adr'))
    .filter((f) => /^\d{4}-.*\.md$/.test(f))
    .sort();
  for (const f of adrs) {
    const text = readFileSync(join(docs, 'adr', f), 'utf8');
    const title = /^# (.+)$/m.exec(text)?.[1] ?? f;
    const status = /^Status:\s*(.+)$/m.exec(text)?.[1] ?? 'no status line';
    out.push(`- [${clean(title)}](adr/${f}) - ${short(clean(status).replace(/\.$/, ''), 110)}`);
  }
  out.push('');

  // Conformance register
  const reg = readFileSync(join(docs, 'architecture', 'conformance-register.md'), 'utf8');
  const entries = reg
    .split('\n')
    .filter((l) => /^\| CR-\d+/.test(l))
    .map((l) =>
      l
        .split('|')
        .slice(1, -1)
        .map((x) => x.trim()),
    );
  const state = (e: string[]): string =>
    clean(e[e.length - 1] ?? '')
      .split(/[.(:]/)[0]!
      .trim() || 'Open';
  const isOpen = (e: string[]): boolean => /^(open|partly mitigated)/i.test(state(e));
  out.push(`## Conformance register: ${entries.filter(isOpen).length} open or partly mitigated of ${entries.length}`);
  out.push('');
  for (const e of entries.filter(isOpen))
    out.push(`- **${e[0]}** (${clean(e[4] ?? '')}) ${short(clean(e[2] ?? ''), 150)} - ${short(clean(e[e.length - 1] ?? ''), 120)}`);
  out.push('');
  out.push('## How to keep this current');
  out.push('');
  out.push(
    '1. When a use case moves, edit its row in `docs/modules/Mxx-status.md` (status + what exists / what remains). Add `Mxx-status.md` for a new module (same table shape).',
  );
  out.push('2. Record design choices in a new `docs/adr/` file and gaps in `docs/architecture/conformance-register.md`.');
  out.push('3. Run `npm run docs:progress` (regenerates this file). `npm run verify` fails if you forget.');
  out.push('');
  return out.join('\n');
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const target = join(docs, 'PROGRESS.md');
  const text = build();
  if (process.argv.includes('--check')) {
    const cur = readFileSync(target, 'utf8');
    if (cur !== text) {
      console.error('docs/PROGRESS.md is stale - run: npm run docs:progress');
      process.exit(1);
    }
    console.log('docs/PROGRESS.md is up to date');
  } else {
    writeFileSync(target, text);
    console.log(`wrote docs/PROGRESS.md (${text.split('\n').length} lines)`);
  }
}
