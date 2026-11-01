import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair } from 'jose';
import { uuidv7, DomainError } from '#kernel';
import { createApp } from '../src/app.ts';
import { readIdempotencyKey, requestHash, runIdempotent } from '../src/idempotency.ts';
import { createTestDb, seedWorld } from '../../../tests/helpers/db.ts';
import type { TestDb, World } from '../../../tests/helpers/db.ts';

let db: TestDb;
let A: World;
before(async () => {
  db = await createTestDb();
  A = await seedWorld(db, { code: 'hd' });
});
after(async () => {
  await db.drop();
});

const req = (key: string | undefined, body: unknown = { a: 1 }, path = '/api/v1/probe') => ({
  headers: key ? { 'idempotency-key': key } : {},
  method: 'POST',
  path,
  body,
});
const KEY = () => `key-${uuidv7()}`;

test('Idempotency-Key header: required, bounded, safe characters only', () => {
  assert.throws(() => readIdempotencyKey({}), /VALIDATION/);
  assert.throws(() => readIdempotencyKey({ 'idempotency-key': 'short' }), /VALIDATION/);
  assert.throws(() => readIdempotencyKey({ 'idempotency-key': 'x'.repeat(200) }), /VALIDATION/);
  assert.throws(() => readIdempotencyKey({ 'idempotency-key': "bad key with spaces; drop table'" }), /VALIDATION/);
  assert.equal(readIdempotencyKey({ 'idempotency-key': 'abcdef0123456789-ok' }), 'abcdef0123456789-ok');
});

test('request hash ignores JSON key order but changes with any value, path or method', () => {
  assert.equal(requestHash('POST', '/x', { a: 1, b: { c: 2, d: 3 } }), requestHash('post', '/x', { b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(requestHash('POST', '/x', { a: 1 }), requestHash('POST', '/x', { a: 2 }));
  assert.notEqual(requestHash('POST', '/x', { a: 1 }), requestHash('POST', '/y', { a: 1 }));
  assert.notEqual(requestHash('POST', '/x', { a: 1 }), requestHash('PUT', '/x', { a: 1 }));
});

test('same key + same request runs the work once and replays the stored result', async () => {
  const key = KEY();
  let runs = 0;
  const work = async () => ({ n: ++runs });
  const first = await runIdempotent(db.app, A.ctx, req(key), 'probe.create', work);
  const second = await runIdempotent(db.app, A.ctx, req(key), 'probe.create', work);
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.deepEqual(second.result, first.result);
  assert.equal(runs, 1);
});

test('same key with a different request is rejected, not replayed', async () => {
  const key = KEY();
  await runIdempotent(db.app, A.ctx, req(key, { a: 1 }), 'probe.create', async () => 1);
  await assert.rejects(
    runIdempotent(db.app, A.ctx, req(key, { a: 2 }), 'probe.create', async () => 2),
    (e: unknown) => e instanceof DomainError && e.code === 'IDEMPOTENCY_KEY_REUSED',
  );
});

test('a failed attempt leaves no key behind, so the client can retry the same key', async () => {
  const key = KEY();
  await assert.rejects(
    runIdempotent(db.app, A.ctx, req(key), 'probe.create', async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  const retry = await runIdempotent(db.app, A.ctx, req(key), 'probe.create', async () => 'ok');
  assert.equal(retry.replayed, false);
  assert.equal(retry.result, 'ok');
});

test('concurrent duplicates: the work runs exactly once', async () => {
  const key = KEY();
  let runs = 0;
  const work = async () => {
    await new Promise((r) => setTimeout(r, 30));
    return { n: ++runs };
  };
  const results = await Promise.all(Array.from({ length: 6 }, () => runIdempotent(db.app, A.ctx, req(key), 'probe.create', work)));
  assert.equal(runs, 1);
  assert.equal(results.filter((r) => !r.replayed).length, 1);
});

test('the same key under another scope or another tenant is independent', async () => {
  const B = await seedWorld(db, { code: 'hd2' });
  const key = KEY();
  const a = await runIdempotent(db.app, A.ctx, req(key), 'probe.create', async () => 'a');
  const otherScope = await runIdempotent(db.app, A.ctx, req(key), 'probe.other', async () => 'a2');
  const otherTenant = await runIdempotent(db.app, B.ctx, req(key), 'probe.create', async () => 'b');
  assert.equal(a.replayed || otherScope.replayed || otherTenant.replayed, false);
  assert.equal(otherTenant.result, 'b');
});

test('rate limit: requests beyond the window budget get 429 with Retry-After, in the standard error shape', async () => {
  const pair = await generateKeyPair('RS256');
  const app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    auth: { issuer: 'http://issuer.test', audience: 'agro360-api', keyResolver: pair.publicKey },
    rateLimit: { windowMs: 60_000, max: 5 },
  });
  await app.listen(0);
  const base = (await app.getUrl()).replace('[::1]', 'localhost');
  try {
    const statuses: number[] = [];
    let last: Response | undefined;
    for (let i = 0; i < 8; i++) {
      last = await fetch(`${base}/api/v1/health/live`);
      statuses.push(last.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429]);
    assert.ok(Number(last!.headers.get('retry-after')) > 0);
    assert.equal(((await last!.json()) as { title: string }).title, 'RATE_LIMITED');
  } finally {
    await app.close();
  }
});
