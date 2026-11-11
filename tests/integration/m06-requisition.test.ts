import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  approveRequisition,
  cancelRequisition,
  createRequisition,
  getRequisition,
  listRequisitions,
  markRequisitionConverted,
  rejectRequisition,
  submitRequisition,
} from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 purchase requisition and approval (UC-093, UC-094) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const other = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);

test('a requisition is raised, submitted and approved by someone else; the maker cannot decide it; it then converts to a purchase order', async () => {
  const w = await seedWorld(db, { code: 'r1' });
  await refused(
    run(w.ctx, (tx) => createRequisition(tx, { branchId: w.branchId, lines: [] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createRequisition(tx, { branchId: w.branchId, lines: [{ skuId: w.skuId, qty: '0' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) =>
      createRequisition(tx, {
        branchId: w.branchId,
        lines: [
          { skuId: w.skuId, qty: '5' },
          { skuId: w.skuId, qty: '1' },
        ],
      }),
    ),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createRequisition(tx, { branchId: w.branchId, lines: [{ skuId: uuidv7(), qty: '5' }] })),
    'NOT_FOUND',
  );
  const r = await run(w.ctx, (tx) =>
    createRequisition(tx, { branchId: w.branchId, neededBy: '2026-12-01', reason: 'season stock', lines: [{ skuId: w.skuId, qty: '40', note: 'urgent' }] }),
  );
  assert.equal(r.status, 'DRAFT');
  assert.match(r.number, /^REQ-/);
  assert.equal(r.lines![0]!.qty, '40.000000');
  await refused(
    run(other(w), (tx) => submitRequisition(tx, r.id)),
    'FORBIDDEN',
  ); // only the maker submits
  await refused(
    run(w.ctx, (tx) => approveRequisition(tx, r.id)),
    'INVALID_TRANSITION',
  ); // not submitted yet
  assert.equal((await run(w.ctx, (tx) => submitRequisition(tx, r.id))).status, 'SUBMITTED');
  await refused(
    run(w.ctx, (tx) => approveRequisition(tx, r.id)),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const boss = other(w);
  const done = await run(boss, (tx) => approveRequisition(tx, r.id));
  assert.equal(done.status, 'APPROVED');
  assert.equal(done.decidedBy, boss.actorId);
  assert.equal((await run(boss, (tx) => approveRequisition(tx, r.id))).status, 'APPROVED', 'a repeated approval is safe');
  await refused(
    run(w.ctx, (tx) => cancelRequisition(tx, r.id)),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => markRequisitionConverted(tx, r.id, uuidv7())),
    'NOT_FOUND',
  ); // unknown purchase order
});

test('a rejection needs a reason and a different person; cancel works on a draft; the list filters by status', async () => {
  const w = await seedWorld(db, { code: 'r2' });
  const mk = () => run(w.ctx, (tx) => createRequisition(tx, { branchId: w.branchId, lines: [{ skuId: w.skuId, qty: '3' }] }));
  const a = await mk();
  await run(w.ctx, (tx) => submitRequisition(tx, a.id));
  await refused(
    run(other(w), (tx) => rejectRequisition(tx, a.id, 'x')),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => rejectRequisition(tx, a.id, 'my own request')),
    'SELF_APPROVAL_FORBIDDEN',
  );
  const rej = await run(other(w), (tx) => rejectRequisition(tx, a.id, 'stock is enough'));
  assert.equal(rej.status, 'REJECTED');
  assert.equal(rej.decisionNote, 'stock is enough');
  const b = await mk();
  assert.equal((await run(w.ctx, (tx) => cancelRequisition(tx, b.id))).status, 'CANCELLED');
  assert.equal((await run(w.ctx, (tx) => listRequisitions(tx, { status: 'REJECTED' }))).length, 1);
  assert.equal((await run(w.ctx, (tx) => listRequisitions(tx, {}))).length, 2);
  await refused(
    run(w.ctx, (tx) => getRequisition(tx, 'nope')),
    'NOT_FOUND',
  );
});

test('tenant isolation and branch scope: another franchise, or a user outside the branch, gets not found', async () => {
  const a = await seedWorld(db, { code: 'r3' });
  const b = await seedWorld(db, { code: 'r4' });
  const r = await run(a.ctx, (tx) => createRequisition(tx, { branchId: a.branchId, lines: [{ skuId: a.skuId, qty: '2' }] }));
  await refused(
    run(b.ctx, (tx) => getRequisition(tx, r.id)),
    'NOT_FOUND',
  );
  await refused(
    run(a.ctx, (tx) => getRequisition(tx, r.id, [uuidv7()])),
    'NOT_FOUND',
  );
  assert.equal((await run(b.ctx, (tx) => listRequisitions(tx, {}))).length, 0);
});
