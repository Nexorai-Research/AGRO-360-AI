// M15 package A: the AI actions beyond the reorder draft. A price change (UC-262), an expiry discount and a branch transfer (UC-263, UC-386) and a basket of reorders (UC-253) become
// RECOMMENDATIONS; a person approves the exact payload (one or two people, the designated approver of the tier: UC-269, UC-383) and executing creates a DRAFT in the module that owns the
// record: a price-list DRAFT in M04, a transfer DRAFT in M05, a requisition DRAFT in M06. The AI publishes, posts, dispatches and orders nothing; a different person still takes the draft on
// in its own module. Thin adapter over #ai: the tenant comes only from the token and every other module is read through its public port.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { draftPriceChange, priceFor } from '#catalogue';
import { listCategories } from '#customer';
import { branchStockDemand, draftBranchTransfer, expiryExposure, demandSeries } from '#inventory';
import { createReturnDraft, createRequisition, findReturnableBillLine } from '#procurement';
import { createMessageDraft } from '#comms';
import { aiVoucherAccountsUsable, draftJournalVoucher } from '#finance';
import {
  ACTION_DISCOUNT,
  ACTION_MESSAGE,
  ACTION_PRICE,
  ACTION_REQUISITION,
  ACTION_RETURN,
  ACTION_TRANSFER,
  ACTION_VOUCHER,
  KIND_DISCOUNT,
  KIND_MESSAGE,
  KIND_PRICE,
  KIND_RETURN,
  KIND_TRANSFER,
  KIND_VOUCHER,
  MODEL_VERSION,
  actionOfKind,
  approveRecommendation,
  assertAiAllowed,
  assessExpiry,
  cosigners,
  crossBranch,
  designatedFor,
  executeRecommendation,
  getActionSetting,
  getCampaignDraft,
  getPolicy,
  getRecommendation,
  getSetting,
  listDesignatedApprovers,
  logInvocation,
  mayApprove,
  needsSecondApprover,
  pickTransferTarget,
  priceHistory,
  setDesignatedApprovers,
  storeRecommendation,
  suggestPrice,
  transferCost,
  updateActionSetting,
} from '#ai';
import type {
  DiscountPayload,
  DraftPorts,
  ExpiryRisk,
  MessagePayload,
  PriceRevisionPayload,
  Recommendation,
  ReorderPayload,
  ReturnPayload,
  TransferPayload,
  TransferTarget,
  VoucherPayload,
} from '#ai';
import { checkMarketingText } from '#ai';
import { marketingFacts } from './ai-marketing.ts';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { planReorderBasket, proposeBasket } from './ai-reorder-plan.ts';
import type { Who } from './ai-scan.ts';
import { AI_SECRET, PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const idOf = (b: Record<string, unknown>, k: string): string => {
  const v = b[k];
  if (typeof v !== 'string' || !UUID.test(v)) throw bad(k, 'is required (an id)');
  return v;
};
const optId = (b: Record<string, unknown>, k: string): string | null => {
  const v = b[k];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !UUID.test(v)) throw bad(k, 'must be an id');
  return v;
};
const r2 = (n: number): number => Math.round(n * 100) / 100;
const money = (n: number): string => r2(n).toFixed(2);
/** The lowest price that keeps the floor margin on the selling price: cost / (1 - floor), rounded up to the paisa (the same rule as the price engine). */
const floorOf = (cost: number, floorPct: number | null): number => Math.ceil((cost / (1 - (floorPct ?? 0) / 100)) * 100 - 1e-9) / 100;

interface Check {
  name: string;
  ok: boolean;
  detail: string;
  /** A failed hard check stops execution; a soft one is a warning for the person. */
  hard: boolean;
}

