// M13 Reports & Analytics API, slice 1: the metric registry (D2906), the default seasons and the saved-view definition check. Thin adapter over #reporting.
// These routes read no business data. Metrics are filtered by the caller's permissions so a cost or margin definition never reaches a user without `reports.financial`.
// Entry gate is `reports.sales` (the only single code every reporting role holds); see M13-OD-03 for the dedicated dashboard / reports permission family.
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { DomainError } from '#kernel';
import { DATASETS, DEFAULT_SEASONS, metricById, validateSeasons, validateView, visibleMetrics } from '#reporting';
import { RequirePermission } from './http.ts';
import type { AuthedRequest } from './http.ts';

const perms = (req: AuthedRequest): readonly string[] => req.subject!.permissions ?? [];

@Controller()
export class ReportingController {
  /** The governed list of metrics the caller may see. */
  @Get('reports/metrics')
  @RequirePermission('reports.sales')
  metrics(@Req() req: AuthedRequest) {
    return { metrics: visibleMetrics(perms(req)) };
  }

  /** One metric definition. A metric the caller may not see answers 404, the same as an unknown id. */
  @Get('reports/metrics/:id')
  @RequirePermission('reports.sales')
  metric(@Req() req: AuthedRequest, @Param('id') id: string) {
    const m = metricById(id);
    if (!m || !perms(req).includes(m.permission)) throw new DomainError('NOT_FOUND', 'metric not found');
    return m;
  }

  /** Datasets and fields a saved view may use, without the fields the caller may not see. */
  @Get('reports/custom/datasets')
  @RequirePermission('reports.sales')
  datasets(@Req() req: AuthedRequest) {
    const p = perms(req);
    return {
      datasets: Object.entries(DATASETS).map(([id, d]) => ({
        id,
        label: d.label,
        measures: d.measures.filter((m) => !d.fields[m]?.permission || p.includes(d.fields[m]!.permission!)),
        fields: Object.entries(d.fields)
          .filter(([, f]) => !f.permission || p.includes(f.permission))
          .map(([key, f]) => ({ key, label: f.label, type: f.type })),
      })),
    };
  }

  /** Checks a saved-view definition (UC-233). Nothing is stored or run yet; the answer lists field errors. */
  @Post('reports/custom/validate')
  @HttpCode(200)
  @RequirePermission('reports.sales')
  validate(@Req() req: AuthedRequest, @Body() body: unknown) {
    const errors = validateView(body, perms(req));
    if (errors.length)
      throw new DomainError('VALIDATION_FAILED', 'the report definition is not valid', { errors: errors.map((message) => ({ field: 'definition', message })) });
    return { valid: true };
  }

  /** The seasons used until a franchise sets its own (UC-231). An assumption, flagged as such. */
  @Get('reports/seasons/defaults')
  @RequirePermission('reports.sales')
  seasons() {
    return {
      assumption: true,
      note: 'Default season months until the franchise sets its own (M13-OD-02).',
      seasons: DEFAULT_SEASONS,
      problems: validateSeasons(DEFAULT_SEASONS),
    };
  }
}
