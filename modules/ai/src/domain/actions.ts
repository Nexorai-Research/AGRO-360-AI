// The action registry (UC-269, UC-383). One entry per thing the AI may DRAFT in another module: the kind of recommendation it comes from, the name of the action (the key of the approval
// token and of the approval policy), a check of the payload, the size of the action (quantity or percent) and its risk tier. Pure. M15 never imports the module that owns the draft: the
// API layer passes in a port per action name. Every action here creates a DRAFT only; a different person still publishes or approves it in the owning module.
import { DomainError, UUID_RE } from '#kernel';

export type ActionTier = 'T2' | 'T3';
export const KIND_REORDER = 'inventory.reorder';
export const KIND_PRICE = 'pricing.revision';
export const KIND_DISCOUNT = 'expiry.discount';
export const KIND_TRANSFER = 'inventory.transfer';
export const ACTION_REQUISITION = 'procurement.requisition.draft';
export const ACTION_PRICE = 'catalogue.price_revision.draft';
export const ACTION_DISCOUNT = 'catalogue.discount.draft';
export const ACTION_TRANSFER = 'inventory.transfer.draft';
export const KIND_RETURN = 'procurement.return';
export const KIND_VOUCHER = 'finance.voucher';
export const KIND_MESSAGE = 'comms.message';
export const ACTION_RETURN = 'procurement.return.draft';
export const ACTION_VOUCHER = 'finance.voucher.draft';
export const ACTION_MESSAGE = 'comms.message.draft';

/** A price change bigger than this (percent) is a T3 action: it needs the owner (or the designated T3 approver) and a second person. */
export const PRICE_T3_PCT = 10;
/** A clearance discount deeper than this (percent) is a T3 action. */
export const DISCOUNT_T3_PCT = 25;
/** An accounting entry above this amount is a T3 action (two people, owner or designated T3 approver). */
export const VOUCHER_T3_AMOUNT = 100_000;
/** A message to more people than this is a T3 action. */
export const MESSAGE_T3_AUDIENCE = 200;

export interface PriceRevisionPayload {
  skuId: string;
  branchId: string;
  /** The customer category the price is for; null = the product's price for everyone. */
  customerCategoryId: string | null;
  /** The published price list the current price comes from (a DRAFT revision of it is made); null = a new list is drafted. */
  priceListId: string | null;
  currentPrice: string;
  newPrice: string;
  mrp: string | null;
  floorPrice: string | null;
  changePct: number;
  reason: string;
}
export interface DiscountPayload {
  skuId: string;
  branchId: string;
  batchId: string;
  batchNo: string;
  expiryDate: string;
  atRiskQty: string;
  discountPct: number;
  currentPrice: string;
  discountedPrice: string;
  cost: string | null;
}
export interface TransferPayload {
  skuId: string;
  fromBranchId: string;
  toBranchId: string;
  quantity: string;
  costPerUnit: string | null;
  estCost: string | null;
  reason: string;
}

export interface ReturnPayload {
  skuId: string;
  branchId: string;
  billId: string;
  billLineId: string;
  batchId: string;
  batchNo: string;
  expiryDate: string;
  quantity: string;
  warehouseId: string | null;
  reason: 'EXPIRED' | 'NEAR_EXPIRY_AGREEMENT';
}
export interface VoucherPayload {
  branchId: string;
  narration: string;
  /** Account codes (not ids): the codes are what a person reads in the chart of accounts. */
  debitAccountCode: string;
  creditAccountCode: string;
  amount: string;
  reason: string;
}
export interface MessagePayload {
  branchId: string;
  name: string;
  channel: 'SMS' | 'WHATSAPP' | 'EMAIL' | 'CALL';
  purpose: string;
  body: string;
  customerIds: string[];
  campaignDraftId: string | null;
}

