// M15 AI API, package C1: demand forecast table and village level (UC-251), seasonal planning with franchise seasons, events, villages and the whole catalogue (UC-252), data-quality
// dashboard (UC-381), challenger models in shadow and the applied method (UC-387), repeat-purchase prediction and campaign drafts (UC-260), plan quota and the evaluation report (UC-270).
// Thin adapter over #ai. The AI only reads and drafts: no route here sends a message, orders stock or changes another module.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { demandSeries, weeklyDemandByProduct } from '#inventory';
import { consentState } from '#customer';
import { customerSignals, getSeasonSettings, purchaseDaysByCustomer, villageDemand } from '#reporting';
import type { ReportAccess } from '#reporting';
import { leadDaysForProduct, onOrderQty } from '#procurement';
import {
  BASELINE,
  CHANNELS,
  DRAFT_NOTICE,
  MODEL_VERSION,
  accuracyHistory,
  addDays,
  applyEvents,
  applyMethod,
  assertAiAllowed,
  churnRisk,
  compareGbm,
  comparisonHistory,
  createCampaignDraft,
  createEvent,
  decideCampaignDraft,
  deactivateEvent,
  effectiveMethod,
  getCampaignDraft,
  getPlanQuota,
  getSetting,
  listCampaignDrafts,
  listEvents,
  listMethods,
  listPromotions,
  listRisks,
  logInvocation,
  productForecast,
  qualityHistory,
  repeatPurchase,
  resetMethod,
  saveComparison,
  seasonWindow,
  seasonalPlan,
  sectionsToCsv,
  shadowReport,
  suppressVillages,
  totalCataloguePlan,
  usageThisMonth,
  villageEstimate,
} from '#ai';
import type { AudienceMember, CataloguePlanLine, ProductForecast, RepeatPrediction } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';
import { today } from './ai-scan.ts';
import { CHALLENGER, branchStockQuality, otherSourcesQuality, runShadow, syncPlanQuotaFromPlan } from './ai-forecast-scan.ts';
import type { Who } from './ai-scan.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const UUID = /^[0-9a-f-]{36}$/i;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const idOf = (v: unknown, k: string): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw bad(k, 'is required (an id)');
  return v;
};
const intIn = (v: unknown, k: string, min: number, max: number, def: number): number => {
  if (v === undefined || v === null || v === '') return def;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw bad(k, `must be a whole number from ${min} to ${max}`);
  return n;
};

