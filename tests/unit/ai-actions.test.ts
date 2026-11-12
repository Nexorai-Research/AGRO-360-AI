import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import {
  ACTIONS,
  ACTION_DISCOUNT,
  ACTION_MESSAGE,
  ACTION_PRICE,
  ACTION_RETURN,
  ACTION_TRANSFER,
  ACTION_VOUCHER,
  KIND_DISCOUNT,
  KIND_MESSAGE,
  KIND_PRICE,
  KIND_RETURN,
  KIND_TRANSFER,
  KIND_VOUCHER,
  MESSAGE_T3_AUDIENCE,
  VOUCHER_T3_AMOUNT,
  actionByName,
  actionOfKind,
  chooseSupplier,
  fitBudget,
  issueApproval,
  mayApprove,
  needsSecondApprover,
  payloadHash,
  pickTransferTarget,
  shelfLifeCap,
  transferCost,
  verifyApproval,
} from '#ai';
import type { BasketLine, SupplierOption } from '#ai';

// The action registry, the approval rules and the basket rules of package A (UC-262, 263, 386, 253, 269, 383): pure, no database.
const ID = '0190a000-0000-7000-8000-000000000001';
const ID2 = '0190a000-0000-7000-8000-000000000002';
const refused = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof DomainError && e.code === code, code);

const price = (over: Record<string, unknown> = {}) => ({
  skuId: ID,
  branchId: ID2,
  customerCategoryId: null,
  priceListId: null,
  currentPrice: '100.00',
  newPrice: '104.00',
  mrp: '110.00',
  floorPrice: '80.00',
  changePct: 4,
  reason: 'strong demand',
  ...over,
});
const discount = (over: Record<string, unknown> = {}) => ({
  skuId: ID,
  branchId: ID2,
  batchId: ID,
  batchNo: 'B1',
  expiryDate: '2026-12-31',
  atRiskQty: '40',
  discountPct: 15,
  currentPrice: '100.00',
  discountedPrice: '85.00',
  cost: '70.0000',
  ...over,
});
const transfer = (over: Record<string, unknown> = {}) => ({
  skuId: ID,
  fromBranchId: ID,
  toBranchId: ID2,
  quantity: '30',
  costPerUnit: '2',
  estCost: '60.00',
  reason: 'x',
  ...over,
});

test('the registry knows seven actions with distinct names; each kind maps to its action and an unknown kind is refused', () => {
  assert.equal(ACTIONS.length, 7);
  assert.equal(new Set(ACTIONS.map((a) => a.action)).size, 7);
  assert.equal(new Set(ACTIONS.map((a) => a.kind)).size, 7);
  assert.equal(actionOfKind(KIND_RETURN).action, ACTION_RETURN);
  assert.equal(actionOfKind(KIND_VOUCHER).action, ACTION_VOUCHER);
  assert.equal(actionOfKind(KIND_MESSAGE).action, ACTION_MESSAGE);
  assert.equal(actionOfKind(KIND_PRICE).action, ACTION_PRICE);
  assert.equal(actionByName(ACTION_TRANSFER)?.kind, KIND_TRANSFER);
  assert.equal(actionByName('nope'), undefined);
  refused(() => actionOfKind('hr.payroll'), 'AI_ACTION_UNKNOWN');
});

