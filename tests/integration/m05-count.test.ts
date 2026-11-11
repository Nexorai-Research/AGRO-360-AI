import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { issueForSale, approveCount, cancelCount, getCount, listCounts, receiveStock, recordCounts, rejectCount, startCount, submitCount } from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M05 physical count (UC-073), variance approval and posting (UC-074), freeze (UC-088) on real PostgreSQL.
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
const other = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const q = (w: World, sql: string, v: unknown[] = []) => run(w.ctx, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const onHand = async (w: World, batch: string) =>
  Number((await q(w, `SELECT on_hand::text AS n FROM inventory.stock_balance WHERE batch_id = $1`, [batch]))[0]!.n);
async function series(w: World, docType: string): Promise<void> {
  await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4, '2026-27', $5)`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
    docType,
    `${docType.slice(0, 3)}/`,
  ]);
}

test('a count freezes the warehouse; a shortage and a surplus post through approval by someone else, with the journal', async () => {
  const w = await seedWorld(db, { code: 'c1' });
  await series(w, 'ADJUSTMENT');
  const count = await run(w.ctx, (tx) => startCount(tx, ALL, { warehouseId: w.warehouseId }));
  assert.equal(count.status, 'COUNTING');
  assert.equal(count.lines!.length, 2);
  await refused(
    run(w.ctx, (tx) => startCount(tx, ALL, { warehouseId: w.warehouseId })),
    'COUNT_ALREADY_OPEN',
  );
  // UC-088: nothing moves in a frozen warehouse
  await refused(
    run(w.ctx, (tx) =>
      receiveStock(tx, { warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchOld, qty: '1', unitCost: '100', movementType: 'GRN_RECEIPT' }),
    ),
    'STOCK_FROZEN',
  );
  await refused(
    run(w.ctx, (tx) =>
      issueForSale(tx, {
        lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '1' }],
        sourceType: 'test',
        sourceId: uuidv7(),
        asOf: '2026-06-15',
      } as never),
    ),
    'STOCK_FROZEN',
  ); // a sale is refused too
  await refused(
    run(w.ctx, (tx) => submitCount(tx, ALL, count.id)),
    'COUNT_INCOMPLETE',
  );
  // old batch: 5 counted as 3 (shortage 2); new batch: 5 counted as 6 (surplus 1)
  await run(w.ctx, (tx) =>
    recordCounts(tx, ALL, count.id, {
      lines: [
        { skuId: w.skuId, batchId: w.batchOld, countedQty: '3' },
        { skuId: w.skuId, batchId: w.batchNew, countedQty: '6' },
      ],
    }),
  );
  const submitted = await run(w.ctx, (tx) => submitCount(tx, ALL, count.id));
  assert.equal(submitted.status, 'SUBMITTED');
  assert.deepEqual(submitted.lines!.map((l) => l.varianceQty).sort(), ['-2.000000', '1.000000']);
  assert.equal(await onHand(w, w.batchOld), 5, 'nothing is posted before approval');
  await refused(
    run(w.ctx, (tx) => approveCount(tx, APPROVER, count.id)),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const approver = other(w);
  const done = await run(approver, (tx) => approveCount(tx, APPROVER, count.id));
  assert.equal(done.status, 'APPROVED');
  assert.equal(done.decidedBy, approver.actorId);
  assert.ok(done.adjustmentId);
  assert.equal(await onHand(w, w.batchOld), 3);
  assert.equal(await onHand(w, w.batchNew), 6);
  const j = await q(
    w,
    `SELECT sum(l.debit)::text AS d, sum(l.credit)::text AS c FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id WHERE j.source_id = $1`,
    [done.adjustmentId],
  );
  assert.equal(j[0]!.d, j[0]!.c, 'the journal balances');
  // an approved count is replayed safely and the warehouse is free again
  assert.equal((await run(approver, (tx) => approveCount(tx, APPROVER, count.id))).status, 'APPROVED');
  const next = await run(w.ctx, (tx) => startCount(tx, ALL, { warehouseId: w.warehouseId }));
  assert.equal(next.status, 'COUNTING');
});

test('a rejected or cancelled count changes no stock and frees the warehouse; a count with no variance posts nothing', async () => {
  const w = await seedWorld(db, { code: 'c2' });
  await series(w, 'ADJUSTMENT');
  const lines = (a: string, b: string) => ({
    lines: [
      { skuId: w.skuId, batchId: w.batchOld, countedQty: a },
      { skuId: w.skuId, batchId: w.batchNew, countedQty: b },
    ],
  });
  const c1 = await run(w.ctx, (tx) => startCount(tx, ALL, { warehouseId: w.warehouseId }));
  await run(w.ctx, (tx) => recordCounts(tx, ALL, c1.id, lines('1', '5')));
  await run(w.ctx, (tx) => submitCount(tx, ALL, c1.id));
  const approver = other(w);
  await refused(
    run(approver, (tx) => rejectCount(tx, ALL, c1.id, 'x')),
    'VALIDATION_FAILED',
  );
  const rej = await run(approver, (tx) => rejectCount(tx, ALL, c1.id, 'recount the old batch'));
  assert.equal(rej.status, 'REJECTED');
  assert.equal(await onHand(w, w.batchOld), 5);
  const c2 = await run(w.ctx, (tx) => startCount(tx, ALL, { warehouseId: w.warehouseId }));
  assert.equal((await run(w.ctx, (tx) => cancelCount(tx, ALL, c2.id))).status, 'CANCELLED');
  const c3 = await run(w.ctx, (tx) => startCount(tx, ALL, { warehouseId: w.warehouseId, freeze: false }));
  await run(w.ctx, (tx) => recordCounts(tx, ALL, c3.id, lines('5', '5')));
  await run(w.ctx, (tx) => submitCount(tx, ALL, c3.id));
  const same = await run(approver, (tx) => approveCount(tx, APPROVER, c3.id));
  assert.equal(same.status, 'APPROVED');
  assert.equal(same.adjustmentId, null, 'no variance, no adjustment');
  assert.equal((await run(w.ctx, (tx) => listCounts(tx, ALL, { status: 'APPROVED' }))).length, 1);
  await refused(
    run(w.ctx, (tx) => recordCounts(tx, ALL, c3.id, lines('1', '1'))),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => getCount(tx, ALL, 'not-an-id')),
    'NOT_FOUND',
  );
});

test('tenant isolation: another franchise cannot see or approve this count', async () => {
  const a = await seedWorld(db, { code: 'c3' });
  const b = await seedWorld(db, { code: 'c4' });
  const c = await run(a.ctx, (tx) => startCount(tx, ALL, { warehouseId: a.warehouseId }));
  await refused(
    run(b.ctx, (tx) => getCount(tx, ALL, c.id)),
    'NOT_FOUND',
  );
  await refused(
    run(other(b), (tx) => approveCount(tx, APPROVER, c.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(b.ctx, (tx) => listCounts(tx, ALL, {}))).length, 0);
});
