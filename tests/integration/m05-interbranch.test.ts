import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  approveBranchTransfer,
  cancelBranchTransfer,
  createBranchTransfer,
  dispatchBranchTransfer,
  getBranchTransfer,
  inTransitReport,
  listBranchTransfers,
  receiveBranchTransfer,
  rejectBranchTransfer,
  resolveBranchShortage,
  stockInquiry,
  submitBranchTransfer,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M05 inter-branch transfer (UC-072), goods in transit (UC-087, UC-300) and the approval matrix (UC-313) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ALL: StockAccess = { canSeeValue: true, scope: [] };
const APPROVER = { ...ALL, approverLimit: null };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const q = (w: World, sql: string, v: unknown[] = []) => run(w.ctx, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const onHand = async (w: World, wh: string, batch?: string) =>
  Number(
    (
      await q(
        w,
        `SELECT coalesce(sum(on_hand), 0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1 ${batch ? 'AND batch_id = $2' : ''}`,
        batch ? [wh, batch] : [wh],
      )
    )[0]!.n,
  );

interface Net extends World {
  branchB: string;
  whB: string;
  transit: string;
}
async function world(code: string, opts: { transit?: boolean } = {}): Promise<Net> {
  const w = (await seedWorld(db, { code })) as Net;
  w.branchB = uuidv7();
  w.whB = uuidv7();
  w.transit = uuidv7();
  const a = (t: string, v: unknown[]) => db.admin.query(t, v);
  await a(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second branch')`, [w.tenantId, w.branchB]);
  await a(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'WHB', 'Branch B godown')`, [w.tenantId, w.whB, w.branchB]);
  if (opts.transit !== false)
    await a(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'TRN', 'Transit', 'IN_TRANSIT')`, [
      w.tenantId,
      w.transit,
      w.branchId,
    ]);
  await a(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'TRANSFER', '2026-27', 'TRF/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);
  return w;
}
const draft = (w: Net, qty: string, ctx = w.ctx) =>
  run(ctx, (tx) => createBranchTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: w.whB, lines: [{ skuId: w.skuId, qty }] }));

