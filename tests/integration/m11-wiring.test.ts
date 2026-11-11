import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  authorisationWarnings,
  createAuthorisation,
  createRcmEntry,
  createRcmRule,
  disposeQuarantine,
  openQuarantine,
  postRcmEntry,
  reverseRcmEntry,
  takeSample,
} from '#compliance';
import { ensureAccount, postJournal, reverseJournal } from '#finance';
import { approveAdjustment, createAdjustment, submitAdjustment } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M11 callbacks built the way the API controller builds them (stock adjustments through the M05 public port), on real PostgreSQL:
// the dealer-authorisation warning for a purchase order (UC-317), the sample stock deduction (UC-326) and the destruction write-off (UC-327).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const ACC = { canSeeValue: true, scope: [] as string[] };
const APPROVER = { ...ACC, approverLimit: null };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const other = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const onHand = async (w: World, batch: string) =>
  Number((await db.admin.query(`SELECT on_hand::text AS n FROM inventory.stock_balance WHERE batch_id = $1`, [batch])).rows[0].n);
const series = (w: World) =>
  db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'ADJUSTMENT', '2026-27', 'ADJ/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);

test('UC-317 a product whose manufacturer has no valid authorisation letter is warned about; a valid letter clears it, an expired one does not', async () => {
  const w = await seedWorld(db, { code: 'w1' });
  const mid = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.manufacturer (tenant_id, id, name) VALUES ($1, $2, 'Coromandel')`, [w.tenantId, mid]);
  await db.admin.query(`UPDATE catalogue.sku SET manufacturer_id = $2 WHERE id = $1`, [w.skuId, mid]);
  const warn = (d: string) => run(w.ctx, (tx) => authorisationWarnings(tx, [w.skuId], d));
  assert.equal((await warn('2026-06-15')).length, 1, 'no letter at all');
  await run(w.ctx, (tx) => createAuthorisation(tx, { manufacturerId: mid, validFrom: '2026-04-01', validTo: '2026-12-31', documentRef: 'LETTER-2026' }));
  assert.equal((await warn('2026-06-15')).length, 0, 'a valid letter clears it');
  assert.equal((await warn('2027-02-01')).length, 1, 'after the letter expires it is warned again');
  assert.match((await warn('2027-02-01'))[0]!.message, /Coromandel/);
});

test('UC-326 a sample deducts stock through an adjustment that another person approves', async () => {
  const w = await seedWorld(db, { code: 'w2' });
  await series(w);
  const deduct = (tx: Tx) => async (a: { skuId: string; batchId: string; warehouseId: string; qty: string; sampleNo: string; date: string }) => {
    const adj = await createAdjustment(tx, ACC, {
      branchId: w.branchId,
      reasonCode: 'SAMPLE',
      remarks: `Sample ${a.sampleNo}`,
      adjustmentDate: a.date,
      lines: [{ warehouseId: a.warehouseId, skuId: a.skuId, batchId: a.batchId, qtyDelta: `-${a.qty}` }],
    });
    await submitAdjustment(tx, ACC, adj.id);
    return adj.id;
  };
  const s = await run(w.ctx, (tx) =>
    takeSample(
      tx,
      {
        batchId: w.batchOld,
        warehouseId: w.warehouseId,
        qty: '2',
        purpose: 'AUTHORITY',
        authority: 'District agriculture office',
        takenBy: 'Inspector Rao',
        takenOn: '2026-06-15',
      },
      deduct(tx),
    ),
  );
  assert.ok(s.adjustmentId, 'the sample carries its adjustment');
  assert.equal(await onHand(w, w.batchOld), 5, 'nothing moves before the adjustment is approved');
  await run(other(w), (tx) => approveAdjustment(tx, APPROVER, s.adjustmentId!));
  assert.equal(await onHand(w, w.batchOld), 3);
});

test('UC-327 destroying a quarantined batch writes its stock off through adjustments', async () => {
  const w = await seedWorld(db, { code: 'w3' });
  await series(w);
  const c = await run(w.ctx, (tx) =>
    openQuarantine(tx, { batchId: w.batchNew, reasonCode: 'CONTAMINATION', reason: 'moisture found in the lot' }, undefined, uuidv7()),
  );
  const writeOff = (tx: Tx) => async (a: { batchId: string; skuId: string; caseNo: string; method: string }) => {
    const adj = await createAdjustment(tx, ACC, {
      branchId: w.branchId,
      reasonCode: 'DAMAGE',
      remarks: `Destroyed under ${a.caseNo}: ${a.method}`,
      lines: [{ warehouseId: w.warehouseId, skuId: a.skuId, batchId: a.batchId, qtyDelta: '-5' }],
    });
    await submitAdjustment(tx, ACC, adj.id);
    return adj.id;
  };
  const d = await run(w.ctx, (tx) =>
    disposeQuarantine(tx, c.id, { action: 'DESTROY', method: 'incineration', witness: 'Branch manager' }, writeOff(tx), uuidv7()),
  );
  assert.equal(d.status, 'DESTROYED');
  const id = (await db.admin.query(`SELECT writeoff_id::text AS w FROM compliance.quarantine_case WHERE id = $1`, [c.id])).rows[0].w;
  assert.ok(id);
  await run(other(w), (tx) => approveAdjustment(tx, APPROVER, id));
  assert.equal(await onHand(w, w.batchNew), 0);
});

test('UC-205 reverse charge: a rule decides, the entry gets a self-invoice number with the right split, a bill already carrying tax and a second entry are refused', async () => {
  const w = await seedWorld(db, { code: 'w4' });
  const bill = (over: Record<string, unknown> = {}) =>
    ({
      id: uuidv7(),
      number: 'PB-1',
      supplierInvoiceNo: 'X-1',
      date: '2026-06-15',
      branchId: w.branchId,
      supplierId: uuidv7(),
      supplierName: 'Village trader',
      supplierGstin: null,
      supplierPan: null,
      intraState: true,
      taxable: '10000.00',
      cgst: '0',
      sgst: '0',
      igst: '0',
      total: '10000.00',
      lines: [{ skuId: w.skuId, categoryId: null, taxable: '10000.00', taxPct: '5', tax: '0' }],
      ...over,
    }) as never;
  const rate = new Map([[w.skuId, '5']]);
  const cr = (fn: (tx: Tx) => Promise<unknown>) => run(w.ctx, fn);
  await assert.rejects(
    cr((tx) => createRcmEntry(tx, bill(), rate)),
    /RCM_NOT_APPLICABLE/,
  ); // no rule yet
  await cr((tx) => createRcmRule(tx, { name: 'Unregistered suppliers', appliesTo: 'UNREGISTERED_SUPPLIER' }));
  const b = bill();
  const e = (await cr((tx) => createRcmEntry(tx, b, rate))) as { selfInvoiceNo: string; cgst: string; sgst: string; igst: string };
  assert.match(e.selfInvoiceNo, /^SI/);
  assert.deepEqual([e.cgst, e.sgst, e.igst].map(Number), [250, 250, 0], '5 % of 10000 split intra-state');
  await assert.rejects(
    cr((tx) => createRcmEntry(tx, b, rate)),
    /RCM_ALREADY_RECORDED/,
  );
  await assert.rejects(
    cr((tx) => createRcmEntry(tx, bill({ cgst: '10', sgst: '10' }), rate)),
    /RCM_TAX_ALREADY_BOOKED/,
  );
  const inter = (await cr((tx) => createRcmEntry(tx, bill({ intraState: false }), rate))) as { igst: string };
  assert.equal(Number(inter.igst), 500);
});

test('UC-205 reverse charge posts its journal the way the API does (Dr input tax 1300 / Cr reverse-charge payable 2250, balanced) and the reversal undoes it', async () => {
  const w = await seedWorld(db, { code: 'w5' });
  const cr = <T>(fn: (tx: Tx) => Promise<T>) => run(w.ctx, fn);
  await cr((tx) => createRcmRule(tx, { name: 'Unregistered suppliers', appliesTo: 'UNREGISTERED_SUPPLIER' }));
  const bill = {
    id: uuidv7(),
    number: 'PB-9',
    supplierInvoiceNo: 'X-9',
    date: '2026-06-15',
    branchId: w.branchId,
    supplierId: uuidv7(),
    supplierName: 'Village trader',
    supplierGstin: null,
    supplierPan: null,
    intraState: true,
    taxable: '10000.00',
    cgst: '0',
    sgst: '0',
    igst: '0',
    total: '10000.00',
    lines: [{ skuId: w.skuId, categoryId: null, taxable: '10000.00', taxPct: '5', tax: '0' }],
  } as never;
  const entry = await cr((tx) => createRcmEntry(tx, bill, new Map([[w.skuId, '5']])));
  const posted = await cr((tx) =>
    postRcmEntry(tx, entry, async (a) => {
      const input = await ensureAccount(tx, '1300');
      const payable = await ensureAccount(tx, '2250');
      return (
        await postJournal(tx, {
          journalDate: a.entryDate,
          sourceType: 'compliance.rcm',
          sourceId: a.entryId,
          purpose: 'RCM',
          narration: `Reverse charge ${a.selfInvoiceNo}`,
          lines: [
            { accountId: input, debit: a.amount, branchId: w.branchId },
            { accountId: payable, credit: a.amount, branchId: w.branchId },
          ],
        })
      ).journalId;
    }),
  );
  assert.equal(posted.status, 'POSTED');
  assert.ok(posted.journalId, 'the entry points at its journal');
  const lines = async () =>
    (
      await db.admin.query(
        `SELECT a.code, sum(l.debit)::numeric AS dr, sum(l.credit)::numeric AS cr FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id JOIN finance.account a ON a.id = l.account_id WHERE j.source_type = 'compliance.rcm' AND j.source_id = $1 GROUP BY a.code ORDER BY a.code`,
        [entry.id],
      )
    ).rows;
  const posting = await lines();
  assert.deepEqual(
    posting.map((r) => [r.code, Number(r.dr), Number(r.cr)]),
    [
      ['1300', 500, 0],
      ['2250', 0, 500],
    ],
    '5 % of 10000 = 500, debit input tax, credit the payable',
  );
  const reversed = await cr((tx) =>
    reverseRcmEntry(tx, entry.id, async (e) => {
      await reverseJournal(tx, { sourceType: 'compliance.rcm', sourceId: e.id, purpose: 'RCM', reversePurpose: 'RCM_REVERSE', journalDate: e.entryDate });
    }),
  );
  assert.equal(reversed.status, 'REVERSED');
  const net = await lines();
  assert.deepEqual(
    net.map((r) => [r.code, Number(r.dr) - Number(r.cr)]),
    [
      ['1300', 0],
      ['2250', 0],
    ],
    'each account nets to zero once the reversal journal is added',
  );
  assert.ok(
    net.every((r) => Number(r.dr) === 500 && Number(r.cr) === 500),
    'the original posting is kept and the reversal is a new journal with the opposite sides',
  );
});
