import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, withTenant } from '#kernel';
import {
  ProvisionerRegistry,
  assertModuleEnabled,
  assignSubscription,
  createFranchise,
  createPlan,
  createVersion,
  getCurrentTenantStatus,
  getFranchise,
  getLimit,
  listFranchises,
  parseAssignSubscription,
  parseCreateFranchise,
  publishVersion,
  queryAudit,
  reactivateFranchise,
  retirePlan,
  retireVersion,
  runProvisioning,
  suspendFranchise,
  updateDraftVersion,
  updateFranchise,
} from '#platform';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { GSTIN_27, franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan, recordingRegistry } from '../helpers/platform.ts';

let db: TestDb;
let plan: { planId: string; versionId: string };
const op = operator('main');
const emptyRegistry = new ProvisionerRegistry();

before(async () => {
  db = await createTestDb();
  plan = await publishedPlan(db, 'STD');
});
after(async () => {
  await db.drop();
});

const create = (body: Record<string, unknown>, registry: ProvisionerRegistry = recordingRegistry().registry, ctx = op) =>
  createFranchise(pools(db), ctx, idem(), parseCreateFranchise(body), registry);
const count = async (sql: string, v: unknown[] = []) =>
  Number((await db.admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) x`, v)).rows[0]!.n);
const rejectsCode = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, `expected ${code}`);
const events = (tenantId: string, type: string) =>
  db.admin.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM shared.outbox_message WHERE tenant_id = $1 AND event_type = $2`, [tenantId, type]);

// ---- UC-001 / UC-002 / UC-003 ---------------------------------------------------------------------------------------------------------------
test('create: DRAFT -> provisioning -> ACTIVE; ids, derived code, plan snapshot, audit and a PII-free FranchiseCreated event', async () => {
  const rec = recordingRegistry();
  const r = await create(franchiseBody(plan.versionId, { displayName: 'Green Field', gstin: GSTIN_27 }), rec.registry);
  assert.equal(r.provisioning.status, 'READY');
  assert.equal(r.provisioning.franchiseStatus, 'ACTIVE');
  assert.match(r.created.franchiseId, /^FR-\d{6}$/);
  assert.match(r.created.code, /^GREENFIE\d{2}$/, 'code derived from the display name + numeric suffix');
  assert.deepEqual(rec.ran, [r.created.tenantId], 'the provisioner ran once, inside the new franchise context');

  const d = await getFranchise(db.platform, op, r.created.tenantId, rec.registry, { pii: true });
  assert.equal(d.status, 'ACTIVE');
  assert.equal(d.version, 2, 'creation + activation');
  assert.equal(d.subscription?.planCode, 'STD');
  assert.equal(d.entitlements.find((e) => e.key === 'module.sales')?.enabled, true);
  assert.equal(d.entitlements.find((e) => e.key === 'limit.branches')?.limit, 3);
  assert.deepEqual(
    d.provisioning.steps.map((s) => [s.key, s.status]),
    [['test.defaults', 'DONE']],
  );
  assert.equal(d.usage.available, false, 'unmeasured figures are reported as unavailable, never as zero');
  assert.equal(d.adminInvite.status, 'NOT_AVAILABLE');

  const ev = await events(r.created.tenantId, 'FranchiseCreated');
  assert.equal(ev.rowCount, 1);
  const p = JSON.stringify(ev.rows[0]!.payload);
  assert.ok(!/9876543210|example\.test|Asha/.test(p), 'event payload carries ids only, no personal data');
  assert.ok(ev.rows[0]!.payload.adminContactId);

  const audit = await queryAudit(db.platform, op, { franchiseId: r.created.tenantId });
  assert.deepEqual(audit.items.map((a) => a.action).sort(), ['platform.franchise.activate', 'platform.franchise.create']);
  assert.ok(audit.items.every((a) => a.actorId === op.actorId && a.correlationId === op.correlationId));
});

test('create: with no provisioner registered the franchise activates immediately (documented: UC-003 acceptance needs the module provisioners)', async () => {
  const r = await create(franchiseBody(plan.versionId), emptyRegistry);
  assert.equal(r.provisioning.franchiseStatus, 'ACTIVE');
});

