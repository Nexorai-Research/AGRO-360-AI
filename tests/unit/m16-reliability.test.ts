import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import {
  BACKOFF_SECONDS,
  BACKUP_FORMAT,
  DEFAULT_DAYS,
  FLOOR_DAYS,
  MAX_ATTEMPTS,
  backupDrift,
  backupKeyFor,
  blockedBecause,
  checkKey,
  checkUrl,
  decideRun,
  deriveSecret,
  drPassed,
  equalManifests,
  evaluate,
  hashKey,
  ipAllowed,
  validAllowEntry,
  buildOpenApi,
  PUBLIC_ROUTES,
  aliasOf,
  makeKey,
  matchesEvent,
  nextDelaySeconds,
  openBackup,
  parseKey,
  percentile,
  readCounts,
  redact,
  sealBackup,
  sha256,
  sign,
  validPattern,
  verifySignature,
} from '#integration';

// M16 reliability foundation: the pure rules (no database, no network). The database and HTTP behaviour is in tests/integration/m16-reliability.test.ts and apps/api/test/m16-api.test.ts.

const TENANT = '0192a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const NOW = new Date('2026-11-13T10:00:00Z');
const base = { setting: null, defaultIntervalMinutes: 60, lastStartedAt: null, runningNow: false, trigger: 'SCHEDULE' as const, now: NOW };

test('jobs: only an ACTIVE franchise runs anything, not even by hand (CR-022)', () => {
  for (const s of ['DRAFT', 'SUSPENDED', 'TERMINATED', null] as const) {
    assert.deepEqual(decideRun({ ...base, tenantStatus: s }), { run: false, reason: 'FRANCHISE_NOT_ACTIVE' });
    assert.deepEqual(decideRun({ ...base, tenantStatus: s, trigger: 'MANUAL' }), { run: false, reason: 'FRANCHISE_NOT_ACTIVE' });
  }
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE' }), { run: true });
});

test('jobs: not due, disabled, overlapping and the owner running it by hand', () => {
  const ago = (m: number) => new Date(NOW.getTime() - m * 60_000);
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE', lastStartedAt: ago(10) }), { run: false, reason: 'NOT_DUE' });
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE', lastStartedAt: ago(61) }), { run: true });
  assert.deepEqual(
    decideRun({ ...base, tenantStatus: 'ACTIVE', lastStartedAt: ago(10), setting: { enabled: true, intervalMinutes: 5 } }),
    { run: true },
    'the franchise interval wins',
  );
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE', setting: { enabled: false, intervalMinutes: null } }), { run: false, reason: 'JOB_DISABLED' });
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE', runningNow: true }), { run: false, reason: 'ALREADY_RUNNING' });
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE', runningNow: true, trigger: 'MANUAL' }), { run: false, reason: 'ALREADY_RUNNING' });
  // by hand: a disabled job and a job that is not due still run
  assert.deepEqual(
    decideRun({ ...base, tenantStatus: 'ACTIVE', trigger: 'MANUAL', lastStartedAt: ago(1), setting: { enabled: false, intervalMinutes: null } }),
    { run: true },
  );
  // the franchise timer paces its own job
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE', lastStartedAt: ago(1), ignoreInterval: true }), { run: true });
  assert.deepEqual(decideRun({ ...base, tenantStatus: 'ACTIVE', ignoreInterval: true, setting: { enabled: false, intervalMinutes: null } }), {
    run: false,
    reason: 'JOB_DISABLED',
  });
});

