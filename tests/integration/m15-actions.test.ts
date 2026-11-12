import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { createPriceList, draftPriceChange, getPriceList, listPriceLists, priceFor, publishPriceList, setPriceItems } from '#catalogue';
import { draftBranchTransfer, listBranchTransfers } from '#inventory';
import { supplierOptions } from '#procurement';
import {
  ACTION_DISCOUNT,
  ACTION_PRICE,
  ACTION_TRANSFER,
  KIND_DISCOUNT,
  KIND_PRICE,
  KIND_TRANSFER,
  approveRecommendation,
  chooseSupplier,
  cosigners,
  executeRecommendation,
  getActionSetting,
  getPolicy,
  getRecommendation,
  listDesignatedApprovers,
  listPolicies,
  priceHistory,
  rejectRecommendation,
  savePolicy,
  setDesignatedApprovers,
  storeRecommendation,
  updateActionSetting,
  updateSetting,
  getSetting,
} from '#ai';
import type { DraftPorts, PriceRevisionPayload, TransferPayload, DiscountPayload } from '#ai';
import { planReorderBasket, proposeBasket, runReorderProposals } from '../../apps/api/src/ai-reorder-plan.ts';
import { runAiPass } from '../../apps/api/src/ai-jobs.ts';
import { systemWho } from '../../apps/api/src/ai-scan.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 package A on a real PostgreSQL: the drafts the AI may create (a price-list DRAFT in M04, a transfer DRAFT in M05, a requisition DRAFT in M06), the approval of each (bound to the exact
// payload, single use, one or two people, the designated approver of the tier), the reorder basket (shelf life, supplier, budget) and the daily proposals. Nothing is ever published, dispatched or ordered.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const SECRET = 'a'.repeat(40);
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World, actorId: string | null): RequestContext => ({ ...w.ctx, actorId });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const count = async (sql: string, v: unknown[]): Promise<number> => Number((await a(sql, v)).rows[0].n);
const OWNER = ['ai.recommendation.decide', 'ai.governance.manage'];
const MANAGER = ['ai.recommendation.decide'];