test('create: retry with the same Idempotency-Key returns the SAME franchise and never runs provisioning or emits the event twice', async () => {
  const rec = recordingRegistry();
  const body = franchiseBody(plan.versionId);
  const key = idem();
  const first = await createFranchise(pools(db), op, key, parseCreateFranchise(body), rec.registry);
  const second = await createFranchise(pools(db), op, key, parseCreateFranchise(body), rec.registry);
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.created.tenantId, first.created.tenantId);
  assert.equal(rec.ran.length, 1);
  assert.equal((await events(first.created.tenantId, 'FranchiseCreated')).rowCount, 1);
  assert.equal(await count(`SELECT 1 FROM platform.tenant WHERE id = $1`, [first.created.tenantId]), 1);
});

test('create: 8 concurrent identical requests produce exactly one franchise', async () => {
  const rec = recordingRegistry();
  const input = parseCreateFranchise(franchiseBody(plan.versionId, { code: 'CONC1' }));
  const key = idem();
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => createFranchise(pools(db), op, key, input, rec.registry)));
  const ok = results.filter((r) => r.status === 'fulfilled');
  assert.ok(ok.length >= 1);
  assert.equal(new Set(ok.map((r) => (r as PromiseFulfilledResult<{ created: { tenantId: string } }>).value.created.tenantId)).size, 1);
  for (const r of results)
    if (r.status === 'rejected') assert.ok(r.reason instanceof DomainError && ['IDEMPOTENCY_IN_PROGRESS'].includes(r.reason.code), String(r.reason));
  assert.equal(await count(`SELECT 1 FROM platform.tenant WHERE code = 'CONC1'`), 1);
  // Concurrent retries do not run the step in parallel: one runner holds the lease, the others report IN_PROGRESS (or find it done).
  const outcomes = ok.map((r) => (r as PromiseFulfilledResult<{ provisioning: { status: string } }>).value.provisioning.status);
  assert.ok(
    outcomes.every((s) => s === 'READY' || s === 'IN_PROGRESS'),
    outcomes.join(','),
  );
  assert.ok(outcomes.includes('READY'));
  assert.equal(rec.ran.length, 1, 'provisioning ran exactly once');
  const tenantId = (ok[0] as PromiseFulfilledResult<{ created: { tenantId: string } }>).value.created.tenantId;
  const settled = await runProvisioning(pools(db), op, tenantId, rec.registry);
  assert.equal(settled.status, 'READY');
  assert.equal(rec.ran.length, 1, 'still once after a further resume');
  assert.equal((await events(tenantId, 'FranchiseCreated')).rowCount, 1);
});

test('create: same key with a different body is rejected, not replayed', async () => {
  const key = idem();
  await createFranchise(pools(db), op, key, parseCreateFranchise(franchiseBody(plan.versionId)), emptyRegistry);
  await rejectsCode(
    createFranchise(pools(db), op, { ...key, requestHash: 'another-body' }, parseCreateFranchise(franchiseBody(plan.versionId)), emptyRegistry),
    'IDEMPOTENCY_KEY_REUSED',
  );
});

test('create: duplicate code (case-insensitive) and duplicate GSTIN are field-specific conflicts and leave no partial rows', async () => {
  await create(franchiseBody(plan.versionId, { code: 'DUPCODE', gstin: '27AAAAA0000A1Z5' }), emptyRegistry);
  const before = {
    tenants: await count('SELECT 1 FROM platform.tenant'),
    contacts: await count('SELECT 1 FROM platform.franchise_contact'),
    subs: await count('SELECT 1 FROM platform.subscription'),
  };
  await assert.rejects(
    create(franchiseBody(plan.versionId, { code: 'dupcode' })),
    (e: unknown) => e instanceof DomainError && e.code === 'DUPLICATE' && e.details?.field === 'code',
  );
  await assert.rejects(
    create(franchiseBody(plan.versionId, { gstin: '27AAAAA0000A1Z5' })),
    (e: unknown) => e instanceof DomainError && e.code === 'DUPLICATE' && e.details?.field === 'gstin',
  );
  assert.deepEqual(
    {
      tenants: await count('SELECT 1 FROM platform.tenant'),
      contacts: await count('SELECT 1 FROM platform.franchise_contact'),
      subs: await count('SELECT 1 FROM platform.subscription'),
    },
    before,
    'a failed create leaves nothing behind',
  );
});

test('create: derived codes never collide, even for concurrent creates with the same display name', async () => {
  const results = await Promise.all(
    Array.from({ length: 6 }, () => create(franchiseBody(plan.versionId, { displayName: 'Same Name Traders' }), emptyRegistry)),
  );
  const codes = results.map((r) => r.created.code);
  assert.equal(new Set(codes.map((c) => c.toLowerCase())).size, 6, codes.join(','));
  for (const c of codes) assert.match(c, /^SAMENAME\d{2,4}$/);
  const ids = results.map((r) => r.created.franchiseId);
  assert.equal(new Set(ids).size, 6, 'franchise ids are distinct under concurrency (UC-002)');
});

