import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  POLICIES,
  absentElement,
  boundedLimit,
  cacheKey,
  classifyFreshness,
  completenessOf,
  elementOf,
  limitRows,
  resolveEntity,
  toAiView,
} from '../../modules/reporting/src/domain/context.ts';

const NOW = '2026-11-15T10:00:00.000Z';
const ago = (s: number): string => new Date(Date.parse(NOW) - s * 1000).toISOString();
const stock = POLICIES['inventory.stock']; // NEAR_REAL_TIME, 300 s
const T1 = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const T2 = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';

test('freshness: stale is never called real-time, a missing or future source time is UNKNOWN, a closed period is HISTORICAL', () => {
  assert.deepEqual(classifyFreshness(stock, ago(30), NOW), { freshness: 'NEAR_REAL_TIME', ageSeconds: 30 });
  assert.equal(classifyFreshness(stock, ago(301), NOW).freshness, 'STALE');
  assert.equal(classifyFreshness(stock, ago(300), NOW).freshness, 'NEAR_REAL_TIME', 'the limit itself is still within policy');
  assert.deepEqual(classifyFreshness(stock, null, NOW), { freshness: 'UNKNOWN', ageSeconds: null });
  assert.equal(classifyFreshness(stock, 'not a date', NOW).freshness, 'UNKNOWN');
  assert.equal(
    classifyFreshness(stock, ago(-60), NOW).freshness,
    'UNKNOWN',
    'a source time after the processing time means the clocks disagree: no age is claimed',
  );
  assert.equal(classifyFreshness(stock, ago(10 * 86_400), NOW, true).freshness, 'HISTORICAL');
});

test('an element keeps the source time and the processing time apart and explains a stale or unknown value', () => {
  const e = elementOf('inventory.stock', { data: [1], sourceAsOf: ago(900), processedAt: NOW });
  assert.equal(e.freshness, 'STALE');
  assert.equal(e.provenance.sourceAsOf, ago(900));
  assert.equal(e.provenance.processedAt, NOW);
  assert.match(e.notes.join(' '), /older than/);
  assert.equal(elementOf('inventory.stock', { data: [], sourceAsOf: null, processedAt: NOW }).freshness, 'UNKNOWN');
  assert.equal(e.valueKind, 'DERIVED', 'a computed stock figure is labelled derived, not actual');
  assert.equal(elementOf('organisation.branches', { data: [], sourceAsOf: NOW, processedAt: NOW }).valueKind, 'ACTUAL');
});

test('completeness: COMPLETE only when everything is available, fresh and not cut short', () => {
  const ok = (k: 'inventory.stock' | 'sales.performance', extra: { truncated?: boolean; ageS?: number } = {}) =>
    elementOf(k, { data: [], sourceAsOf: ago(extra.ageS ?? 5), processedAt: NOW, ...(extra.truncated ? { truncated: true } : {}) });
  assert.equal(completenessOf([ok('inventory.stock'), ok('sales.performance')]).status, 'COMPLETE');
  const denied = absentElement('sales.performance', 'DENIED', NOW, 'needs reports.sales');
  const c = completenessOf([ok('inventory.stock'), denied]);
  assert.deepEqual([c.status, c.denied], ['PARTIAL', ['sales.performance']]);
  assert.equal(completenessOf([ok('inventory.stock', { truncated: true })]).status, 'PARTIAL');
  assert.deepEqual(completenessOf([ok('inventory.stock', { ageS: 1000 })]).stale, ['inventory.stock']);
  assert.equal(completenessOf([ok('inventory.stock', { ageS: 1000 })]).status, 'PARTIAL');
  assert.equal(completenessOf([absentElement('inventory.stock', 'ERROR', NOW, 'x')]).status, 'EMPTY');
  assert.equal(completenessOf([]).status, 'EMPTY');
  assert.deepEqual(completenessOf([absentElement('inventory.stock', 'ERROR', NOW, 'x'), ok('sales.performance')]).failed, ['inventory.stock']);
});

test('resolution: an id or a unique code resolves; a name never does; several matches are AMBIGUOUS in a stable order; an unseen id is just not found', () => {
  const rows = [
    { id: '0190a1b2-0000-7000-8000-000000000001', code: 'C-001', name: 'Patil Ramesh' },
    { id: '0190a1b2-0000-7000-8000-000000000002', code: 'C-002', name: 'Patil Suresh' },
    { id: '0190a1b2-0000-7000-8000-000000000003', code: 'C-003', name: 'Jadhav' },
  ];
  assert.deepEqual(resolveEntity('0190A1B2-0000-7000-8000-000000000002', rows), { outcome: 'RESOLVED', match: rows[1], by: 'ID' });
  assert.deepEqual(resolveEntity('c-003', rows), { outcome: 'RESOLVED', match: rows[2], by: 'CODE' });
  const amb = resolveEntity('patil', rows);
  assert.equal(amb.outcome, 'AMBIGUOUS');
  assert.deepEqual(amb.outcome === 'AMBIGUOUS' && amb.candidates.map((c) => c.code), ['C-001', 'C-002']);
  assert.equal(resolveEntity('Jadhav', rows).outcome, 'AMBIGUOUS', 'a single name match is still not an identifier: the caller confirms it');
  assert.deepEqual(resolveEntity('nobody', rows), { outcome: 'NOT_FOUND' });
  assert.deepEqual(resolveEntity('  ', rows), { outcome: 'NOT_FOUND' });
  assert.deepEqual(resolveEntity('0190a1b2-0000-7000-8000-0000000000ff', rows), { outcome: 'NOT_FOUND' });
  assert.deepEqual(resolveEntity('patil', [...rows].reverse()), amb, 'the same answer whatever order the source returns');
});

