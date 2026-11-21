// Franchise-scope Organisation & Configuration API (M03): company profile, licences, branches, warehouses, financial years, tax, numbering, print templates,
// payment modes and business policies. Thin adapters over #org; the tenant comes ONLY from the verified token, every route declares a permission, every mutation
// requires an Idempotency-Key and runs in one tenant transaction (audit + outbox included). Branch-scoped users only ever see and touch their own branches (UC-030).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  documentDashboard,
  downloadDocument,
  getDocument,
  getFieldConfig,
  getMenuConfig,
  listConfigurableScreens,
  listDocumentVersions,
  listDocuments,
  replaceDocument,
  saveFieldConfig,
  saveMenuConfig,
  setDocumentActive,
  deleteDocument,
  uploadDocument,
  createBin,
  createBranch,
  createFinancialYear,
  editFinancialYear,
  deleteFinancialYear,
  createLicence,
  createTaxRate,
  createWarehouse,
  configureSeries,
  deactivateBranch,
  deactivateWarehouse,
  getBranch,
  getCompanyProfile,
  getLicence,
  getPolicies,
  getTaxSetting,
  getWarehouse,
  listBins,
  listBranches,
  listFinancialYears,
  listHsnMap,
  listLicences,
  listPaymentModes,
  deletePaymentMode,
  restorePaymentMode,
  listPeriods,
  listPrintTemplates,
  listSeries,
  listTaxRates,
  listWarehouses,
  lockFinancialYear,
  lockPeriod,
  mapHsn,
  reactivateBranch,
  reactivateWarehouse,
  renderPreview,
  savePaymentMode,
  savePrintTemplate,
  deletePrintTemplate,
  restorePrintTemplate,
  listRemovedPrintTypes,
  updateBin,
  updateBranch,
  updateCompanyProfile,
  updateLicence,
  licenceRenewalSweep,
  updatePolicies,
  updateTaxSetting,
  updateWarehouse,
} from '#org';
import type { LedgerDirectory, StockProbe, UserDirectory } from '#org';
import { parseExpectedVersion } from '#platform';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import { LEDGER_DIRECTORY, PG_POOL, STOCK_PROBE, USER_DIRECTORY } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