@Controller()
export class AiActionsController extends CrmBase {
  private readonly secret: string | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(AI_SECRET) secret: string | null) {
    super(pool);
    this.secret = secret;
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private key(): string {
    if (!this.secret) throw new DomainError('AI_NOT_CONFIGURED', 'approving or running an AI action needs AI_APPROVAL_SECRET (32+ characters) on the server');
    return this.secret;
  }
  private stock(req: AuthedRequest) {
    return { canSeeValue: this.has(req, 'inventory.value.view'), scope: this.scope(req) };
  }
  private who(req: AuthedRequest): Who {
    return {
      perms: req.subject!.permissions ?? [],
      scope: this.scope(req),
      roles: req.subject!.roles,
      userId: req.subject!.directoryUserId ?? req.subject!.userId,
    };
  }
  private need(req: AuthedRequest, ...codes: string[]): void {
    for (const c of codes) if (!this.has(req, c)) throw new DomainError('FORBIDDEN', `this needs the permission ${c}`);
  }
  private inScope(req: AuthedRequest, branchId: string): boolean {
    const s = this.scope(req);
    return s.length === 0 || s.includes(branchId);
  }

  // ---- UC-262 pricing: per customer category, a proposal, the history ---------------------------------------------------------------------------------------
  /** The rules-only price advice for one product at one branch and (optionally) one customer category. */
  private async advise(tx: Tx, req: AuthedRequest, skuId: string, branchId: string, categoryId: string | null) {
    const [p, s, set] = await Promise.all([
      priceFor(tx, { skuId, branchId, ...(categoryId ? { customerCategoryId: categoryId } : {}) }),
      demandSeries(tx, { canSeeValue: true, scope: this.scope(req) }, { skuId, branchId, periods: 8, periodDays: 7 }),
      getSetting(tx),
    ]);
    const sum = (a: number[]): number => a.reduce((x, y) => x + y, 0);
    const out = suggestPrice({
      price: Number(p.price),
      mrp: p.mrp === null ? null : Number(p.mrp),
      cost: s.avgCost === null ? null : Number(s.avgCost),
      locked: p.locked,
      floorMarginPct: set.minMarginPct,
      units4w: sum(s.history.slice(4)),
      unitsPrev4w: sum(s.history.slice(0, 4)),
      onHand: Number(s.onHand),
    });
    return { p, out, cost: s.avgCost === null ? null : Number(s.avgCost), floorMarginPct: set.minMarginPct };
  }

  /** UC-262: advice for each customer category (the price each category pays now, and what the rules would change). Rules only; nothing is changed. */
  @Get('ai/pricing/categories')
  @RequirePermission('ai.assistant.use')
  pricingByCategory(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'pricing.manage', 'inventory.value.view');
    const f = singleValued<{ product?: string; branch?: string }>(q, ['product', 'branch']);
    const skuId = idOf({ product: f.product }, 'product');
    const branchId = idOf({ branch: f.branch }, 'branch');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.price_advice');
      const cats = [
        { id: null as string | null, name: 'Everyone (the default price)' },
        ...(await listCategories(tx)).filter((c) => c.status === 'ACTIVE').map((c) => ({ id: c.id as string | null, name: c.name })),
      ];
      const items = [];
      for (const c of cats) {
        try {
          const a = await this.advise(tx, req, skuId, branchId, c.id);
          items.push({
            categoryId: c.id,
            category: c.name,
            price: a.p.price,
            source: a.p.source,
            priceListCode: a.p.priceListCode,
            priceListId: a.p.priceListId,
            suggestion: a.out,
          });
        } catch (e) {
          if (e instanceof DomainError && e.code === 'PRICE_NOT_FOUND')
            return { items, note: 'This product has no price in force.', modelVersion: MODEL_VERSION };
          throw e;
        }
      }
      const out = {
        items,
        assumptions: [
          "Demand signals (sales of the last 4 weeks against the 4 before) are the branch's, not the category's: the sales ledger does not split a product's sales by customer category, so every category gets the same demand signal.",
          'The MRP ceiling, the franchise floor margin and fixed (subsidized) prices apply to every category.',
        ],
      };
      await logInvocation(tx, {
        tool: 'ai.price_advice',
        outcome: 'OK',
        input: f,
        output: { categories: items.length },
        summary: `price advice for ${items.length} categories`,
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  /** Stores a price proposal as a recommendation (T2, or T3 when the change is above 10 percent). Nothing is changed. */
  @Post('ai/recommendations/price-revision')
  @RequirePermission('ai.assistant.use')
  proposePrice(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'pricing.manage', 'inventory.value.view');
    const b = obj(body);
    const skuId = idOf(b, 'product');
    const branchId = idOf(b, 'branch');
    const categoryId = optId(b, 'customerCategory');
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.price_revision');
      const a = await this.advise(tx, req, skuId, branchId, categoryId);
      if (a.out.state !== 'OK' || a.out.suggestedPrice === null)
        throw new DomainError('NO_RECOMMENDATION', a.out.state === 'OK' ? a.out.note : 'no price change can be proposed: ' + a.out.note, {
          state: a.out.state,
          reason: a.out.reason,
        });
      const cur = Number(a.p.price);
      const payload: PriceRevisionPayload = {
        skuId,
        branchId,
        customerCategoryId: categoryId,
        priceListId: a.p.source === 'CATEGORY_LIST' || a.p.source === 'CUSTOMER_LIST' ? a.p.priceListId : null,
        currentPrice: money(cur),
        newPrice: money(a.out.suggestedPrice),
        mrp: a.out.mrp === null ? null : money(a.out.mrp),
        floorPrice: a.out.floorPrice === null ? null : money(a.out.floorPrice),
        changePct: r2(((a.out.suggestedPrice - cur) / cur) * 100),
        reason: a.out.note.slice(0, 300),
      };
      return storeRecommendation(tx, {
        kind: KIND_PRICE,
        branchId,
        subjectRef: `${skuId}:${categoryId ?? 'all'}`,
        tool: 'ai.price_revision',
        payload: { ...payload },
        evidence: [
          { source: 'catalogue.priceFor', price: a.p.price, listCode: a.p.priceListCode, resolvedBy: a.p.source },
          { source: 'inventory.avg_cost', cost: a.cost },
          { reason: a.out.reason, mustFix: a.out.mustFix, assumptions: a.out.assumptions },
        ],
      });
    });
  }

  /** UC-262: every price and discount proposal for a product with what became of it. */
  @Get('ai/pricing/history')
  @RequirePermission('ai.recommendation.view')
  pricingHistory(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'pricing.manage');
    const f = singleValued<{ product?: string; branch?: string; limit?: string }>(q, ['product', 'branch', 'limit']);
    const skuId = idOf({ product: f.product }, 'product');
    return this.read(req, async (tx) => ({
      items: await priceHistory(tx, { skuId, branchId: f.branch, limit: f.limit ? Number(f.limit) : undefined }, this.scope(req)),
    }));
  }

  // ---- UC-263 expiry plan: margin, discount, transfer target ------------------------------------------------------------------------------------------------
  private async expiryPlan(tx: Tx, req: AuthedRequest, branchId: string | undefined, withinDays: number | undefined) {
    const canValue = this.has(req, 'inventory.value.view');
    const e = await expiryExposure(tx, { canSeeValue: canValue, scope: this.scope(req) }, { branchId, withinDays });
    const set = await getSetting(tx);
    const floor = set.minMarginPct ?? 0;
    const byBranch = new Map<string, typeof e.items>();
    for (const i of e.items) byBranch.set(i.branchId, [...(byBranch.get(i.branchId) ?? []), i]);
    const out: (ExpiryRisk & {
      currentPrice: string | null;
      discountedPrice: string | null;
      marginPct: number | null;
      locked: boolean;
      transfer: TransferTarget | null;
      returnNote: string | null;
      purchaseReturn: { billId: string; billNumber: string | null; supplierName: string; quantity: string; openOnBill: string } | null;
    })[] = [];
    const stockCache = new Map<string, Awaited<ReturnType<typeof branchStockDemand>>>();
    for (const [bid, items] of byBranch) {
      const facts = new Map<string, { price: number | null; cost: number | null; locked: boolean }>();
      for (const sku of new Set(items.map((i) => i.skuId))) {
        let price: number | null = null;
        let locked = false;
        try {
          const p = await priceFor(tx, { skuId: sku, branchId: bid });
          price = Number(p.price);
          locked = p.locked;
        } catch (err) {
          if (!(err instanceof DomainError && err.code === 'PRICE_NOT_FOUND')) throw err;
        }
        const w = items.filter((i) => i.skuId === sku && i.unitCost !== null);
        const qty = w.reduce((s, i) => s + i.qty, 0);
        const cost = w.length && qty > 0 ? w.reduce((s, i) => s + i.qty * (i.unitCost as number), 0) / qty : null;
        facts.set(sku, { price, cost, locked });
      }
      const margin = (sku: string): number | null => {
        const f = facts.get(sku)!;
        if (f.locked) return 0;
        if (f.price === null || f.cost === null || !(f.price > 0)) return null;
        return Math.max(0, ((f.price - f.cost) / f.price) * 100 - floor);
      };
      for (const r of assessExpiry(items, { marginPct: margin })) {
        const f = facts.get(r.skuId)!;
        let transfer: TransferTarget | null = null;
        let returnNote: string | null = null;
        let purchaseReturn: (typeof out)[number]['purchaseReturn'] = null;
        if (r.action === 'RETURN_OR_TRANSFER' && r.atRiskQty >= 1) {
          if (!stockCache.has(r.skuId)) stockCache.set(r.skuId, await branchStockDemand(tx, this.stock(req), r.skuId));
          transfer = pickTransferTarget(r, stockCache.get(r.skuId)!.branches);
          if (!this.has(req, 'purchase.view')) {
            returnNote = 'A return to the supplier can be drafted for this batch; seeing the bill needs the permission purchase.view.';
          } else {
            const line = await findReturnableBillLine(tx, { skuId: r.skuId, branchId: r.branchId, batchId: r.batchId }, this.scope(req));
            const qty = line ? Math.min(Math.floor(r.atRiskQty), Math.floor(Number(line.open))) : 0;
            if (line && qty >= 1) {
              purchaseReturn = {
                billId: line.billId,
                billNumber: line.billNumber,
                supplierName: line.supplierName,
                quantity: String(qty),
                openOnBill: line.open,
              };
              returnNote = `A purchase return DRAFT of ${qty} can be proposed against bill ${line.billNumber ?? line.billId.slice(0, 8)} of ${line.supplierName}. Nothing moves until a person posts the draft in procurement.`;
            } else {
              returnNote =
                'No posted purchase bill with quantity still open was found for this batch, so no return draft can be proposed (stock received without a bill, or already returned).';
            }
          }
        }
        const discounted = r.discountPct !== null && f.price !== null ? r2(f.price * (1 - r.discountPct / 100)) : null;
        out.push({
          ...r,
          currentPrice: f.price === null ? null : money(f.price),
          discountedPrice: discounted === null ? null : money(discounted),
          marginPct: f.price !== null && f.cost !== null && f.price > 0 ? r2(((f.price - f.cost) / f.price) * 100) : null,
          locked: f.locked,
          transfer,
          returnNote,
          purchaseReturn,
          note: f.locked ? 'This product has a fixed (subsidized) price, so it cannot be discounted. ' + r.note : r.note,
        });
      }
    }
    return { asOf: e.asOf, items: out, floorMarginPct: set.minMarginPct };
  }

  /** UC-263: the expiry risk with the margin from the price list and the stock cost, the discount sized to it, and the branch that can sell the stock instead. */
  @Get('ai/stock/expiry-plan')
  @RequirePermission('ai.assistant.use')
  expiryPlanRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view');
    const f = singleValued<{ branch?: string; withinDays?: string }>(q, ['branch', 'withinDays']);
    const within = f.withinDays === undefined ? undefined : Number(f.withinDays);
    if (within !== undefined && (!Number.isInteger(within) || within < 1 || within > 730)) throw bad('withinDays', 'must be a whole number from 1 to 730');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.expiry_plan');
      const p = await this.expiryPlan(tx, req, f.branch, within);
      await logInvocation(tx, {
        tool: 'ai.expiry_plan',
        outcome: 'OK',
        input: f,
        output: { items: p.items.length },
        summary: `${p.items.length} batches planned`,
      });
      return {
        ...p,
        costKnown: this.has(req, 'inventory.value.view'),
        assumptions: [
          'The margin is the price in force today less the stock-weighted cost at the branch, less the franchise floor margin; a discount never goes below it. Without inventory.value.view the cost is hidden and the discount stays capped at 10%.',
          'A discount is drafted as a price list for the product (price lists are per product, not per batch), so it applies to all stock of the product while it is in force.',
        ],
        modelVersion: MODEL_VERSION,
      };
    });
  }

  private async batchItem(tx: Tx, req: AuthedRequest, b: Record<string, unknown>) {
    const batchId = idOf(b, 'batch');
    const branchId = idOf(b, 'branch');
    const plan = await this.expiryPlan(tx, req, branchId, 730);
    const it = plan.items.find((i) => i.batchId === batchId && i.branchId === branchId);
    if (!it) throw new DomainError('NOT_FOUND', 'that batch has no stock at risk at this branch');
    return it;
  }

  /** Stores an expiry discount as a recommendation. The discount never goes below cost; the cost must be known (inventory.value.view). */
  @Post('ai/recommendations/expiry-discount')
  @RequirePermission('ai.assistant.use')
  proposeDiscount(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'pricing.manage', 'inventory.value.view', 'inventory.view');
    const b = obj(body);
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.expiry_discount');
      const it = await this.batchItem(tx, req, b);
      if (it.action !== 'DISCOUNT' || it.discountPct === null || it.discountedPrice === null || it.currentPrice === null)
        throw new DomainError('NO_RECOMMENDATION', 'a discount is not advised for this batch: ' + it.note, { action: it.action });
      if (it.atRiskValue === null)
        throw new DomainError('NO_RECOMMENDATION', 'the cost of this stock is not known, so a discount cannot be checked against it');
      const cost = it.atRiskValue / it.atRiskQty;
      const payload: DiscountPayload = {
        skuId: it.skuId,
        branchId: it.branchId,
        batchId: it.batchId,
        batchNo: it.batchNo,
        expiryDate: it.expiryDate,
        atRiskQty: String(it.atRiskQty),
        discountPct: it.discountPct,
        currentPrice: it.currentPrice,
        discountedPrice: it.discountedPrice,
        cost: cost.toFixed(4),
      };
      return storeRecommendation(tx, {
        kind: KIND_DISCOUNT,
        branchId: it.branchId,
        subjectRef: `${it.skuId}:${it.batchId}`,
        tool: 'ai.expiry_discount',
        payload: { ...payload },
        ttlHours: Math.max(1, Math.min(24, it.daysLeft * 24)),
        evidence: [
          { source: 'inventory.expiry', daysLeft: it.daysLeft, expectedSold: it.expectedSold, atRiskQty: it.atRiskQty, severity: it.severity },
          { source: 'catalogue.priceFor', price: it.currentPrice, marginPct: it.marginPct },
          { note: it.note },
        ],
      });
    });
  }

  /** Stores a transfer of expiring stock to the branch that can sell it before the date. */
  @Post('ai/recommendations/expiry-transfer')
  @RequirePermission('ai.assistant.use')
  proposeExpiryTransfer(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.view');
    const b = obj(body);
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.transfer');
      const it = await this.batchItem(tx, req, b);
      if (!it.transfer)
        throw new DomainError('NO_RECOMMENDATION', 'no branch you can see sells this fast enough to take the stock: ' + (it.returnNote ?? it.note));
      const set = await getActionSetting(tx);
      const cost = transferCost(it.transfer.quantity, set.transferCostPerUnit);
      const payload: TransferPayload = {
        skuId: it.skuId,
        fromBranchId: it.branchId,
        toBranchId: it.transfer.toBranchId,
        quantity: String(it.transfer.quantity),
        costPerUnit: cost.perUnit === null ? null : String(cost.perUnit),
        estCost: cost.total === null ? null : money(cost.total),
        reason: `Batch ${it.batchNo} expires on ${it.expiryDate}. ${it.transfer.note}`.slice(0, 300),
      };
      return storeRecommendation(tx, {
        kind: KIND_TRANSFER,
        branchId: it.branchId,
        subjectRef: `${it.skuId}:${it.branchId}:${it.transfer.toBranchId}`,
        tool: 'ai.transfer',
        payload: { ...payload },
        evidence: [
          { source: 'inventory.expiry', daysLeft: it.daysLeft, atRiskQty: it.atRiskQty },
          { transferCost: cost.assumption },
          { target: it.transfer.note },
        ],
      });
    });
  }

  /** UC-263 / UC-269: stores a purchase-return DRAFT proposal for expiring stock, against the posted bill the batch was bought on. Nothing moves; a person still posts the draft in procurement. */
  @Post('ai/recommendations/expiry-return')
  @RequirePermission('ai.assistant.use')
  proposeExpiryReturn(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.view', 'purchase.view', 'purchase.return.create');
    const b = obj(body);
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.expiry_return');
      const it = await this.batchItem(tx, req, b);
      if (it.action !== 'RETURN_OR_TRANSFER')
        throw new DomainError('NO_RECOMMENDATION', 'a return to the supplier is not advised for this batch: ' + it.note, { action: it.action });
      const line = await findReturnableBillLine(tx, { skuId: it.skuId, branchId: it.branchId, batchId: it.batchId }, this.scope(req));
      const qty = line ? Math.min(Math.floor(it.atRiskQty), Math.floor(Number(line.open))) : 0;
      if (!line || qty < 1)
        throw new DomainError(
          'NO_RECOMMENDATION',
          'no posted purchase bill with quantity still open was found for this batch, so there is nothing to draft a return against',
        );
      const payload: ReturnPayload = {
        skuId: it.skuId,
        branchId: it.branchId,
        billId: line.billId,
        billLineId: line.billLineId,
        batchId: it.batchId,
        batchNo: it.batchNo,
        expiryDate: it.expiryDate,
        quantity: String(qty),
        warehouseId: line.warehouseId,
        reason: it.daysLeft <= 0 ? 'EXPIRED' : 'NEAR_EXPIRY_AGREEMENT',
      };
      return storeRecommendation(tx, {
        kind: KIND_RETURN,
        branchId: it.branchId,
        subjectRef: `${it.skuId}:${it.batchId}`,
        tool: 'ai.expiry_return',
        payload: { ...payload },
        ttlHours: Math.max(1, Math.min(24, it.daysLeft * 24)),
        evidence: [
          { source: 'inventory.expiry', daysLeft: it.daysLeft, expectedSold: it.expectedSold, atRiskQty: it.atRiskQty, severity: it.severity },
          { source: 'procurement.bill', billNumber: line.billNumber, supplier: line.supplierName, openOnBill: line.open },
          { note: it.note },
        ],
      });
    });
  }

  // ---- UC-269 an accounting entry as a draft voucher ---------------------------------------------------------------------------------------------------------
  /**
   * Stores an accounting entry (one debit account, one credit account, one amount) as a recommendation. The AI decides nothing here: the accounts, the amount and the reason come from the
   * person; M15 adds the approval (one or two people, T3 above the amount limit), the check that the accounts are active, and the audit. Executing creates a journal voucher DRAFT in M10.
   */
  @Post('ai/recommendations/accounting-entry')
  @RequirePermission('ai.assistant.use')
  proposeAccountingEntry(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'finance.voucher.create');
    const b = obj(body);
    const branchId = idOf(b, 'branch');
    if (!this.inScope(req, branchId)) throw new DomainError('FORBIDDEN', 'this branch is outside your access');
    const payload: VoucherPayload = {
      branchId,
      debitAccountCode: String(b.debitAccount ?? ''),
      creditAccountCode: String(b.creditAccount ?? ''),
      amount: String(b.amount ?? ''),
      narration: String(b.narration ?? ''),
      reason: String(b.reason ?? ''),
    };
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.accounting_entry');
      const usable = await aiVoucherAccountsUsable(tx, payload.debitAccountCode, payload.creditAccountCode);
      if (!usable.ok) throw bad('debitAccount', usable.detail);
      return storeRecommendation(tx, {
        kind: KIND_VOUCHER,
        branchId,
        subjectRef: `${payload.debitAccountCode}:${payload.creditAccountCode}:${payload.amount}`,
        tool: 'ai.accounting_entry',
        payload: { ...payload },
        evidence: [
          { source: 'person', note: 'The accounts, the amount and the reason were entered by a person; the AI does not decide what to book.' },
          { accounts: usable.detail },
        ],
      });
    });
  }

  // ---- UC-267 / UC-269 a customer message as a draft -----------------------------------------------------------------------------------------------------------
  /** Stores a message to the customers of an APPROVED campaign draft (UC-260) as a recommendation. Their consent was checked again when the campaign draft was approved. */
  @Post('ai/recommendations/campaign-message')
  @RequirePermission('ai.assistant.use')
  proposeCampaignMessage(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'customer.view', 'crm.greeting.manage');
    const b = obj(body);
    const campaignId = idOf(b, 'campaignDraft');
    const branchId = idOf(b, 'branch');
    if (!this.inScope(req, branchId)) throw new DomainError('FORBIDDEN', 'this branch is outside your access');
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.campaign_message');
      const c = await getCampaignDraft(tx, campaignId);
      if (c.status !== 'APPROVED' || !c.approvedIds || c.approvedIds.length === 0)
        throw new DomainError('NO_RECOMMENDATION', 'only an approved campaign draft with people who still consent can be turned into a message');
      // UC-267: the text is a fixed template filled from data (or the person's own wording), and either way it must pass the promotional rules: opt-out line, channel length, no claims,
      // no offers, no figures that are not on the price list. Sending stays in communications.
      const channel = c.channel as MessagePayload['channel'];
      let text: string;
      let allowed: string[] = [];
      let must: string[] = [];
      if (typeof b.body === 'string' && b.body.trim()) text = b.body.trim();
      else {
        const f = await marketingFacts(tx, {
          template: b.template,
          language: b.language,
          product: b.product,
          shop: b.shop,
          channel,
          branchId,
          branchScope: this.scope(req),
        });
        text = f.composed.text;
        allowed = f.composed.allowedNumbers;
        must = f.composed.mustContain;
      }
      const problems = checkMarketingText(text, { channel, allowedNumbers: allowed, mustContain: must });
      if (problems.length)
        throw new DomainError('VALIDATION_FAILED', `body: ${problems.map((p) => p.message).join('; ')}`, {
          errors: problems.map((p) => ({ field: 'body', message: p.message })),
        });
      const payload: MessagePayload = {
        branchId,
        name: c.name.slice(0, 80),
        channel,
        purpose: 'PROMOTIONAL',
        body: text,
        customerIds: c.approvedIds,
        campaignDraftId: c.id,
      };
      return storeRecommendation(tx, {
        kind: KIND_MESSAGE,
        branchId,
        subjectRef: c.id,
        tool: 'ai.campaign_message',
        payload: { ...payload },
        evidence: [{ source: 'ai.campaign_draft', status: c.status, audience: c.approvedIds.length, consentCheckedAtApproval: true }],
      });
    });
  }

  // ---- UC-386 cross-branch: cost, a transfer proposal ---------------------------------------------------------------------------------------------------
  /** The transfer suggestions of GET /ai/branches/compare with what each move costs (the franchise's cost per unit; there is no distance data between branches). */
  @Get('ai/branches/transfer-plan')
  @RequirePermission('ai.assistant.use')
  transferPlan(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view');
    const f = singleValued<{ product?: string }>(q, ['product']);
    const skuId = idOf({ product: f.product }, 'product');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.transfer_plan');
      const d = await branchStockDemand(tx, this.stock(req), skuId);
      const cmp = crossBranch(d.branches);
      const set = await getActionSetting(tx);
      const transfers = cmp.transfers.map((t) => ({ ...t, cost: transferCost(t.quantity, set.transferCostPerUnit) }));
      await logInvocation(tx, {
        tool: 'ai.transfer_plan',
        outcome: 'OK',
        input: f,
        output: { transfers: transfers.length },
        summary: `${transfers.length} transfers costed`,
      });
      return {
        ...cmp,
        transfers,
        costPerUnit: set.transferCostPerUnit,
        distance: 'NOT_AVAILABLE',
        note: 'Other franchises are not compared: that needs a privacy review and is not built.',
        asOf: d.asOf,
        modelVersion: MODEL_VERSION,
      };
    });
  }

  /** Stores a branch transfer proposal that matches a suggestion of the plan (from, to, quantity at most the suggested one). */
  @Post('ai/recommendations/transfer')
  @RequirePermission('ai.assistant.use')
  proposeTransfer(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.view');
    const b = obj(body);
    const skuId = idOf(b, 'product');
    const from = idOf(b, 'fromBranch');
    const to = idOf(b, 'toBranch');
    const wanted = b.quantity === undefined || b.quantity === null ? null : Number(b.quantity);
    if (wanted !== null && (!Number.isFinite(wanted) || wanted <= 0)) throw bad('quantity', 'must be a number above 0');
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.transfer');
      const d = await branchStockDemand(tx, this.stock(req), skuId);
      const t = crossBranch(d.branches).transfers.find((x) => x.fromBranchId === from && x.toBranchId === to);
      if (!t) throw new DomainError('NO_RECOMMENDATION', 'the branch comparison does not suggest this transfer now (see /ai/branches/transfer-plan)');
      const qty = wanted === null ? t.quantity : Math.min(Math.floor(wanted), t.quantity);
      if (qty < 1) throw bad('quantity', 'must be at least 1');
      const set = await getActionSetting(tx);
      const cost = transferCost(qty, set.transferCostPerUnit);
      const payload: TransferPayload = {
        skuId,
        fromBranchId: from,
        toBranchId: to,
        quantity: String(qty),
        costPerUnit: cost.perUnit === null ? null : String(cost.perUnit),
        estCost: cost.total === null ? null : money(cost.total),
        reason: t.reason.slice(0, 300),
      };
      return storeRecommendation(tx, {
        kind: KIND_TRANSFER,
        branchId: from,
        subjectRef: `${skuId}:${from}:${to}`,
        tool: 'ai.transfer',
        payload: { ...payload },
        evidence: [{ source: 'inventory.branch_stock', asOf: d.asOf }, { transferCost: cost.assumption }, { reason: t.reason }],
      });
    });
  }

  // ---- UC-253 reorder basket ------------------------------------------------------------------------------------------------------------------------------
  /** The basket of reorders for a branch: shelf life, supplier, the budget and the shortfall. Stores nothing. */
  @Get('ai/reorder/basket')
  @RequirePermission('ai.assistant.use')
  basket(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'purchase.view');
    const f = singleValued<{ branch?: string; horizonDays?: string }>(q, ['branch', 'horizonDays']);
    const branchId = idOf({ branch: f.branch }, 'branch');
    const horizon = f.horizonDays === undefined ? undefined : Number(f.horizonDays);
    if (horizon !== undefined && (!Number.isInteger(horizon) || horizon < 1 || horizon > 120)) throw bad('horizonDays', 'must be a whole number from 1 to 120');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.reorder_basket');
      const plan = await planReorderBasket(tx, this.who(req), branchId, horizon === undefined ? {} : { horizonDays: horizon });
      await logInvocation(tx, {
        tool: 'ai.reorder_basket',
        outcome: 'OK',
        input: f,
        output: { lines: plan.lines.length, budget: plan.basket.budget },
        summary: `${plan.lines.length} reorder lines`,
      });
      return { ...plan, modelVersion: MODEL_VERSION };
    });
  }
  /** Stores the funded lines of the basket as reorder recommendations (T2). Nothing is ordered; a person approves each one. */
  @Post('ai/reorder/basket')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  proposeBasketRoute(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.view', 'purchase.view');
    const branchId = idOf(obj(body), 'branch');
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      await assertAiAllowed(tx, 'ai.reorder_basket');
      const plan = await planReorderBasket(tx, this.who(req), branchId);
      const r = await proposeBasket(tx, plan);
      return { ...r, basket: plan.basket, skipped: plan.skipped, modelVersion: MODEL_VERSION };
    });
  }

  // ---- settings and designated approvers -----------------------------------------------------------------------------------------------------------------
  @Get('ai/action-settings')
  @RequirePermission('ai.governance.manage')
  actionSettings(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getActionSetting(tx));
  }
  @Put('ai/action-settings')
  @RequirePermission('ai.governance.manage')
  putActionSettings(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'ai.action_setting.update', (tx) => updateActionSetting(tx, this.clean(b), v), { v });
  }
  @Get('ai/approvers')
  @RequirePermission('ai.governance.manage')
  approvers(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string }>(q, ['branch']);
    return this.read(req, async (tx) => ({ items: await listDesignatedApprovers(tx, f.branch) }));
  }
  @Put('ai/approvers')
  @RequirePermission('ai.governance.manage')
  putApprovers(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(req, res, 'ai.approvers.set', (tx) => setDesignatedApprovers(tx, b.branch, b.tier, b.users));
  }

  // ---- one recommendation: who has to approve, dry run, approve, execute --------------------------------------------------------------------------
  private async detail(tx: Tx, req: AuthedRequest, rec: Recommendation) {
    const def = actionOfKind(rec.kind);
    const policy = await getPolicy(tx, def.action);
    const size = def.size(rec.payload);
    const second = needsSecondApprover(rec.tier, policy, size);
    const designated = await designatedFor(tx, rec.branchId, rec.tier);
    const so_far = await cosigners(tx, rec.id, rec.payloadHash);
    const actor = req.subject!.userId;
    const dir = req.subject!.directoryUserId ?? actor;
    const m = mayApprove({ tier: rec.tier, designated, actorId: dir, perms: req.subject!.permissions });
    return {
      action: def.action,
      label: def.label,
      draftIn: def.draftIn,
      tier: rec.tier,
      size,
      sizeUnit: def.sizeUnit,
      needsSecondApprover: second,
      approvedBy: so_far,
      designatedApprovers: designated,
      youMayApprove: m.ok && !so_far.includes(actor),
      whyNot: m.ok ? (so_far.includes(actor) ? 'you already approved this payload; a different person has to approve it too' : null) : m.why,
      policy,
    };
  }
  @Get('ai/actions/:id')
  @RequirePermission('ai.recommendation.view')
  actionOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      const rec = await getRecommendation(tx, id, this.scope(req));
      return { recommendation: rec, approval: await this.detail(tx, req, rec) };
    });
  }

  private async checks(tx: Tx, req: AuthedRequest, rec: Recommendation): Promise<Check[]> {
    const c: Check[] = [
      { name: 'status', ok: ['PRESENTED', 'ACCEPTED'].includes(rec.status), detail: 'recommendation is ' + rec.status, hard: true },
      { name: 'not expired', ok: new Date(rec.expiresAt).getTime() > Date.now(), detail: 'expires ' + rec.expiresAt, hard: true },
    ];
    if (rec.kind === KIND_PRICE) {
      const p = rec.payload as unknown as PriceRevisionPayload;
      let cur;
      try {
        cur = await this.advise(tx, req, p.skuId, p.branchId, p.customerCategoryId);
      } catch (e) {
        if (e instanceof DomainError && e.code === 'PRICE_NOT_FOUND') {
          c.push({ name: 'product has a price', ok: false, detail: e.message, hard: true });
          return c;
        }
        throw e;
      }
      const now = Number(cur.p.price);
      const next = Number(p.newPrice);
      c.push({
        name: 'price unchanged since the proposal',
        ok: now === Number(p.currentPrice),
        detail: `proposed from ${p.currentPrice}, now ${money(now)}`,
        hard: true,
      });
      c.push({ name: 'not a fixed-price product', ok: !cur.p.locked, detail: cur.p.locked ? 'subsidized or fixed price' : 'normal product', hard: true });
      c.push({
        name: 'not above the MRP',
        ok: cur.p.mrp === null || next <= Number(cur.p.mrp),
        detail: `new ${money(next)}, MRP ${cur.p.mrp ?? 'none'}`,
        hard: true,
      });
      const floor = cur.cost === null ? null : floorOf(cur.cost, cur.floorMarginPct);
      c.push({
        name: 'not below the floor margin',
        ok: floor !== null && next >= floor,
        detail: floor === null ? 'the cost is not known' : `new ${money(next)}, lowest allowed ${money(floor)}`,
        hard: true,
      });
      c.push({
        name: 'same price list',
        ok: (p.priceListId ?? null) === (cur.p.source === 'CATEGORY_LIST' || cur.p.source === 'CUSTOMER_LIST' ? cur.p.priceListId : null),
        detail: p.priceListId ? 'the price still comes from the list that will be revised' : 'a new list will be drafted',
        hard: true,
      });
    } else if (rec.kind === KIND_DISCOUNT) {
      const p = rec.payload as unknown as DiscountPayload;
      const cur = await this.advise(tx, req, p.skuId, p.branchId, null).catch(() => null);
      c.push({
        name: 'price unchanged since the proposal',
        ok: cur !== null && Number(cur.p.price) === Number(p.currentPrice),
        detail: `proposed from ${p.currentPrice}, now ${cur ? cur.p.price : 'not known'}`,
        hard: true,
      });
      c.push({
        name: 'not a fixed-price product',
        ok: cur !== null && !cur.p.locked,
        detail: cur?.p.locked ? 'subsidized or fixed price' : 'normal product',
        hard: true,
      });
      const floor = cur?.cost == null ? null : floorOf(cur.cost, cur.floorMarginPct);
      c.push({
        name: 'not below cost or the floor margin',
        ok: floor !== null && Number(p.discountedPrice) >= floor,
        detail: floor === null ? 'the cost is not known' : `discounted ${p.discountedPrice}, lowest allowed ${money(floor)}`,
        hard: true,
      });
      const e = await expiryExposure(tx, { canSeeValue: false, scope: this.scope(req) }, { branchId: p.branchId, withinDays: 730 });
      const batch = e.items.find((i) => i.batchId === p.batchId);
      c.push({
        name: 'batch still has stock and is not expired',
        ok: !!batch && batch.daysLeft > 0,
        detail: batch ? `${batch.qty} in stock, ${batch.daysLeft} days left` : 'no stock of this batch',
        hard: true,
      });
    } else if (rec.kind === KIND_TRANSFER) {
      const p = rec.payload as unknown as TransferPayload;
      const d = await branchStockDemand(tx, this.stock(req), p.skuId);
      const from = d.branches.find((x) => x.branchId === p.fromBranchId);
      const to = d.branches.find((x) => x.branchId === p.toBranchId);
      c.push({ name: 'you may see both branches', ok: !!from && !!to, detail: from && to ? 'yes' : 'one branch is outside your access', hard: true });
      const free = from ? from.onHand - from.reserved : 0;
      c.push({ name: 'the source branch still has the stock', ok: free >= Number(p.quantity), detail: `${free} free, ${p.quantity} to move`, hard: true });
      c.push({
        name: 'the other branch still needs it',
        ok: !!to && to.dailyDemand > 0,
        detail: to ? `${Math.round(to.dailyDemand * 10) / 10} sold a day, ${to.onHand - to.reserved} free there` : 'not known',
        hard: false,
      });
    } else if (rec.kind === KIND_RETURN) {
      const p = rec.payload as unknown as ReturnPayload;
      const line = await findReturnableBillLine(tx, { skuId: p.skuId, branchId: p.branchId, batchId: p.batchId }, this.scope(req));
      c.push({
        name: 'you may see the branch',
        ok: this.inScope(req, p.branchId),
        detail: this.inScope(req, p.branchId) ? 'yes' : 'the branch is outside your access',
        hard: true,
      });
      c.push({
        name: 'the bill line still has the quantity open',
        ok: !!line && line.billLineId === p.billLineId && Number(line.open) >= Number(p.quantity),
        detail: line
          ? `${line.open} open on bill ${line.billNumber ?? line.billId.slice(0, 8)}, ${p.quantity} to return`
          : 'no posted bill with quantity open for this batch',
        hard: true,
      });
      const e = await expiryExposure(tx, { canSeeValue: false, scope: this.scope(req) }, { branchId: p.branchId, withinDays: 730 });
      const batch = e.items.find((i) => i.batchId === p.batchId);
      c.push({
        name: 'the batch still has the stock',
        ok: !!batch && batch.qty >= Number(p.quantity),
        detail: batch ? `${batch.qty} in stock, ${p.quantity} to return` : 'no stock of this batch',
        hard: true,
      });
    } else if (rec.kind === KIND_VOUCHER) {
      const p = rec.payload as unknown as VoucherPayload;
      c.push({
        name: 'you may see the branch',
        ok: this.inScope(req, p.branchId),
        detail: this.inScope(req, p.branchId) ? 'yes' : 'the branch is outside your access',
        hard: true,
      });
      const u = await aiVoucherAccountsUsable(tx, p.debitAccountCode, p.creditAccountCode);
      c.push({ name: 'both accounts exist and are active', ok: u.ok, detail: u.detail, hard: true });
    } else if (rec.kind === KIND_MESSAGE) {
      const p = rec.payload as unknown as MessagePayload;
      c.push({
        name: 'you may see the branch',
        ok: this.inScope(req, p.branchId),
        detail: this.inScope(req, p.branchId) ? 'yes' : 'the branch is outside your access',
        hard: true,
      });
      const camp = p.campaignDraftId ? await getCampaignDraft(tx, p.campaignDraftId).catch(() => null) : null;
      c.push({
        name: 'the campaign draft is still approved',
        ok: !p.campaignDraftId || camp?.status === 'APPROVED',
        detail: p.campaignDraftId ? `the campaign draft is ${camp?.status ?? 'not found'}` : 'not tied to a campaign draft',
        hard: true,
      });
      c.push({
        name: 'consent is checked per customer when a person queues the message',
        ok: true,
        detail: `${p.customerIds.length} customers; those without consent are suppressed, not sent`,
        hard: false,
      });
    }
    return c;
  }
  /** Shows what execute would create and whether it would still be accepted. Writes nothing. */
  @Post('ai/actions/:id/dry-run')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.view')
  actionDryRun(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.dry_run');
      const rec = await getRecommendation(tx, id, this.scope(req));
      const def = actionOfKind(rec.kind);
      const checks = await this.checks(tx, req, rec);
      const out = {
        wouldCreate: `${def.draftIn}; a different person still publishes or approves it there`,
        checks,
        allPass: checks.every((c) => c.ok || !c.hard),
        writes: 'NONE' as const,
      };
      await logInvocation(tx, {
        tool: 'ai.dry_run',
        outcome: 'OK',
        input: { id },
        output: out,
        summary: 'dry run ' + (out.allPass ? 'passes' : 'has failures'),
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }
  /** The person says "I saw payload hash X and approve it". A second approver is asked for when the tier or the policy needs two people; the token comes with the last approval. */
  @Post('ai/actions/:id/approve')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  actionApprove(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = obj(body);
    if (typeof b.payloadHash !== 'string' || !/^[0-9a-f]{64}$/.test(b.payloadHash))
      throw bad('payloadHash', 'is required: the hash of the payload you reviewed');
    const secret = this.key();
    // not idempotent-replayed: every approval issues a new token, and a replay must not hand an old token to a different request
    return this.read(req, async (tx) => {
      const a = await approveRecommendation(
        tx,
        secret,
        id,
        { payloadHash: b.payloadHash as string },
        this.scope(req),
        Date.now(),
        req.subject!.permissions ?? [],
      );
      return a.awaitingSecondApprover
        ? {
            ...a,
            message: 'Your approval is recorded. A different eligible person must approve the same payload; the approval token is issued to that person.',
          }
        : a;
    });
  }
  /** Creates the DRAFT in the module that owns it. Needs the Idempotency-Key header, the single-use approval token and the permission of the owning module. */
  @Post('ai/actions/:id/execute')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  actionExecute(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const secret = this.key();
    return this.write(
      req,
      res,
      'ai.recommendation.execute',
      async (tx) => {
        const rec = await getRecommendation(tx, id, this.scope(req));
        const def = actionOfKind(rec.kind);
        if (def.executePermission) this.need(req, def.executePermission);
        const verify = async (): Promise<void> => {
          const failed = (await this.checks(tx, req, rec)).filter((c) => c.hard && !c.ok && c.name !== 'status');
          if (failed.length)
            throw new DomainError('ACTION_CHECK_FAILED', 'not carried out: ' + failed.map((c) => `${c.name} (${c.detail})`).join('; '), {
              checks: failed.map((c) => c.name),
            });
        };
        const ports: DraftPorts = {
          [ACTION_REQUISITION]: async (p: ReorderPayload & { supplierId?: string }) => {
            const rq = await createRequisition(
              tx,
              {
                branchId: p.branchId,
                neededBy: p.neededBy,
                reason: `AI recommendation ${id}`,
                source: 'MANUAL',
                lines: [
                  {
                    skuId: p.skuId,
                    qty: p.quantity,
                    note: `AI reorder (${p.method ?? 'baseline'})`,
                    ...(p.supplierId ? { preferredSupplierId: p.supplierId } : {}),
                  },
                ],
              },
              this.scope(req),
            );
            return { ref: rq.id };
          },
          [ACTION_PRICE]: async (p: PriceRevisionPayload, nonce: string) => {
            await verify();
            const sku = p.skuId.slice(0, 8);
            const d = await draftPriceChange(tx, {
              skuId: p.skuId,
              price: p.newPrice,
              categoryId: p.customerCategoryId,
              sourceListId: p.priceListId,
              kind: 'RETAIL',
              name: `AI price proposal ${sku}`,
              note: `AI price proposal (recommendation ${id}): ${p.currentPrice} to ${p.newPrice}. ${p.reason}`,
              key: nonce,
            });
            return { ref: d.id };
          },
          [ACTION_DISCOUNT]: async (p: DiscountPayload, nonce: string) => {
            await verify();
            const d = await draftPriceChange(tx, {
              skuId: p.skuId,
              price: p.discountedPrice,
              categoryId: null,
              sourceListId: null,
              kind: 'SPECIAL',
              name: `AI expiry clearance ${p.batchNo}`,
              note: `AI expiry clearance (recommendation ${id}): batch ${p.batchNo} expires ${p.expiryDate}, ${p.discountPct} percent off ${p.currentPrice}. Not assigned to anyone and not published.`,
              key: nonce,
            });
            return { ref: d.id };
          },
          [ACTION_TRANSFER]: async (p: TransferPayload, nonce: string) => {
            await verify();
            if (!this.inScope(req, p.fromBranchId) || !this.inScope(req, p.toBranchId))
              throw new DomainError('FORBIDDEN', 'you may not move stock between these branches');
            const t = await draftBranchTransfer(tx, this.stock(req), {
              skuId: p.skuId,
              fromBranchId: p.fromBranchId,
              toBranchId: p.toBranchId,
              quantity: p.quantity,
              note: `AI proposal (recommendation ${id}): ${p.reason}`,
              key: nonce,
            });
            return { ref: t.id };
          },
          [ACTION_RETURN]: async (p: ReturnPayload, nonce: string) => {
            await verify();
            const today = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
            const d = await createReturnDraft(
              tx,
              {
                billId: p.billId,
                returnDate: today,
                reason: p.reason,
                note: `AI proposal (recommendation ${id}): batch ${p.batchNo} expires ${p.expiryDate}. Key ${nonce.slice(0, 8)}.`,
                lines: [{ billLineId: p.billLineId, qty: p.quantity, ...(p.warehouseId ? { warehouseId: p.warehouseId } : {}) }],
              },
              this.scope(req),
              { source: 'AI', sourceRef: id },
            );
            return { ref: d.id };
          },
          [ACTION_VOUCHER]: async (p: VoucherPayload) => {
            await verify();
            const v = await draftJournalVoucher(
              tx,
              { scope: this.scope(req), perms: req.subject!.permissions ?? [] },
              {
                branchId: p.branchId,
                narration: `${p.narration} (AI recommendation ${id}: ${p.reason})`.slice(0, 500),
                debitAccountCode: p.debitAccountCode,
                creditAccountCode: p.creditAccountCode,
                amount: p.amount,
              },
            );
            return { ref: v.id };
          },
          [ACTION_MESSAGE]: async (p: MessagePayload) => {
            await verify();
            const d = await createMessageDraft(
              tx,
              { name: p.name, channel: p.channel, purpose: p.purpose, body: p.body, customerIds: p.customerIds },
              { source: 'AI', sourceRef: id },
            );
            return { ref: d.id };
          },
        };
        const done = await executeRecommendation(tx, secret, id, b.approvalToken, ports, this.scope(req), Date.now());
        return { ...done, draftIn: def.draftIn };
      },
      { id },
    );
  }
}
