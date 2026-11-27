import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as models from '../../apps/web/src/admin-models.js';

const M = models as Record<
  | 'userAdminModel'
  | 'roleModel'
  | 'auditModel'
  | 'windowStart'
  | 'importModel'
  | 'customerToolsModel'
  | 'settingsModel'
  | 'configModel'
  | 'accountModel'
  | 'franchiseModel'
  | 'accessModel',
  (...a: any[]) => any
>;

const NOW = Date.parse('2026-11-27T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

test('users: gaps are counted for people who can still sign in, not the deactivated', () => {
  const user = (over: object) => ({
    status: 'ACTIVE',
    roleIds: ['r1'],
    branchIds: ['b1'],
    allBranches: false,
    email: 'a@x.test',
    createdAt: ago(100),
    ...over,
  });
  const m = M.userAdminModel(
    [
      user({}),
      user({ status: 'PENDING_INVITE', email: null, createdAt: ago(2) }),
      user({ status: 'DEACTIVATED', roleIds: [], branchIds: [], email: null }),
      user({ roleIds: [], branchIds: [] }),
      user({ allBranches: true, branchIds: [] }),
    ],
    [{ id: 'r1', name: 'Cashier' }],
    [{ id: 'b1', name: 'Main' }],
    { now: NOW },
  );
  assert.deepEqual([m.total, m.active, m.invited, m.deactivated], [5, 3, 1, 1]);
  assert.deepEqual([m.noRole, m.noBranch, m.noEmail, m.allBranches, m.recent], [1, 1, 1, 1, 1]);
  assert.deepEqual(m.byRole, [{ name: 'Cashier', total: 3 }]);
  assert.deepEqual(m.byBranch, [{ name: 'Main', total: 2 }]);
});

test('roles: unused and custom roles, and permissions of switched-off modules are not counted', () => {
  const m = M.roleModel(
    [
      { name: 'Admin', isSystem: true, assignedUsers: 1, permissions: ['a', 'b'], limits: {} },
      { name: 'Mine', isSystem: false, assignedUsers: 0, permissions: ['a'], limits: { bill_discount_pct: '5' } },
    ],
    [
      { code: 'a', module: 'hr', enabled: true },
      { code: 'b', module: 'sales', enabled: false },
    ],
  );
  assert.deepEqual([m.total, m.custom, m.unused, m.withLimits, m.permissions], [2, 1, 1, 1, 1]);
  assert.deepEqual(m.byModule, [{ name: 'HR', total: 1 }]);
  assert.deepEqual(m.byUsers, [{ name: 'Admin', total: 1 }]);
});

test('audit: the total and the per-day bars cover the same seven calendar days', () => {
  const event = (at: string, over: object = {}) => ({ at, action: 'identity.session.sign_in', outcome: 'SUCCESS', actorId: 'u1', actorName: 'Asha', ...over });
  const start = M.windowStart(NOW);
  const m = M.auditModel(
    [
      event(ago(0)),
      event(new Date(start).toISOString()),
      event(new Date(start - 1000).toISOString()),
      event(ago(1), { action: 'hr.leave.approve', outcome: 'DENIED', actorId: null, actorName: null }),
    ],
    { now: NOW },
  );
  assert.equal(m.total, 3);
  assert.equal(m.byDay.length, 7);
  assert.equal(
    m.byDay.reduce((n: number, d: { total: number }) => n + d.total, 0),
    m.total,
  );
  assert.deepEqual([m.failed, m.people, m.signIns], [1, 1, 2]);
  assert.deepEqual(m.failedActions, [{ name: 'hr.leave.approve', total: 1 }]);
  assert.ok(m.byActor.some((r: { name: string }) => r.name === 'System'));
});

test('imports: rows are summed from the results and only files with errors are listed', () => {
  const m = M.importModel(
    [
      { status: 'COMMITTED', createdAt: ago(1), totalRows: 10, errorRows: 2, result: { created: 7, updated: 1, failed: 2 } },
      { status: 'VALIDATED', createdAt: ago(40), totalRows: 3, errorRows: 0, result: null },
    ],
    { now: NOW, statusOf: (j: { status: string }) => (j.status === 'COMMITTED' ? 'Applied' : 'Checked') },
  );
  assert.deepEqual([m.total, m.applied, m.checked, m.failed, m.withErrors], [2, 1, 1, 0, 1]);
  assert.deepEqual([m.created, m.updated, m.rowsFailed], [7, 1, 2]);
  assert.deepEqual(m.byMonth.slice(-2), [
    { month: 'Oct 2026', total: 1 },
    { month: 'Nov 2026', total: 1 },
  ]);
  assert.equal(m.worst.length, 1);
});

test('customer tools: only a merge of the last seven days can still be undone', () => {
  const m = M.customerToolsModel(
    {
      merges: [
        { status: 'MERGED', mergedAt: ago(2) },
        { status: 'MERGED', mergedAt: ago(9) },
        { status: 'UNDONE', mergedAt: ago(1) },
      ],
      groups: [
        { name: 'A', status: 'ACTIVE', kind: 'FPO', memberCount: 4 },
        { name: 'B', status: 'ACTIVE', kind: 'FPO', memberCount: 0 },
        { name: 'C', status: 'INACTIVE', kind: 'SHG', memberCount: 9 },
      ],
    },
    { now: NOW },
  );
  assert.deepEqual([m.undoable, m.groups, m.members, m.emptyGroups, m.duplicates], [1, 2, 4, 1, 0]);
});

test('settings: a part that was not read stays unknown instead of showing zero', () => {
  const empty = M.settingsModel({});
  assert.deepEqual(
    [empty.branches, empty.warehouses, empty.licences, empty.openYear, empty.companyMissing, empty.branchesWithoutWarehouse],
    [null, null, null, null, null, null],
  );
  const m = M.settingsModel({
    branches: [
      { id: 'b1', name: 'Main', status: 'ACTIVE' },
      { id: 'b2', name: 'Two', status: 'ACTIVE' },
    ],
    warehouses: [{ branchId: 'b1', status: 'ACTIVE', kind: 'SELLABLE' }],
    years: [],
    company: { gstin: 'x', pan: null, stateCode: '27', address: 'a', contactPhone: 'p', contactEmail: 'e' },
  });
  assert.deepEqual([m.branches, m.warehouses, m.branchesWithoutWarehouse, m.openYear], [2, 1, 1, '']);
  assert.deepEqual(m.companyMissing, ['PAN']);
});

test('configuration: a locked field is not one that was made required', () => {
  const m = M.configModel(
    [
      {
        screen: 'users.create',
        fields: [
          { locked: true, visible: true, required: true, labels: {} },
          { locked: false, visible: false, required: false, labels: {} },
          { locked: false, visible: true, required: true, labels: { hi: 'x' } },
        ],
      },
    ],
    [{ labels: {} }, { labels: { en: 'Shop' } }],
  );
  assert.deepEqual([m.fields, m.hidden, m.madeRequired, m.renamed, m.menu, m.menuRenamed], [3, 1, 1, 1, 2, 1]);
});

test('account: old sessions and devices never seen', () => {
  const m = M.accountModel(
    {
      sessions: [{ lastAccessAt: ago(0) }, { lastAccessAt: ago(10) }],
      devices: [
        { status: 'REGISTERED', lastSeenAt: null },
        { status: 'REVOKED', lastSeenAt: null },
      ],
    },
    { now: NOW },
  );
  assert.deepEqual([m.sessions, m.today, m.old, m.registered, m.revoked, m.neverSeen], [2, 1, 1, 1, 1, 1]);
});

test('franchises: states of the owner login are counted apart', () => {
  const f = (over: object) => ({ status: 'ACTIVE', createdAt: ago(5), adminLogin: { passwordStatus: 'CHANGED', state: 'ACTIVE' }, ...over });
  const m = M.franchiseModel(
    [
      f({}),
      f({ status: 'DRAFT', adminLogin: null, createdAt: ago(90) }),
      f({ status: 'SUSPENDED', adminLogin: { passwordStatus: 'TEMPORARY', state: 'DEACTIVATED_BY_OWNER' } }),
    ],
    { now: NOW },
  );
  assert.deepEqual([m.total, m.active, m.draft, m.suspended, m.recent], [3, 1, 1, 1, 2]);
  assert.deepEqual([m.temporary, m.ownerOff, m.noLogin], [1, 1, 1]);
});

test('access: restricted franchises, the narrowest first, and who can use each area', () => {
  const catalogue = [
    { code: 'sales.view', module: 'sales' },
    { code: 'hr.leave.self', module: 'hr' },
  ];
  const m = M.accessModel([
    { id: '1', name: 'Open', restricted: false, allowed: ['sales.view', 'hr.leave.self'], catalogue },
    { id: '2', name: 'Narrow', restricted: true, allowed: ['sales.view'], catalogue },
    { id: '3', name: 'None', restricted: true, allowed: [], catalogue },
  ]);
  assert.deepEqual([m.total, m.restricted, m.unrestricted, m.empty], [3, 2, 1, 1]);
  assert.deepEqual(
    m.fewest.map((r: { name: string; total: number; of: number }) => [r.name, r.total, r.of]),
    [
      ['None', 0, 2],
      ['Narrow', 1, 2],
    ],
  );
  assert.deepEqual(m.byModule, [
    { name: 'Sales', total: 2 },
    { name: 'HR', total: 1 },
  ]);
});