@Controller()
export class OrgController {
  private readonly pool: Pool;
  private readonly stock: StockProbe;
  private readonly ledger: LedgerDirectory;
  private readonly users: UserDirectory;
  constructor(
    @Inject(PG_POOL) pool: Pool,
    @Inject(STOCK_PROBE) stock: StockProbe,
    @Inject(LEDGER_DIRECTORY) ledger: LedgerDirectory,
    @Inject(USER_DIRECTORY) users: UserDirectory,
  ) {
    this.pool = pool;
    this.stock = stock;
    this.ledger = ledger;
    this.users = users;
  }

  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private read<T>(req: AuthedRequest, fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  private async write<T>(
    req: AuthedRequest,
    res: Res,
    scope: string,
    work: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>,
    extra?: unknown,
  ): Promise<T> {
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
  /** If-Match / expectedVersion. 0 is accepted for records that exist only as defaults until first saved (print templates). */
  private version(req: AuthedRequest, body: Record<string, unknown>, allowZero = false): number {
    const h = req.headers['if-match'];
    const raw = Array.isArray(h) ? h[0] : (h ?? body.expectedVersion);
    if (allowZero && /^\s*(W\/)?"?0"?\s*$/.test(String(raw ?? ''))) return 0;
    return parseExpectedVersion(raw);
  }
  private bodyWithoutVersion(b: Record<string, unknown>): Record<string, unknown> {
    const { expectedVersion: _v, ...rest } = b;
    return rest;
  }

  // ---- UC-036 company profile ------------------------------------------------------------------------------------------------------------
  @Get('settings/company')
  @RequirePermission('org.company.manage')
  async company(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    const p = await this.read(req, (tx) => getCompanyProfile(tx));
    res.setHeader('ETag', `"${p.version}"`);
    return p;
  }
  @Put('settings/company')
  @RequirePermission('org.company.manage')
  async putCompany(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    const r = await this.write(req, res, 'org.company.update', (tx) => updateCompanyProfile(tx, this.bodyWithoutVersion(b), expected), { expected });
    res.setHeader('ETag', `"${r.profile.version}"`);
    return r;
  }

  // ---- UC-037 licences -------------------------------------------------------------------------------------------------------------------
  @Get('licences')
  @RequirePermission('org.config.view')
  licences(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string; state?: string }>(q, ['branchId', 'state']);
    return this.read(req, async (tx) => ({ items: await listLicences(tx, { ...f, scope: this.scope(req) }) }));
  }
  @Get('licences/:id')
  @RequirePermission('org.config.view')
  licence(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getLicence(tx, id, this.scope(req)));
  }
  @Post('licences')
  @RequirePermission('org.licence.manage')
  postLicence(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.licence.create', (tx) => createLicence(tx, body, this.scope(req)));
  }
  @Post('licences/renewal-sweep')
  @HttpCode(200)
  @RequirePermission('org.licence.manage')
  licenceSweep(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.licence.reminders', (tx) => licenceRenewalSweep(tx, this.scope(req)));
  }
  @Patch('licences/:id')
  @RequirePermission('org.licence.manage')
  patchLicence(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, 'org.licence.update', (tx) => updateLicence(tx, id, this.bodyWithoutVersion(b), expected, this.scope(req)), { expected });
  }

  // ---- UC-038 branches -------------------------------------------------------------------------------------------------------------------
  @Get('branches')
  @RequirePermission('org.config.view')
  branches(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listBranches(tx, { ...f, scope: this.scope(req) }) }));
  }
  @Get('branches/:id')
  @RequirePermission('org.config.view')
  branch(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getBranch(tx, id, this.scope(req)));
  }
  @Post('branches')
  @RequirePermission('org.branch.manage')
  postBranch(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.branch.create', (tx) => createBranch(tx, { users: this.users }, body));
  }
  @Patch('branches/:id')
  @RequirePermission('org.branch.manage')
  patchBranch(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(
      req,
      res,
      'org.branch.update',
      (tx) => updateBranch(tx, { users: this.users }, id, this.bodyWithoutVersion(b), expected, this.scope(req)),
      { expected },
    );
  }
  @Post('branches/:id\\:deactivate')
  @HttpCode(200)
  @RequirePermission('org.branch.manage')
  deactivate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.branch.deactivate', (tx) => deactivateBranch(tx, id, body, this.scope(req)));
  }
  @Post('branches/:id\\:reactivate')
  @HttpCode(200)
  @RequirePermission('org.branch.manage')
  reactivate(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.branch.reactivate', (tx) => reactivateBranch(tx, id, this.scope(req)));
  }

  // ---- UC-039 warehouses and bins --------------------------------------------------------------------------------------------------------
  @Get('warehouses')
  @RequirePermission('org.config.view')
  warehouses(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string }>(q, ['branchId']);
    return this.read(req, async (tx) => ({ items: await listWarehouses(tx, { ...f, scope: this.scope(req) }) }));
  }
  @Get('warehouses/:id')
  @RequirePermission('org.config.view')
  warehouse(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getWarehouse(tx, id, this.scope(req)));
  }
  @Post('warehouses')
  @RequirePermission('org.warehouse.manage')
  postWarehouse(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.warehouse.create', (tx) => createWarehouse(tx, body, this.scope(req)));
  }
  @Patch('warehouses/:id')
  @RequirePermission('org.warehouse.manage')
  patchWarehouse(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, 'org.warehouse.update', (tx) => updateWarehouse(tx, id, this.bodyWithoutVersion(b), expected, this.scope(req)), { expected });
  }
  @Post('warehouses/:id\\:deactivate')
  @HttpCode(200)
  @RequirePermission('org.warehouse.manage')
  deactivateWh(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.warehouse.deactivate', (tx) => deactivateWarehouse(tx, this.stock, id, body, this.scope(req)));
  }
  @Post('warehouses/:id\\:reactivate')
  @HttpCode(200)
  @RequirePermission('org.warehouse.manage')
  reactivateWh(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.warehouse.reactivate', (tx) => reactivateWarehouse(tx, id, this.scope(req)));
  }
  @Get('warehouses/:id/bins')
  @RequirePermission('org.config.view')
  async bins(@Req() req: AuthedRequest, @Param('id') id: string) {
    return { items: await this.read(req, (tx) => listBins(tx, id, this.scope(req))) };
  }
  @Post('warehouses/:id/bins')
  @RequirePermission('org.warehouse.manage')
  postBin(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.bin.create', (tx) => createBin(tx, id, body, this.scope(req)));
  }
  @Patch('bins/:id')
  @RequirePermission('org.warehouse.manage')
  patchBin(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.bin.update', (tx) => updateBin(tx, id, body, this.scope(req)));
  }

  // ---- UC-040 financial years and periods ------------------------------------------------------------------------------------------------
  @Get('financial-years')
  @RequirePermission('org.config.view')
  async years(@Req() req: AuthedRequest) {
    return { items: await this.read(req, (tx) => listFinancialYears(tx)) };
  }
  @Post('financial-years')
  @RequirePermission('org.financial_year.manage')
  postYear(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.financial_year.create', (tx) => createFinancialYear(tx, body));
  }
  @Put('financial-years/:id')
  @RequirePermission('org.financial_year.manage')
  putYear(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.financial_year.update', (tx) => editFinancialYear(tx, id, body));
  }
  @Post('financial-years/:id\\:delete')
  @HttpCode(200)
  @RequirePermission('org.financial_year.manage')
  deleteYear(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.financial_year.delete', (tx) => deleteFinancialYear(tx, id, body));
  }
  @Get('financial-years/:id/periods')
  @RequirePermission('org.config.view')
  async periods(@Req() req: AuthedRequest, @Param('id') id: string) {
    return { items: await this.read(req, (tx) => listPeriods(tx, id)) };
  }
  @Post('financial-years/:id\\:lock')
  @HttpCode(200)
  @RequirePermission('org.financial_year.manage')
  lockYear(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.financial_year.lock', (tx) => lockFinancialYear(tx, id, body));
  }
  @Post('accounting-periods/:id\\:lock')
  @HttpCode(200)
  @RequirePermission('org.financial_year.manage')
  lockMonth(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.period.lock', (tx) => lockPeriod(tx, id, body));
  }

  // ---- UC-041 tax ------------------------------------------------------------------------------------------------------------------------
  @Get('settings/tax-rates')
  @RequirePermission('org.config.view')
  taxRates(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => listTaxRates(tx));
  }
  @Post('settings/tax-rates')
  @RequirePermission('org.tax.manage')
  postTaxRate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.tax_rate.create', (tx) => createTaxRate(tx, body));
  }
  @Get('settings/hsn-tax')
  @RequirePermission('org.config.view')
  hsn(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => listHsnMap(tx));
  }
  @Post('settings/hsn-tax')
  @RequirePermission('org.tax.manage')
  postHsn(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.hsn_map.create', (tx) => mapHsn(tx, body));
  }
  @Get('settings/tax')
  @RequirePermission('org.config.view')
  tax(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getTaxSetting(tx));
  }
  @Put('settings/tax')
  @RequirePermission('org.tax.manage')
  putTax(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b, true);
    return this.write(req, res, 'org.tax_setting.update', (tx) => updateTaxSetting(tx, this.bodyWithoutVersion(b), expected), { expected });
  }

  // ---- UC-042 number series --------------------------------------------------------------------------------------------------------------
  @Get('settings/number-series')
  @RequirePermission('org.config.view')
  async series(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string; fy?: string }>(q, ['branchId', 'fy']);
    return { items: await this.read(req, (tx) => listSeries(tx, { ...f, scope: this.scope(req) })) };
  }
  @Put('settings/number-series')
  @RequirePermission('org.numbering.manage')
  putSeries(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.series.configure', (tx) => configureSeries(tx, body, this.scope(req)));
  }

  // ---- UC-043 print templates ------------------------------------------------------------------------------------------------------------
  @Get('settings/print-templates')
  @RequirePermission('org.config.view')
  async templates(@Req() req: AuthedRequest) {
    return { items: await this.read(req, (tx) => listPrintTemplates(tx)), removed: await this.read(req, (tx) => listRemovedPrintTypes(tx)) };
  }
  @Put('settings/print-templates')
  @RequirePermission('org.print.manage')
  putTemplate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b, true);
    return this.write(req, res, 'org.print_template.save', (tx) => savePrintTemplate(tx, this.bodyWithoutVersion(b), expected), { expected });
  }
  @Post('settings/print-templates\\:delete')
  @HttpCode(200)
  @RequirePermission('org.print.manage')
  deleteTemplate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.print_template.delete', (tx) => deletePrintTemplate(tx, body));
  }
  @Post('settings/print-templates\\:restore')
  @HttpCode(200)
  @RequirePermission('org.print.manage')
  restoreTemplate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.print_template.restore', (tx) => restorePrintTemplate(tx, body));
  }
  /** Renders a SAMPLE document with the stored template, or with the unsaved values sent in the body, so the layout can be judged before saving. */
  @Post('settings/print-templates\\:preview')
  @HttpCode(200)
  @RequirePermission('org.print.manage')
  preview(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    const { docType, ...override } = this.bodyWithoutVersion(b);
    if (typeof docType !== 'string')
      throw new DomainError('VALIDATION_FAILED', 'docType: is required', { errors: [{ field: 'docType', message: 'is required' }] });
    return this.read(req, (tx) => renderPreview(tx, docType, Object.keys(override).length ? override : undefined));
  }

  // ---- UC-044 payment modes --------------------------------------------------------------------------------------------------------------
  @Get('settings/payment-modes')
  @RequirePermission('org.config.view')
  async modes(@Req() req: AuthedRequest) {
    const all = await this.read(req, (tx) => listPaymentModes(tx));
    return { items: all.filter((m) => !m.removed), removed: all.filter((m) => m.removed).map((m) => m.code) };
  }
  @Post('settings/payment-modes\\:delete')
  @HttpCode(200)
  @RequirePermission('org.payment_mode.manage')
  deleteMode(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.payment_mode.delete', (tx) => deletePaymentMode(tx, body));
  }
  @Post('settings/payment-modes\\:restore')
  @HttpCode(200)
  @RequirePermission('org.payment_mode.manage')
  restoreMode(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.payment_mode.restore', (tx) => restorePaymentMode(tx, body));
  }
  @Put('settings/payment-modes')
  @RequirePermission('org.payment_mode.manage')
  putMode(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, 'org.payment_mode.save', (tx) => savePaymentMode(tx, this.ledger, this.bodyWithoutVersion(b), expected), { expected });
  }

  // ---- UC-045 general business policies --------------------------------------------------------------------------------------------------
  @Get('settings/general')
  @RequirePermission('org.config.view')
  general(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getPolicies(tx));
  }
  @Put('settings/general')
  @RequirePermission('org.settings.manage')
  putGeneral(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.settings.update', (tx) => updatePolicies(tx, body));
  }

  // ---- platform configuration: field and menu configuration (read by every signed-in user, written with org.settings.manage) ---------------
  @Get('config/fields')
  @RequirePermission('identity.session.view')
  fieldScreens() {
    return { items: listConfigurableScreens() };
  }
  @Get('config/fields/:screen')
  @RequirePermission('identity.session.view')
  fieldConfig(@Req() req: AuthedRequest, @Param('screen') screen: string) {
    return this.read(req, (tx) => getFieldConfig(tx, screen));
  }
  @Put('config/fields/:screen')
  @RequirePermission('org.settings.manage')
  putFieldConfig(@Req() req: AuthedRequest, @Param('screen') screen: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.field_config.update', (tx) => saveFieldConfig(tx, screen, body), { screen });
  }
  @Get('config/menu')
  @RequirePermission('identity.session.view')
  menuConfig(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getMenuConfig(tx));
  }
  @Put('config/menu')
  @RequirePermission('org.settings.manage')
  putMenuConfig(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.menu_config.update', (tx) => saveMenuConfig(tx, body));
  }

  // ---- document library ---------------------------------------------------------------------------------------------------------------------
  @Get('documents')
  @RequirePermission('org.document.view')
  documents(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.read(req, (tx) => listDocuments(tx, singleValued(q, ['q', 'category', 'status', 'limit', 'cursor'])));
  }
  @Get('documents/dashboard')
  @RequirePermission('org.document.view')
  documentsDashboard(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => documentDashboard(tx));
  }
  @Post('documents')
  @RequirePermission('org.document.manage')
  postDocument(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.document.upload', (tx) => uploadDocument(tx, body));
  }
  @Get('documents/:id')
  @RequirePermission('org.document.view')
  document(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getDocument(tx, id));
  }
  @Get('documents/:id/versions')
  @RequirePermission('org.document.view')
  async documentVersions(@Req() req: AuthedRequest, @Param('id') id: string) {
    return { items: await this.read(req, (tx) => listDocumentVersions(tx, id)) };
  }
  @Get('documents/:id/content')
  @RequirePermission('org.document.view')
  documentContent(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ version?: string }>(q, ['version']);
    return this.read(req, (tx) => downloadDocument(tx, id, f.version));
  }
  @Post('documents/:id/versions')
  @RequirePermission('org.document.manage')
  replaceDoc(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'org.document.replace', (tx) => replaceDocument(tx, id, body), { id });
  }
  @Post('documents/:id\\:deactivate')
  @HttpCode(200)
  @RequirePermission('org.document.manage')
  deactivateDoc(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.document.deactivate', (tx) => setDocumentActive(tx, id, false), { id });
  }
  /** Deletes the document and every version for good. Needs org.document.manage (franchise admins by default). */
  @Delete('documents/:id')
  @HttpCode(200)
  @RequirePermission('org.document.manage')
  deleteDoc(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.document.delete', (tx) => deleteDocument(tx, id), { id });
  }
  @Post('documents/:id\\:restore')
  @HttpCode(200)
  @RequirePermission('org.document.manage')
  restoreDoc(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'org.document.restore', (tx) => setDocumentActive(tx, id, true), { id });
  }
}