let supN = 0;
const supCode = (): string => `SUP-${String(++supN).padStart(5, '0')}`;
interface Net extends World {
  branchB: string;
  whB: string;
  sku2: string;
}
async function world(code: string): Promise<Net> {
  const w = (await seedWorld(db, { code })) as Net;
  w.branchB = uuidv7();
  w.whB = uuidv7();
  w.sku2 = uuidv7();
  await a(`INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', 300, 250)`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  await a(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second branch')`, [w.tenantId, w.branchB]);
  await a(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'WHB', 'Branch B godown')`, [w.tenantId, w.whB, w.branchB]);
  await a(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'TRANSFER', '2026-27', 'TRF/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);
  await a(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) VALUES ($1, $2, 'FERT-2', 'Second product', $3)`, [w.tenantId, w.sku2, w.uomId]);
  return w;
}
const pricePayload = (w: World, over: Partial<PriceRevisionPayload> = {}): PriceRevisionPayload => ({
  skuId: w.skuId,
  branchId: w.branchId,
  customerCategoryId: null,
  priceListId: null,
  currentPrice: '250.00',
  newPrice: '262.00',
  mrp: '300.00',
  floorPrice: '105.00',
  changePct: 4.8,
  reason: 'strong demand',
  ...over,
});
const transferPayload = (w: Net, qty = '4', over: Partial<TransferPayload> = {}): TransferPayload => ({
  skuId: w.skuId,
  fromBranchId: w.branchId,
  toBranchId: w.branchB,
  quantity: qty,
  costPerUnit: '2',
  estCost: String(Number(qty) * 2),
  reason: 'Second branch is short',
  ...over,
});
const store = (w: World, kind: string, payload: object, branchId = w.branchId, ctx = w.ctx) =>
  run(ctx, (tx) =>
    storeRecommendation(tx, { kind, branchId, subjectRef: uuidv7(), payload: payload as Record<string, unknown>, evidence: [], tool: 'ai.test' }),
  );
/** A user of the franchise holding the given permission through a role; `sub` is the identity-provider subject the request carries. */
async function user(w: World, name: string, perms: string[], sub: string | null = null): Promise<string> {
  const id = uuidv7();
  const role = uuidv7();
  await a(`INSERT INTO identity.user_account (tenant_id, id, keycloak_sub, username, full_name, mobile, status) VALUES ($1, $2, $3, $4, $4, $5, 'ACTIVE')`, [
    w.tenantId,
    id,
    sub,
    name,
    String(9000000000 + Math.floor(Math.random() * 99999999)),
  ]);
  await a(`INSERT INTO identity.role (tenant_id, id, name) VALUES ($1, $2, $3)`, [w.tenantId, role, `role-${name}`]);
  await a(`INSERT INTO identity.user_role (tenant_id, user_id, role_id) VALUES ($1, $2, $3)`, [w.tenantId, id, role]);
  for (const p of perms) await a(`INSERT INTO identity.role_permission (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`, [w.tenantId, role, p]);
  return id;
}

test('migration: a recommendation can be of four kinds and a policy set for four actions, nothing else', async () => {
  const w = await world('ac0');
  const rec = (kind: string) =>
    a(
      `INSERT INTO ai.recommendation (tenant_id, id, kind, tier, subject_ref, payload, payload_hash, model_version, policy_version, expires_at) VALUES ($1, $2, $3, 'T2', 'x', '{}', $4, 'm', 'p', now() + interval '1 day')`,
      [w.tenantId, uuidv7(), kind, 'a'.repeat(64)],
    );
  for (const k of ['inventory.reorder', 'pricing.revision', 'expiry.discount', 'inventory.transfer']) await rec(k);
  await assert.rejects(rec('payments.release'), /recommendation_kind_check/);
  const pol = (action: string) => a(`INSERT INTO ai.approval_policy (tenant_id, action) VALUES ($1, $2)`, [w.tenantId, action]);
  for (const x of ['procurement.requisition.draft', ACTION_PRICE, ACTION_DISCOUNT, ACTION_TRANSFER]) await pol(x);
  await assert.rejects(pol('finance.payment.release'), /approval_policy_action_check/);
});

test('a price DRAFT in the catalogue: a new list with one line for a customer category, never published, the price in force unchanged, the same key gives the same draft', async () => {
  const w = await world('ac1');
  const cat = uuidv7();
  await a(`INSERT INTO customer.category (tenant_id, id, name, name_key) VALUES ($1, $2, 'Dealers', 'dealers')`, [w.tenantId, cat]);
  const d = await run(w.ctx, (tx) =>
    draftPriceChange(tx, {
      skuId: w.skuId,
      price: '262.00',
      categoryId: cat,
      sourceListId: null,
      kind: 'RETAIL',
      name: 'AI price proposal',
      note: 'strong demand',
      key: 'nonce-aaaa-0001',
    }),
  );
  assert.deepEqual([d.created, d.how, d.status, d.revision], [true, 'NEW_LIST', 'DRAFT', 1]);
  assert.equal(d.code, 'AI-ONCEAAAA0001');
  const full = await run(w.ctx, (tx) => getPriceList(tx, d.id));
  assert.deepEqual(
    [full.status, full.effectiveFrom, full.publishedAt, full.items.map((i) => [i.skuId, i.price]), full.assignments],
    ['DRAFT', null, null, [[w.skuId, '262.0000']], [{ scope: 'CUSTOMER_CATEGORY', refId: cat }]],
  );
  assert.match(full.notes!, /\[AI:nonce-aaaa-0001\]/);
  assert.equal(
    (await run(w.ctx, (tx) => priceFor(tx, { skuId: w.skuId, branchId: w.branchId, customerCategoryId: cat }))).price,
    '250.0000',
    'a draft changes no sale',
  );
  const again = await run(w.ctx, (tx) =>
    draftPriceChange(tx, {
      skuId: w.skuId,
      price: '262.00',
      categoryId: cat,
      sourceListId: null,
      kind: 'RETAIL',
      name: 'AI price proposal',
      note: 'strong demand',
      key: 'nonce-aaaa-0001',
    }),
  );
  assert.deepEqual([again.created, again.id], [false, d.id]);
  assert.equal(await count(`SELECT count(*)::int AS n FROM catalogue.price_list WHERE tenant_id = $1`, [w.tenantId]), 1);
  assert.equal(await count(`SELECT count(*)::int AS n FROM catalogue.price_list WHERE tenant_id = $1 AND status <> 'DRAFT'`, [w.tenantId]), 0);
  // the catalogue's own rules still apply: above the MRP of an MRP-controlled product is refused and leaves nothing behind
  await a(`UPDATE catalogue.sku SET mrp_controlled = true WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  await refused(
    run(w.ctx, (tx) =>
      draftPriceChange(tx, {
        skuId: w.skuId,
        price: '320.00',
        categoryId: null,
        sourceListId: null,
        kind: 'SPECIAL',
        name: 'too high',
        note: 'x',
        key: 'nonce-zzzzzz999999',
      }),
    ),
    'PRICE_ABOVE_MRP',
  );
  assert.equal(await count(`SELECT count(*)::int AS n FROM catalogue.price_list WHERE tenant_id = $1`, [w.tenantId]), 1);
  // another franchise sees nothing
  const other = await world('ac1b');
  assert.equal((await run(other.ctx, (tx) => listPriceLists(tx))).length, 0);
});

test('a price DRAFT as a revision of the list the price comes from: lines kept, the published revision untouched, one draft at a time, and not from a list that has a newer revision', async () => {
  const w = await world('ac2');
  const today = (await a(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  const l = await run(w.ctx, (tx) => createPriceList(tx, { code: 'DEALER', name: 'Dealer prices', kind: 'DEALER' }));
  await run(w.ctx, (tx) =>
    setPriceItems(
      tx,
      l.id,
      {
        items: [
          { skuId: w.skuId, price: '240' },
          { skuId: w.sku2, price: '90' },
        ],
      },
      l.version,
    ),
  );
  const cur = await run(w.ctx, (tx) => getPriceList(tx, l.id));
  const pub = await run(w.ctx, (tx) => publishPriceList(tx, l.id, { effectiveFrom: today }, cur.version));
  assert.equal(pub.status, 'PUBLISHED');
  const d = await run(w.ctx, (tx) =>
    draftPriceChange(tx, {
      skuId: w.skuId,
      price: '255.00',
      categoryId: null,
      sourceListId: l.id,
      kind: 'RETAIL',
      name: 'ignored',
      note: 'rise',
      key: 'k-rev-1',
    }),
  );
  assert.deepEqual([d.created, d.how, d.status, d.revision, d.code], [true, 'REVISION', 'DRAFT', 2, 'DEALER']);
  const rev = await run(w.ctx, (tx) => getPriceList(tx, d.id));
  assert.deepEqual(
    rev.items.map((i) => [i.skuId === w.skuId ? 'sku1' : 'sku2', i.price]),
    [
      ['sku1', '255.0000'],
      ['sku2', '90.0000'],
    ],
  );
  const old = await run(w.ctx, (tx) => getPriceList(tx, l.id));
  assert.deepEqual([old.status, old.items.find((i) => i.skuId === w.skuId)!.price], ['PUBLISHED', '240.0000'], 'the published revision never changes');
  assert.equal(
    (
      await run(w.ctx, (tx) =>
        draftPriceChange(tx, {
          skuId: w.skuId,
          price: '255.00',
          categoryId: null,
          sourceListId: l.id,
          kind: 'RETAIL',
          name: 'x',
          note: 'rise',
          key: 'k-rev-1',
        }),
      )
    ).created,
    false,
  );
  await refused(
    run(w.ctx, (tx) =>
      draftPriceChange(tx, { skuId: w.skuId, price: '256.00', categoryId: null, sourceListId: l.id, kind: 'RETAIL', name: 'x', note: 'rise', key: 'k-rev-2' }),
    ),
    'INVALID_STATE',
  );
  // a person publishes revision 2 (the AI never does); a proposal built on revision 1 is now stale
  const r2 = await run(w.ctx, (tx) => getPriceList(tx, d.id));
  const tomorrow = (await a(`SELECT to_char(${TODAY} + 1, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  await run(as(w, uuidv7()), (tx) => publishPriceList(tx, d.id, { effectiveFrom: tomorrow }, r2.version));
  await refused(
    run(w.ctx, (tx) =>
      draftPriceChange(tx, { skuId: w.skuId, price: '257.00', categoryId: null, sourceListId: l.id, kind: 'RETAIL', name: 'x', note: 'rise', key: 'k-rev-3' }),
    ),
    'PRICE_LIST_STALE',
  );
});

test('a transfer DRAFT in inventory: status DRAFT, no stock moves, the same key gives the same draft, more than the free stock is refused, another franchise sees nothing', async () => {
  const w = await world('ac3');
  const access = { canSeeValue: false, scope: [] as string[] };
  const before = await count(`SELECT count(*)::int AS n FROM inventory.stock_movement WHERE tenant_id = $1`, [w.tenantId]);
  const sum = async () => Number((await a(`SELECT sum(on_hand)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1`, [w.tenantId])).rows[0].n);
  const stock = await sum();
  const d = await run(w.ctx, (tx) =>
    draftBranchTransfer(tx, access, { skuId: w.skuId, fromBranchId: w.branchId, toBranchId: w.branchB, quantity: '4', note: 'AI test', key: 'n-1' }),
  );
  assert.deepEqual([d.created, d.status], [true, 'DRAFT']);
  assert.equal(await count(`SELECT count(*)::int AS n FROM inventory.stock_movement WHERE tenant_id = $1`, [w.tenantId]), before, 'no movement');
  assert.equal(await sum(), stock, 'no stock left the shelf');
  const row = (await a(`SELECT status, from_branch_id::text, to_branch_id::text, dispatched_at FROM inventory.branch_transfer WHERE id = $1`, [d.id])).rows[0];
  assert.deepEqual([row.status, row.from_branch_id, row.to_branch_id, row.dispatched_at], ['DRAFT', w.branchId, w.branchB, null]);
  const again = await run(w.ctx, (tx) =>
    draftBranchTransfer(tx, access, { skuId: w.skuId, fromBranchId: w.branchId, toBranchId: w.branchB, quantity: '4', note: 'AI test', key: 'n-1' }),
  );
  assert.deepEqual([again.created, again.id], [false, d.id]);
  await refused(
    run(w.ctx, (tx) =>
      draftBranchTransfer(tx, access, { skuId: w.skuId, fromBranchId: w.branchId, toBranchId: w.branchB, quantity: '500', note: 'too much', key: 'n-2' }),
    ),
    'STOCK_INSUFFICIENT',
  );
  await refused(
    run(w.ctx, (tx) =>
      draftBranchTransfer(
        tx,
        { canSeeValue: false, scope: [w.branchB] },
        { skuId: w.skuId, fromBranchId: w.branchId, toBranchId: w.branchB, quantity: '1', note: 'outside scope', key: 'n-3' },
      ),
    ),
    'FORBIDDEN',
  );
  const other = await world('ac3b');
  assert.equal((await run(other.ctx, (tx) => listBranchTransfers(tx, access, {}))).length, 0);
});

test('supplier options come from placed orders only: last and average rate, the lead time really observed, active suppliers, branch scope', async () => {
  const w = await world('ac4');
  const sup = async (name: string, status = 'ACTIVE', lead: number | null = null): Promise<string> => {
    const id = uuidv7();
    await a(
      `INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code, status, lead_time_days) VALUES ($1, $2, $3, $4, $5, '27', $6, $7)`,
      [w.tenantId, id, supCode(), name, name.toLowerCase(), status, lead],
    );
    return id;
  };
  const order = async (s: string, daysAgo: number, rate: number, leadDays: number | null, status = 'RECEIVED'): Promise<void> => {
    const po = uuidv7();
    await a(
      `INSERT INTO procurement.purchase_order (tenant_id, id, root_id, branch_id, supplier_id, warehouse_id, order_date, status, intra_state, created_by) VALUES ($1, $2, $2, $3, $4, $5, ${TODAY} - $6::int, $7, true, $8)`,
      [w.tenantId, po, w.branchId, s, w.warehouseId, daysAgo, status, uuidv7()],
    );
    await a(
      `INSERT INTO procurement.purchase_order_line (tenant_id, id, po_id, line_no, sku_id, qty, rate, net_unit_cost, taxable, line_total) VALUES ($1, $2, $3, 1, $4, 10, $5, $5, $5, $5)`,
      [w.tenantId, uuidv7(), po, w.skuId, rate],
    );
    if (leadDays !== null) {
      const g = uuidv7();
      await a(
        `INSERT INTO procurement.grn (tenant_id, id, number, po_id, supplier_id, branch_id, warehouse_id, receipt_date, status, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, ${TODAY} - $8::int + $9::int, 'RECEIVED', $10)`,
        [w.tenantId, g, `GRN-${g.slice(-6)}`, po, s, w.branchId, w.warehouseId, daysAgo, leadDays, uuidv7()],
      );
    }
  };
  const fast = await sup('Fast Agro');
  const cheap = await sup('Cheap Agro', 'ACTIVE', 30);
  const gone = await sup('Gone Agro', 'INACTIVE');
  await order(fast, 60, 100, 5);
  await order(fast, 30, 104, 7);
  await order(fast, 10, 108, 6);
  await order(cheap, 20, 90, null);
  await order(gone, 15, 50, 3);
  await order(fast, 5, 1, null, 'DRAFT'); // not a placed order
  const opts = await run(w.ctx, (tx) => supplierOptions(tx, w.skuId));
  assert.deepEqual(
    opts.map((o) => [o.supplierName, o.lastRate, o.avgRate, o.orders, o.observedLeadDays, o.statedLeadDays]),
    [
      ['Cheap Agro', 90, 90, 1, null, 30],
      ['Fast Agro', 108, 104, 3, 6, null],
    ],
  );
  assert.deepEqual(await run(w.ctx, (tx) => supplierOptions(tx, w.skuId, [w.branchB])), [], 'other branches see none');
  // 10 days of cover left: the cheaper supplier cannot make it (30 days stated), the faster one is chosen
  const c = chooseSupplier(opts, 10);
  assert.equal(c.chosen!.supplierName, 'Fast Agro');
  assert.equal(c.others[0]!.supplierName, 'Cheap Agro');
  const roomy = chooseSupplier(opts, 60);
  assert.equal(roomy.chosen!.supplierName, 'Cheap Agro');
  const other = await world('ac4b');
  assert.deepEqual(await run(other.ctx, (tx) => supplierOptions(tx, w.skuId)), []);
});

test('a T3 price change: only an owner may approve, a second DIFFERENT person is needed, the token goes to the second one, it works once and creates only a DRAFT', async () => {
  const w = await world('ac5');
  const rec = await store(w, KIND_PRICE, pricePayload(w, { newPrice: '290.00', changePct: 16 }));
  assert.deepEqual([rec.tier, rec.status], ['T3', 'PRESENTED']);
  const [m1, o1, o2] = [uuidv7(), uuidv7(), uuidv7()];
  await refused(
    run(as(w, m1), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), MANAGER)),
    'AI_APPROVER_NOT_ALLOWED',
  );
  const first = await run(as(w, o1), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), OWNER));
  assert.deepEqual([first.awaitingSecondApprover, first.token, first.approvers], [true, '', [o1]]);
  assert.equal((await run(w.ctx, (tx) => getRecommendation(tx, rec.id))).status, 'PRESENTED', 'one approval is not enough');
  await refused(
    run(as(w, o1), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), OWNER)),
    'APPROVAL_SAME_PERSON',
  );
  // the first approver cannot run it: there is no token
  await refused(
    run(as(w, o1), (tx) => executeRecommendation(tx, SECRET, rec.id, '', {}, [], Date.now())),
    'AI_APPROVAL_INVALID',
  );
  await refused(
    run(as(w, o2), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: 'f'.repeat(64) }, [], Date.now(), OWNER)),
    'PAYLOAD_CHANGED',
  );
  const second = await run(as(w, o2), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), OWNER));
  assert.equal(second.awaitingSecondApprover, undefined);
  assert.equal(second.approvers!.length, 2);
  assert.ok(second.token.length > 20);
  assert.deepEqual((await run(w.ctx, (tx) => cosigners(tx, rec.id, rec.payloadHash))).sort(), [o1, o2].sort(), 'both approvers are on record');
  let drafted: string | null = null;
  const ports: DraftPorts = {
    [ACTION_PRICE]: async (p: PriceRevisionPayload, nonce: string) => {
      const d = await run(as(w, o2), async (tx2) =>
        draftPriceChange(tx2, {
          skuId: p.skuId,
          price: p.newPrice,
          categoryId: null,
          sourceListId: null,
          kind: 'RETAIL',
          name: 'AI price proposal',
          note: p.reason,
          key: nonce,
        }),
      );
      drafted = d.id;
      return { ref: d.id };
    },
  };
  // the token is bound to the person: the first approver cannot spend the second one's token
  await refused(
    run(as(w, o1), (tx) => executeRecommendation(tx, SECRET, rec.id, second.token, ports, [], Date.now())),
    'AI_APPROVAL_INVALID',
  );
  // and to the action: a transfer port cannot be handed a price approval (no port for the price action = nothing happens)
  await refused(
    run(as(w, o2), (tx) => executeRecommendation(tx, SECRET, rec.id, second.token, { [ACTION_TRANSFER]: async () => ({ ref: 'x' }) }, [], Date.now())),
    'AI_ACTION_UNKNOWN',
  );
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.approval WHERE tenant_id = $1`, [w.tenantId]), 0, 'a refused execute spends nothing');
  // a tampered payload voids the approval
  await a(`UPDATE ai.recommendation SET payload = jsonb_set(payload, '{newPrice}', '"299.00"') WHERE tenant_id = $1 AND id = $2`, [w.tenantId, rec.id]);
  await refused(
    run(as(w, o2), (tx) => executeRecommendation(tx, SECRET, rec.id, second.token, ports, [], Date.now())),
    'AI_APPROVAL_INVALID',
  );
  await a(`UPDATE ai.recommendation SET payload = jsonb_set(payload, '{newPrice}', '"290.00"') WHERE tenant_id = $1 AND id = $2`, [w.tenantId, rec.id]);
  // another franchise sees nothing and cannot run it
  const other = await world('ac5b');
  await refused(
    run(other.ctx, (tx) => getRecommendation(tx, rec.id)),
    'NOT_FOUND',
  );
  await refused(
    run(as(other, o2), (tx) => executeRecommendation(tx, SECRET, rec.id, second.token, ports, [], Date.now())),
    'NOT_FOUND',
  );
  // the real run
  const done = await run(as(w, o2), (tx) => executeRecommendation(tx, SECRET, rec.id, second.token, ports, [], Date.now()));
  assert.equal(done.status, 'OUTCOME_PENDING');
  assert.equal(done.domainRef, drafted);
  const list = (await a(`SELECT status, effective_from, published_at FROM catalogue.price_list WHERE tenant_id = $1 AND id = $2`, [w.tenantId, drafted]))
    .rows[0];
  assert.deepEqual([list.status, list.effective_from, list.published_at], ['DRAFT', null, null]);
  assert.equal((await run(w.ctx, (tx) => priceFor(tx, { skuId: w.skuId, branchId: w.branchId }))).price, '250.0000', 'the price in force did not change');
  // single use: the same token again is refused and nothing more is created
  await refused(
    run(as(w, o2), (tx) => executeRecommendation(tx, SECRET, rec.id, second.token, ports, [], Date.now())),
    'INVALID_TRANSITION',
  );
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.approval WHERE tenant_id = $1`, [w.tenantId]), 1);
  assert.equal(await count(`SELECT count(*)::int AS n FROM catalogue.price_list WHERE tenant_id = $1`, [w.tenantId]), 1);
  // the audit trail names the action and the draft
  const au = (await a(`SELECT detail FROM shared.audit_event WHERE tenant_id = $1 AND action = 'ai.recommendation.execute'`, [w.tenantId])).rows[0].detail;
  assert.deepEqual([au.action, au.draft], [ACTION_PRICE, drafted]);
  // the history of suggestions for the product shows what became of it
  const hist = await run(w.ctx, (tx) => priceHistory(tx, { skuId: w.skuId }));
  assert.deepEqual([hist.length, hist[0]!.status, hist[0]!.newPrice, hist[0]!.draft], [1, 'OUTCOME_PENDING', '290.00', drafted]);
  assert.deepEqual((await run(other.ctx, (tx) => priceHistory(tx, { skuId: w.skuId }))).length, 0);
});

