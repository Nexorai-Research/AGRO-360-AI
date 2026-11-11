import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { createRcmEntry, createRcmRule, getRcmEntry, postRcmEntry, reverseRcmEntry } from '#compliance';
import { accountBalance, ensureAccount, postJournal, reverseJournal } from '#finance';
import { createSupplier, directPurchase, gstInwardData } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M11 against real PostgreSQL, rows that were waiting on wiring: UC-205 reverse charge with a REAL purchase bill and the journal posted the way the API controller posts it.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, w.ctx as RequestContext, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);

test('UC-205 a bill from an unregistered supplier: entry, journal Dr 1300 / Cr 2250, the supplier is still paid the face value, reversal restores the books', async () => {
  const w = await seedWorld(db, { code: 'rc1', stockOld: '0', stockNew: '0' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  const sup = await run(w, (tx) => createSupplier(tx, { name: 'Village trader', stateCode: '27', type: 'WHOLESALER' }));
  const bill = await run(w, (tx) =>
    directPurchase(tx, {
      supplierId: sup.id,
      branchId: w.branchId,
      warehouseId: w.warehouseId,
      supplierInvoiceNo: 'VT-1',
      invoiceDate: '2026-06-12',
      lines: [{ skuId: w.skuId, qty: '10', rate: '1000', batchNo: 'RC1', mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
    }),
  );
  assert.equal(bill.status, 'POSTED');
  const inward = (await run(w, (tx) => gstInwardData(tx, { from: '2026-06-01', to: '2026-06-30' }))).bills.find((b) => b.id === bill.id)!;
  assert.equal(Number(inward.cgst) + Number(inward.sgst) + Number(inward.igst), 0, 'the supplier charged no tax');
  const rate = new Map([[w.skuId, '5']]);
  await run(w, (tx) => createRcmRule(tx, { name: 'Unregistered suppliers', appliesTo: 'UNREGISTERED_SUPPLIER' }));
  const payableBefore = Number(await run(w, (tx) => accountBalance(tx, '2010')));
  const entry = await run(w, (tx) => createRcmEntry(tx, inward, rate, w.ctx.actorId ?? undefined));
  assert.equal(entry.status, 'DRAFT');
  const post = (tx: Tx) => async (a: { entryId: string; entryDate: string; amount: string; selfInvoiceNo: string }) =>
    (
      await postJournal(tx, {
        journalDate: a.entryDate,
        sourceType: 'compliance.rcm',
        sourceId: a.entryId,
        purpose: 'RCM',
        narration: `Reverse charge ${a.selfInvoiceNo}`,
        lines: [
          { accountId: await ensureAccount(tx, '1300'), debit: a.amount, branchId: w.branchId },
          { accountId: await ensureAccount(tx, '2250'), credit: a.amount, branchId: w.branchId },
        ],
      })
    ).journalId;
  const inputBefore = Number(await run(w, (tx) => accountBalance(tx, '1300')));
  const posted = await run(w, (tx) => postRcmEntry(tx, entry, post(tx)));
  assert.equal(posted.status, 'POSTED');
  assert.ok(posted.journalId);
  const tax = Number(entry.cgst) + Number(entry.sgst) + Number(entry.igst);
  assert.equal(tax, 500, '5 % of 10000');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '1300'))) - inputBefore, 500, 'input credit claimed');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '2250'))), -500, 'liability to the government');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '2010'))), payableBefore, 'the supplier payable is not touched by the reverse charge');
  await refused(
    run(w, (tx) => postRcmEntry(tx, entry, post(tx))),
    'INVALID_STATE',
  );
  const back = await run(w, (tx) =>
    reverseRcmEntry(tx, entry.id, async (e) => {
      await reverseJournal(tx, { sourceType: 'compliance.rcm', sourceId: e.id, purpose: 'RCM', reversePurpose: 'RCM_REVERSE', journalDate: e.entryDate });
    }),
  );
  assert.equal(back.status, 'REVERSED');
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '2250'))), 0);
  assert.equal(Number(await run(w, (tx) => accountBalance(tx, '1300'))), inputBefore);
  assert.equal((await run(w, (tx) => getRcmEntry(tx, entry.id))).status, 'REVERSED');
  // a bill that already carries tax is refused (no double count)
  await refused(
    run(w, (tx) => createRcmEntry(tx, { ...inward, id: uuidv7(), cgst: '25', sgst: '25' }, rate)),
    'RCM_TAX_ALREADY_BOOKED',
  );
});
