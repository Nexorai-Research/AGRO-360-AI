// QA T-02 / T-03: Home asked the API for the same list several times on every visit, and kept old figures after a bill saved in the side window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Cache = { get: (p: string) => Promise<unknown>; oldest: () => number | null; clear: () => void };
// @ts-expect-error plain browser module without types
const { createReadCache, noteDataChange, dataVersion, changesData } = (await import('../../apps/web/src/read-cache.js')) as {
  createReadCache: (read: (p: string) => Promise<unknown>, o?: { ttlMs?: number; now?: () => number }) => Cache;
  noteDataChange: () => void;
  dataVersion: () => number;
  changesData: (method: string, path: string) => boolean;
};

const counted = (ttlMs = 30_000) => {
  const asked: string[] = [];
  let at = 1000;
  const cache = createReadCache(async (p) => (asked.push(p), asked.length), { ttlMs, now: () => at });
  return { asked, cache, wait: (ms: number) => (at += ms) };
};

test('cards that need the same list share one request, and a second visit soon after asks nothing', async () => {
  const { asked, cache, wait } = counted();
  await Promise.all([cache.get('/alerts'), cache.get('/alerts'), cache.get('/alerts')]);
  wait(29_000);
  await cache.get('/alerts');
  assert.deepEqual(asked, ['/alerts']);
});

test('an old answer is asked again', async () => {
  const { asked, cache, wait } = counted();
  await cache.get('/a');
  wait(30_000);
  await cache.get('/a');
  assert.equal(asked.length, 2);
});

test('anything saved makes every answer old at once', async () => {
  const { asked, cache } = counted();
  await cache.get('/a');
  const before = dataVersion();
  noteDataChange();
  assert.equal(dataVersion(), before + 1);
  assert.equal(cache.oldest(), null);
  await cache.get('/a');
  assert.equal(asked.length, 2);
});

test('Refresh empties the memory, and a failure is never remembered', async () => {
  const { asked, cache } = counted();
  await cache.get('/a');
  cache.clear();
  await cache.get('/a');
  assert.equal(asked.length, 2);
  let calls = 0;
  const failing = createReadCache(async () => {
    calls++;
    throw new Error('429');
  });
  await assert.rejects(failing.get('/b'));
  await assert.rejects(failing.get('/b'));
  assert.equal(calls, 2);
});

test('the "Updated" time is when the figures were read', async () => {
  const { cache, wait } = counted();
  assert.equal(cache.oldest(), null);
  await cache.get('/a');
  wait(10_000);
  await cache.get('/b');
  assert.equal(cache.oldest(), 1000);
});

test('saving counts as a change; reading and working out a bill do not', () => {
  assert.equal(changesData('POST', '/sales/invoices'), true);
  assert.equal(changesData('PATCH', '/products/1'), true);
  assert.equal(changesData('DELETE', '/x'), true);
  assert.equal(changesData('GET', '/sales/invoices'), false);
  assert.equal(changesData('POST', '/sales/invoices/preview'), false);
  assert.equal(changesData('POST', '/observability/events'), false);
  assert.equal(changesData('POST', '/me/sign-in-seen'), false);
});

test('Home reads through the cache and redraws when the side window closes after a save', () => {
  const src = (f: string) => readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', f), 'utf8');
  const home = src('pages/home.js');
  assert.equal(home.match(/\/alerts\?status=OPEN/g)?.length, 1);
  assert.equal(home.match(/\/sales\/invoices\?limit=/g)?.length, 1);
  assert.match(home, /openRoute\?\.\(a\.path, \{ onClose: redrawIfSaved, intent: a\.intent \}\)/);
  assert.match(src('drawer.js'), /onClose\?\.\(\)/);
  assert.match(src('api.js'), /r\.ok && changesData\(method, path\)\) noteDataChange\(\)/);
});
