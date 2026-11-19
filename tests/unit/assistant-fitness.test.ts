import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TOOLS } from '../../apps/api/src/assistant-core.ts';

// WP-F0 / WP-T1b: architecture fitness tests of the assistant, run on the source text so they need no database. They guard rules that the frozen baseline states and that nothing enforced before:
// the server's tool list equals the browser's executors; assistant server code never touches business data; the reasoning capability is called from one place; model text is never rendered as
// markup; and the routes the assistant's write tools call require an idempotency key (VF-11).
const root = join(import.meta.dirname, '..', '..');
const read = (p: string): string => readFileSync(join(root, p), 'utf8');
const strip = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1'); // comments are not code
const apiAssistantFiles = readdirSync(join(root, 'apps/api/src')).filter((f) => /^assistant.*\.ts$/.test(f));

test('the tools the server offers are exactly the tools the browser can run, and no more', () => {
  const src = read('apps/web/src/assistant-tools.js');
  const body = src.slice(src.indexOf('return {', src.indexOf('export function makeTools')));
  const executors = [...body.matchAll(/^ {4}(?:async )?([a-z_]+)\(/gm)].map((m) => m[1]!).sort();
  const offered = TOOLS.map((t) => t.name).sort();
  assert.deepEqual(executors, offered, 'a tool name must exist on both sides (assistant-core.ts TOOLS and assistant-tools.js makeTools)');
  assert.equal(new Set(offered).size, offered.length, 'no duplicate tool names');
  for (const t of TOOLS) {
    assert.equal(typeof t.description, 'string', t.name);
    assert.equal(t.input_schema.type, 'object', t.name);
  }
});

test('assistant server code never reads or writes business data itself: no SQL, no business module imports', () => {
  assert.ok(apiAssistantFiles.length >= 5, 'the assistant files were found');
  const allowedAlias = new Set(['#kernel', '#auth', '#db', '#ai', '#observability']);
  for (const f of apiAssistantFiles) {
    const code = strip(read(`apps/api/src/${f}`));
    assert.doesNotMatch(code, /\.query\s*\(/, `${f}: no direct query`);
    assert.doesNotMatch(code, /\b(INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+[a-z_.]+\s+SET|TRUNCATE|DROP\s+TABLE)\b/i, `${f}: no SQL text`);
    for (const m of code.matchAll(/from\s+'(#[a-z-]+)'/g))
      assert.ok(allowedAlias.has(m[1]!), `${f}: imports ${m[1]} (only kernel, auth, db, ai and observability are allowed here)`);
  }
});

test('the reasoning capability is called from one place only', () => {
  const callers = apiAssistantFiles.filter((f) => /\/v1\/messages|\bfetch\s*\(/.test(strip(read(`apps/api/src/${f}`))));
  assert.deepEqual(callers, ['assistant-reasoning.ts']);
  assert.ok(callers.length === 1);
});

test('the assistant controller stays a thin edge: no provider call, no persistence, no turn logic', () => {
  const code = strip(read('apps/api/src/assistant.controller.ts'));
  assert.doesNotMatch(code, /\bfetch\s*\(|withTenant|logInvocation|assertAiAllowed/);
  assert.equal(code.split('\n').length < 60, true);
});

test('model text and records are never rendered as markup or executed (assistant browser code)', () => {
  const files = readdirSync(join(root, 'apps/web/src')).filter((f) => /^(assistant.*|voice-capture|stream|ui)\.js$/.test(f));
  assert.ok(files.length >= 10, 'the assistant browser files were found');
  for (const f of files) {
    const code = strip(read(`apps/web/src/${f}`));
    assert.doesNotMatch(
      code,
      /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\s*\(|new Function\s*\(/,
      `${f}: no markup injection or dynamic code`,
    );
  }
});

// ---- VF-11: the routes the assistant's tools call must demand an idempotency key (route-level proof, not a count)
function handlerOf(file: string, decorator: string): string {
  const src = read(`apps/api/src/${file}`);
  const at = src.indexOf(decorator);
  assert.ok(at >= 0, `${decorator} exists in ${file}`);
  const rest = src.slice(at + decorator.length);
  const next = rest.search(/\n {2}@(Get|Post|Put|Patch|Delete)\(/);
  return strip(src.slice(at, at + decorator.length + (next < 0 ? rest.length : next)));
}
const KEYED = /this\.write\(|runIdempotent\(|readIdempotencyKey\(/;
for (const [tool, file, decorator] of [
  ['add_customer (POST /customers)', 'crm-admin.controller.ts', "@Post('customers')"],
  ['record_payment (POST /receipts)', 'sales.controller.ts', "@Post('receipts')"],
  ['planned requisition draft (POST /procurement/requisitions)', 'procurement.controller.ts', "@Post('requisitions')"],
  ['planned purchase-return draft (POST /procurement/purchase-return-drafts)', 'procurement.controller.ts', "@Post('purchase-return-drafts')"],
] as const) {
  test(`a repeated confirmation cannot repeat the effect: ${tool} requires an idempotency key`, () => {
    assert.match(handlerOf(file, decorator), KEYED);
  });
}
