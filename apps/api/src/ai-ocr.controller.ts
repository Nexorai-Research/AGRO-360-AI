// M15 UC-266 supplier-invoice OCR to a DRAFT bill, UC-G10 document classification, UC-G09 product-label scan. A vision model reads an uploaded photo or PDF; the result is a SUGGESTION with a
// confidence per field and a validation (GSTIN check, arithmetic, dates, duplicates); a person reviews, edits and confirms. Confirming an invoice creates a DRAFT purchase bill in M06 (never
// posted), confirming a classification files the document in the M03 library with the chosen category, confirming a label returns a prefilled product form (nothing is created in the catalogue).
// The original file is kept 8 years in the M03 document library. With no vision service configured, reading answers 503 and invents nothing; classification falls back to filename keywords.
import { createHash } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import {
  CLASS_TO_CATEGORY,
  DOC_CLASSES,
  INVOICE_HEADER,
  LABEL_FIELDS,
  applyEdits,
  assertAiAllowed,
  classifyKeywords,
  createOcrDocument,
  decideOcr,
  findOcrBySha,
  getOcrDocument,
  gstinValid,
  labelDraft,
  listOcrDocuments,
  logInvocation,
  normGstin,
  normalizeClassification,
  normalizeInvoice,
  normalizeLabel,
  ocrContent,
  parseDate,
  parseNumber,
  saveOcrReview,
  suggestLineMatch,
  validateInvoice,
  validateLabel,
} from '#ai';
import type { Extracted, OcrDocumentView, OcrKind, Validation, VisionProvider } from '#ai';
import { allBranchesExist, uploadDocument } from '#org';
import { createBill, ocrBillContext } from '#procurement';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL, VISION_PROVIDER } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const MAX_BYTES = 4 * 1024 * 1024;
/** What a person must hold to upload, review and confirm each kind (on top of using the AI): the same permission the target module asks for. */
const KIND_PERM: Record<OcrKind, string> = { PURCHASE_BILL: 'purchase.bill.create', LABEL: 'product.create', CLASSIFY: 'org.document.manage' };
const istToday = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

