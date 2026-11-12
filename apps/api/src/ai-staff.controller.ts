// M15 staff-facing assistants: UC-265 voice transcript to cart draft (POST /ai/voice/parse; audio never reaches the server), UC-G13 staff training assistant (extractive answers, quizzes, completion log)
// and UC-G16 camera-assisted shelf stock estimation (photo -> estimate -> comparison with the system stock, a SUGGESTION; a person may open a stock count draft). None of them changes data in another
// module by itself: the voice cart is only shown, the shelf check never touches stock, the count draft is opened by a person with the stock permission and is approved by someone else as always.
import { createHash } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  askTraining,
  assertAiAllowed,
  compareShelf,
  countCandidates,
  createTrainingItem,
  getShelfCheck,
  getTrainingItem,
  linkCount,
  listCompletions,
  listShelfChecks,
  listTrainingItems,
  logInvocation,
  parseVoiceOrder,
  parseVoiceSearch,
  saveShelfCheck,
  submitTrainingQuiz,
  trainingQuiz,
  updateTrainingItem,
  VOICE_LANGS,
} from '#ai';
import { startCount, stockInquiry } from '#inventory';
import type { StockAccess } from '#inventory';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { ASSISTANT_CONFIG, PG_POOL, SHELF_VISION } from './tokens.ts';
import type { Cfg } from './assistant-core.ts';
import { askModelText } from './ai-model.ts';
import type { ShelfVision } from './shelf-vision.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