test('a T2 transfer: one approver is enough, the executor needs a token of their own, the draft is created in the same transaction and a failure in the module undoes the approval', async () => {
  const w = await world('ac6');
  const rec = await store(w, KIND_TRANSFER, transferPayload(w));
  assert.equal(rec.tier, 'T2');
  const p1 = uuidv7();
  const ap = await run(as(w, p1), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), MANAGER));
  assert.ok(ap.token);
  // the module refuses (stock changed): the whole execute is undone, the approval is not spent
  await refused(
    run(as(w, p1), (tx) =>
      executeRecommendation(
        tx,
        SECRET,
        rec.id,
        ap.token,
        {
          [ACTION_TRANSFER]: async (p: TransferPayload, nonce: string) =>
            draftBranchTransfer(
              tx,
              { canSeeValue: false, scope: [] },
              { skuId: p.skuId, fromBranchId: p.fromBranchId, toBranchId: p.toBranchId, quantity: '9999', note: 'x', key: nonce },
            ).then((t) => ({ ref: t.id })),
        },
        [],
        Date.now(),
      ),
    ),
    'STOCK_INSUFFICIENT',
  );
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.approval WHERE tenant_id = $1`, [w.tenantId]), 0);
  const done = await run(as(w, p1), (tx) =>
    executeRecommendation(
      tx,
      SECRET,
      rec.id,
      ap.token,
      {
        [ACTION_TRANSFER]: (p: TransferPayload, nonce: string) =>
          draftBranchTransfer(
            tx,
            { canSeeValue: false, scope: [] },
            { skuId: p.skuId, fromBranchId: p.fromBranchId, toBranchId: p.toBranchId, quantity: p.quantity, note: p.reason, key: nonce },
          ).then((t) => ({ ref: t.id })),
      },
      [],
      Date.now(),
    ),
  );
  const t = (await a(`SELECT status, created_by::text FROM inventory.branch_transfer WHERE id = $1`, [done.domainRef])).rows[0];
  assert.equal(t.status, 'DRAFT', 'the AI drafts, a person submits and a DIFFERENT person approves in inventory');
  assert.equal(
    await count(`SELECT count(*)::int AS n FROM inventory.stock_movement WHERE tenant_id = $1 AND movement_type LIKE '%TRANSFER%'`, [w.tenantId]),
    0,
  );
});

test('a discount is T2 up to 25 percent and T3 above; a rejected proposal can no longer be approved; an expired one is refused', async () => {
  const w = await world('ac7');
  const base = {
    skuId: w.skuId,
    branchId: w.branchId,
    batchId: w.batchOld,
    batchNo: 'B-OLD',
    expiryDate: '2027-03-31',
    atRiskQty: '40',
    discountPct: 15,
    currentPrice: '250.00',
    discountedPrice: '212.50',
    cost: '105.0000',
  };
  const lo = await store(w, KIND_DISCOUNT, base as DiscountPayload);
  const hi = await store(w, KIND_DISCOUNT, { ...base, discountPct: 30, discountedPrice: '175.00' });
  assert.deepEqual([lo.tier, hi.tier], ['T2', 'T3']);
  await refused(store(w, KIND_DISCOUNT, { ...base, discountedPrice: '100.00' }), 'AI_PAYLOAD_INVALID'); // below cost
  await run(w.ctx, (tx) => rejectRecommendation(tx, lo.id, 'not now'));
  await refused(
    run(as(w, uuidv7()), (tx) => approveRecommendation(tx, SECRET, lo.id, { payloadHash: lo.payloadHash }, [], Date.now(), MANAGER)),
    'INVALID_TRANSITION',
  );
  await a(`UPDATE ai.recommendation SET expires_at = now() - interval '1 hour' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, hi.id]);
  await refused(
    run(as(w, uuidv7()), (tx) => approveRecommendation(tx, SECRET, hi.id, { payloadHash: hi.payloadHash }, [], Date.now(), OWNER)),
    'RECOMMENDATION_EXPIRED',
  );
  // one open proposal per subject and branch
  const subject = uuidv7();
  const mk = () =>
    run(w.ctx, (tx) =>
      storeRecommendation(tx, { kind: KIND_PRICE, branchId: w.branchId, subjectRef: subject, payload: { ...pricePayload(w) }, evidence: [], tool: 'ai.test' }),
    );
  await mk();
  await refused(mk(), 'ALREADY_OPEN');
});

