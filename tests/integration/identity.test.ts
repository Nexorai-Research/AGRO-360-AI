import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, ZERO_UUID, requestHash, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import {
  createRole,
  createUser,
  deactivateUser,
  decideApproval,
  deleteRole,
  getEffectiveLimit,
  linkIdentity,
  listPermissions,
  listRoles,
  listUsers,
  reactivateUser,
  renameRole,
  requestApproval,
  resolveSubjectAccess,
  setRoleLimits,
  setRolePermissions,
  updateUser,
  identityProvisioner,
} from '#identity';
import type { RoleView } from '#identity';
import { allBranchesExist } from '#org';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, operator, idem, pools, publishedPlan } from '../helpers/platform.ts';

let db: TestDb;
const deps = { branches: { allExist: allBranchesExist } };
// Franchise Admin's permissions: identity (M02) plus organisation configuration (M03).
const ALL = new Set([
  'identity.session.view',
  'identity.user.manage',
  'identity.role.manage',
  'identity.security.manage',
  'identity.approval.review',
  'org.config.view',
  'org.company.manage',
  'org.licence.manage',
  'org.licence.override',
  'org.branch.manage',
  'org.warehouse.manage',
  'org.financial_year.manage',
  'org.tax.manage',
  'org.numbering.manage',
  'org.print.manage',
  'org.payment_mode.manage',
  'org.settings.manage',
  'org.document.view',
  'org.document.manage',
  'product.view',
  'product.create',
  'product.update',
  'product.deactivate',
  'product.category.manage',
  'product.brand.manage',
  'product.uom.manage',
  'product.tax.manage',
  'product.barcode',
  'product.import',
  'product.export',
  'product.regulated',
  'pricing.manage',
  'inventory.value.view',
  'inventory.view',
  'inventory.opening',
  'inventory.opening.late',
  'inventory.adjust.create',
  'inventory.adjust.approve',
  'inventory.transfer',
  'inventory.reorder.manage',
  'inventory.batch.manage',
  'inventory.batch.unblock',
  'inventory.batch.extend.approve',
  'inventory.damage',
  'inventory.fefo.override',
  'inventory.jobs.run',
  'purchase.view',
  'purchase.supplier.manage',
  'purchase.supplier.bank.manage',
  'purchase.supplier.bank.verify',
  'purchase.supplier.bank.view',
  'purchase.supplier.ledger.view',
  'purchase.order.create',
  'purchase.order.approve',
  'purchase.order.approve.unlimited',
  'purchase.order.send',
  'purchase.grn.create',
  'purchase.grn.approve_exception',
  'purchase.grn.reverse',
  'purchase.bill.create',
  'purchase.bill.direct',
  'purchase.bill.override',
  'purchase.return.create',
  'purchase.payment.create',
  'purchase.settings.manage',
  'reports.purchase',
  'customer.view',
  'customer.create',
  'customer.update',
  'customer.category.manage',
  'customer.consent',
  'customer.ledger.view',
  'credit.limit.manage',
  'credit.terms.manage',
  'credit.hold',
  'receipt.create',
  'receipt.allocate',
  'reports.receivables',
  'sales.view',
  'sales.pos.use',
  'sales.payment',
  'sales.credit',
  'sales.credit.override',
  'sales.discount',
  'sales.discount.unlimited',
  'sales.below_cost',
  'sales.price.override',
  'sales.price.override.unlimited',
  'sales.batch.override',
  'sales.wholesale',
  'sales.invoice.print',
  'sales.return',
  'sales.return.refund.unlimited',
  'sales.invoice.cancel',
  'sales.settings.manage',
  'pos.shift',
  'pos.dayend',
  'pos.dayend.override',
  'reports.sales',
]);
const registry = new ProvisionerRegistry().register(identityProvisioner);

interface T {
  id: string;
  ctx: (actor?: string) => RequestContext;
  branch: string;
  branch2: string;
}
const tx = <R>(t: T, fn: Parameters<typeof withTenant<R>>[2], actor?: string) => withTenant(db.app, t.ctx(actor), fn);
const codeOf = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === c, c);
let n = 0;
const body = (t: T, roleIds: string[], over: Record<string, unknown> = {}) => {
  n++;
  return { username: `user${n}x`, fullName: `Staff Member ${n}`, mobile: `90000${String(10000 + n)}`, roleIds, branchIds: [t.branch], ...over };
};

