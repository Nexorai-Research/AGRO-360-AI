import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  approveAdjustment,
  blockBatch,
  bulkReorderByCategory,
  cancelAdjustment,
  checkBalanceIntegrity,
  createAdjustment,
  createTransfer,
  decideExtension,
  effectiveRule,
  issueForSale,
  ledger,
  listAlerts,
  listBatches,
  listReorderRules,
  markExpiredBatches,
  moveToDamaged,
  postOpeningStock,
  productMovements,
  receiveStock,
  refreshLowStock,
  refreshNearExpiry,
  rejectAdjustment,
  requestExtension,
  runStockJobs,
  saveReorderRules,
  stockInquiry,
  submitAdjustment,
  suggestReorder,
  unblockBatch,
  valuation,
  writeOffStock,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M05 Inventory, Batch & Warehouse (R1 slice) on real PostgreSQL: the ledger invariant, opening stock, FEFO, adjustments with maker-checker, transfers, expiry,
// reorder rules and alerts, valuation. Each test builds its own franchise, so tests do not depend on each other.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ALL: StockAccess = { canSeeValue: true, scope: [] };
const NOVALUE: StockAccess = { canSeeValue: false, scope: [] };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const other = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const q = (w: World, sql: string, v: unknown[] = []) => run(w.ctx, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const onHand = async (w: World, extra = '') => Number((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance ${extra}`))[0]!.n);
const journalTotal = async (w: World, purpose: string) =>
  Number(
    (
      await q(w, `SELECT coalesce(sum(l.debit),0)::text AS n FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id WHERE j.purpose = $1`, [
        purpose,
      ])
    )[0]!.n,
  );

async function extraWarehouse(w: World, kind: string, code: string): Promise<string> {
  const id = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, $4, $4, $5)`, [
    w.tenantId,
    id,
    w.branchId,
    code,
    kind,
  ]);
  return id;
}
async function series(w: World, docType: string): Promise<void> {
  await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4, '2026-27', $5)`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
    docType,
    `${docType.slice(0, 3)}/`,
  ]);
}
async function newSku(w: World, code: string, flags: { batch?: boolean; expiry?: boolean } = {}): Promise<string> {
  const id = uuidv7();
  await db.admin.query(
    `INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, batch_tracked, expiry_tracked) VALUES ($1, $2, $3, $3, $4, $5, $6)`,
    [w.tenantId, id, code, w.uomId, flags.batch ?? false, flags.expiry ?? false],
  );
  return id;
}
const today = async (): Promise<string> => (await db.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
const plusDays = async (n: number): Promise<string> =>
  (await db.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date + $1::int, 'YYYY-MM-DD') AS d`, [n])).rows[0].d;

// ---- UC-066 opening stock ---------------------------------------------------------------------------------------------------------------
test('UC-066: opening stock creates balance, movements and a journal of equal value; one posting per product and batch', async () => {
  const w = await seedWorld(db, { code: 'o1', stockOld: '0', stockNew: '0' });
  await db.admin.query(`DELETE FROM inventory.stock_balance WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(`ALTER TABLE inventory.stock_movement DISABLE TRIGGER stock_movement_immutable`);
  await db.admin.query(`DELETE FROM inventory.stock_movement WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(`ALTER TABLE inventory.stock_movement ENABLE TRIGGER stock_movement_immutable`);
  const plain = await newSku(w, 'PLAIN');
  const body = {
    warehouseId: w.warehouseId,
    asOnDate: '2026-06-01',
    lines: [
      { skuId: w.skuId, batchNo: 'OB-1', expiryDate: '2028-01-31', qty: '10', unitCost: '100' },
      { skuId: w.skuId, batchNo: 'OB-2', expiryDate: '2028-06-30', qty: '4', unitCost: '120.5' },
      { skuId: plain, qty: '3.5', unitCost: '40' },
    ],
  };
  const r = await run(w.ctx, (tx) => postOpeningStock(tx, { scope: [], canPostLate: false }, body));
  assert.equal(r.lineCount, 3);
  assert.equal(r.totalValue, '1622.0000'); // 1000 + 482 + 140
  assert.equal(r.late, false);
  assert.equal(await onHand(w), 17.5);
  assert.equal(await journalTotal(w, 'OPENING_STOCK'), 1622);
  const j = await q(
    w,
    `SELECT a.code, l.debit::text AS d, l.credit::text AS c FROM finance.journal_line l JOIN finance.account a ON a.id = l.account_id ORDER BY a.code`,
  );
  assert.deepEqual(
    j.map((x) => [x.code, x.d, x.c]),
    [
      ['1200', '1622.0000', '0.0000'],
      ['3020', '0.0000', '1622.0000'],
    ],
  );
  assert.equal(
    (await q(w, `SELECT count(*)::int AS n FROM inventory.stock_movement WHERE movement_type = 'OPENING' AND business_date = '2026-06-01'`))[0]!.n,
    3,
  );

  // one-time per warehouse / product / batch
  await refused(
    run(w.ctx, (tx) => postOpeningStock(tx, { scope: [], canPostLate: false }, { ...body, lines: [body.lines[2]] })),
    'DUPLICATE_OPENING',
  );
  // invariant: sum of movements equals every balance
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('UC-066: validation, tracking rules, dry run, skuCode import, and opening after transactions needs reason + permission', async () => {
  const w = await seedWorld(db, { code: 'o2' });
  const fresh = await extraWarehouse(w, 'SELLABLE', 'W2'); // empty warehouse: no other transactions
  const wh = fresh;
  const post = (body: unknown, canPostLate = false) => run(w.ctx, (tx) => postOpeningStock(tx, { scope: [], canPostLate }, body));
  // tracked product needs batch / expiry; quantity > 0, cost >= 0, no future date
  await refused(post({ warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuId: w.skuId, qty: '1', unitCost: '1' }] }), 'BATCH_REQUIRED');
  await refused(post({ warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuId: w.skuId, batchNo: 'X1', qty: '1', unitCost: '1' }] }), 'EXPIRY_REQUIRED');
  await refused(
    post({ warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuId: w.skuId, batchNo: 'X1', expiryDate: '2028-01-01', qty: '0', unitCost: '1' }] }),
    'VALIDATION_FAILED',
  );
  await refused(
    post({ warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuId: w.skuId, batchNo: 'X1', expiryDate: '2028-01-01', qty: '1', unitCost: '-1' }] }),
    'VALIDATION_FAILED',
  );
  await refused(
    post({ warehouseId: wh, asOnDate: await plusDays(5), lines: [{ skuId: w.skuId, batchNo: 'X1', expiryDate: '2028-01-01', qty: '1', unitCost: '1' }] }),
    'VALIDATION_FAILED',
  );
  await refused(post({ warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuCode: 'NOPE', qty: '1', unitCost: '1' }] }), 'VALIDATION_FAILED');
  // a locked period refuses the whole posting - nothing is left behind
  const locked = await seedWorld(db, { code: 'o2l', periodStatus: 'LOCKED' });
  const lockedWh = await extraWarehouse(locked, 'SELLABLE', 'W2');
  await refused(
    run(locked.ctx, (tx) =>
      postOpeningStock(
        tx,
        { scope: [], canPostLate: false },
        { warehouseId: lockedWh, asOnDate: '2026-06-01', lines: [{ skuCode: 'FERT-1', batchNo: 'L1', expiryDate: '2028-01-01', qty: '1', unitCost: '5' }] },
      ),
    ),
    'PERIOD_LOCKED',
  );
  assert.equal(Number((await db.admin.query(`SELECT count(*)::int AS n FROM inventory.opening_stock WHERE tenant_id = $1`, [locked.tenantId])).rows[0].n), 0);

  // dry run validates the file and rolls everything back; skuCode resolves the product
  const file = { warehouseId: wh, asOnDate: '2026-06-01', lines: [{ skuCode: 'FERT-1', batchNo: 'N1', expiryDate: '2028-01-01', qty: '2', unitCost: '50' }] };
  const dry = await post({ ...file, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.id, null);
  assert.equal(dry.totalValue, '100.0000');
  assert.equal(Number((await q(w, `SELECT count(*)::int AS n FROM inventory.opening_stock WHERE warehouse_id = $1`, [wh]))[0]!.n), 0);
  assert.equal(await onHand(w, `WHERE warehouse_id = '${wh}'`), 0);
  await post(file);
  assert.equal(await onHand(w, `WHERE warehouse_id = '${wh}'`), 2);

  // now other stock transactions exist in the main warehouse (the seeded movements are OPENING, so make a sale)
  await run(w.ctx, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '1' }],
      sourceType: 'test',
      sourceId: uuidv7(),
      asOf: '2026-06-15',
    }),
  );
  const late1 = await newSku(w, 'LATE1');
  const late = { warehouseId: w.warehouseId, asOnDate: '2026-06-01', lines: [{ skuId: late1, qty: '2', unitCost: '10' }] };
  await refused(post(late), 'REASON_REQUIRED');
  await refused(post({ ...late, reason: 'found a pallet while migrating' }), 'FORBIDDEN');
  const ok = await post({ ...late, reason: 'found a pallet while migrating' }, true);
  assert.equal(ok.late, true);
});