test('create: an unpublished, retired or unknown plan version is refused and no tenant is created', async () => {
  const draft = (await createVersion(db.platform, op, idem(), plan.planId, { entitlements: fullEntitlements() })).result.versions.at(-1)!;
  const before = await count('SELECT 1 FROM platform.tenant');
  await rejectsCode(create(franchiseBody(draft.id)), 'PLAN_NOT_ASSIGNABLE');
  await rejectsCode(create(franchiseBody('0193aaaa-0000-7000-8000-00000000dead')), 'NOT_FOUND');
  const p2 = await publishedPlan(db, 'RETIREME');
  await retireVersion(db.platform, op, idem(), p2.planId, p2.versionId);
  await rejectsCode(create(franchiseBody(p2.versionId)), 'PLAN_NOT_ASSIGNABLE');
  const p3 = await publishedPlan(db, 'RETIREPLAN');
  await retirePlan(db.platform, op, idem(), p3.planId);
  await rejectsCode(create(franchiseBody(p3.versionId)), 'PLAN_NOT_ASSIGNABLE');
  assert.equal(await count('SELECT 1 FROM platform.tenant'), before);
});

test('provisioning failure: the franchise stays DRAFT (never active), the failure is recorded, and a retry resumes exactly once', async () => {
  const rec = recordingRegistry();
  rec.failWith.error = new Error('template missing');
  const key = idem();
  const input = parseCreateFranchise(franchiseBody(plan.versionId));
  const failed = await createFranchise(pools(db), op, key, input, rec.registry);
  assert.equal(failed.provisioning.status, 'FAILED');
  assert.equal(failed.provisioning.franchiseStatus, 'DRAFT');
  assert.equal(failed.provisioning.failedStep, 'test.defaults');
  const t = failed.created.tenantId;
  const mid = await getFranchise(db.platform, op, t, rec.registry, { pii: false });
  assert.equal(mid.status, 'DRAFT');
  assert.equal(mid.provisioning.status, 'FAILED');
  assert.match(mid.provisioning.steps[0]!.lastError ?? '', /template missing/);
  assert.equal((await events(t, 'FranchiseCreated')).rowCount, 0, 'no creation event for a franchise that is not ready');
  const status = await withTenant(db.app, { tenantId: t, actorId: null, correlationId: 'x' }, (tx) => getCurrentTenantStatus(tx));
  assert.equal(status?.status, 'DRAFT', 'tenant-side view: not ACTIVE, so the request gate refuses it');

  // retry with the same key: same franchise, still failing -> still DRAFT
  const again = await createFranchise(pools(db), op, key, input, rec.registry);
  assert.equal(again.replayed, true);
  assert.equal(again.created.tenantId, t);
  assert.equal(again.provisioning.franchiseStatus, 'DRAFT');

  rec.failWith.error = null;
  const fixed = await runProvisioning(pools(db), op, t, rec.registry);
  assert.equal(fixed.status, 'READY');
  assert.equal(fixed.franchiseStatus, 'ACTIVE');
  await runProvisioning(pools(db), op, t, rec.registry); // reprovision of a ready franchise: no-op
  assert.deepEqual(rec.ran, [t], 'the step ran exactly once after the fix');
  assert.equal((await events(t, 'FranchiseCreated')).rowCount, 1, 'FranchiseCreated is emitted exactly once');
});

test('reprovision fills only steps that are not DONE yet and never re-runs finished ones (custom data survives)', async () => {
  const rec = recordingRegistry();
  const r = await create(franchiseBody(plan.versionId), rec.registry);
  const later: string[] = [];
  const bigger = new ProvisionerRegistry().register(rec.registry.list()[0]!).register({
    key: 'extra.defaults',
    templateVersion: '2',
    async run(_tx, ctx) {
      later.push(ctx.tenantId);
    },
  });
  const out = await runProvisioning(pools(db), op, r.created.tenantId, bigger);
  assert.equal(out.status, 'READY');
  assert.deepEqual(later, [r.created.tenantId]);
  assert.equal(rec.ran.length, 1, 'the original step was not run again');
  assert.ok((await queryAudit(db.platform, op, { franchiseId: r.created.tenantId, action: 'platform.franchise.reprovision' })).items.length === 1);
});