/** Checks the first bytes of the photo against the type the caller claims. */
function magicOk(buf: Buffer, type: string): boolean {
  if (type === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (type === 'image/png') return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
}

@Controller()
export class AiStaffController extends CrmBase {
  private readonly cfg: Cfg | null;
  private readonly vision: ShelfVision | null;
  /** The optional model wording of a training answer: off unless the server is started with AI_TRAINING_SUMMARISE=1 (and the assistant is configured). */
  private readonly summarise: boolean;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ASSISTANT_CONFIG) cfg: Cfg | null, @Inject(SHELF_VISION) vision: ShelfVision | null) {
    super(pool);
    this.cfg = cfg;
    this.vision = vision;
    this.summarise = process.env.AI_TRAINING_SUMMARISE === '1';
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private access(req: AuthedRequest): StockAccess {
    return { canSeeValue: this.has(req, 'inventory.value.view'), scope: this.scope(req) };
  }
  private need(req: AuthedRequest, code: string): void {
    if (!this.has(req, code)) throw new DomainError('FORBIDDEN', `missing permission ${code}`);
  }

  // ---- UC-265 voice ------------------------------------------------------------------------------------------------------------------------------------------
  /** The words the browser heard -> a cart draft {customer?, lines}. Nothing is created and no product is looked up here; the screen resolves each line in the catalogue and the person confirms. */
  @Post('ai/voice/parse')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  voiceParse(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    for (const k of Object.keys(b)) if (!['transcript', 'lang', 'intent'].includes(k)) throw bad(k, 'is not a known field');
    if (typeof b.transcript !== 'string' || b.transcript.trim().length < 1 || b.transcript.length > 600) throw bad('transcript', '1 to 600 characters');
    if (b.lang !== undefined && !(VOICE_LANGS as readonly unknown[]).includes(b.lang)) throw bad('lang', `one of ${VOICE_LANGS.join(', ')}`);
    if (b.intent !== undefined && b.intent !== 'cart' && b.intent !== 'search') throw bad('intent', 'cart or search');
    const transcript = b.transcript;
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.voice');
      const search = b.intent === 'search';
      const out = search ? { intent: 'search' as const, ...parseVoiceSearch(transcript) } : { intent: 'cart' as const, ...parseVoiceOrder(transcript) };
      // the transcript can hold a customer's name: only its length and the counts are logged
      await logInvocation(tx, {
        tool: 'ai.voice',
        outcome: 'OK',
        input: { chars: transcript.length, lang: b.lang ?? null, intent: out.intent },
        output: search ? { chars: (out as { query: string }).query.length } : { lines: (out as { lines: unknown[] }).lines.length },
        summary: 'voice transcript parsed',
      });
      return { ...out, draftOnly: true, note: 'This is a draft. Check every product and quantity before you bill.' };
    });
  }

  // ---- UC-G13 training -----------------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/training/items')
  @RequirePermission('ai.assistant.use')
  trainingItems(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ includeRetired?: string }>(q, ['includeRetired']);
    return this.read(req, async (tx) => ({ items: await listTrainingItems(tx, f.includeRetired === 'true' && this.has(req, 'ai.governance.manage')) }));
  }
  @Post('ai/training/items')
  @RequirePermission('ai.governance.manage')
  trainingCreate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.training_item.create', (tx) => createTrainingItem(tx, obj(body)));
  }
  @Put('ai/training/items/:id')
  @RequirePermission('ai.governance.manage')
  trainingUpdate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const { expectedVersion, ...rest } = obj(body);
    const v = Number(expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw bad('expectedVersion', 'is required (the version you saw)');
    return this.write(req, res, 'ai.training_item.update', (tx) => updateTrainingItem(tx, id, rest, v), { id });
  }
  /** Answer = the quoted passages with source and version. With `summarise=true` and the server flag on, a short wording of those passages is added; it is labelled and never replaces them. */
  @Get('ai/training/ask')
  @RequirePermission('ai.assistant.use')
  trainingAsk(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; summarise?: string }>(q, ['q', 'summarise']);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.training');
      const a = await askTraining(tx, f.q);
      let summary: string | null = null;
      if (a.found && f.summarise === 'true' && this.summarise && this.cfg) {
        try {
          summary = await askModelText(
            this.cfg,
            'Answer the staff question in at most three short sentences using ONLY the passages given. If they do not answer it, say so. Do not add facts.',
            `Question: ${a.question}\n\n${a.passages.map((p, i) => `[${i + 1}] ${p.text}`).join('\n')}`,
          );
        } catch {
          summary = null;
        }
      }
      await logInvocation(tx, {
        tool: 'ai.training',
        outcome: 'OK',
        input: { chars: a.question.length },
        output: { found: a.found, passages: a.passages.length, summarised: summary !== null },
        summary: a.found ? 'training answer from stored text' : 'no matching training text',
      });
      return { ...a, summary, summaryNote: summary ? 'Machine wording of the passages above; the quoted passages are the source.' : null };
    });
  }
  @Get('ai/training/items/:id/quiz')
  @RequirePermission('ai.assistant.use')
  quiz(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => trainingQuiz(tx, id));
  }
  @Post('ai/training/items/:id/quiz')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  quizSubmit(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.training_quiz.submit', (tx) => submitTrainingQuiz(tx, id, obj(body).answers), { id });
  }
  /** Your own completions; the owner sees everyone's. */
  @Get('ai/training/completions')
  @RequirePermission('ai.assistant.use')
  completions(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listCompletions(tx, this.has(req, 'ai.governance.manage')) }));
  }
  @Get('ai/training/items/:id')
  @RequirePermission('ai.assistant.use')
  trainingOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getTrainingItem(tx, id));
  }

  // ---- UC-G16 shelf check ----------------------------------------------------------------------------------------------------------------------------------------
  /** Photo (base64) of a shelf or rack of one warehouse -> estimated counts per product with confidence, next to the system stock. A suggestion; stock is not changed. */
  @Post('ai/shelf-check')
  @RequirePermission('ai.assistant.use')
  shelfCheck(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.view');
    const b = obj(body);
    for (const k of Object.keys(b)) if (!['warehouseId', 'image', 'mediaType'].includes(k)) throw bad(k, 'is not a known field');
    if (typeof b.warehouseId !== 'string' || !UUID.test(b.warehouseId)) throw bad('warehouseId', 'is required (an id)');
    if (typeof b.mediaType !== 'string' || !(IMAGE_TYPES as readonly string[]).includes(b.mediaType))
      throw bad('mediaType', `one of ${IMAGE_TYPES.join(', ')}`);
    if (typeof b.image !== 'string' || b.image.length < 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.image)) throw bad('image', 'is required (the photo as base64)');
    const buf = Buffer.from(b.image, 'base64');
    if (buf.length > MAX_IMAGE_BYTES) throw bad('image', `is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
    if (!magicOk(buf, b.mediaType)) throw bad('image', 'is not a valid photo of the stated type');
    const vision = this.vision;
    if (!vision) throw new DomainError('SHELF_VISION_NOT_CONFIGURED', 'no photo reader is configured on the server');
    const warehouseId = b.warehouseId;
    const mediaType = b.mediaType;
    const image = b.image;
    const sha = createHash('sha256').update(buf).digest('hex');
    return this.write(
      req,
      res,
      'ai.shelf_check.create',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.shelf_check');
        const wh = (await tx.query<{ branch_id: string }>(`SELECT branch_id::text FROM org.warehouse WHERE id = $1`, [warehouseId])).rows[0];
        const scope = this.scope(req);
        if (!wh || (scope.length > 0 && !scope.includes(wh.branch_id))) throw new DomainError('NOT_FOUND', 'warehouse not found');
        const stock = await stockInquiry(tx, this.access(req), { warehouseId, limit: 500 });
        const sys = new Map<string, { skuId: string; name: string; qty: number }>();
        for (const r of stock.items) {
          const cur = sys.get(r.skuId) ?? { skuId: r.skuId, name: r.skuName, qty: 0 };
          cur.qty += Number(r.onHand);
          sys.set(r.skuId, cur);
        }
        const system = [...sys.values()].filter((s) => s.qty > 0);
        if (system.length === 0) throw new DomainError('NOTHING_TO_COUNT', 'this warehouse holds no stock to compare with');
        let read;
        try {
          read = await vision.estimate({ imageBase64: image, mediaType, candidates: system.map((s) => ({ id: s.skuId, name: s.name })) });
        } catch (e) {
          await logInvocation(tx, {
            tool: 'ai.shelf_check',
            outcome: 'ERROR',
            input: { warehouseId, sha256: sha },
            summary: e instanceof DomainError ? e.code : 'photo reader failed',
          });
          throw e;
        }
        const rows = compareShelf(read.estimates, system);
        const saved = await saveShelfCheck(tx, { branchId: wh.branch_id, warehouseId, imageSha256: sha, imageBytes: buf.length, rows, model: vision.model });
        await logInvocation(tx, {
          tool: 'ai.shelf_check',
          outcome: 'OK',
          input: { warehouseId, sha256: sha },
          output: { rows: rows.length, dropped: read.dropped },
          summary: 'shelf photo estimated',
          modelVersion: vision.model,
        });
        return {
          ...saved,
          dropped: read.dropped,
          suggestionOnly: true,
          note: 'An estimate from a photo, not a count. Stock is not changed. Open a stock count to settle any difference.',
          countCandidates: countCandidates(rows),
        };
      },
      { warehouseId, sha },
    );
  }
  @Get('ai/shelf-check')
  @RequirePermission('ai.assistant.use')
  shelfList(@Req() req: AuthedRequest) {
    this.need(req, 'inventory.view');
    return this.read(req, async (tx) => ({ items: await listShelfChecks(tx, this.scope(req)) }));
  }
  @Get('ai/shelf-check/:id')
  @RequirePermission('ai.assistant.use')
  shelfOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    this.need(req, 'inventory.view');
    return this.read(req, async (tx) => {
      const c = await getShelfCheck(tx, id, this.scope(req));
      if (!c) throw new DomainError('NOT_FOUND', 'shelf check not found');
      return { ...c, countCandidates: countCandidates(c.rows) };
    });
  }
  /** A person opens a stock count (DRAFT: status COUNTING, no freeze, nothing counted) for the products the photo suggests differ. The existing count flow then needs a recount and a different approver. */
  @Post('ai/shelf-check/:id/count-draft')
  @RequirePermission('ai.assistant.use')
  countDraft(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    this.need(req, 'inventory.adjust.create');
    return this.write(
      req,
      res,
      'ai.shelf_check.count_draft',
      async (tx) => {
        const c = await getShelfCheck(tx, id, this.scope(req));
        if (!c) throw new DomainError('NOT_FOUND', 'shelf check not found');
        if (c.countId) throw new DomainError('SHELF_COUNT_EXISTS', 'a stock count was already opened from this check');
        const skuIds = countCandidates(c.rows);
        if (skuIds.length === 0) throw new DomainError('NOTHING_TO_COUNT', 'the photo shows no difference worth a count');
        const count = await startCount(tx, this.access(req), {
          warehouseId: c.warehouseId,
          freeze: false,
          skuIds,
          remarks: `Opened from AI shelf check ${c.id.slice(-8)} (estimate from a photo, to be recounted)`,
        });
        await linkCount(tx, id, count.id);
        await logInvocation(tx, {
          tool: 'ai.shelf_check',
          outcome: 'OK',
          input: { check: id },
          output: { count: count.number, lines: count.lines?.length ?? 0 },
          summary: 'stock count draft opened',
        });
        return count;
      },
      { id },
    );
  }
}