function sniff(bytes: Uint8Array): string | null {
  const is = (sig: number[]) => sig.every((x, i) => bytes[i] === x);
  if (is([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  if (is([0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (is([0xff, 0xd8, 0xff])) return 'image/jpeg';
  return null;
}
function decodeUpload(body: unknown): { filename: string; contentBase64: string; bytes: Uint8Array; mediaType: string } {
  const b = obj(body);
  const filename = typeof b.filename === 'string' ? b.filename.trim() : '';
  if (!filename || filename.length > 200 || /[\\/\0]/.test(filename)) throw bad('filename', 'is required (no folder path, at most 200 characters)');
  if (typeof b.contentBase64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.contentBase64) || b.contentBase64.length === 0)
    throw bad('contentBase64', 'must be the file as base64');
  const bytes = new Uint8Array(Buffer.from(b.contentBase64, 'base64'));
  if (bytes.length === 0 || bytes.length > MAX_BYTES) throw bad('contentBase64', 'the file must be between 1 byte and 4 MB');
  const mediaType = sniff(bytes);
  if (!mediaType) throw bad('contentBase64', 'must be a PDF, PNG or JPEG file');
  return { filename, contentBase64: b.contentBase64, bytes, mediaType };
}

@Controller()
export class AiOcrController extends CrmBase {
  private readonly vision: VisionProvider | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(VISION_PROVIDER) vision: VisionProvider | null) {
    super(pool);
    this.vision = vision;
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private need(req: AuthedRequest, kind: OcrKind): void {
    if (!this.has(req, KIND_PERM[kind])) throw new DomainError('FORBIDDEN', `this needs the permission ${KIND_PERM[kind]}`);
  }
  private branch(req: AuthedRequest, asked: unknown): string {
    if (typeof asked !== 'string' || !UUID.test(asked)) throw bad('branchId', 'is required (an id)');
    if (this.scope(req).length > 0 && !this.scope(req).includes(asked)) throw new DomainError('NOT_FOUND', 'branch not found');
    return asked;
  }
  private requireVision(): VisionProvider {
    if (!this.vision) throw new DomainError('VISION_NOT_CONFIGURED', 'no vision service is configured on the server');
    return this.vision;
  }

  /** The M06 facts the invoice validator and the reviewer need: the supplier by GSTIN (or the one the person chose), a duplicate bill, and the receipt lines a bill line can be drafted against. */
  private async invoiceContext(tx: Parameters<typeof ocrBillContext>[0], x: Extracted, req: AuthedRequest, supplierId?: string | null) {
    return ocrBillContext(tx, {
      gstin: normGstin(x.fields.supplierGstin!.value),
      invoiceNo: x.fields.invoiceNo!.value,
      supplierId: supplierId ?? null,
      scope: this.scope(req),
    });
  }
  private async validateFor(
    tx: Parameters<typeof ocrBillContext>[0],
    kind: OcrKind,
    x: Extracted,
    req: AuthedRequest,
    supplierId?: string | null,
  ): Promise<Validation> {
    if (kind === 'LABEL') return validateLabel(x, istToday());
    if (kind === 'CLASSIFY') return { issues: [], lowConfidence: [], ok: true };
    const c = await this.invoiceContext(tx, x, req, supplierId);
    const g = normGstin(x.fields.supplierGstin!.value);
    return validateInvoice(x, {
      today: istToday(),
      supplierByGstin: g && gstinValid(g) && c.supplier ? { id: c.supplier.id, name: c.supplier.name } : null,
      duplicate: c.duplicateBillId !== null,
    });
  }

  private ingest(req: AuthedRequest, res: Res, kind: OcrKind, body: unknown) {
    this.need(req, kind);
    const up = decodeUpload(body);
    const branchId = this.branch(req, obj(body).branchId);
    if (kind !== 'CLASSIFY') this.requireVision();
    const sha256 = createHash('sha256').update(up.bytes).digest('hex');
    return this.write(req, res, `ai.ocr.${kind.toLowerCase()}`, async (tx) => {
      if (!(await allBranchesExist(tx, [branchId]))) throw new DomainError('NOT_FOUND', 'branch not found');
      const same = await findOcrBySha(tx, kind, sha256, this.scope(req));
      if (same) return { duplicate: true, document: same };
      await assertAiAllowed(tx, 'ai.ocr');
      let provider = 'keyword';
      let extracted: Extracted = { fields: {}, lines: [] };
      let suggestion: Record<string, unknown> | null = null;
      if (kind === 'CLASSIFY') {
        const kw = classifyKeywords(up.filename);
        suggestion = {
          category: kw.category,
          confidence: kw.confidence,
          reason: kw.matched.length ? `file name mentions: ${kw.matched.join(', ')}` : 'nothing in the file name says what it is',
          source: 'keyword',
        };
        if (this.vision) {
          try {
            const r = await this.vision.extract({ kind, mediaType: up.mediaType, bytes: up.bytes });
            const c = normalizeClassification(r.raw);
            suggestion = { ...c, source: 'vision' };
            provider = this.vision.source;
          } catch (e) {
            if (!(e instanceof DomainError) || !e.code.startsWith('VISION_')) throw e;
            suggestion = { ...suggestion, note: 'the vision service was not available; the file name was used' };
          }
        }
      } else {
        const vision = this.requireVision();
        const r = await vision.extract({ kind, mediaType: up.mediaType, bytes: up.bytes });
        extracted = kind === 'PURCHASE_BILL' ? normalizeInvoice(r.raw) : normalizeLabel(r.raw);
        provider = vision.source;
      }
      const validation = await this.validateFor(tx, kind, extracted, req);
      // the original is kept 8 years in the document library (M03); a classification waits for the person's confirmation
      let orgDocumentId: string | null = null;
      if (kind !== 'CLASSIFY') {
        orgDocumentId = await this.file(
          tx,
          up,
          kind === 'PURCHASE_BILL' ? 'INVOICE' : 'GENERAL',
          `${kind === 'PURCHASE_BILL' ? 'Supplier invoice' : 'Product label'} ${up.filename}`,
        );
      }
      const doc = await createOcrDocument(tx, {
        kind,
        branchId,
        filename: up.filename,
        mediaType: up.mediaType,
        bytes: up.bytes,
        sha256,
        orgDocumentId,
        provider,
        extracted,
        validation,
        suggestion,
        today: istToday(),
      });
      await logInvocation(tx, {
        tool: 'ai.ocr',
        outcome: 'OK',
        input: { kind, sha256, bytes: up.bytes.length },
        output: { issues: validation.issues.length, low: validation.lowConfidence.length },
        summary: `${kind} read by ${provider}`,
      });
      return { duplicate: false, document: doc };
    });
  }
  /** Files the original in the M03 library with the retention note. The same content already there is reused, not stored twice. */
  private async file(
    tx: Parameters<typeof ocrBillContext>[0],
    up: { filename: string; contentBase64: string },
    category: string,
    title: string,
  ): Promise<string> {
    const today = istToday();
    const retain = `${Number(today.slice(0, 4)) + 8}${today.slice(4)}`;
    try {
      const d = await uploadDocument(tx, {
        title: title.slice(0, 200),
        category,
        notes: `Scanned by AI. Keep until ${retain} (8 years).`,
        filename: up.filename,
        contentBase64: up.contentBase64,
      });
      return d.id;
    } catch (e) {
      if (e instanceof DomainError && e.code === 'DUPLICATE' && typeof e.details?.documentId === 'string') return e.details.documentId;
      throw e;
    }
  }

  @Post('ai/ocr/purchase-bill')
  @RequirePermission('ai.assistant.use')
  purchaseBill(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.ingest(req, res, 'PURCHASE_BILL', body);
  }
  @Post('ai/ocr/label')
  @RequirePermission('ai.assistant.use')
  label(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.ingest(req, res, 'LABEL', body);
  }
  @Post('ai/ocr/classify')
  @RequirePermission('ai.assistant.use')
  classify(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.ingest(req, res, 'CLASSIFY', body);
  }

  @Get('ai/ocr/documents')
  @RequirePermission('ai.assistant.use')
  list(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ kind?: string; status?: string; limit?: string }>(q, ['kind', 'status', 'limit']);
    if (f.kind && (f.kind === 'PURCHASE_BILL' || f.kind === 'LABEL' || f.kind === 'CLASSIFY')) this.need(req, f.kind);
    return this.read(req, async (tx) => {
      const items = await listOcrDocuments(
        tx,
        { ...(f.kind ? { kind: f.kind } : {}), ...(f.status ? { status: f.status } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}) },
        this.scope(req),
      );
      return { items: items.filter((d) => this.has(req, KIND_PERM[d.kind])), providerConfigured: this.vision !== null };
    });
  }
  /** One document with, for an invoice, the purchase side: the matched supplier, a duplicate bill and the receipt lines with a suggested match for each invoice line. */
  @Get('ai/ocr/documents/:id')
  @RequirePermission('ai.assistant.use')
  one(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ supplierId?: string }>(q, ['supplierId']);
    return this.read(req, async (tx) => {
      const doc = await getOcrDocument(tx, id, this.scope(req));
      this.need(req, doc.kind);
      if (doc.kind !== 'PURCHASE_BILL') return { document: doc, ...(doc.kind === 'LABEL' ? { productDraft: labelDraft(doc.extracted) } : {}) };
      const c = await this.invoiceContext(tx, doc.extracted, req, f.supplierId && UUID.test(f.supplierId) ? f.supplierId : null);
      const matches = doc.extracted.lines.map((l, i) => ({
        line: i,
        suggestion: suggestLineMatch(
          l.description!.value ?? '',
          parseNumber(l.qty!.value),
          c.candidates.map((x) => ({ grnLineId: x.grnLineId, productName: x.productName, qty: x.unbilledQty, rate: x.unitCost })),
        ),
      }));
      return { document: doc, purchase: { supplier: c.supplier, duplicateBillId: c.duplicateBillId, candidates: c.candidates, matches } };
    });
  }
  /** The original file as kept in the document library is downloaded there (GET /documents/:id/download); this gives its id and the retention date. */

  /** A person's corrections. Edited values have confidence 1; everything is validated again. */
  @Put('ai/ocr/documents/:id/review')
  @RequirePermission('ai.assistant.use')
  review(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const v = Number(b.expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw bad('expectedVersion', 'is required (the version you saw)');
    for (const k of Object.keys(b)) if (!['expectedVersion', 'fields', 'lines', 'supplierId'].includes(k)) throw bad(k, 'is not a known field');
    if (b.fields !== undefined && (typeof b.fields !== 'object' || b.fields === null || Array.isArray(b.fields))) throw bad('fields', 'must be an object');
    if (b.lines !== undefined && !Array.isArray(b.lines)) throw bad('lines', 'must be a list');
    if (b.supplierId !== undefined && (typeof b.supplierId !== 'string' || !UUID.test(b.supplierId))) throw bad('supplierId', 'must be an id');
    return this.write(
      req,
      res,
      'ai.ocr.review',
      async (tx) => {
        const doc = await getOcrDocument(tx, id, this.scope(req));
        this.need(req, doc.kind);
        if (doc.kind === 'CLASSIFY') throw bad('kind', 'a classification has no fields to edit; confirm a category instead');
        const allowed = doc.kind === 'PURCHASE_BILL' ? INVOICE_HEADER : LABEL_FIELDS;
        for (const k of Object.keys(obj(b.fields))) if (!(allowed as readonly string[]).includes(k)) throw bad(`fields.${k}`, 'is not a known field');
        const x = applyEdits(
          doc.extracted,
          {
            fields: obj(b.fields) as Record<string, string | null>,
            ...(b.lines ? { lines: (b.lines as unknown[]).map((l) => obj(l) as Record<string, string | null>) } : {}),
          },
          allowed,
        );
        const validation = await this.validateFor(tx, doc.kind, x, req, (b.supplierId as string | undefined) ?? null);
        return saveOcrReview(tx, id, x, validation, v);
      },
      { id },
    );
  }

  /**
   * Confirms what a person checked. Invoice: a DRAFT purchase bill against the chosen receipt lines (`lines`: [{ line, grnLineId }]), never posted. Classification: files the document in M03 under the
   * chosen `category`. Label: returns the prefilled product form; nothing is created in the catalogue.
   */
  @Post('ai/ocr/documents/:id/confirm')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  confirm(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const v = Number(b.expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw bad('expectedVersion', 'is required (the version you saw)');
    return this.write(
      req,
      res,
      'ai.ocr.confirm',
      async (tx) => {
        const doc = await getOcrDocument(tx, id, this.scope(req));
        this.need(req, doc.kind);
        if (doc.status !== 'REVIEW') throw new DomainError('INVALID_STATE', `the document is already ${doc.status.toLowerCase()}`);
        if (doc.version !== v) throw new DomainError('VERSION_CONFLICT', 'the document was changed by someone else; reload and try again');
        if (doc.kind === 'CLASSIFY') return this.confirmClassify(req, tx, doc, b);
        if (!doc.validation.ok) {
          const errors = doc.validation.issues.filter((i) => i.severity === 'ERROR').map((i) => ({ field: i.field, message: i.message }));
          throw new DomainError('VALIDATION_FAILED', 'the document still has errors; correct them first', { errors });
        }
        if (doc.kind === 'LABEL') {
          const draft = labelDraft(doc.extracted);
          const d = await decideOcr(tx, id, 'CONFIRMED', { result: { productDraft: draft, createdInCatalogue: false }, expectedVersion: v });
          return { document: d, productDraft: draft };
        }
        return this.confirmBill(req, tx, doc, b, v);
      },
      { id },
    );
  }
  private async confirmClassify(req: AuthedRequest, tx: Parameters<typeof ocrBillContext>[0], doc: OcrDocumentView, b: Record<string, unknown>) {
    const cat = typeof b.category === 'string' ? b.category : '';
    if (!(DOC_CLASSES as readonly string[]).includes(cat)) throw bad('category', `must be one of ${DOC_CLASSES.join(', ')}`);
    const bytes = await ocrContent(tx, doc.id);
    if (!bytes) throw new DomainError('INVALID_STATE', 'the file is no longer held for filing');
    const title = typeof b.title === 'string' && b.title.trim() ? b.title.trim().slice(0, 200) : doc.filename;
    const orgId = await this.file(
      tx,
      { filename: doc.filename, contentBase64: Buffer.from(bytes).toString('base64') },
      CLASS_TO_CATEGORY[cat as keyof typeof CLASS_TO_CATEGORY],
      title,
    );
    const d = await decideOcr(tx, doc.id, 'CONFIRMED', {
      result: { category: cat, filedAs: CLASS_TO_CATEGORY[cat as keyof typeof CLASS_TO_CATEGORY], suggested: doc.suggestion?.category ?? null },
      orgDocumentId: orgId,
      expectedVersion: doc.version,
    });
    return { document: d };
  }
  private async confirmBill(req: AuthedRequest, tx: Parameters<typeof ocrBillContext>[0], doc: OcrDocumentView, b: Record<string, unknown>, v: number) {
    if (typeof b.supplierId !== 'string' || !UUID.test(b.supplierId)) throw bad('supplierId', 'is required (choose the supplier)');
    const lm = Array.isArray(b.lines) ? b.lines.map(obj) : [];
    const x = doc.extracted;
    if (lm.length !== x.lines.length) throw bad('lines', 'give the receipt line for every invoice line');
    const ctx = await this.invoiceContext(tx, x, req, b.supplierId);
    if (!ctx.supplier) throw new DomainError('NOT_FOUND', 'supplier not found');
    const lines = x.lines.map((l, i) => {
      const m = lm.find((e) => e.line === i);
      if (!m || typeof m.grnLineId !== 'string' || !UUID.test(m.grnLineId))
        throw bad(`lines[${i}].grnLineId`, 'choose the receipt line this invoice line is for');
      return { grnLineId: m.grnLineId, qty: String(parseNumber(l.qty!.value)), rate: String(parseNumber(l.rate!.value)) };
    });
    const date = parseDate(x.fields.invoiceDate!.value);
    const bill = await createBill(
      tx,
      {
        supplierId: ctx.supplier.id,
        branchId: doc.branchId,
        supplierInvoiceNo: x.fields.invoiceNo!.value,
        invoiceDate: date,
        notes: `Drafted from a scanned invoice (AI document ${doc.id}); checked by the person who confirmed it.`,
        lines,
      },
      this.scope(req),
    );
    const d = await decideOcr(tx, doc.id, 'CONFIRMED', {
      result: { billId: bill.id, billStatus: bill.status, supplierId: ctx.supplier.id },
      expectedVersion: v,
    });
    return { document: d, bill: { id: bill.id, status: bill.status } };
  }

  @Post('ai/ocr/documents/:id/reject')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  reject(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const v = Number(obj(body).expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw bad('expectedVersion', 'is required (the version you saw)');
    return this.write(
      req,
      res,
      'ai.ocr.reject',
      async (tx) => {
        const doc = await getOcrDocument(tx, id, this.scope(req));
        this.need(req, doc.kind);
        return decideOcr(tx, id, 'REJECTED', { expectedVersion: v });
      },
      { id },
    );
  }
}
