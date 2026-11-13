import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import {
  checkRelease as serverCheckRelease,
  classify,
  compareVersions,
  decodeCursor,
  encodeCursor,
  makeGrant,
  makeManifest,
  opProblem,
  permissionsHash,
  signingKeys,
  tooOld,
  validVersion,
} from '#integration';

// M16 slice 2: the pure rules of sync and signing, and the offline client (journal, sync loop, encryption, grant and update checks, service-worker policy) on an in-memory store.
// @ts-expect-error plain browser modules without types
const { createJournal } = (await import('../../apps/web/src/offline/journal.js')) as any;
// @ts-expect-error plain browser module without types
const { memoryStore } = (await import('../../apps/web/src/offline/store.js')) as any;
// @ts-expect-error plain browser module without types
const { runSync, pullAll, backoffMs, reconcileSending } = (await import('../../apps/web/src/offline/sync.js')) as any;
// @ts-expect-error plain browser module without types
const { unlockStore } = (await import('../../apps/web/src/offline/crypto.js')) as any;
// @ts-expect-error plain browser module without types
const { checkOfflineGrant, checkRelease, sha256Hex } = (await import('../../apps/web/src/offline/grant.js')) as any;
// @ts-expect-error classic script that only sets a global
await import('../../apps/web/src/offline/sw-policy.js');
const SW = (globalThis as any).A360SW as { strategyFor(u: string, m: string, o: string, mode?: string): string };
void webcrypto;

const OP = (n: number) => `device-0001-${String(n).padStart(8, '0')}-aaaa`;

// ---- server-side rules ---------------------------------------------------------------------------------------------------------------------------------------------------
test('sync: a refusal that depends on the server state is a conflict for a person; one that can never succeed is rejected', () => {
  for (const c of ['STOCK_INSUFFICIENT', 'PERIOD_LOCKED', 'DUPLICATE', 'CREDIT_LIMIT_EXCEEDED', 'UNEXPECTED', 'NOT_FOUND'])
    assert.deepEqual(classify(c), { status: 'CONFLICT', policy: 'MANUAL_REVIEW' }, c);
  for (const c of ['VALIDATION_FAILED', 'VALIDATION', 'FORBIDDEN', 'UNKNOWN_KIND', 'OP_ID_REUSED'])
    assert.deepEqual(classify(c), { status: 'REJECTED', policy: 'REJECT' }, c);
});

test('sync: versions compare numerically and an old or unknown app version is refused only when a minimum is set', () => {
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('0.9.9', '1.0.0'), -1);
  assert.ok(validVersion('10.20.30') && !validVersion('1.2') && !validVersion('v1.2.3') && !validVersion('1.2.3-beta'));
  assert.ok(!tooOld('1.0.0', '0.0.0') && !tooOld(undefined, '0.0.0'), 'no minimum: anything goes');
  assert.ok(tooOld('1.3.9', '1.4.0') && tooOld(undefined, '1.4.0') && tooOld('garbage', '1.4.0'));
  assert.ok(!tooOld('1.4.0', '1.4.0') && !tooOld('2.0.0', '1.4.0'));
});

test('sync: an operation is checked for shape before it reaches any module', () => {
  const good = { clientOpId: OP(1), seq: 0, kind: 'SALE_INVOICE', payload: {}, createdAt: '2026-11-13T10:00:00Z' };
  assert.equal(opProblem(good), null);
  for (const [bad, why] of [
    [{ ...good, clientOpId: 'short' }, 'clientOpId'],
    [{ ...good, seq: -1 }, 'seq'],
    [{ ...good, seq: 1.5 }, 'seq'],
    [{ ...good, kind: 'sale' }, 'kind'],
    [{ ...good, payload: [] }, 'payload'],
    [{ ...good, payload: { x: 'y'.repeat(300_000) } }, '256 KB'],
    [{ ...good, createdAt: 'yesterday' }, 'createdAt'],
    [null, 'object'],
  ] as const)
    assert.match(opProblem(bad) ?? '', new RegExp(why), why);
});

