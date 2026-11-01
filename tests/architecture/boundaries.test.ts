import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// Executable form of SAD V3.0 §6.3 / ADR-C3: module boundaries, acyclic DAG, no vendor SDKs inside modules.
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dag = JSON.parse(readFileSync(join(root, 'docs', 'architecture', 'module-dag.json'), 'utf8')) as {
  directories: Record<string, string>;
  allowedImports: Record<string, string[]>;
  consumersNeverCalledByCore: string[];
};
const aliasToModule: Record<string, string> = {};
for (const [dir, id] of Object.entries(dag.directories)) aliasToModule[`#${dir}`] = id;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (e === 'node_modules') continue;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}
const importsOf = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1] as string);

test('module DAG is acyclic', () => {
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (m: string, stack: string[]): void => {
    if (state.get(m) === 2) return;
    if (state.get(m) === 1) assert.fail(`cycle: ${[...stack, m].join(' -> ')}`);
    state.set(m, 1);
    for (const d of dag.allowedImports[m] ?? []) visit(d, [...stack, m]);
    state.set(m, 2);
  };
  for (const m of Object.keys(dag.allowedImports)) visit(m, []);
});

test('nothing in the core may depend on consumer modules (M13, M15, M16)', () => {
  for (const [m, deps] of Object.entries(dag.allowedImports)) {
    for (const d of deps) assert.ok(!dag.consumersNeverCalledByCore.includes(d), `${m} depends on consumer module ${d}`);
  }
});

test('modules import other modules only through their public alias and only along allowed DAG edges', () => {
  const violations: string[] = [];
  for (const [dir, id] of Object.entries(dag.directories)) {
    let files: string[];
    try {
      files = walk(join(root, 'modules', dir));
    } catch {
      continue;
    } // module not created yet
    for (const f of files) {
      for (const spec of importsOf(f)) {
        const rel = relative(root, f).split(sep).join('/');
        const target = aliasToModule[spec];
        if (target) {
          if (target !== id && !(dag.allowedImports[id] ?? []).includes(target)) violations.push(`${rel}: ${id} -> ${target} (${spec}) not allowed by DAG`);
        } else if (spec.startsWith('.')) {
          // relative imports must stay inside this module's own tree
          const resolved = join(dirname(f), spec);
          if (!resolved.startsWith(join(root, 'modules', dir))) violations.push(`${rel}: relative import escapes module (${spec})`);
        } else if (/modules\/[a-z]+\//.test(spec) || (spec.startsWith('#') && !spec.startsWith('#kernel'))) {
          if (!aliasToModule[spec]) violations.push(`${rel}: deep or unknown module import (${spec})`);
        }
      }
    }
  }
  assert.deepEqual(violations, [], violations.join('\n'));
});

test('modules do not import vendor SDKs or database drivers directly (they use kernel ports)', () => {
  const banned = ['pg', 'pg-pool', 'drizzle-orm', 'ioredis', 'bullmq', 'axios'];
  const violations: string[] = [];
  let files: string[] = [];
  try {
    files = walk(join(root, 'modules'));
  } catch {
    /* none */
  }
  for (const f of files) {
    for (const spec of importsOf(f)) {
      if (banned.some((b) => spec === b || spec.startsWith(`${b}/`))) violations.push(`${relative(root, f)}: imports ${spec}`);
    }
  }
  assert.deepEqual(violations, [], violations.join('\n'));
});

test('kernel never imports from modules', () => {
  const violations: string[] = [];
  for (const f of walk(join(root, 'packages', 'kernel', 'src'))) {
    for (const spec of importsOf(f)) if (aliasToModule[spec] || /modules\//.test(spec)) violations.push(`${relative(root, f)}: ${spec}`);
  }
  assert.deepEqual(violations, [], violations.join('\n'));
});
