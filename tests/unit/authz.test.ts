import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, assertNotSelfApproval } from '#authz';
import type { Subject } from '#authz';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const B1 = '33333333-3333-4333-8333-333333333333';
const B2 = '44444444-4444-4444-8444-444444444444';
const u = (over: Partial<Subject>): Subject => ({ userId: 'u1', tenantId: T1, roles: ['cashier'], branchScope: [], ...over });

test('default deny: unknown permission and unknown role are denied', () => {
  assert.equal(decide(u({}), 'sales.invoice.finalize').allow, false);
  assert.equal(decide(u({ roles: ['nonexistent'] }), 'identity.session.view').allow, false);
  assert.equal(decide(u({ roles: [] }), 'identity.session.view').allow, false);
});
test('granted permission inside own tenant is allowed', () => {
  assert.equal(decide(u({}), 'identity.session.view', { tenantId: T1 }).allow, true);
});
test('tenant boundary: a resource of another tenant is denied even with the permission', () => {
  const d = decide(u({}), 'identity.session.view', { tenantId: T2 });
  assert.equal(d.allow, false);
  assert.match(d.reason, /another tenant/);
});
test('branch scope: restricted user cannot touch other branches; unrestricted can', () => {
  assert.equal(decide(u({ branchScope: [B1] }), 'identity.session.view', { branchId: B1 }).allow, true);
  assert.equal(decide(u({ branchScope: [B1] }), 'identity.session.view', { branchId: B2 }).allow, false);
  assert.equal(decide(u({ branchScope: [] }), 'identity.session.view', { branchId: B2 }).allow, true);
});
test('platform staff: only platform.* permissions, and only without a tenant', () => {
  const p = u({ tenantId: null, roles: ['platform_admin'] });
  assert.equal(decide(p, 'platform.tenant.view', { tenantId: T2 }).allow, true);
  assert.equal(decide(p, 'identity.session.view').allow, false);
});
test('a tenant user can never use platform permissions they were not granted', () => {
  assert.equal(decide(u({ roles: ['cashier'] }), 'platform.tenant.manage').allow, false);
});
test('a tenant-less non-platform subject is denied', () => {
  assert.equal(decide(u({ tenantId: null }), 'identity.session.view').allow, false);
});
test('maker-checker: creator cannot approve own request', () => {
  assert.equal(assertNotSelfApproval('a', 'a').allow, false);
  assert.equal(assertNotSelfApproval('a', 'b').allow, true);
});

test('mixed scope is never valid: a platform role on a tenant-bound subject is denied every permission', () => {
  const mixed = u({ tenantId: T1, roles: ['platform_admin'] });
  assert.equal(decide(mixed, 'platform.franchise.read').allow, false);
  assert.match(decide(mixed, 'platform.franchise.read').reason, /mixed scope/);
  assert.equal(decide(u({ tenantId: T1, roles: ['platform_admin', 'franchise_admin'] }), 'identity.session.view').allow, false);
});
test('platform support is read-only: it holds franchise.read but no create/suspend/pii/audit/plan.manage', () => {
  const s = u({ tenantId: null, roles: ['platform_support'] });
  assert.equal(decide(s, 'platform.franchise.read').allow, true);
  for (const p of [
    'platform.franchise.create',
    'platform.franchise.suspend',
    'platform.franchise.update',
    'platform.franchise.pii',
    'platform.audit.read',
    'platform.plan.manage',
    'platform.subscription.manage',
  ]) {
    assert.equal(decide(s, p).allow, false, p);
  }
  const a = u({ tenantId: null, roles: ['platform_admin'] });
  for (const p of ['platform.franchise.create', 'platform.franchise.suspend', 'platform.franchise.pii', 'platform.audit.read', 'platform.plan.manage'])
    assert.equal(decide(a, p).allow, true, p);
});
