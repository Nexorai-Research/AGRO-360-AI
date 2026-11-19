import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner } from '#identity';
import { WAREHOUSE_KINDS, createWarehouse, listBranches, listWarehouses, orgProvisioner } from '#org';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

// UC-039: Transit loss, Buffer stock and Returnable are warehouse types of their own, and (like quarantine or damaged) never sellable.
let db: TestDb;
const registry = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
const ctx = (t: { id: string }) => ({ tenantId: t.id, actorId: uuidv7(), correlationId: 'wh-kinds-test' });
const run = <R>(t: { id: string }, fn: Parameters<typeof withTenant<R>>[2]) => withTenant(db.app, ctx(t), fn);

before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

test('the new warehouse types can be created and are never sellable', async () => {
  const plan = await publishedPlan(db, 'WHK1', fullEntitlements({ 'limit.branches': 2 }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  const t = { id: r.created.tenantId };
  const ho = (await run(t, (x) => listBranches(x))).find((b) => b.isHeadOffice)!.id;
  for (const kind of ['TRANSIT_LOSS', 'BUFFER_STOCK', 'RETURNABLE'] as const) {
    assert.ok(WAREHOUSE_KINDS.includes(kind));
    const w = await run(t, (x) => createWarehouse(x, { branchId: ho, code: `K-${kind.replace(/_/g, '')}`.slice(0, 18), name: `Warehouse ${kind}`, kind }));
    assert.equal(w.kind, kind);
    assert.equal(w.sellable, false, `${kind} is never sellable`);
  }
  assert.equal(
    (await run(t, (x) => listWarehouses(x, { branchId: ho }))).filter((w) => w.sellable).length >= 1,
    true,
    'the branch keeps its sellable warehouse',
  );
  await assert.rejects(
    run(t, (x) => createWarehouse(x, { branchId: ho, code: 'K-BAD', name: 'Bad kind', kind: 'NOT_A_KIND' as never })),
    (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
  );
});
