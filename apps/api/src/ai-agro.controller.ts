// M15 UC-254 crop doctor, UC-255 product list for a problem, UC-256 crop advisory. Agronomy is expert-reviewed: everything shown comes from APPROVED knowledge entries (source, version, a reviewer who is
// not the author), carries the advisory banner, and the AI adds no dose or claim of its own. The knowledge workflow (create, submit, approve, reject, retire) and the expert answers are for
// `ai.governance.manage`, used as the expert-reviewer permission for now. Production starts with no knowledge: every answer then says so.
import { createHash } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import { allBranchesExist } from '#org';
import { skusWithIngredients } from '#catalogue';
import { agroComplianceFacts } from '#compliance';
import { sellableStockAtBranch } from '#inventory';
import {
  AGRO_CSV_COLUMNS,
  AGRO_CSV_TEMPLATE,
  importKnowledge,
  AGRO_DISCLAIMER,
  AGRO_SEASONS,
  answerCase,
  approveEntry,
  approvedCount,
  approvedFor,
  assertAiAllowed,
  buildAdvisory,
  controlOf,
  createEntry,
  decideAgro,
  eligibleProducts,
  escalateCase,
  getCase,
  getEntry,
  isAgroProblem,
  agroLevelOf,
  listCases,
  listEntries,
  locationOfBranch,
  logInvocation,
  matchSymptoms,
  matchVision,
  agroNorm,
  recordCase,
  recordShown,
  rejectEntry,
  retireEntry,
  shownLog,
  stripJpegMetadata,
  submitEntry,
  updateEntry,
  weatherView,
} from '#ai';
import type { AgroEntry, AgroSeason, AgroVisionPort, EntryView, AgroMatch, AgroProductFact } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { AGRO_VISION, PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const str = (v: unknown, field: string, min: number, max: number, required: boolean): string | null => {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(field, 'is required');
    return null;
  }
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) throw bad(field, `${min} to ${max} characters`);
  return v.trim();
};
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
type PhotoType = 'image/jpeg' | 'image/png' | 'image/webp';
/** The type must agree with the first bytes of the file: a text file renamed to .jpg is refused. */
function sniff(b: Uint8Array): PhotoType | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
    return 'image/webp';
  return null;
}

/** What the person sees of an approved entry: its own words and its source, nothing else. */
const shownEntry = (e: AgroEntry, m?: AgroMatch) => ({
  knowledgeId: e.id,
  version: e.version,
  kind: e.kind,
  crop: e.crop,
  names: { en: e.nameEn, hi: e.nameHi, mr: e.nameMr },
  symptoms: e.symptoms,
  control: controlOf(e),
  source: { name: e.source, ref: e.sourceRef },
  sample: e.sample,
  ...(m ? { confidence: m.confidence, level: agroLevelOf(m.confidence), basis: m.basis } : {}),
});