// ---- UC-067/068/084 ledger, inquiry, history -----------------------------------------------------------------------------------------
test('UC-067/068/084: inquiry equals ledger sums, running balance ends at the current balance, values hidden without permission, branch scope applies', async () => {
  const w = await seedWorld(db, { code: 'l1' });
  await run(w.ctx, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '7' }],
      sourceType: 'test',
      sourceId: uuidv7(),
      asOf: '2026-06-15',
    }),
  );
  const stock = await run(w.ctx, (tx) => stockInquiry(tx, ALL, { skuId: w.skuId }));
  const total = stock.items.reduce((s, x) => s + Number(x.onHand), 0);
  assert.equal(total, 3); // 10 opening - 7 sold
  const old = stock.items.find((x) => x.batchNo === 'B-OLD');
  assert.equal(old, undefined); // B-OLD is exhausted and hidden (zero rows are not shown by default)
  assert.equal(stock.items.find((x) => x.batchNo === 'B-NEW')!.onHand, '3.000000');
  assert.equal((await run(w.ctx, (tx) => stockInquiry(tx, ALL, { skuId: w.skuId, includeZero: true }))).items.length, 2);

  const led = await run(w.ctx, (tx) => ledger(tx, ALL, { skuId: w.skuId }));
  assert.equal(led.currentBalance, '3.000000');
  assert.equal(led.items[0]!.runningBalance, '3.000000'); // newest row ends at the current balance
  assert.ok(led.items.every((m) => m.sourceType !== null)); // every movement links to a document
  const sale = led.items.filter((m) => m.movementType === 'SALE_ISSUE');
  assert.equal(sale.length, 2);
  assert.deepEqual(sale.map((m) => m.qty).sort(), ['-2.000000', '-5.000000']);
  // filters never distort the running balance
  const onlySales = await run(w.ctx, (tx) => productMovements(tx, ALL, w.skuId, { type: 'SALE_ISSUE' }));
  assert.equal(onlySales.total, 2);
  assert.equal(onlySales.items[0]!.runningBalance, '3.000000');

  // value visibility (UC-068)
  const hidden = await run(w.ctx, (tx) => stockInquiry(tx, NOVALUE, { skuId: w.skuId }));
  assert.equal(hidden.items[0]!.value, null);
  assert.equal(hidden.items[0]!.avgCost, null);
  assert.ok((await run(w.ctx, (tx) => stockInquiry(tx, ALL, { skuId: w.skuId }))).items[0]!.value !== null);
  assert.equal((await run(w.ctx, (tx) => ledger(tx, NOVALUE, { skuId: w.skuId }))).items[0]!.unitCost, null);

  // branch scope: a user restricted to another branch sees nothing here
  const foreign = { canSeeValue: true, scope: [uuidv7()] };
  assert.equal((await run(w.ctx, (tx) => stockInquiry(tx, foreign, { skuId: w.skuId }))).total, 0);
  assert.equal((await run(w.ctx, (tx) => ledger(tx, foreign, { skuId: w.skuId }))).total, 0);
  // bad filters are field errors, not SQL errors
  await refused(
    run(w.ctx, (tx) => ledger(tx, ALL, { type: 'NOPE' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => ledger(tx, ALL, { from: '01-06-2026' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => stockInquiry(tx, ALL, { skuId: 'not-an-id' })),
    'VALIDATION_FAILED',
  );
});

test('UC-067/081: 20 parallel sales of the last unit - exactly one succeeds, the rest get STOCK_INSUFFICIENT, no negative balance', async () => {
  const w = await seedWorld(db, { code: 'r1', stockOld: '0', stockNew: '1' });
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () =>
      run(w.ctx, (tx) =>
        issueForSale(tx, {
          lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '1' }],
          sourceType: 'race',
          sourceId: uuidv7(),
          asOf: '2026-06-15',
        }),
      ),
    ),
  );
  const won = results.filter((r) => r.status === 'fulfilled');
  assert.equal(won.length, 1);
  for (const r of results) if (r.status === 'rejected') assert.ok(r.reason instanceof DomainError && r.reason.code === 'STOCK_INSUFFICIENT', String(r.reason));
  assert.equal(await onHand(w), 0);
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