test('sync: the pull cursor keeps microseconds and refuses anything the server did not give out', () => {
  const at = '2026-11-13 10:00:00.123456+00';
  const id = '0192a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  assert.deepEqual(decodeCursor(encodeCursor(at, id)), { at, id });
  for (const bad of [undefined, '', 'x', Buffer.from('nope|nope').toString('base64url'), Buffer.from(`2026-11-13 10:00:00|short`).toString('base64url')])
    assert.equal(decodeCursor(bad), null);
});

test('signing: a grant verifies on the device, and a changed byte, another device or the expiry is refused', async () => {
  const keys = signingKeys('s'.repeat(40));
  assert.equal(signingKeys('s'.repeat(40)).publicKey, keys.publicKey, 'the same secret gives the same key');
  assert.notEqual(signingKeys('t'.repeat(40)).publicKey, keys.publicKey);
  const now = new Date('2026-11-13T10:00:00Z');
  const g = makeGrant(keys, {
    tenantId: 't',
    userId: 'u',
    deviceId: 'device-0001',
    permissionsHash: permissionsHash(['b', 'a']),
    issuedAt: now.toISOString(),
    expiresAt: '2026-11-16T10:00:00.000Z',
  });
  assert.equal(permissionsHash(['a', 'b']), permissionsHash(['b', 'a']), 'order does not matter');
  const ok = await checkOfflineGrant({ publicKey: keys.publicKey, ...g, deviceId: 'device-0001', now });
  assert.equal(ok.ok, true);
  assert.equal(ok.hoursLeft, 72);
  assert.deepEqual(await checkOfflineGrant({ publicKey: keys.publicKey, ...g, deviceId: 'device-0002', now }), { ok: false, reason: 'WRONG_DEVICE' });
  assert.deepEqual(await checkOfflineGrant({ publicKey: keys.publicKey, ...g, deviceId: 'device-0001', now: new Date('2026-11-16T10:00:01Z') }), {
    ok: false,
    reason: 'EXPIRED',
  });
  assert.deepEqual(
    await checkOfflineGrant({ publicKey: keys.publicKey, grant: g.grant.replace('"u"', '"admin"'), signature: g.signature, deviceId: 'device-0001', now }),
    { ok: false, reason: 'BAD_SIGNATURE' },
  );
  assert.deepEqual(
    await checkOfflineGrant({ publicKey: signingKeys('t'.repeat(40)).publicKey, ...g, deviceId: 'device-0001', now }),
    { ok: false, reason: 'BAD_SIGNATURE' },
    'another server key',
  );
});

test('signing: an update installs only when the signature is ours, the file matches its checksum and the version is newer', async () => {
  const keys = signingKeys('s'.repeat(40));
  const file = new TextEncoder().encode('the application bundle');
  const sha = createHash('sha256').update(file).digest('hex');
  assert.equal(await sha256Hex(file), sha);
  const manifest = makeManifest({
    platform: 'ANDROID',
    version: '1.5.0',
    sha256: sha,
    url: 'https://updates.example.com/a.apk',
    notes: null,
    publishedAt: '2026-11-13T00:00:00Z',
  });
  const signature = keys.sign(manifest);
  const base = { publicKey: keys.publicKey, manifest, signature, fileBytes: file, currentVersion: '1.4.0' };
  assert.equal((await checkRelease(base)).ok, true);
  assert.deepEqual(await checkRelease({ ...base, fileBytes: new TextEncoder().encode('tampered bundle') }), { ok: false, reason: 'CHECKSUM_MISMATCH' });
  assert.deepEqual(await checkRelease({ ...base, manifest: manifest.replace('1.5.0', '9.9.9') }), { ok: false, reason: 'BAD_SIGNATURE' });
  assert.deepEqual(await checkRelease({ ...base, currentVersion: '1.5.0' }), { ok: false, reason: 'NOT_NEWER' });
  assert.deepEqual(await checkRelease({ ...base, currentVersion: '1.10.0' }), { ok: false, reason: 'NOT_NEWER' });
  assert.deepEqual(serverCheckRelease(keys.publicKey, manifest, signature, sha), { ok: true });
  assert.equal(serverCheckRelease(keys.publicKey, manifest, signature, 'f'.repeat(64)).reason, 'CHECKSUM_MISMATCH');
});