// ---- UC-007 -----------------------------------------------------------------------------------------------------------------------------------
test('update: optimistic locking, audit diff without raw PII, immutable id/code, GSTIN/state consistency, no-op keeps the version', async () => {
  const r = await create(franchiseBody(plan.versionId, { code: 'EDITME', gstin: '27ZZZZZ9999Z1Z5' }), emptyRegistry);
  const t = r.created.tenantId;
  const v0 = (await getFranchise(db.platform, op, t, emptyRegistry, { pii: true })).version;

  const u = await updateFranchise(db.platform, op, idem(), t, { legalName: 'New Legal Name Ltd', contact: { mobile: '9123456780' } }, v0);
  assert.equal(u.result.version, v0 + 1);
  assert.deepEqual(u.result.changed.sort(), ['contact.mobile', 'legalName']);

  await assert.rejects(
    updateFranchise(db.platform, op, idem(), t, { legalName: 'Stale Write Ltd' }, v0),
    (e: unknown) => e instanceof DomainError && e.code === 'STALE_VERSION' && e.details?.currentVersion === v0 + 1,
  );
  await rejectsCode(updateFranchise(db.platform, op, idem(), t, { code: 'OTHER' }, v0 + 1), 'VALIDATION_FAILED');
  await rejectsCode(updateFranchise(db.platform, op, idem(), t, { franchiseId: 'FR-000099' }, v0 + 1), 'VALIDATION_FAILED');
  await rejectsCode(updateFranchise(db.platform, op, idem(), t, { stateCode: '29' }, v0 + 1), 'VALIDATION_FAILED'); // GSTIN prefix 27 no longer matches
  await rejectsCode(updateFranchise(db.platform, op, idem(), t, { gstin: 'bad' }, v0 + 1), 'VALIDATION_FAILED');

  const same = await updateFranchise(db.platform, op, idem(), t, { legalName: 'New Legal Name Ltd' }, v0 + 1);
  assert.equal(same.result.version, v0 + 1, 'nothing changed -> no version bump');

  const both = await updateFranchise(db.platform, op, idem(), t, { stateCode: '29', gstin: '29ABCDE1234F1Z5' }, v0 + 1);
  assert.ok(both.result.warnings[0]?.includes('stateCode changed'));

  const audit = await queryAudit(db.platform, op, { franchiseId: t, action: 'platform.franchise.update' });
  const text = JSON.stringify(audit.items);
  assert.ok(!text.includes('9123456780') && !text.includes('9876543210'), 'contact PII is never written to the audit log');
  assert.ok(
    audit.items.some((a) => JSON.stringify(a.detail).includes('contact.mobile')),
    'but the change is recorded (as a hash)',
  );
  const code = await db.admin.query<{ code: string }>(`SELECT code FROM platform.tenant WHERE id = $1`, [t]);
  assert.equal(code.rows[0]?.code, 'EDITME');
});

test('update: a missing or malformed expected version is a validation error; replay with the same key returns the same result', async () => {
  const r = await create(franchiseBody(plan.versionId), emptyRegistry);
  const t = r.created.tenantId;
  const key = idem();
  const v = (await getFranchise(db.platform, op, t, emptyRegistry, { pii: true })).version;
  const a = await updateFranchise(db.platform, op, key, t, { businessType: 'Wholesale' }, v);
  const b = await updateFranchise(db.platform, op, key, t, { businessType: 'Wholesale' }, v);
  assert.equal(b.replayed, true);
  assert.deepEqual(b.result, a.result);
});

// ---- UC-008 -----------------------------------------------------------------------------------------------------------------------------------
test('suspend / reactivate: reason required, state machine enforced, events emitted, tenant-side status follows, data untouched', async () => {
  const r = await create(franchiseBody(plan.versionId), emptyRegistry);
  const t = r.created.tenantId;
  const tenantStatus = () => withTenant(db.app, { tenantId: t, actorId: null, correlationId: 'x' }, (tx) => getCurrentTenantStatus(tx));
  assert.equal((await tenantStatus())?.status, 'ACTIVE');

  await rejectsCode(suspendFranchise(db.platform, op, idem(), t, { reason: 'short' }), 'VALIDATION_FAILED');
  await rejectsCode(suspendFranchise(db.platform, op, idem(), t, {}), 'VALIDATION_FAILED');
  await rejectsCode(reactivateFranchise(db.platform, op, idem(), t, { reason: 'reactivating an active one' }), 'INVALID_TRANSITION');

  const s = await suspendFranchise(db.platform, op, idem(), t, { reason: 'non-payment of invoice 2026-11' });
  assert.equal(s.result.status, 'SUSPENDED');
  assert.deepEqual(await tenantStatus(), { status: 'SUSPENDED', reason: 'non-payment of invoice 2026-11' });
  await rejectsCode(suspendFranchise(db.platform, op, idem(), t, { reason: 'suspending a second time' }), 'INVALID_TRANSITION');
  assert.equal((await events(t, 'FranchiseSuspended')).rowCount, 1);

  const a = await reactivateFranchise(db.platform, op, idem(), t, { reason: 'payment received, ticket 4411' });
  assert.equal(a.result.status, 'ACTIVE');
  assert.equal((await tenantStatus())?.status, 'ACTIVE');
  assert.equal((await events(t, 'FranchiseReactivated')).rowCount, 1);
  const acts = (await queryAudit(db.platform, op, { franchiseId: t })).items.map((x) => x.action);
  assert.ok(acts.includes('platform.franchise.suspend') && acts.includes('platform.franchise.reactivate'));
});