@Controller()
export class AiForecastController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private who(req: AuthedRequest): Who {
    return {
      perms: req.subject!.permissions ?? [],
      scope: this.scope(req),
      roles: req.subject!.roles,
      userId: req.subject!.directoryUserId ?? req.subject!.userId,
    };
  }
  private access(req: AuthedRequest, scope?: readonly string[]): ReportAccess {
    const uid = req.subject!.directoryUserId ?? req.subject!.userId;
    return { scope: scope ?? this.scope(req), perms: req.subject!.permissions ?? [], roles: req.subject!.roles, ...(uid ? { userId: uid } : {}) };
  }
  private branch(req: AuthedRequest, asked: unknown): string {
    const id = idOf(asked, 'branch');
    if (this.scope(req).length > 0 && !this.scope(req).includes(id)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
    return id;
  }
  private need(req: AuthedRequest, perm: string, what: string): void {
    if (!this.has(req, perm)) throw new DomainError('FORBIDDEN', `${what} needs ${perm}`);
  }
  private csv(res: Res, name: string, text: string): string {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return text;
  }

  /** History, stock and open orders of one product at one branch, trimmed to where the product's history starts. */
  private async series(tx: Tx, req: AuthedRequest, skuId: string, branchId: string, periods: number) {
    const s = await demandSeries(tx, { canSeeValue: false, scope: this.scope(req) }, { skuId, branchId, periods, periodDays: 7 });
    const day = await today(tx);
    const first = s.firstMovementDate;
    const marked: (number | null)[] = s.history.map((v, i) => {
      const weekEnd = addDays(day, -(periods - 1 - i) * 7);
      return first === null || weekEnd < first ? null : v;
    });
    const start = marked.findIndex((x) => x !== null);
    return { day, history: start < 0 ? [] : marked.slice(start), onHand: Number(s.onHand), reserved: Number(s.reserved), stock: s };
  }
  /** The forecast of one product with the method in force. The method is the baseline unless an APPROVED promotion adopted another; a shadow challenger is never used here. */
  private async forecastOne(tx: Tx, skuId: string, branchId: string, history: readonly (number | null)[], asOf: string, weeks: number) {
    const m = await effectiveMethod(tx, skuId, branchId);
    let f = productForecast(history, { method: m.method, horizon: weeks, asOf });
    let fellBack = false;
    if (f.state !== 'OK' && m.method !== BASELINE) {
      f = productForecast(history, { method: BASELINE, horizon: weeks, asOf });
      fellBack = true;
    }
    return { forecast: f, adopted: m.promotionId === null ? null : { method: m.method, promotionId: m.promotionId, fellBackToBaseline: fellBack } };
  }

  // ---- UC-251 forecast table: next weeks for every product of a branch, with the interval from the back-test error ----------------------------------------------------
  @Get('ai/forecast/table')
  @RequirePermission('ai.assistant.use')
  table(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the forecast table');
    const f = singleValued<{ branch?: string; limit?: string; weeks?: string }>(q, ['branch', 'limit', 'weeks']);
    const branchId = this.branch(req, f.branch);
    const weeks = intIn(f.weeks, 'weeks', 1, 13, 4);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.forecast_table');
      const d = await weeklyDemandByProduct(
        tx,
        { canSeeValue: false, scope: this.scope(req) },
        { branchId, periods: 104, limit: intIn(f.limit, 'limit', 1, 200, 40) },
      );
      const items: {
        skuId: string;
        skuName: string;
        onHand: number;
        forecast: ProductForecast;
        adopted: { method: string; promotionId: string; fellBackToBaseline: boolean } | null;
      }[] = [];
      for (const p of d.items) {
        const start = p.history.findIndex((x) => x !== null);
        const one = await this.forecastOne(tx, p.skuId, branchId, start < 0 ? [] : p.history.slice(start), d.asOf, weeks);
        items.push({ skuId: p.skuId, skuName: p.skuName, onHand: p.onHand, ...one });
      }
      const ok = items.filter((i) => i.forecast.state === 'OK');
      const out = {
        asOf: d.asOf,
        branchId,
        weeks,
        items,
        summary: { products: items.length, forecast: ok.length, insufficientData: items.length - ok.length },
        note: "Each interval is the product's own back-test error of the method shown; a product whose error could not be measured has no interval. The method is the baseline unless an approved promotion adopted another one.",
      };
      await logInvocation(tx, {
        tool: 'ai.forecast_table',
        outcome: 'OK',
        input: { branchId, weeks },
        output: out.summary,
        summary: `${ok.length}/${items.length} products forecast`,
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }
  @Get('ai/forecast/product')
  @RequirePermission('ai.assistant.use')
  productRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the forecast');
    const f = singleValued<{ product?: string; branch?: string; weeks?: string }>(q, ['product', 'branch', 'weeks']);
    const skuId = idOf(f.product, 'product');
    const branchId = this.branch(req, f.branch);
    const weeks = intIn(f.weeks, 'weeks', 1, 13, 4);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.forecast_product');
      const s = await this.series(tx, req, skuId, branchId, 104);
      const one = await this.forecastOne(tx, skuId, branchId, s.history, s.day, weeks);
      await logInvocation(tx, { tool: 'ai.forecast_product', outcome: 'OK', input: f, output: one.forecast, summary: `${one.forecast.state} ${skuId}` });
      return { asOf: s.day, skuId, branchId, ...one, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-251 village level (SRC-203): shown only for villages with enough different customers and bills ------------------------------------------------------------------
  @Get('ai/forecast/villages')
  @RequirePermission('ai.assistant.use')
  villages(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'reports.sales', 'village demand');
    const f = singleValued<{ product?: string; branch?: string; days?: string }>(q, ['product', 'branch', 'days']);
    const skuId = idOf(f.product, 'product');
    const branchId = f.branch === undefined ? undefined : this.branch(req, f.branch);
    const days = intIn(f.days, 'days', 28, 730, 365);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.village_demand');
      const day = await today(tx);
      const v = await villageDemand(tx, this.access(req), { skuId, branchId, from: addDays(day, -(days - 1)), to: day });
      const shown = suppressVillages(v.groups);
      const out = {
        skuId,
        branchId: branchId ?? null,
        from: v.from,
        to: v.to,
        ...shown,
        note: 'Shares are shares of the villages shown. No total for the whole branch is printed next to them, so a left-out village cannot be worked out.',
      };
      await logInvocation(tx, {
        tool: 'ai.village_demand',
        outcome: 'OK',
        input: { skuId, days },
        output: { villages: shown.villages.length, suppressed: shown.suppressedVillages },
        summary: `${shown.villages.length} villages shown, ${shown.suppressedVillages} left out`,
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-252 event calendar (entered by the owner) -------------------------------------------------------------------------------------------------------------------
  @Get('ai/calendar')
  @RequirePermission('ai.assistant.use')
  calendar(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ all?: string; from?: string; to?: string }>(q, ['all', 'from', 'to']);
    return this.read(req, async (tx) => ({
      items: await listEvents(tx, { includeInactive: f.all === 'true', ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) }),
      note: 'Events and uplifts are entered by the owner. The AI never invents a festival date or a percentage.',
    }));
  }
  @Post('ai/calendar')
  @RequirePermission('ai.governance.manage')
  addEvent(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.event.create', (tx) => createEvent(tx, obj(body)));
  }
  @Delete('ai/calendar/:id')
  @RequirePermission('ai.governance.manage')
  removeEvent(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.event.deactivate', (tx) => deactivateEvent(tx, id), { id });
  }

  // ---- UC-252 seasonal plan with a franchise season, owner events and village estimate; and for the whole catalogue ----------------------------------------------------------
  private async window(tx: Tx, f: { season?: string | undefined; startInWeeks?: string | undefined; weeks?: string | undefined }, day: string) {
    if (f.season !== undefined) {
      const settings = await getSeasonSettings(tx);
      const def = settings.seasons.find((s) => s.code === f.season?.toUpperCase());
      if (!def) throw bad('season', `must be one of ${settings.seasons.map((s) => s.code).join(', ')}`);
      const w = seasonWindow(def, day);
      if (!w) throw bad('season', 'this season has no window within the next year');
      return { startInWeeks: w.startInWeeks, weeks: w.weeks, season: { ...w, assumption: settings.assumption, custom: settings.custom } };
    }
    return { startInWeeks: intIn(f.startInWeeks, 'startInWeeks', 0, 51, 0), weeks: intIn(f.weeks, 'weeks', 1, 52, 8), season: null };
  }
  @Get('ai/planning/season')
  @RequirePermission('ai.assistant.use')
  season(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the seasonal plan');
    const f = singleValued<{
      product?: string;
      branch?: string;
      season?: string;
      startInWeeks?: string;
      weeks?: string;
      leadTimeDays?: string;
      villages?: string;
    }>(q, ['product', 'branch', 'season', 'startInWeeks', 'weeks', 'leadTimeDays', 'villages']);
    const skuId = idOf(f.product, 'product');
    const branchId = this.branch(req, f.branch);
    if (f.villages === 'true') this.need(req, 'reports.sales', 'the village estimate');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.season_plan');
      const s = await this.series(tx, req, skuId, branchId, 104);
      const win = await this.window(tx, f, s.day);
      const open = await onOrderQty(tx, skuId, branchId);
      const lead = f.leadTimeDays !== undefined ? intIn(f.leadTimeDays, 'leadTimeDays', 0, 180, 7) : ((await leadDaysForProduct(tx, skuId))?.days ?? 7);
      const covered = s.onHand - s.reserved + Number(open.purchaseOrders) + Number(open.requisitions);
      const base = seasonalPlan({
        history: s.history,
        startInWeeks: win.startInWeeks,
        weeks: win.weeks,
        onHand: s.onHand - s.reserved,
        onOrder: Number(open.purchaseOrders) + Number(open.requisitions),
        leadTimeDays: lead,
        today: s.day,
      });
      const events = base.windowFrom && base.windowTo ? await listEvents(tx, { from: base.windowFrom, to: base.windowTo }) : [];
      const { plan, applied } = applyEvents(base, events, { skuId, branchId, covered });
      let villagesOut: unknown = null;
      if (f.villages === 'true') {
        if (plan.state !== 'OK' || plan.windowFrom === null || plan.windowTo === null) villagesOut = { state: 'INSUFFICIENT_DATA', reason: plan.reason };
        else {
          // the villages' split of the same window LAST year
          const last = await villageDemand(tx, this.access(req), { skuId, branchId, from: addDays(plan.windowFrom, -364), to: addDays(plan.windowTo, -364) });
          const shown = suppressVillages(last.groups);
          villagesOut = {
            state: shown.villages.length > 0 ? 'OK' : 'INSUFFICIENT_DATA',
            reason: shown.villages.length > 0 ? null : 'no village had enough customers and bills in that window',
            lastYearWindow: { from: last.from, to: last.to },
            rule: shown.rule,
            suppressedVillages: shown.suppressedVillages,
            villages: villageEstimate(plan.expected ?? 0, plan.low, plan.high, shown),
            note: 'The split adds up to the expected demand of the villages shown; villages with too few customers are left out of the split.',
          };
        }
      }
      const evidence = [
        { source: 'inventory.stock_movement SALE_ISSUE', weeks: 104, firstMovementDate: s.stock.firstMovementDate },
        { source: 'procurement.open_orders', purchaseOrders: open.purchaseOrders, requisitions: open.requisitions },
        { source: 'lead_time', days: lead },
      ];
      await logInvocation(tx, { tool: 'ai.season_plan', outcome: 'OK', input: f, output: plan, summary: `${plan.state} ${skuId}` });
      return { ...plan, season: win.season, events: applied, villageEstimate: villagesOut, evidence, modelVersion: MODEL_VERSION };
    });
  }
  /** One call for the top N products of a branch: a plan per product and the total to buy. A product that cannot be planned is listed with the reason, never counted as zero. */
  @Get('ai/planning/season/catalogue')
  @RequirePermission('ai.assistant.use')
  seasonCatalogue(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the seasonal plan');
    const f = singleValued<{ branch?: string; season?: string; startInWeeks?: string; weeks?: string; top?: string }>(q, [
      'branch',
      'season',
      'startInWeeks',
      'weeks',
      'top',
    ]);
    const branchId = this.branch(req, f.branch);
    const top = intIn(f.top, 'top', 1, 100, 20);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.season_catalogue');
      const day = await today(tx);
      const win = await this.window(tx, f, day);
      const d = await weeklyDemandByProduct(tx, { canSeeValue: false, scope: this.scope(req) }, { branchId, periods: 104, limit: top });
      const lines: CataloguePlanLine[] = [];
      let eventsUsed = 0;
      for (const p of d.items) {
        const start = p.history.findIndex((x) => x !== null);
        const open = await onOrderQty(tx, p.skuId, branchId);
        const onOrder = Number(open.purchaseOrders) + Number(open.requisitions);
        const lead = (await leadDaysForProduct(tx, p.skuId))?.days ?? 7;
        const base = seasonalPlan({
          history: start < 0 ? [] : p.history.slice(start),
          startInWeeks: win.startInWeeks,
          weeks: win.weeks,
          onHand: p.onHand - p.reserved,
          onOrder,
          leadTimeDays: lead,
          today: d.asOf,
        });
        const events = base.windowFrom && base.windowTo ? await listEvents(tx, { from: base.windowFrom, to: base.windowTo }) : [];
        const { plan, applied } = applyEvents(base, events, { skuId: p.skuId, branchId, covered: p.onHand - p.reserved + onOrder });
        eventsUsed += applied.length;
        lines.push({ skuId: p.skuId, skuName: p.skuName, plan });
      }
      const total = totalCataloguePlan(lines);
      await logInvocation(tx, {
        tool: 'ai.season_catalogue',
        outcome: 'OK',
        input: f,
        output: { planned: total.planned, units: total.totalUnitsToBuy },
        summary: `${total.planned}/${total.products} products planned`,
      });
      return {
        asOf: d.asOf,
        branchId,
        season: win.season,
        window: { startInWeeks: win.startInWeeks, weeks: win.weeks },
        ...total,
        eventsUsed,
        lines: lines.map((l) => ({ skuId: l.skuId, skuName: l.skuName, ...l.plan })),
        modelVersion: MODEL_VERSION,
      };
    });
  }

  // ---- UC-381 data-quality dashboard: per source and per branch -------------------------------------------------------------------------------------------------------
  @Get('ai/data-quality/dashboard')
  @RequirePermission('ai.assistant.use')
  qualityDashboard(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the data-quality dashboard');
    const f = singleValued<{ branch?: string }>(q, ['branch']);
    const only = f.branch === undefined ? undefined : this.branch(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.quality_dashboard');
      const sc = this.scope(req);
      const branches = (
        await tx.query<{ id: string; name: string }>(
          `SELECT id, name FROM org.branch WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[])) AND ($2::uuid IS NULL OR id = $2) ORDER BY seq, id`,
          [sc.length ? [...sc] : null, only ?? null],
        )
      ).rows;
      const w = this.who(req);
      const perBranch = [];
      for (const b of branches) perBranch.push(await branchStockQuality(tx, w, b.id, b.name));
      const others = await otherSourcesQuality(tx, w);
      const measured = perBranch.filter((b) => b.score !== null);
      const stockScore = measured.length ? Math.round(measured.reduce((s, b) => s + (b.score as number), 0) / measured.length) : null;
      const sources = [
        {
          source: 'STOCK_HISTORY',
          state: stockScore === null ? 'INSUFFICIENT_DATA' : 'OK',
          score: stockScore,
          band: stockScore === null ? null : stockScore >= 80 ? 'GOOD' : stockScore >= 55 ? 'FAIR' : 'POOR',
          checked: perBranch.reduce((s, b) => s + b.products, 0),
          reason: stockScore === null ? 'no product has sales history yet' : null,
        },
        ...others.sources.map((s) => ({
          source: s.source,
          state: s.state,
          score: s.score,
          band: s.band,
          checked: s.checked,
          reason: s.reason,
          issues: s.issues,
        })),
      ];
      const scored = sources.filter((s) => s.score !== null);
      const out = {
        overall: scored.length ? Math.round(scored.reduce((s, x) => s + (x.score as number), 0) / scored.length) : null,
        sources,
        branches: perBranch,
        notScanned: others.notScanned,
        note: 'Customers, prices and suppliers belong to the whole franchise, so they have one score; stock history is scored per branch.',
      };
      await logInvocation(tx, {
        tool: 'ai.quality_dashboard',
        outcome: 'OK',
        input: f,
        output: { overall: out.overall },
        summary: `quality ${out.overall ?? 'n/a'}`,
      });
      return { ...out, trend: await qualityHistory(tx, { days: 30, scope: sc }), modelVersion: MODEL_VERSION };
    });
  }
  @Get('ai/data-quality/history')
  @RequirePermission('ai.assistant.use')
  qualityTrend(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the data-quality history');
    const f = singleValued<{ source?: string; branch?: string; days?: string }>(q, ['source', 'branch', 'days']);
    return this.read(req, async (tx) => ({
      items: await qualityHistory(tx, {
        source: f.source,
        branchId: f.branch === undefined ? undefined : this.branch(req, f.branch),
        days: intIn(f.days, 'days', 1, 730, 90),
        scope: this.scope(req),
      }),
    }));
  }

  // ---- UC-387 gradient-boosting challenger, shadow run, applied method ------------------------------------------------------------------------------------------------
  @Get('ai/forecast/compare/gbm')
  @RequirePermission('ai.assistant.use')
  compareGbmRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the comparison');
    const f = singleValued<{ product?: string; branch?: string }>(q, ['product', 'branch']);
    const skuId = idOf(f.product, 'product');
    const branchId = this.branch(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.forecast_compare_gbm');
      const s = await this.series(tx, req, skuId, branchId, 104);
      const comparison = compareGbm(s.history, 52, s.day);
      await logInvocation(tx, {
        tool: 'ai.forecast_compare_gbm',
        outcome: 'OK',
        input: f,
        output: comparison,
        summary: `${comparison.state} ${comparison.decision ?? ''}`,
      });
      return { comparison, modelVersion: MODEL_VERSION, asOf: s.day };
    });
  }
  /** Stores the comparison so a clearly better challenger can be proposed for promotion (POST /ai/promotions). Storing changes no forecast. */
  @Post('ai/forecast/compare/gbm/save')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  saveGbm(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.view', 'the comparison');
    const b = obj(body);
    const skuId = idOf(b.product, 'product');
    const branchId = this.branch(req, b.branch);
    return this.write(
      req,
      res,
      'ai.forecast_compare_gbm.save',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.forecast_compare_gbm');
        const s = await this.series(tx, req, skuId, branchId, 104);
        return saveComparison(tx, skuId, branchId, compareGbm(s.history, 52, s.day));
      },
      { skuId, branchId },
    );
  }
  /** Records the challenger's forecast next to the champion's for the coming week and scores every shadow week that is over. Changes no forecast anyone sees. */
  @Post('ai/forecast/shadow/run')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  shadowRun(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.view', 'the shadow run');
    const branchId = this.branch(req, obj(body).branch);
    return this.write(
      req,
      res,
      'ai.shadow.run',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.shadow_run');
        const r = await runShadow(tx, this.who(req), branchId);
        await logInvocation(tx, {
          tool: 'ai.shadow_run',
          outcome: 'OK',
          input: { branchId },
          output: r,
          summary: `${r.recorded} recorded, ${r.scored} scored`,
        });
        return { ...r, challenger: CHALLENGER, note: 'Shadow forecasts are stored for comparison only; the forecast shown to people is not changed.' };
      },
      { branchId },
    );
  }
  @Get('ai/forecast/shadow/report')
  @RequirePermission('ai.assistant.use')
  shadowReportRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'the shadow report');
    const f = singleValued<{ product?: string; branch?: string }>(q, ['product', 'branch']);
    return this.read(req, async (tx) => ({
      items: await shadowReport(tx, {
        skuId: f.product === undefined ? undefined : idOf(f.product, 'product'),
        branchId: f.branch === undefined ? undefined : this.branch(req, f.branch),
      }),
    }));
  }
  @Get('ai/forecast/method')
  @RequirePermission('ai.assistant.use')
  methodRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; branch?: string }>(q, ['product', 'branch']);
    const skuId = idOf(f.product, 'product');
    const branchId = this.branch(req, f.branch);
    return this.read(req, async (tx) => ({ skuId, branchId, ...(await effectiveMethod(tx, skuId, branchId)) }));
  }
  @Get('ai/forecast/methods')
  @RequirePermission('ai.assistant.use')
  methodsRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string }>(q, ['branch']);
    return this.read(req, async (tx) => ({ items: await listMethods(tx, f.branch === undefined ? undefined : this.branch(req, f.branch)) }));
  }
  /** Adopts the method of an APPROVED promotion for one product at one branch. Without an approved promotion nothing is switched (also a database trigger). */
  @Put('ai/forecast/method')
  @RequirePermission('ai.governance.manage')
  applyMethodRoute(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const skuId = idOf(b.product, 'product');
    const branchId = this.branch(req, b.branch);
    const promotionId = idOf(b.promotionId, 'promotionId');
    return this.write(req, res, 'ai.forecast_method.apply', (tx) => applyMethod(tx, skuId, branchId, promotionId), { skuId, branchId, promotionId });
  }
  /** Back to the baseline in one call. */
  @Post('ai/forecast/method/reset')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  resetMethodRoute(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const skuId = idOf(b.product, 'product');
    const branchId = this.branch(req, b.branch);
    return this.write(req, res, 'ai.forecast_method.reset', (tx) => resetMethod(tx, skuId, branchId), { skuId, branchId });
  }

  // ---- UC-260 repeat-purchase prediction (SRC-185) and campaign drafts ------------------------------------------------------------------------------------------------
  @Get('ai/customers/repeat-purchase')
  @RequirePermission('ai.assistant.use')
  repeat(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'customer.view', 'customer purchase patterns');
    const f = singleValued<{ branch?: string; state?: string; limit?: string }>(q, ['branch', 'state', 'limit']);
    const states = ['NOT_ENOUGH_PURCHASES', 'IRREGULAR', 'ON_TRACK', 'DUE_SOON', 'OVERDUE'];
    if (f.state !== undefined && !states.includes(f.state)) throw bad('state', `must be one of ${states.join(', ')}`);
    const branchId = f.branch === undefined ? undefined : this.branch(req, f.branch);
    const limit = intIn(f.limit, 'limit', 1, 1000, 200);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.repeat_purchase');
      const p = await purchaseDaysByCustomer(tx, this.access(req), { branchId });
      const all: (RepeatPrediction & { label: string })[] = p.items.map((c) => ({ ...repeatPurchase(c.customerId, c.dates, p.asOf), label: c.label }));
      const counts: Record<string, number> = Object.fromEntries(states.map((s) => [s, 0]));
      for (const r of all) counts[r.state] = (counts[r.state] ?? 0) + 1;
      const order = (s: string): number => ['OVERDUE', 'DUE_SOON', 'ON_TRACK', 'IRREGULAR', 'NOT_ENOUGH_PURCHASES'].indexOf(s);
      const items = all
        .filter((r) => f.state === undefined || r.state === f.state)
        .sort((a, b) => order(a.state) - order(b.state) || (b.daysOverdue ?? 0) - (a.daysOverdue ?? 0) || a.customerId.localeCompare(b.customerId))
        .slice(0, limit);
      await logInvocation(tx, { tool: 'ai.repeat_purchase', outcome: 'OK', input: f, output: counts, summary: `${all.length} customers` });
      return {
        asOf: p.asOf,
        counts,
        items,
        note: "Predicted from each customer's own purchase days only. A customer with fewer than 4 purchase days is not predicted. Nothing is sent.",
        modelVersion: MODEL_VERSION,
      };
    });
  }
  /** Churn-risk customers who have PROMOTIONAL consent on the channel, as a DRAFT list for a person to review. Nothing is sent: sending belongs to messaging (M14). */
  @Post('ai/campaigns/drafts')
  @RequirePermission('ai.recommendation.decide')
  draftCampaign(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'customer.view', 'a customer list');
    const b = obj(body);
    const channel = b.channel;
    if (typeof channel !== 'string' || !(CHANNELS as readonly string[]).includes(channel)) throw bad('channel', `one of ${CHANNELS.join(', ')}`);
    const wantStates = Array.isArray(b.states) ? b.states : ['INACTIVE', 'AT_RISK'];
    if (wantStates.length === 0 || wantStates.some((s) => s !== 'INACTIVE' && s !== 'AT_RISK')) throw bad('states', 'a list of INACTIVE and/or AT_RISK');
    const branchId = b.branch === undefined ? undefined : this.branch(req, b.branch);
    return this.write(
      req,
      res,
      'ai.campaign.draft',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.campaign_draft');
        const sc = branchId ? [branchId] : this.scope(req);
        const sig = await customerSignals(tx, this.access(req, sc));
        const risky = sig.items.map(churnRisk).filter((c) => wantStates.includes(c.state));
        if (risky.length > 5000) throw bad('branch', 'more than 5000 customers match; narrow the draft to one branch');
        const audience: AudienceMember[] = [];
        const excluded = { noConsentOnFile: 0, consentWithdrawn: 0 };
        for (const c of risky) {
          const st = await consentState(tx, c.customerId, 'PROMOTIONAL', channel);
          if (st === 'GRANTED') audience.push({ customerId: c.customerId, state: c.state, daysSincePurchase: c.daysSincePurchase });
          else if (st === 'WITHDRAWN') excluded.consentWithdrawn++;
          else excluded.noConsentOnFile++;
        }
        const draft = await createCampaignDraft(tx, {
          name: b.name,
          channel,
          criteria: { states: wantStates, branchId: branchId ?? null, purpose: 'PROMOTIONAL', churnRiskCustomers: risky.length },
          audience,
          excluded,
        });
        await logInvocation(tx, {
          tool: 'ai.campaign_draft',
          outcome: 'OK',
          input: { channel, wantStates, branchId },
          output: { size: audience.length, excluded },
          summary: `draft of ${audience.length}`,
        });
        return { ...draft, audience: this.named(draft.audience, sig.items) };
      },
      { channel, wantStates, branchId },
    );
  }
  private named(audience: AudienceMember[], items: { customerId: string; label: string }[]) {
    const label = new Map(items.map((i) => [i.customerId, i.label]));
    return audience.map((m) => ({ ...m, label: label.get(m.customerId) ?? 'Customer' }));
  }
  @Get('ai/campaigns/drafts')
  @RequirePermission('ai.assistant.use')
  drafts(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'customer.view', 'campaign drafts');
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listCampaignDrafts(tx, f.status), notice: DRAFT_NOTICE }));
  }
  @Get('ai/campaigns/drafts/:id')
  @RequirePermission('ai.assistant.use')
  draftOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    this.need(req, 'customer.view', 'campaign drafts');
    return this.read(req, async (tx) => {
      const d = await getCampaignDraft(tx, id);
      const sig = await customerSignals(tx, this.access(req));
      return { ...d, audience: this.named(d.audience, sig.items) };
    });
  }
  /** A different person approves or discards. On approval the consent is checked again and a customer who withdrew since is dropped. Nothing is sent either way. */
  @Post('ai/campaigns/drafts/:id/decision')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  decideDraft(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'customer.view', 'campaign drafts');
    const b = obj(body);
    return this.write(
      req,
      res,
      'ai.campaign.decide',
      async (tx) => {
        const d = await getCampaignDraft(tx, id);
        const still = new Set<string>();
        if (d.status === 'DRAFT' && b.decision === 'APPROVED')
          for (const m of d.audience) if ((await consentState(tx, m.customerId, 'PROMOTIONAL', d.channel)) === 'GRANTED') still.add(m.customerId);
        const out = await decideCampaignDraft(tx, id, b, still);
        return { ...out, audience: undefined, notice: DRAFT_NOTICE };
      },
      { id },
    );
  }

  // ---- UC-270 plan quota and the evaluation report --------------------------------------------------------------------------------------------------------------------
  /** The quota in force: the lower of the plan's AI limit (M01) and the franchise's own setting. Reading it refreshes the plan figure. */
  @Get('ai/quota')
  @RequirePermission('ai.governance.manage')
  quota(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => {
      const plan = await syncPlanQuotaFromPlan(tx);
      const u = await usageThisMonth(tx);
      return {
        effectiveQuota: u.quota,
        limitedBy: u.limitedBy,
        franchiseQuota: u.franchiseQuota,
        planQuota: plan.quota,
        planSyncedAt: plan.syncedAt,
        used: u.used,
        remaining: Math.max(0, u.quota - u.used),
        note:
          plan.quota === null
            ? 'The plan sets no AI limit (limit.ai_quota_units is not set or is unlimited), so the franchise setting applies.'
            : 'The plan limit counts AI calls a month. The lower of the plan limit and the franchise setting applies.',
      };
    });
  }
  private async evaluation(tx: Tx, req: AuthedRequest, days: number, branch: string | undefined) {
    const sc = this.scope(req);
    const branches = (
      await tx.query<{ id: string; name: string }>(
        `SELECT id, name FROM org.branch WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[])) AND ($2::uuid IS NULL OR id = $2) ORDER BY seq, id`,
        [sc.length ? [...sc] : null, branch ?? null],
      )
    ).rows;
    const viewer = { scope: sc, perms: req.subject!.permissions ?? [] };
    const accuracy = [];
    for (const b of branches) accuracy.push({ branchId: b.id, branch: b.name, points: await accuracyHistory(tx, b.id, days) });
    const plan = await getPlanQuota(tx);
    const usage = await usageThisMonth(tx);
    return {
      generatedAt: new Date().toISOString(),
      days,
      modelVersion: MODEL_VERSION,
      accuracyTrend: accuracy,
      comparisons: await comparisonHistory(tx, { limit: 100 }),
      promotions: await listPromotions(tx),
      methodsInForce: await listMethods(tx),
      shadow: await shadowReport(tx),
      driftCases: await listRisks(tx, { kind: 'DRIFT', limit: 100 }, viewer),
      qualityTrend: await qualityHistory(tx, { days, scope: sc }),
      usage: {
        ...usage,
        planQuota: plan.quota,
        planSyncedAt: plan.syncedAt,
        settings: await getSetting(tx).then((s) => ({ enabled: s.enabled, monthlyQuota: s.monthlyQuota })),
      },
    };
  }
  @Get('ai/evaluation/report')
  @RequirePermission('ai.governance.manage')
  evaluationReport(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ days?: string; branch?: string }>(q, ['days', 'branch']);
    const branch = f.branch === undefined ? undefined : this.branch(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.evaluation_report');
      const r = await this.evaluation(tx, req, intIn(f.days, 'days', 7, 730, 90), branch);
      await logInvocation(tx, {
        tool: 'ai.evaluation_report',
        outcome: 'OK',
        input: f,
        output: { comparisons: r.comparisons.length, promotions: r.promotions.length },
        summary: 'evaluation report',
      });
      return r;
    });
  }
  /** The same report as one CSV a person can open in a spreadsheet or print. There is no PDF library in the system, so there is no PDF. */
  @Get('ai/evaluation/report.csv')
  @RequirePermission('ai.governance.manage')
  evaluationCsv(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const f = singleValued<{ days?: string; branch?: string }>(q, ['days', 'branch']);
    const branch = f.branch === undefined ? undefined : this.branch(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.evaluation_report');
      const r = await this.evaluation(tx, req, intIn(f.days, 'days', 7, 730, 90), branch);
      await logInvocation(tx, { tool: 'ai.evaluation_report', outcome: 'OK', input: f, output: { csv: true }, summary: 'evaluation report csv' });
      const csv = sectionsToCsv([
        { title: 'AI evaluation report', columns: ['generated at', 'window days', 'model version'], rows: [[r.generatedAt, r.days, r.modelVersion]] },
        {
          title: 'Forecast accuracy trend',
          columns: ['branch', 'date', 'products measured', 'error (WAPE)', 'naive error', 'beats naive %', 'model'],
          rows: r.accuracyTrend.flatMap((b) => b.points.map((p) => [b.branch, p.takenOn, p.products, p.wape, p.naiveWape, p.beatsNaivePct, p.modelVersion])),
        },
        {
          title: 'Champion-challenger comparisons',
          columns: ['date', 'product', 'branch', 'periods', 'decision', 'best method'],
          rows: r.comparisons.map((c) => [c.createdAt, c.subjectRef, c.branchId, c.folds, c.decision, c.best]),
        },
        {
          title: 'Promotions',
          columns: ['date', 'method', 'status', 'proposed by', 'decided by', 'reason'],
          rows: r.promotions.map((p) => [p.createdAt, p.methodId, p.status, p.proposedBy, p.decidedBy, p.note]),
        },
        {
          title: 'Shadow comparison',
          columns: ['challenger', 'scored weeks', 'open weeks', 'champion error', 'challenger error', 'verdict'],
          rows: r.shadow.map((s) => [s.challenger, s.scored, s.open, s.championWape, s.challengerWape, s.verdict]),
        },
        {
          title: 'Drift cases',
          columns: ['date', 'status', 'severity', 'title'],
          rows: r.driftCases.map((c) => [c.createdAt, c.status, c.severity, c.title]),
        },
        {
          title: 'Usage this month',
          columns: ['tool', 'calls'],
          rows: [
            ...r.usage.byTool.map((t) => [t.tool, t.calls]),
            ['TOTAL USED', r.usage.used],
            ['EFFECTIVE QUOTA', r.usage.quota],
            ['PLAN QUOTA', r.usage.planQuota],
            ['FRANCHISE QUOTA', r.usage.franchiseQuota],
          ],
        },
      ]);
      return this.csv(res, `ai-evaluation-${r.generatedAt.slice(0, 10)}.csv`, csv);
    });
  }
}