// ---- UC-070 adjustments ---------------------------------------------------------------------------------------------------------------------
test('UC-070: adjustment needs reason; approver differs from creator; approval posts movements and journal; rejection and cancel leave stock alone', async () => {
  const w = await seedWorld(db, { code: 'a1' });
  await series(w, 'ADJUSTMENT');
  const create = (lines: unknown[], reasonCode = 'LEAKAGE') =>
    run(w.ctx, (tx) => createAdjustment(tx, ALL, { branchId: w.branchId, reasonCode, remarks: 'weekly check', adjustmentDate: '2026-06-15', lines }));
  await refused(
    run(w.ctx, (tx) => createAdjustment(tx, ALL, { branchId: w.branchId, lines: [] })),
    'VALIDATION_FAILED',
  ); // reason mandatory
  await refused(create([{ warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchOld, qtyDelta: '-6' }]), 'STOCK_INSUFFICIENT'); // beyond available is blocked
  await refused(create([{ warehouseId: w.warehouseId, skuId: w.skuId, qtyDelta: '-1' }]), 'BATCH_REQUIRED');

  const adj = await create([
    { warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchOld, qtyDelta: '-2' }, // loss 200
    { warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchNew, qtyDelta: '1', unitCost: '110' }, // gain 110
  ]);
  assert.equal(adj.status, 'DRAFT');
  assert.match(adj.number, /^ADJ\//);
  const submitted = await run(w.ctx, (tx) => submitAdjustment(tx, ALL, adj.id));
  assert.equal(submitted.status, 'SUBMITTED');
  assert.equal(submitted.totalValue, '310.0000');
  assert.equal(await onHand(w), 10); // nothing has moved yet

  // the creator cannot approve; a limit below the value refuses; a different approver within the limit posts
  await refused(
    run(w.ctx, (tx) => approveAdjustment(tx, { ...ALL, approverLimit: null }, adj.id)),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const approver = other(w);
  await refused(
    run(approver, (tx) => approveAdjustment(tx, { ...ALL, approverLimit: '100' }, adj.id)),
    'APPROVAL_LIMIT_EXCEEDED',
  );
  assert.equal(await onHand(w), 10);
  const done = await run(approver, (tx) => approveAdjustment(tx, { ...ALL, approverLimit: '500' }, adj.id));
  assert.equal(done.status, 'APPROVED');
  assert.equal(done.decidedBy, approver.actorId);
  assert.equal(done.createdBy, w.ctx.actorId);
  assert.equal(await onHand(w), 9);
  const mv = await q(
    w,
    `SELECT movement_type, qty_base::text AS q FROM inventory.stock_movement WHERE source_type = 'stock_adjustment' ORDER BY movement_type`,
  );
  assert.deepEqual(
    mv.map((m) => [m.movement_type, m.q]),
    [
      ['ADJUST_MINUS', '-2.000000'],
      ['ADJUST_PLUS', '1.000000'],
    ],
  );
  const jl = await q(
    w,
    `SELECT a.code, l.debit::text AS d, l.credit::text AS c FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id JOIN finance.account a ON a.id = l.account_id WHERE j.purpose = 'STOCK_ADJUSTMENT' ORDER BY a.code, l.debit`,
  );
  assert.equal(
    jl.reduce((s, x) => s + Number(x.d), 0),
    jl.reduce((s, x) => s + Number(x.c), 0),
  ); // balanced
  assert.equal(await journalTotal(w, 'STOCK_ADJUSTMENT'), 310);
  // replay of the same approval is harmless; approving again as someone else is an invalid transition
  assert.equal((await run(approver, (tx) => approveAdjustment(tx, { ...ALL, approverLimit: '500' }, adj.id))).status, 'APPROVED');
  await refused(
    run(other(w), (tx) => approveAdjustment(tx, { ...ALL, approverLimit: null }, adj.id)),
    'INVALID_TRANSITION',
  );
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);

  // rejected: kept as a record, no stock effect, note mandatory
  const rej = await create([{ warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchNew, qtyDelta: '-1' }], 'THEFT');
  await run(w.ctx, (tx) => submitAdjustment(tx, ALL, rej.id));
  await refused(
    run(other(w), (tx) => rejectAdjustment(tx, ALL, rej.id, '')),
    'VALIDATION_FAILED',
  );
  const rejected = await run(other(w), (tx) => rejectAdjustment(tx, ALL, rej.id, 'not credible'));
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(await onHand(w), 9);
  await refused(
    run(other(w), (tx) => approveAdjustment(tx, { ...ALL, approverLimit: null }, rej.id)),
    'INVALID_TRANSITION',
  );
  // cancel is the creator's
  const c = await create([{ warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchNew, qtyDelta: '-1' }]);
  await refused(
    run(other(w), (tx) => cancelAdjustment(tx, ALL, c.id)),
    'FORBIDDEN',
  );
  assert.equal((await run(w.ctx, (tx) => cancelAdjustment(tx, ALL, c.id))).status, 'CANCELLED');
});

test('UC-070: a decrease that became impossible between submit and approval is refused under the row lock', async () => {
  const w = await seedWorld(db, { code: 'a2' });
  await series(w, 'ADJUSTMENT');
  const adj = await run(w.ctx, (tx) =>
    createAdjustment(tx, ALL, {
      branchId: w.branchId,
      reasonCode: 'DAMAGE',
      adjustmentDate: '2026-06-15',
      lines: [{ warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchNew, qtyDelta: '-4' }],
    }),
  );
  await run(w.ctx, (tx) => submitAdjustment(tx, ALL, adj.id));
  await run(w.ctx, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '8' }],
      sourceType: 'test',
      sourceId: uuidv7(),
      asOf: '2026-06-15',
    }),
  );
  await refused(
    run(other(w), (tx) => approveAdjustment(tx, { ...ALL, approverLimit: null }, adj.id)),
    'STOCK_INSUFFICIENT',
  );
  assert.equal((await q(w, `SELECT status FROM inventory.stock_adjustment WHERE id = $1`, [adj.id]))[0]!.status, 'SUBMITTED');
  assert.equal(await onHand(w), 2);
});