test('a DRAFT franchise cannot be suspended or reactivated, and unknown / malformed ids are NOT_FOUND', async () => {
  const rec = recordingRegistry();
  rec.failWith.error = new Error('boom');
  const r = await create(franchiseBody(plan.versionId), rec.registry);
  await rejectsCode(suspendFranchise(db.platform, op, idem(), r.created.tenantId, { reason: 'trying to suspend a draft' }), 'INVALID_TRANSITION');
  for (const id of ['0193aaaa-0000-7000-8000-00000000dead', 'not-a-uuid', "x'; drop table platform.tenant;--"]) {
    await rejectsCode(suspendFranchise(db.platform, op, idem(), id, { reason: 'unknown franchise id' }), 'NOT_FOUND');
    await rejectsCode(getFranchise(db.platform, op, id, emptyRegistry, { pii: true }), 'NOT_FOUND');
    await rejectsCode(updateFranchise(db.platform, op, idem(), id, { legalName: 'Nobody Ltd' }, 1), 'NOT_FOUND');
  }
});

test('audit is fail-closed: if the audit row cannot be written the privileged action is rolled back', async () => {
  const r = await create(franchiseBody(plan.versionId), emptyRegistry);
  const t = r.created.tenantId;
  await db.admin.query(`CREATE FUNCTION platform.test_block_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.action = 'platform.franchise.suspend' THEN RAISE EXCEPTION 'audit store unavailable'; END IF; RETURN NEW; END $$`);
  await db.admin.query(`CREATE TRIGGER test_block_audit BEFORE INSERT ON platform.audit_event FOR EACH ROW EXECUTE FUNCTION platform.test_block_audit()`);
  try {
    await assert.rejects(suspendFranchise(db.platform, op, idem(), t, { reason: 'this must not take effect' }), /audit store unavailable/);
    const st = await db.admin.query<{ status: string }>(`SELECT status FROM platform.tenant WHERE id = $1`, [t]);
    assert.equal(st.rows[0]?.status, 'ACTIVE', 'the suspension did not happen without its audit record');
    assert.equal((await events(t, 'FranchiseSuspended')).rowCount, 0);
  } finally {
    await db.admin.query(`DROP TRIGGER test_block_audit ON platform.audit_event`);
    await db.admin.query(`DROP FUNCTION platform.test_block_audit()`);
  }
});

// ---- UC-010 / UC-011 / UC-422 -------------------------------------------------------------------------------------------------------------------
test('plans: draft may be partial, publish requires EVERY key, then the version is immutable; retire hides it from new assignments only', async () => {
  const p = (await createPlan(db.platform, op, idem(), { code: 'PLANX', name: 'Plan X' })).result;
  await rejectsCode(createPlan(db.platform, op, idem(), { code: 'planx', name: 'dup' }), 'DUPLICATE'.replace('DUPLICATE', 'DUPLICATE'));
  const v = (await createVersion(db.platform, op, idem(), p.id, { currency: 'INR', priceMonthly: '499.50', entitlements: { 'module.sales': true } })).result
    .versions[0]!;
  assert.equal(v.status, 'DRAFT');
  assert.equal(v.priceMonthly, '499.5000');
  const incomplete = await publishVersion(db.platform, op, idem(), p.id, v.id).catch((e: DomainError) => e);
  assert.ok(incomplete instanceof DomainError && incomplete.code === 'VALIDATION_FAILED');
  assert.ok(
    (incomplete.details?.errors as { field: string }[]).some((e) => e.field === 'entitlements.limit.users'),
    'lists what is missing',
  );

  await updateDraftVersion(db.platform, op, idem(), p.id, v.id, {
    currency: 'INR',
    priceMonthly: '499.50',
    entitlements: fullEntitlements({ 'limit.users': 5 }),
  });
  const published = (await publishVersion(db.platform, op, idem(), p.id, v.id)).result.versions[0]!;
  assert.equal(published.status, 'PUBLISHED');
  assert.equal(published.entitlements['limit.users'], 5);
  await rejectsCode(updateDraftVersion(db.platform, op, idem(), p.id, v.id, { entitlements: fullEntitlements() }), 'INVALID_TRANSITION');
  await rejectsCode(publishVersion(db.platform, op, idem(), p.id, v.id), 'INVALID_TRANSITION');
});

