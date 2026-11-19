import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner } from '#identity';
import {
  deletePrintTemplate,
  getPrintTemplate,
  listPrintTemplates,
  listRemovedPrintTypes,
  orgProvisioner,
  restorePrintTemplate,
  savePrintTemplate,
} from '#org';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

// UC-043: deleting a print template removes it from the list (any template, customised or not); documents of that type still print with the default; it can be added back.
let db: TestDb;
const registry = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
const ctx = (t: { id: string }) => ({ tenantId: t.id, actorId: uuidv7(), correlationId: 'print-delete-test' });
const run = <R>(t: { id: string }, fn: Parameters<typeof withTenant<R>>[2]) => withTenant(db.app, ctx(t), fn);
const codeOf = (p: Promise<unknown>, c: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === c, c);

before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

test('a print template can be deleted from the list and added back; a document type still prints with the default; repeats and unknown types are refused', async () => {
  const plan = await publishedPlan(db, 'PTR1', fullEntitlements({ 'limit.branches': 2 }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  const t = { id: r.created.tenantId };
  const types = async () => (await run(t, (x) => listPrintTemplates(x))).map((x) => x.docType);
  const before = await types();
  assert.ok(before.includes('TAX_INVOICE') && before.includes('BILL_OF_SUPPLY'));

  // customise one, then delete it: gone from the list, but documents still get the default layout
  const saved = await run(t, (x) => savePrintTemplate(x, { docType: 'TAX_INVOICE', paper: 'A5', footer: 'Thank you' }, 0));
  assert.equal(saved.paper, 'A5');
  assert.match(saved.updatedAt ?? '', /^\d{4}-\d{2}-\d{2}$/, 'a saved template carries the date it was last saved');
  assert.equal((await run(t, (x) => listPrintTemplates(x))).find((x) => x.docType === 'BILL_OF_SUPPLY')!.updatedAt, null, 'a template never saved has no date');
  await run(t, (x) => deletePrintTemplate(x, { docType: 'TAX_INVOICE' }));
  assert.ok(!(await types()).includes('TAX_INVOICE'));
  assert.deepEqual(await run(t, (x) => listRemovedPrintTypes(x)), ['TAX_INVOICE']);
  const used = await run(t, (x) => getPrintTemplate(x, 'TAX_INVOICE'));
  assert.equal(used.paper, 'A4', 'the customised layout is gone; documents print with the default');
  assert.equal(used.footer, null);

  // a template that was never customised can be deleted too
  await run(t, (x) => deletePrintTemplate(x, { docType: 'BILL_OF_SUPPLY' }));
  assert.equal((await types()).length, before.length - 2);

  await codeOf(
    run(t, (x) => deletePrintTemplate(x, { docType: 'TAX_INVOICE' })),
    'INVALID_STATE',
  );
  await codeOf(
    run(t, (x) => deletePrintTemplate(x, { docType: 'NOT_A_TYPE' })),
    'VALIDATION_FAILED',
  );

  // add back: the default layout returns to the list; restoring something that is not deleted is refused
  const back = await run(t, (x) => restorePrintTemplate(x, { docType: 'TAX_INVOICE' }));
  assert.equal(back.paper, 'A4');
  assert.equal(back.isDefault, true, 'an added-back template shows as Default, not Customised');
  assert.ok((await types()).includes('TAX_INVOICE'));
  await codeOf(
    run(t, (x) => restorePrintTemplate(x, { docType: 'TAX_INVOICE' })),
    'INVALID_STATE',
  );
});