export interface ActionDef {
  kind: string;
  action: string;
  label: string;
  /** What the size is measured in, for the policy ("above 100 units", "above 10 percent"). */
  sizeUnit: 'units' | 'percent' | 'amount' | 'people';
  /** Where the draft is made and what a person does next. */
  draftIn: string;
  /** The permission the person who executes needs for the owning module (the AI never has more access than the person). */
  executePermission: string | null;
  validate(payload: unknown): void;
  size(payload: unknown): number;
  tierOf(payload: unknown): ActionTier;
}

const bad = (m: string): DomainError => new DomainError('AI_PAYLOAD_INVALID', m);
const rec = (p: unknown): Record<string, unknown> => {
  if (typeof p !== 'object' || p === null || Array.isArray(p)) throw bad('payload must be an object');
  return p as Record<string, unknown>;
};
const uuid = (o: Record<string, unknown>, k: string): string => {
  const v = o[k];
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw bad(`${k}: must be an id`);
  return v;
};
const optUuid = (o: Record<string, unknown>, k: string): string | null => {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw bad(`${k}: must be an id or null`);
  return v;
};
const num = (o: Record<string, unknown>, k: string, opts: { positive?: boolean; max?: number } = {}): number => {
  const v = o[k];
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw bad(`${k}: must be a number`);
  if (opts.positive && !(n > 0)) throw bad(`${k}: must be above 0`);
  if (n > (opts.max ?? 1e12)) throw bad(`${k}: is too large`);
  return n;
};
const optNum = (o: Record<string, unknown>, k: string): number | null => (o[k] === null || o[k] === undefined ? null : num(o, k));

const reorder: ActionDef = {
  kind: KIND_REORDER,
  action: ACTION_REQUISITION,
  label: 'Reorder',
  sizeUnit: 'units',
  draftIn: 'a requisition DRAFT in procurement',
  executePermission: null,
  validate(p) {
    const o = rec(p);
    uuid(o, 'skuId');
    uuid(o, 'branchId');
    num(o, 'quantity', { positive: true, max: 1_000_000 });
    const sup = optUuid(o, 'supplierId');
    void sup;
  },
  size: (p) => Number(rec(p).quantity),
  tierOf: () => 'T2',
};
const price: ActionDef = {
  kind: KIND_PRICE,
  action: ACTION_PRICE,
  label: 'Price change',
  sizeUnit: 'percent',
  draftIn: 'a price-list DRAFT revision in the catalogue',
  executePermission: 'pricing.manage',
  validate(p) {
    const o = rec(p);
    uuid(o, 'skuId');
    uuid(o, 'branchId');
    optUuid(o, 'customerCategoryId');
    optUuid(o, 'priceListId');
    const cur = num(o, 'currentPrice', { positive: true });
    const next = num(o, 'newPrice', { positive: true });
    const mrp = optNum(o, 'mrp');
    const floor = optNum(o, 'floorPrice');
    if (next === cur) throw bad('newPrice: is the same as the current price');
    if (mrp !== null && next > mrp) throw bad(`newPrice: ${next} is above the MRP ${mrp}, the legal ceiling`);
    if (floor !== null && next < floor) throw bad(`newPrice: ${next} is below the floor price ${floor}`);
    num(o, 'changePct');
    if (typeof o.reason !== 'string' || o.reason.length < 3 || o.reason.length > 300) throw bad('reason: 3 to 300 characters');
  },
  size: (p) => Math.abs(Number(rec(p).changePct)),
  tierOf: (p) => (Math.abs(Number(rec(p).changePct)) > PRICE_T3_PCT ? 'T3' : 'T2'),
};
const discount: ActionDef = {
  kind: KIND_DISCOUNT,
  action: ACTION_DISCOUNT,
  label: 'Expiry discount',
  sizeUnit: 'percent',
  draftIn: 'a SPECIAL price-list DRAFT in the catalogue (nobody is assigned and nothing is published)',
  executePermission: 'pricing.manage',
  validate(p) {
    const o = rec(p);
    uuid(o, 'skuId');
    uuid(o, 'branchId');
    uuid(o, 'batchId');
    const pct = num(o, 'discountPct');
    if (!(pct >= 1 && pct <= 60)) throw bad('discountPct: from 1 to 60');
    const cur = num(o, 'currentPrice', { positive: true });
    const next = num(o, 'discountedPrice', { positive: true });
    if (!(next < cur)) throw bad('discountedPrice: must be below the current price');
    const cost = optNum(o, 'cost');
    if (cost !== null && next < cost) throw bad(`discountedPrice: ${next} is below cost ${cost}; a discount never goes below cost`);
    if (typeof o.expiryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.expiryDate)) throw bad('expiryDate: a date');
    num(o, 'atRiskQty', { positive: true, max: 1_000_000 });
  },
  size: (p) => Number(rec(p).discountPct),
  tierOf: (p) => (Number(rec(p).discountPct) > DISCOUNT_T3_PCT ? 'T3' : 'T2'),
};
const transfer: ActionDef = {
  kind: KIND_TRANSFER,
  action: ACTION_TRANSFER,
  label: 'Branch transfer',
  sizeUnit: 'units',
  draftIn: 'a branch transfer DRAFT in inventory (it is submitted, approved and dispatched there by people)',
  executePermission: 'inventory.transfer',
  validate(p) {
    const o = rec(p);
    uuid(o, 'skuId');
    const from = uuid(o, 'fromBranchId');
    const to = uuid(o, 'toBranchId');
    if (from === to) throw bad('toBranchId: must be a different branch');
    num(o, 'quantity', { positive: true, max: 1_000_000 });
    optNum(o, 'costPerUnit');
    optNum(o, 'estCost');
  },
  size: (p) => Number(rec(p).quantity),
  tierOf: () => 'T2',
};