async function franchise(limitUsers: number | null, entOver: Record<string, boolean | number | null> = {}): Promise<T> {
  const plan = await publishedPlan(db, `P${++n}X`, fullEntitlements({ 'limit.users': limitUsers, ...entOver }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  assert.equal(r.provisioning.franchiseStatus, 'ACTIVE');
  const id = r.created.tenantId;
  const branch = uuidv7();
  const branch2 = uuidv7();
  for (const [b, c] of [
    [branch, 'MAIN'],
    [branch2, 'SECOND'],
  ] as const)
    await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, $3, $3)`, [id, b, c]);
  return { id, branch, branch2, ctx: (actor = uuidv7()) => ({ tenantId: id, actorId: actor, correlationId: 'identity-test' }) };
}
const roleByKey = async (t: T, key: string): Promise<RoleView> => (await tx(t, (x) => listRoles(x))).find((r) => r.systemKey === key)!;

before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

test('provisioner: system roles with default permissions are created per franchise, idempotently, without touching customisation', async () => {
  const t = await franchise(10);
  const roles = await tx(t, (x) => listRoles(x));
  assert.equal(roles.filter((r) => r.isSystem).length, 9);
  assert.deepEqual((await roleByKey(t, 'franchise_admin')).permissions.sort(), [...ALL].sort());
  assert.deepEqual((await roleByKey(t, 'cashier')).permissions.sort(), [
    'customer.create',
    'customer.view',
    'identity.session.view',
    'inventory.view',
    'org.config.view',
    'pos.shift',
    'product.view',
    'receipt.create',
    'sales.credit',
    'sales.discount',
    'sales.invoice.print',
    'sales.payment',
    'sales.pos.use',
    'sales.price.override',
    'sales.return',
    'sales.view',
  ]);
  await tx(t, (x) => createRole(x, ALL, { name: 'My custom role' }));
  await tx(t, (x) => identityProvisioner.run(x, { tenantId: t.id, franchiseId: 'x', code: 'x' }));
  await tx(t, (x) => identityProvisioner.run(x, { tenantId: t.id, franchiseId: 'x', code: 'x' }));
  const again = await tx(t, (x) => listRoles(x));
  assert.equal(again.length, 10, 'no duplicates, custom role survives');
});

test('users: created PENDING_INVITE; duplicates are field-specific and tenant-scoped; strict input; PII-free audit; events carry ids only', async () => {
  const t = await franchise(10);
  const other = await franchise(10);
  const cashier = await roleByKey(t, 'cashier');
  const u = await tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], { username: 'Ravi.K', mobile: '9811111111', email: 'Ravi@Example.test' })));
  assert.equal(u.status, 'PENDING_INVITE');
  assert.equal(u.email, 'ravi@example.test');
  assert.equal(u.defaultBranchId, t.branch);
  for (const [over, field] of [
    [{ username: 'ravi.k', mobile: '9822222222' }, 'username'],
    [{ mobile: '9811111111' }, 'mobile'],
    [{ email: 'RAVI@example.test', mobile: '9833333333' }, 'email'],
  ] as const) {
    await assert.rejects(
      tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], over))),
      (e: unknown) => e instanceof DomainError && e.code === 'DUPLICATE' && e.details?.field === field,
      field,
    );
  }
  const oc = await roleByKey(other, 'cashier');
  await tx(other, (x) => createUser(x, deps, ALL, body(other, [oc.id], { username: 'Ravi.K', mobile: '9811111111' }))); // same identifiers in another franchise are fine
  await codeOf(
    tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], { status: 'ACTIVE' }))),
    'VALIDATION_FAILED',
  );
  await codeOf(
    tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], { keycloakSub: uuidv7() }))),
    'VALIDATION_FAILED',
  );
  const audit = await db.admin.query(`SELECT detail::text AS d FROM shared.audit_event WHERE tenant_id = $1 AND action = 'identity.user.create'`, [t.id]);
  assert.ok(!/9811111111|ravi/i.test(audit.rows.map((r) => r.d).join()), 'audit holds no PII');
  const ev = await db.admin.query(`SELECT payload::text AS p FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'UserCreated'`, [t.id]);
  assert.ok(!/9811111111|ravi/i.test(ev.rows.map((r) => r.p).join()));
  const mine = await tx(t, (x) => listUsers(x, {}));
  const theirs = await tx(other, (x) => listUsers(x, {}));
  assert.equal(mine.items.length, 1);
  assert.equal(theirs.items.length, 1);
  assert.notEqual(mine.items[0]!.id, theirs.items[0]!.id);
});

test('users: branch scope is validated (foreign branch, default outside the list, nothing assigned); roles must exist in this franchise; delegation is enforced', async () => {
  const t = await franchise(10);
  const other = await franchise(10);
  const cashier = await roleByKey(t, 'cashier');
  const admin = await roleByKey(t, 'franchise_admin');
  const otherCashier = await roleByKey(other, 'cashier');
  await codeOf(
    tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], { branchIds: [other.branch] }))),
    'VALIDATION_FAILED',
  );
  await codeOf(
    tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], { defaultBranchId: t.branch2 }))),
    'VALIDATION_FAILED',
  );
  await codeOf(
    tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], { branchIds: [] }))),
    'VALIDATION_FAILED',
  );
  await codeOf(
    tx(t, (x) => createUser(x, deps, ALL, body(t, [otherCashier.id]))),
    'VALIDATION_FAILED',
  );
  const all = await tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id], { allBranches: true, branchIds: undefined })));
  assert.equal(all.allBranches, true);
  const limited = new Set([
    'identity.session.view',
    'identity.user.manage',
    'inventory.view',
    'org.config.view',
    'product.view',
    'customer.create',
    'customer.view',
    'pos.shift',
    'receipt.create',
    'sales.credit',
    'sales.discount',
    'sales.invoice.print',
    'sales.payment',
    'sales.pos.use',
    'sales.price.override',
    'sales.return',
    'sales.view',
  ]);
  await assert.rejects(
    tx(t, (x) => createUser(x, deps, limited, body(t, [admin.id]))),
    (e: unknown) => e instanceof DomainError && e.code === 'FORBIDDEN',
  );
  await tx(t, (x) => createUser(x, deps, limited, body(t, [cashier.id])));
});

test('seats: the plan user limit holds under concurrency; deactivation frees a seat; reactivation re-checks the limit', async () => {
  const t = await franchise(3);
  const cashier = await roleByKey(t, 'cashier');
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id])))));
  const ok = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>[];
  assert.equal(ok.length, 3, 'exactly the licensed number of users');
  for (const r of results) if (r.status === 'rejected') assert.equal((r.reason as DomainError).code, 'PLAN_LIMIT_REACHED');
  await tx(t, (x) => deactivateUser(x, ok[0]!.value.id));
  const replacement = await tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id])));
  await codeOf(
    tx(t, (x) => reactivateUser(x, ok[0]!.value.id)),
    'PLAN_LIMIT_REACHED',
  );
  await tx(t, (x) => deactivateUser(x, replacement.id));
  assert.equal((await tx(t, (x) => reactivateUser(x, ok[0]!.value.id))).status, 'PENDING_INVITE');
});

test('last admin: cannot be deactivated or lose the admin role; parallel deactivation of two admins leaves one', async () => {
  const t = await franchise(10);
  const admin = await roleByKey(t, 'franchise_admin');
  const cashier = await roleByKey(t, 'cashier');
  const a = await tx(t, (x) => createUser(x, deps, ALL, body(t, [admin.id])));
  await codeOf(
    tx(t, (x) => deactivateUser(x, a.id)),
    'LAST_ADMIN',
  );
  await codeOf(
    tx(t, (x) => updateUser(x, deps, ALL, a.id, { roleIds: [cashier.id] }, a.version)),
    'LAST_ADMIN',
  );
  const b = await tx(t, (x) => createUser(x, deps, ALL, body(t, [admin.id])));
  const res = await Promise.allSettled([tx(t, (x) => deactivateUser(x, a.id)), tx(t, (x) => deactivateUser(x, b.id))]);
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1, 'one of the two wins, the other is refused');
  assert.ok(res.some((r) => r.status === 'rejected' && (r.reason as DomainError).code === 'LAST_ADMIN'));
  const left = await tx(t, (x) => listUsers(x, { status: 'PENDING_INVITE' }));
  assert.equal(left.items.length, 1);
});

test('update: optimistic lock, role/branch replacement, deactivated users are not editable, username/mobile are immutable here', async () => {
  const t = await franchise(10);
  const cashier = await roleByKey(t, 'cashier');
  const keeper = await roleByKey(t, 'inventory_keeper');
  const u = await tx(t, (x) => createUser(x, deps, ALL, body(t, [cashier.id])));
  const up = await tx(t, (x) =>
    updateUser(
      x,
      deps,
      ALL,
      u.id,
      { roleIds: [keeper.id], branchIds: [t.branch, t.branch2], defaultBranchId: t.branch2, fullName: 'Renamed Person' },
      u.version,
    ),
  );
  assert.deepEqual(up.roleIds, [keeper.id]);
  assert.equal(up.branchIds.length, 2);
  assert.equal(up.version, u.version + 1);
  await assert.rejects(
    tx(t, (x) => updateUser(x, deps, ALL, u.id, { fullName: 'Stale Write' }, u.version)),
    (e: unknown) => e instanceof DomainError && e.code === 'STALE_VERSION',
  );
  await codeOf(
    tx(t, (x) => updateUser(x, deps, ALL, u.id, { username: 'hijack1' }, up.version)),
    'VALIDATION_FAILED',
  );
  await codeOf(
    tx(t, (x) => updateUser(x, deps, ALL, u.id, { mobile: '9999999999' }, up.version)),
    'VALIDATION_FAILED',
  );
  await codeOf(
    tx(t, (x) => updateUser(x, deps, ALL, u.id, { allBranches: false, branchIds: [] }, up.version)),
    'VALIDATION_FAILED',
  );
  const d = await tx(t, (x) => deactivateUser(x, u.id));
  await codeOf(
    tx(t, (x) => updateUser(x, deps, ALL, u.id, { fullName: 'Still Editing' }, d.version)),
    'INVALID_TRANSITION',
  );
  await codeOf(
    tx(t, (x) => deactivateUser(x, u.id)),
    'INVALID_TRANSITION',
  );
});

test('roles: clone, rename, delete rules, system roles immutable, delegation, catalogue and licence checks, optimistic lock', async () => {
  const t = await franchise(10, { 'module.hr': false });
  await db.admin.query(`INSERT INTO identity.permission (code, module, description) VALUES ('hr.attendance.view', 'hr', 't') ON CONFLICT DO NOTHING`);
  const cashier = await roleByKey(t, 'cashier');
  const clone = await tx(t, (x) => createRole(x, ALL, { name: 'Senior Cashier', cloneFromRoleId: cashier.id }));
  assert.equal(clone.isSystem, false);
  assert.deepEqual(clone.permissions, cashier.permissions);
  await assert.rejects(
    tx(t, (x) => createRole(x, ALL, { name: 'senior cashier' })),
    (e: unknown) => e instanceof DomainError && e.code === 'DUPLICATE' && e.details?.field === 'name',
  );
  await codeOf(
    tx(t, (x) => renameRole(x, cashier.id, 'Hacked', cashier.version)),
    'SYSTEM_ROLE_IMMUTABLE',
  );
  await codeOf(
    tx(t, (x) => setRolePermissions(x, ALL, cashier.id, [], cashier.version)),
    'SYSTEM_ROLE_IMMUTABLE',
  );
  await codeOf(
    tx(t, (x) => deleteRole(x, cashier.id)),
    'SYSTEM_ROLE_IMMUTABLE',
  );

  const more = await tx(t, (x) => setRolePermissions(x, ALL, clone.id, ['identity.session.view', 'identity.approval.review'], clone.version));
  assert.equal(more.version, clone.version + 1);
  await codeOf(
    tx(t, (x) => setRolePermissions(x, ALL, clone.id, ['identity.session.view'], clone.version)),
    'STALE_VERSION',
  );
  await codeOf(
    tx(t, (x) => setRolePermissions(x, ALL, clone.id, ['identity.nope.x'], more.version)),
    'VALIDATION_FAILED',
  );
  await codeOf(
    tx(t, (x) => setRolePermissions(x, new Set([...ALL, 'hr.attendance.view']), clone.id, ['hr.attendance.view'], more.version)),
    'MODULE_NOT_ENABLED',
  );
  await codeOf(
    tx(t, (x) => setRolePermissions(x, new Set(['identity.session.view']), clone.id, ['identity.session.view', 'identity.user.manage'], more.version)),
    'FORBIDDEN',
  );
  const cat = await tx(t, (x) => listPermissions(x));
  assert.equal(cat.find((p) => p.code === 'hr.attendance.view')?.enabled, false);
  assert.equal(cat.find((p) => p.code === 'identity.user.manage')?.enabled, true);

  await tx(t, (x) => createUser(x, deps, ALL, body(t, [clone.id])));
  await assert.rejects(
    tx(t, (x) => deleteRole(x, clone.id)),
    (e: unknown) => e instanceof DomainError && e.code === 'ROLE_IN_USE',
  );
  const spare = await tx(t, (x) => createRole(x, ALL, { name: 'Spare role' }));
  await tx(t, (x) => deleteRole(x, spare.id));
  await codeOf(
    tx(t, (x) => deleteRole(x, spare.id)),
    'NOT_FOUND',
  );
});

test('access resolution: permissions come from the directory, role changes apply at once, deactivated / pending / unknown users get nothing, branch scope fails closed', async () => {
  const t = await franchise(10);
  const other = await franchise(10);
  const sub = uuidv7();
  const keeper = await roleByKey(t, 'inventory_keeper');
  const mgr = await roleByKey(t, 'branch_manager');
  const u = await tx(t, (x) => createUser(x, deps, ALL, body(t, [keeper.id])));
  assert.equal(await tx(t, (x) => resolveSubjectAccess(x, sub)), null, 'no directory entry yet');
  assert.equal((await tx(t, (x) => linkIdentity(x, u.id, sub))).status, 'ACTIVE');
  let acc = (await tx(t, (x) => resolveSubjectAccess(x, sub)))!;
  assert.deepEqual([...acc.permissions].sort(), [
    'identity.session.view',
    'inventory.adjust.create',
    'inventory.batch.manage',
    'inventory.damage',
    'inventory.opening',
    'inventory.reorder.manage',
    'inventory.transfer',
    'inventory.view',
    'org.config.view',
    'product.barcode',
    'product.brand.manage',
    'product.category.manage',
    'product.create',
    'product.export',
    'product.import',
    'product.uom.manage',
    'product.update',
    'product.view',
    'purchase.grn.create',
    'purchase.view',
  ]);
  assert.deepEqual(acc.branchScope, [t.branch]);

  const cur = (await tx(t, (x) => listUsers(x, {}))).items[0]!;
  await tx(t, (x) => updateUser(x, deps, ALL, u.id, { roleIds: [keeper.id, mgr.id] }, cur.version));
  acc = (await tx(t, (x) => resolveSubjectAccess(x, sub)))!;
  assert.ok(acc.permissions.includes('identity.approval.review'), 'a role change is visible to the very next resolution');

  assert.equal(await tx(other, (x) => resolveSubjectAccess(x, sub)), null, "another franchise cannot resolve this franchise's subject");
  await codeOf(
    tx(other, (x) => linkIdentity(x, u.id, uuidv7())),
    'NOT_FOUND',
  );

  await tx(t, (x) => updateUser(x, deps, ALL, u.id, { allBranches: true }, cur.version + 1));
  assert.deepEqual((await tx(t, (x) => resolveSubjectAccess(x, sub)))!.branchScope, [], 'all_branches = unrestricted within the franchise');
  await db.admin.query(`UPDATE identity.user_account SET all_branches = false WHERE id = $1`, [u.id]);
  await db.admin.query(`DELETE FROM identity.user_branch WHERE user_id = $1`, [u.id]);
  assert.deepEqual((await tx(t, (x) => resolveSubjectAccess(x, sub)))!.branchScope, [ZERO_UUID], 'no assignment => matches no branch (never "all")');

  await tx(t, (x) => deactivateUser(x, u.id));
  const dead = (await tx(t, (x) => resolveSubjectAccess(x, sub)))!;
  assert.equal(dead.status, 'DEACTIVATED');
  assert.deepEqual(dead.permissions, []);
  await codeOf(
    tx(t, (x) => linkIdentity(x, u.id, uuidv7())),
    'INVALID_TRANSITION',
  );
  const p = await tx(t, (x) => createUser(x, deps, ALL, body(t, [keeper.id])));
  await tx(t, (x) => linkIdentity(x, p.id, uuidv7()));
  await assert.rejects(
    tx(t, (x) => linkIdentity(x, p.id, sub)),
    (e: unknown) => e instanceof DomainError && e.code === 'DUPLICATE',
  );
});

test("role limits: validated, highest limit across a user's roles, unset stays unset, system roles immutable", async () => {
  const t = await franchise(10);
  const a = await tx(t, (x) => createRole(x, ALL, { name: 'Limit A' }));
  const b = await tx(t, (x) => createRole(x, ALL, { name: 'Limit B' }));
  await tx(t, (x) => setRoleLimits(x, a.id, { limits: { line_discount_pct: 5, cash_refund_amount: '1000.50' } }, a.version));
  await tx(t, (x) => setRoleLimits(x, b.id, { limits: { line_discount_pct: '8' } }, b.version));
  const u = await tx(t, (x) => createUser(x, deps, ALL, body(t, [a.id, b.id])));
  assert.equal(await tx(t, (x) => getEffectiveLimit(x, u.id, 'line_discount_pct')), '8.0000');
  assert.equal(await tx(t, (x) => getEffectiveLimit(x, u.id, 'cash_refund_amount')), '1000.5000');
  assert.equal(await tx(t, (x) => getEffectiveLimit(x, u.id, 'po_value_without_approval')), null);
  const cur = (await tx(t, (x) => listRoles(x))).find((r) => r.id === a.id)!;
  for (const bad of [{ line_discount_pct: 101 }, { line_discount_pct: -1 }, { cash_refund_amount: 'abc' }, { unknown_limit: 1 }]) {
    await codeOf(
      tx(t, (x) => setRoleLimits(x, a.id, { limits: bad }, cur.version)),
      'VALIDATION_FAILED',
    );
  }
  const sys = await roleByKey(t, 'cashier');
  await codeOf(
    tx(t, (x) => setRoleLimits(x, sys.id, { limits: { line_discount_pct: 5 } }, sys.version)),
    'SYSTEM_ROLE_IMMUTABLE',
  );
  await assert.rejects(
    db.admin.query(`UPDATE identity.role_limit SET value = 150 WHERE role_id = $1 AND limit_key = 'line_discount_pct'`, [b.id]),
    /role_limit_pct/,
  );
});

test('approvals: pending until decided by someone else; self-approval, missing permission, stale payload and double decisions are all refused', async () => {
  const t = await franchise(10);
  const maker = uuidv7();
  const checker = uuidv7();
  const ref = uuidv7();
  const payload = { discountPct: 8, invoice: ref };
  const req = await tx(
    t,
    (x) =>
      requestApproval(x, {
        kind: 'sales.discount',
        referenceType: 'sales.invoice',
        referenceId: ref,
        payload,
        requestedValue: '8',
        limitValue: '5',
        reason: 'customer bulk order',
      }),
    maker,
  );
  assert.equal(req.status, 'PENDING');
  assert.equal(req.payloadHash, requestHash(payload));
  await assert.rejects(
    tx(
      t,
      (x) =>
        requestApproval(x, {
          kind: 'sales.discount',
          referenceType: 'sales.invoice',
          referenceId: ref,
          payload,
          requestedValue: '8',
          limitValue: '5',
          reason: 'duplicate request',
        }),
      maker,
    ),
    (e: unknown) => e instanceof DomainError && e.code === 'APPROVAL_ALREADY_PENDING',
  );
  await codeOf(
    tx(t, (x) => decideApproval(x, ALL, req.id, 'APPROVED', { expectedPayloadHash: req.payloadHash }), maker).then((r) => r),
    'SELF_APPROVAL_FORBIDDEN',
  );
  await codeOf(
    tx(t, (x) => decideApproval(x, new Set(['identity.session.view']), req.id, 'APPROVED', { expectedPayloadHash: req.payloadHash }), checker),
    'FORBIDDEN',
  );
  await codeOf(
    tx(t, (x) => decideApproval(x, ALL, req.id, 'APPROVED', { expectedPayloadHash: requestHash({ ...payload, discountPct: 9 }) }), checker),
    'APPROVAL_STALE',
  );
  const done = await tx(t, (x) => decideApproval(x, ALL, req.id, 'APPROVED', { expectedPayloadHash: req.payloadHash, note: 'ok' }), checker);
  assert.equal(done.approval.status, 'APPROVED');
  assert.equal(done.approval.decidedBy, checker);
  const again = await tx(t, (x) => decideApproval(x, ALL, req.id, 'APPROVED', { expectedPayloadHash: req.payloadHash }), checker);
  assert.equal(again.replayed, true, 'same decision again is an idempotent no-op');
  await codeOf(
    tx(t, (x) => decideApproval(x, ALL, req.id, 'REJECTED', { expectedPayloadHash: req.payloadHash }), checker),
    'INVALID_TRANSITION',
  );
  await codeOf(
    tx(t, (x) => decideApproval(x, ALL, req.id, 'APPROVED', { expectedPayloadHash: req.payloadHash }), uuidv7()),
    'INVALID_TRANSITION',
  );
  // the database enforces the same rules independently of the application
  const r2 = await tx(
    t,
    (x) =>
      requestApproval(x, {
        kind: 'sales.discount',
        referenceType: 'sales.invoice',
        referenceId: uuidv7(),
        payload: 1,
        requestedValue: '1',
        limitValue: '0',
        reason: 'second request',
      }),
    maker,
  );
  await assert.rejects(
    db.admin.query(`UPDATE identity.approval_request SET status = 'APPROVED', decided_by = requester_id, decided_at = now() WHERE id = $1`, [r2.id]),
    /approval_no_self_decision/,
  );
  await assert.rejects(db.admin.query(`UPDATE identity.approval_request SET requested_value = 1000 WHERE id = $1`, [req.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM identity.approval_request WHERE id = $1`, [req.id]), /IMMUTABLE_RECORD/);
  // after the first request is closed, a new request for the same object (changed payload) is allowed
  await tx(
    t,
    (x) =>
      requestApproval(x, {
        kind: 'sales.discount',
        referenceType: 'sales.invoice',
        referenceId: ref,
        payload: { ...payload, discountPct: 9 },
        requestedValue: '9',
        limitValue: '5',
        reason: 'changed order',
      }),
    maker,
  );
});

