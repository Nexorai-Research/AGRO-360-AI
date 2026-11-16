import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../../apps/api/src/assistant-core.ts';
import { assistantToolPolicy } from '../../modules/ai/src/domain/assistant-guard.ts';

// CI contract for the AI assistant (and the voice layer on top of it): static + unit checks, no database. They fail when the assistant and the rest of the system drift apart:
// the server tool list, the guard policy, the browser handlers, the web/API separation, the single provider call site, the risk scheme and the tenant isolation of its tables.
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p: string): string => readFileSync(join(root, p), 'utf8');
const rel = (f: string): string => relative(root, f).split(sep).join('/');

function walk(dir: string, keep: (p: string) => boolean, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (e === 'node_modules' || e === 'dist') continue;
    if (statSync(p).isDirectory()) walk(p, keep, out);
    else if (keep(p)) out.push(p);
  }
  return out;
}

// ---- pure checks (plain data in, problems out, so the self-check at the end can run them on doctored input) ----
const handlerNames = (toolsJs: string): string[] => [...toolsJs.matchAll(/^ {4}async (\w+)\(/gm)].map((m) => m[1] as string);
const handlerBody = (toolsJs: string, name: string): string => {
  const start = toolsJs.search(new RegExp(`^ {4}async ${name}\\(`, 'm'));
  if (start < 0) return '';
  const rest = toolsJs.slice(start + 1);
  const next = rest.search(/^ {4}async \w+\(/m);
  return next < 0 ? rest : rest.slice(0, next);
};
function toolContractProblems(toolNames: string[], handlers: string[], policy: (n: string) => { tier: string; needsApproval: boolean }): string[] {
  const out: string[] = [];
  for (const n of toolNames) {
    if (policy(n).tier === 'PROHIBITED') out.push(`tool "${n}" has no entry in assistantToolPolicy`);
    if (!handlers.includes(n)) out.push(`tool "${n}" has no handler in apps/web/src/assistant-tools.js`);
  }
  for (const h of handlers) if (!toolNames.includes(h)) out.push(`handler "${h}" in assistant-tools.js is not in TOOLS (orphan)`);
  return out;
}
const providerCallSites = (files: Array<{ file: string; text: string }>): string[] =>
  files.filter((f) => /api\.anthropic\.com|\/v1\/messages/.test(f.text)).map((f) => f.file);

const toolsJs = read('apps/web/src/assistant-tools.js');
const toolNames = TOOLS.map((t) => t.name as string);

test('(a) every TOOLS entry has a policy and a browser handler, and no handler or policy is orphaned', () => {
  assert.ok(toolNames.length >= 9, 'TOOLS looks empty');
  assert.deepEqual(toolContractProblems(toolNames, handlerNames(toolsJs), assistantToolPolicy), []);
  // policy -> TOOLS direction: the guard's POLICY table may not carry names the model cannot call
  const policySrc = read('modules/ai/src/domain/assistant-guard.ts');
  const block = /const POLICY[^=]*=\s*\{([\s\S]*?)\n\};/.exec(policySrc)?.[1] ?? '';
  const policyNames = [...block.matchAll(/^ {2}(\w+):\s*\{/gm)].map((m) => m[1] as string);
  assert.ok(policyNames.length >= 9, 'could not parse POLICY');
  assert.deepEqual(
    policyNames.filter((n) => !toolNames.includes(n)),
    [],
    'POLICY has tools that are not in TOOLS',
  );
  assert.equal(new Set(toolNames).size, toolNames.length, 'duplicate tool name in TOOLS');
});

test('(b) every command tool needs approval and the browser confirms it before acting', () => {
  for (const n of ['add_customer', 'record_payment', 'sign_out']) assert.equal(assistantToolPolicy(n).needsApproval, true, `${n} must need approval`);
  for (const n of toolNames) {
    const p = assistantToolPolicy(n);
    if (p.kind === 'COMMAND') assert.equal(p.needsApproval, true, `${n} is a COMMAND and must need approval`);
    if (p.needsApproval) {
      const body = handlerBody(toolsJs, n);
      assert.ok(body, `no handler body for ${n}`);
      assert.match(body, /await confirm\(/, `${n} must ask the person (await confirm(...)) before acting`);
      // the confirmation must come before any write
      const c = body.indexOf('await confirm(');
      const w = body.search(/api\('(POST|PUT|PATCH|DELETE)'|ctx\.logout/);
      assert.ok(w < 0 || c < w, `${n} writes before it confirms`);
    }
  }
  const ui = read('apps/web/src/assistant.js');
  assert.match(ui, /const confirmAsk = /, 'assistant.js lost the confirmation card (confirmAsk)');
  assert.match(ui, /makeTools\(ctx, confirmAsk\)/, 'assistant.js must pass the confirmation step into makeTools');
});

test('(c) the guard get allow-list agrees with the API areas named in the prompt (and the browser allow-list)', () => {
  const guard = read('modules/ai/src/domain/assistant-guard.ts');
  const list = /const GET_PREFIXES = \[([\s\S]*?)\] as const;/.exec(guard)?.[1] ?? '';
  const prefixes = [...list.matchAll(/'(\/[a-z0-9-]+)'/g)].map((m) => m[1] as string);
  assert.ok(prefixes.length >= 10, 'could not parse GET_PREFIXES');
  const desc = String(TOOLS.find((t) => t.name === 'get')?.description ?? '');
  const mentioned = new Set([...desc.matchAll(/(?:^|[\s,(])(\/[a-z0-9-]+)(?=[/?,.\s)]|$)/g)].map((m) => m[1] as string));
  assert.deepEqual(
    prefixes.filter((p) => !mentioned.has(p)),
    [],
    'GET_PREFIXES has areas the TOOLS prompt never mentions',
  );
  assert.deepEqual(
    [...mentioned].filter((p) => !prefixes.includes(p)),
    [],
    'the TOOLS prompt names API areas the guard would deny',
  );
  const readOk = /const READ_OK =\s*\/\^\\\/\(([^)]*)\)/.exec(toolsJs)?.[1] ?? '';
  const web = new Set(readOk.split('|').map((x) => `/${x}`));
  assert.ok(web.size >= 10, 'could not parse READ_OK');
  assert.deepEqual(
    prefixes.filter((p) => !web.has(p)),
    [],
    'a server-allowed prefix is refused by the browser allow-list',
  );
});

test('(d) apps/web stays standalone: no modules/ or apps/api import, no absolute-URL fetch', () => {
  const webSrc = join(root, 'apps', 'web', 'src');
  const files = walk(webSrc, (p) => /\.(js|mjs)$/.test(p));
  assert.ok(files.length > 5);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = (m[1] ?? m[2]) as string;
      assert.doesNotMatch(spec, /modules\/|apps\/api|^#|packages\//, `${rel(f)} imports "${spec}": the web app must not reach into modules/ or the API`);
      if (spec.startsWith('.')) assert.ok(resolve(dirname(f), spec).startsWith(webSrc + sep), `${rel(f)} imports "${spec}" from outside apps/web/src`);
    }
    assert.doesNotMatch(text, /fetch\(\s*['"`]https?:/, `${rel(f)} calls fetch() on an absolute URL: go through api.js`);
  }
  // the assistant and voice files never call the network themselves: they use api.js
  for (const f of files.filter((p) => /[\\/](assistant|voice)[^\\/]*\.js$/.test(p)))
    assert.doesNotMatch(readFileSync(f, 'utf8'), /\bfetch\(/, `${rel(f)} must use api.js, not fetch()`);
});

// Files that already called a model vendor before the assistant existed (extraction/vision/config). A NEW file may not join this list without a reviewed change here.
const PROVIDER_ALLOWED = [
  'apps/api/src/assistant.controller.ts',
  'apps/api/src/config.ts',
  'apps/api/src/ai-model.ts',
  'apps/api/src/agro-vision.ts',
  'apps/api/src/shelf-vision.ts',
  'apps/api/src/vision-provider.ts',
];
test('(e) the assistant provider call lives only in assistant.controller.ts', () => {
  const files = [...walk(join(root, 'apps'), (p) => /\.(ts|js|mjs)$/.test(p)), ...walk(join(root, 'modules'), (p) => /\.(ts|js|mjs)$/.test(p))]
    .filter((p) => !/[\\/]test[\\/]|\.test\.(ts|js)$/.test(p))
    .map((p) => ({ file: rel(p), text: readFileSync(p, 'utf8') }));
  const sites = providerCallSites(files);
  assert.ok(sites.includes('apps/api/src/assistant.controller.ts'), 'the assistant controller no longer calls the provider?');
  assert.deepEqual(
    sites.filter((f) => !PROVIDER_ALLOWED.includes(f)),
    [],
    'a model provider URL appears outside the allowed files',
  );
  // the assistant's own code (core, harden, guard, web, voice, domain) never reaches the provider
  const assistantOwned = sites.filter((f) => /assistant|voice/.test(f) && f !== 'apps/api/src/assistant.controller.ts');
  assert.deepEqual(assistantOwned, [], 'only assistant.controller.ts may call the provider');
  assert.deepEqual(
    sites.filter((f) => f.startsWith('modules/') || f.startsWith('apps/web/')),
    [],
    'modules and the web app must not call a model provider',
  );
});

test('(f) the risk scheme is exactly T0, T1, T2, T3 and PROHIBITED', () => {
  const src = read('modules/ai/src/domain/risk.ts');
  const decl = /export type RiskTier = ([^;]+);/.exec(src)?.[1] ?? '';
  assert.deepEqual([...decl.matchAll(/'([A-Z0-9]+)'/g)].map((m) => m[1]).sort(), ['PROHIBITED', 'T0', 'T1', 'T2', 'T3']);
  for (const n of toolNames) assert.ok(['T0', 'T1', 'T2', 'T3'].includes(assistantToolPolicy(n).tier), `${n} has a tier outside T0..T3`);
});

test('(g) assistant tables keep row-level security', () => {
  const sql = walk(join(root, 'database', 'migrations'), (p) => p.endsWith('.sql')).map((p) => ({ file: rel(p), text: readFileSync(p, 'utf8') }));
  const m78 = sql.find((s) => s.file.endsWith('0078_m15_assistant_conversations.sql'));
  assert.ok(m78, 'migration 0078 is missing');
  const tables = [...m78.text.matchAll(/CREATE TABLE (ai\.\w+)/g)].map((m) => m[1] as string);
  assert.deepEqual([...tables].sort(), ['ai.assistant_usage', 'ai.conversation', 'ai.conversation_message']);
  for (const t of tables) assert.match(m78.text, new RegExp(`apply_tenant_rls\\('${t.replace('.', '\\.')}'\\)`), `${t} lost apply_tenant_rls`);
  // any later migration that creates another assistant table must do the same
  for (const s of sql)
    for (const m of s.text.matchAll(/CREATE TABLE (ai\.(?:conversation\w*|assistant\w*))/g))
      assert.match(s.text, new RegExp(`apply_tenant_rls\\('${(m[1] as string).replace('.', '\\.')}'\\)`), `${s.file}: ${m[1]} has no apply_tenant_rls`);
});

test('(h) PROMPT_VERSION is derived from SYSTEM and TOOLS', () => {
  const src = read('apps/api/src/assistant.controller.ts');
  const line = /export const PROMPT_VERSION\s*=\s*([^;]+);/.exec(src)?.[1] ?? '';
  assert.ok(line, 'PROMPT_VERSION export is missing from assistant.controller.ts');
  assert.match(line, /SYSTEM\(/, 'PROMPT_VERSION must include the system prompt');
  assert.match(line, /TOOLS/, 'PROMPT_VERSION must include the tool list');
  assert.match(line, /payloadHash\(/, 'PROMPT_VERSION must be a hash, not a hand-edited string');
});

// The checks above must fail when the contract is broken: prove it on doctored in-memory input.
test('self-check: the contract helpers detect breakage', () => {
  const handlers = handlerNames(toolsJs);
  assert.ok(
    toolContractProblems([...toolNames, 'brand_new_tool'], handlers, assistantToolPolicy).length >= 2,
    'a tool without policy/handler must be reported',
  );
  assert.ok(toolContractProblems(toolNames, [...handlers, 'orphan'], assistantToolPolicy).some((p) => /orphan/.test(p)));
  assert.ok(
    toolContractProblems(
      toolNames,
      handlers.filter((h) => h !== 'navigate'),
      assistantToolPolicy,
    ).some((p) => /navigate/.test(p)),
  );
  assert.deepEqual(
    providerCallSites([
      { file: 'modules/x.ts', text: "fetch('https://api.anthropic.com/v1/messages')" },
      { file: 'a.ts', text: 'ok' },
    ]),
    ['modules/x.ts'],
  );
});
