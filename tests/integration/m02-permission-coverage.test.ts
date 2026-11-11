import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// M02 UC-029: the permission catalogue holds every code that any module's HTTP route asks for, and every route is guarded (default-deny).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const SRC = join(import.meta.dirname, '..', '..', 'apps', 'api', 'src');
const files = readdirSync(SRC).filter((f) => f.endsWith('.controller.ts'));
const ROUTE = /@(Get|Post|Put|Patch|Delete)\(/g;

test('every permission code used by a route exists in the catalogue, so a role can be given it', async () => {
  const used = new Set<string>();
  for (const f of files) for (const m of readFileSync(join(SRC, f), 'utf8').matchAll(/@RequirePermission\(\s*'([^']+)'/g)) used.add(m[1]!);
  assert.ok(used.size > 50, 'the controllers were scanned');
  const cat = new Set((await db.admin.query(`SELECT code FROM identity.permission`)).rows.map((r) => r.code as string));
  // platform.* codes belong to the platform operator realm (UC-001 onwards), not to a franchise role, so they are not in the franchise catalogue
  const missing = [...used].filter((c) => !cat.has(c) && !c.startsWith('platform.')).sort();
  assert.deepEqual(missing, [], `codes used by routes but missing from the catalogue: ${missing.join(', ')}`);
});

test('every catalogued permission belongs to a module and is described', async () => {
  const rows = (await db.admin.query(`SELECT code, module, description FROM identity.permission`)).rows;
  assert.ok(rows.length > 50);
  for (const r of rows) {
    assert.ok(r.module && String(r.module).length > 0, `${r.code} has a module`);
    assert.ok(String(r.description).length >= 5, `${r.code} has a description`);
  }
});

test('no business route is left without a permission guard (default-deny), apart from the declared public ones', () => {
  const unguarded: string[] = [];
  for (const f of files) {
    const text = readFileSync(join(SRC, f), 'utf8');
    const classPublic = /@Public\(\)\s*@Controller|@Controller\([^)]*\)\s*@Public\(\)/.test(text); // a whole controller opened on purpose (customer portal: its own OTP session)
    const at = [...text.matchAll(ROUTE)].map((m) => m.index!);
    at.forEach((from, i) => {
      // the decorators of one handler sit between the end of the previous handler's verb line and the next verb: look at the 160 characters before and the rest of this handler's decorator block
      const before = text.slice(Math.max(i === 0 ? 0 : at[i - 1]! + 1, from - 160), from);
      const tail = text.slice(from, Math.min(from + 300, at[i + 1] ?? text.length));
      const decl = before.slice(before.lastIndexOf('{') + 1) + tail.split('{')[0];
      if (!classPublic && !/@RequirePermission\(|@Public\(/.test(decl)) unguarded.push(`${f}: ${decl.trim().split('\n')[0]!.slice(0, 90)}`);
    });
  }
  assert.deepEqual(unguarded, [], `routes with no guard decorator:\n${unguarded.join('\n')}`);
});