test('limits clamp and say when something was cut', () => {
  assert.equal(boundedLimit(undefined, 20), 20);
  assert.equal(boundedLimit(0, 20), 1);
  assert.equal(boundedLimit(5000, 20, 100), 100);
  assert.deepEqual(limitRows([1, 2, 3], 2), { rows: [1, 2], truncated: true });
  assert.deepEqual(limitRows([1, 2], 2), { rows: [1, 2], truncated: false });
});

test('cache key: it carries the franchise, the access and the kind; a different role, branch scope or franchise never shares a key', () => {
  const base = { tenantId: T1, scope: ['b1'], perms: ['reports.sales', 'inventory.view'], kind: 'inventory.stock' as const };
  const k = cacheKey(base);
  assert.match(k, new RegExp(`^ctx:v1:${T1}:`));
  assert.equal(cacheKey({ ...base, perms: ['inventory.view', 'reports.sales'] }), k, 'the order of permissions does not matter');
  assert.notEqual(cacheKey({ ...base, perms: ['reports.sales'] }), k, 'losing a permission changes the key');
  assert.notEqual(cacheKey({ ...base, scope: ['b2'] }), k);
  assert.notEqual(cacheKey({ ...base, tenantId: T2 }), k);
  assert.notEqual(cacheKey({ ...base, kind: 'inventory.expiry' }), k);
  assert.notEqual(cacheKey({ ...base, params: { branchId: 'x' } }), k);
  assert.equal(cacheKey({ ...base, params: { a: 1, b: undefined } }), cacheKey({ ...base, params: { a: 1 } }));
  assert.throws(() => cacheKey({ ...base, tenantId: '' }), /tenant id is required/);
  assert.equal(k.includes('reports.sales'), false, 'permissions are hashed, not written into the key');
});

test('the AI view strips personal fields at every depth, caps lists, withholds personal elements whole and names what is withheld', () => {
  const e1 = elementOf('inventory.stock', {
    data: { rows: Array.from({ length: 40 }, (_, i) => ({ sku: i, mobile: '9999999999', nested: { email: 'a@b.c', qty: i } })) },
    sourceAsOf: NOW,
    processedAt: NOW,
  });
  const e2 = elementOf('customer.directory', { data: [{ name: 'A' }], sourceAsOf: NOW, processedAt: NOW });
  const e3 = absentElement('sales.performance', 'DENIED', NOW, 'needs reports.sales');
  const v = toAiView([e1, e2, e3], 25);
  assert.equal(v.tier, 'T0');
  assert.deepEqual(v.claims, []);
  assert.equal(v.facts.length, 1);
  const rows = (v.facts[0]!.data as { rows: Record<string, unknown>[] }).rows;
  assert.equal(rows.length, 25);
  assert.equal(JSON.stringify(rows).includes('mobile'), false);
  assert.equal(JSON.stringify(rows).includes('email'), false);
  assert.equal(JSON.stringify(rows[0]).includes('qty'), true, 'business fields stay');
  assert.deepEqual(v.withheld.map((w) => w.kind).sort(), ['customer.directory', 'sales.performance']);
  assert.ok(v.facts[0]!.provenance.sourceModule);
});

test('every context kind has an owner, a classification and a staleness limit', () => {
  for (const [kind, p] of Object.entries(POLICIES)) {
    assert.ok(p.sourceModule && p.sourceRef, kind);
    assert.ok(p.maxStalenessSeconds === null || p.maxStalenessSeconds > 0, kind);
  }
  assert.equal(POLICIES['customer.directory'].classification, 'PERSONAL');
  assert.equal(POLICIES['sales.performance'].classification, 'FINANCIAL');
});

// ---- projections ---------------------------------------------------------------------------------------------------------------------------------------------------------
import {
  MAX_PROJECTION_FAILURES,
  MIN_REFRESH_SECONDS,
  PROJECTED_KINDS,
  afterFailure,
  elementFromProjection,
  refreshAfterSeconds,
  refreshDecision,
} from '../../modules/reporting/src/domain/context.ts';

const EV1 = '0190a1b2-0000-7000-8000-000000000001';
const EV2 = '0190a1b2-0000-7000-8000-000000000002';
const ok = (ageS: number, eventId: string | null = EV1) => ({ status: 'OK' as const, projectedAt: ago(ageS), sourceEventId: eventId, failureCount: 0 });

