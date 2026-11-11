import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { branchDashboard, toPdf } from '#reporting';
import type { ReportAccess } from '#reporting';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// M13 leftovers: the PDF export (UC-235) and the deliveries-pending tile (UC-224) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const access = (scope: string[]): ReportAccess => ({
  scope,
  perms: ['reports.sales', 'reports.financial', 'reports.receivables', 'inventory.view', 'inventory.value.view'],
  roles: ['franchise_admin'],
  userId: uuidv7(),
});

test('PDF export: a valid multi-page document with the heading on every page, an empty selection, Latin-1 only, and a row limit', () => {
  const cols = [
    { key: 'name', label: 'Product' },
    { key: 'qty', label: 'Qty' },
  ];
  const rows = Array.from({ length: 120 }, (_, i) => ({ name: `Item ${i + 1} (A\\B)`, qty: String(i + 1) }));
  const pdf = toPdf(cols, rows, 'Sales analysis');
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  const pages = Number(/\/Count (\d+)/.exec(text)![1]);
  assert.ok(pages >= 3, 'a hundred and twenty rows need several pages');
  assert.equal(text.split('(Product)').length - 1, pages, 'the heading repeats on every page');
  assert.match(text, new RegExp(`page ${pages} of ${pages}`));
  assert.match(text, /Item 120/);
  const hindi = toPdf(cols, [{ name: 'खाद', qty: '1' }], 'T').toString('latin1');
  assert.ok(!hindi.includes('खाद'), 'non-Latin text is shown as ? , never written raw');
  assert.match(toPdf(cols, [], 'Empty').toString('latin1'), /No rows for this selection/);
  assert.throws(() => toPdf([], rows, 'x'), RangeError);
  assert.throws(
    () =>
      toPdf(
        cols,
        Array.from({ length: 5001 }, () => ({ name: 'x', qty: '1' })),
        'x',
      ),
    RangeError,
  );
});

test('deliveries pending counts the challans still on the road at this branch only', async () => {
  const w = await seedWorld(db, { code: 'dl1' });
  const o = await seedWorld(db, { code: 'dl2' });
  const challan = (world: typeof w, status: string, n: string) =>
    db.admin.query(
      `INSERT INTO sales.delivery_challan (tenant_id, id, number, branch_id, source_type, source_id, status, created_by, delivered_at, received_by_name)
       VALUES ($1, $2, $3, $4, 'INVOICE', $5, $6, $7, ${status === 'DELIVERED' ? 'now()' : 'NULL'}, ${status === 'DELIVERED' ? "'Ramesh'" : 'NULL'})`,
      [world.tenantId, uuidv7(), n, world.branchId, uuidv7(), status, uuidv7()],
    );
  const tile = async (world: typeof w) =>
    (await withTenant(db.app, world.ctx, (tx) => branchDashboard(tx, access([world.branchId]), {}))).tiles.find((t) => t.id === 'deliveries_pending')!;
  assert.equal((await tile(w)).value, '0');
  await challan(w, 'DISPATCHED', 'CH-1');
  await challan(w, 'DISPATCHED', 'CH-2');
  await challan(w, 'DELIVERED', 'CH-3');
  await challan(w, 'CANCELLED', 'CH-4');
  await challan(o, 'DISPATCHED', 'CH-9');
  assert.equal((await tile(w)).value, '2', 'only dispatched ones, only this branch and franchise');
  assert.equal((await tile(o)).value, '1');
});