const purchaseReturn: ActionDef = {
  kind: KIND_RETURN,
  action: ACTION_RETURN,
  label: 'Return to supplier',
  sizeUnit: 'units',
  draftIn: 'a purchase return DRAFT in procurement (no stock moves and no debit note is posted until a person posts the draft there)',
  executePermission: 'purchase.return.create',
  validate(p) {
    const o = rec(p);
    uuid(o, 'skuId');
    uuid(o, 'branchId');
    uuid(o, 'billId');
    uuid(o, 'billLineId');
    uuid(o, 'batchId');
    optUuid(o, 'warehouseId');
    num(o, 'quantity', { positive: true, max: 1_000_000 });
    if (o.reason !== 'EXPIRED' && o.reason !== 'NEAR_EXPIRY_AGREEMENT') throw bad('reason: EXPIRED or NEAR_EXPIRY_AGREEMENT');
    if (typeof o.batchNo !== 'string' || o.batchNo.length < 1 || o.batchNo.length > 60) throw bad('batchNo: 1 to 60 characters');
    if (typeof o.expiryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.expiryDate)) throw bad('expiryDate: a date');
  },
  size: (p) => Number(rec(p).quantity),
  tierOf: () => 'T2',
};
const voucher: ActionDef = {
  kind: KIND_VOUCHER,
  action: ACTION_VOUCHER,
  label: 'Accounting entry',
  sizeUnit: 'amount',
  draftIn: 'a journal voucher DRAFT in accounts (nothing is posted to the books until a person posts the voucher there)',
  executePermission: 'finance.voucher.create',
  validate(p) {
    const o = rec(p);
    uuid(o, 'branchId');
    const dr = o.debitAccountCode;
    const cr = o.creditAccountCode;
    if (typeof dr !== 'string' || !/^[0-9A-Za-z.-]{2,20}$/.test(dr)) throw bad('debitAccountCode: an account code');
    if (typeof cr !== 'string' || !/^[0-9A-Za-z.-]{2,20}$/.test(cr)) throw bad('creditAccountCode: an account code');
    if (dr === cr) throw bad('creditAccountCode: must be a different account');
    num(o, 'amount', { positive: true, max: 1e10 });
    if (typeof o.narration !== 'string' || o.narration.length < 3 || o.narration.length > 400) throw bad('narration: 3 to 400 characters');
    if (typeof o.reason !== 'string' || o.reason.length < 3 || o.reason.length > 300) throw bad('reason: 3 to 300 characters');
  },
  size: (p) => Number(rec(p).amount),
  tierOf: (p) => (Number(rec(p).amount) > VOUCHER_T3_AMOUNT ? 'T3' : 'T2'),
};
const message: ActionDef = {
  kind: KIND_MESSAGE,
  action: ACTION_MESSAGE,
  label: 'Customer message',
  sizeUnit: 'people',
  draftIn:
    'a message DRAFT in communications (nothing is queued or sent until a different person queues it there; consent is checked per customer at that moment)',
  executePermission: 'crm.greeting.manage',
  validate(p) {
    const o = rec(p);
    uuid(o, 'branchId');
    optUuid(o, 'campaignDraftId');
    if (typeof o.name !== 'string' || o.name.trim().length < 3 || o.name.length > 80) throw bad('name: 3 to 80 characters');
    if (!['SMS', 'WHATSAPP', 'EMAIL', 'CALL'].includes(String(o.channel))) throw bad('channel: SMS, WHATSAPP, EMAIL or CALL');
    if (typeof o.purpose !== 'string' || o.purpose.length < 2 || o.purpose.length > 40) throw bad('purpose: a consent purpose code');
    if (typeof o.body !== 'string' || o.body.trim().length < 1 || o.body.length > 600) throw bad('body: 1 to 600 characters');
    const ids = o.customerIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 500) throw bad('customerIds: 1 to 500 customers');
    if (!ids.every((x) => typeof x === 'string' && UUID_RE.test(x)) || new Set(ids).size !== ids.length) throw bad('customerIds: distinct ids');
  },
  size: (p) => (Array.isArray(rec(p).customerIds) ? (rec(p).customerIds as unknown[]).length : 0),
  tierOf: (p) => ((Array.isArray(rec(p).customerIds) ? (rec(p).customerIds as unknown[]).length : 0) > MESSAGE_T3_AUDIENCE ? 'T3' : 'T2'),
};