@Controller()
export class AiAgroController extends CrmBase {
  private readonly vision: AgroVisionPort | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(AGRO_VISION) vision: AgroVisionPort | null) {
    super(pool);
    this.vision = vision;
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private branchOpt(req: AuthedRequest, v: unknown): string | null {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string' || !UUID.test(v)) throw bad('branch', 'must be an id');
    if (this.scope(req).length > 0 && !this.scope(req).includes(v)) throw new DomainError('NOT_FOUND', 'branch not found');
    return v;
  }
  private expert(req: AuthedRequest): boolean {
    return this.has(req, 'ai.governance.manage');
  }
  /** A person without the reviewer permission sees only their own cases. */
  private mine(req: AuthedRequest): string | undefined {
    return this.expert(req) ? undefined : req.subject!.userId;
  }

  @Get('ai/agro/status')
  @RequirePermission('ai.assistant.use')
  status(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => {
      const approved = await approvedCount(tx);
      return {
        approved,
        photoConfigured: this.vision !== null,
        disclaimer: AGRO_DISCLAIMER,
        message:
          approved === 0
            ? 'No approved knowledge yet: the crop doctor, the product list and the advisory have nothing to show until an agronomist adds entries and a second person approves them.'
            : null,
      };
    });
  }

  // ---- UC-254 crop doctor ---------------------------------------------------------------------------------------------------------------------------------------
  @Post('ai/agro/diagnose')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  diagnose(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    for (const k of Object.keys(b)) if (!['crop', 'stage', 'symptoms', 'branch', 'image'].includes(k)) throw bad(k, 'is not a known field');
    const crop = str(b.crop, 'crop', 2, 80, true)!;
    const stage = str(b.stage, 'stage', 1, 60, false);
    const symptoms = str(b.symptoms, 'symptoms', 3, 1000, false);
    const branchId = this.branchOpt(req, b.branch);
    let photo: { bytes: Uint8Array; type: PhotoType } | null = null;
    if (b.image !== undefined && b.image !== null) {
      const im = obj(b.image);
      if (typeof im.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(im.data)) throw bad('image', 'data must be base64');
      if (im.data.length > Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 4) throw bad('image', `larger than ${MAX_PHOTO_BYTES / 1024 / 1024} MB`);
      const raw = new Uint8Array(Buffer.from(im.data, 'base64'));
      if (raw.length === 0 || raw.length > MAX_PHOTO_BYTES) throw bad('image', `up to ${MAX_PHOTO_BYTES / 1024 / 1024} MB`);
      const type = sniff(raw);
      if (!type || (im.mediaType !== undefined && im.mediaType !== type)) throw bad('image', 'must be a JPEG, PNG or WebP photo');
      photo = { bytes: type === 'image/jpeg' ? stripJpegMetadata(raw) : raw, type };
    }
    if (!photo && !symptoms) throw bad('symptoms', 'send a photo or describe the symptoms');
    if (photo && !this.vision)
      throw new DomainError('AGRO_VISION_NOT_CONFIGURED', 'photo identification is not set up on the server; describe the symptoms instead');
    const vision = this.vision;
    return this.write(req, res, 'ai.agro.diagnose', async (tx) => {
      await assertAiAllowed(tx, 'ai.cropdoctor');
      if (branchId && !(await allBranchesExist(tx, [branchId]))) throw new DomainError('NOT_FOUND', 'branch not found');
      const problems = (await approvedFor(tx, crop)).filter((e) => isAgroProblem(e.kind));
      let outcome: 'MATCHED' | 'NOT_SURE' | 'NO_KNOWLEDGE' | 'POOR_IMAGE' | 'NOT_CROP';
      let matches: AgroMatch[] = [];
      let message: string;
      let escalate = false;
      let source = 'symptom words';
      if (problems.length === 0) {
        // nothing approved for this crop: the photo service is not even asked
        const d = decideAgro([], 0);
        outcome = d.outcome;
        message = d.message;
        escalate = true;
      } else if (photo) {
        const v = await vision!.identify({ image: photo.bytes, mediaType: photo.type, crop, stage, symptoms });
        source = vision!.source;
        if (v.notCrop) {
          outcome = 'NOT_CROP';
          message = 'This photo does not show a crop. Send a photo of the affected plant.';
        } else if (v.poorImage) {
          outcome = 'POOR_IMAGE';
          message = 'The photo is too dark, blurred or small to judge. Send a clearer photo of the affected part.';
        } else {
          matches = matchVision(v.candidates, problems, crop);
          const d = decideAgro(matches, problems.length);
          outcome = d.outcome;
          message = d.message;
          escalate = d.escalate;
        }
      } else {
        matches = matchSymptoms(symptoms!, problems, crop);
        const d = decideAgro(matches, problems.length);
        outcome = d.outcome;
        message = d.message;
        escalate = d.escalate;
      }
      const shown = outcome === 'MATCHED' ? matches.filter((m) => m.confidence >= 0.6) : [];
      const c = await recordCase(tx, {
        branchId,
        crop,
        stage,
        symptomsText: symptoms,
        photo: photo ? { sha256: createHash('sha256').update(photo.bytes).digest('hex'), bytes: photo.bytes.length, type: photo.type } : null,
        outcome,
        matches,
        escalate,
      });
      await recordShown(
        tx,
        c.id,
        shown.map((m) => ({ id: m.knowledgeId, version: m.version })),
        'DIAGNOSIS',
      );
      await logInvocation(tx, {
        tool: 'ai.cropdoctor',
        outcome: 'OK',
        input: { crop, stage, via: photo ? 'PHOTO' : 'TEXT' },
        output: { outcome, shown: shown.length },
        summary: `crop doctor ${outcome}`,
      });
      const byId = new Map(problems.map((e) => [e.id, e]));
      return {
        case: c,
        outcome,
        message,
        escalated: escalate,
        candidates: shown.map((m) => shownEntry(byId.get(m.knowledgeId)!, m)),
        source,
        disclaimer: AGRO_DISCLAIMER,
        verify: 'Check the symptoms in the field against the description of each candidate before acting.',
      };
    });
  }

  @Get('ai/agro/cases')
  @RequirePermission('ai.assistant.use')
  cases(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ escalation?: string }>(q, ['escalation']);
    return this.read(req, async (tx) => ({
      items: await listCases(tx, {
        ...(f.escalation ? { escalation: f.escalation } : {}),
        ...(this.mine(req) ? { mineOnly: this.mine(req)! } : {}),
        scope: this.scope(req),
      }),
      disclaimer: AGRO_DISCLAIMER,
    }));
  }
  @Get('ai/agro/cases/:id')
  @RequirePermission('ai.assistant.use')
  oneCase(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ case: await getCase(tx, id, this.scope(req), this.mine(req)), disclaimer: AGRO_DISCLAIMER }));
  }
  /** Asks an expert about a case the crop doctor could not settle (or any case the person is not satisfied with). */
  @Post('ai/agro/cases/:id/escalate')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  escalate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const note = obj(body).note;
    return this.write(req, res, 'ai.agro_case.escalate', (tx) => escalateCase(tx, id, note, this.scope(req), this.mine(req)), { id });
  }
  @Post('ai/agro/cases/:id/answer')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  answer(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const answer = obj(body).answer;
    return this.write(req, res, 'ai.agro_case.answer', (tx) => answerCase(tx, id, answer, this.scope(req)), { id });
  }

  // ---- UC-255 products for an approved problem ------------------------------------------------------------------------------------------------------------------
  /** The catalogue products that carry the entry's recommended ingredients and may be sold here today. For staff: a person decides what to tell the farmer. No dose is given unless the entry states one. */
  @Get('ai/agro/knowledge/:id/products')
  @RequirePermission('ai.assistant.use')
  products(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ branch?: string; case?: string }>(q, ['branch', 'case']);
    const branchId = this.branchOpt(req, f.branch);
    if (!branchId) throw bad('branch', 'is required (stock is counted at one branch)');
    if (f.case !== undefined && !UUID.test(f.case)) throw bad('case', 'must be an id');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.product_for_problem');
      if (!(await allBranchesExist(tx, [branchId]))) throw new DomainError('NOT_FOUND', 'branch not found');
      const e = await getEntry(tx, id);
      if (e.status !== 'APPROVED' || !isAgroProblem(e.kind)) throw new DomainError('NOT_FOUND', 'knowledge entry not found');
      if (f.case) await getCase(tx, f.case, this.scope(req), this.mine(req));
      const want = e.ingredients.map(agroNorm);
      const skus = await skusWithIngredients(tx, want);
      const ids = skus.map((s) => s.skuId);
      const comp = new Map((await agroComplianceFacts(tx, ids)).map((c) => [c.skuId, c]));
      const stock = await sellableStockAtBranch(tx, ids, branchId);
      const facts: AgroProductFact[] = skus.map((s) => ({
        skuId: s.skuId,
        code: s.code,
        name: s.name,
        ingredients: s.ingredients,
        active: s.active,
        banned: s.banned,
        saleBlocked: s.saleBlocked,
        registered: comp.get(s.skuId)?.registered ?? false,
        restricted: comp.get(s.skuId)?.restricted ?? false,
        stockQty: stock.get(s.skuId) ?? 0,
      }));
      const r = eligibleProducts(e, facts);
      await recordShown(tx, f.case ?? null, [{ id: e.id, version: e.version }], 'PRODUCTS');
      await logInvocation(tx, {
        tool: 'ai.product_for_problem',
        outcome: 'OK',
        input: { knowledge: id, branch: branchId },
        output: { products: r.lines.length, excluded: r.excluded.length },
        summary: `${r.lines.length} products for ${e.nameEn}`,
      });
      return {
        problem: shownEntry(e),
        branchId,
        products: r.lines,
        excluded: r.excluded,
        staffOnly: 'For staff. Share with a farmer only by a person reading it out or copying it; the AI sends nothing.',
        note: r.lines.length === 0 ? 'No product in the catalogue matches the recommended ingredients and may be sold here today.' : null,
        disclaimer: AGRO_DISCLAIMER,
      };
    });
  }
  // ---- UC-256 crop advisory ------------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/agro/advisory')
  @RequirePermission('ai.assistant.use')
  advisory(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ crop?: string; stage?: string; season?: string; branch?: string }>(q, ['crop', 'stage', 'season', 'branch']);
    const crop = str(f.crop, 'crop', 2, 80, true)!;
    const stage = str(f.stage, 'stage', 1, 60, false);
    if (f.season !== undefined && !(AGRO_SEASONS as readonly string[]).includes(f.season)) throw bad('season', `one of ${AGRO_SEASONS.join(', ')}`);
    const season = (f.season as AgroSeason | undefined) ?? null;
    const branchId = this.branchOpt(req, f.branch);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.crop_advisory');
      if (branchId && !(await allBranchesExist(tx, [branchId]))) throw new DomainError('NOT_FOUND', 'branch not found');
      const entries = await approvedFor(tx, crop);
      let weatherNote: string | null = null;
      if (branchId) {
        // the weather note is optional: with no location, no forecast or a stale one there is simply no note
        const loc = await locationOfBranch(tx, branchId, this.scope(req)).catch(() => null);
        const w = loc ? await weatherView(tx, loc, new Date()) : null;
        if (w?.evaluation?.covered && w.evaluation.summary) {
          const s = w.evaluation.summary;
          weatherNote = `Forecast for the next 24 hours (${w.source}, fetched ${w.fetchedAt}): rain ${s.rainMm} mm, ${s.minTempC} to ${s.maxTempC} C, wind up to ${s.maxWindKmh} km/h.${w.evaluation.alerts.length ? ` Alerts: ${w.evaluation.alerts.map((a) => a.title).join('; ')}.` : ''}`;
        }
      }
      const a = buildAdvisory(entries, crop, stage, season, weatherNote);
      await recordShown(
        tx,
        null,
        a.sections.flatMap((s) => s.items.map((i) => ({ id: i.entryId, version: i.version }))),
        'ADVISORY',
      );
      await logInvocation(tx, {
        tool: 'ai.crop_advisory',
        outcome: 'OK',
        input: { crop, stage, season },
        output: { sections: a.sections.length },
        summary: `advisory ${crop}`,
      });
      return {
        ...a,
        message: a.empty ? 'No approved knowledge for this crop, stage and season yet.' : null,
        entries: entries.filter((e) => a.sections.some((s) => s.items.some((i) => i.entryId === e.id))).map((e) => shownEntry(e)),
      };
    });
  }

  // ---- the knowledge base and its review --------------------------------------------------------------------------------------------------------------------------
  @Get('ai/agro/knowledge')
  @RequirePermission('ai.assistant.use')
  knowledge(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; crop?: string; kind?: string }>(q, ['status', 'crop', 'kind']);
    return this.read(req, async (tx) => ({
      items: await listEntries(tx, {
        ...(f.crop ? { crop: f.crop } : {}),
        ...(f.kind ? { kind: f.kind } : {}),
        ...(this.expert(req) ? (f.status ? { status: f.status } : {}) : { approvedOnly: true }),
      }),
      disclaimer: AGRO_DISCLAIMER,
    }));
  }
  @Get('ai/agro/knowledge/:id')
  @RequirePermission('ai.assistant.use')
  oneEntry(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      const e: EntryView = await getEntry(tx, id);
      if (e.status !== 'APPROVED' && !this.expert(req)) throw new DomainError('NOT_FOUND', 'knowledge entry not found');
      return e;
    });
  }
  @Get('ai/agro/knowledge/:id/shown')
  @RequirePermission('ai.governance.manage')
  shown(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      await getEntry(tx, id);
      return { items: await shownLog(tx, id) };
    });
  }
  /** The columns of the import file and an empty template (header only). Read it, fill it in a spreadsheet, save as CSV, and send it to POST /ai/agro/knowledge/import. */
  @Get('ai/agro/knowledge-template')
  @RequirePermission('ai.governance.manage')
  template() {
    return {
      columns: AGRO_CSV_COLUMNS,
      csv: AGRO_CSV_TEMPLATE,
      note: 'symptoms and ingredients: several values separated by a semicolon. source: ICAR, SAU, KVK or CIBRC_LABEL. Every row is imported as a DRAFT; a different person approves it.',
    };
  }
  /** Imports a CSV of knowledge entries as DRAFTS, all or nothing. `dryRun: true` only checks the file and says which lines are wrong. */
  @Post('ai/agro/knowledge/import')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  importCsv(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    for (const k of Object.keys(b)) if (!['csv', 'dryRun'].includes(k)) throw bad(k, 'is not a known field');
    if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') throw bad('dryRun', 'true or false');
    return this.write(req, res, 'ai.agro_knowledge.import', (tx) => importKnowledge(tx, b.csv, b.dryRun === true));
  }
  @Post('ai/agro/knowledge')
  @RequirePermission('ai.governance.manage')
  create(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.agro_knowledge.create', (tx) => createEntry(tx, obj(body)));
  }
  @Put('ai/agro/knowledge/:id')
  @RequirePermission('ai.governance.manage')
  update(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const { expectedVersion, ...rest } = obj(body);
    const v = Number(expectedVersion);
    if (!Number.isInteger(v) || v < 1) throw bad('expectedVersion', 'is required (the version you saw)');
    return this.write(req, res, 'ai.agro_knowledge.update', (tx) => updateEntry(tx, id, rest, v), { id });
  }
  @Post('ai/agro/knowledge/:id/submit')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  submit(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.agro_knowledge.submit', (tx) => submitEntry(tx, id), { id });
  }
  @Post('ai/agro/knowledge/:id/approve')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  approve(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.agro_knowledge.approve', (tx) => approveEntry(tx, id, obj(body).note), { id });
  }
  @Post('ai/agro/knowledge/:id/reject')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  reject(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.agro_knowledge.reject', (tx) => rejectEntry(tx, id, obj(body).note), { id });
  }
  @Post('ai/agro/knowledge/:id/retire')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  retire(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.agro_knowledge.retire', (tx) => retireEntry(tx, id, obj(body).note), { id });
  }
}
