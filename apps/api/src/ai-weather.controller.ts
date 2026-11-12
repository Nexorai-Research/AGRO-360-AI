// M15 UC-257 weather alerts. GET /ai/weather shows the latest stored forecast of a branch with its source and time and the alerts the rules make from it; the franchise admin sets the location
// of each branch and the rules, and can fetch now. The scheduled pass fetches too (ai-jobs.ts). Forecast data is never made up: with no forecast, an old one or one that does not cover the next
// 24 hours the answer says so and there is no alert.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import { assertAiAllowed, getLocation, listLocations, listRules, locationOfBranch, logInvocation, saveLocation, saveRule, weatherView } from '#ai';
import type { WeatherProvider } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL, WEATHER_PROVIDER } from './tokens.ts';
import { fetchAndStore } from './weather-provider.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

@Controller()
export class AiWeatherController extends CrmBase {
  private readonly provider: WeatherProvider | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(WEATHER_PROVIDER) provider: WeatherProvider | null) {
    super(pool);
    this.provider = provider;
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private branch(req: AuthedRequest, asked: unknown): string {
    if (typeof asked !== 'string' || !UUID.test(asked)) throw bad('branch', 'is required (an id)');
    if (this.scope(req).length > 0 && !this.scope(req).includes(asked)) throw new DomainError('NOT_FOUND', 'branch not found');
    return asked;
  }

  /** The weather of one location (`location` id) or branch (`branch` id): source, time of the forecast, the next 24 hours in figures and the alerts. Nothing is fetched here. */
  @Get('ai/weather')
  @RequirePermission('ai.assistant.use')
  weather(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ location?: string; branch?: string }>(q, ['location', 'branch']);
    if (!f.location && !f.branch) throw bad('location', 'give a location or a branch');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.weather');
      const loc = f.location ? await getLocation(tx, f.location, this.scope(req)) : await locationOfBranch(tx, this.branch(req, f.branch), this.scope(req));
      const v = await weatherView(tx, loc, new Date());
      await logInvocation(tx, {
        tool: 'ai.weather',
        outcome: 'OK',
        input: f,
        output: { alerts: v.evaluation?.alerts.length ?? 0, stale: v.stale },
        summary: v.unavailable ?? 'weather read',
      });
      return { ...v, providerConfigured: this.provider !== null };
    });
  }

  /** Every location the person may see, each with its alerts: the dashboard widget. */
  @Get('ai/weather/overview')
  @RequirePermission('ai.assistant.use')
  overview(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.weather');
      const now = new Date();
      const items = [];
      for (const l of await listLocations(tx, this.scope(req), true)) items.push(await weatherView(tx, l, now));
      return { items, providerConfigured: this.provider !== null };
    });
  }

  // ---- set up: the franchise admin -----------------------------------------------------------------------------------------------------------------------------
  @Get('ai/weather/locations')
  @RequirePermission('ai.governance.manage')
  locations(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listLocations(tx, this.scope(req)) }));
  }
  /** Sets the point a branch's forecast is taken for. Send If-Match with the version to change an existing one. */
  @Put('ai/weather/locations/:branch')
  @RequirePermission('ai.governance.manage')
  putLocation(@Req() req: AuthedRequest, @Param('branch') branch: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const { expectedVersion, ...rest } = b;
    const v = expectedVersion === undefined ? null : Number(expectedVersion);
    if (v !== null && !Number.isInteger(v)) throw bad('expectedVersion', 'must be a whole number');
    const id = this.branch(req, branch);
    return this.write(req, res, 'ai.weather_location.save', (tx) => saveLocation(tx, id, rest, v), { id });
  }
  @Get('ai/weather/rules')
  @RequirePermission('ai.governance.manage')
  rules(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listRules(tx) }));
  }
  @Put('ai/weather/rules/:code')
  @RequirePermission('ai.governance.manage')
  putRule(@Req() req: AuthedRequest, @Param('code') code: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const { expectedVersion, ...rest } = obj(body);
    const v = Number(expectedVersion);
    if (!Number.isInteger(v) || v < 0) throw bad('expectedVersion', 'is required (the version you saw; 0 for a rule still on its default)');
    return this.write(req, res, 'ai.weather_rule.save', (tx) => saveRule(tx, code, rest, v), { code });
  }

  /** Fetches the forecast for one branch now (the scheduled pass does the same every day). */
  @Post('ai/weather/refresh')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  refresh(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const id = this.branch(req, obj(body).branch);
    const provider = this.provider;
    if (!provider) throw new DomainError('WEATHER_NOT_CONFIGURED', 'no weather provider is configured on the server');
    return this.write(req, res, 'ai.weather.refresh', async (tx) => {
      await assertAiAllowed(tx, 'ai.weather');
      const loc = await locationOfBranch(tx, id, this.scope(req));
      if (!loc || !loc.active) throw new DomainError('NOT_FOUND', 'this branch has no active weather location');
      const r = await fetchAndStore(tx, provider, loc);
      await logInvocation(tx, { tool: 'ai.weather', outcome: 'OK', input: { branch: id }, output: r, summary: `forecast fetched, ${r.hours} hours` });
      return { ...r, view: await weatherView(tx, loc, new Date()) };
    });
  }
}
