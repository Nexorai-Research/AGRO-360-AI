// M13 Reports & Analytics API. Slice 1: the metric registry (D2906), default seasons, saved-view check. Slice 2: dashboards (owner, branch, platform), sales / purchase / inventory / profitability /
// collection / tax / loss / customer / staff / branch-comparison / audit reports, seasonal comparison, saved views with a parameterized compiler, and CSV export of every report.
// Thin adapter over #reporting: the tenant comes ONLY from the verified token; branch scope and permissions are applied in SQL by the report code. Every report is read-only (GET) and reads the
// reporting.ds_* views. Cost and margin need reports.financial; named customers need customer.view. Exports are audited. CSV, XLSX and PDF exports are built without a library.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res, Delete, StreamableFile } from '@nestjs/common';
import { DomainError, withPlatform, writeAudit } from '#kernel';
import { toPlatformContext } from '#auth';
import type { Pool } from '#db';
import {
  DATASETS,
  DEFAULT_SEASONS,
  MAX_EXPORT_ROWS,
  archiveView,
  auditReport,
  branchComparison,
  branchDashboard,
  collectionEfficiency,
  createView,
  customerAnalytics,
  getSeasonSettings,
  getView,
  inventoryReport,
  listViews,
  lossReport,
  metricById,
  ownerDashboard,
  platformDashboard,
  profitability,
  purchaseAnalysis,
  runDefinition,
  runView,
  salesAnalysis,
  seasonalReport,
  staffProductivity,
  taxSummary,
  toCsv,
  toXlsx,
  XLSX_MIME,
  PDF_MIME,
  MAX_PDF_ROWS,
  toPdf,
  updateSeasonSettings,
  updateView,
  validateSeasons,
  validateView,
  visibleMetrics,
} from '#reporting';
import type { Cell, ExportColumn, ReportAccess } from '#reporting';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL, PLATFORM_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const perms = (req: AuthedRequest): readonly string[] => req.subject!.permissions ?? [];
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

type Filter = {
  from?: string;
  to?: string;
  branchId?: string;
  groupBy?: string;
  thenBy?: string;
  limit?: string;
  format?: string;
};
const COMMON = ['from', 'to', 'branchId', 'groupBy', 'thenBy', 'limit', 'format'] as const;
const num = (v: string | undefined): number | undefined => (v === undefined || v === '' ? undefined : Number(v));
const cols = (...pairs: [string, string][]): ExportColumn[] => pairs.map(([key, label]) => ({ key, label }));