test('policies for the new actions: all seven are listed, a second approver can be required always or above a size, and a T2 transfer then needs two people', async () => {
  const w = await world('ac8');
  const all = await run(w.ctx, (tx) => listPolicies(tx));
  assert.deepEqual(all.map((p) => p.action).sort(), [
    'catalogue.discount.draft',
    'catalogue.price_revision.draft',
    'comms.message.draft',
    'finance.voucher.draft',
    'inventory.transfer.draft',
    'procurement.requisition.draft',
    'procurement.return.draft',
  ]);
  assert.ok(all.every((p) => p.requireSecondApprover === false && p.secondApproverAbove === null && p.isDefault));
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION_TRANSFER, { requireSecondApprover: 'yes' }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION_TRANSFER, { secondApproverAbove: 0 }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION_TRANSFER, { approvalRequired: false }, 1)),
    'VALIDATION_FAILED',
  );
  const s = await run(w.ctx, (tx) => savePolicy(tx, ACTION_TRANSFER, { secondApproverAbove: 10, ttlMinutes: 5 }, 1));
  assert.deepEqual([s.secondApproverAbove, s.requireSecondApprover, s.ttlMinutes, s.version], [10, false, 5, 2]);
  const small = await store(w, KIND_TRANSFER, transferPayload(w, '5'));
  const big = await store(w, KIND_TRANSFER, transferPayload(w, '9', { toBranchId: w.branchB, skuId: w.sku2 }));
  const bigger = await store(w, KIND_TRANSFER, transferPayload(w, '12', { skuId: w.sku2, reason: 'bigger' }), w.branchB);
  const [u1, u2] = [uuidv7(), uuidv7()];
  const one = await run(as(w, u1), (tx) => approveRecommendation(tx, SECRET, small.id, { payloadHash: small.payloadHash }, [], Date.now(), MANAGER));
  assert.ok(one.token, 'at 5 units (limit 10) one person is enough');
  assert.ok(
    (await run(as(w, u1), (tx) => approveRecommendation(tx, SECRET, big.id, { payloadHash: big.payloadHash }, [], Date.now(), MANAGER))).token,
    'at 9 units one person is enough',
  );
  const first = await run(as(w, u1), (tx) => approveRecommendation(tx, SECRET, bigger.id, { payloadHash: bigger.payloadHash }, [], Date.now(), MANAGER));
  assert.equal(first.awaitingSecondApprover, true, 'at 12 units a second person is needed');
  const done = await run(as(w, u2), (tx) => approveRecommendation(tx, SECRET, bigger.id, { payloadHash: bigger.payloadHash }, [], Date.now(), MANAGER));
  assert.ok(done.token);
  // always two
  await run(w.ctx, (tx) => savePolicy(tx, ACTION_TRANSFER, { secondApproverAbove: null, requireSecondApprover: true }, 2));
  const t = await store(w, KIND_TRANSFER, transferPayload(w, '1', { skuId: w.sku2 }), w.branchB);
  assert.equal(
    (await run(as(w, u1), (tx) => approveRecommendation(tx, SECRET, t.id, { payloadHash: t.payloadHash }, [], Date.now(), MANAGER))).awaitingSecondApprover,
    true,
  );
  // a request for the same payload by the same person never counts twice, and an edited payload (new hash) starts again with nobody
  assert.deepEqual(await run(w.ctx, (tx) => cosigners(tx, t.id, t.payloadHash)), [u1]);
  assert.deepEqual(await run(w.ctx, (tx) => cosigners(tx, t.id, 'e'.repeat(64))), []);
  // the policy is per franchise
  const other = await world('ac8b');
  assert.equal((await run(other.ctx, (tx) => getPolicy(tx, ACTION_TRANSFER))).isDefault, true);
});

