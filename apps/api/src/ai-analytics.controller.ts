// M15 UC-G11 village demand and purchasing-power trends, UC-G12 crop heatmap and predicted shortage, UC-G14 expansion simulator. All deterministic: the figures are read by the ports in
// ai-analytics-feeds.ts, the maths is in modules/ai/src/domain. Villages under 5 customers are left out; a simulation is labelled as one; nothing is invented when data or factors are missing.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import {
  assertAiAllowed,
  cropHeatmap,
  deleteCropFactor,
  deleteScenario,
  getScenario,
  listCropFactors,
  listScenarios,
  logInvocation,
  parseExpansionInput,
  predictShortage,
  saveCropFactor,
  saveScenario,
  simulateExpansion,
  villageTrends,
} from '#ai';
import type { ExpansionInput } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';
import { today } from './ai-scan.ts';
import { cropAreaFeed, historyMargin, namesOf, shortageFeed, villageSalesFeed } from './ai-analytics-feeds.ts';
import type { Scope } from './ai-analytics-feeds.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const intIn = (v: string | undefined, field: string, def: number, lo: number, hi: number): number => {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw bad(field, `a whole number from ${lo} to ${hi}`);
  return n;
};

@Controller()
export class AiAnalyticsController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private sc(req: AuthedRequest): Scope {
    return { scope: req.subject!.branchScope, perms: req.subject!.permissions ?? [] };
  }
  private branchOpt(req: AuthedRequest, v: string | undefined): string | undefined {
    if (v === undefined || v === '') return undefined;
    if (!UUID.test(v)) throw bad('branch', 'must be an id');
    const scope = req.subject!.branchScope;
    if (scope.length > 0 && !scope.includes(v)) throw new DomainError('NOT_FOUND', 'branch not found');
    return v;
  }

  // ---- UC-G11 ----------------------------------------------------------------------------------------------------------------------------------------------------
  /** Demand by category and season and purchasing-power trend per village; villages with fewer than 5 customers or 10 bills are only counted. */
  @Get('ai/villages/trends')
  @RequirePermission('ai.assistant.use')
  villageTrendsRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string; periodMonths?: string; periods?: string }>(q, ['branch', 'periodMonths', 'periods']);
    const periodMonths = intIn(f.periodMonths, 'periodMonths', 3, 1, 6);
    const periods = intIn(f.periods, 'periods', 4, 2, 6);
    const branchId = this.branchOpt(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.village_trends');
      const asOf = await today(tx);
      const feed = await villageSalesFeed(tx, this.sc(req), { asOf, periodMonths, periods, branchId });
      const out = villageTrends({ asOfMonth: asOf.slice(0, 7), periodMonths, periods, ...feed });
      await logInvocation(tx, {
        tool: 'ai.village_trends',
        outcome: 'OK',
        input: { branchId: branchId ?? null, periodMonths, periods },
        output: { shown: out.villages.length, suppressed: out.suppressedVillages },
        summary: `village trends, ${out.villages.length} shown`,
      });
      return { asOf, periodMonths, periods, ...out };
    });
  }

  // ---- UC-G12 ----------------------------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/crops/heatmap')
  @RequirePermission('ai.assistant.use')
  heatmap(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string }>(q, ['branch']);
    const branchId = this.branchOpt(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.crop_map');
      const t = await today(tx);
      const feed = await cropAreaFeed(tx, this.sc(req), { today: t, branchId });
      const out = cropHeatmap(feed.cells, feed.villages);
      await logInvocation(tx, {
        tool: 'ai.crop_map',
        outcome: 'OK',
        input: { branchId: branchId ?? null },
        output: { villages: out.rows.length, suppressed: out.suppressedVillages },
        summary: `crop heatmap, ${out.rows.length} villages`,
      });
      return { asOf: t, ...out };
    });
  }

  /** Predicted shortage per branch and product for the next `horizonDays`, with a what-if `leadDays` (how long a new order takes to arrive). */
  @Get('ai/crops/shortage')
  @RequirePermission('ai.assistant.use')
  shortage(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string; horizonDays?: string; leadDays?: string }>(q, ['branch', 'horizonDays', 'leadDays']);
    const horizonDays = intIn(f.horizonDays, 'horizonDays', 30, 7, 120);
    const leadDays = intIn(f.leadDays, 'leadDays', 7, 0, 60);
    const branchId = this.branchOpt(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.crop_shortage');
      const t = await today(tx);
      const feed = await shortageFeed(tx, this.sc(req), { today: t, branchId });
      const factors = await listCropFactors(tx);
      const rep = predictShortage({
        today: t,
        horizonDays,
        leadDays,
        plans: feed.plans,
        factors: factors.map((x) => ({ crop: x.crop, skuId: x.skuId, stage: x.stage, fromDas: x.fromDas, toDas: x.toDas, unitsPerAcre: x.unitsPerAcre })),
        onHand: feed.onHand,
        onOrder: feed.onOrder,
      });
      const names = await namesOf(tx, [...new Set(rep.rows.map((r) => r.skuId))], [...new Set(rep.rows.map((r) => r.branchId))]);
      await logInvocation(tx, {
        tool: 'ai.crop_shortage',
        outcome: 'OK',
        input: { branchId: branchId ?? null, horizonDays, leadDays },
        output: { state: rep.state, rows: rep.rows.length, short: rep.rows.filter((r) => r.status === 'SHORT').length },
        summary: `crop shortage, ${rep.rows.length} rows`,
      });
      return {
        asOf: t,
        ...rep,
        unassignedPlans: feed.unassigned,
        rows: rep.rows.map((r) => ({ ...r, product: names.sku.get(r.skuId) ?? null, branch: names.branch.get(r.branchId) ?? null })),
      };
    });
  }

  @Get('ai/crops/factors')
  @RequirePermission('ai.assistant.use')
  factors(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => {
      const items = await listCropFactors(tx);
      const names = await namesOf(tx, [...new Set(items.map((x) => x.skuId))], []);
      return { items: items.map((x) => ({ ...x, product: names.sku.get(x.skuId) ?? null })) };
    });
  }
  @Post('ai/crops/factors')
  @RequirePermission('ai.governance.manage')
  addFactor(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'ai.crop_requirement.create', (tx) => saveCropFactor(tx, null, obj(body), null));
  }
  @Put('ai/crops/factors/:id')
  @RequirePermission('ai.governance.manage')
  putFactor(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const { expectedVersion, ...rest } = obj(body);
    const v = Number(expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw bad('expectedVersion', 'is required (the version you saw)');
    return this.write(req, res, 'ai.crop_requirement.update', (tx) => saveCropFactor(tx, id, rest, v), { id });
  }
  @Delete('ai/crops/factors/:id')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  delFactor(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.crop_requirement.delete', async (tx) => {
      await deleteCropFactor(tx, id);
      return { deleted: true };
    });
  }

  // ---- UC-G14 ----------------------------------------------------------------------------------------------------------------------------------------------------
  /** Runs the simulation. `grossMarginPct` left out = the franchise's own margin over the last 12 months (needs financial report access). */
  private async simulate(tx: Parameters<Parameters<CrmBase['read']>[1]>[0], req: AuthedRequest, raw: Record<string, unknown>) {
    let marginSource: 'FRANCHISE_HISTORY' | 'ENTERED' = 'ENTERED';
    const b = { ...raw };
    if (b.grossMarginPct === undefined || b.grossMarginPct === null) {
      const h = await historyMargin(tx, this.sc(req), await today(tx));
      if (h.marginPct === null) throw bad('grossMarginPct', 'there is no sales history to take your margin from; enter it');
      b.grossMarginPct = h.marginPct;
      marginSource = 'FRANCHISE_HISTORY';
    }
    const input: ExpansionInput = parseExpansionInput(b);
    return simulateExpansion(input, marginSource);
  }
  @Post('ai/expansion/simulate')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  simulateRoute(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.expansion');
      const r = await this.simulate(tx, req, obj(body));
      await logInvocation(tx, {
        tool: 'ai.expansion',
        outcome: 'OK',
        input: r.inputs,
        output: { fingerprint: r.fingerprint, paybackMonth: r.base.paybackMonth },
        summary: 'expansion simulation ' + r.fingerprint,
      });
      return r;
    });
  }
  /** Saves a simulation for the caller: the inputs are stored and the server runs them again, so a client cannot store a result it made up. */
  @Post('ai/expansion/scenarios')
  @RequirePermission('ai.assistant.use')
  save(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    res.status(201);
    return this.write(req, res, 'ai.expansion.save', async (tx) => {
      await assertAiAllowed(tx, 'ai.expansion');
      const r = await this.simulate(tx, req, obj(b.inputs));
      return saveScenario(tx, {
        name: b.name,
        kind: 'EXPANSION',
        inputs: r.inputs as unknown as Record<string, unknown>,
        fingerprint: r.fingerprint,
        result: r as unknown as Record<string, unknown>,
      });
    });
  }
  @Get('ai/expansion/scenarios')
  @RequirePermission('ai.assistant.use')
  list(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: (await listScenarios(tx, 200)).filter((x) => x.kind === 'EXPANSION') }));
  }
  @Get('ai/expansion/scenarios/:id')
  @RequirePermission('ai.assistant.use')
  one(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      const s = await getScenario(tx, id);
      if (s.kind !== 'EXPANSION') throw new DomainError('NOT_FOUND', 'scenario not found');
      return s;
    });
  }
  @Delete('ai/expansion/scenarios/:id')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  remove(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.expansion.delete', async (tx) => {
      const s = await getScenario(tx, id);
      if (s.kind !== 'EXPANSION') throw new DomainError('NOT_FOUND', 'scenario not found');
      await deleteScenario(tx, id);
      return { deleted: true };
    });
  }
}