test('refresh decision: missing and failed are read again, quarantined is not, a fresh one waits unless a newer change arrived and it is old enough', () => {
  const k = 'finance.position' as const; // 300 s limit: refreshed after 150 s
  assert.equal(refreshAfterSeconds(k), 150);
  assert.equal(refreshDecision(k, null, EV1, NOW), 'REFRESH');
  assert.equal(refreshDecision(k, { status: 'FAILED', projectedAt: null, sourceEventId: null, failureCount: 2 }, EV1, NOW), 'REFRESH');
  assert.equal(refreshDecision(k, { status: 'QUARANTINED', projectedAt: ago(1), sourceEventId: EV1, failureCount: 5 }, EV2, NOW), 'QUARANTINED');
  assert.equal(refreshDecision(k, ok(5), EV1, NOW), 'SKIP', 'nothing newer and young');
  assert.equal(refreshDecision(k, ok(5), EV2, NOW), 'SKIP', 'a newer change, but the projection was read only moments ago');
  assert.equal(refreshDecision(k, ok(MIN_REFRESH_SECONDS), EV2, NOW), 'REFRESH', 'a newer change and old enough');
  assert.equal(refreshDecision(k, ok(MIN_REFRESH_SECONDS), EV1, NOW), 'SKIP', 'the same change again is not news (a duplicate)');
  assert.equal(
    refreshDecision(k, ok(MIN_REFRESH_SECONDS), '0190a1b2-0000-7000-8000-000000000000', NOW),
    'SKIP',
    'an older id (out of order) is not news either',
  );
  assert.equal(refreshDecision(k, ok(150), EV1, NOW), 'REFRESH', 'old enough to be refreshed before it goes stale');
  assert.equal(refreshDecision(k, ok(30, null), EV1, NOW), 'REFRESH', 'a projection that saw no change yet, and one exists now');
  assert.equal(refreshDecision(k, { ...ok(10), projectedAt: ago(-60) }, EV1, NOW), 'REFRESH', 'a projection time in the future is not trusted');
});

test('failures: FAILED until the limit, then QUARANTINED; the count only goes up', () => {
  assert.deepEqual(afterFailure(0), { status: 'FAILED', failureCount: 1 });
  assert.deepEqual(afterFailure(MAX_PROJECTION_FAILURES - 2), { status: 'FAILED', failureCount: MAX_PROJECTION_FAILURES - 1 });
  assert.deepEqual(afterFailure(MAX_PROJECTION_FAILURES - 1), { status: 'QUARANTINED', failureCount: MAX_PROJECTION_FAILURES });
});

test('an element from a projection reports where it came from, its age and its lag; a long lag makes it STALE even when it was read a moment ago', () => {
  const fresh = elementFromProjection('finance.position', { data: { a: 1 }, projectedAt: ago(20), processedAt: NOW, pendingEvents: 0, lagSeconds: 0 });
  assert.equal(fresh.freshness, 'NEAR_REAL_TIME');
  assert.deepEqual(
    [fresh.provenance.mode, fresh.provenance.projectedAt, fresh.provenance.lagSeconds, fresh.provenance.pendingEvents],
    ['PROJECTION', ago(20), 0, 0],
  );
  assert.equal(fresh.ageSeconds, 20);
  const behind = elementFromProjection('finance.position', { data: {}, projectedAt: ago(20), processedAt: NOW, pendingEvents: 3, lagSeconds: 120 });
  assert.equal(behind.freshness, 'NEAR_REAL_TIME', 'a short lag is within policy');
  assert.match(behind.notes.join(' '), /3 newer changes not yet reflected/);
  const stale = elementFromProjection('finance.position', { data: {}, projectedAt: ago(20), processedAt: NOW, pendingEvents: 1, lagSeconds: 3600 });
  assert.equal(stale.freshness, 'STALE');
  assert.match(stale.notes.join(' '), /1 newer change not yet reflected/);
  assert.equal(
    elementFromProjection('finance.position', { data: {}, projectedAt: ago(1000), processedAt: NOW, pendingEvents: 0, lagSeconds: 0 }).freshness,
    'STALE',
    'old data is stale with nothing pending',
  );
});

test('every projected kind has a policy; payroll is personal data and is withheld from AI whole, the others are given with provenance', () => {
  for (const k of PROJECTED_KINDS) assert.ok(POLICIES[k], k);
  assert.equal(POLICIES['payroll.outlook'].classification, 'PERSONAL');
  const els = [
    elementOf('payroll.outlook', { data: { latest: { employees: 3, netTotal: 100 } }, sourceAsOf: NOW, processedAt: NOW }),
    elementFromProjection('finance.payables', { data: { overdue: 5 }, projectedAt: ago(5), processedAt: NOW, pendingEvents: 0, lagSeconds: 0 }),
  ];
  const v = toAiView(els);
  assert.deepEqual(
    v.facts.map((f) => f.kind),
    ['finance.payables'],
  );
  assert.equal(v.facts[0]!.provenance.mode, 'PROJECTION');
  assert.deepEqual(
    v.withheld.map((w) => w.kind),
    ['payroll.outlook'],
  );
});