test('api keys: the key carries its franchise, only the hash is kept, a wrong shape is refused', () => {
  const k = makeKey(TENANT);
  assert.match(k.key, /^agk_[0-9a-f]{32}_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
  assert.equal(k.hash, hashKey(k.key));
  assert.notEqual(makeKey(TENANT).key, k.key, 'two keys are never equal');
  assert.deepEqual(parseKey(k.key), { tenantId: TENANT, prefix: k.prefix });
  for (const bad of ['', 'agk_x', `${k.key}x`, k.key.replace('agk_', 'xyz_'), k.key.toUpperCase(), ` ${k.key}`]) assert.equal(parseKey(bad), null, bad);
});

test('api keys: revoked, expired and missing scope are refused', () => {
  const ok = { status: 'ACTIVE' as const, expiresAt: null, scopes: ['stock.read'] };
  assert.deepEqual(checkKey(ok, 'stock.read', NOW), { ok: true });
  assert.deepEqual(checkKey(ok, 'sales.read', NOW), { ok: false, code: 'SCOPE_MISSING' });
  assert.deepEqual(checkKey({ ...ok, status: 'REVOKED' }, 'stock.read', NOW), { ok: false, code: 'KEY_REVOKED' });
  assert.deepEqual(checkKey({ ...ok, expiresAt: new Date(NOW.getTime() - 1) }, 'stock.read', NOW), { ok: false, code: 'KEY_EXPIRED' });
  assert.deepEqual(checkKey({ ...ok, expiresAt: new Date(NOW.getTime() + 1000) }, 'stock.read', NOW), { ok: true });
});

test('webhooks: the signing secret is derived (never stored), differs per subscription and version', () => {
  const server = 'x'.repeat(40);
  const a = deriveSecret(server, 'sub-1', 1);
  assert.equal(a, deriveSecret(server, 'sub-1', 1));
  assert.notEqual(a, deriveSecret(server, 'sub-1', 2), 'rotation gives a new secret');
  assert.notEqual(a, deriveSecret(server, 'sub-2', 1));
  assert.notEqual(a, deriveSecret('y'.repeat(40), 'sub-1', 1));
  assert.match(a, /^whsec_/);
});

test('webhooks: a signature verifies, and a changed body, a wrong secret or an old timestamp does not (replay protection)', () => {
  const secret = deriveSecret('x'.repeat(40), 's', 1);
  const body = '{"id":"e1"}';
  const ts = 1_800_000_000;
  const sig = sign(secret, ts, body);
  assert.ok(verifySignature(secret, ts, body, sig, ts + 10));
  assert.ok(!verifySignature(secret, ts, `${body} `, sig, ts + 10), 'body changed');
  assert.ok(!verifySignature('whsec_other', ts, body, sig, ts + 10), 'wrong secret');
  assert.ok(!verifySignature(secret, ts, body, sig, ts + 301), 'older than five minutes');
  assert.ok(!verifySignature(secret, ts, body, sig, ts - 301), 'from the future');
  assert.ok(!verifySignature(secret, ts, body, 'v1=00', ts), 'short signature');
});

test('webhooks: event patterns', () => {
  assert.ok(matchesEvent(['*'], 'sales.invoice.finalized'));
  assert.ok(matchesEvent(['sales.invoice.finalized'], 'sales.invoice.finalized'));
  assert.ok(matchesEvent(['sales.*'], 'sales.invoice.finalized'));
  assert.ok(!matchesEvent(['sales.*'], 'salesforce.x'), 'a prefix ends at the dot');
  assert.ok(!matchesEvent(['sales.invoice'], 'sales.invoice.finalized'), 'no partial name');
  assert.ok(!matchesEvent([], 'a.b'));
  // the events the system really produces are PascalCase names
  assert.ok(matchesEvent(['InvoiceCommitted'], 'InvoiceCommitted'));
  assert.ok(matchesEvent(['Invoice*'], 'InvoiceCancelled'));
  assert.ok(!matchesEvent(['Invoice*'], 'SalesDocumentInvoiced'));
  assert.ok(!matchesEvent(['Invoice'], 'InvoiceCommitted'), 'no partial name without a star');
  for (const p of ['*', 'sales.*', 'a.b.c', 'a', 'InvoiceCommitted', 'Invoice*', 'User_Created']) assert.ok(validPattern(p), p);
  for (const p of ['', 'sales.', '.x', 'a b', 'a.*.b', '**', 'a-b', '*x', 'A**']) assert.ok(!validPattern(p), p);
});

test('webhooks: retries back off, jitter stays within 10 percent, and the sixth failure gives up', () => {
  assert.deepEqual([...BACKOFF_SECONDS], [30, 120, 600, 3600, 21600]);
  assert.equal(MAX_ATTEMPTS, 6);
  assert.equal(nextDelaySeconds(1), 30);
  assert.equal(nextDelaySeconds(2, 1), 132);
  assert.equal(nextDelaySeconds(5), 21600);
  assert.equal(nextDelaySeconds(6), null);
  assert.equal(nextDelaySeconds(0), null);
  assert.equal(nextDelaySeconds(1, 9), 33, 'jitter is capped');
});

test('webhooks: addresses inside the network are refused (SSRF), http only when allowed', () => {
  for (const u of [
    'https://localhost/x',
    'https://127.0.0.1/x',
    'https://10.1.2.3/x',
    'https://172.16.0.1/x',
    'https://172.31.255.1/x',
    'https://192.168.1.1/x',
    'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/x',
    'https://[::1]/x',
    'https://[fd00::1]/x',
    'https://metadata.google.internal/x',
    'https://svc.internal/x',
    'https://a.localhost/x',
    'http://example.com/x',
    'https://user:pw@example.com/x',
    'ftp://example.com/x',
    'not a url',
  ]) {
    assert.equal(checkUrl(u, false).ok, false, u);
  }
  for (const u of ['https://example.com/hook', 'https://hooks.partner.in:8443/a?b=1', 'https://172.32.0.1/x', 'https://8.8.8.8/x'])
    assert.equal(checkUrl(u, false).ok, true, u);
  assert.equal(checkUrl('http://localhost/x', true).ok, true, 'development may use http and localhost');
  assert.equal(checkUrl('http://example.com/x', true).ok, true);
});

test('webhooks: personal and secret fields never leave in the payload, at any depth', () => {
  const out = redact({
    invoiceId: 'i1',
    total: '100.00',
    customer: { id: 'c1', name: 'Ravi', mobile: '9876543210', email: 'a@b.in', address: 'x' },
    lines: [{ sku: 's1', qty: 2, bank_account_no: '123' }],
    apiToken: 'abc',
    note: 'ok',
  }) as Record<string, unknown>;
  assert.deepEqual(out, { invoiceId: 'i1', total: '100.00', customer: { id: 'c1', name: 'Ravi' }, lines: [{ sku: 's1', qty: 2 }], note: 'ok' });
  assert.equal(redact('plain'), 'plain');
  assert.equal(redact(null), null);
});

test('SLO: availability, error budget and the four states', () => {
  assert.equal(evaluate([], 99.5).state, 'NO_DATA');
  assert.equal(evaluate([], 99.5).availability, null, 'no data is not 100 percent');
  const s = (good: number, bad: number) => [...Array(good).fill({ ok: true, latencyMs: 10 }), ...Array(bad).fill({ ok: false, latencyMs: null })];
  const a = evaluate(s(1000, 0), 99.5);
  assert.deepEqual([a.availability, a.state, a.budget, a.budgetLeft], [100, 'MEETING', 5, 5]);
  const b = evaluate(s(996, 4), 99.5); // 99.6 percent, 4 of 5 allowed bad samples used: exactly 80 percent
  assert.equal(b.availability, 99.6);
  assert.equal(b.state, 'MEETING');
  const c = evaluate(s(995, 5), 99.5); // 99.5 percent: meets the objective, all of the budget is gone
  assert.equal(c.state, 'AT_RISK');
  assert.equal(c.budgetLeft, 0);
  const d = evaluate(s(99, 1), 99.5);
  assert.equal(d.state, 'BREACHED');
  assert.equal(evaluate(s(10, 1), 100).state, 'BREACHED', 'a 100 percent objective has no budget');
  assert.equal(evaluate(s(10, 0), 100).state, 'MEETING');
});

test('SLO: the 95th percentile of latency', () => {
  assert.equal(percentile([], 95), null);
  assert.equal(percentile([5], 95), 5);
  assert.equal(
    percentile(
      Array.from({ length: 100 }, (_, i) => i + 1),
      95,
    ),
    95,
  );
  assert.equal(percentile([30, 10, 20], 50), 20, 'unsorted input');
});

const key = backupKeyFor('s'.repeat(40), TENANT);
function file(tables: Record<string, unknown[]>, over: { tenant?: string; trailer?: Record<string, number>; format?: string } = {}): Buffer {
  const lines = [JSON.stringify({ $header: { format: over.format ?? BACKUP_FORMAT, tenantId: over.tenant ?? TENANT } })];
  const manifest: Record<string, number> = {};
  for (const [t, rows] of Object.entries(tables)) {
    lines.push(JSON.stringify({ $table: t }));
    for (const r of rows) lines.push(JSON.stringify(r));
    manifest[t] = rows.length;
  }
  lines.push(JSON.stringify({ $trailer: over.trailer ?? manifest }));
  return Buffer.from(`${lines.join('\n')}\n`);
}

test('backup: sealed with the franchise key it opens; another key, a changed byte or a plain file does not', () => {
  const plain = file({ 'a.t': [{ id: 1 }, { id: 2 }] });
  const sealed = sealBackup(plain, key);
  assert.deepEqual(openBackup(sealed, key), plain);
  assert.notDeepEqual(sealed.subarray(0, 64), plain.subarray(0, 64));
  assert.ok(!sealed.includes('"id"'), 'the contents are not readable in the file');
  assert.throws(() => openBackup(sealed, backupKeyFor('s'.repeat(40), '0192a1b2-0000-7000-8000-000000000000')), 'another franchise key');
  assert.throws(() => openBackup(sealed, backupKeyFor('t'.repeat(40), TENANT)), 'another server secret');
  const flipped = Buffer.from(sealed);
  flipped[flipped.length - 5] = (flipped[flipped.length - 5]! ^ 1) & 0xff;
  assert.throws(() => openBackup(flipped, key), 'a changed byte is detected');
  assert.throws(() => openBackup(gzipSync(plain), key), /not a backup file/);
  assert.notDeepEqual(sealBackup(plain, key), sealed, 'a new nonce every time');
  assert.equal(sha256(sealed).length, 64);
});

test('backup: the row counts are read from the file itself, and a damaged file is not well formed', () => {
  const ok = readCounts(file({ 'a.t': [{ id: 1 }, { id: 2 }], 'b.u': [] }));
  assert.deepEqual(ok, { tenantId: TENANT, counts: { 'a.t': 2, 'b.u': 0 }, trailer: { 'a.t': 2, 'b.u': 0 }, wellFormed: true });
  assert.equal(readCounts(file({ 'a.t': [{ id: 1 }] }, { format: 'other' })).wellFormed, false);
  assert.equal(readCounts(Buffer.from('{"$header":{"format":"agro360-tenant-backup-1"}}\n')).wellFormed, false, 'no trailer');
  assert.equal(readCounts(Buffer.from(`${JSON.stringify({ $header: { format: BACKUP_FORMAT } })}\nnot json\n`)).wellFormed, false);
  assert.equal(readCounts(Buffer.from(`${JSON.stringify({ $header: { format: BACKUP_FORMAT } })}\n{"id":1}\n`)).wellFormed, false, 'a row before any table');
});

test('backup: manifests compare exactly, and drift lists only tables that differ', () => {
  assert.ok(equalManifests({ a: 1, b: 2 }, { b: 2, a: 1 }));
  assert.ok(!equalManifests({ a: 1 }, { a: 1, b: 0 }), 'a missing table is a difference');
  assert.ok(!equalManifests({ a: 1 }, { a: 2 }));
  assert.deepEqual(backupDrift({ a: 1, b: 2, c: 3 }, { a: 1, b: 5, d: 1 }), [
    { table: 'b', backup: 2, live: 5 },
    { table: 'c', backup: 3, live: 0 },
    { table: 'd', backup: 0, live: 1 },
  ]);
});

test('DR exercise: passes only when both the time and the data loss are within the targets', () => {
  const t = { rtoTarget: 60, rpoTarget: 15 };
  assert.ok(drPassed({ ...t, rtoActual: 60, rpoActual: 15 }));
  assert.ok(!drPassed({ ...t, rtoActual: 61, rpoActual: 0 }));
  assert.ok(!drPassed({ ...t, rtoActual: 0, rpoActual: 16 }));
});

test('retention: every class has a default at or above its floor; deletion is blocked by a hold or by money owed', () => {
  for (const [c, d] of Object.entries(DEFAULT_DAYS)) assert.ok(d >= FLOOR_DAYS[c as keyof typeof FLOOR_DAYS], c);
  assert.equal(blockedBecause({ legalHold: true, outstandingPaise: 0n }), 'LEGAL_HOLD');
  assert.equal(blockedBecause({ legalHold: true, outstandingPaise: 5n }), 'LEGAL_HOLD', 'the hold is named first');
  assert.equal(blockedBecause({ legalHold: false, outstandingPaise: 5n }), 'OPEN_BALANCE');
  assert.equal(blockedBecause({ legalHold: false, outstandingPaise: 0n }), null);
});

test('api keys: an IP allowlist accepts addresses and IPv4 ranges only, and matches them exactly', () => {
  for (const e of ['203.0.113.7', '203.0.113.0/24', '0.0.0.0/0', '10.0.0.1/32', '2001:db8::1', '::1']) assert.ok(validAllowEntry(e), e);
  for (const e of ['', '999.1.1.1', '1.2.3', '1.2.3.4/33', '1.2.3.4/', '1.2.3.4/24/1', 'localhost', 'a.b.c.d', '2001:db8::/32'])
    assert.ok(!validAllowEntry(e), e);
  assert.ok(ipAllowed('1.2.3.4', null), 'no list means anywhere');
  assert.ok(ipAllowed(undefined, []), 'an empty list means anywhere');
  assert.ok(!ipAllowed(undefined, ['1.2.3.4']), 'an unknown address is not allowed by a list');
  assert.ok(ipAllowed('203.0.113.99', ['203.0.113.0/24']));
  assert.ok(!ipAllowed('203.0.114.1', ['203.0.113.0/24']));
  assert.ok(ipAllowed('10.1.2.3', ['192.168.0.1', '10.0.0.0/8']));
  assert.ok(ipAllowed('::ffff:203.0.113.5', ['203.0.113.0/24']), 'an IPv4 address seen through IPv6 is unwrapped');
  assert.ok(ipAllowed('8.8.8.8', ['0.0.0.0/0']));
  assert.ok(ipAllowed('2001:DB8::1', ['2001:db8::1']), 'IPv6 matches exactly, ignoring case');
  assert.ok(!ipAllowed('2001:db8::2', ['2001:db8::1']));
  assert.ok(!ipAllowed('1.2.3.4', ['1.2.3.5/32']));
});

test('OpenAPI: generated from the route table, every route has its scope, a 401 and a 429', () => {
  const doc = buildOpenApi('9.9.9') as {
    openapi: string;
    info: { version: string };
    paths: Record<string, { get: { security: Record<string, string[]>[]; responses: Record<string, unknown> } }>;
  };
  assert.equal(doc.openapi, '3.0.3');
  assert.equal(doc.info.version, '9.9.9');
  assert.deepEqual(
    Object.keys(doc.paths).sort(),
    Object.values(PUBLIC_ROUTES)
      .map((r) => r.path)
      .sort(),
  );
  for (const r of Object.values(PUBLIC_ROUTES)) {
    assert.deepEqual(doc.paths[r.path]!.get.security, [{ ApiKey: [r.scope] }]);
    assert.ok('429' in doc.paths[r.path]!.get.responses && '401' in doc.paths[r.path]!.get.responses);
  }
});

test('webhooks: the friendly event names from the use case map to the real ones, both ways', () => {
  assert.ok(matchesEvent(['invoice.finalized'], 'InvoiceCommitted'));
  assert.ok(matchesEvent(['receipt.created'], 'CustomerPaymentReceived'));
  assert.ok(!matchesEvent(['invoice.finalized'], 'InvoiceCancelled'));
  assert.equal(aliasOf('LowStockRaised'), 'stock.low');
  assert.equal(aliasOf('SomethingElse'), null);
});
