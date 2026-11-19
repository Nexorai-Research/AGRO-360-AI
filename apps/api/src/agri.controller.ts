// Franchise-scope M08 API for villages and territories, farms and plots, the crop master, crop plans / cycles and purchase plans (UC-142, 143, 157, 158, 337..339, 341).
// Thin adapters over #customer: the tenant comes ONLY from the verified token, every route declares a permission, every mutation requires an Idempotency-Key and runs in one tenant
// transaction, and reads of a customer's data answer 404 for a customer of another franchise.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, dec, toFixed, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  addVariety,
  createCrop,
  createFarm,
  createPlan,
  createPlot,
  createPurchasePlan,
  createTerritory,
  createVillage,
  demandEstimate,
  getCrop,
  getPlan,
  getPurchasePlan,
  importVillages,
  listCrops,
  listFarms,
  listPlans,
  listPurchasePlans,
  listTerritories,
  listVillages,
  logPlanStage,
  planLog,
  planVariation,
  planWindow,
  plotHistory,
  reviewCrop,
  setCropStatus,
  setPurchasePlanStatus,
  setTerritoryAssignees,
  territoriesOfOfficer,
  territoryAssignmentHistory,
  transitionPlan,
  updateFarm,
  updatePlan,
  updatePlot,
  updatePurchasePlan,
  deletePurchasePlan,
  updateTerritory,
  updateVillage,
  upcomingNeeds,
  getTerritory,
  getVillage,
} from '#customer';
import { customerPurchases } from '#sales';
import { parseExpectedVersion } from '#platform';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { scopeOf } from './territory-scope.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
type TxOf = Parameters<Parameters<typeof withTenant>[2]>[0];