test('price payload: the MRP ceiling, the floor price, a real change and a reason are all required; the tier is T3 above 10 percent', () => {
  const def = actionOfKind(KIND_PRICE);
  def.validate(price());
  refused(() => def.validate(price({ newPrice: '120.00', changePct: 20 })), 'AI_PAYLOAD_INVALID'); // above the MRP
  refused(() => def.validate(price({ newPrice: '70.00', changePct: -30 })), 'AI_PAYLOAD_INVALID'); // below the floor
  refused(() => def.validate(price({ newPrice: '100.00', changePct: 0 })), 'AI_PAYLOAD_INVALID'); // no change
  refused(() => def.validate(price({ reason: '' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(price({ skuId: 'x' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(null), 'AI_PAYLOAD_INVALID');
  assert.equal(def.tierOf(price({ changePct: 4 })), 'T2');
  assert.equal(def.tierOf(price({ changePct: 10 })), 'T2');
  assert.equal(def.tierOf(price({ changePct: 10.5 })), 'T3');
  assert.equal(def.tierOf(price({ changePct: -12 })), 'T3');
  assert.equal(def.size(price({ changePct: -12 })), 12);
  assert.equal(def.sizeUnit, 'percent');
});

test('discount payload: never below cost, always below the current price, 1 to 60 percent; T3 above 25 percent', () => {
  const def = actionOfKind(KIND_DISCOUNT);
  def.validate(discount());
  refused(() => def.validate(discount({ discountedPrice: '65.00' })), 'AI_PAYLOAD_INVALID'); // below cost 70
  refused(() => def.validate(discount({ discountedPrice: '100.00' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(discount({ discountPct: 0 })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(discount({ discountPct: 61 })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(discount({ expiryDate: 'soon' })), 'AI_PAYLOAD_INVALID');
  assert.equal(def.tierOf(discount({ discountPct: 25 })), 'T2');
  assert.equal(def.tierOf(discount({ discountPct: 26 })), 'T3');
  assert.equal(ACTION_DISCOUNT, def.action);
});

test('transfer payload: two different branches and a positive quantity; reorder payload needs a quantity', () => {
  const def = actionOfKind(KIND_TRANSFER);
  def.validate(transfer());
  refused(() => def.validate(transfer({ toBranchId: ID })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(transfer({ quantity: '0' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(transfer({ quantity: 'lots' })), 'AI_PAYLOAD_INVALID');
  assert.equal(def.size(transfer()), 30);
  assert.equal(def.tierOf(transfer()), 'T2');
  const reorder = actionOfKind('inventory.reorder');
  reorder.validate({ skuId: ID, branchId: ID2, quantity: '12' });
  refused(() => reorder.validate({ skuId: ID, branchId: ID2, quantity: '-1' }), 'AI_PAYLOAD_INVALID');
  refused(() => reorder.validate({ skuId: ID, branchId: ID2, quantity: '5', supplierId: 'bad' }), 'AI_PAYLOAD_INVALID');
});

test('approval token: bound to the action name and the exact payload, so a price approval cannot run a transfer and an edit voids it', () => {
  const secret = 's'.repeat(40);
  const now = 1_700_000_000_000;
  const p = price();
  const claims = {
    tenantId: ID,
    actorId: ID,
    action: ACTION_PRICE,
    targetId: ID2,
    payloadHash: payloadHash(p),
    toolVersion: 1,
    policyVersion: 'v',
    expiresAt: now + 600_000,
    nonce: 'n1',
  };
  const token = issueApproval(secret, claims, now);
  const expected = { tenantId: ID, actorId: ID, action: ACTION_PRICE, targetId: ID2, payload: p, toolVersion: 1, policyVersion: 'v' };
  assert.equal(verifyApproval(secret, token, expected, now, () => false).nonce, 'n1');
  refused(() => verifyApproval(secret, token, { ...expected, action: ACTION_TRANSFER }, now, () => false), 'AI_APPROVAL_INVALID');
  refused(() => verifyApproval(secret, token, { ...expected, payload: price({ newPrice: '105.00', changePct: 5 }) }, now, () => false), 'AI_APPROVAL_INVALID');
  refused(() => verifyApproval(secret, token, { ...expected, actorId: ID2 }, now, () => false), 'AI_APPROVAL_INVALID');
  refused(() => verifyApproval(secret, token, expected, now, (n) => n === 'n1'), 'AI_APPROVAL_INVALID');
  refused(() => verifyApproval(secret, token, expected, now + 11 * 60_000, () => false), 'AI_APPROVAL_INVALID');
  // key order does not change the hash
  assert.equal(payloadHash({ a: 1, b: 2 }), payloadHash({ b: 2, a: 1 }));
});

test('two people: a T3 action always needs two; a policy can ask for two always or above a size; nothing else does', () => {
  const none = { requireSecondApprover: false, secondApproverAbove: null };
  assert.equal(needsSecondApprover('T2', none, 5000), false);
  assert.equal(needsSecondApprover('T3', none, 1), true);
  assert.equal(needsSecondApprover('T2', { requireSecondApprover: true, secondApproverAbove: null }, 1), true);
  assert.equal(needsSecondApprover('T2', { requireSecondApprover: false, secondApproverAbove: 100 }, 100), false);
  assert.equal(needsSecondApprover('T2', { requireSecondApprover: false, secondApproverAbove: 100 }, 101), true);
});

test('designated approver by tier: designated people only when there are any; else T3 needs the owner permission', () => {
  assert.equal(mayApprove({ tier: 'T2', designated: [], actorId: ID, perms: ['ai.recommendation.decide'] }).ok, true);
  assert.equal(mayApprove({ tier: 'T3', designated: [], actorId: ID, perms: ['ai.recommendation.decide'] }).ok, false);
  assert.equal(mayApprove({ tier: 'T3', designated: [], actorId: ID, perms: ['ai.governance.manage'] }).ok, true);
  assert.equal(
    mayApprove({ tier: 'T2', designated: [ID2], actorId: ID, perms: ['ai.governance.manage'] }).ok,
    false,
    'the owner permission does not override a designation',
  );
  assert.equal(mayApprove({ tier: 'T2', designated: [ID2], actorId: ID2, perms: [] }).ok, true);
  assert.match(mayApprove({ tier: 'T2', designated: [ID2], actorId: ID, perms: [] }).why!, /designated/);
});

test('shelf life: the quantity is cut to what can be sold before it expires, after the stock already ahead of it; unknown shelf life is said, not guessed', () => {
  // 5 a day, 90 day shelf life, 10 day lead: window 80 days = 400 units; ahead = 20 + 0 - 50 -> 0
  const ok = shelfLifeCap({ quantity: 300, dailyDemand: 5, shelfLifeDays: 90, leadTimeDays: 10, onHand: 20, onOrder: 0 });
  assert.deepEqual([ok.state, ok.quantity, ok.sellableBeforeExpiry], ['OK', 300, 400]);
  const cut = shelfLifeCap({ quantity: 500, dailyDemand: 5, shelfLifeDays: 90, leadTimeDays: 10, onHand: 20, onOrder: 0 });
  assert.deepEqual([cut.state, cut.quantity], ['TRIMMED', 400]);
  assert.match(cut.note, /Cut from 500 to 400/);
  // a lot of stock ahead of the new lot: 400 on hand, 350 still left when it arrives, so only 400 - 350 = 50 of the window remain
  const crowded = shelfLifeCap({ quantity: 200, dailyDemand: 5, shelfLifeDays: 90, leadTimeDays: 10, onHand: 400, onOrder: 0 });
  assert.deepEqual([crowded.state, crowded.quantity], ['TRIMMED', 50]);
  const none = shelfLifeCap({ quantity: 200, dailyDemand: 5, shelfLifeDays: 30, leadTimeDays: 10, onHand: 900, onOrder: 0 });
  assert.deepEqual([none.state, none.quantity], ['NOT_NEEDED', 0]);
  const slowLead = shelfLifeCap({ quantity: 50, dailyDemand: 5, shelfLifeDays: 20, leadTimeDays: 30, onHand: 0, onOrder: 0 });
  assert.equal(slowLead.state, 'NOT_NEEDED', 'it would expire before it arrives');
  const unknown = shelfLifeCap({ quantity: 50, dailyDemand: 5, shelfLifeDays: null, leadTimeDays: 7, onHand: 0, onOrder: 0 });
  assert.deepEqual([unknown.state, unknown.quantity, unknown.sellableBeforeExpiry], ['UNKNOWN', 50, null]);
  const pack = shelfLifeCap({ quantity: 500, dailyDemand: 5, shelfLifeDays: 90, leadTimeDays: 10, onHand: 20, onOrder: 0, packSize: 30 });
  assert.equal(pack.quantity, 390, 'whole packs only');
});

const so = (id: string, name: string, over: Partial<SupplierOption> = {}): SupplierOption => ({
  supplierId: id,
  supplierName: name,
  lastRate: 100,
  avgRate: 100,
  orders: 3,
  observedLeadDays: 5,
  statedLeadDays: null,
  ...over,
});
test('supplier choice: the lowest recent rate among suppliers that can deliver in time; a faster supplier beats a cheaper one that is too slow; no history is INSUFFICIENT_DATA', () => {
  const c = chooseSupplier(
    [
      so('a', 'Agro Ltd', { avgRate: 95, lastRate: 96 }),
      so('b', 'Bio Co', { avgRate: 90, lastRate: 90 }),
      so('c', 'Cheap Slow', { avgRate: 80, lastRate: 80, observedLeadDays: 25 }),
    ],
    12,
  );
  assert.equal(c.state, 'OK');
  assert.equal(c.chosen!.supplierId, 'b');
  assert.deepEqual(
    c.others.map((o) => o.supplierId),
    ['a', 'c'],
  );
  assert.match(c.others[1]!.why, /too slow/);
  // nobody can make it: the cheapest is still chosen, and the note says so
  const slow = chooseSupplier([so('a', 'A', { observedLeadDays: 20 }), so('b', 'B', { avgRate: 90, observedLeadDays: 30 })], 5);
  assert.equal(slow.chosen!.supplierId, 'b');
  assert.match(slow.chosen!.why, /no supplier is fast enough/);
  // the stated lead time is used when none was observed
  const stated = chooseSupplier([so('a', 'A', { observedLeadDays: null, statedLeadDays: 40, avgRate: 50 }), so('b', 'B', { avgRate: 90 })], 10);
  assert.equal(stated.chosen!.supplierId, 'b');
  const empty = chooseSupplier([so('a', 'A', { lastRate: null, orders: 0 })], 10);
  assert.deepEqual([empty.state, empty.chosen], ['INSUFFICIENT_DATA', null]);
  assert.equal(chooseSupplier([], null).state, 'INSUFFICIENT_DATA');
});

const bl = (id: string, qty: number, unitCost: number | null, daysOfCover: number | null, over: Partial<BasketLine> = {}): BasketLine => ({
  skuId: id,
  skuName: id,
  branchId: 'b',
  quantity: qty,
  unitCost,
  daysOfCover,
  ...over,
});
test('budget: the most urgent product is funded first, a line that does not fit is cut to whole packs, and the shortfall is shown, never hidden', () => {
  const b = fitBudget([bl('slow', 100, 10, 20), bl('urgent', 100, 10, 2), bl('mid', 100, 10, 8)], 1500);
  assert.deepEqual(
    b.lines.map((l) => [l.skuId, l.status, l.fundedQty]),
    [
      ['urgent', 'FUNDED', 100],
      ['mid', 'TRIMMED', 50],
      ['slow', 'UNFUNDED', 0],
    ],
  );
  assert.equal(b.wantedValue, 3000);
  assert.equal(b.fundedValue, 1500);
  assert.equal(b.shortfallValue, 1500);
  assert.equal(b.lines[1]!.shortfallQty, 50);
  assert.equal(b.lines[1]!.shortfallValue, 500);
  assert.match(b.note, /1500 is left out/);
  // packs and the supplier minimum
  const p = fitBudget([bl('a', 100, 10, 1, { packSize: 30 })], 700);
  assert.deepEqual([p.lines[0]!.status, p.lines[0]!.fundedQty], ['TRIMMED', 60]);
  const m = fitBudget([bl('a', 100, 10, 1, { moq: 80 })], 700);
  assert.deepEqual([m.lines[0]!.status, m.lines[0]!.fundedQty], ['UNFUNDED', 0]);
  // a later, smaller line can still fit after a bigger one was left out
  const later = fitBudget([bl('big', 1000, 10, 1), bl('small', 5, 10, 9)], 100);
  assert.deepEqual(
    later.lines.map((l) => [l.skuId, l.status]),
    [
      ['big', 'TRIMMED'],
      ['small', 'UNFUNDED'],
    ],
    'the big line used the budget first',
  );
});

test('budget: no budget funds everything; an unknown cost is not guessed and a person decides; the budget is exact to the paisa', () => {
  const free = fitBudget([bl('a', 10, 5, 1), bl('b', 10, null, 2)], null);
  assert.deepEqual(
    free.lines.map((l) => l.status),
    ['FUNDED', 'FUNDED'],
  );
  assert.equal(free.shortfallValue, 0);
  assert.match(free.note, /No reorder budget/);
  const capped = fitBudget([bl('a', 10, 5, 1), bl('b', 10, null, 2)], 40);
  assert.deepEqual(
    capped.lines.map((l) => [l.skuId, l.status, l.fundedQty]),
    [
      ['a', 'TRIMMED', 8],
      ['b', 'COST_UNKNOWN', 0],
    ],
  );
  assert.equal(capped.unknownCost, 1);
  assert.equal(capped.lines[1]!.shortfallValue, null, 'a value that is not known is null, not zero');
  const exact = fitBudget([bl('a', 3, 33.33, 1)], 99.99);
  assert.deepEqual([exact.lines[0]!.status, exact.shortfallValue], ['FUNDED', 0]);
});

test('transfer cost: the franchise cost per unit times the quantity, with the assumption said; not set gives no number', () => {
  const c = transferCost(40, 2.5);
  assert.deepEqual([c.state, c.perUnit, c.total], ['OK', 2.5, 100]);
  assert.match(c.assumption, /no distance data/);
  const n = transferCost(40, null);
  assert.deepEqual([n.state, n.total], ['NOT_SET', null]);
  assert.match(n.assumption, /not set/);
});

test('where expiring stock can go: the branch that can sell the most of it before the date, after its own free stock; none if nobody sells it fast enough', () => {
  const branches = [
    { branchId: 'a', branchName: 'Home', onHand: 100, reserved: 0, dailyDemand: 0.5 },
    { branchId: 'b', branchName: 'Fast', onHand: 10, reserved: 0, dailyDemand: 4 },
    { branchId: 'c', branchName: 'Slow', onHand: 0, reserved: 0, dailyDemand: 0.2 },
  ];
  const t = pickTransferTarget({ branchId: 'a', atRiskQty: 60, daysLeft: 33 }, branches);
  // Fast: 4 x (33 - 3) = 120, less 10 free = 110, capped at the 60 at risk
  assert.deepEqual([t!.toBranchId, t!.quantity], ['b', 60]);
  assert.match(t!.note, /3 days in transit \(assumed\)/);
  const small = pickTransferTarget({ branchId: 'a', atRiskQty: 500, daysLeft: 13 }, branches);
  assert.equal(small!.quantity, 30, '4 x 10 - 10 free');
  assert.equal(pickTransferTarget({ branchId: 'a', atRiskQty: 50, daysLeft: 4 }, branches), null, 'nothing can be sold in the one day left after transit');
  assert.equal(pickTransferTarget({ branchId: 'a', atRiskQty: 50, daysLeft: 30 }, [branches[0]!]), null, 'only its own branch is visible');
});

const returnPayload = (over: Record<string, unknown> = {}) => ({
  skuId: ID,
  branchId: ID,
  billId: ID2,
  billLineId: ID2,
  batchId: ID,
  batchNo: 'B-1',
  expiryDate: '2027-03-31',
  quantity: '12',
  warehouseId: null,
  reason: 'NEAR_EXPIRY_AGREEMENT',
  ...over,
});

test('return payload: a bill line, a batch, a quantity above 0 and a reason of expiry are required; it is always T2 and sized in units (UC-263, UC-269)', () => {
  const def = actionOfKind(KIND_RETURN);
  def.validate(returnPayload());
  assert.equal(def.size(returnPayload()), 12);
  assert.equal(def.tierOf(returnPayload({ quantity: '5000' })), 'T2');
  assert.equal(def.executePermission, 'purchase.return.create');
  refused(() => def.validate(returnPayload({ quantity: '0' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(returnPayload({ billLineId: 'x' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(returnPayload({ reason: 'DEFECTIVE' })), 'AI_PAYLOAD_INVALID'); // the AI proposes only expiry returns
  refused(() => def.validate(returnPayload({ expiryDate: '31-03-2027' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(returnPayload({ batchNo: '' })), 'AI_PAYLOAD_INVALID');
});

const voucherPayload = (over: Record<string, unknown> = {}) => ({
  branchId: ID,
  narration: 'Reclassify a price difference',
  debitAccountCode: '5040',
  creditAccountCode: '2100',
  amount: '500.00',
  reason: 'The supplier confirmed the rate',
  ...over,
});

test('voucher payload: two different accounts, an amount above 0, a narration and a reason; above the limit it is T3 and sized in rupees (UC-269)', () => {
  const def = actionOfKind(KIND_VOUCHER);
  def.validate(voucherPayload());
  assert.equal(def.sizeUnit, 'amount');
  assert.equal(def.tierOf(voucherPayload({ amount: String(VOUCHER_T3_AMOUNT) })), 'T2');
  assert.equal(def.tierOf(voucherPayload({ amount: String(VOUCHER_T3_AMOUNT + 1) })), 'T3');
  assert.equal(def.executePermission, 'finance.voucher.create');
  refused(() => def.validate(voucherPayload({ creditAccountCode: '5040' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(voucherPayload({ amount: '0' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(voucherPayload({ debitAccountCode: 'bad code!' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(voucherPayload({ narration: 'ab' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(voucherPayload({ reason: '' })), 'AI_PAYLOAD_INVALID');
});

const messagePayload = (n = 3, over: Record<string, unknown> = {}) => ({
  branchId: ID,
  name: 'Win back',
  channel: 'SMS',
  purpose: 'PROMOTIONAL',
  body: 'Namaste. Reply STOP to stop.',
  customerIds: Array.from({ length: n }, (_, i) => `0190a000-0000-7000-8000-${String(i + 100).padStart(12, '0')}`),
  campaignDraftId: null,
  ...over,
});

test('message payload: distinct customer ids, a channel, a purpose and a text; a large audience is T3 and sized in people (UC-267, UC-269)', () => {
  const def = actionOfKind(KIND_MESSAGE);
  def.validate(messagePayload());
  assert.equal(def.size(messagePayload(7)), 7);
  assert.equal(def.sizeUnit, 'people');
  assert.equal(def.tierOf(messagePayload(MESSAGE_T3_AUDIENCE)), 'T2');
  assert.equal(def.tierOf(messagePayload(MESSAGE_T3_AUDIENCE + 1)), 'T3');
  assert.equal(def.executePermission, 'crm.greeting.manage');
  refused(() => def.validate(messagePayload(0)), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(messagePayload(501)), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(messagePayload(2, { channel: 'PIGEON' })), 'AI_PAYLOAD_INVALID');
  refused(() => def.validate(messagePayload(2, { body: '' })), 'AI_PAYLOAD_INVALID');
  const dup = messagePayload(2);
  refused(() => def.validate({ ...dup, customerIds: [dup.customerIds[0], dup.customerIds[0]] }), 'AI_PAYLOAD_INVALID');
});
