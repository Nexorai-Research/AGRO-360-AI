import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import {
  addIncidentNote,
  assignIncident,
  createIncident,
  createUser,
  deactivateUser,
  getIncident,
  getPreferences,
  getSecurityPolicy,
  handleIdentityEvent,
  identityProvisioner,
  idpUsername,
  linkIdentity,
  listDevices,
  listIncidents,
  listRoles,
  listSecurityEvents,
  maskIp,
  reactivateUser,
  recordSecurityEvent,
  registerDevice,
  revokeDevice,
  setDevicePermissions,
  transitionIncident,
  updatePreferences,
  updateSecurityPolicy,
  verifyDevice,
} from '#identity';
import type { IdentityProvider, IdpSession } from '#identity';
import { allBranchesExist } from '#org';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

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
let n = 0;

interface T {
  id: string;
  branch: string;
  branch2: string;
  cashier: string;
  keeper: string;
  userId: string;
}
const ctx = (t: T) => ({ tenantId: t.id, actorId: uuidv7(), correlationId: 'sec-test' });
const run = <R>(t: T, fn: Parameters<typeof withTenant<R>>[2]) => withTenant(db.app, ctx(t), fn);
const codeOf = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === c, c);

async function franchise(): Promise<T> {
  const plan = await publishedPlan(db, `S${++n}SEC`, fullEntitlements({ 'limit.users': 50 }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  const id = r.created.tenantId;
  const [branch, branch2] = [uuidv7(), uuidv7()];
  for (const [b, c] of [
    [branch, 'MAIN'],
    [branch2, 'SECOND'],
  ] as const)
    await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, $3, $3)`, [id, b, c]);
  const t = { id, branch, branch2, cashier: '', keeper: '', userId: '' };
  const roles = await run(t, (x) => listRoles(x));
  t.cashier = roles.find((x) => x.systemKey === 'cashier')!.id;
  t.keeper = roles.find((x) => x.systemKey === 'inventory_keeper')!.id;
  const u = await run(t, (x) =>
    createUser(x, deps, ALL, {
      username: `u${n}sec`,
      fullName: 'Sec Tester',
      mobile: `9100${String(100000 + n)}`,
      email: `sec${n}@example.test`,
      roleIds: [t.cashier, t.keeper],
      branchIds: [branch, branch2],
    }),
  );
  t.userId = u.id;
  return t;
}

before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

test('preferences: defaults, language falls back to English, default branch must be assigned, only the allow-listed fields', async () => {
  const t = await franchise();
  const d = await run(t, (x) => getPreferences(x, t.userId));
  assert.deepEqual([d.language, d.dateFormat, d.theme, d.printer], ['en', 'DD/MM/YYYY', 'light', null]);
  const p = await run(t, (x) =>
    updatePreferences(x, t.userId, {
      language: 'mr',
      theme: 'dark',
      dateFormat: 'YYYY-MM-DD',
      printer: 'Counter-1 80mm',
      displayName: 'Renamed Tester',
      defaultBranchId: t.branch2,
    }),
  );
  assert.deepEqual(
    [p.language, p.theme, p.dateFormat, p.printer, p.displayName, p.defaultBranchId],
    ['mr', 'dark', 'YYYY-MM-DD', 'Counter-1 80mm', 'Renamed Tester', t.branch2],
  );
  assert.equal((await run(t, (x) => updatePreferences(x, t.userId, { language: 'klingon' }))).language, 'en', 'unsupported language falls back to English');
  await codeOf(
    run(t, (x) => updatePreferences(x, t.userId, { defaultBranchId: uuidv7() })),
    'VALIDATION_FAILED',
  );
  await codeOf(
    run(t, (x) => updatePreferences(x, t.userId, { theme: 'neon' })),
    'VALIDATION_FAILED',
  );
  await codeOf(
    run(t, (x) => updatePreferences(x, t.userId, { status: 'ADMIN' })),
    'VALIDATION_FAILED',
  );
  const other = await franchise();
  await codeOf(
    run(other, (x) => getPreferences(x, t.userId)),
    'NOT_FOUND',
  ); // object-id substitution across franchises
  assert.equal(await run(other, (x) => updatePreferences(x, t.userId, { theme: 'dark' }).catch(() => 'blocked')), 'blocked');
});

test('security policy: source minimums can only be strengthened; versioned; audited', async () => {
  const t = await franchise();
  const def = await run(t, (x) => getSecurityPolicy(x));
  assert.deepEqual([def.minLength, def.historyCount, def.version], [8, 3, 0]);
  const up = await run(t, (x) =>
    updateSecurityPolicy(x, { minLength: 12, historyCount: 5, mfaRequiredRoles: ['franchise_admin', 'accountant', 'branch_manager'] }, 0),
  );
  assert.deepEqual([up.minLength, up.historyCount, up.version], [12, 5, 1]);
  for (const bad of [
    { minLength: 6 },
    { minLength: 100 },
    { historyCount: 2 },
    { requireLettersNumbers: false },
    { mfaRequiredRoles: ['root'] },
    { unknown: 1 },
  ]) {
    await codeOf(
      run(t, (x) => updateSecurityPolicy(x, bad, 1)),
      'VALIDATION_FAILED',
    );
  }
  await codeOf(
    run(t, (x) => updateSecurityPolicy(x, { minLength: 10 }, 0)),
    'STALE_VERSION',
  );
  await assert.rejects(db.admin.query(`UPDATE identity.security_policy SET min_length = 4 WHERE tenant_id = $1`, [t.id]), /min_length|check/i);
  const a = await db.admin.query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'identity.security.policy'`, [t.id]);
  assert.equal(a.rows[0].n, 1);
});

