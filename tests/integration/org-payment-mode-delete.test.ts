import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner } from '#identity';
import { deletePaymentMode, listPaymentModes, orgProvisioner, requireEnabledPaymentMode, restorePaymentMode, savePaymentMode } from '#org';
import type { LedgerDirectory } from '#org';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

// UC-044: deleting a payment mode takes it off the list and switches it off; it can be added back; repeats and unknown codes are refused.
let db: TestDb;
const registry = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
const LEDGER_OK = uuidv7();
const ledger: LedgerDirectory = { allActiveAccounts: async (_tx, ids) => ids.every((i) => i === LEDGER_OK) };
const ctx = (t: { id: string }) => ({ tenantId: t.id, actorId: uuidv7(), correlationId: 'payment-mode-delete-test' });
const run = <R>(t: { id: string }, fn: Parameters<typeof withTenant<R>>[2]) => withTenant(db.app, ctx(t), fn);
const codeOf = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === c, c);

before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

test('a payment mode can be deleted (switched off, ledger cleared, removed from the list) and added back; repeats and unknown codes are refused', async () => {
  const plan = await publishedPlan(db, 'PMD1', fullEntitlements({ 'limit.branches': 2 }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  const t = { id: r.created.tenantId };
  const visible = async () => (await run(t, (x) => listPaymentModes(x))).filter((m) => !m.removed).map((m) => m.code);
  const total = (await visible()).length;
  assert.ok((await visible()).includes('CASH'));

  // enable cash against a ledger account, then delete it
  const cash = (await run(t, (x) => listPaymentModes(x))).find((m) => m.code === 'CASH')!;
  await run(t, (x) => savePaymentMode(x, ledger, { code: 'CASH', enabled: true, ledgerAccountId: LEDGER_OK }, cash.version));
  assert.equal((await run(t, (x) => requireEnabledPaymentMode(x, 'CASH'))).ledgerAccountId, LEDGER_OK);

  await run(t, (x) => deletePaymentMode(x, { code: 'CASH' }));
  assert.ok(!(await visible()).includes('CASH'));
  assert.equal((await visible()).length, total - 1);
  await codeOf(
    run(t, (x) => requireEnabledPaymentMode(x, 'CASH')),
    'PAYMENT_MODE_DISABLED',
  );
  const gone = (await run(t, (x) => listPaymentModes(x))).find((m) => m.code === 'CASH')!;
  assert.equal(gone.enabled, false);
  assert.equal(gone.ledgerAccountId, null);

  await codeOf(
    run(t, (x) => deletePaymentMode(x, { code: 'CASH' })),
    'INVALID_STATE',
  );
  await codeOf(
    run(t, (x) => deletePaymentMode(x, { code: 'BARTER' })),
    'VALIDATION_FAILED',
  );

  // added back: on the list again, switched off, ready to be linked and enabled
  const back = await run(t, (x) => restorePaymentMode(x, { code: 'CASH' }));
  assert.equal(back.removed, false);
  assert.equal(back.enabled, false);
  assert.ok((await visible()).includes('CASH'));
  await codeOf(
    run(t, (x) => restorePaymentMode(x, { code: 'CASH' })),
    'INVALID_STATE',
  );
});
