import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MANIFESTS,
  ProviderError,
  breakerMinutes,
  canMovePayment,
  certify,
  checkAmount,
  checkReading,
  circuitOpen,
  convertUnit,
  diffLine,
  executeWithPolicy,
  isUnit,
  labelState,
  manifestProblems,
  matchFeedLine,
  matchSettlement,
  missingInProvider,
  parseFeed,
  providerRefFor,
  refundAllowed,
  sandboxProvider,
  touchesRegulated,
  upiLink,
} from '#integration';
import type { ConnectorAdapter, KnownProduct, Manifest } from '#integration';

// M16 slice 3: the pure rules of the connector framework, payments, catalogue feeds and devices.
const sandbox = MANIFESTS.find((m) => m.key === 'sandbox-pay')!;
const ctx = (ref = 'a360_x') => ({ providerRef: ref, config: {}, credentialRef: null, environment: 'SANDBOX' as const, timeoutMs: 1000, tenantId: 't' });
const noSleep = { maxAttempts: 3, sleep: async () => undefined, jitter: () => 0 };

test('manifests: every connector in the catalogue is complete, and a call that leaves the system must be repeatable', () => {
  for (const m of MANIFESTS) assert.deepEqual(manifestProblems(m), [], m.key);
  assert.deepEqual(new Set(MANIFESTS.map((m) => m.key)).size, MANIFESTS.length, 'keys are unique');
  const bad: Manifest = { ...sandbox, key: 'X', timeoutMs: 10, maxAttempts: 9, operations: [], idempotent: false, supportOwner: ' ' };
  assert.deepEqual(
    manifestProblems(bad).map((p) => p.split(' ')[0]),
    ['key', 'operations', 'timeoutMs', 'maxAttempts', 'supportOwner', 'idempotent'],
  );
  assert.ok(MANIFESTS.every((m) => m.local || m.idempotent));
});

test('framework: the provider reference is the same for the same logical call and differs otherwise', () => {
  const a = providerRefFor('conn-1', 'createIntent', 'key-0001');
  assert.equal(a, providerRefFor('conn-1', 'createIntent', 'key-0001'));
  for (const other of [
    providerRefFor('conn-2', 'createIntent', 'key-0001'),
    providerRefFor('conn-1', 'refund', 'key-0001'),
    providerRefFor('conn-1', 'createIntent', 'key-0002'),
  ])
    assert.notEqual(a, other);
  assert.match(a, /^a360_[0-9a-f]{32}$/);
});

test('framework: transient failures retry with doubling waits, a timeout is unknown, a refusal is final, exhausting retries is dead', async () => {
  const waits: number[] = [];
  const mk = (errs: ProviderError[]): ConnectorAdapter => ({
    async call() {
      const e = errs.shift();
      if (e) throw e;
      return { ok: true };
    },
  });
  const t5 = () => new ProviderError('HTTP_503', 'down', { retryable: true });
  const sleep = async (ms: number) => void waits.push(ms);
  const ok = await executeWithPolicy(mk([t5(), t5()]), 'op', {}, ctx(), { maxAttempts: 3, sleep, jitter: () => 0 });
  assert.deepEqual([ok.status, ok.attempts, waits], ['SUCCEEDED', 3, [500, 1000]]);
  waits.length = 0;
  const dead = await executeWithPolicy(mk([t5(), t5(), t5()]), 'op', {}, ctx(), { maxAttempts: 3, sleep, jitter: () => 1 });
  assert.deepEqual([dead.status, dead.attempts, waits], ['DEAD', 3, [600, 1200]]);
  assert.equal((await executeWithPolicy(mk([new ProviderError('TIMEOUT', 'slow', { unknown: true })]), 'op', {}, ctx(), noSleep)).status, 'UNKNOWN');
  const no = await executeWithPolicy(mk([new ProviderError('REJECTED', 'no')]), 'op', {}, ctx(), noSleep);
  assert.deepEqual([no.status, no.attempts], ['FAILED', 1]);
  const weird = await executeWithPolicy({ call: async () => Promise.reject(new Error('socket hang up')) }, 'op', {}, ctx(), noSleep);
  assert.equal(weird.status, 'UNKNOWN', 'an error that is not ours is treated as unknown, never as a clean failure');
});

