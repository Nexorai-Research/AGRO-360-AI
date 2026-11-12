// M15 AI & Intelligence API, slice 1: stock-out forecast and reorder recommendation (UC-251, 253), approval bound to the exact payload (UC-269), feedback (UC-382), outcome (UC-388),
// decision log (UC-390), switch and quota (UC-270). Thin adapter over #ai: the tenant comes ONLY from the token; the data comes from the owning modules' public ports (ADR 0018) and the one
// thing the AI can create is a requisition DRAFT in M06, which a different person still approves there. Nothing is executed without a valid single-use approval.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { demandSeries, expiryExposure, receivedSince } from '#inventory';
import { priceFor } from '#catalogue';
import { customerSignals } from '#reporting';
import type { ReportAccess } from '#reporting';
import { createRequisition, leadDaysForProduct, onOrderQty, purchaseRateHistory } from '#procurement';
import {
  MODEL_VERSION,
  addDays,
  approveRecommendation,
  assertAiAllowed,
  createReorderRecommendation,
  decisionLog,
  decisionSummary,
  editReorderQuantity,
  executeRecommendation,
  getRecommendation,
  getSetting,
  listRecommendations,
  logInvocation,
  recommendReorder,
  compareMethods,
  planReport,
  runScenario,
  parseChanges,
  scoreDataQuality,
  suggestPrice,
  seasonalPlan,
  assessExpiry,
  creditRisk,
  collectionPriority,
  churnRisk,
  scanSupplierPrices,
  rollingBacktest,
  detectDrift,
  explainForecast,
  recordFeedback,
  recordOutcome,
  rejectRecommendation,
  updateSetting,
  usageThisMonth,
} from '#ai';
import type { ReorderInput, ReorderPayload, ReorderResult } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { AI_SECRET, PG_POOL } from './tokens.ts';
import { adoptedForecaster } from './ai-forecast-scan.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const optNum = (b: Record<string, unknown>, k: string, min: number, max: number): number | undefined => {
  const v = b[k];
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) throw bad(k, `must be a number from ${min} to ${max}`);
  return n;
};
const idOf = (b: Record<string, unknown>, k: string): string => {
  const v = b[k];
  if (typeof v !== 'string' || !/^[0-9a-f-]{36}$/i.test(v)) throw bad(k, 'is required (an id)');
  return v;
};

@Controller()
export class AiController extends CrmBase {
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

  /** Gathers the facts from M05 and M06 and runs the pure engine. Nothing is saved here. */
  private async reorderFor(tx: Tx, req: AuthedRequest, b: Record<string, unknown>) {
    const skuId = idOf(b, 'product');
    const branchId = idOf(b, 'branch');
    const periods = optNum(b, 'periods', 8, 104) ?? 26;
    const s = await demandSeries(tx, { canSeeValue: false, scope: this.scope(req) }, { skuId, branchId, periods, periodDays: 7 });
    const today = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d;
    // Weeks before the product's first movement are not history: a missing period, not a zero (otherwise a new product looks dead).
    const first = s.firstMovementDate;
    const marked: (number | null)[] = s.history.map((v, i) => {
      const weekEnd = addDays(today, -(periods - 1 - i) * 7);
      return first === null || weekEnd < first ? null : v;
    });
    // The weeks before the first movement are not a gap in the data, they are time before there was any: they are dropped, not counted as missing.
    const start = marked.findIndex((x) => x !== null);
    const history: (number | null)[] = start < 0 ? [] : marked.slice(start);
    const lt = optNum(b, 'leadTimeDays', 0, 180);
    const observed = lt === undefined ? await leadDaysForProduct(tx, skuId) : null;
    const leadTimeDays = lt ?? observed?.days ?? 7;
    const safetyDays = optNum(b, 'safetyDays', 0, 90) ?? 3;
    const open = await onOrderQty(tx, skuId, branchId);
    const moq = optNum(b, 'moq', 0, 1_000_000);
    const packSize = optNum(b, 'packSize', 1, 1_000_000);
    const maxQty = optNum(b, 'maxQty', 1, 1_000_000);
    // a method adopted after an APPROVED promotion (UC-387); without one this is undefined and the engine uses the baseline
    const forecaster = await adoptedForecaster(tx, skuId, branchId, history, today);
    const input: ReorderInput = {
      history,
      periodDays: 7,
      onHand: Number(s.onHand),
      reserved: Number(s.reserved),
      onOrder: Number(open.purchaseOrders) + Number(open.requisitions),
      leadTimeDays,
      safetyDays,
      ...(moq !== undefined ? { moq } : {}),
      ...(packSize !== undefined ? { packSize } : {}),
      ...(maxQty !== undefined ? { maxQty } : {}),
      today,
      ...(forecaster ? { forecaster } : {}),
    };
    const result: ReorderResult = recommendReorder(input);
    const evidence = [
      { source: 'inventory.stock_balance', asOf: today, onHand: s.onHand, reserved: s.reserved },
      { source: 'inventory.stock_movement SALE_ISSUE', weeks: periods, firstMovementDate: first },
      { source: 'procurement.open_orders', purchaseOrders: open.purchaseOrders, requisitions: open.requisitions },
      { source: 'lead_time', days: leadTimeDays, basis: lt !== undefined ? 'entered' : observed ? observed.source : 'default 7 days' },
      { model: MODEL_VERSION },
    ];
    return {
      skuId,
      branchId,
      leadTimeDays,
      safetyDays,
      result,
      input,
      evidence,
      today,
      history,
      stock: s,
      onOrder: Number(open.purchaseOrders) + Number(open.requisitions),
    };
  }