@Controller()
export class ReportingController extends CrmBase {
  private readonly platform: Pool;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(PLATFORM_POOL) platform: Pool) {
    super(pool);
    this.platform = platform;
  }
  private uid(req: AuthedRequest): string | undefined {
    return req.subject!.directoryUserId ?? req.subject!.userId;
  }
  private access(req: AuthedRequest): ReportAccess {
    return { scope: req.subject!.branchScope, perms: perms(req), roles: req.subject!.roles, ...(this.uid(req) ? { userId: this.uid(req)! } : {}) };
  }

  /** One answer for every report: JSON by default, CSV with ?format=csv (audited). PDF is a built-in writer (Latin-1 text only). */
  private async deliver<T>(
    req: AuthedRequest,
    res: Res,
    name: string,
    format: string | undefined,
    data: T,
    columns: ExportColumn[],
    rows: (d: T) => Record<string, Cell>[],
  ): Promise<T | string | StreamableFile> {
    if (format === undefined || format === 'json') return data;
    if (format !== 'csv' && format !== 'xlsx' && format !== 'pdf')
      throw new DomainError('VALIDATION_FAILED', 'format: csv, xlsx or pdf', {
        errors: [{ field: 'format', message: 'csv, xlsx or pdf' }],
      });
    const list = rows(data);
    if (list.length > MAX_EXPORT_ROWS)
      throw new DomainError('VALIDATION_FAILED', `the report has more than ${MAX_EXPORT_ROWS} rows; narrow the period or the branch`);
    await this.read(req, (tx) => writeAudit(tx, { action: 'reports.export', targetType: 'report', detail: { report: name, format, rows: list.length } }));
    if (format === 'pdf') {
      if (list.length > MAX_PDF_ROWS)
        throw new DomainError('VALIDATION_FAILED', `a PDF holds at most ${MAX_PDF_ROWS} rows; narrow the selection or use CSV or Excel`);
      res.setHeader('Content-Type', PDF_MIME);
      res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
      return new StreamableFile(toPdf(columns, list, name.replace(/-/g, ' ')));
    }
    if (format === 'xlsx') {
      res.setHeader('Content-Type', XLSX_MIME);
      res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
      return new StreamableFile(toXlsx(columns, list, name.replace(/-/g, ' ')));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
    return toCsv(columns, list);
  }

  // ---- slice 1: registry, seasons defaults, saved-view check ---------------------------------------------------------------------------------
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

  /** Checks a saved-view definition (UC-233). Nothing is stored or run; the answer lists field errors. */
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
  seasonDefaults() {
    return {
      assumption: true,
      note: 'Default season months until the franchise sets its own (M13-OD-02).',
      seasons: DEFAULT_SEASONS,
      problems: validateSeasons(DEFAULT_SEASONS),
    };
  }

  // ---- UC-231 seasons and seasonal comparison ---------------------------------------------------------------------------------------------------
  @Get('reports/seasons')
  @RequirePermission('reports.sales')
  seasons(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getSeasonSettings(tx));
  }
  @Put('reports/seasons')
  @RequirePermission('reports.financial')
  putSeasons(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'reports.seasons.update', (tx) => updateSeasonSettings(tx, this.clean(b), v, this.uid(req)), { v });
  }
  @Get('reports/seasonal')
  @RequirePermission('reports.sales')
  async seasonal(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const f = singleValued<{ source?: string; by?: string; season?: string; years?: string; branchId?: string; limit?: string; format?: string }>(q, [
      'source',
      'by',
      'season',
      'years',
      'branchId',
      'limit',
      'format',
    ]);
    const { format, ...rest } = f;
    const a = this.access(req);
    const data = await this.read(req, (tx) => seasonalReport(tx, a, { ...rest, years: num(rest.years), limit: num(rest.limit) }));
    return this.deliver(
      req,
      res,
      'seasonal-comparison',
      format,
      data,
      cols(['season', 'Season'], ['key', 'Item'], ['year', 'Year'], ['value', 'Value'], ['changePct', 'Change % on previous year']),
      (d) =>
        d.seasons.flatMap((s) =>
          s.rows.flatMap((r) => r.years.map((y) => ({ season: s.name, key: r.key, year: y.year, value: y.value, changePct: r.changePct }))),
        ),
    );
  }

  // ---- dashboards (UC-223 / 224 / 225) ---------------------------------------------------------------------------------------------------------
  @Get('reports/dashboard/owner')
  @RequirePermission('reports.sales')
  ownerDash(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string; from?: string; to?: string; branchId?: string }>(q, ['period', 'from', 'to', 'branchId']);
    return this.read(req, (tx) => ownerDashboard(tx, this.access(req), f));
  }
  @Get('reports/dashboard/branch')
  @RequirePermission('reports.sales')
  branchDash(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string }>(q, ['branchId']);
    return this.read(req, (tx) => branchDashboard(tx, this.access(req), f));
  }
  /** UC-225: platform scope only (a tenant-less platform token). Franchise health and usage; never a franchise's business data. */
  @Get('platform/dashboard')
  @RequirePermission('platform.franchise.read')
  platformDash(@Req() req: AuthedRequest) {
    return withPlatform(this.platform, toPlatformContext(req.subject!, req.correlationId ?? 'unknown'), (tx) => platformDashboard(tx));
  }

  // ---- UC-226 sales analysis -----------------------------------------------------------------------------------------------------------------------------------
  @Get('reports/sales/analysis')
  @RequirePermission('reports.sales')
  async sales(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, ...f } = singleValued<Filter>(q, COMMON);
    const a = this.access(req);
    const data = await this.read(req, (tx) => salesAnalysis(tx, a, { ...f, limit: num(limit) }));
    const base = cols(
      ['label', data.groupBy],
      ['quantity', 'Quantity'],
      ['netSales', 'Net sales'],
      ['discount', 'Discount'],
      ['bills', 'Bills'],
      ['avgBill', 'Average bill'],
      ['sharePct', 'Share %'],
    );
    const withMargin = [...base, ...cols(['cost', 'Cost'], ['margin', 'Margin'], ['marginPct', 'Margin %'])];
    return this.deliver(req, res, 'sales-analysis', format, data, data.totals.margin === null ? base : withMargin, (d) =>
      d.rows.map((r) => ({ ...r, label: r.label2 ? `${r.label} / ${r.label2}` : r.label })),
    );
  }

  // ---- UC-227 purchase analysis -----------------------------------------------------------------------------------------------------------------------------
  @Get('reports/purchases/analysis')
  @RequirePermission('reports.purchase')
  async purchases(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, thenBy: _t, ...f } = singleValued<Filter>(q, COMMON);
    const data = await this.read(req, (tx) => purchaseAnalysis(tx, this.access(req), { ...f, limit: num(limit) }));
    return this.deliver(
      req,
      res,
      'purchase-analysis',
      format,
      data,
      cols(
        ['label', data.groupBy],
        ['quantity', 'Quantity'],
        ['value', 'Value'],
        ['tax', 'Tax'],
        ['bills', 'Bills'],
        ['avgRate', 'Average rate'],
        ['sharePct', 'Share %'],
      ),
      (d) => d.rows,
    );
  }

  // ---- UC-228 inventory reports -----------------------------------------------------------------------------------------------------------------------------
  @Get('reports/inventory/:type')
  @RequirePermission('inventory.view')
  async inventory(@Req() req: AuthedRequest, @Param('type') type: string, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, days, ...f } = singleValued<Filter & { days?: string }>(q, [...COMMON, 'days']);
    const data = await this.read(req, (tx) => inventoryReport(tx, this.access(req), { type, ...f, days: num(days), limit: num(limit) }));
    const rows = (d: typeof data): Record<string, Cell>[] => d.rows as unknown as Record<string, Cell>[];
    const first = rows(data)[0] ?? {};
    const columns = Object.keys(first)
      .filter((k) => k !== 'key' && k !== 'skuId')
      .map((k) => ({ key: k, label: k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()) }));
    return this.deliver(req, res, `inventory-${data.type}`, format, data, columns.length ? columns : cols(['label', 'Item']), rows);
  }

  // ---- UC-229 profitability -----------------------------------------------------------------------------------------------------------------------------------------
  @Get('reports/profitability')
  @RequirePermission('reports.financial')
  async profit(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, thenBy: _t, ...f } = singleValued<Filter & { discountPct?: string }>(q, [...COMMON, 'discountPct']);
    const data = await this.read(req, (tx) => profitability(tx, this.access(req), { ...f, limit: num(limit) }));
    return this.deliver(
      req,
      res,
      'profitability',
      format,
      data,
      cols(
        ['label', data.groupBy],
        ['quantity', 'Quantity'],
        ['netSales', 'Net sales'],
        ['cost', 'Cost'],
        ['margin', 'Margin'],
        ['marginPct', 'Margin %'],
        ['discount', 'Discount'],
        ['discountPct', 'Discount %'],
      ),
      (d) => d.rows,
    );
  }

  // ---- UC-230 collection efficiency ---------------------------------------------------------------------------------------------------------------------------
  @Get('reports/collections/efficiency')
  @RequirePermission('reports.receivables')
  async collections(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, thenBy: _t, ...f } = singleValued<Filter>(q, COMMON);
    const data = await this.read(req, (tx) => collectionEfficiency(tx, this.access(req), { ...f, limit: num(limit) }));
    return this.deliver(
      req,
      res,
      'collection-efficiency',
      format,
      data,
      cols(
        ['label', data.groupBy],
        ['due', 'Due'],
        ['collected', 'Collected'],
        ['adjusted', 'Adjusted'],
        ['efficiencyPct', 'Efficiency %'],
        ['outstanding', 'Outstanding'],
        ['documents', 'Documents'],
      ),
      (d) => d.rows,
    );
  }

  // ---- UC-232 tax summary ---------------------------------------------------------------------------------------------------------------------------------------------
  @Get('reports/tax/summary')
  @RequirePermission('reports.financial')
  async tax(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, ...f } = singleValued<Filter>(q, ['from', 'to', 'branchId', 'format']);
    const data = await this.read(req, (tx) => taxSummary(tx, this.access(req), f));
    return this.deliver(
      req,
      res,
      'tax-summary',
      format,
      data,
      cols(['side', 'Side'], ['ratePct', 'Rate %'], ['taxable', 'Taxable value'], ['cgst', 'CGST'], ['sgst', 'SGST'], ['igst', 'IGST'], ['tax', 'Tax']),
      (d) => [...d.output.map((r) => ({ side: 'Output (sales)', ...r })), ...d.input.map((r) => ({ side: 'Input (purchases)', ...r }))],
    );
  }

  // ---- UC-237 expiry and damage loss ------------------------------------------------------------------------------------------------------------------------
  @Get('reports/losses')
  @RequirePermission('reports.financial')
  async losses(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, thenBy: _t, ...f } = singleValued<Filter>(q, COMMON);
    const data = await this.read(req, (tx) => lossReport(tx, this.access(req), { ...f, limit: num(limit) }));
    return this.deliver(
      req,
      res,
      'loss-report',
      format,
      data,
      cols(['label', data.groupBy], ['quantity', 'Quantity'], ['value', 'Loss value'], ['movements', 'Movements'], ['sharePct', 'Share %']),
      (d) => d.rows,
    );
  }

  // ---- UC-238 staff productivity -----------------------------------------------------------------------------------------------------------------------------
  @Get('reports/staff/productivity')
  @RequirePermission('reports.sales')
  async staff(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, ...f } = singleValued<Filter>(q, ['from', 'to', 'branchId', 'format']);
    const data = await this.read(req, (tx) => staffProductivity(tx, this.access(req), f));
    return this.deliver(
      req,
      res,
      'staff-productivity',
      format,
      data,
      cols(
        ['name', 'Staff'],
        ['bills', 'Bills'],
        ['netSales', 'Net sales'],
        ['avgBill', 'Average bill'],
        ['discount', 'Discount'],
        ['discountPct', 'Discount %'],
        ['returns', 'Returns'],
        ['voids', 'Voided bills'],
        ['shiftHours', 'Shift hours'],
        ['billsPerHour', 'Bills per hour'],
      ),
      (d) => d.rows,
    );
  }

  // ---- UC-239 customer analytics ---------------------------------------------------------------------------------------------------------------------------
  @Get('reports/customers/analytics')
  @RequirePermission('reports.sales')
  async customers(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, ...f } = singleValued<Filter>(q, ['from', 'to', 'branchId', 'limit', 'format']);
    const data = await this.read(req, (tx) => customerAnalytics(tx, this.access(req), { ...f, limit: num(limit) }));
    return this.deliver(
      req,
      res,
      'customer-analytics',
      format,
      data,
      cols(
        ['label', 'Customer'],
        ['village', 'Village'],
        ['spend', 'Spend'],
        ['bills', 'Bills'],
        ['avgBill', 'Average bill'],
        ['lifetimeSpend', 'Lifetime spend'],
        ['lifetimeBills', 'Lifetime bills'],
        ['firstPurchase', 'First purchase'],
        ['lastPurchase', 'Last purchase'],
        ['sharePct', 'Share %'],
      ),
      (d) => d.top.map(({ topCategories: _c, ...r }) => r),
    );
  }

  // ---- UC-240 cross-branch comparison --------------------------------------------------------------------------------------------------------------------------
  @Get('reports/branches/comparison')
  @RequirePermission('reports.financial')
  async branches(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, ...f } = singleValued<Filter>(q, ['from', 'to', 'format']);
    const data = await this.read(req, (tx) => branchComparison(tx, this.access(req), f));
    return this.deliver(
      req,
      res,
      'branch-comparison',
      format,
      data,
      cols(
        ['rank', 'Rank'],
        ['branch', 'Branch'],
        ['netSales', 'Net sales'],
        ['bills', 'Bills'],
        ['marginPct', 'Margin %'],
        ['discountPct', 'Discount %'],
        ['returnPct', 'Return %'],
        ['purchases', 'Purchases'],
        ['stockValue', 'Stock value'],
        ['stockTurns', 'Stock turns'],
        ['receivables', 'Receivables'],
        ['overdue', 'Overdue'],
        ['collections', 'Collections'],
        ['expenses', 'Expenses'],
      ),
      (d) => d.rows,
    );
  }

  // ---- UC-236 audit trail report ------------------------------------------------------------------------------------------------------------------------------
  @Get('reports/audit')
  @RequirePermission('identity.security.manage')
  async audit(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format, limit, ...f } = singleValued<{
      from?: string;
      to?: string;
      actor?: string;
      action?: string;
      entity?: string;
      outcome?: string;
      limit?: string;
      format?: string;
    }>(q, ['from', 'to', 'actor', 'action', 'entity', 'outcome', 'limit', 'format']);
    const data = await this.read(req, (tx) => auditReport(tx, { ...f, limit: num(limit) }));
    return this.deliver(
      req,
      res,
      'audit-trail',
      format,
      data,
      cols(
        ['at', 'When'],
        ['actorName', 'Who'],
        ['action', 'Action'],
        ['targetType', 'Record type'],
        ['targetId', 'Record'],
        ['outcome', 'Outcome'],
        ['correlationId', 'Request'],
      ),
      (d) => d.items,
    );
  }

  // ---- UC-233 saved views ----------------------------------------------------------------------------------------------------------------------------------------
  @Get('reports/views')
  @RequirePermission('reports.sales')
  async views(@Req() req: AuthedRequest) {
    return { items: await this.read(req, (tx) => listViews(tx, this.access(req))) };
  }
  @Post('reports/views')
  @RequirePermission('reports.sales')
  postView(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'reports.view.create', (tx) => createView(tx, this.access(req), body));
  }
  @Get('reports/views/:id')
  @RequirePermission('reports.sales')
  view(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getView(tx, this.access(req), id));
  }
  @Patch('reports/views/:id')
  @RequirePermission('reports.sales')
  patchView(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'reports.view.update', (tx) => updateView(tx, this.access(req), id, this.clean(b), v), { id, v });
  }
  @Delete('reports/views/:id')
  @RequirePermission('reports.sales')
  deleteView(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'reports.view.archive', (tx) => archiveView(tx, this.access(req), id), { id });
  }
  /** Runs a saved view under the caller's own permissions and branch scope. */
  @Post('reports/views/:id/run')
  @HttpCode(200)
  @RequirePermission('reports.sales')
  async runSaved(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format } = singleValued<{ format?: string }>(q, ['format']);
    const data = await this.read(req, (tx) => runView(tx, this.access(req), id));
    return this.deliver(
      req,
      res,
      `view-${data.view.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 40)}`,
      format,
      data,
      data.columns.map((c) => ({ key: c.key, label: c.label })),
      (d) => d.rows,
    );
  }
  /** Runs a definition without saving it (preview in the builder). */
  @Post('reports/custom/run')
  @HttpCode(200)
  @RequirePermission('reports.sales')
  async runAdhoc(@Req() req: AuthedRequest, @Body() body: unknown, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const { format } = singleValued<{ format?: string }>(q, ['format']);
    const data = await this.read(req, (tx) => runDefinition(tx, this.access(req), body));
    return this.deliver(
      req,
      res,
      'custom-report',
      format,
      data,
      data.columns.map((c) => ({ key: c.key, label: c.label })),
      (d) => d.rows,
    );
  }
}