test('framework: the circuit breaker opens after five failures in a row and stays open for 1, 2, 4 ... up to 15 minutes', () => {
  assert.deepEqual([1, 4, 5, 6, 7, 8, 9, 10, 30].map(breakerMinutes), [0, 0, 1, 2, 4, 8, 15, 15, 15]);
  const now = new Date('2026-11-13T10:00:00Z');
  assert.ok(circuitOpen(new Date('2026-11-13T10:00:01Z'), now));
  assert.ok(!circuitOpen(new Date('2026-11-13T10:00:00Z'), now) && !circuitOpen(null, now));
});

test('certification: the sandbox adapter passes every scenario; an adapter that processes a repeat twice, or retries a refusal, fails', async () => {
  const good = await certify(sandbox, 'createIntent', { amount: '10.00' }, () => {
    const s = sandboxProvider();
    return { adapter: s.adapter, harness: s.harness };
  });
  assert.equal(good.passed, true, JSON.stringify(good.scenarios.filter((s) => !s.ok)));
  assert.equal(good.scenarios.length, 7);
  const sloppy = await certify(sandbox, 'createIntent', {}, () => {
    let processed = 0;
    let mode = 'NONE';
    const adapter: ConnectorAdapter = {
      async call() {
        if (mode === 'TIMEOUT') throw new ProviderError('TIMEOUT', 'x', { unknown: true });
        if (mode === 'REJECT') throw new ProviderError('REJECTED', 'x', { retryable: true }); // wrongly retryable
        if (mode === 'ALWAYS_5XX') throw new ProviderError('HTTP_503', 'x', { retryable: true });
        processed++; // no memory of the reference: a repeat is processed again
        return {};
      },
    };
    return { adapter, harness: { set: (m) => void (mode = m), processed: () => processed } };
  });
  assert.equal(sloppy.passed, false);
  const failed = sloppy.scenarios.filter((s) => !s.ok).map((s) => s.name);
  assert.ok(failed.some((n) => /same call twice/.test(n)) && failed.some((n) => /refusal is final/.test(n)), failed.join('; '));
});

test('payments: amounts are rupees with two decimals within the UPI ceiling', () => {
  assert.deepEqual(checkAmount('100'), { ok: true, amount: '100.00' });
  assert.deepEqual(checkAmount(250.5), { ok: true, amount: '250.50' });
  assert.deepEqual(checkAmount('200000'), { ok: true, amount: '200000.00' });
  for (const bad of ['0', '0.00', '-5', '1.234', 'abc', '', '200000.01', '1e5', null, undefined, {}]) assert.equal(checkAmount(bad).ok, false, String(bad));
});

test('payments: the UPI link carries payee, amount, currency and our reference', () => {
  const u = new URL(upiLink({ vpa: 'shop@okbank', payeeName: 'Patil Agro Centre', amount: '1250.00', reference: 'PAY123ABC' }));
  assert.equal(u.protocol, 'upi:');
  assert.deepEqual(
    [u.searchParams.get('pa'), u.searchParams.get('am'), u.searchParams.get('cu'), u.searchParams.get('tr'), u.searchParams.get('pn')],
    ['shop@okbank', '1250.00', 'INR', 'PAY123ABC', 'Patil Agro Centre'],
  );
});

test('payments: a captured payment never goes back; late money on a closed request is accepted; unknown can resolve either way', () => {
  assert.ok(
    canMovePayment('PENDING', 'CAPTURED') &&
      canMovePayment('UNKNOWN', 'CAPTURED') &&
      canMovePayment('UNKNOWN', 'FAILED') &&
      canMovePayment('UNKNOWN', 'PENDING'),
  );
  assert.ok(canMovePayment('EXPIRED', 'CAPTURED') && canMovePayment('CANCELLED', 'CAPTURED'), 'late money is shown, not ignored');
  assert.ok(!canMovePayment('CAPTURED', 'FAILED') && !canMovePayment('CAPTURED', 'PENDING') && !canMovePayment('FAILED', 'CAPTURED'));
  assert.ok(canMovePayment('CAPTURED', 'CAPTURED'), 'the same state again is not a change');
});