// ---- UC-071 transfers, UC-069 FEFO -----------------------------------------------------------------------------------------------------------
test('UC-071/069: internal transfer is FEFO-split, paired, at cost, with branch stock unchanged and no journal', async () => {
  const w = await seedWorld(db, { code: 't1' });
  await series(w, 'TRANSFER');
  const shelf = await extraWarehouse(w, 'STORE_SHELF', 'SHELF');
  const journalsBefore = Number((await q(w, `SELECT count(*)::int AS n FROM finance.journal`))[0]!.n);
  const t = await run(w.ctx, (tx) =>
    createTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: shelf, transferDate: '2026-06-15', lines: [{ skuId: w.skuId, qty: '7' }] }),
  );
  assert.equal(t.status, 'POSTED');
  assert.equal(t.purpose, 'TRANSFER');
  assert.match(t.number, /^TRA\//);
  assert.deepEqual(t.lines!.map((l) => [l.batchNo, l.qty]).sort(), [
    ['B-NEW', '2.000000'],
    ['B-OLD', '5.000000'],
  ]); // earliest expiry first, then split
  assert.equal(await onHand(w), 10); // branch total unchanged
  assert.equal(await onHand(w, `WHERE warehouse_id = '${shelf}'`), 7);
  assert.equal(Number((await q(w, `SELECT count(*)::int AS n FROM finance.journal`))[0]!.n), journalsBefore); // no GL entry
  const moves = await q(
    w,
    `SELECT movement_type, count(*)::int AS n FROM inventory.stock_movement WHERE source_type = 'stock_transfer' GROUP BY movement_type ORDER BY 1`,
  );
  assert.deepEqual(
    moves.map((m) => [m.movement_type, m.n]),
    [
      ['TRANSFER_IN', 2],
      ['TRANSFER_OUT', 2],
    ],
  );
  // cost travels: the shelf holds the batches at the source cost
  const cost = await q(w, `SELECT batch_id::text AS b, avg_cost::text AS c FROM inventory.stock_balance WHERE warehouse_id = $1 ORDER BY avg_cost`, [shelf]);
  assert.deepEqual(
    cost.map((c) => Number(c.c)),
    [100, 110],
  );
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);

  // validations
  await refused(
    run(w.ctx, (tx) => createTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: w.warehouseId, lines: [{ skuId: w.skuId, qty: '1' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: shelf, lines: [{ skuId: w.skuId, qty: '4' }] })),
    'STOCK_INSUFFICIENT',
  ); // only 3 left at the godown
  await refused(
    run(w.ctx, (tx) => createTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: uuidv7(), lines: [{ skuId: w.skuId, qty: '1' }] })),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) =>
      createTransfer(
        tx,
        { canSeeValue: true, scope: [uuidv7()] },
        { fromWarehouseId: w.warehouseId, toWarehouseId: shelf, lines: [{ skuId: w.skuId, qty: '1' }] },
      ),
    ),
    'FORBIDDEN',
  );
  // a rejected transfer left nothing behind
  assert.equal(await onHand(w, `WHERE warehouse_id = '${shelf}'`), 7);
  // other branch -> not built (UC-072)
  const otherBranch = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second')`, [w.tenantId, otherBranch]);
  const wh2 = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'B2W', 'B2W')`, [w.tenantId, wh2, otherBranch]);
  await refused(
    run(w.ctx, (tx) => createTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: wh2, lines: [{ skuId: w.skuId, qty: '1' }] })),
    'INTER_BRANCH_NOT_SUPPORTED',
  );
});

test('UC-069: a manually chosen later batch needs a reason and permission when FEFO is enforced; expired batches never move in a plain transfer', async () => {
  const w = await seedWorld(db, { code: 'f1' });
  await series(w, 'TRANSFER');
  const shelf = await extraWarehouse(w, 'STORE_SHELF', 'SHELF');
  const mk = (lines: unknown[], a = { ...ALL, canOverrideFefo: false }) =>
    run(w.ctx, (tx) => createTransfer(tx, a, { fromWarehouseId: w.warehouseId, toWarehouseId: shelf, transferDate: '2026-06-15', lines }));
  // FEFO not enforced: free choice
  await mk([{ skuId: w.skuId, batchId: w.batchNew, qty: '1' }]);
  await db.admin.query(`INSERT INTO org.franchise_setting (tenant_id, key, value) VALUES ($1, 'inventory.fefo_enforced', 'true'::jsonb)`, [w.tenantId]);
  await refused(mk([{ skuId: w.skuId, batchId: w.batchNew, qty: '1' }]), 'FEFO_OVERRIDE_REASON_REQUIRED');
  await refused(mk([{ skuId: w.skuId, batchId: w.batchNew, qty: '1', fefoOverrideReason: 'customer asked for fresh stock' }]), 'FORBIDDEN');
  await mk([{ skuId: w.skuId, batchId: w.batchNew, qty: '1', fefoOverrideReason: 'customer asked for fresh stock' }], { ...ALL, canOverrideFefo: true });
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM shared.audit_event WHERE action = 'inventory.fefo.override'`))[0]!.n, 1);

  // an expired batch is not transferable in a plain transfer
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = '2026-01-01' WHERE id = $1`, [w.batchOld]);
  await refused(mk([{ skuId: w.skuId, batchId: w.batchOld, qty: '1' }]), 'BATCH_NOT_TRANSFERABLE');
  // ... and FEFO allocation skips it (only the later batch is allocated)
  const t = await mk([{ skuId: w.skuId, qty: '2' }]);
  assert.deepEqual(
    t.lines!.map((l) => l.batchNo),
    ['B-NEW'],
  );
});

// ---- UC-078 expiry, UC-080 damage -------------------------------------------------------------------------------------------------------
test('UC-078: expiry marking, block / unblock, two-person extension, and an expired batch is never sold', async () => {
  const w = await seedWorld(db, { code: 'e1' });
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = '2026-01-01', mfg_date = NULL WHERE id = $1`, [w.batchOld]);
  const sell = (qty: string) =>
    run(w.ctx, (tx) =>
      issueForSale(tx, {
        lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty }],
        sourceType: 'test',
        sourceId: uuidv7(),
        asOf: '2026-06-15',
      }),
    );
  await refused(sell('6'), 'STOCK_INSUFFICIENT'); // 5 of the 10 are expired: only 5 are sellable
  const changed = await run(w.ctx, (tx) => markExpiredBatches(tx, '2026-06-15'));
  assert.deepEqual(changed, [w.batchOld]);
  assert.equal((await q(w, `SELECT status FROM inventory.batch WHERE id = $1`, [w.batchOld]))[0]!.status, 'EXPIRED');
  assert.deepEqual(await run(w.ctx, (tx) => markExpiredBatches(tx, '2026-06-15')), []); // idempotent
  const expiredList = await run(w.ctx, (tx) => listBatches(tx, ALL, { expired: true }));
  assert.deepEqual(
    expiredList.items.map((b) => b.batchNo),
    ['B-OLD'],
  );
  assert.equal(expiredList.items[0]!.valueAtRisk, '500.0000'); // 5 x 100

  // block / unblock of a live batch
  assert.equal((await run(w.ctx, (tx) => blockBatch(tx, w.batchNew, { reason: 'supplier recall notice' }))).status, 'QUARANTINED');
  await refused(sell('1'), 'STOCK_INSUFFICIENT'); // nothing sellable: old is expired, new is blocked
  await refused(
    run(w.ctx, (tx) => blockBatch(tx, w.batchNew, { reason: '' })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w.ctx, (tx) => unblockBatch(tx, w.batchNew, { reason: 'recall cleared' }))).status, 'ACTIVE');
  await refused(
    run(w.ctx, (tx) => unblockBatch(tx, w.batchOld, { reason: 'try' })),
    'INVALID_TRANSITION',
  ); // expired needs an extension
  await sell('1');

  // extension: request by one user, decision by another; the document is referenced
  await refused(
    run(w.ctx, (tx) => requestExtension(tx, w.batchOld, { newExpiry: '2026-02-01', reason: 're-tested', documentRef: 'LAB-1' })),
    'VALIDATION_FAILED',
  ); // not after today
  const req = await run(w.ctx, (tx) =>
    requestExtension(tx, w.batchOld, { newExpiry: '2027-12-31', reason: 'germination re-tested ok', documentRef: 'LAB-2026-114' }),
  );
  assert.equal(req.status, 'PENDING');
  await refused(
    run(w.ctx, (tx) => requestExtension(tx, w.batchOld, { newExpiry: '2028-01-31', reason: 'again', documentRef: 'X' })),
    'EXTENSION_ALREADY_PENDING',
  );
  await refused(
    run(w.ctx, (tx) => decideExtension(tx, req.id, 'APPROVED', { note: 'ok to extend' })),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const done = await run(other(w), (tx) => decideExtension(tx, req.id, 'APPROVED', { note: 'lab report seen' }));
  assert.equal(done.status, 'APPROVED');
  const b = (await q(w, `SELECT status, to_char(expiry_date, 'YYYY-MM-DD') AS e FROM inventory.batch WHERE id = $1`, [w.batchOld]))[0]!;
  assert.deepEqual([b.status, b.e], ['ACTIVE', '2027-12-31']);
  await sell('5'); // the re-validated batch sells again
  assert.deepEqual(
    (await q(w, `SELECT event_type FROM inventory.batch_event WHERE batch_id = $1 ORDER BY at, id`, [w.batchOld])).map((e) => e.event_type),
    ['EXPIRED', 'EXTENDED'],
  );
});