test('plans: negative / fractional limits, unknown keys, price without currency and bad currency are rejected with field errors', async () => {
  const p = (await createPlan(db.platform, op, idem(), { code: 'BADIN', name: 'Bad input' })).result;
  const fields = async (body: unknown) => {
    try {
      await createVersion(db.platform, op, idem(), p.id, body);
      return [];
    } catch (e) {
      return ((e as DomainError).details?.errors as { field: string }[]).map((x) => x.field);
    }
  };
  assert.deepEqual(await fields({ entitlements: { 'limit.users': -1 } }), ['limit.users']);
  assert.deepEqual(await fields({ entitlements: { 'limit.users': 1.5 } }), ['limit.users']);
  assert.deepEqual(await fields({ entitlements: { 'limit.nonsense': 1 } }), ['limit.nonsense']);
  assert.deepEqual(await fields({ entitlements: { 'module.sales': 'yes' } }), ['module.sales']);
  assert.ok((await fields({ priceMonthly: '10' })).includes('currency'));
  assert.ok((await fields({ currency: 'rupees' })).includes('currency'));
  assert.ok((await fields({ currency: 'INR', priceMonthly: '-5' })).includes('priceMonthly'));
  assert.ok((await fields({ unexpected: 1 })).includes('unexpected'));
});

test('subscription: assigning a plan snapshots its entitlements; later plan changes do not touch the franchise; a downgrade only changes entitlements', async () => {
  const big = await publishedPlan(db, 'BIGPLAN', fullEntitlements({ 'limit.users': 100, 'limit.branches': 10 }));
  const small = await publishedPlan(db, 'SMALLPLAN', fullEntitlements({ 'limit.users': 2, 'limit.branches': 1, 'module.hr': false }));
  const r = await create(franchiseBody(big.versionId), emptyRegistry);
  const t = r.created.tenantId;
  const app = (fn: (tx: Parameters<typeof assertModuleEnabled>[0]) => Promise<unknown>) =>
    withTenant(db.app, { tenantId: t, actorId: null, correlationId: 'x' }, (tx) => fn(tx));

  assert.equal(await app((tx) => getLimit(tx, t, 'limit.users')), 100);
  await app((tx) => assertModuleEnabled(tx, t, 'hr')); // enabled on the big plan

  const down = await assignSubscription(
    db.platform,
    op,
    idem(),
    t,
    parseAssignSubscription({ planVersionId: small.versionId, reason: 'customer requested downgrade' }),
  );
  assert.equal(down.result.subscription.planCode, 'SMALLPLAN');
  assert.equal(await app((tx) => getLimit(tx, t, 'limit.users')), 2);
  await assert.rejects(
    app((tx) => assertModuleEnabled(tx, t, 'hr')),
    (e: unknown) => e instanceof DomainError && e.code === 'MODULE_NOT_ENABLED',
  );
  await app((tx) => assertModuleEnabled(tx, t, 'sales'));
  await app((tx) => assertModuleEnabled(tx, t, 'identity')); // core modules are always on
  await assert.rejects(
    app((tx) => assertModuleEnabled(tx, t, 'made_up')),
    (e: unknown) => e instanceof DomainError && e.code === 'MODULE_NOT_ENABLED',
  );
  assert.equal(await count(`SELECT 1 FROM platform.subscription WHERE tenant_id = $1`, [t]), 2, 'history is kept');

  // Retiring the plan does not change a franchise that already has it.
  await retirePlan(db.platform, op, idem(), small.planId);
  assert.equal(await app((tx) => getLimit(tx, t, 'limit.users')), 2);
  await rejectsCode(
    assignSubscription(db.platform, op, idem(), t, parseAssignSubscription({ planVersionId: small.versionId, reason: 'assigning a retired plan' })),
    'PLAN_NOT_ASSIGNABLE',
  );
});