test("devices: key shown once and stored hashed; revoke is final and immediate; allow-list can never exceed the owner; other users' devices are separate", async () => {
  const t = await franchise();
  const { device, deviceKey } = await run(t, (x) => registerDevice(x, t.userId, { name: 'Counter tablet', platform: 'POS_TERMINAL' }));
  assert.equal(device.status, 'REGISTERED');
  const stored = await db.admin.query(`SELECT key_hash FROM identity.device WHERE id = $1`, [device.id]);
  assert.ok(!JSON.stringify(stored.rows).includes(deviceKey), 'raw key is never stored');
  assert.equal(stored.rows[0].key_hash.length, 64);
  assert.deepEqual(await run(t, (x) => verifyDevice(x, t.userId, device.id, deviceKey)), { ok: true, permissions: null });
  assert.deepEqual(await run(t, (x) => verifyDevice(x, t.userId, device.id, 'wrong-key')), { ok: false, reason: 'KEY_MISMATCH' });
  assert.deepEqual(await run(t, (x) => verifyDevice(x, uuidv7(), device.id, deviceKey)), { ok: false, reason: 'NOT_OWNER' });
  assert.deepEqual(await run(t, (x) => verifyDevice(x, t.userId, uuidv7(), deviceKey)), { ok: false, reason: 'UNKNOWN' });

  await codeOf(
    run(t, (x) => setDevicePermissions(x, device.id, ['identity.user.manage'])),
    'FORBIDDEN',
  ); // owner is a cashier/keeper: no user.manage
  const narrowed = await run(t, (x) => setDevicePermissions(x, device.id, ['identity.session.view']));
  assert.deepEqual(narrowed.permissions, ['identity.session.view']);
  assert.deepEqual(await run(t, (x) => verifyDevice(x, t.userId, device.id, deviceKey)), { ok: true, permissions: ['identity.session.view'] });

  await codeOf(
    run(t, (x) => revokeDevice(x, device.id, 'no')),
    'VALIDATION_FAILED',
  );
  const revoked = await run(t, (x) => revokeDevice(x, device.id, 'tablet was lost'));
  assert.equal(revoked.status, 'REVOKED');
  assert.equal((await run(t, (x) => revokeDevice(x, device.id, 'tablet was lost'))).status, 'REVOKED', 'idempotent');
  assert.deepEqual(await run(t, (x) => verifyDevice(x, t.userId, device.id, deviceKey)), { ok: false, reason: 'REVOKED' });
  await codeOf(
    run(t, (x) => setDevicePermissions(x, device.id, [])),
    'INVALID_TRANSITION',
  );
  await assert.rejects(db.admin.query(`UPDATE identity.device SET status = 'REGISTERED', revoked_at = NULL WHERE id = $1`, [device.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM identity.device WHERE id = $1`, [device.id]), /IMMUTABLE_RECORD/);
  await codeOf(
    run(t, (x) => registerDevice(x, t.userId, { name: 'x', platform: 'TOASTER' })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(t, (x) => listDevices(x, { userId: t.userId }))).length, 1);
  const other = await franchise();
  assert.equal((await run(other, (x) => listDevices(x, {}))).length, 0, 'other franchise sees none');
});

test('security events: stored append-only, IP displayed masked; anomaly rules open ONE incident per subject; token reuse is high severity', async () => {
  const t = await franchise();
  assert.equal(maskIp('203.0.113.77'), '203.0.*.*');
  assert.equal(maskIp('2001:db8:85a3::8a2e'), '2001:db8::*');
  assert.equal(maskIp(null), null);
  const a = await run(t, (x) => recordSecurityEvent(x, { type: 'LOGIN_FAILED', userId: t.userId, ip: '10.0.0.1' }));
  assert.equal(a.incidentId, null);
  for (const ip of ['10.0.0.2', '10.0.0.3', '10.0.0.4']) await run(t, (x) => recordSecurityEvent(x, { type: 'LOGIN_FAILED', userId: t.userId, ip }));
  const fifth = await run(t, (x) => recordSecurityEvent(x, { type: 'LOGIN_FAILED', userId: t.userId, ip: '10.0.0.5' }));
  assert.ok(fifth.incidentId, '5 failures from 3+ addresses within the window open an incident');
  const sixth = await run(t, (x) => recordSecurityEvent(x, { type: 'LOGIN_FAILED', userId: t.userId, ip: '10.0.0.6' }));
  assert.equal(sixth.incidentId, null, 'no alert storm: one open incident per rule and subject');
  const same = await run(t, (x) => listIncidents(x));
  assert.equal(same.length, 1);
  assert.equal(same[0]!.source, 'ANOMALY_RULE');
  assert.equal(same[0]!.severity, 'MEDIUM');
  const reuse = await run(t, (x) => recordSecurityEvent(x, { type: 'TOKEN_REUSE', userId: t.userId, ip: '198.51.100.9' }));
  assert.ok(reuse.incidentId);
  assert.equal((await run(t, (x) => getIncident(x, reuse.incidentId!))).severity, 'HIGH');
  const ev = await run(t, (x) => listSecurityEvents(x, { type: 'LOGIN_FAILED' }));
  assert.ok(
    ev.every((e) => e.ip?.endsWith('.*.*')),
    'IPs are masked in every read',
  );
  await assert.rejects(db.admin.query(`UPDATE identity.security_event SET type = 'LOGIN_SUCCESS'`), /IMMUTABLE_RECORD/);
  await codeOf(
    run(t, (x) => recordSecurityEvent(x, { type: 'MADE_UP' })),
    'VALIDATION_FAILED',
  );
  const out = await db.admin.query(`SELECT event_type FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'LoginAnomalyDetected'`, [t.id]);
  assert.equal(out.rowCount, 2);
  // failures from ONE address (a user mistyping) do not trigger the rule
  const calm = await franchise();
  for (let i = 0; i < 8; i++) await run(calm, (x) => recordSecurityEvent(x, { type: 'LOGIN_FAILED', userId: calm.userId, ip: '10.1.1.1' }));
  assert.equal((await run(calm, (x) => listIncidents(x))).length, 0);
});

test('incident workflow: valid transitions only, optimistic lock, closed is final, notes append-only, assignee must be an active user', async () => {
  const t = await franchise();
  const i = await run(t, (x) => createIncident(x, { title: 'Suspicious refund pattern', severity: 'HIGH', subjectUserId: t.userId }));
  assert.equal(i.status, 'OPEN');
  await codeOf(
    run(t, (x) => createIncident(x, { title: 'x', severity: 'HIGH' })),
    'VALIDATION_FAILED',
  );
  await codeOf(
    run(t, (x) => transitionIncident(x, i.id, 'CLOSED', i.version)),
    'INVALID_TRANSITION',
  );
  const inv = await run(t, (x) => transitionIncident(x, i.id, 'INVESTIGATING', i.version));
  await codeOf(
    run(t, (x) => transitionIncident(x, i.id, 'RESOLVED', i.version)),
    'STALE_VERSION',
  );
  const withNote = await run(t, (x) => addIncidentNote(x, i.id, 'Contacted branch manager'));
  assert.equal(withNote.notes.length, 1);
  await codeOf(
    run(t, (x) => assignIncident(x, i.id, uuidv7())),
    'VALIDATION_FAILED',
  );
  await db.admin.query(`UPDATE identity.user_account SET status = 'ACTIVE' WHERE id = $1`, [t.userId]);
  const assigned = await run(t, (x) => assignIncident(x, i.id, t.userId));
  assert.equal(assigned.assigneeId, t.userId);
  const res = await run(t, (x) => transitionIncident(x, i.id, 'RESOLVED', assigned.version));
  const closed = await run(t, (x) => transitionIncident(x, i.id, 'CLOSED', res.version));
  assert.equal(closed.status, 'CLOSED');
  await codeOf(
    run(t, (x) => transitionIncident(x, i.id, 'INVESTIGATING', closed.version)),
    'INVALID_TRANSITION',
  );
  await assert.rejects(db.admin.query(`DELETE FROM identity.incident_note WHERE incident_id = $1`, [i.id]), /IMMUTABLE_RECORD/);
  void inv;
  const other = await franchise();
  await codeOf(
    run(other, (x) => getIncident(x, i.id)),
    'NOT_FOUND',
  );
});

// ---- IdP synchronisation (UC-004 invite, UC-022 session revocation on deactivation) ----------------------------------------------------------
class FakeIdp implements IdentityProvider {
  calls: string[] = [];
  users = new Map<string, string>();
  fail = false;
  async createUser(u: { username: string; tenantId: string }) {
    if (this.fail) throw new Error('idp down');
    this.calls.push(`create:${u.username}`);
    const sub = this.users.get(u.username) ?? uuidv7();
    this.users.set(u.username, sub);
    return { sub };
  }
  async sendInvite(sub: string) {
    this.calls.push(`invite:${sub}`);
  }
  async setEnabled(sub: string, enabled: boolean) {
    if (this.fail) throw new Error('idp down');
    this.calls.push(`enabled:${enabled}`);
    void sub;
  }
  async revokeSessions() {
    this.calls.push('revoke');
  }
  async listSessions(): Promise<IdpSession[]> {
    return [];
  }
  async revokeSession() {
    return false;
  }
  async unlock() {}
  async resetMfa() {}
}

test('IdP sync consumer: UserCreated creates + links + invites; UserDeactivated disables + revokes; redelivery is a no-op; IdP outage retries cleanly', async () => {
  const t = await franchise();
  const idp = new FakeIdp();
  const u = await run(t, (x) =>
    createUser(x, deps, ALL, {
      username: 'sync.user',
      fullName: 'Sync User',
      mobile: '9122222222',
      email: 'sync@example.test',
      roleIds: [t.cashier],
      branchIds: [t.branch],
    }),
  );
  const created = (
    await db.admin.query(
      `SELECT id, tenant_id, event_type, payload FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'UserCreated' AND payload->>'userId' = $2`,
      [t.id, u.id],
    )
  ).rows[0];
  const code = (await db.admin.query(`SELECT code FROM platform.tenant WHERE id = $1`, [t.id])).rows[0].code as string;

  idp.fail = true;
  await assert.rejects(handleIdentityEvent(db.app, idp, created), /idp down/);
  const pending = (await db.admin.query(`SELECT status, keycloak_sub FROM identity.user_account WHERE id = $1`, [u.id])).rows[0];
  assert.deepEqual([pending.status, pending.keycloak_sub], ['PENDING_INVITE', null], 'a failed IdP call leaves nothing half-done');
  idp.fail = false;
  assert.equal(await handleIdentityEvent(db.app, idp, created), 'handled');
  assert.equal(await handleIdentityEvent(db.app, idp, created), 'duplicate');
  assert.equal(idp.calls.filter((c) => c.startsWith('create:')).length, 1);
  assert.deepEqual(
    idp.calls.filter((c) => c.startsWith('create:')),
    [`create:${idpUsername('sync.user', code)}`],
  );
  const linked = (await db.admin.query(`SELECT status, keycloak_sub FROM identity.user_account WHERE id = $1`, [u.id])).rows[0];
  assert.equal(linked.status, 'ACTIVE');
  assert.ok(idp.calls.some((c) => c === `invite:${linked.keycloak_sub}`));

  await run(t, (x) => deactivateUser(x, u.id));
  const deact = (
    await db.admin.query(`SELECT id, tenant_id, event_type, payload FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'UserDeactivated'`, [t.id])
  ).rows[0];
  idp.calls.length = 0;
  assert.equal(await handleIdentityEvent(db.app, idp, deact), 'handled');
  assert.deepEqual(idp.calls, ['enabled:false', 'revoke']);
  await run(t, (x) => reactivateUser(x, u.id));
  const react = (
    await db.admin.query(`SELECT id, tenant_id, event_type, payload FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = 'UserReactivated'`, [t.id])
  ).rows[0];
  idp.calls.length = 0;
  await handleIdentityEvent(db.app, idp, react);
  assert.deepEqual(idp.calls, ['enabled:true']);
  assert.equal(await handleIdentityEvent(db.app, idp, { tenant_id: t.id, id: uuidv7(), event_type: 'InvoiceCommitted', payload: {} }), 'ignored');
  void linkIdentity;
});

test('FranchiseSuspended (M01 UC-008): live IdP sessions of every linked user are revoked once; accounts stay enabled; other franchises untouched', async () => {
  const t = await franchise();
  const other = await franchise();
  const idp = new FakeIdp();
  const mk = async (f: T, username: string, mobile: string) => {
    const u = await run(f, (x) =>
      createUser(x, deps, ALL, { username, fullName: 'Suspend Test', mobile, email: null, roleIds: [f.cashier], branchIds: [f.branch] }),
    );
    await run(f, (x) => linkIdentity(x, u.id, uuidv7()));
  };
  await mk(t, 'susp.one', '9133333331');
  await mk(t, 'susp.two', '9133333332');
  await mk(other, 'susp.other', '9133333333');
  const msg = { tenant_id: t.id, id: uuidv7(), event_type: 'FranchiseSuspended', payload: {} };
  assert.equal(await handleIdentityEvent(db.app, idp, msg), 'handled');
  assert.equal(idp.calls.filter((c) => c === 'revoke').length, 2, "only this franchise's two linked users");
  assert.ok(!idp.calls.some((c) => c.startsWith('enabled:')), 'accounts are not disabled, so reactivation needs no IdP work');
  assert.equal(await handleIdentityEvent(db.app, idp, msg), 'duplicate');
  assert.equal(idp.calls.filter((c) => c === 'revoke').length, 2);
});

test('devices: malformed ids match nothing instead of raising a database error', async () => {
  const t = await franchise();
  assert.deepEqual(await run(t, (x) => listDevices(x, { deviceId: 'undefined' })), []);
  assert.deepEqual(await run(t, (x) => listDevices(x, { userId: 'not-a-uuid' })), []);
});