export const ACTIONS: readonly ActionDef[] = [reorder, price, discount, transfer, purchaseReturn, voucher, message];
export const POLICY_ACTION_NAMES: readonly string[] = ACTIONS.map((a) => a.action);
export const RECOMMENDATION_KINDS: readonly string[] = ACTIONS.map((a) => a.kind);
export const actionOfKind = (kind: string): ActionDef => {
  const a = ACTIONS.find((x) => x.kind === kind);
  if (!a) throw new DomainError('AI_ACTION_UNKNOWN', `no action is registered for ${kind}`);
  return a;
};
export const actionByName = (action: string): ActionDef | undefined => ACTIONS.find((x) => x.action === action);

/** The policy a franchise set for an action, reduced to what decides on a second approver. */
export interface SecondApproverRule {
  requireSecondApprover: boolean;
  secondApproverAbove: number | null;
}
/** UC-383: a T3 action always needs two people; any action does when the policy asks for it, or when it is bigger than the policy's limit. */
export function needsSecondApprover(tier: string, rule: SecondApproverRule, size: number): boolean {
  return tier === 'T3' || rule.requireSecondApprover || (rule.secondApproverAbove !== null && size > rule.secondApproverAbove);
}

/** Who may approve a tier at a branch (UC-269): the designated people when there are any, else the permission for the tier. A pure decision so it can be tested without a database. */
export function mayApprove(a: { tier: string; designated: readonly string[]; actorId: string; perms: readonly string[] | undefined }): {
  ok: boolean;
  why: string | null;
} {
  if (a.designated.length > 0)
    return a.designated.includes(a.actorId)
      ? { ok: true, why: null }
      : { ok: false, why: `only the people designated to approve ${a.tier} actions at this branch may approve this` };
  if (a.tier === 'T3' && !a.perms?.includes('ai.governance.manage'))
    return { ok: false, why: 'a T3 action (regulated, large or sensitive) needs the owner, or an approver designated for T3' };
  return { ok: true, why: null };
}
