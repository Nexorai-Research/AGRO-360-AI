import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { branchDashboard } from '#reporting';
import type { ReportAccess } from '#reporting';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M13 UC-224: "approvals waiting" on the branch manager's dashboard is counted for the branch of the record the approval is about, not franchise-wide.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const access = (scope: string[]): ReportAccess => ({
  scope,
  perms: ['reports.sales', 'reports.financial', 'reports.receivables'],
  roles: ['franchise_admin'],
  userId: uuidv7(),
});
const dash = (w: World) => withTenant(db.app, w.ctx, (tx) => branchDashboard(tx, access([w.branchId]), {}));
const tile = (d: Awaited<ReturnType<typeof dash>>) => d.tiles.find((t) => t.id === 'pending_approvals')!.value;

async function count(w: World, n: string, status: string): Promise<string> {
  const id = uuidv7();
  await db.admin.query(
    `INSERT INTO inventory.stock_count (tenant_id, id, number, branch_id, warehouse_id, status, created_by, decision_note, decided_by, decided_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, NULL, NULL)`,
    [w.tenantId, id, n, w.branchId, w.warehouseId, status, uuidv7()],
  );
  return id;
}
const approval = (w: World, referenceType: string, referenceId: string, status = 'PENDING') =>
  db.admin.query(
    `INSERT INTO identity.approval_request (tenant_id, id, kind, reference_type, reference_id, payload_hash, requested_value, limit_value, reason, requester_id, status, decided_by, decided_at)
     VALUES ($1, $2, 'stock.count', $3, $4, repeat('a', 64), 100, 50, 'over my limit', $5, $6, ${status === 'PENDING' ? 'NULL, NULL' : '$7, now()'})`,
    status === 'PENDING'
      ? [w.tenantId, uuidv7(), referenceType, referenceId, uuidv7(), status]
      : [w.tenantId, uuidv7(), referenceType, referenceId, uuidv7(), status, uuidv7()],
  );

test('approvals waiting counts only pending requests about records of this branch; other records are named as not counted, never guessed', async () => {
  const w = await seedWorld(db, { code: 'ap1' });
  const o = await seedWorld(db, { code: 'ap2' });
  assert.equal(tile(await dash(w)), '0');
  assert.deepEqual((await dash(w)).notes, []);
  const c1 = await count(w, 'CNT-1', 'CANCELLED');
  const c2 = await count(w, 'CNT-2', 'COUNTING');
  await approval(w, 'inventory.stock_count', c1);
  await approval(w, 'inventory.stock_count', c2);
  await approval(w, 'inventory.stock_count', c2, 'APPROVED'); // decided ones are not waiting
  await approval(w, 'inventory.stock_count', uuidv7()); // the record does not exist at this branch
  assert.equal(tile(await dash(w)), '2');
  await approval(o, 'inventory.stock_count', await count(o, 'CNT-9', 'COUNTING'));
  assert.equal(tile(await dash(w)), '2', 'another franchise adds nothing');
  assert.equal(tile(await dash(o)), '1');
  await approval(w, 'something.else', uuidv7());
  const d = await dash(w);
  assert.equal(tile(d), '2', 'a record of an unknown kind is not attributed to the branch');
  assert.equal(d.notes.length, 1);
  assert.match(d.notes[0]!, /1 pending approval/);
});