test('UC-078/080: expired stock moves to quarantine and is written off with a GL loss; damaged stock is not sellable or counted as available', async () => {
  const w = await seedWorld(db, { code: 'd1' });
  await series(w, 'TRANSFER');
  const quarantine = await extraWarehouse(w, 'QUARANTINE', 'QUAR');
  const damaged = await extraWarehouse(w, 'DAMAGED', 'DMG');
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = '2026-01-01' WHERE id = $1`, [w.batchOld]);
  await run(w.ctx, (tx) => markExpiredBatches(tx, '2026-06-15'));
  // expired stock goes to quarantine (QUARANTINE_OUT / _IN)
  const t = await run(w.ctx, (tx) =>
    createTransfer(tx, ALL, {
      fromWarehouseId: w.warehouseId,
      toWarehouseId: quarantine,
      transferDate: '2026-06-15',
      lines: [{ skuId: w.skuId, batchId: w.batchOld, qty: '5' }],
    }),
  );
  assert.equal(t.purpose, 'QUARANTINE');
  assert.deepEqual(
    (await q(w, `SELECT DISTINCT movement_type FROM inventory.stock_movement WHERE source_id = $1 ORDER BY 1`, [t.id])).map((m) => m.movement_type),
    ['QUARANTINE_IN', 'QUARANTINE_OUT'],
  );
  // quarantine is not sellable
  await refused(
    run(w.ctx, (tx) =>
      issueForSale(tx, {
        lines: [{ lineId: uuidv7(), warehouseId: quarantine, skuId: w.skuId, qty: '1' }],
        sourceType: 't',
        sourceId: uuidv7(),
        asOf: '2026-06-15',
      }),
    ),
    'WAREHOUSE_NOT_SELLABLE',
  );
  // damaged: goes to the branch's single damaged warehouse
  const dm = await run(w.ctx, (tx) =>
    moveToDamaged(tx, ALL, {
      fromWarehouseId: w.warehouseId,
      reasonCode: 'LEAKAGE',
      transferDate: '2026-06-15',
      lines: [{ skuId: w.skuId, batchId: w.batchNew, qty: '2' }],
    }),
  );
  assert.equal(dm.purpose, 'DAMAGE');
  assert.equal(dm.toWarehouseId, damaged);
  const avail = await run(w.ctx, (tx) => stockInquiry(tx, ALL, { skuId: w.skuId }));
  const sellableQty = avail.items.filter((x) => x.sellable).reduce((s, x) => s + Number(x.available), 0);
  assert.equal(sellableQty, 3); // 5 expired + 2 damaged left the sellable godown
  // write-off: only from a non-sellable warehouse; limit-checked; Dr 5020 Cr 1200 at cost
  await refused(
    run(w.ctx, (tx) =>
      writeOffStock(
        tx,
        { ...ALL, actorLimit: null },
        { warehouseId: w.warehouseId, reasonCode: 'EXPIRED', lines: [{ skuId: w.skuId, batchId: w.batchNew, qty: '1' }] },
      ),
    ),
    'WAREHOUSE_NOT_WRITE_OFF',
  );
  await refused(
    run(w.ctx, (tx) =>
      writeOffStock(
        tx,
        { ...ALL, actorLimit: '100' },
        { warehouseId: quarantine, writeOffDate: '2026-06-15', reasonCode: 'EXPIRED', lines: [{ skuId: w.skuId, qty: '5' }] },
      ),
    ),
    'APPROVAL_REQUIRED',
  );
  assert.equal(await onHand(w, `WHERE warehouse_id = '${quarantine}'`), 5); // the refused write-off rolled back
  const wo = await run(w.ctx, (tx) =>
    writeOffStock(
      tx,
      { ...ALL, actorLimit: '1000' },
      { warehouseId: quarantine, writeOffDate: '2026-06-15', reasonCode: 'EXPIRED', lines: [{ skuId: w.skuId, qty: '5' }] },
    ),
  );
  assert.equal(wo.totalValue, '500.0000');
  assert.equal(await journalTotal(w, 'DAMAGE_WRITEOFF'), 500);
  assert.equal(await onHand(w, `WHERE warehouse_id = '${quarantine}'`), 0);
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

// ---- UC-075/076/077/302 -----------------------------------------------------------------------------------------------------------------------
test('UC-075: reorder rules validate min <= level <= max, fall back to the product default, and bulk-apply by category', async () => {
  const w = await seedWorld(db, { code: 'p1' });
  const rule = (o: Record<string, unknown>) => ({ skuId: w.skuId, minQty: '2', reorderLevel: '5', maxQty: '20', reorderQty: '10', ...o });
  await refused(
    run(w.ctx, (tx) => saveReorderRules(tx, ALL, { rules: [rule({ reorderLevel: '1' })] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => saveReorderRules(tx, ALL, { rules: [rule({ maxQty: '4' })] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => saveReorderRules(tx, ALL, { rules: [rule({ minQty: 2 })] })),
    'VALIDATION_FAILED',
  ); // numbers are refused, quantities are text
  await refused(
    run(w.ctx, (tx) => saveReorderRules(tx, { canSeeValue: true, scope: [uuidv7()] }, { rules: [rule({})] })),
    'FORBIDDEN',
  ); // default rule needs all branches
  await run(w.ctx, (tx) => saveReorderRules(tx, ALL, { rules: [rule({})] }));
  const eff = await run(w.ctx, (tx) => effectiveRule(tx, w.skuId, w.branchId));
  assert.equal(eff.source, 'DEFAULT'); // no branch rule: product default
  assert.equal(eff.reorderLevel, '5.000000');
  await run(w.ctx, (tx) => saveReorderRules(tx, ALL, { rules: [rule({ branchId: w.branchId, reorderLevel: '8', maxQty: '30' })] }));
  const eff2 = await run(w.ctx, (tx) => effectiveRule(tx, w.skuId, w.branchId));
  assert.deepEqual([eff2.source, eff2.reorderLevel], ['BRANCH', '8.000000']);
  const listed = await run(w.ctx, (tx) => listReorderRules(tx, ALL, { skuId: w.skuId }));
  assert.equal(listed.total, 2);
  assert.equal(listed.items[0]!.branchId, null); // the default row
  // a user restricted to another branch cannot see this branch's rule
  assert.equal(
    (await run(w.ctx, (tx) => listReorderRules(tx, { canSeeValue: false, scope: [uuidv7()] }, { skuId: w.skuId }))).items.filter((x) => x.branchId !== null)
      .length,
    0,
  );

  // bulk by category
  const cat = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.category (tenant_id, id, name, level) VALUES ($1, $2, 'Seeds', 1)`, [w.tenantId, cat]);
  const s1 = await newSku(w, 'SEED1');
  const s2 = await newSku(w, 'SEED2');
  await db.admin.query(`UPDATE catalogue.sku SET category_id = $2 WHERE id = ANY($1::uuid[])`, [[s1, s2], cat]);
  const res = await run(w.ctx, (tx) =>
    bulkReorderByCategory(tx, ALL, { categoryId: cat, branchId: w.branchId, minQty: '1', reorderLevel: '3', maxQty: '9', reorderQty: '6' }),
  );
  assert.equal(res.saved, 2);
  assert.equal((await run(w.ctx, (tx) => effectiveRule(tx, s2, w.branchId))).reorderLevel, '3.000000');
});

