// The figures behind the Security, Villages & territories, Engagement and AI dashboards.
import test from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const m = (await import('../../apps/web/src/setup-models.js')) as Record<
  'signInModel' | 'userModel' | 'incidentModel' | 'territoryModel' | 'customerPlaceModel' | 'consentModel' | 'eventModel' | 'messageModel' | 'riskModel',
  (...a: any[]) => any
>;

const NOW = Date.parse('2026-11-27T12:00:00Z');
const event = (type: string, at: string, userId: string | null = 'u1') => ({ type, at, userId });

test('sign-ins: only the last 7 days are counted, failed ones per user', () => {
  const r = m.signInModel(
    [
      event('LOGIN_SUCCESS', '2026-11-27T10:00:00Z'),
      event('LOGIN_FAILED', '2026-11-26T10:00:00Z', 'u2'),
      event('LOGIN_FAILED', '2026-11-26T11:00:00Z', 'u2'),
      event('LOGIN_FAILED', '2026-11-25T11:00:00Z', null),
      event('ACCOUNT_LOCKED', '2026-11-24T11:00:00Z', 'u2'),
      event('LOGIN_FAILED', '2026-11-01T11:00:00Z', 'u3'),
    ],
    { now: NOW },
  );
  assert.equal(r.signIns, 1);
  assert.equal(r.failed, 3);
  assert.equal(r.locked, 1);
  assert.deepEqual(r.failedBy, [{ userId: 'u2', total: 2 }]);
  assert.equal(r.capped, false);
});

test('sign-ins: a full page that is all inside the window is only a floor', () => {
  const events = [event('LOGIN_SUCCESS', '2026-11-27T10:00:00Z'), event('LOGIN_SUCCESS', '2026-11-27T09:00:00Z')];
  assert.equal(m.signInModel(events, { now: NOW, limit: 2 }).capped, true);
  assert.equal(m.signInModel([...events.slice(0, 1), event('LOGIN_SUCCESS', '2026-10-01T09:00:00Z')], { now: NOW, limit: 2 }).capped, false);
});

test('logins and incidents by state', () => {
  assert.deepEqual(m.userModel([{ status: 'ACTIVE' }, { status: 'ACTIVE' }, { status: 'PENDING_INVITE' }, { status: 'DEACTIVATED' }]), {
    total: 4,
    active: 2,
    invited: 1,
    deactivated: 1,
  });
  const i = m.incidentModel([
    { status: 'OPEN', severity: 'CRITICAL' },
    { status: 'INVESTIGATING', severity: 'LOW' },
    { status: 'RESOLVED', severity: 'HIGH' },
    { status: 'CLOSED', severity: 'HIGH' },
  ]);
  assert.equal(i.open, 2);
  assert.equal(i.serious, 1);
});

test('territories: inactive ones are left out; unassigned villages and missing officers are counted', () => {
  const r = m.territoryModel(
    [
      { status: 'ACTIVE', territoryId: 't1', district: 'Solapur' },
      { status: 'ACTIVE', territoryId: null, district: 'Solapur' },
      { status: 'INACTIVE', territoryId: null, district: 'Pune' },
    ],
    [
      { name: 'North', status: 'ACTIVE', villageCount: 1, customerCount: 4, assignees: [{ userId: 'u1' }] },
      { name: 'South', status: 'ACTIVE', villageCount: 0, customerCount: 0, assignees: [] },
      { name: 'Old', status: 'INACTIVE', villageCount: 0, customerCount: 9, assignees: [] },
    ],
  );
  assert.equal(r.villages, 2);
  assert.equal(r.unassigned, 1);
  assert.equal(r.territories, 2);
  assert.equal(r.staffed, 1);
  assert.equal(r.withoutOfficer, 1);
  assert.equal(r.empty, 1);
  assert.deepEqual(r.byCustomers, [{ name: 'North', total: 4, villages: 1 }]);
  assert.deepEqual(r.byDistrict, [{ name: 'Solapur', total: 2 }]);
});

test('customers by village: only active ones with a village from the list', () => {
  const r = m.customerPlaceModel([
    { status: 'ACTIVE', villageId: 'v1', village: 'Methawade' },
    { status: 'ACTIVE', villageId: null, village: 'typed by hand' },
    { status: 'INACTIVE', villageId: 'v1', village: 'Methawade' },
  ]);
  assert.equal(r.total, 2);
  assert.equal(r.unlinked, 1);
  assert.deepEqual(r.byVillage, [{ name: 'Methawade', total: 1 }]);
});

test('consent: the best channel per purpose (never a sum), retired purposes left out', () => {
  const r = m.consentModel(
    {
      activeCustomers: 10,
      rows: [
        { purpose: 'PROMOTIONAL', channel: 'SMS', granted: 3, coveragePct: 30 },
        { purpose: 'PROMOTIONAL', channel: 'WHATSAPP', granted: 5, coveragePct: 50 },
        { purpose: 'OLD_TEST', channel: 'SMS', granted: 9, coveragePct: 90 },
      ],
    },
    [
      { code: 'PROMOTIONAL', name: 'Offers', status: 'ACTIVE', wordingVersion: 1, wording: { en: 'DRAFT text' } },
      { code: 'OLD_TEST', name: 'Old', status: 'INACTIVE', wordingVersion: null, wording: null },
      { code: 'NEW', name: 'New', status: 'ACTIVE', wordingVersion: null, wording: null },
    ],
  );
  assert.equal(r.customers, 10);
  assert.deepEqual(r.purposes, [{ code: 'PROMOTIONAL', name: 'Offers', channel: 'Whatsapp', granted: 5, pct: 50 }]);
  assert.equal(r.noWording, 1);
  assert.equal(r.draftWording, 1);
});

test('calendar: events that ended are left out, the nearest comes first', () => {
  const r = m.eventModel(
    [
      { title: 'Far', kind: 'MELA', startDate: '2027-02-01', endDate: null },
      { title: 'Running', kind: 'SEASON', startDate: '2026-11-20', endDate: '2026-11-30' },
      { title: 'Over', kind: 'OTHER', startDate: '2026-11-01', endDate: null },
      { title: 'Soon', kind: 'FESTIVAL', startDate: '2026-12-07', endDate: null },
    ],
    '2026-11-27',
  );
  assert.deepEqual(
    r.next.map((e: { title: string; inDays: number }) => [e.title, e.inDays]),
    [
      ['Running', 0],
      ['Soon', 10],
      ['Far', 66],
    ],
  );
  assert.equal(r.soon, 2);
});

test('messages and AI risks by state', () => {
  const sent = m.messageModel([{ status: 'QUEUED' }, { status: 'QUEUED' }, { status: 'FAILED' }]);
  assert.equal(sent.queued, 2);
  assert.equal(sent.failed, 1);
  const r = m.riskModel([
    { status: 'OPEN', severity: 'HIGH', kind: 'CASH_FLOW', title: 'a' },
    { status: 'ACKNOWLEDGED', severity: 'MEDIUM', kind: 'EXPIRY', title: 'b' },
    { status: 'RESOLVED', severity: 'HIGH', kind: 'EXPIRY', title: 'c' },
    { status: 'DISMISSED', severity: 'LOW', kind: 'EXPIRY', title: 'd' },
  ]);
  assert.equal(r.open, 2);
  assert.equal(r.urgent, 1);
  assert.equal(r.unclaimed, 1);
  assert.deepEqual(
    r.first.map((x: { title: string }) => x.title),
    ['a', 'b'],
  );
});