test('reconciliation: matched, missing in system, amount mismatch, fee difference, and a wrong net', () => {
  const ours = { id: 'i1', providerRef: 'p1', amount: '1000.00', fee: '20.00' };
  assert.equal(matchSettlement({ providerRef: 'p1', amount: '1000.00', fee: '20.00', net: '980.00' }, ours), 'MATCHED');
  assert.equal(
    matchSettlement({ providerRef: 'p1', amount: '1000.00', fee: '20.00', net: '980.00' }, { ...ours, fee: null }),
    'MATCHED',
    'no fee recorded on our side: the provider fee is accepted',
  );
  assert.equal(matchSettlement({ providerRef: 'p9', amount: '1.00', fee: '0', net: '1.00' }, undefined), 'MISSING_IN_SYSTEM');
  assert.equal(matchSettlement({ providerRef: 'p1', amount: '900.00', fee: '20.00', net: '880.00' }, ours), 'AMOUNT_MISMATCH');
  assert.equal(matchSettlement({ providerRef: 'p1', amount: '1000.00', fee: '25.00', net: '975.00' }, ours), 'FEE_DIFFERENCE');
  assert.equal(matchSettlement({ providerRef: 'p1', amount: '1000.00', fee: '20.00', net: '990.00' }, ours), 'AMOUNT_MISMATCH', 'the net does not add up');
  const now = new Date('2026-11-13T00:00:00Z');
  const cap = (id: string, days: number) => ({
    id,
    providerRef: `r-${id}`,
    amount: '5.00',
    fee: null,
    capturedAt: new Date(now.getTime() - days * 86_400_000),
  });
  assert.deepEqual(
    missingInProvider([cap('a', 5), cap('b', 1), cap('c', 9)], new Set(['r-c']), now).map((x) => x.id),
    ['a'],
  );
  assert.ok(
    refundAllowed('100.00', '30.00', '70.00') &&
      !refundAllowed('100.00', '30.00', '70.01') &&
      !refundAllowed(null, '0', '1') &&
      !refundAllowed('100.00', '0', '0'),
  );
});

const P = (id: string, code: string, name: string, barcodes: string[] = []): KnownProduct => ({ id, code, name, localName: null, barcodes });
test('feeds: a line is matched by barcode, then code, then exact name; two candidates are ambiguous; no guessing', () => {
  const ps = [P('1', 'UREA-50', 'Urea 46% 50kg', ['8901234567890']), P('2', 'DAP-50', 'DAP 50kg'), P('3', 'DAP-50B', 'DAP 50kg')];
  assert.deepEqual(matchFeedLine({ externalRef: 'x', barcode: '8901234567890' }, ps), { kind: 'BARCODE', skuId: '1' });
  assert.deepEqual(matchFeedLine({ externalRef: 'x', code: 'urea-50' }, ps), { kind: 'CODE', skuId: '1' });
  assert.deepEqual(matchFeedLine({ externalRef: 'x', name: 'UREA 46%  50KG' }, ps), { kind: 'NAME', skuId: '1' });
  assert.deepEqual(matchFeedLine({ externalRef: 'x', name: 'dap 50kg' }, ps), { kind: 'AMBIGUOUS', skuId: null });
  assert.deepEqual(matchFeedLine({ externalRef: 'x', name: 'Urea 45%' }, ps), { kind: 'NEW', skuId: null }, 'a near name is not a match');
  assert.deepEqual(
    matchFeedLine({ externalRef: 'x', barcode: '000', code: 'DAP-50' }, ps),
    { kind: 'CODE', skuId: '2' },
    'an unknown barcode falls through to the code',
  );
});