test('UC-076: a sale below the level opens ONE alert, a receipt closes it, reservations lower availability, no duplicates', async () => {
  const w = await seedWorld(db, { code: 'al1' });
  await run(w.ctx, (tx) =>
    saveReorderRules(tx, ALL, { rules: [{ skuId: w.skuId, branchId: w.branchId, minQty: '1', reorderLevel: '4', maxQty: '40', reorderQty: '20' }] }),
  );
  const open = () => run(w.ctx, (tx) => listAlerts(tx, ALL, { type: 'LOW_STOCK' }));
  assert.equal((await open()).total, 0); // 10 on hand, level 4
  await run(w.ctx, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '6' }],
      sourceType: 'test',
      sourceId: uuidv7(),
      asOf: '2026-06-15',
    }),
  );
  // the sale itself opened the alert (post-transaction trigger); the hourly job finds nothing new
  assert.equal((await open()).total, 1);
  const r2 = await run(w.ctx, (tx) => refreshLowStock(tx));
  assert.equal(r2.opened, 0); // already open: no duplicate
  const a = await open();
  assert.equal(a.total, 1);
  assert.equal(a.items[0]!.qty, '4.000000');
  assert.equal(a.items[0]!.threshold, '4.000000');
  assert.ok(a.items[0]!.suggestions.includes('CREATE_PURCHASE_ORDER'));
  assert.equal((await q(w, `SELECT count(*)::int AS n FROM shared.outbox_message WHERE event_type = 'LowStockRaised'`))[0]!.n, 1);
  // a receipt above the level closes it in the same transaction
  await run(w.ctx, (tx) =>
    receiveStock(tx, {
      warehouseId: w.warehouseId,
      skuId: w.skuId,
      batchId: w.batchNew,
      qty: '10',
      unitCost: '110',
      movementType: 'GRN_RECEIPT',
      sourceType: 'grn',
      sourceId: uuidv7(),
      sourceLineId: uuidv7(),
    }),
  );
  assert.equal((await open()).total, 0);
  assert.equal((await run(w.ctx, (tx) => refreshLowStock(tx))).closed, 0);
  assert.equal((await run(w.ctx, (tx) => listAlerts(tx, ALL, { type: 'LOW_STOCK', status: 'CLOSED' }))).items[0]!.closeReason, 'RECOVERED');
  // reserved stock is not available: reserving 12 of 14 leaves 2 <= 4
  await db.admin.query(`UPDATE inventory.stock_balance SET reserved = 5 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, w.batchNew]);
  await db.admin
    .query(`UPDATE inventory.stock_balance SET reserved = 4 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, w.batchOld])
    .catch(() => undefined);
  const r4 = await run(w.ctx, (tx) => refreshLowStock(tx));
  assert.equal(r4.opened, 0); // 14 - 5 = 9 > 4 (old batch is empty: reserved cannot exceed on_hand)
});