test('designated approver per branch and tier: set by the owner for people who really hold the permission, then only they may approve; the identity-provider subject is recognised', async () => {
  const w = await world('ac9');
  const sub = uuidv7();
  const d1 = await user(w, 'desig1', ['ai.recommendation.decide'], sub);
  const d2 = await user(w, 'desig2', ['ai.recommendation.decide']);
  const plain = await user(w, 'nodecide', ['inventory.view']);
  const t3 = await user(w, 'ownerish', ['ai.recommendation.decide', 'ai.governance.manage']);
  await refused(
    run(w.ctx, (tx) => setDesignatedApprovers(tx, w.branchId, 'T2', [plain])),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setDesignatedApprovers(tx, w.branchId, 'T3', [d1])),
    'VALIDATION_FAILED',
  ); // lacks the owner permission
  await refused(
    run(w.ctx, (tx) => setDesignatedApprovers(tx, w.branchId, 'T9', [d1])),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setDesignatedApprovers(tx, uuidv7(), 'T2', [d1])),
    'NOT_FOUND',
  );
  const set = await run(w.ctx, (tx) => setDesignatedApprovers(tx, w.branchId, 'T2', [d1]));
  assert.deepEqual([set.T2, set.T3], [[d1], []]);
  await run(w.ctx, (tx) => setDesignatedApprovers(tx, w.branchId, 'T3', [t3]));
  const rec = await store(w, KIND_TRANSFER, transferPayload(w));
  // somebody with the permission who is not designated is refused at this branch
  await refused(
    run(as(w, d2), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), MANAGER)),
    'AI_APPROVER_NOT_ALLOWED',
  );
  // and so is an owner: a designation is not overridden by the permission
  await refused(
    run(as(w, uuidv7()), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), OWNER)),
    'AI_APPROVER_NOT_ALLOWED',
  );
  // the designated person is recognised by directory id or by the identity-provider subject
  const bySub = await run(as(w, sub), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), MANAGER));
  assert.ok(bySub.token);
  // a branch without designations keeps the permission rule
  const rec2 = await store(w, KIND_TRANSFER, transferPayload(w, '2', { fromBranchId: w.branchB, toBranchId: w.branchId }), w.branchB);
  assert.ok((await run(as(w, d2), (tx) => approveRecommendation(tx, SECRET, rec2.id, { payloadHash: rec2.payloadHash }, [], Date.now(), MANAGER))).token);
  assert.deepEqual((await run(w.ctx, (tx) => listDesignatedApprovers(tx, w.branchId)))[0], { branchId: w.branchId, T2: [d1], T3: [t3] });
  // an empty list removes the designation; designations are per franchise
  await run(w.ctx, (tx) => setDesignatedApprovers(tx, w.branchId, 'T2', []));
  assert.deepEqual((await run(w.ctx, (tx) => listDesignatedApprovers(tx, w.branchId)))[0]!.T2, []);
  const other = await world('ac9b');
  assert.deepEqual(await run(other.ctx, (tx) => listDesignatedApprovers(tx)), []);
});