test("tenant isolation (UC-035): franchise B cannot see or change franchise A's identity data, even with raw SQL under the app role", async () => {
  const a = await franchise(10);
  const b = await franchise(10);
  const roleA = await roleByKey(a, 'cashier');
  const ua = await tx(a, (x) => createUser(x, deps, ALL, body(a, [roleA.id])));
  const seen = await tx(b, (x) => x.query(`SELECT id FROM identity.user_account WHERE id = $1`, [ua.id]));
  assert.equal(seen.rowCount, 0);
  await codeOf(
    tx(b, (x) => deactivateUser(x, ua.id)),
    'NOT_FOUND',
  );
  await codeOf(
    tx(b, (x) => renameRole(x, roleA.id, 'Stolen', 1)),
    'NOT_FOUND',
  );
  const upd = await tx(b, (x) => x.query(`UPDATE identity.user_account SET full_name = 'x' WHERE id = $1`, [ua.id]));
  assert.equal(upd.rowCount, 0);
  await assert.rejects(
    tx(b, (x) => x.query(`INSERT INTO identity.user_role (tenant_id, user_id, role_id) VALUES ($1, $2, $3)`, [b.id, ua.id, roleA.id])),
    /REFERENCE_NOT_FOUND|foreign key|row-level security/i,
  );
  assert.equal((await db.app.query(`SELECT 1 FROM identity.user_account`)).rowCount, 0, 'no tenant context => no rows');
});