// ---- the offline client --------------------------------------------------------------------------------------------------------------------------------------------------
function fakeServer() {
  const seen = new Map<string, any>();
  const log: any[] = [];
  let down = false;
  let lostAnswer = false;
  const handle = (op: any) => {
    if (seen.has(op.clientOpId)) return { ...seen.get(op.clientOpId), replayed: true };
    let r: any;
    if (op.payload.conflict)
      r = { clientOpId: op.clientOpId, status: 'CONFLICT', error: { code: 'STOCK_INSUFFICIENT', message: 'not enough' }, conflictId: `c-${op.seq}` };
    else if (op.payload.reject) r = { clientOpId: op.clientOpId, status: 'REJECTED', error: { code: 'VALIDATION_FAILED', message: 'bad' } };
    else r = { clientOpId: op.clientOpId, status: 'APPLIED', result: { number: `INV-${seen.size + 1}` } };
    seen.set(op.clientOpId, r);
    return { ...r, replayed: false };
  };
  return {
    seen,
    log,
    setDown: (v: boolean) => (down = v),
    loseNextAnswer: () => (lostAnswer = true),
    transport: {
      async push(body: any) {
        if (down) throw new Error('network down');
        log.push(body);
        const results = body.ops.map(handle);
        if (lostAnswer) {
          lostAnswer = false;
          throw new Error('connection reset');
        }
        return { results };
      },
      async status(body: any) {
        if (down) throw new Error('network down');
        return { items: body.clientOpIds.filter((i: string) => seen.has(i)).map((i: string) => seen.get(i)) };
      },
      async pull() {
        return { items: [], cursor: null, more: false };
      },
    },
  };
}
const newJournal = (store = memoryStore(), deviceId = 'device-0001') => {
  let n = 0;
  return createJournal({ store, deviceId, newId: () => `id${String(++n).padStart(8, '0')}`, now: () => new Date('2026-11-13T10:00:00Z') });
};

test('journal: work is written first, in order, with a provisional number, and survives a restart', async () => {
  const store = memoryStore();
  const j = newJournal(store);
  const a = await j.append('SALE_INVOICE', { total: 100 });
  const b = await j.append('SALE_INVOICE', { total: 200 });
  assert.deepEqual([a.seq, b.seq, a.state], [1, 2, 'PENDING']);
  assert.match(a.localNumber, /^OFF-DEVI-00001$/);
  assert.notEqual(a.clientOpId, b.clientOpId);
  const again = createJournal({ store, deviceId: 'device-0001' }); // the app was closed and opened again
  assert.deepEqual(
    (await again.all()).map((o: any) => o.seq),
    [1, 2],
  );
  assert.deepEqual(await again.pendingInfo(), { count: 2, oldestAt: '2026-11-13T10:00:00.000Z' });
  const c = await again.append('SALE_INVOICE', {});
  assert.equal(c.seq, 3, 'the counter continues, ids are never reused');
});