test('a transfer below the approval threshold goes out FEFO into the in-transit warehouse and is received at the other branch with balanced inter-branch accounting', async () => {
  const w = await world('ib1');
  // branch B already holds one unit, so its stock inquiry row can show what is on the way
  await db.admin.query(`INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, batch_id, on_hand, avg_cost) VALUES ($1, $2, $3, $4, 1, 100)`, [
    w.tenantId,
    w.whB,
    w.skuId,
    w.batchOld,
  ]);
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type) VALUES ($1, $2, $3, $4, $5, 'OPENING', 1, 100, 'opening')`,
    [w.tenantId, uuidv7(), w.whB, w.skuId, w.batchOld],
  );
  const t = await draft(w, '6');
  assert.equal(t.status, 'DRAFT');
  assert.equal(t.lines![0]!.qty, '6.000000');
  await refused(
    run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id)),
    'INVALID_TRANSITION',
  );
  const s = await run(w.ctx, (tx) => submitBranchTransfer(tx, ALL, t.id));
  assert.equal(s.status, 'APPROVED', 'below the threshold no second person is needed');
  assert.equal(s.needsApproval, false);
  const d = await run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id, { ewayBillNo: '271012345678', vehicleNo: 'MH12AB1234' }));
  assert.equal(d.status, 'DISPATCHED');
  assert.equal(d.ewayBillNo, '271012345678');
  assert.equal(await onHand(w, w.transit), 6);
  assert.equal(await onHand(w, w.warehouseId, w.batchOld), 0, 'FEFO takes the earlier-expiring batch first');
  assert.equal(await onHand(w, w.warehouseId, w.batchNew), 4);
  assert.equal((await run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id))).status, 'DISPATCHED', 'a repeat dispatch is a no-op');
  const rep = await run(w.ctx, (tx) => inTransitReport(tx, ALL, { toBranchId: w.branchB }));
  assert.equal(Number(rep[0]!.qty), 6);
  const inquiry = await run(w.ctx, (tx) => stockInquiry(tx, ALL, { branchId: w.branchB }));
  assert.equal(Number(inquiry.items[0]!.inTransit), 6, 'the stock inquiry shows what is on the way to the branch');
  const recv = await run(w.ctx, (tx) => receiveBranchTransfer(tx, ALL, t.id, { lines: [{ skuId: w.skuId, qty: '6' }] }));
  assert.equal(recv.status, 'RECEIVED');
  assert.equal(await onHand(w, w.transit), 0);
  assert.equal(await onHand(w, w.whB), 7);
  assert.equal((await run(w.ctx, (tx) => inTransitReport(tx, ALL))).length, 0);
  assert.equal(Number((await run(w.ctx, (tx) => stockInquiry(tx, ALL, { branchId: w.branchB }))).items[0]!.inTransit), 0);
  const j = await q(
    w,
    `SELECT a.code, jl.branch_id::text AS branch, sum(jl.debit)::text AS d, sum(jl.credit)::text AS c FROM finance.journal j JOIN finance.journal_line jl ON jl.journal_id = j.id
       JOIN finance.account a ON a.id = jl.account_id WHERE j.source_id = $1 GROUP BY a.code, jl.branch_id ORDER BY a.code, jl.branch_id`,
    [t.id],
  );
  const by = (code: string, branch: string) => j.find((x) => x.code === code && x.branch === branch)!;
  assert.equal(Number(by('1200', w.branchId).c), 610, 'the sender gives up 5 x 100 + 1 x 110');
  assert.equal(Number(by('1610', w.branchId).d), 610);
  assert.equal(Number(by('1200', w.branchB).d), 610);
  assert.equal(Number(by('2610', w.branchB).c), 610);
  assert.equal(
    (await run(w.ctx, (tx) => receiveBranchTransfer(tx, ALL, t.id, { lines: [{ skuId: w.skuId, qty: '6' }] }))).status,
    'RECEIVED',
    'a repeat receipt is a no-op',
  );
});

test('the approval matrix: a transfer from the configured value needs a different approver within their limit; a rejection needs a reason; a draft can be cancelled', async () => {
  const w = await world('ib2');
  await db.admin.query(`INSERT INTO org.franchise_setting (tenant_id, key, value) VALUES ($1, 'inventory.transfer_approval_value', '0')`, [w.tenantId]);
  const checker = as(w, uuidv7());
  const t = await draft(w, '2');
  const s = await run(w.ctx, (tx) => submitBranchTransfer(tx, ALL, t.id));
  assert.equal(s.status, 'PENDING_APPROVAL');
  assert.equal(s.needsApproval, true);
  await refused(
    run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id)),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => approveBranchTransfer(tx, APPROVER, t.id)),
    'SELF_APPROVAL_FORBIDDEN',
  );
  await refused(
    run(checker, (tx) => approveBranchTransfer(tx, { ...ALL, approverLimit: '10' }, t.id)),
    'APPROVAL_LIMIT_EXCEEDED',
  );
  await refused(
    run(checker, (tx) => rejectBranchTransfer(tx, ALL, t.id, 'x')),
    'VALIDATION_FAILED',
  );
  const ok = await run(checker, (tx) => approveBranchTransfer(tx, APPROVER, t.id));
  assert.equal(ok.status, 'APPROVED');
  assert.equal(ok.decidedBy, checker.actorId);
  assert.equal((await run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id))).status, 'DISPATCHED');
  await refused(
    run(w.ctx, (tx) => cancelBranchTransfer(tx, ALL, t.id)),
    'INVALID_TRANSITION',
  );
  const t2 = await draft(w, '1');
  await run(w.ctx, (tx) => submitBranchTransfer(tx, ALL, t2.id));
  const rej = await run(checker, (tx) => rejectBranchTransfer(tx, ALL, t2.id, 'not needed at branch B'));
  assert.equal(rej.status, 'REJECTED');
  const t3 = await draft(w, '1');
  assert.equal((await run(w.ctx, (tx) => cancelBranchTransfer(tx, ALL, t3.id))).status, 'CANCELLED');
  assert.ok((await run(w.ctx, (tx) => listBranchTransfers(tx, ALL, { status: 'CANCELLED' }))).length >= 1);
});

test('a short receipt keeps the shortfall in transit until it is returned to the sender or written off by someone else with a reason; receiving more than was sent is refused', async () => {
  const w = await world('ib3');
  const other = as(w, uuidv7());
  const t = await draft(w, '4');
  await run(w.ctx, (tx) => submitBranchTransfer(tx, ALL, t.id));
  await run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id));
  await refused(
    run(w.ctx, (tx) => receiveBranchTransfer(tx, ALL, t.id, { lines: [{ skuId: w.skuId, qty: '5' }] })),
    'RECEIVED_MORE_THAN_DISPATCHED',
  );
  await refused(
    run(w.ctx, (tx) => receiveBranchTransfer(tx, ALL, t.id, { lines: [{ skuId: uuidv7(), qty: '1' }] })),
    'VALIDATION_FAILED',
  );
  const r = await run(w.ctx, (tx) => receiveBranchTransfer(tx, ALL, t.id, { lines: [{ skuId: w.skuId, qty: '3' }] }));
  assert.equal(r.status, 'RECEIVED_SHORT');
  assert.equal(r.lines![0]!.shortQty, '1.000000');
  assert.equal(await onHand(w, w.transit), 1, 'the missing unit is still held in transit');
  assert.equal(await onHand(w, w.whB), 3);
  await refused(
    run(w.ctx, (tx) => resolveBranchShortage(tx, ALL, t.id, { resolution: 'WRITE_OFF', note: 'lost on the road' })),
    'SELF_APPROVAL_FORBIDDEN',
  );
  await refused(
    run(other, (tx) => resolveBranchShortage(tx, ALL, t.id, { resolution: 'WRITE_OFF' })),
    'VALIDATION_FAILED',
  );
  const w5 = await run(other, (tx) => resolveBranchShortage(tx, ALL, t.id, { resolution: 'WRITE_OFF', note: 'lost on the road' }));
  assert.equal(w5.status, 'CLOSED');
  assert.equal(await onHand(w, w.transit), 0);
  const loss = await q(
    w,
    `SELECT sum(jl.debit)::text AS d FROM finance.journal j JOIN finance.journal_line jl ON jl.journal_id = j.id JOIN finance.account a ON a.id = jl.account_id WHERE j.source_id = $1 AND a.code = '5020'`,
    [t.id],
  );
  assert.ok(Number(loss[0]!.d) > 0, 'the loss is booked');
  // the other way: bring the shortfall back to the source warehouse
  const t2 = await draft(w, '2');
  await run(w.ctx, (tx) => submitBranchTransfer(tx, ALL, t2.id));
  await run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t2.id));
  const before = await onHand(w, w.warehouseId);
  await run(w.ctx, (tx) => receiveBranchTransfer(tx, ALL, t2.id, { lines: [{ skuId: w.skuId, qty: '0' }] }));
  assert.equal((await run(w.ctx, (tx) => resolveBranchShortage(tx, ALL, t2.id, { resolution: 'RETURN' }))).status, 'CLOSED');
  assert.equal(await onHand(w, w.warehouseId), before + 2, 'returned to the sender');
  assert.equal(await onHand(w, w.transit), 0);
});

test('refusals: same branch, no in-transit warehouse, more than is available, branch scope, and another franchise sees nothing', async () => {
  const w = await world('ib4', { transit: false });
  const other = await world('ib5');
  await refused(
    run(w.ctx, (tx) => createBranchTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: w.warehouseId, lines: [{ skuId: w.skuId, qty: '1' }] })),
    'VALIDATION_FAILED',
  );
  await refused(draft(w, '99'), 'STOCK_INSUFFICIENT');
  const t = await draft(w, '1');
  await run(w.ctx, (tx) => submitBranchTransfer(tx, ALL, t.id));
  await refused(
    run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id)),
    'IN_TRANSIT_WAREHOUSE_REQUIRED',
  );
  // a user limited to branch B cannot dispatch from branch A
  await refused(
    run(w.ctx, (tx) => dispatchBranchTransfer(tx, { ...ALL, scope: [w.branchB] }, t.id)),
    'NOT_FOUND',
  );
  await refused(
    run(other.ctx, (tx) => getBranchTransfer(tx, ALL, t.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(other.ctx, (tx) => listBranchTransfers(tx, ALL, {}))).length, 0);
});