/** Shared plumbing of the M08 controllers (same contract as the sales and organisation controllers). */
export abstract class CrmBase {
  protected readonly pool: Pool;
  constructor(pool: Pool) {
    this.pool = pool;
  }
  protected ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  protected has(req: AuthedRequest, code: string): boolean {
    const p = req.subject!.permissions;
    return p ? p.includes(code) : false;
  }
  protected read<T>(req: AuthedRequest, fn: (tx: TxOf) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  protected async write<T>(req: AuthedRequest, res: Res, scope: string, work: (tx: TxOf) => Promise<T>, extra?: unknown): Promise<T> {
    readIdempotencyKey(req.headers);
    const r = await runIdempotent(
      this.pool,
      this.ctx(req),
      { headers: req.headers, method: req.method, path: pathOf(req), body: extra === undefined ? req.body : { body: req.body, extra } },
      scope,
      work,
    );
    if (r.replayed) res.setHeader('Idempotent-Replay', 'true');
    return r.result;
  }
  protected version(req: AuthedRequest, body: Record<string, unknown>): number {
    const h = req.headers['if-match'];
    return parseExpectedVersion(Array.isArray(h) ? h[0] : (h ?? body.expectedVersion));
  }
  protected clean(b: Record<string, unknown>): Record<string, unknown> {
    const { expectedVersion: _v, ...rest } = b;
    return rest;
  }
}

@Controller()
export class AgriController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }

  // ---- UC-157 villages ---------------------------------------------------------------------------------------------------------------------------------
  @Get('villages') @RequirePermission('customer.view') villages(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{
      q?: string;
      stateCode?: string;
      district?: string;
      taluka?: string;
      territoryId?: string;
      unassigned?: string;
      status?: string;
      limit?: string;
    }>(q, ['q', 'stateCode', 'district', 'taluka', 'territoryId', 'unassigned', 'status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listVillages(tx, {
        ...(f.q ? { q: f.q } : {}),
        ...(f.stateCode ? { stateCode: f.stateCode } : {}),
        ...(f.district ? { district: f.district } : {}),
        ...(f.taluka ? { taluka: f.taluka } : {}),
        ...(f.territoryId ? { territoryId: f.territoryId } : {}),
        ...(f.unassigned === 'true' ? { unassigned: true } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('villages') @RequirePermission('territory.manage') postVillage(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'customer.village.create', (tx) => createVillage(tx, body));
  }
  @Post('villages/import') @RequirePermission('territory.manage') importVillageCsv(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.village.import', (tx) => importVillages(tx, body));
  }
  @Get('villages/:id') @RequirePermission('customer.view') village(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getVillage(tx, id));
  }
  @Patch('villages/:id') @RequirePermission('territory.manage') patchVillage(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.village.update', (tx) => updateVillage(tx, id, this.clean(b), v), { v });
  }

  // ---- UC-157 territories, UC-158 field officers -----------------------------------------------------------------------------------------------------
  @Get('territories') @RequirePermission('customer.view') territories(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTerritories(tx) }));
  }
  /** The territories assigned to the caller (the field officer's own list). */
  @Get('territories/mine') @RequirePermission('customer.view') mine(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await territoriesOfOfficer(tx, req.subject!.directoryUserId ?? req.subject!.userId) }));
  }
  @Post('territories') @RequirePermission('territory.manage') postTerritory(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.territory.create', (tx) => createTerritory(tx, body));
  }
  @Get('territories/:id') @RequirePermission('customer.view') territory(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getTerritory(tx, id));
  }
  @Patch('territories/:id') @RequirePermission('territory.manage') patchTerritory(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.territory.update', (tx) => updateTerritory(tx, id, this.clean(b), v), { v });
  }
  @Put('territories/:id/assignees') @RequirePermission('territory.assign') putAssignees(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.territory.assign', (tx) => setTerritoryAssignees(tx, id, body));
  }
  @Get('territories/:id/assignments') @RequirePermission('customer.view') assignments(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await territoryAssignmentHistory(tx, id) }));
  }

  // ---- UC-142 / 337 / 338 farms and plots ---------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/farms') @RequirePermission('customer.view') farms(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ includeArchived?: string }>(q, ['includeArchived']);
    // a stored location is personal data: only people who maintain farms see it
    return this.read(req, async (tx) => ({
      items: await listFarms(tx, id, { includeArchived: f.includeArchived === 'true', showGeo: this.has(req, 'customer.farm') }),
    }));
  }
  @Post('customers/:id/farms') @RequirePermission('customer.farm') postFarm(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.farm.create', (tx) => createFarm(tx, id, body), { id });
  }
  @Patch('customers/:id/farms/:farmId') @RequirePermission('customer.farm') patchFarm(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('farmId') farmId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.farm.update', (tx) => updateFarm(tx, id, farmId, this.clean(b), v), { id, farmId, v });
  }
  @Post('customers/:id/plots') @RequirePermission('customer.farm') postPlot(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.plot.create', (tx) => createPlot(tx, id, body), { id });
  }
  @Patch('customers/:id/plots/:plotId') @RequirePermission('customer.farm') patchPlot(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('plotId') plotId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.plot.update', (tx) => updatePlot(tx, id, plotId, this.clean(b), v), { id, plotId, v });
  }
  /** UC-339: the unbroken crop history of one plot across seasons. */
  @Get('customers/:id/plots/:plotId/history') @RequirePermission('customer.view') plotCrops(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('plotId') plotId: string,
  ) {
    return this.read(req, async (tx) => ({ items: await plotHistory(tx, id, plotId) }));
  }

  // ---- crop master ---------------------------------------------------------------------------------------------------------------------------------------
  @Get('crops') @RequirePermission('customer.view') crops(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; season?: string; status?: string }>(q, ['q', 'season', 'status']);
    return this.read(req, async (tx) => ({
      items: await listCrops(tx, { ...(f.q ? { q: f.q } : {}), ...(f.season ? { season: f.season } : {}), ...(f.status ? { status: f.status } : {}) }),
    }));
  }
  @Get('crops/:id') @RequirePermission('customer.view') crop(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getCrop(tx, id));
  }
  @Post('crops') @RequirePermission('customer.crop') postCrop(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'customer.crop.create', (tx) => createCrop(tx, body));
  }
  @Post('crops/:id/varieties') @RequirePermission('customer.crop') postVariety(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.crop.variety', (tx) => addVariety(tx, id, body), { id });
  }
  @Post('crops/:id\\:review') @HttpCode(200) @RequirePermission('agri.reference.manage') review(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.crop.review', (tx) => reviewCrop(tx, id, body ?? {}), { id });
  }
  @Post('crops/:id/status') @HttpCode(200) @RequirePermission('agri.reference.manage') cropStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.crop.status', (tx) => setCropStatus(tx, id, obj(body).status), { id });
  }

  // ---- UC-143 / 339 crop plans and cycles -----------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/crop-plans') @RequirePermission('customer.view') plans(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ season?: string; year?: string; status?: string }>(q, ['season', 'year', 'status']);
    return this.read(req, async (tx) => ({
      items: await listPlans(tx, id, {
        ...(f.season ? { season: f.season } : {}),
        ...(f.year ? { year: Number(f.year) } : {}),
        ...(f.status ? { status: f.status } : {}),
      }),
    }));
  }
  @Post('customers/:id/crop-plans') @RequirePermission('customer.crop') postPlan(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.crop_plan.create', (tx) => createPlan(tx, id, body), { id });
  }
  @Get('customers/:id/crop-plans/:planId') @RequirePermission('customer.view') plan(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
  ) {
    return this.read(req, (tx) => getPlan(tx, id, planId));
  }
  @Patch('customers/:id/crop-plans/:planId') @RequirePermission('customer.crop') patchPlan(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.crop_plan.update', (tx) => updatePlan(tx, id, planId, this.clean(b), v), { id, planId, v });
  }
  @Post('customers/:id/crop-plans/:planId/transition') @HttpCode(200) @RequirePermission('customer.crop') transition(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.crop_plan.transition', (tx) => transitionPlan(tx, id, planId, this.clean(obj(body))), { id, planId });
  }
  @Post('customers/:id/crop-plans/:planId/stage') @RequirePermission('customer.crop') stage(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.crop_plan.stage', async (tx) => ({ items: await logPlanStage(tx, id, planId, body) }), { id, planId });
  }
  @Get('customers/:id/crop-plans/:planId/log') @RequirePermission('customer.view') log(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
  ) {
    return this.read(req, async (tx) => ({ items: await planLog(tx, id, planId) }));
  }

  // ---- UC-341 seasonal purchase plans ---------------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/purchase-plans') @RequirePermission('customer.view') purchasePlans(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listPurchasePlans(tx, id) }));
  }
  @Post('customers/:id/purchase-plans') @RequirePermission('crm.plan.manage') postPurchasePlan(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.purchase_plan.create', (tx) => createPurchasePlan(tx, id, body), { id });
  }
  @Get('customers/:id/purchase-plans/:planId') @RequirePermission('customer.view') purchasePlan(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
  ) {
    return this.read(req, (tx) => getPurchasePlan(tx, id, planId));
  }
  @Patch('customers/:id/purchase-plans/:planId') @RequirePermission('crm.plan.manage') patchPurchasePlan(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.purchase_plan.update', (tx) => updatePurchasePlan(tx, id, planId, this.clean(b), v), { id, planId, v });
  }
  @Delete('customers/:id/purchase-plans/:planId') @HttpCode(200) @RequirePermission('crm.plan.manage') removePurchasePlan(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.purchase_plan.delete', (tx) => deletePurchasePlan(tx, id, planId), { id, planId });
  }
  @Post('customers/:id/purchase-plans/:planId/status') @HttpCode(200) @RequirePermission('crm.plan.manage') purchasePlanStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.purchase_plan.status', (tx) => setPurchasePlanStatus(tx, id, planId, obj(body).status), { id, planId });
  }
  /** Planned against bought in the plan's season (UC-341: variation tracked vs actual purchases). Actuals come from M07 invoices net of returns. */
  @Get('customers/:id/purchase-plans/:planId/variation') @RequirePermission('customer.view') variation(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('planId') planId: string,
  ) {
    return this.read(req, async (tx) => {
      const plan = await getPurchasePlan(tx, id, planId);
      const w = planWindow(plan.season, plan.seasonYear);
      return {
        plan: { id: plan.id, season: plan.season, seasonYear: plan.seasonYear, status: plan.status },
        window: w,
        lines: planVariation(plan, await actualBySku(tx, id, w, plan, req.subject!.branchScope)),
      };
    });
  }
  /** Confirmed plans' demand by product for a season, optionally for one village or territory (UC-341: plans feed demand estimates). */
  @Get('crm/demand-estimate') @RequirePermission('customer.view') demand(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ season?: string; year?: string; villageId?: string; territoryId?: string; includeDraft?: string }>(q, [
      'season',
      'year',
      'villageId',
      'territoryId',
      'includeDraft',
    ]);
    if (!f.season || !f.year || !Number.isInteger(Number(f.year)))
      throw new DomainError('VALIDATION_FAILED', 'season and year are required', { errors: [{ field: 'season', message: 'season and year are required' }] });
    return this.read(req, async (tx) => ({
      items: await demandEstimate(tx, {
        season: f.season!,
        year: Number(f.year),
        ...(f.villageId ? { villageId: f.villageId } : {}),
        ...(f.territoryId ? { territoryId: f.territoryId } : {}),
        includeDraft: f.includeDraft === 'true',
        ...scopeOf(req.subject!),
      }),
    }));
  }
  /** Confirmed plan lines needed in the next N days: the feed for purchase reminders (delivery is M14's job). */
  @Get('crm/purchase-reminders') @RequirePermission('crm.plan.manage') reminders(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ days?: string }>(q, ['days']);
    const days = f.days ? Number(f.days) : 14;
    if (!Number.isInteger(days) || days < 1 || days > 120)
      throw new DomainError('VALIDATION_FAILED', 'days: must be 1-120', { errors: [{ field: 'days', message: 'must be 1-120' }] });
    return this.read(req, async (tx) => ({ items: await upcomingNeeds(tx, days) }));
  }
}

/** Quantity bought per product (net of returns, cancelled invoices ignored) inside a window, for the products a purchase plan names. Exact decimals. */
async function actualBySku(
  tx: TxOf,
  customerId: string,
  w: { from: string; to: string },
  plan: { lines: { skuId: string | null }[] },
  scope: readonly string[],
): Promise<Map<string, string>> {
  const skus = [...new Set(plan.lines.map((l) => l.skuId).filter((x): x is string => !!x))];
  const out = new Map<string, string>();
  for (const sku of skus) {
    const rows = (await customerPurchases(tx, customerId, { from: w.from, to: w.to, skuId: sku, limit: 500, scope })) as {
      qty: string;
      returned: string;
      status: string;
    }[];
    let net = 0n;
    for (const r of rows) if (r.status !== 'CANCELLED') net = net + dec(r.qty) - dec(r.returned);
    out.set(sku, toFixed(net, 3));
  }
  return out;
}
