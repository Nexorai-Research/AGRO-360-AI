// M15 AI API, part 3: model operations and case work. Accuracy over a whole branch with its history (UC-373, UC-251), stored champion-challenger comparisons and the promotion approval record
// (UC-387), drift across products (UC-374), evidence, assignment, due dates and the trend of risk cases (UC-389, UC-385). Thin adapter over #ai; nothing here changes a domain module.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import { weeklyDemandByProduct } from '#inventory';
import {
  MODEL_VERSION,
  addRiskEvidence,
  assertAiAllowed,
  assignRisk,
  compareMethods,
  comparisonHistory,
  decidePromotion,
  detectDrift,
  listPromotions,
  listRiskEvidence,
  logInvocation,
  overdueRisks,
  proposePromotion,
  raiseRisks,
  riskTrend,
  rollingBacktest,
  saveAccuracySnapshot,
  accuracyHistory,
  saveComparison,
  summariseAccuracy,
} from '#ai';
import type { ProductAccuracy } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const UUID = /^[0-9a-f-]{36}$/i;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

@Controller()
export class AiOpsController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  /** Who is looking: their branches and their permissions, so a finding is shown only to a person who may see what it is made of. */
  private viewer(req: AuthedRequest): { scope: readonly string[]; perms: readonly string[] } {
    return { scope: req.subject!.branchScope, perms: req.subject!.permissions ?? [] };
  }
  private branch(req: AuthedRequest, asked: string | undefined): string {
    if (!asked || !UUID.test(asked)) throw bad('branch', 'is required (an id)');
    if (this.scope(req).length > 0 && !this.scope(req).includes(asked)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
    return asked;
  }

  // ---- UC-373 / UC-251 accuracy of a whole branch, with history; UC-374 drift across products -----------------------------------------------------------------
  /** Back-tests the top products of a branch, rolls them up, and keeps one snapshot a day so the trend can be drawn. */
  @Get('ai/forecast/overview')
  @RequirePermission('ai.assistant.use')
  overview(@Req() req: AuthedRequest, @Query() q: unknown) {
    if (!this.has(req, 'inventory.view')) throw new DomainError('FORBIDDEN', 'you may not see stock');
    const f = singleValued<{ branch?: string; limit?: string; save?: string }>(q, ['branch', 'limit', 'save']);
    const branchId = this.branch(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.forecast_overview');
      const d = await weeklyDemandByProduct(
        tx,
        { canSeeValue: false, scope: this.scope(req) },
        { branchId, periods: 52, limit: f.limit ? Number(f.limit) : 40 },
      );
      const items: ProductAccuracy[] = d.items.map((p) => {
        const start = p.history.findIndex((x) => x !== null);
        return { skuId: p.skuId, skuName: p.skuName, accuracy: rollingBacktest(start < 0 ? [] : p.history.slice(start), 52) };
      });
      const summary = summariseAccuracy(items);
      const drifted = d.items
        .map((p) => {
          const start = p.history.findIndex((x) => x !== null);
          return { skuId: p.skuId, skuName: p.skuName, drift: detectDrift(start < 0 ? [] : p.history.slice(start), 52) };
        })
        .filter((x) => x.drift.drifted);
      if (f.save !== 'false') await saveAccuracySnapshot(tx, branchId, d.asOf, summary);
      await logInvocation(tx, {
        tool: 'ai.forecast_overview',
        outcome: 'OK',
        input: { branchId },
        output: summary,
        summary: `${summary.measured}/${summary.products} products measured`,
      });
      return { asOf: d.asOf, branchId, summary, drifted, history: await accuracyHistory(tx, branchId, 90), modelVersion: MODEL_VERSION };
    });
  }
  @Get('ai/forecast/overview/history')
  @RequirePermission('ai.assistant.use')
  overviewHistory(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string; days?: string }>(q, ['branch', 'days']);
    const branchId = this.branch(req, f.branch);
    return this.read(req, async (tx) => ({ items: await accuracyHistory(tx, branchId, f.days ? Number(f.days) : 90) }));
  }
  /** Raises a DRIFT signal in the risk register for every product whose recent error is clearly worse. A signal asks a person to review; nothing is switched. */
  @Post('ai/forecast/drift-scan')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  driftScan(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    if (!this.has(req, 'inventory.view')) throw new DomainError('FORBIDDEN', 'you may not see stock');
    const branchId = this.branch(req, typeof obj(body).branch === 'string' ? (obj(body).branch as string) : undefined);
    return this.write(
      req,
      res,
      'ai.drift.scan',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.drift_scan');
        const d = await weeklyDemandByProduct(tx, { canSeeValue: false, scope: this.scope(req) }, { branchId, periods: 52, limit: 40 });
        const found = d.items
          .map((p) => {
            const start = p.history.findIndex((x) => x !== null);
            return { p, drift: detectDrift(start < 0 ? [] : p.history.slice(start), 52) };
          })
          .filter((x) => x.drift.drifted);
        const r = await raiseRisks(
          tx,
          found.map((x) => ({
            kind: 'DRIFT',
            severity: 'MEDIUM',
            subjectRef: x.p.skuId,
            branchId,
            title: `Forecast for ${x.p.skuName} is getting less accurate`,
            detail: {
              recentWape: x.drift.recentWape,
              referenceWape: x.drift.referenceWape,
              action: x.drift.action,
              link: `/ai/forecast/accuracy?product=${x.p.skuId}&branch=${branchId}`,
            },
            dedupeKey: `DRIFT:${x.p.skuId}:${branchId}`,
          })),
        );
        await logInvocation(tx, { tool: 'ai.drift_scan', outcome: 'OK', input: { branchId }, output: r, summary: `${found.length} products drifting` });
        return { scanned: d.items.length, drifting: found.length, ...r };
      },
      { branchId },
    );
  }

  // ---- UC-387 stored comparisons and promotion records ---------------------------------------------------------------------------------------------------------
  /** Runs the champion-challenger comparison for a product and keeps the result. */
  @Post('ai/forecast/compare/save')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  saveCompare(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    if (!this.has(req, 'inventory.view')) throw new DomainError('FORBIDDEN', 'you may not see stock');
    const b = obj(body);
    const branchId = this.branch(req, typeof b.branch === 'string' ? b.branch : undefined);
    if (typeof b.product !== 'string' || !UUID.test(b.product)) throw bad('product', 'is required (an id)');
    return this.write(
      req,
      res,
      'ai.compare.save',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.forecast_compare');
        const item = (await weeklyDemandByProduct(tx, { canSeeValue: false, scope: this.scope(req) }, { branchId, periods: 52, limit: 200 })).items.find(
          (p) => p.skuId === b.product,
        );
        if (!item) throw new DomainError('NO_RECOMMENDATION', 'this product has not sold at this branch in the last 8 weeks');
        const start = item.history.findIndex((x) => x !== null);
        const c = compareMethods(start < 0 ? [] : item.history.slice(start), 52);
        const stored = await saveComparison(tx, b.product as string, branchId, c);
        await logInvocation(tx, {
          tool: 'ai.forecast_compare',
          outcome: 'OK',
          input: { product: b.product, branchId },
          output: { decision: c.decision, best: c.best },
          summary: 'saved ' + c.decision,
        });
        return { ...stored, note: c.note };
      },
      { product: b.product },
    );
  }
  @Get('ai/forecast/compare/history')
  @RequirePermission('ai.assistant.use')
  compareHistory(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; limit?: string }>(q, ['product', 'limit']);
    return this.read(req, async (tx) => ({ items: await comparisonHistory(tx, { subjectRef: f.product, limit: f.limit ? Number(f.limit) : undefined }) }));
  }
  @Get('ai/promotions')
  @RequirePermission('ai.governance.manage')
  promotions(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listPromotions(tx, f.status) }));
  }
  @Post('ai/promotions')
  @RequirePermission('ai.recommendation.decide')
  propose(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    if (typeof b.comparisonId !== 'string') throw bad('comparisonId', 'is required (an id)');
    return this.write(req, res, 'ai.promotion.propose', (tx) => proposePromotion(tx, b.comparisonId as string), { c: b.comparisonId });
  }
  /** A different person (with the governance permission) approves or rejects. Approval is the record; adopting the method stays a deliberate release step. */
  @Post('ai/promotions/:id/decision')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  decide(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.promotion.decide', (tx) => decidePromotion(tx, id, obj(body)), { id });
  }

  // ---- UC-389 / UC-385 case work -------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/risks/:id/evidence')
  @RequirePermission('ai.recommendation.view')
  evidence(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listRiskEvidence(tx, id, this.viewer(req)) }));
  }
  @Post('ai/risks/:id/evidence')
  @RequirePermission('ai.recommendation.decide')
  addEvidence(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.risk.evidence', (tx) => addRiskEvidence(tx, id, obj(body), this.viewer(req)), { id });
  }
  @Post('ai/risks/:id/assign')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  assign(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.risk.assign', (tx) => assignRisk(tx, id, obj(body), this.viewer(req)), { id });
  }
  @Get('ai/risks-overdue')
  @RequirePermission('ai.recommendation.view')
  overdue(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await overdueRisks(tx, this.viewer(req)) }));
  }
  @Get('ai/risks-trend')
  @RequirePermission('ai.recommendation.view')
  trend(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ days?: string }>(q, ['days']);
    return this.read(req, async (tx) => ({ items: await riskTrend(tx, f.days ? Number(f.days) : 30, this.viewer(req)) }));
  }
}