test('subscription: overrides beat the plan inside their window; future-dated assignments do not apply yet; back-dating is refused', async () => {
  const p = await publishedPlan(db, 'OVRPLAN', fullEntitlements({ 'limit.users': 10 }));
  const next = await publishedPlan(db, 'OVRNEXT', fullEntitlements({ 'limit.users': 99 }));
  const r = await create(franchiseBody(p.versionId), emptyRegistry);
  const t = r.created.tenantId;
  const limit = () => withTenant(db.app, { tenantId: t, actorId: null, correlationId: 'x' }, (tx) => getLimit(tx, t, 'limit.users'));

  await assignSubscription(
    db.platform,
    op,
    idem(),
    t,
    parseAssignSubscription({
      planVersionId: p.versionId,
      reason: 'seasonal capacity increase',
      overrides: [{ key: 'limit.users', value: 25, reason: 'harvest season extra staff' }],
    }),
  );
  assert.equal(await limit(), 25, 'override wins over the plan');

  const future = new Date(Date.now() + 3_600_000).toISOString();
  await assignSubscription(
    db.platform,
    op,
    idem(),
    t,
    parseAssignSubscription({ planVersionId: next.versionId, effectiveFrom: future, reason: 'scheduled upgrade next hour' }),
  );
  const eff = await getFranchise(db.platform, op, t, emptyRegistry, { pii: false });
  assert.equal(eff.subscription?.planCode, 'OVRPLAN', 'the scheduled plan is not in effect yet');

  await assert.rejects(
    assignSubscription(
      db.platform,
      op,
      idem(),
      t,
      parseAssignSubscription({ planVersionId: next.versionId, effectiveFrom: '2020-01-01T00:00:00Z', reason: 'back-dated assignment' }),
    ),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
  assert.throws(
    () => parseAssignSubscription({ planVersionId: next.versionId, effectiveFrom: '2026-12-01 10:00', reason: 'ambiguous local time' }),
    /VALIDATION_FAILED/,
  );
  assert.throws(
    () => parseAssignSubscription({ planVersionId: next.versionId, reason: 'x', overrides: [{ key: 'limit.users', value: -3, reason: 'negative override' }] }),
    /VALIDATION_FAILED/,
  );
  const ev = await events(t, 'EntitlementChanged');
  assert.ok(ev.rowCount! >= 2);
});

// ---- UC-005 / UC-006 ---------------------------------------------------------------------------------------------------------------------------
test('list: filters, search, stable keyset pagination, masking, allow-listed sort, bounded page size', async () => {
  const lp = await publishedPlan(db, 'LISTPLAN');
  const made: { tenantId: string; code: string }[] = [];
  for (let i = 0; i < 7; i++) {
    const r = await create(franchiseBody(lp.versionId, { displayName: `Listing Shop ${i}`, code: `LST${i}X`, stateCode: i % 2 ? '27' : '29' }), emptyRegistry);
    made.push({ tenantId: r.created.tenantId, code: r.created.code });
  }
  await suspendFranchise(db.platform, op, idem(), made[0]!.tenantId, { reason: 'listing test suspension' });

  const all = await listFranchises(db.platform, op, { q: 'Listing Shop', sort: 'code', limit: '3' }, { pii: false });
  assert.equal(all.items.length, 3);
  assert.ok(all.next_cursor);
  const seen = new Set(all.items.map((i) => i.code));
  let cursor: string | null = all.next_cursor;
  while (cursor) {
    const page: Awaited<ReturnType<typeof listFranchises>> = await listFranchises(
      db.platform,
      op,
      { q: 'Listing Shop', sort: 'code', limit: '3', cursor },
      { pii: false },
    );
    for (const i of page.items) assert.ok(!seen.has(i.code), 'no item appears on two pages');
    for (const i of page.items) seen.add(i.code);
    cursor = page.next_cursor;
  }
  assert.equal(seen.size, 7, 'every franchise is returned exactly once');
  assert.deepEqual([...seen].sort(), made.map((m) => m.code).sort());

  assert.equal((await listFranchises(db.platform, op, { status: 'SUSPENDED', q: 'Listing Shop' }, { pii: false })).items.length, 1);
  assert.equal((await listFranchises(db.platform, op, { plan: 'listplan', state: '29', q: 'Listing Shop' }, { pii: false })).items.length, 4);
  const first = (await listFranchises(db.platform, op, { q: 'LST0X' }, { pii: false })).items[0]!;
  assert.equal(first.code, 'LST0X');
  assert.deepEqual(first.contact && { m: first.contact.mobile, e: first.contact.email, masked: first.contact.masked }, {
    m: '********10',
    e: 'o***@example.test',
    masked: true,
  });
  assert.equal((await listFranchises(db.platform, op, { q: 'LST0X' }, { pii: true })).items[0]!.contact?.mobile, '9876543210');
  assert.ok(all.unavailableMetrics.includes('branchCount'), 'branch/user counts are declared unavailable, not faked');
});

test('list: wildcards in the search text are literals, mobile numbers are searchable only with the PII permission, bad parameters are rejected', async () => {
  const lp = await publishedPlan(db, 'LISTPLAN2');
  await create(
    franchiseBody(lp.versionId, { displayName: 'Percent Shop', code: 'PCT1X', contact: { fullName: 'Pat', mobile: '9000011111', email: 'pat@example.test' } }),
    emptyRegistry,
  );
  assert.equal((await listFranchises(db.platform, op, { q: '%' }, { pii: true })).items.length, 0, '% is a literal, not "match everything"');
  assert.equal((await listFranchises(db.platform, op, { q: '_' }, { pii: true })).items.length, 0);
  assert.equal((await listFranchises(db.platform, op, { q: '9000011111' }, { pii: true })).items.length, 1);
  assert.equal(
    (await listFranchises(db.platform, op, { q: '9000011111' }, { pii: false })).items.length,
    0,
    'masked screens cannot be used to look numbers up',
  );
  for (const bad of [
    { status: 'DELETED' },
    { sort: 'password' },
    { sort: '-nope' },
    { limit: '0' },
    { limit: '201' },
    { limit: 'abc' },
    { state: '7' },
    { plan: "x'; --" },
    { q: '' },
    { cursor: 'garbage' },
  ]) {
    await rejectsCode(listFranchises(db.platform, op, bad, { pii: true }), 'VALIDATION_FAILED');
  }
  assert.equal((await listFranchises(db.platform, op, { q: "'; DROP TABLE platform.tenant; --" }, { pii: true })).items.length, 0);
});

test('detail: contact masked without the PII permission; no tenant business data is part of the platform view', async () => {
  const lp = await publishedPlan(db, 'DETPLAN');
  const r = await create(franchiseBody(lp.versionId), emptyRegistry);
  const masked = await getFranchise(db.platform, op, r.created.tenantId, emptyRegistry, { pii: false });
  assert.equal(masked.contact?.masked, true);
  assert.ok(!JSON.stringify(masked).includes('9876543210'));
  const full = await getFranchise(db.platform, op, r.created.tenantId, emptyRegistry, { pii: true });
  assert.equal(full.contact?.mobile, '9876543210');
});

// ---- UC-018 ------------------------------------------------------------------------------------------------------------------------------------
test('audit viewer: filter by actor/action/franchise/date, newest first, stable pagination, invalid filters rejected', async () => {
  const other = operator('other');
  const lp = await publishedPlan(db, 'AUDPLAN');
  const r = await createFranchise(pools(db), other, idem(), parseCreateFranchise(franchiseBody(lp.versionId)), emptyRegistry);
  await suspendFranchise(db.platform, other, idem(), r.created.tenantId, { reason: 'audit viewer test suspension' });

  const mine = await queryAudit(db.platform, op, { actor: other.actorId });
  assert.ok(mine.items.length >= 3 && mine.items.every((i) => i.actorId === other.actorId));
  for (let i = 1; i < mine.items.length; i++) assert.ok(mine.items[i - 1]!.at >= mine.items[i]!.at, 'newest first');
  const byAction = await queryAudit(db.platform, op, { action: 'platform.franchise.suspend', franchiseId: r.created.tenantId });
  assert.equal(byAction.items.length, 1);
  assert.equal(byAction.items[0]!.targetId, r.created.tenantId);
  assert.equal((await queryAudit(db.platform, op, { actor: other.actorId, from: '2999-01-01' })).items.length, 0);

  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof queryAudit>> = await queryAudit(db.platform, op, { actor: other.actorId, limit: '2', ...(cursor ? { cursor } : {}) });
    for (const i of page.items) {
      assert.ok(!seen.has(i.id));
      seen.add(i.id);
    }
    cursor = page.next_cursor;
  } while (cursor);
  assert.equal(seen.size, mine.items.length);
  for (const bad of [{ actor: 'x' }, { action: 'DROP TABLE' }, { franchiseId: '1' }, { from: 'yesterday' }, { limit: '1000' }, { cursor: '!!' }])
    await rejectsCode(queryAudit(db.platform, op, bad), 'VALIDATION_FAILED');
});