  // ---- UC-373 accuracy, UC-374 drift, UC-372 explanation: read-only, each call is metered and logged ----------------------------------------------------
  private monitor<T>(req: AuthedRequest, q: unknown, tool: string, fn: (r: Awaited<ReturnType<AiController['reorderFor']>>) => T) {
    const f = singleValued<{ product?: string; branch?: string; periods?: string; leadTimeDays?: string; safetyDays?: string }>(q, [
      'product',
      'branch',
      'periods',
      'leadTimeDays',
      'safetyDays',
    ]);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, tool);
      const r = await this.reorderFor(tx, req, { ...f, periods: f.periods ?? 52 });
      const out = fn(r);
      await logInvocation(tx, { tool, outcome: 'OK', input: f, output: out, summary: tool + ' ' + r.skuId });
      return { ...out, modelVersion: MODEL_VERSION, asOf: r.today };
    });
  }
  @Get('ai/forecast/accuracy')
  @RequirePermission('ai.assistant.use')
  accuracy(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.monitor(req, q, 'ai.forecast_accuracy', (r) => ({ accuracy: rollingBacktest(r.history, 52) }));
  }
  @Get('ai/forecast/compare')
  @RequirePermission('ai.assistant.use')
  compare(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.monitor(req, q, 'ai.forecast_compare', (r) => ({ comparison: compareMethods(r.history, 52) }));
  }
  @Get('ai/forecast/drift')
  @RequirePermission('ai.assistant.use')
  drift(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.monitor(req, q, 'ai.forecast_drift', (r) => ({ drift: detectDrift(r.history, 52) }));
  }
  @Get('ai/forecast/explain')
  @RequirePermission('ai.assistant.use')
  explain(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.monitor(req, q, 'ai.forecast_explain', (r) => ({
      state: r.result.state,
      reason: r.result.reason,
      explanation:
        r.result.method && r.result.dailyDemand !== null
          ? explainForecast({
              method: r.result.method,
              history: r.history,
              periodDays: 7,
              dailyDemand: r.result.dailyDemand,
              onHand: Number(r.stock.onHand),
              onOrder: r.onOrder,
              leadTimeDays: r.leadTimeDays,
              safetyDays: r.safetyDays,
            })
          : null,
    }));
  }

  // ---- UC-376 supplier price anomaly: a signal for a person to review, never a block ---------------------------------------------------------------------
  @Get('ai/anomalies/supplier-prices')
  @RequirePermission('ai.assistant.use')
  supplierPrices(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; minPct?: string }>(q, ['product', 'minPct']);
    const sku = idOf({ product: f.product }, 'product');
    const minPct = f.minPct === undefined ? undefined : optNum({ minPct: f.minPct }, 'minPct', 1, 100);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.price_anomaly');
      const pts = await purchaseRateHistory(tx, sku, 200, this.scope(req));
      const scan = scanSupplierPrices(pts, minPct === undefined ? {} : { minPct });
      await logInvocation(tx, {
        tool: 'ai.price_anomaly',
        outcome: 'OK',
        input: f,
        output: scan,
        summary: scan.state + ' ' + scan.signals.length + ' signals',
      });
      return scan;
    });
  }

  // ---- UC-258 / 259 / 260 customer intelligence: explainable scores for a person to act on; nothing is blocked, changed or sent -----------------------------
  private reportAccess(req: AuthedRequest): ReportAccess {
    const uid = req.subject!.directoryUserId ?? req.subject!.userId;
    return { scope: this.scope(req), perms: req.subject!.permissions ?? [], roles: req.subject!.roles, ...(uid ? { userId: uid } : {}) };
  }
  private customers<T>(req: AuthedRequest, tool: string, need: string, fn: (rows: Awaited<ReturnType<typeof customerSignals>>) => T) {
    if (!this.has(req, need)) throw new DomainError('FORBIDDEN', 'you may not see this data');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, tool);
      const rows = await customerSignals(tx, this.reportAccess(req));
      const out = fn(rows);
      await logInvocation(tx, {
        tool,
        outcome: 'OK',
        input: { scope: this.scope(req).length },
        output: out,
        summary: tool + ' ' + rows.items.length + ' customers',
      });
      return { ...out, asOf: rows.asOf, modelVersion: MODEL_VERSION };
    });
  }
  @Get('ai/customers/credit-risk')
  @RequirePermission('ai.assistant.use')
  creditRiskList(@Req() req: AuthedRequest) {
    return this.customers(req, 'ai.credit_risk', 'reports.receivables', (r) => ({
      items: r.items.map(creditRisk).sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
    }));
  }
  @Get('ai/customers/collection-priority')
  @RequirePermission('ai.assistant.use')
  collectionList(@Req() req: AuthedRequest) {
    return this.customers(req, 'ai.collection_priority', 'reports.receivables', (r) => ({ items: collectionPriority(r.items) }));
  }
  @Get('ai/customers/churn')
  @RequirePermission('ai.assistant.use')
  churnList(@Req() req: AuthedRequest) {
    return this.customers(req, 'ai.churn', 'customer.view', (r) => ({
      items: r.items.map(churnRisk).filter((c) => c.state === 'INACTIVE' || c.state === 'AT_RISK'),
    }));
  }

  // ---- UC-263 expiry risk and liquidation suggestions: advice only, no price or stock is changed ----------------------------------------------------------
  @Get('ai/stock/expiry-risk')
  @RequirePermission('ai.assistant.use')
  expiryRisk(@Req() req: AuthedRequest, @Query() q: unknown) {
    if (!this.has(req, 'inventory.view')) throw new DomainError('FORBIDDEN', 'you may not see stock');
    const f = singleValued<{ branch?: string; withinDays?: string }>(q, ['branch', 'withinDays']);
    const within = f.withinDays === undefined ? undefined : optNum({ withinDays: f.withinDays }, 'withinDays', 1, 730);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.expiry_risk');
      const e = await expiryExposure(
        tx,
        { canSeeValue: this.has(req, 'inventory.value.view'), scope: this.scope(req) },
        { branchId: f.branch, withinDays: within },
      );
      const items = assessExpiry(e.items);
      const out = { items, atRiskValue: items.every((i) => i.atRiskValue !== null) ? items.reduce((s, i) => s + (i.atRiskValue ?? 0), 0) : null };
      await logInvocation(tx, { tool: 'ai.expiry_risk', outcome: 'OK', input: f, output: out, summary: items.length + ' batches assessed' });
      return { ...out, asOf: e.asOf, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-252 seasonal demand planning: what a coming season window needs, against stock and open orders. Not stored, nothing ordered. -------------------
  @Get('ai/planning/seasonal')
  @RequirePermission('ai.assistant.use')
  seasonal(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; branch?: string; startInWeeks?: string; weeks?: string; leadTimeDays?: string }>(q, [
      'product',
      'branch',
      'startInWeeks',
      'weeks',
      'leadTimeDays',
    ]);
    const start = optNum({ v: f.startInWeeks }, 'v', 0, 51) ?? 0;
    const weeks = optNum({ v: f.weeks }, 'v', 1, 52) ?? 8;
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.seasonal_plan');
      const r = await this.reorderFor(tx, req, { product: f.product, branch: f.branch, periods: 104, leadTimeDays: f.leadTimeDays });
      const plan = seasonalPlan({
        history: r.history,
        startInWeeks: start,
        weeks,
        onHand: Number(r.stock.onHand) - Number(r.stock.reserved),
        onOrder: r.onOrder,
        leadTimeDays: r.leadTimeDays,
        today: r.today,
      });
      await logInvocation(tx, { tool: 'ai.seasonal_plan', outcome: 'OK', input: f, output: plan, summary: plan.state + ' ' + r.skuId });
      return { ...plan, evidence: r.evidence, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-262 pricing suggestion: a price is judged against the MRP ceiling and the franchise's floor margin; nothing is changed -----------------------------
  @Get('ai/pricing/suggestion')
  @RequirePermission('ai.assistant.use')
  pricing(@Req() req: AuthedRequest, @Query() q: unknown) {
    if (!this.has(req, 'pricing.manage') || !this.has(req, 'inventory.value.view'))
      throw new DomainError('FORBIDDEN', 'price advice needs pricing and cost access');
    const f = singleValued<{ product?: string; branch?: string }>(q, ['product', 'branch']);
    const skuId = idOf({ product: f.product }, 'product');
    const branchId = idOf({ branch: f.branch }, 'branch');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.price_suggestion');
      const [p, s, set] = await Promise.all([
        priceFor(tx, { skuId, branchId }),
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
      await logInvocation(tx, { tool: 'ai.price_suggestion', outcome: 'OK', input: f, output: out, summary: (out.reason ?? out.state) + ' ' + skuId });
      return { ...out, priceSource: p.source, priceListCode: p.priceListCode, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-378 what-if scenario, UC-381 data quality: read-only, deterministic, nothing is written ------------------------------------------------------
  @Post('ai/scenarios/run')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  scenario(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    const changes = parseChanges(b.changes);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.scenario');
      const r = await this.reorderFor(tx, req, b);
      const out = runScenario(r.input, changes);
      await logInvocation(tx, {
        tool: 'ai.scenario',
        outcome: 'OK',
        input: { product: r.skuId, branch: r.branchId, changes },
        output: out,
        summary: 'scenario ' + out.fingerprint,
      });
      return { ...out, evidence: r.evidence, modelVersion: MODEL_VERSION };
    });
  }
  @Get('ai/data-quality')
  @RequirePermission('ai.assistant.use')
  dataQuality(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.monitor(req, q, 'ai.data_quality', (r) => ({
      quality: scoreDataQuality({ history: r.history, onHand: Number(r.stock.onHand), reserved: Number(r.stock.reserved) }),
    }));
  }

  // ---- UC-250 / UC-380 natural-language report: a question becomes a PLAN (a governed M13 report and its parameters), never SQL; the caller then opens that report with their own access ----
  @Post('ai/reports/plan')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  planReportRoute(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    if (typeof b.question !== 'string') throw bad('question', 'is required (text)');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.report_plan');
      const today = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d;
      const plan = planReport(b.question as string, today);
      // A plan for a report the person may not open is not handed out: the answer is the same as for an unknown topic.
      const allowed = plan.state !== 'MATCHED' || (plan.permission !== null && this.has(req, plan.permission));
      const out = allowed
        ? plan
        : {
            ...plan,
            state: 'UNSUPPORTED' as const,
            report: null,
            label: null,
            path: null,
            permission: null,
            params: {},
            period: null,
            understood: [],
            message: 'Your role cannot open that report.',
          };
      await logInvocation(tx, {
        tool: 'ai.report_plan',
        outcome: allowed ? 'OK' : 'DENIED',
        input: { chars: (b.question as string).length },
        output: { state: out.state, report: out.report },
        summary: out.state + ' ' + (out.report ?? ''),
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-251 / UC-253 ------------------------------------------------------------------------------------------------------------------------------
  /** Predicted stock-out date and the reorder the baseline would propose. Not stored. Too little data answers INSUFFICIENT_DATA with the reason. */
  @Post('ai/forecast/stockout')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  stockout(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.stockout_forecast');
      const r = await this.reorderFor(tx, req, b);
      await logInvocation(tx, { tool: 'ai.stockout_forecast', outcome: 'OK', input: b, output: r.result, summary: `${r.result.state} ${r.skuId}` });
      return { state: r.result.state, reason: r.result.reason, forecast: r.result, evidence: r.evidence, modelVersion: MODEL_VERSION };
    });
  }

  /** Stores a recommendation (a proposal, nothing executed). Only a RECOMMEND result is stored. */
  @Post('ai/recommendations/reorder')
  @RequirePermission('ai.assistant.use')
  createReorder(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(req, res, 'ai.recommendation.create', async (tx) => {
      const r = await this.reorderFor(tx, req, b);
      const neededBy = r.result.stockoutDate;
      return createReorderRecommendation(
        tx,
        { skuId: r.skuId, branchId: r.branchId, leadTimeDays: r.leadTimeDays, safetyDays: r.safetyDays, neededBy, evidence: r.evidence },
        r.result,
      );
    });
  }

  @Get('ai/recommendations')
  @RequirePermission('ai.recommendation.view')
  async list(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; kind?: string; limit?: string }>(q, ['status', 'kind', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listRecommendations(tx, { status: f.status, kind: f.kind, limit: f.limit ? Number(f.limit) : undefined }, this.scope(req)),
    }));
  }
  @Get('ai/recommendations/:id')
  @RequirePermission('ai.recommendation.view')
  one(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRecommendation(tx, id, this.scope(req)));
  }

  // ---- UC-384 dry run: what executing would do and whether it would still be accepted, without writing anything -------------------------------------------
  @Post('ai/recommendations/:id/dry-run')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.view')
  dryRun(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.dry_run');
      const rec = await getRecommendation(tx, id, this.scope(req));
      const p = rec.payload as unknown as ReorderPayload;
      const r = await this.reorderFor(tx, req, { product: p.skuId, branch: p.branchId, leadTimeDays: p.leadTimeDays, safetyDays: p.safetyDays });
      const sim = runScenario(r.input, { purchaseQty: Number(p.quantity) });
      const now = Number(r.result.quantity);
      const checks = [
        { name: 'status', ok: ['PRESENTED', 'ACCEPTED'].includes(rec.status), detail: 'recommendation is ' + rec.status },
        { name: 'not expired', ok: new Date(rec.expiresAt).getTime() > Date.now(), detail: 'expires ' + rec.expiresAt },
        {
          name: 'still needed',
          ok: r.result.state === 'RECOMMEND',
          detail: r.result.state === 'RECOMMEND' ? 'the engine still recommends buying ' + now : (r.result.reason ?? r.result.state),
        },
        {
          name: 'quantity close to the need now',
          ok: r.result.state !== 'RECOMMEND' ? false : Math.abs(now - Number(p.quantity)) <= Math.max(1, Number(p.quantity) * 0.25),
          detail: 'proposed ' + p.quantity + ', engine now says ' + now,
        },
        { name: 'nothing already on the way covers it', ok: r.onOrder === 0 || r.result.state === 'RECOMMEND', detail: r.onOrder + ' units already ordered' },
      ];
      const out = {
        wouldExecute: 'a requisition DRAFT in procurement for ' + p.quantity + ' units; a different person still approves it there',
        effect: sim.withPurchase,
        checks,
        allPass: checks.every((c) => c.ok),
        writes: 'NONE' as const,
      };
      await logInvocation(tx, {
        tool: 'ai.dry_run',
        outcome: 'OK',
        input: { id },
        output: out,
        summary: 'dry run ' + (out.allPass ? 'passes' : 'has warnings'),
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-269 approval and execution -----------------------------------------------------------------------------------------------------------------
  @Patch('ai/recommendations/:id')
  @RequirePermission('ai.recommendation.decide')
  edit(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(req, res, 'ai.recommendation.edit', (tx) => editReorderQuantity(tx, id, b.quantity, this.scope(req)), { id });
  }
  @Post('ai/recommendations/:id/reject')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  reject(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.recommendation.reject', (tx) => rejectRecommendation(tx, id, obj(body).reason, this.scope(req)), { id });
  }
  /** The person says "I saw payload hash X and approve it". If the payload changed since, nothing is approved. */
  @Post('ai/recommendations/:id/approve')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  approve(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = obj(body);
    if (typeof b.payloadHash !== 'string' || !/^[0-9a-f]{64}$/.test(b.payloadHash))
      throw bad('payloadHash', 'is required: the hash of the payload you reviewed');
    const secret = this.key();
    return this.read(req, (tx) =>
      approveRecommendation(tx, secret, id, { payloadHash: b.payloadHash as string }, this.scope(req), Date.now(), req.subject!.permissions ?? []),
    );
  }
  /** Creates the requisition DRAFT in M06 with the approved payload. Needs the Idempotency-Key header and the single-use approval token. */
  @Post('ai/recommendations/:id/execute')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  execute(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const secret = this.key();
    return this.write(
      req,
      res,
      'ai.recommendation.execute',
      (tx) =>
        executeRecommendation(
          tx,
          secret,
          id,
          b.approvalToken,
          async (p: ReorderPayload) => {
            const rq = await createRequisition(
              tx,
              {
                branchId: p.branchId,
                neededBy: p.neededBy,
                reason: `AI recommendation ${id}`,
                source: 'MANUAL',
                lines: [{ skuId: p.skuId, qty: p.quantity, note: `AI reorder (${p.method ?? 'baseline'})` }],
              },
              this.scope(req),
            );
            return { ref: rq.id };
          },
          this.scope(req),
          Date.now(),
        ),
      { id },
    );
  }

  // ---- UC-382 / UC-388 ---------------------------------------------------------------------------------------------------------------------------------
  @Post('ai/recommendations/:id/feedback')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.view')
  feedback(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(req, res, 'ai.recommendation.feedback', (tx) => recordFeedback(tx, id, b, this.scope(req)), { id });
  }
  /** Measures what happened. The stock-out check reads the stock now; the received quantity is entered by the reviewer and is recorded as such. */
  @Post('ai/recommendations/:id/outcome')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  outcome(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(
      req,
      res,
      'ai.recommendation.outcome',
      async (tx) => {
        const rec = await getRecommendation(tx, id, this.scope(req));
        const p = rec.payload as unknown as ReorderPayload;
        const s = await demandSeries(tx, { canSeeValue: false, scope: this.scope(req) }, { skuId: p.skuId, branchId: p.branchId, periods: 8, periodDays: 7 });
        const today = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d;
        // The received quantity and the stock-out check come from the stock ledger. A reviewer may enter a quantity to override it (for example goods received outside the system); that is said.
        const m = await receivedSince(
          tx,
          { canSeeValue: false, scope: this.scope(req) },
          { skuId: p.skuId, branchId: p.branchId, from: rec.createdAt.slice(0, 10) },
        );
        const entered = optNum(b, 'receivedQty', 0, 1_000_000);
        const received = entered ?? m.receivedQty;
        const stockedOut = (m.lowestFree ?? Number(s.onHand) - Number(s.reserved)) <= 0;
        const j = await recordOutcome(
          tx,
          id,
          { windowFrom: rec.createdAt.slice(0, 10), windowTo: today, expectedQty: Number(p.quantity), actualQty: received, stockedOut, receivedQty: received },
          this.scope(req),
        );
        return {
          ...j,
          receivedQty: received,
          stockedOut,
          lowestFreeStock: m.lowestFree,
          source: entered !== undefined ? 'ENTERED_BY_REVIEWER' : 'STOCK_LEDGER',
        };
      },
      { id },
    );
  }

  // ---- UC-390 / UC-270 ---------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/audit')
  @RequirePermission('ai.audit.view')
  audit(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ tool?: string; limit?: string; outcome?: string; actor?: string; from?: string; to?: string; model?: string }>(q, [
      'tool',
      'limit',
      'outcome',
      'actor',
      'from',
      'to',
      'model',
    ]);
    return this.read(req, async (tx) => ({
      items: await decisionLog(tx, {
        tool: f.tool,
        outcome: f.outcome,
        actor: f.actor,
        from: f.from,
        to: f.to,
        model: f.model,
        limit: f.limit ? Number(f.limit) : undefined,
      }),
    }));
  }
  @Get('ai/audit/summary')
  @RequirePermission('ai.audit.view')
  auditSummary(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, async (tx) => ({ items: await decisionSummary(tx, { from: f.from, to: f.to }) }));
  }
  @Get('ai/settings')
  @RequirePermission('ai.governance.manage')
  settings(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ ...(await getSetting(tx)), usage: await usageThisMonth(tx) }));
  }
  @Put('ai/settings')
  @RequirePermission('ai.governance.manage')
  putSettings(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'ai.setting.update', (tx) => updateSetting(tx, this.clean(b), v), { v });
  }
}