test('feeds: the diff names what would change, and a regulated attribute is flagged', () => {
  const p = P('1', 'UREA-50', 'Urea 46% 50kg');
  assert.deepEqual(diffLine({ externalRef: 'x', name: 'Urea 46% 50kg' }, p, { mrp: '300', hsn: '3102' }), {});
  const d = diffLine({ externalRef: 'x', name: 'Urea Prilled 50kg', hsn: '3105', mrp: '310', price: '295' }, p, { mrp: '300', hsn: '3102' });
  assert.deepEqual(Object.keys(d).sort(), ['hsn', 'mrp', 'name', 'price']);
  assert.deepEqual(d.name, { from: 'Urea 46% 50kg', to: 'Urea Prilled 50kg' });
  assert.ok(touchesRegulated(d) && !touchesRegulated({ name: d.name!, mrp: d.mrp! }));
  assert.ok(touchesRegulated(diffLine({ externalRef: 'x', ingredient: 'Imidacloprid' }, p, {})));
});

test('feeds: bad lines are reported by position and the good ones are kept; duplicates in one feed are refused', () => {
  const r = parseFeed([
    { code: 'A1', name: 'One', mrp: '10.50' },
    { hsn: '3105' },
    { code: 'A1', name: 'dup' },
    { code: 'B2', hsn: '12' },
    { code: 'C3', mrp: '1.234' },
    'text',
    { barcode: '890', price: '9.00' },
  ]);
  assert.deepEqual(
    r.lines.map((l) => l.externalRef),
    ['A1', '890'],
  );
  assert.deepEqual(
    r.errors.map((e) => e.index),
    [1, 2, 3, 4, 5],
  );
  assert.match(r.errors[1]!.message, /twice/);
  assert.equal(parseFeed('nope').errors[0]!.index, -1);
});

test('devices: units convert exactly within a family and never across families', () => {
  assert.equal(convertUnit('2.5', 'kg', 'g'), '2500.000000');
  assert.equal(convertUnit('500', 'g', 'kg'), '0.500000');
  assert.equal(convertUnit('1', 't', 'kg'), '1000.000000');
  assert.equal(convertUnit('250', 'mg', 'g'), '0.250000');
  assert.equal(convertUnit('1.5', 'l', 'ml'), '1500.000000');
  assert.equal(convertUnit('1', 'kg', 'l'), null, 'a mass is not a volume without a density');
  assert.ok(isUnit('kg') && !isUnit('lb') && !isUnit(5));
});

test('devices: only a stable reading counts; a trade scale needs a calibration in date; a hand-typed weight needs a reason; net is gross less tare', () => {
  const r = { gross: '12.500', tare: '0.500', unit: 'kg' as const, stable: true, manual: false };
  const cal = { legalForTrade: true, due: '2027-01-01' };
  assert.deepEqual(checkReading(r, cal, '2026-11-13'), { ok: true, net: '12.000000' });
  assert.equal((checkReading({ ...r, stable: false }, cal, '2026-11-13') as { code: string }).code, 'UNSTABLE');
  assert.equal((checkReading(r, { legalForTrade: true, due: '2026-11-12' }, '2026-11-13') as { code: string }).code, 'CALIBRATION_OVERDUE');
  assert.equal((checkReading(r, { legalForTrade: true, due: null }, '2026-11-13') as { code: string }).code, 'CALIBRATION_OVERDUE');
  assert.equal(checkReading(r, { legalForTrade: true, due: '2026-11-13' }, '2026-11-13').ok, true, 'due today is still in date');
  assert.equal(checkReading(r, { legalForTrade: false, due: null }, '2026-11-13').ok, true, 'not for trade: no calibration needed');
  assert.equal((checkReading({ ...r, gross: '0.5' }, cal, '2026-11-13') as { code: string }).code, 'NEGATIVE_NET');
  assert.equal((checkReading({ ...r, stable: false, manual: true }, cal, '2026-11-13') as { code: string }).code, 'MANUAL_NEEDS_REASON');
  assert.equal(checkReading({ ...r, stable: false, manual: true, reason: 'scale display broken, weighed twice' }, cal, '2026-11-13').ok, true);
});

test('devices: a label is in sync only when it confirmed the price the list wants', () => {
  assert.equal(labelState('100.00', '100'), 'SYNCED');
  assert.equal(labelState('100.00', '105.00'), 'PENDING');
  assert.equal(labelState(null, '100.00'), 'PENDING');
  assert.equal(labelState('100.00', null), 'PENDING');
});