test('sync loop: pending work is sent in order; applied, conflict and rejected are recorded as the server said; a resend changes nothing', async () => {
  const j = newJournal();
  const s = fakeServer();
  const ok = await j.append('SALE_INVOICE', { total: 1 });
  const cf = await j.append('SALE_INVOICE', { conflict: true });
  const rj = await j.append('SALE_INVOICE', { reject: true });
  const r = await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0' });
  assert.deepEqual([r.sent, r.applied, r.conflicts, r.rejected, r.offline], [3, 1, 1, 1, false]);
  assert.equal((await j.get(ok.clientOpId)).state, 'APPLIED');
  assert.equal((await j.get(ok.clientOpId)).result.number, 'INV-1');
  const c = await j.get(cf.clientOpId);
  assert.deepEqual([c.state, c.conflictId, c.error.code], ['CONFLICT', 'c-2', 'STOCK_INSUFFICIENT']);
  assert.equal((await j.get(rj.clientOpId)).state, 'REJECTED');
  assert.deepEqual(
    s.log[0].ops.map((o: any) => o.seq),
    [1, 2, 3],
  );
  assert.equal(s.log[0].appVersion, '1.0.0');
  assert.equal(s.log[0].pending.count, 3);
  assert.equal((await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0' })).sent, 0, 'nothing left to send');
});

test('sync loop: no network keeps the work; a lost answer is asked about, not assumed, and nothing is booked twice', async () => {
  const j = newJournal();
  const s = fakeServer();
  const a = await j.append('SALE_INVOICE', { total: 1 });
  s.setDown(true);
  const down = await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0', failures: 2 });
  assert.deepEqual([down.offline, down.failures, down.sent], [true, 3, 0]);
  assert.equal((await j.get(a.clientOpId)).state, 'SENDING', 'no answer: it is asked about next time, never assumed either way');
  s.setDown(false);
  s.loseNextAnswer(); // the server applies it, the answer never arrives
  const lost = await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0' });
  assert.equal(lost.offline, true);
  assert.equal((await j.get(a.clientOpId)).state, 'SENDING', 'the device does not know, so it does not claim');
  assert.equal(s.seen.size, 1);
  const next = await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0' });
  assert.equal(next.offline, false);
  assert.equal((await j.get(a.clientOpId)).state, 'APPLIED', 'the server was asked and said it was applied');
  assert.equal(s.seen.size, 1, 'still one sale on the server');
  // an operation the server never saw goes back to PENDING and is sent
  const b = await j.append('SALE_INVOICE', { total: 2 });
  await j.update(b.clientOpId, { state: 'SENDING' });
  assert.equal(await reconcileSending(j, s.transport), 0);
  assert.equal((await j.get(b.clientOpId)).state, 'PENDING');
});

test('sync loop: an app that is too old gets UPGRADE_REQUIRED and keeps all its work', async () => {
  const j = newJournal();
  const a = await j.append('SALE_INVOICE', {});
  const transport = {
    async push() {
      throw Object.assign(new Error('upgrade'), { code: 'UPGRADE_REQUIRED' });
    },
    async status() {
      return { items: [] };
    },
  };
  await assert.rejects(runSync({ journal: j, transport, appVersion: '0.1.0' }), (e: any) => e.code === 'UPGRADE_REQUIRED');
  assert.equal((await j.get(a.clientOpId)).state, 'PENDING');
});

test('sync loop: batches, backoff and recovery of a failed operation by writing a new one', async () => {
  const j = newJournal();
  const s = fakeServer();
  for (let i = 0; i < 5; i++) await j.append('SALE_INVOICE', { i });
  const r = await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0', batch: 2 });
  assert.deepEqual([r.sent, r.applied, s.log.length], [5, 5, 3], 'three pushes of 2, 2 and 1');
  assert.deepEqual([backoffMs(0), backoffMs(1), backoffMs(2), backoffMs(3), backoffMs(30)], [0, 5000, 10000, 20000, 900000]);
  const bad = await j.append('SALE_INVOICE', { reject: true });
  await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0' });
  await assert.rejects(j.supersede((await j.append('SALE_INVOICE', {})).clientOpId, 'SALE_INVOICE', {}), /only a rejected or conflicting/);
  const fixed = await j.supersede(bad.clientOpId, 'SALE_INVOICE', { total: 10 });
  assert.equal(fixed.replaces, bad.clientOpId);
  assert.equal(fixed.localNumber, bad.localNumber, 'the receipt number the customer holds is kept');
  assert.equal((await j.get(bad.clientOpId)).error.superseded, fixed.clientOpId);
  await runSync({ journal: j, transport: s.transport, appVersion: '1.0.0' });
  assert.equal((await j.get(fixed.clientOpId)).state, 'APPLIED');
});

test('pull: pages are applied before the cursor moves, so a crash while applying repeats the page instead of skipping it', async () => {
  const store = memoryStore();
  const pages = [
    { items: [{ id: 1 }, { id: 2 }], cursor: 'c1', more: true },
    { items: [{ id: 3 }], cursor: 'c2', more: false },
  ];
  let i = 0;
  const asked: any[] = [];
  const transport = {
    async pull(p: any) {
      asked.push(p.cursor ?? null);
      return pages[i++]!;
    },
  };
  const got: number[] = [];
  const n = await pullAll({ store, transport, entity: 'products', deviceId: 'd', apply: async (items: any[]) => void got.push(...items.map((x) => x.id)) });
  assert.deepEqual([n, got, asked], [3, [1, 2, 3], [null, 'c1']]);
  assert.equal((await store.get('cursor:products')).cursor, 'c2');
  // a crash while applying page 2: the cursor stays at c1
  const store2 = memoryStore();
  i = 0;
  await assert.rejects(
    pullAll({
      store: store2,
      transport,
      entity: 'products',
      deviceId: 'd',
      apply: async (items: any[]) => {
        if (items[0].id === 3) throw new Error('disk full');
      },
    }),
    /disk full/,
  );
  assert.equal((await store2.get('cursor:products')).cursor, 'c1');
});

test('encrypted local store: nothing readable without the PIN, a wrong PIN is refused, a changed byte is detected', async () => {
  const raw = memoryStore();
  const s = await unlockStore(raw, '482913', 1000);
  await s.put('op:000000000001', { payload: { customer: 'Ramesh Patil', mobile: '9876543210' } });
  const stored = JSON.stringify(await raw.list(''));
  assert.ok(!stored.includes('Ramesh') && !stored.includes('9876543210'), 'the stored value is sealed');
  assert.ok(!stored.includes('482913'), 'the PIN is not stored');
  const again = await unlockStore(raw, '482913', 1000);
  assert.equal((await again.get('op:000000000001')).payload.customer, 'Ramesh Patil');
  assert.deepEqual(
    (await again.list('op:')).map(([k]: any) => k),
    ['op:000000000001'],
  );
  await assert.rejects(unlockStore(raw, '000000', 1000), (e: any) => e.code === 'WRONG_PIN');
  const v = await raw.get('op:000000000001');
  await raw.put('op:000000000001', { ...v, ct: v.ct.slice(0, -4) + (v.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA') });
  await assert.rejects(again.get('op:000000000001'));
});

test('service worker policy: only the app own GET files are cached; the API, other origins and writes are never touched', () => {
  const o = 'https://app.example.com';
  assert.equal(SW.strategyFor(`${o}/src/main.js`, 'GET', o), 'static');
  assert.equal(SW.strategyFor(`${o}/index.html`, 'GET', o), 'static');
  assert.equal(SW.strategyFor(`${o}/orders/today`, 'GET', o, 'navigate'), 'shell');
  assert.equal(SW.strategyFor(`${o}/api/v1/products`, 'GET', o), 'bypass');
  assert.equal(SW.strategyFor(`${o}/api/v1/products`, 'GET', o, 'navigate'), 'bypass');
  assert.equal(SW.strategyFor(`${o}/realms/agro360/protocol/openid-connect/token`, 'GET', o), 'bypass');
  assert.equal(SW.strategyFor(`https://cdn.example.net/x.js`, 'GET', o), 'bypass');
  assert.equal(SW.strategyFor(`${o}/src/main.js`, 'POST', o), 'bypass');
  assert.equal(SW.strategyFor(`${o}/other.bin`, 'GET', o), 'bypass');
});
