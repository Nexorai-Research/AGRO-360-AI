import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createWebServer } from '../../scripts/dev/web-serve.ts';

const root = join(import.meta.dirname, '..', '..', 'apps', 'web');
const server = createWebServer(root);
let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((r) => server.close(() => r())));

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

test('serves the app shell with a strict CSP, nosniff and no framing', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/html/);
  const csp = r.headers.get('content-security-policy') ?? '';
  assert.match(csp, /script-src 'self'/);
  assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval'));
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await r.text(), /AGRO 360 AI/);
});

test('serves modules and styles; unknown files are 404; routes fall back to the shell; traversal never leaks files', async () => {
  assert.equal((await fetch(base + '/src/main.js')).status, 200);
  assert.match((await fetch(base + '/src/styles.css')).headers.get('content-type') ?? '', /text\/css/);
  assert.equal((await fetch(base + '/src/missing.js')).status, 404);
  assert.match(await (await fetch(base + '/users')).text(), /AGRO 360 AI/, 'extension-less path -> app shell');
  for (const p of [
    '/../package.json',
    '/src/../../package.json',
    '/%2e%2e/package.json',
    '/src/%2e%2e/%2e%2e/package.json',
    '/README.md',
    '/src/..%2f..%2fpackage.json',
  ]) {
    const r = await fetch(base + p);
    const text = await r.text();
    assert.ok(!text.includes('"agro360-ai"'), `${p} must not leak package.json (status ${r.status})`);
  }
  assert.equal((await fetch(base + '/', { method: 'POST' })).status, 405);
});

test('source files are valid JavaScript and none can inject markup or run dynamic code', () => {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...a: string[]) => unknown;
  for (const f of files(join(root, 'src')).filter((x) => x.endsWith('.js') && !x.includes(`${sep}vendor${sep}`))) {
    // vendor/ holds the third-party three.js bundle (built by npm run web:vendor), which is not our source
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write|\beval\(|new Function\(/, `${f}: unsafe DOM/code API`);
    const body = src.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?$/gm, '').replace(/^export\s+(async\s+function|function|const|class)/gm, '$1');
    assert.doesNotThrow(() => new AsyncFunction(body), `${f}: syntax`);
  }
});