test('the kill switch stops proposing, approving and executing for these actions at once', async () => {
  const w = await world('ac10');
  const rec = await store(w, KIND_TRANSFER, transferPayload(w));
  const ap = await run(as(w, uuidv7()), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), MANAGER));
  const s = await run(w.ctx, (tx) => getSetting(tx));
  await run(w.ctx, (tx) => updateSetting(tx, { enabled: false }, s.version));
  await refused(store(w, KIND_PRICE, pricePayload(w)), 'AI_DISABLED');
  await refused(
    run(as(w, uuidv7()), (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now(), MANAGER)),
    'AI_DISABLED',
  );
  await refused(
    run(as(w, uuidv7()), (tx) => executeRecommendation(tx, SECRET, rec.id, ap.token, { [ACTION_TRANSFER]: async () => ({ ref: 'x' }) }, [], Date.now())),
    'AI_DISABLED',
  );
  assert.equal(await count(`SELECT count(*)::int AS n FROM inventory.branch_transfer WHERE tenant_id = $1`, [w.tenantId]), 0);
});

test('action settings: budget and transfer cost per unit are validated, versioned and per franchise', async () => {
  const w = await world('ac11');
  const d = await run(w.ctx, (tx) => getActionSetting(tx));
  assert.deepEqual([d.reorderBudget, d.transferCostPerUnit, d.version], [null, null, 1]);
  await refused(
    run(w.ctx, (tx) => updateActionSetting(tx, { reorderBudget: 0 }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => updateActionSetting(tx, { transferCostPerUnit: -1 }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => updateActionSetting(tx, { markup: 3 }, 1)),
    'VALIDATION_FAILED',
  );
  const s = await run(w.ctx, (tx) => updateActionSetting(tx, { reorderBudget: 5000, transferCostPerUnit: 2.5 }, 1));
  assert.deepEqual([s.reorderBudget, s.transferCostPerUnit, s.version], [5000, 2.5, 2]);
  await refused(
    run(w.ctx, (tx) => updateActionSetting(tx, { reorderBudget: 1 }, 1)),
    'VERSION_CONFLICT',
  );
  assert.equal((await run(w.ctx, (tx) => updateActionSetting(tx, { reorderBudget: null }, 2))).transferCostPerUnit, 2.5, 'other fields are kept');
  const other = await world('ac11b');
  assert.equal((await run(other.ctx, (tx) => getActionSetting(tx))).transferCostPerUnit, null);
});

/** A product selling 3 a day for 26 weeks with 5 units left at branch A. */
async function runningOut(w: Net): Promise<void> {
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', ${TODAY} - i FROM generate_series(0, 26 * 7 - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld],
  );
  await a(`UPDATE inventory.stock_balance SET on_hand = 5, reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`, [
    w.tenantId,
    w.skuId,
    w.batchOld,
  ]);
  await a(`UPDATE inventory.stock_balance SET on_hand = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id <> $3`, [w.tenantId, w.skuId, w.batchOld]);
}
async function supplierWithRate(w: Net, name: string, rate: number, leadDays = 25): Promise<string> {
  const s = uuidv7();
  await a(`INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code) VALUES ($1, $2, $3, $4, $5, '27')`, [
    w.tenantId,
    s,
    supCode(),
    name,
    name.toLowerCase(),
  ]);
  const po = uuidv7();
  await a(
    `INSERT INTO procurement.purchase_order (tenant_id, id, root_id, branch_id, supplier_id, warehouse_id, order_date, status, intra_state, created_by) VALUES ($1, $2, $2, $3, $4, $5, ${TODAY} - 40, 'RECEIVED', true, $6)`,
    [w.tenantId, po, w.branchId, s, w.warehouseId, uuidv7()],
  );
  await a(
    `INSERT INTO procurement.purchase_order_line (tenant_id, id, po_id, line_no, sku_id, qty, rate, net_unit_cost, taxable, line_total) VALUES ($1, $2, $3, 1, $4, 10, $5, $5, $5, $5)`,
    [w.tenantId, uuidv7(), po, w.skuId, rate],
  );
  const g = uuidv7();
  await a(
    `INSERT INTO procurement.grn (tenant_id, id, number, po_id, supplier_id, branch_id, warehouse_id, receipt_date, status, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, ${TODAY} - (40 - $9::int), 'RECEIVED', $8)`,
    [w.tenantId, g, `GRN-${g.slice(-6)}`, po, s, w.branchId, w.warehouseId, uuidv7(), leadDays],
  );
  return s;
}

test('the reorder basket: the supplier is chosen from real orders, the quantity is cut to the shelf life, and a budget trims it with the shortfall shown', async () => {
  const w = await world('ac12');
  await runningOut(w);
  const s = await supplierWithRate(w, 'Kisan Agro', 40);
  const who = { ...systemWho(), perms: [...systemWho().perms] };
  const free = await run(as(w, uuidv7()), (tx) => planReorderBasket(tx, who, w.branchId));
  assert.equal(free.lines.length, 1);
  const line = free.lines[0]!;
  assert.equal(line.supplier.chosen!.supplierId, s);
  assert.equal(line.unitCost, 40);
  assert.equal(line.shelf.state, 'UNKNOWN', 'no shelf life recorded: not limited, and said so');
  assert.equal(free.basket.budget, null);
  assert.equal(line.status, 'FUNDED');
  const wanted = line.quantity;
  assert.ok(wanted > 40, 'the engine wants a real quantity: ' + wanted);
  // a shelf life of one month and a supplier who takes 25 days: only 5 days of sales are left, 3 a day, so at most 15 can be sold before it expires
  await a(`UPDATE catalogue.sku SET shelf_life_months = 1 WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  const shelf = await run(as(w, uuidv7()), (tx) => planReorderBasket(tx, who, w.branchId));
  const cut = shelf.lines[0]!;
  assert.deepEqual([cut.shelf.state, cut.shelf.sellableBeforeExpiry, cut.quantity], ['TRIMMED', 15, 15]);
  assert.match(cut.shelf.note, /Cut from/);
  // the budget: 800 buys 20 units at 40, so the line is cut and the shortfall is the rest
  await a(`UPDATE catalogue.sku SET shelf_life_months = NULL WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  const set = await run(w.ctx, (tx) => getActionSetting(tx));
  await run(w.ctx, (tx) => updateActionSetting(tx, { reorderBudget: 800 }, set.version));
  const tight = await run(as(w, uuidv7()), (tx) => planReorderBasket(tx, who, w.branchId));
  const t = tight.lines[0]!;
  assert.deepEqual([t.status, t.fundedQty], ['TRIMMED', 20]);
  assert.equal(tight.basket.budget, 800);
  assert.equal(tight.basket.fundedValue, 800);
  assert.equal(tight.basket.shortfallValue, Math.round((wanted - 20) * 40 * 100) / 100);
  assert.equal(t.shortfallQty, wanted - 20);
  assert.match(tight.basket.note, /left out/);
});

test('proposals: only the funded quantity is stored, as a T2 recommendation with the supplier; running it again adds nothing; nothing is ordered', async () => {
  const w = await world('ac13');
  await runningOut(w);
  const s = await supplierWithRate(w, 'Kisan Agro', 40);
  const set = await run(w.ctx, (tx) => getActionSetting(tx));
  await run(w.ctx, (tx) => updateActionSetting(tx, { reorderBudget: 800 }, set.version));
  const who = systemWho();
  const plan = await run(system(w), (tx) => planReorderBasket(tx, who, w.branchId));
  const r = await run(system(w), (tx) => proposeBasket(tx, plan));
  assert.equal(r.created.length, 1);
  const rec = await run(w.ctx, (tx) => getRecommendation(tx, r.created[0]!));
  assert.deepEqual([rec.kind, rec.tier, rec.status], ['inventory.reorder', 'T2', 'PRESENTED']);
  assert.equal(rec.payload.quantity, '20');
  assert.equal(rec.payload.supplierId, s);
  assert.ok(JSON.stringify(rec.evidence).includes('Cut from'), 'the budget cut is part of the evidence');
  const again = await run(system(w), (tx) => proposeBasket(tx, plan));
  assert.deepEqual([again.created.length, again.alreadyOpen], [0, 1]);
  assert.equal(await count(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [w.tenantId]), 0, 'nothing was ordered');
  assert.equal(await count(`SELECT count(*)::int AS n FROM procurement.purchase_order WHERE tenant_id = $1 AND status = 'DRAFT'`, [w.tenantId]), 0);
  // a budget that buys nothing: the line is left out, not proposed at 0
  await run(w.ctx, (tx) => updateActionSetting(tx, { reorderBudget: 10 }, 2));
  await run(w.ctx, (tx) => rejectRecommendation(tx, rec.id, 'start again'));
  const none = await run(system(w), (tx) => planReorderBasket(tx, who, w.branchId));
  assert.equal(none.lines[0]!.status, 'UNFUNDED');
  const nothing = await run(system(w), (tx) => proposeBasket(tx, none));
  assert.deepEqual([nothing.created.length, nothing.notFunded], [0, 1]);
});

const system = (w: World): RequestContext => ({ ...w.ctx, actorId: null });
test('the scheduled run: proposals once a branch and day, a notice that names no product or amount, a forced run, and a failed run gives its claim back', async () => {
  const w = await world('ac14');
  await runningOut(w);
  await supplierWithRate(w, 'Kisan Agro', 40);
  const who = systemWho();
  const branch = { id: w.branchId, name: 'Main branch' };
  const day = (await a(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  const first = await run(system(w), (tx) => runReorderProposals(tx, who, branch, day));
  assert.deepEqual([first.outcome, first.detail!.created, first.detail!.notices], ['OK', 1, 1]);
  const second = await run(system(w), (tx) => runReorderProposals(tx, who, branch, day));
  assert.equal(second.outcome, 'ALREADY_DONE');
  const forced = await run(system(w), (tx) => runReorderProposals(tx, who, branch, day, { force: true }));
  assert.deepEqual([forced.outcome, forced.detail!.created, forced.detail!.alreadyOpen], ['OK', 0, 1]);
  const rec = (await a(`SELECT tier, status, created_by, kind FROM ai.recommendation WHERE tenant_id = $1`, [w.tenantId])).rows;
  assert.deepEqual(rec, [{ tier: 'T2', status: 'PRESENTED', created_by: null, kind: 'inventory.reorder' }]);
  const n = (await a(`SELECT title, body, needs_permission FROM ai.notification WHERE tenant_id = $1 AND dedupe_key LIKE 'REORDER:%'`, [w.tenantId])).rows;
  assert.equal(n.length, 1);
  assert.equal(n[0].needs_permission, 'ai.recommendation.view');
  assert.ok(!/Kisan|FERT|NPK|\d{3,}/.test(n[0].title + n[0].body), 'no product, supplier or amount in the notice');
  // a failing run (a scope that excludes the branch) is reported and releases its claim, so the next pass tries again
  const w2 = await world('ac14b');
  await runningOut(w2);
  const bad = await run(system(w2), (tx) => runReorderProposals(tx, { ...who, scope: [uuidv7()] }, { id: w2.branchId, name: 'Main' }, day));
  assert.equal(bad.outcome, 'ERROR');
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.proposal_run WHERE tenant_id = $1`, [w2.tenantId]), 0);
  const ok = await run(system(w2), (tx) => runReorderProposals(tx, who, { id: w2.branchId, name: 'Main' }, day));
  assert.equal(ok.outcome, 'OK');
});

test('the daily AI pass includes the reorder proposals for every branch and respects the kill switch', async () => {
  const w = await world('ac15');
  await runningOut(w);
  await supplierWithRate(w, 'Kisan Agro', 40);
  const pass = await run(system(w), (tx) => runAiPass(tx));
  const mine = pass.ran.filter((x) => x.job === 'REORDER_PROPOSALS');
  assert.equal(mine.length, 2, 'one per branch');
  assert.deepEqual(mine.map((x) => [x.branchId === w.branchId, x.outcome, x.detail?.created]).sort(), [
    [false, 'OK', 0],
    [true, 'OK', 1],
  ]);
  const again = await run(system(w), (tx) => runAiPass(tx));
  assert.ok(again.ran.filter((x) => x.job === 'REORDER_PROPOSALS').every((x) => x.outcome === 'ALREADY_DONE'));
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.recommendation WHERE tenant_id = $1`, [w.tenantId]), 1);
  const w3 = await world('ac15b');
  await runningOut(w3);
  const s = await run(w3.ctx, (tx) => getSetting(tx));
  await run(w3.ctx, (tx) => updateSetting(tx, { enabled: false }, s.version));
  const off = await run(system(w3), (tx) => runAiPass(tx));
  assert.ok(off.skipped);
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.recommendation WHERE tenant_id = $1`, [w3.tenantId]), 0);
});
