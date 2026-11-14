import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRequest, normaliseRoute, parseClientEvents, splitVisits, userProfile } from '../../modules/platform/src/domain/observability.ts';
import type { UserUsage } from '../../modules/platform/src/domain/observability.ts';

const base: UserUsage = {
  events: 200,
  requests: 150,
  pageViews: 40,
  errors: 0,
  warnings: 0,
  slow: 0,
  denied: 0,
  validation: 0,
  avgMs: 80,
  p95Ms: 300,
  activeDays: 20,
  sessions: 25,
  distinctAreas: 6,
  lastSeen: new Date().toISOString(),
  surfaces: ['WEB', 'API'],
};

test('routes lose ids and query strings', () => {
  assert.equal(normaliseRoute('/api/v1/customers/0190aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee/ledger?name=Ravi'), '/customers/:id/ledger');
  assert.equal(normaliseRoute('/api/v1/invoices/123456'), '/invoices/:id');
  assert.equal(normaliseRoute('/home?x=1'), '/home');
});
test('requests are classified by status and speed', () => {
  assert.equal(classifyRequest(500, 10).eventType, 'ERROR');
  assert.equal(classifyRequest(403, 10).severity, 'WARN');
  assert.equal(classifyRequest(200, 2500).eventType, 'SLOW');
  assert.equal(classifyRequest(200, 50).eventType, 'REQUEST');
});
test('client events: identity and unknown fields are ignored, text is cleaned, extras skipped', () => {
  const r = parseClientEvents({
    events: [{ type: 'ERROR', route: '/sales?x=1', message: 'bad\nline', userId: 'evil', tenantId: 'evil' }, { type: 'nope' }, 7],
  });
  assert.equal(r.events.length, 1);
  assert.equal(r.skipped, 2);
  assert.equal(r.events[0]!.route, '/sales');
  assert.equal(r.events[0]!.message, 'bad line');
  assert.equal('userId' in r.events[0]!, false);
  assert.equal(parseClientEvents({ events: Array.from({ length: 80 }, () => ({ type: 'PAGE_VIEW' })) }).events.length, 50);
  assert.deepEqual(parseClientEvents('x'), { events: [], skipped: 0 });
});
test('a healthy user is active; no activity is never used or new', () => {
  assert.equal(userProfile(base, 30, 200).adoption, 'ACTIVE');
  assert.equal(userProfile(null, 30, 200).adoption, 'NEVER');
  assert.equal(userProfile(null, 30, 1).adoption, 'NEW');
  assert.equal(userProfile(null, 30, 200).trainingNeeded, true);
});
test('errors, denials and slowness become signals; a struggling user is not "active"', () => {
  const p = userProfile({ ...base, errors: 20, denied: 5, slow: 40, validation: 12 }, 30, 200);
  const codes = p.signals.map((s) => s.code);
  for (const c of ['ERRORS', 'NO_ACCESS', 'SLOW', 'FORM_MISTAKES']) assert.ok(codes.includes(c), c);
  assert.notEqual(p.adoption, 'ACTIVE');
  assert.ok(p.trainingNeeded);
});
test('someone last seen long ago is dormant', () => {
  const p = userProfile({ ...base, lastSeen: new Date(Date.now() - 20 * 86_400_000).toISOString() }, 30, 200);
  assert.equal(p.adoption, 'DORMANT');
});
test('visits split on a 30 minute pause', () => {
  const t = (m: number) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString() });
  assert.deepEqual(
    splitVisits([t(0), t(10), t(50), t(55)]).map((v) => v.length),
    [2, 2],
  );
});
