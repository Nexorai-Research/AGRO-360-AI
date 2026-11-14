import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { ledger } from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 section 16: the stock ledger inquiry. Its running balance must be exactly what a plain cumulative sum over the whole scoped history gives, whichever page, filter or scope is asked for.
// The reference below is computed here in plain JavaScript from the raw rows, independently of the query under test.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ALL: StockAccess = { canSeeValue: true, scope: [] };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const num = (s: unknown): number => Number(s);
let n = 0;

interface Row {
  id: string;
  at: number;
  sku: string;
  wh: string;
  batch: string;
  type: string;
  qty: number;
  date: string;
}
/** 600 movements over two products, two warehouses and two batches, with repeated timestamps so ordering has to fall back to the id. */
async function seed(code: string): Promise<{ w: World; rows: Row[]; sku2: string; wh2: string }> {
  const w = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  const sku2 = uuidv7();
  const wh2 = uuidv7();
  await db.admin.query(
    `INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, batch_tracked, expiry_tracked) SELECT tenant_id, $2, 'LEDGER-2', 'Second', base_uom_id, false, false FROM catalogue.sku WHERE tenant_id = $1 AND id = $3`,
    [w.tenantId, sku2, w.skuId],
  );
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'W2', 'W2', 'GODOWN')`, [
    w.tenantId,
    wh2,
    w.branchId,
  ]);
  const types = ['GRN_RECEIPT', 'SALE_ISSUE', 'ADJUST_PLUS', 'ADJUST_MINUS'];
  const ZERO = '00000000-0000-0000-0000-000000000000';
  const rows: Row[] = [];
  let seedN = 7;
  const rnd = () => (seedN = (seedN * 1103515245 + 12345) % 2147483648) / 2147483648;
  const t0 = Date.parse('2026-03-01T08:00:00Z');
  for (let i = 0; i < 600; i++) {
    const sku = rnd() < 0.7 ? w.skuId : sku2;
    const wh = rnd() < 0.6 ? w.warehouseId : wh2;
    const batch = sku === w.skuId ? (rnd() < 0.5 ? w.batchOld : w.batchNew) : ZERO;
    const type = types[Math.floor(rnd() * types.length)]!;
    const qty = (type === 'SALE_ISSUE' || type === 'ADJUST_MINUS' ? -1 : 1) * (1 + Math.floor(rnd() * 9));
    const at = t0 + Math.floor(i / 3) * 60_000; // three rows share each minute
    rows.push({ id: uuidv7(), at, sku, wh, batch, type, qty, date: new Date(at).toISOString().slice(0, 10) });
  }
  for (const r of rows)
    await db.admin.query(
      `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, source_line_id, posted_at, business_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 10, 'p09.ledger', $8, $9, to_timestamp($10 / 1000.0), $11::date)`,
      [w.tenantId, r.id, r.wh, r.sku, r.batch, r.type, r.qty, uuidv7(), uuidv7(), r.at, r.date],
    );
  return { w, rows, sku2, wh2 };
}

/** What the inquiry must return: rows newest first, each with the cumulative sum of its product's scoped history up to and including it. */
function expected(rows: Row[], scope: (r: Row) => boolean, filter: (r: Row) => boolean) {
  const scoped = rows.filter(scope).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  const run = new Map<string, number>();
  const withRun = scoped.map((r) => {
    run.set(r.sku, (run.get(r.sku) ?? 0) + r.qty);
    return { ...r, running: run.get(r.sku)! };
  });
  return withRun.filter(filter).reverse();
}

test('the running balance equals a plain cumulative sum for every page, filter and scope; the total counts the filtered rows', async () => {
  const { w, rows, wh2 } = await seed(`p9l${++n}`);
  const cases: { name: string; f: Parameters<typeof ledger>[2]; scope: (r: Row) => boolean; filter: (r: Row) => boolean }[] = [
    { name: 'one product, first page', f: { skuId: w.skuId, limit: 50, offset: 0 }, scope: (r) => r.sku === w.skuId, filter: () => true },
    { name: 'one product, a deep page', f: { skuId: w.skuId, limit: 40, offset: 300 }, scope: (r) => r.sku === w.skuId, filter: () => true },
    { name: 'one product, past the end', f: { skuId: w.skuId, limit: 40, offset: 5000 }, scope: (r) => r.sku === w.skuId, filter: () => true },
    {
      name: 'one product in one warehouse',
      f: { skuId: w.skuId, warehouseId: wh2, limit: 25, offset: 10 },
      scope: (r) => r.sku === w.skuId && r.wh === wh2,
      filter: () => true,
    },
    {
      name: 'one batch',
      f: { skuId: w.skuId, batchId: w.batchOld, limit: 30, offset: 0 },
      scope: (r) => r.sku === w.skuId && r.batch === w.batchOld,
      filter: () => true,
    },
    {
      name: 'movement type filter (balance still counts every type)',
      f: { skuId: w.skuId, type: 'SALE_ISSUE', limit: 20, offset: 5 },
      scope: (r) => r.sku === w.skuId,
      filter: (r) => r.type === 'SALE_ISSUE',
    },
    {
      name: 'date window',
      f: { skuId: w.skuId, from: '2026-03-01', to: '2026-03-01', limit: 100, offset: 0 },
      scope: (r) => r.sku === w.skuId,
      filter: (r) => r.date >= '2026-03-01' && r.date <= '2026-03-01',
    },
    {
      name: 'type and date together',
      f: { skuId: w.skuId, type: 'GRN_RECEIPT', from: '2026-03-01', limit: 15, offset: 20 },
      scope: (r) => r.sku === w.skuId,
      filter: (r) => r.type === 'GRN_RECEIPT' && r.date >= '2026-03-01',
    },
    { name: 'all products at once (running balance is per product)', f: { limit: 60, offset: 30 }, scope: () => true, filter: () => true },
  ];
  for (const c of cases) {
    const want = expected(rows, c.scope, c.filter);
    const got = await run(w, (tx) => ledger(tx, ALL, c.f));
    const limit = c.f.limit ?? 50;
    const offset = c.f.offset ?? 0;
    const page = want.slice(offset, offset + limit);
    assert.equal(got.total, want.length, `${c.name}: total`);
    assert.deepEqual(
      got.items.map((x) => [x.id, num(x.qty), num(x.runningBalance)]),
      page.map((x) => [x.id, x.qty, x.running]),
      `${c.name}: rows, order and running balance`,
    );
  }
});

test('the newest row of a product shows the sum of its whole history, and a product with a single movement shows that movement', async () => {
  const { w, rows } = await seed(`p9l${++n}`);
  const sum = rows.filter((r) => r.sku === w.skuId).reduce((a, r) => a + r.qty, 0);
  const first = await run(w, (tx) => ledger(tx, ALL, { skuId: w.skuId, limit: 1 }));
  assert.equal(num(first.items[0]!.runningBalance), sum);
  const lone = uuidv7();
  await db.admin.query(
    `INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, batch_tracked, expiry_tracked) SELECT tenant_id, $2, 'LEDGER-3', 'Third', base_uom_id, false, false FROM catalogue.sku WHERE tenant_id = $1 AND id = $3`,
    [w.tenantId, lone, w.skuId],
  );
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, source_line_id, posted_at, business_date)
     VALUES ($1, $2, $3, $4, '00000000-0000-0000-0000-000000000000', 'ADJUST_PLUS', 7, 1, 'p09.ledger', $5, $6, now(), current_date)`,
    [w.tenantId, uuidv7(), w.warehouseId, lone, uuidv7(), uuidv7()],
  );
  const one = await run(w, (tx) => ledger(tx, ALL, { skuId: lone }));
  assert.deepEqual(
    one.items.map((x) => [num(x.qty), num(x.runningBalance)]),
    [[7, 7]],
  );
});
