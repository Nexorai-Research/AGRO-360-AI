// Franchise-scope Product Catalogue & Pricing API (M04). Thin adapters over #catalogue: the tenant comes ONLY from the verified token, every route declares a permission,
// every mutation requires an Idempotency-Key and runs in one tenant transaction. Cost fields and regulated flags are gated by extra permissions (Access).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, UUID_RE, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  addBreak,
  addCropMap,
  assignCategoryTier,
  createLabel,
  createTier,
  decideLabel,
  currentLabel,
  listBreaks,
  listCropMap,
  listLabels,
  listTiers,
  productsForCrop,
  removeBreak,
  removeCropMap,
  setTierStatus,
  submitLabel,
  addBarcode,
  buildLabels,
  bulkTaxUpdate,
  categoryDefaults,
  changePrice,
  changeStatus,
  commitImport,
  createBrand,
  createCategory,
  createGroup,
  createIngredient,
  createManufacturer,
  createPriceList,
  createProduct,
  createUom,
  createVariant,
  deleteCategory,
  deleteManufacturer,
  deletePriceList,
  deleteUom,
  endPriceList,
  exportProductsCsv,
  findByBarcode,
  getBrand,
  getCategory,
  getComposition,
  getGroup,
  getIngredient,
  getManufacturer,
  getPriceList,
  getProduct,
  getProductDetail,
  getTaxMapping,
  getUom,
  importReportCsv,
  listImportJobs,
  importSummary,
  importTemplateCsv,
  listBarcodes,
  listBrands,
  listCategories,
  listGroups,
  listIngredients,
  listManufacturers,
  listPriceLists,
  listPrices,
  listProducts,
  listUnits,
  listUoms,
  mergeCategory,
  missingHsn,
  parsePriceChange,
  parseTaxMapping,
  priceFor,
  productHistory,
  publishPriceList,
  removeBarcode,
  revisePriceList,
  setAssignments,
  setComposition,
  setPriceItems,
  setTaxMapping,
  setUnits,
  toBaseQuantity,
  updateBrand,
  updateCategory,
  updateGroup,
  updateIngredient,
  updateManufacturer,
  updatePriceList,
  updateProduct,
  updateUom,
  validateImport,
  addSubstitute,
  clearBundle,
  createAttributeDef,
  expandBundle,
  getAttributes,
  getBundle,
  listAttributeDefs,
  listBranchPrices,
  listSubstitutes,
  offerSubstitutes,
  productsByAttribute,
  removeSubstitute,
  setAttributeDefStatus,
  setAttributes,
  setBranchPrice,
  setBundle,
} from '#catalogue';
import type { Access, CatalogueDeps, SkuActivityProbe, SkuLimitGate } from '#catalogue';
import { parseExpectedVersion } from '#platform';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import { PG_POOL, SKU_ACTIVITY_PROBE, SKU_LIMIT } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
type TxOf = Parameters<Parameters<typeof withTenant>[2]>[0];