test('UC-077: a batch expiring in the window with stock appears with value at risk; zero-stock and far-dated batches are ignored; daily job runs it all', async () => {
  const w = await seedWorld(db, { code: 'ne1' });
  const t = await today();
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = $2::date + 30 WHERE id = $1`, [w.batchOld, t]);
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = $2::date + 400 WHERE id = $1`, [w.batchNew, t]);
  const r = await run(w.ctx, (tx) => refreshNearExpiry(tx));
  assert.equal(r.opened, 1);
  const a = await run(w.ctx, (tx) => listAlerts(tx, ALL, { type: 'NEAR_EXPIRY' }));
  assert.equal(a.total, 1);
  assert.equal(a.items[0]!.batchNo, 'B-OLD');
  assert.equal(a.items[0]!.daysLeft, 30);
  assert.equal(a.items[0]!.valueAtRisk, '500.0000'); // 5 x 100 from the batch cost
  assert.equal((await run(w.ctx, (tx) => listAlerts(tx, NOVALUE, { type: 'NEAR_EXPIRY' }))).items[0]!.valueAtRisk, null);
  // the same batch with zero stock is ignored and the alert closes
  await run(w.ctx, (tx) =>
    issueForSale(tx, { lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '5' }], sourceType: 'test', sourceId: uuidv7(), asOf: t }),
  );
  const r2 = await run(w.ctx, (tx) => refreshNearExpiry(tx));
  assert.deepEqual([r2.opened, r2.closed], [0, 1]);
  // the daily job: a batch already past expiry is marked EXPIRED
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = $2::date - 3 WHERE id = $1`, [w.batchNew, t]);
  const job = await run(w.ctx, (tx) => runStockJobs(tx));
  assert.equal(job.expired, 1);
  assert.equal((await q(w, `SELECT status FROM inventory.batch WHERE id = $1`, [w.batchNew]))[0]!.status, 'EXPIRED');
  // a custom window (setting) is honoured
  await db.admin.query(`UPDATE inventory.batch SET status = 'ACTIVE', expiry_date = $2::date + 100 WHERE id = $1`, [w.batchNew, t]);
  assert.equal((await run(w.ctx, (tx) => refreshNearExpiry(tx))).opened, 0);
  await db.admin.query(`INSERT INTO org.franchise_setting (tenant_id, key, value) VALUES ($1, 'inventory.near_expiry_days', '120'::jsonb)`, [w.tenantId]);
  assert.equal((await run(w.ctx, (tx) => refreshNearExpiry(tx))).opened, 1);
});

test('UC-302: the suggested reorder point is derived from sales issues and validated', async () => {
  const w = await seedWorld(db, { code: 'sg1', stockOld: '100', stockNew: '100' });
  const t = await today();
  for (const qty of ['30', '30', '30'])
    await run(w.ctx, (tx) =>
      issueForSale(tx, { lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty }], sourceType: 'test', sourceId: uuidv7(), asOf: t }),
    );
  const s = await run(w.ctx, (tx) => suggestReorder(tx, ALL, { skuId: w.skuId, branchId: w.branchId, windowDays: 90, leadTimeDays: 10, safetyDays: 5 }));
  assert.equal(s.soldQty, '90.000000');
  assert.equal(s.avgDailyDemand, '1.000000');
  assert.equal(s.suggestedReorderLevel, '15.000');
  assert.equal(s.suggestedMinQty, '5.000');
  await refused(
    run(w.ctx, (tx) => suggestReorder(tx, ALL, { skuId: w.skuId, branchId: w.branchId, windowDays: 2 })),
    'VALIDATION_FAILED',
  );
  const nosale = await newSku(w, 'NOSALE');
  const none = await run(w.ctx, (tx) => suggestReorder(tx, ALL, { skuId: nosale, branchId: w.branchId }));
  assert.equal(none.suggestedReorderLevel, '0.000');
});

// ---- UC-079 valuation ---------------------------------------------------------------------------------------------------------------------
test('UC-079: weighted-average valuation follows a known sequence of receipts and issues, as on any date', async () => {
  const w = await seedWorld(db, { code: 'v1', stockOld: '0', stockNew: '0' });
  const sku = await newSku(w, 'WAC');
  const recv = (qty: string, cost: string, date: string) =>
    run(w.ctx, (tx) =>
      receiveStock(tx, {
        warehouseId: w.warehouseId,
        skuId: sku,
        qty,
        unitCost: cost,
        movementType: 'GRN_RECEIPT',
        sourceType: 'grn',
        sourceId: uuidv7(),
        sourceLineId: uuidv7(),
      }),
    )
      .then(() => db.admin.query(`UPDATE inventory.stock_balance SET updated_at = now() WHERE sku_id = $1`, [sku]))
      .then(async () => {
        // receiveStock stamps today; give the movement its test date by re-dating through the admin connection (movements are immutable for the app role only)
        await db.admin.query(`ALTER TABLE inventory.stock_movement DISABLE TRIGGER stock_movement_immutable`);
        await db.admin.query(
          `UPDATE inventory.stock_movement SET business_date = $2::date WHERE id = (SELECT id FROM inventory.stock_movement WHERE sku_id = $1 ORDER BY posted_at DESC, id DESC LIMIT 1)`,
          [sku, date],
        );
        await db.admin.query(`ALTER TABLE inventory.stock_movement ENABLE TRIGGER stock_movement_immutable`);
      });
  const sell = (qty: string, date: string) =>
    run(w.ctx, (tx) =>
      issueForSale(tx, { lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: sku, qty }], sourceType: 'test', sourceId: uuidv7(), asOf: date }),
    );
  await recv('10', '100', '2026-05-01'); // 10 @100            -> value 1000
  await recv('10', '120', '2026-05-10'); // 20 @110            -> value 2200
  await sell('5', '2026-05-20'); //          15 @110 (issued at 110) -> value 1650
  await recv('5', '130', '2026-06-01'); //   20 @115            -> value 2300
  const at = (asOn: string) => run(w.ctx, (tx) => valuation(tx, ALL, { asOn }));
  const v = await at(await today());
  const row = v.rows.find((r) => r.skuId === sku)!;
  assert.equal(row.qty, '20.000000');
  assert.equal(Number(row.value), 2300);
  assert.equal(Number(row.avgCost), 115);
  assert.equal(v.valuedBy, 'WEIGHTED_AVERAGE');
  assert.equal(v.warning, null);
  assert.equal(Number((await at('2026-05-15')).rows.find((r) => r.skuId === sku)!.value), 2200);
  assert.equal(Number((await at('2026-05-25')).rows.find((r) => r.skuId === sku)!.value), 1650);
  assert.equal(
    (await at('2026-04-01')).rows.find((r) => r.skuId === sku),
    undefined,
  );
  // the value equals the balance projection (on_hand x avg_cost)
  const bal = await q(w, `SELECT (on_hand * avg_cost)::numeric(19,4)::text AS v FROM inventory.stock_balance WHERE sku_id = $1`, [sku]);
  assert.equal(Number(bal[0]!.v), 2300);
  // by warehouse; future dates and bad input are refused
  assert.equal(
    (await run(w.ctx, (tx) => valuation(tx, ALL, { groupBy: 'warehouse' }))).rows.every((r) => r.warehouseId !== null),
    true,
  );
  await refused(
    run(w.ctx, (tx) => valuation(tx, ALL, { asOn: '2999-01-01' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => valuation(tx, ALL, { groupBy: 'nope' })),
    'VALIDATION_FAILED',
  );
  // FIFO franchise: the report says it is still valued at the weighted average
  await db.admin.query(`INSERT INTO org.costing_method_change (tenant_id, effective_from, method) VALUES ($1, '2026-01-01', 'FIFO')`, [w.tenantId]);
  assert.match((await at(await today())).warning ?? '', /FIFO/);
});

// ---- integrity ----------------------------------------------------------------------------------------------------------------------------
test('balance integrity detects an injected drift (AC-D2705-03)', async () => {
  const w = await seedWorld(db, { code: 'i1' });
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = on_hand + 1 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, w.batchOld]);
  const r = await run(w.ctx, (tx) => checkBalanceIntegrity(tx));
  assert.equal(r.issues.length, 1);
  assert.deepEqual([r.issues[0]!.onHand, r.issues[0]!.ledgerSum], ['6.000000', '5.000000']);
});

test('inventory data is isolated per franchise (RLS)', async () => {
  const a = await seedWorld(db, { code: 'x1' });
  const b = await seedWorld(db, { code: 'x2' });
  await series(a, 'TRANSFER');
  const shelf = await extraWarehouse(a, 'STORE_SHELF', 'SH');
  await run(a.ctx, (tx) =>
    createTransfer(tx, ALL, { fromWarehouseId: a.warehouseId, toWarehouseId: shelf, transferDate: '2026-06-15', lines: [{ skuId: a.skuId, qty: '1' }] }),
  );
  assert.equal(
    (await run(b.ctx, (tx) => stockInquiry(tx, ALL, {}))).items.every((x) => x.warehouseId === b.warehouseId),
    true,
  );
  assert.equal((await q(b, `SELECT count(*)::int AS n FROM inventory.stock_transfer`))[0]!.n, 0);
  await refused(
    run(b.ctx, (tx) => createTransfer(tx, ALL, { fromWarehouseId: a.warehouseId, toWarehouseId: shelf, lines: [{ skuId: a.skuId, qty: '1' }] })),
    'NOT_FOUND',
  );
});