@Controller()
export class CatalogueController {
  private readonly pool: Pool;
  private readonly deps: CatalogueDeps;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(SKU_ACTIVITY_PROBE) probe: SkuActivityProbe, @Inject(SKU_LIMIT) limit: SkuLimitGate) {
    this.pool = pool;
    this.deps = { probe, limit };
  }
  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  private access(req: AuthedRequest): Access {
    const p = req.subject!.permissions;
    const has = (c: string): boolean => (p ? p.includes(c) : false);
    return { canSeeCost: has('inventory.value.view'), canRegulate: has('product.regulated') };
  }
  private read<T>(req: AuthedRequest, fn: (tx: TxOf) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  private async write<T>(req: AuthedRequest, res: Res, scope: string, work: (tx: TxOf) => Promise<T>, extra?: unknown): Promise<T> {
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
  private version(req: AuthedRequest, body: Record<string, unknown>): number {
    const h = req.headers['if-match'];
    return parseExpectedVersion(Array.isArray(h) ? h[0] : (h ?? body.expectedVersion));
  }
  private clean(b: Record<string, unknown>): Record<string, unknown> {
    const { expectedVersion: _v, ...rest } = b;
    return rest;
  }
  /** PATCH-style call: reads If-Match / expectedVersion, strips it from the body, runs idempotently. */
  private patch<T>(
    req: AuthedRequest,
    res: Res,
    scope: string,
    body: unknown,
    work: (tx: TxOf, b: Record<string, unknown>, expected: number) => Promise<T>,
  ): Promise<T> {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, scope, (tx) => work(tx, this.clean(b), expected), { expected });
  }
  private csv(res: Res, name: string, text: string): string {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return text;
  }

  // ---- UC-046 categories -----------------------------------------------------------------------------------------------------------------
  @Get('product-categories')
  @RequirePermission('product.view')
  categories(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ includeMerged?: string }>(q, ['includeMerged']);
    return this.read(req, async (tx) => ({ items: await listCategories(tx, { includeMerged: f.includeMerged === 'true' }) }));
  }
  @Get('product-categories/:id')
  @RequirePermission('product.view')
  category(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getCategory(tx, id));
  }
  @Get('product-categories/:id/defaults')
  @RequirePermission('product.view')
  categoryDefs(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => categoryDefaults(tx, id));
  }
  @Post('product-categories')
  @RequirePermission('product.category.manage')
  postCategory(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.category.create', (tx) => createCategory(tx, body));
  }
  @Patch('product-categories/:id')
  @RequirePermission('product.category.manage')
  patchCategory(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.category.update', body, (tx, b, v) => updateCategory(tx, id, b, v));
  }
  @Post('product-categories/:id/merge')
  @HttpCode(200)
  @RequirePermission('product.category.manage')
  mergeCat(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.category.merge', (tx) => {
      const t = obj(body).targetId;
      if (typeof t !== 'string')
        throw new DomainError('VALIDATION_FAILED', 'targetId: is required', { errors: [{ field: 'targetId', message: 'is required' }] });
      return mergeCategory(tx, id, t);
    });
  }
  @Delete('product-categories/:id')
  @HttpCode(204)
  @RequirePermission('product.category.manage')
  async delCategory(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    await this.write(req, res, 'catalogue.category.delete', async (tx) => {
      await deleteCategory(tx, id);
      return null;
    });
  }

  // ---- UC-050 brands / manufacturers -----------------------------------------------------------------------------------------------------
  @Get('manufacturers')
  @RequirePermission('product.view')
  manufacturers(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string }>(q, ['q']);
    return this.read(req, async (tx) => ({ items: await listManufacturers(tx, f) }));
  }
  @Get('manufacturers/:id')
  @RequirePermission('product.view')
  manufacturer(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getManufacturer(tx, id));
  }
  @Post('manufacturers')
  @RequirePermission('product.brand.manage')
  postManufacturer(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.manufacturer.create', (tx) => createManufacturer(tx, body));
  }
  @Patch('manufacturers/:id')
  @RequirePermission('product.brand.manage')
  patchManufacturer(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.manufacturer.update', body, (tx, b, v) => updateManufacturer(tx, id, b, v));
  }
  @Delete('manufacturers/:id')
  @HttpCode(204)
  @RequirePermission('product.brand.manage')
  async delManufacturer(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    await this.write(req, res, 'catalogue.manufacturer.delete', async (tx) => {
      await deleteManufacturer(tx, id);
      return null;
    });
  }
  @Get('brands')
  @RequirePermission('product.view')
  brands(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; status?: string }>(q, ['q', 'status']);
    return this.read(req, async (tx) => ({ items: await listBrands(tx, f) }));
  }
  @Get('brands/:id')
  @RequirePermission('product.view')
  brand(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getBrand(tx, id));
  }
  @Post('brands')
  @RequirePermission('product.brand.manage')
  postBrand(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.brand.create', (tx) => createBrand(tx, body));
  }
  @Patch('brands/:id')
  @RequirePermission('product.brand.manage')
  patchBrand(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.brand.update', body, (tx, b, v) => updateBrand(tx, id, b, v));
  }

  // ---- UC-051 units ------------------------------------------------------------------------------------------------------------------------
  @Get('uoms')
  @RequirePermission('product.view')
  uoms(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listUoms(tx) }));
  }
  @Get('uoms/:id')
  @RequirePermission('product.view')
  uom(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getUom(tx, id));
  }
  @Post('uoms')
  @RequirePermission('product.uom.manage')
  postUom(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.uom.create', (tx) => createUom(tx, body));
  }
  @Patch('uoms/:id')
  @RequirePermission('product.uom.manage')
  patchUom(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.uom.update', (tx) => updateUom(tx, id, body));
  }
  @Delete('uoms/:id')
  @HttpCode(204)
  @RequirePermission('product.uom.manage')
  async delUom(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    await this.write(req, res, 'catalogue.uom.delete', async (tx) => {
      await deleteUom(tx, id);
      return null;
    });
  }
  /** Quantity in any defined unit -> base unit (UC-051). */
  @Get('products/:id/convert')
  @RequirePermission('product.view')
  convert(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ uomId?: string; qty?: string }>(q, ['uomId', 'qty']);
    return this.read(req, (tx) => toBaseQuantity(tx, { skuId: id, uomId: f.uomId ?? '', qty: f.qty ?? '' }));
  }

  // ---- ingredients (UC-054) --------------------------------------------------------------------------------------------------------------
  @Get('ingredients')
  @RequirePermission('product.view')
  ingredients(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string }>(q, ['q']);
    return this.read(req, async (tx) => ({ items: await listIngredients(tx, f) }));
  }
  @Get('ingredients/:id')
  @RequirePermission('product.view')
  ingredient(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getIngredient(tx, id));
  }
  @Post('ingredients')
  @RequirePermission('product.update')
  postIngredient(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.ingredient.create', (tx) => createIngredient(tx, body));
  }
  /** Banning / un-banning is a compliance decision: product.regulated. */
  @Patch('ingredients/:id')
  @RequirePermission('product.regulated')
  patchIngredient(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.ingredient.update', body, (tx, b, v) => updateIngredient(tx, id, b, v));
  }

  // ---- products: static routes first -------------------------------------------------------------------------------------------------------
  @Get('products')
  @RequirePermission('product.view')
  products(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<Record<string, string>>(q, [
      'q',
      'categoryId',
      'brandId',
      'groupId',
      'status',
      'regulatedType',
      'ingredient',
      'missingHsn',
      'sellable',
      'sort',
      'limit',
      'offset',
    ]);
    return this.read(req, (tx) =>
      listProducts(
        tx,
        {
          ...(f.q ? { q: f.q } : {}),
          ...(f.categoryId ? { categoryId: f.categoryId } : {}),
          ...(f.brandId ? { brandId: f.brandId } : {}),
          ...(f.groupId ? { groupId: f.groupId } : {}),
          ...(f.status ? { status: f.status } : {}),
          ...(f.regulatedType ? { regulatedType: f.regulatedType } : {}),
          ...(f.ingredient ? { ingredient: f.ingredient } : {}),
          missingHsn: f.missingHsn === 'true',
          sellable: f.sellable === 'true',
          ...(f.sort === 'newest' ? { sort: 'newest' as const } : {}),
          ...(f.limit ? { limit: Number(f.limit) } : {}),
          ...(f.offset ? { offset: Number(f.offset) } : {}),
        },
        this.access(req),
      ),
    );
  }
  @Get('products/export')
  @RequirePermission('product.export')
  async exportCsv(@Req() req: AuthedRequest, @Query() q: unknown, @Res({ passthrough: true }) res: Res) {
    const f = singleValued<Record<string, string>>(q, ['q', 'categoryId', 'brandId', 'status', 'regulatedType']);
    const out = await this.read(req, (tx) => exportProductsCsv(tx, f, this.access(req)));
    return this.csv(res, 'products.csv', out.csv);
  }
  @Get('products/import/template')
  @RequirePermission('product.import')
  template(@Res({ passthrough: true }) res: Res) {
    return this.csv(res, 'product-import-template.csv', importTemplateCsv());
  }
  @Post('products/import')
  @RequirePermission('product.import')
  postImport(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.import.validate', (tx) => validateImport(tx, body, this.access(req)));
  }
  @Get('products/import-jobs')
  @RequirePermission('product.import')
  importJobs(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.read(req, (tx) => listImportJobs(tx, singleValued(q, ['limit', 'cursor'])));
  }
  @Get('products/import/:id')
  @RequirePermission('product.import')
  importJob(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => importSummary(tx, id));
  }
  @Get('products/import/:id/report')
  @RequirePermission('product.import')
  async importReport(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.csv(res, 'import-report.csv', await this.read(req, (tx) => importReportCsv(tx, id)));
  }
  @Post('products/import/:id/commit')
  @HttpCode(200)
  @RequirePermission('product.import')
  commit(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.import.commit', (tx) => commitImport(tx, this.deps, id, body, this.access(req)));
  }
  @Get('products/missing-hsn')
  @RequirePermission('product.view')
  missing(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ limit?: string; offset?: string }>(q, ['limit', 'offset']);
    return this.read(req, (tx) => missingHsn(tx, { ...(f.limit ? { limit: Number(f.limit) } : {}), ...(f.offset ? { offset: Number(f.offset) } : {}) }));
  }
  @Post('products/bulk-tax-update')
  @HttpCode(200)
  @RequirePermission('product.tax.manage')
  bulkTax(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.tax.bulk', (tx) => bulkTaxUpdate(tx, body));
  }
  @Get('products/by-barcode/:code')
  @RequirePermission('product.view')
  async byBarcode(@Req() req: AuthedRequest, @Param('code') code: string) {
    const r = await this.read(req, (tx) => findByBarcode(tx, code));
    if (!r) throw new DomainError('NOT_FOUND', 'no product has this barcode');
    return r;
  }
  @Post('products')
  @RequirePermission('product.create')
  postProduct(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.product.create', (tx) => createProduct(tx, this.deps, body, this.access(req)));
  }

  // ---- products: by id ----------------------------------------------------------------------------------------------------------------------
  @Get('products/:id')
  @RequirePermission('product.view')
  product(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.read(req, async (tx) => {
      const p = await getProductDetail(tx, id, this.access(req));
      res.setHeader('ETag', `"${p.version}"`);
      return p;
    });
  }
  @Patch('products/:id')
  @RequirePermission('product.update')
  patchProduct(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.product.update', body, (tx, b, v) => updateProduct(tx, this.deps, id, b, v, this.access(req)));
  }
  @Get('products/:id/history')
  @RequirePermission('product.view')
  history(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ limit?: string; offset?: string }>(q, ['limit', 'offset']);
    return this.read(req, (tx) =>
      productHistory(tx, id, this.access(req), { ...(f.limit ? { limit: Number(f.limit) } : {}), ...(f.offset ? { offset: Number(f.offset) } : {}) }),
    );
  }
  @Post('products/:id/deactivate')
  @HttpCode(200)
  @RequirePermission('product.deactivate')
  deactivate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.product.deactivate', (tx) => changeStatus(tx, this.deps, id, 'deactivate', body, this.access(req)));
  }
  @Post('products/:id/activate')
  @HttpCode(200)
  @RequirePermission('product.deactivate')
  activate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.product.activate', (tx) => changeStatus(tx, this.deps, id, 'activate', body, this.access(req)));
  }
  @Post('products/:id/archive')
  @HttpCode(200)
  @RequirePermission('product.deactivate')
  archive(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.product.archive', (tx) => changeStatus(tx, this.deps, id, 'archive', body, this.access(req)));
  }
  @Get('products/:id/units')
  @RequirePermission('product.view')
  units(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ history?: string }>(q, ['history']);
    return this.read(req, async (tx) => ({ items: await listUnits(tx, id, { history: f.history === 'true' }) }));
  }
  @Put('products/:id/units')
  @RequirePermission('product.uom.manage')
  putUnits(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.product.units', async (tx) => ({ items: await setUnits(tx, id, this.clean(obj(body))) }));
  }
  @Get('products/:id/composition')
  @RequirePermission('product.view')
  composition(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await getComposition(tx, id) }));
  }
  @Put('products/:id/composition')
  @RequirePermission('product.update')
  putComposition(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.product.composition', async (tx) => ({ items: await setComposition(tx, id, this.clean(obj(body))) }));
  }
  @Get('products/:id/barcodes')
  @RequirePermission('product.view')
  barcodes(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listBarcodes(tx, id) }));
  }
  @Post('products/:id/barcodes')
  @RequirePermission('product.barcode')
  postBarcode(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.product.barcode', (tx) => addBarcode(tx, id, body));
  }
  @Delete('products/:id/barcodes/:barcodeId')
  @HttpCode(204)
  @RequirePermission('product.barcode')
  async delBarcode(@Req() req: AuthedRequest, @Param('id') id: string, @Param('barcodeId') bid: string, @Res({ passthrough: true }) res: Res) {
    await this.write(req, res, 'catalogue.product.barcode_remove', async (tx) => {
      await removeBarcode(tx, id, bid);
      return null;
    });
  }
  @Get('products/:id/tax')
  @RequirePermission('product.view')
  tax(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ date?: string }>(q, ['date']);
    return this.read(req, (tx) => getTaxMapping(tx, id, f.date));
  }
  /** Adds an effective-dated HSN / tax-category mapping. */
  @Post('products/:id/tax')
  @RequirePermission('product.tax.manage')
  postTax(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.product.tax', async (tx) => {
      const input = parseTaxMapping(body);
      const sku = await tx.query(`SELECT * FROM catalogue.sku WHERE id = $1 FOR UPDATE`, [id]);
      if (!sku.rows[0]) throw new DomainError('NOT_FOUND', 'product not found');
      const changed = await setTaxMapping(tx, sku.rows[0] as Parameters<typeof setTaxMapping>[1], input);
      return { changed, ...(await getTaxMapping(tx, id)) };
    });
  }
  @Get('products/:id/prices')
  @RequirePermission('product.view')
  prices(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listPrices(tx, id, this.access(req)) }));
  }
  /** Scheduled / immediate price row (pricing.manage). */
  @Post('products/:id/prices')
  @RequirePermission('pricing.manage')
  postPrice(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.product.price', async (tx) => {
      const input = parsePriceChange(this.clean(obj(body)));
      const sku = await tx.query(`SELECT * FROM catalogue.sku WHERE id = $1 FOR UPDATE`, [id]);
      if (!sku.rows[0]) throw new DomainError('NOT_FOUND', 'product not found');
      const changed = await changePrice(tx, sku.rows[0] as Parameters<typeof changePrice>[1], input, this.access(req));
      if (changed) await tx.query(`UPDATE catalogue.sku SET version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      return { changed, product: await getProduct(tx, id, this.access(req)) };
    });
  }

  // ---- product groups / variants (UC-052) ---------------------------------------------------------------------------------------------------
  @Get('product-groups')
  @RequirePermission('product.view')
  groups(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string }>(q, ['q']);
    return this.read(req, async (tx) => ({ items: await listGroups(tx, f) }));
  }
  @Get('product-groups/:id')
  @RequirePermission('product.view')
  group(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getGroup(tx, id, this.access(req)));
  }
  @Post('product-groups')
  @RequirePermission('product.create')
  postGroup(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.group.create', (tx) => createGroup(tx, body, this.access(req)));
  }
  @Patch('product-groups/:id')
  @RequirePermission('product.update')
  patchGroup(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.group.update', body, (tx, b, v) => updateGroup(tx, id, b, v, this.access(req)));
  }
  @Post('product-groups/:id/variants')
  @RequirePermission('product.create')
  postVariant(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.variant.create', (tx) => createVariant(tx, this.deps, id, body, this.access(req)));
  }

  // ---- UC-065 crop map, UC-289 price tiers and quantity breaks, UC-322 label versions ----------------------------------------------------
  @Get('crop-map') @RequirePermission('product.view') cropQuery(@Req() req: AuthedRequest, @Query() q: { crop?: string; target?: string; stage?: string }) {
    return this.read(req, async (tx) => ({ items: await productsForCrop(tx, q) }));
  }
  @Get('products/:id/crop-map') @RequirePermission('product.view') cropMap(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listCropMap(tx, id) }));
  }
  @Post('products/:id/crop-map') @RequirePermission('product.update') cropMapAdd(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.crop_map.add', (tx) => addCropMap(tx, id, body));
  }
  @Delete('products/:id/crop-map/:mapId') @HttpCode(204) @RequirePermission('product.update') async cropMapDel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('mapId') mapId: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    await this.write(req, res, 'catalogue.crop_map.remove', async (tx) => {
      await removeCropMap(tx, id, mapId);
      return null;
    });
  }
  @Get('price-tiers') @RequirePermission('product.view') tiers(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTiers(tx) }));
  }
  @Post('price-tiers') @RequirePermission('pricing.manage') tierCreate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'catalogue.tier.create', (tx) => createTier(tx, body));
  }
  @Post('price-tiers/:id/status') @HttpCode(200) @RequirePermission('pricing.manage') tierStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.tier.status', (tx) => setTierStatus(tx, id, obj(body).status));
  }
  @Post('price-tiers/assignments') @HttpCode(200) @RequirePermission('pricing.manage') tierAssign(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.tier.assign', (tx) => assignCategoryTier(tx, body));
  }
  @Get('products/:id/price-breaks') @RequirePermission('product.view') breaks(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listBreaks(tx, id) }));
  }
  @Post('products/:id/price-breaks') @RequirePermission('pricing.manage') breakAdd(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.break.add', (tx) => addBreak(tx, id, body));
  }
  @Delete('products/:id/price-breaks/:breakId') @HttpCode(204) @RequirePermission('pricing.manage') async breakDel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('breakId') bid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    await this.write(req, res, 'catalogue.break.remove', async (tx) => {
      await removeBreak(tx, id, bid);
      return null;
    });
  }
  // ---- UC-290 bundles, UC-318/319/320 attributes, UC-334 substitutes, UC-058 branch price ----------------------------------------------
  @Get('products/:id/bundle') @RequirePermission('product.view') bundleGet(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await getBundle(tx, id) }));
  }
  @Get('products/:id/expand') @RequirePermission('product.view') bundleExpand(@Req() req: AuthedRequest, @Param('id') id: string, @Query('qty') qty = '1') {
    return this.read(req, async (tx) => ({ items: await expandBundle(tx, id, qty) }));
  }
  @Post('products/:id/bundle') @HttpCode(200) @RequirePermission('product.update') bundleSet(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.bundle.set', async (tx) => ({ items: await setBundle(tx, id, body) }));
  }
  @Delete('products/:id/bundle') @HttpCode(204) @RequirePermission('product.update') bundleClear(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.bundle.clear', (tx) => clearBundle(tx, id));
  }
  @Get('attribute-defs') @RequirePermission('product.view') attributeDefs(@Req() req: AuthedRequest, @Query('regulatedType') t?: string) {
    return this.read(req, async (tx) => ({ items: await listAttributeDefs(tx, t) }));
  }
  @Post('attribute-defs') @RequirePermission('product.regulated') attributeDefCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.attribute.create', (tx) => createAttributeDef(tx, body));
  }
  @Post('attribute-defs/:id/status') @HttpCode(200) @RequirePermission('product.regulated') attributeDefStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.attribute.status', (tx) => setAttributeDefStatus(tx, id, String((body as { status?: unknown } | null)?.status)));
  }
  @Get('products/:id/attributes') @RequirePermission('product.view') attributesGet(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getAttributes(tx, id));
  }
  @Get('products-by-attribute') @RequirePermission('product.view') attributesFind(
    @Req() req: AuthedRequest,
    @Query('regulatedType') regulatedType = '',
    @Query('code') code = '',
    @Query('value') value = '',
  ) {
    return this.read(req, async (tx) => ({ items: await productsByAttribute(tx, { regulatedType, code, value }) }));
  }
  @Post('products/:id/attributes') @HttpCode(200) @RequirePermission('product.regulated') attributesSet(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.attribute.set', async (tx) => ({ values: await setAttributes(tx, id, body, tx.ctx.actorId) }));
  }
  @Get('products/:id/substitutes') @RequirePermission('product.view') substitutesGet(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listSubstitutes(tx, id) }));
  }
  @Get('products/:id/substitutes/offer') @RequirePermission('product.view') substitutesOffer(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await offerSubstitutes(tx, id) }));
  }
  @Post('products/:id/substitutes') @HttpCode(200) @RequirePermission('product.update') substituteAdd(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.substitute.add', async (tx) => ({ items: await addSubstitute(tx, id, body, tx.ctx.actorId) }));
  }
  @Delete('products/:id/substitutes/:substituteId') @HttpCode(204) @RequirePermission('product.update') substituteRemove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('substituteId') sid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.substitute.remove', (tx) => removeSubstitute(tx, id, sid));
  }
  @Get('products/:id/branch-prices') @RequirePermission('product.view') branchPrices(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listBranchPrices(tx, id) }));
  }
  @Post('products/:id/branch-prices') @HttpCode(200) @RequirePermission('pricing.manage') branchPriceSet(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.branch_price.set', (tx) => setBranchPrice(tx, id, body, tx.ctx.actorId));
  }
  @Get('products/:id/labels') @RequirePermission('product.view') labelVersions(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listLabels(tx, id) }));
  }
  @Get('products/:id/label') @RequirePermission('product.view') labelCurrent(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ current: await currentLabel(tx, id) }));
  }
  @Post('products/:id/labels') @RequirePermission('product.regulated') labelCreate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.label.create', (tx) => createLabel(tx, id, body));
  }
  @Post('products/:id/labels/:labelId/submit') @HttpCode(200) @RequirePermission('product.regulated') labelSubmit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('labelId') lid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.label.submit', (tx) => submitLabel(tx, id, lid));
  }
  @Post('products/:id/labels/:labelId/approve') @HttpCode(200) @RequirePermission('product.regulated') labelApprove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('labelId') lid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.label.approve', (tx) => decideLabel(tx, id, lid, 'APPROVE'));
  }
  @Post('products/:id/labels/:labelId/reject') @HttpCode(200) @RequirePermission('product.regulated') labelReject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('labelId') lid: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'catalogue.label.reject', (tx) => decideLabel(tx, id, lid, 'REJECT', obj(body).note));
  }

  // ---- price lists (UC-057) ------------------------------------------------------------------------------------------------------------------
  @Get('price-lists')
  @RequirePermission('product.view')
  priceLists(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; kind?: string; code?: string }>(q, ['status', 'kind', 'code']);
    return this.read(req, async (tx) => ({ items: await listPriceLists(tx, f) }));
  }
  @Get('price-lists/:id')
  @RequirePermission('product.view')
  priceList(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getPriceList(tx, id));
  }
  @Post('price-lists')
  @RequirePermission('pricing.manage')
  postPriceList(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.price_list.create', (tx) => createPriceList(tx, body));
  }
  @Patch('price-lists/:id')
  @RequirePermission('pricing.manage')
  patchPriceList(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.price_list.update', body, (tx, b, v) => updatePriceList(tx, id, b, v));
  }
  @Delete('price-lists/:id')
  @HttpCode(204)
  @RequirePermission('pricing.manage')
  async delPriceList(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    await this.write(req, res, 'catalogue.price_list.delete', async (tx) => {
      await deletePriceList(tx, id);
      return null;
    });
  }
  @Put('price-lists/:id/items')
  @RequirePermission('pricing.manage')
  putItems(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.price_list.items', body, (tx, b, v) => setPriceItems(tx, id, b, v));
  }
  @Put('price-lists/:id/assignments')
  @RequirePermission('pricing.manage')
  putAssignments(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.price_list.assign', body, (tx, b, v) => setAssignments(tx, id, b, v));
  }
  @Post('price-lists/:id/publish')
  @HttpCode(200)
  @RequirePermission('pricing.manage')
  publish(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.price_list.publish', body, (tx, b, v) => publishPriceList(tx, id, b, v));
  }
  @Post('price-lists/:id/end')
  @HttpCode(200)
  @RequirePermission('pricing.manage')
  end(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.patch(req, res, 'catalogue.price_list.end', body, (tx, b, v) => endPriceList(tx, id, b, v));
  }
  @Post('price-lists/:id/revise')
  @RequirePermission('pricing.manage')
  revise(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'catalogue.price_list.revise', (tx) => revisePriceList(tx, id));
  }
  /** PriceFor(sku, customer, date). */
  @Get('prices/resolve')
  @RequirePermission('product.view')
  resolve(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ skuId?: string; date?: string; customerId?: string; customerCategoryId?: string }>(q, [
      'skuId',
      'date',
      'customerId',
      'customerCategoryId',
    ]);
    // the product is required and must be an id; the date, when given, must be a real date (a missing or malformed value is a 400, not a crash)
    const bad = (field: string, message: string) => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
    if (!f.skuId) throw bad('skuId', 'is required');
    if (!UUID_RE.test(f.skuId)) throw bad('skuId', 'must be a product id');
    if (f.date && !/^\d{4}-\d{2}-\d{2}$/.test(f.date)) throw bad('date', 'must be a date (YYYY-MM-DD)');
    for (const k of ['customerId', 'customerCategoryId'] as const) if (f[k] && !UUID_RE.test(f[k]!)) throw bad(k, 'must be an id');
    return this.read(req, (tx) =>
      priceFor(tx, {
        skuId: f.skuId!,
        ...(f.date ? { onDate: f.date } : {}),
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.customerCategoryId ? { customerCategoryId: f.customerCategoryId } : {}),
      }),
    );
  }

  // ---- labels (UC-059) -------------------------------------------------------------------------------------------------------------------------
  @Get('labels')
  @RequirePermission('product.barcode')
  labels(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ items?: string }>(q, ['items']);
    return this.read(req, (tx) => buildLabels(tx, f.items ?? ''));
  }
}
