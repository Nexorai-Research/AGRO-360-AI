// M15 AI API, part 4: the report assistant (UC-250 run and summarise, UC-379 drafts with versioned edits and an optional model wording, UC-380 name filters and saved filter sets), the typed read
// tools of the chat assistant (UC-249 invoice search, stock investigation), the monthly strategy and quarterly roadmap drafts with the owner's approval and the shop health score (UC-268).
// Thin adapter over #ai. Every read goes through the owning module's public port under the CALLER's own access; a report the caller may not open is never run, summarised or drafted.
// NOTHING of a conversation is stored: a question is planned and forgotten. The follow-up memory is the previous PLAN, sent back by the client (never kept here).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { ledger } from '#inventory';
import { listInvoices } from '#sales';
import {
  MODEL_VERSION,
  REPORTS,
  STRATEGY_METHOD,
  addModelVersion,
  assertAiAllowed,
  checkFigures,
  createDraft,
  decideStrategy,
  deleteFilterSet,
  draftReport,
  draftVersions,
  editDraft,
  editStrategy,
  extractNames,
  filterSetFromMemory,
  getDraft,
  getFilterSet,
  getStrategy,
  listDrafts,
  listFilterSets,
  listStrategies,
  logInvocation,
  memoryOf,
  paragraphsOf,
  planFromFilterSet,
  planWithMemory,
  polishPrompt,
  readMemory,
  saveFilterSet,
  saveStrategy,
  templateParagraphs,
} from '#ai';
import type { Draft, ReportPlan } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { ASSISTANT_CONFIG, PG_POOL } from './tokens.ts';
import type { Cfg } from './assistant-core.ts';
import { modelVersionOf } from './assistant.controller.ts';
import { askModelText } from './ai-model.ts';
import { scopeOf } from './territory-scope.ts';
import { today as todayOf } from './ai-scan.ts';
import type { Who } from './ai-scan.ts';
import { healthFor, resolveNames, runReport, strategyFor } from './ai-reports-data.ts';
import type { Filters } from './ai-reports-data.ts';
import { runWeeklyInsights } from './ai-jobs.ts';
import { investigation } from './ai-investigation.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** What one run of the report assistant returns (also what a draft is made from). */
interface Answer {
  state: 'ANSWERED' | 'NEEDS_CLARIFICATION' | 'UNSUPPORTED';
  plan: ReportPlan | null;
  followUp: boolean;
  message: string | null;
  options: { id: string; label: string }[];
  ask: { kind: string; text: string; candidates: { id: string; label: string; hint?: string }[] }[];
  resolved: { kind: string; id: string; label: string }[];
  filters: Filters;
  memory: ReturnType<typeof memoryOf>;
  summary: Draft | null;
  table: { groupBy: string; rows: { label: string; value: number; sharePct: number | null }[]; truncated: boolean } | null;
  customerNames: boolean;
}

@Controller()
export class AiReportsController extends CrmBase {
  private readonly cfg: Cfg | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ASSISTANT_CONFIG) cfg: Cfg | null) {
    super(pool);
    this.cfg = cfg;
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private who(req: AuthedRequest): Who {
    const uid = req.subject!.directoryUserId ?? req.subject!.userId;
    return { perms: req.subject!.permissions ?? [], scope: this.scope(req), roles: req.subject!.roles, ...(uid ? { userId: uid } : {}) };
  }
  private need(req: AuthedRequest, perm: string, what: string): void {
    if (!this.has(req, perm)) throw new DomainError('FORBIDDEN', `you may not ${what}`);
  }
  private async branchOf(tx: Tx, req: AuthedRequest, asked: string | undefined): Promise<string> {
    if (asked !== undefined) {
      if (!UUID.test(asked)) throw bad('branch', 'must be an id');
      if (this.scope(req).length > 0 && !this.scope(req).includes(asked)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
      return asked;
    }
    if (this.scope(req).length > 0) return this.scope(req)[0]!;
    const r = await tx.query<{ id: string }>(`SELECT id FROM org.branch ORDER BY seq, id LIMIT 1`);
    if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'this franchise has no branch');
    return r.rows[0].id;
  }

  // ---- UC-250 / UC-380: plan, resolve names, run the report under the caller's access, summarise ------------------------------------------------------------
  /**
   * The one place a question becomes a result. The report is run ONLY when the caller holds its permission and every name in the question was resolved; otherwise nothing is run and the answer
   * says why. `previous` (the memory of an earlier answer) makes a short follow-up such as "and last month" or "by village" change that earlier report.
   */
  private async answer(tx: Tx, req: AuthedRequest, b: Record<string, unknown>, tool: string): Promise<Answer> {
    await assertAiAllowed(tx, tool);
    const day = await todayOf(tx);
    const none = (state: Answer['state'], message: string, extra: Partial<Answer> = {}): Answer => ({
      state,
      plan: null,
      followUp: false,
      message,
      options: [],
      ask: [],
      resolved: [],
      filters: {},
      memory: null,
      summary: null,
      table: null,
      customerNames: false,
      ...extra,
    });
    let plan: ReportPlan;
    let followUp = false;
    let inherited: Filters = {};
    let names: ReturnType<typeof extractNames> = [];
    if (typeof b.filterSetId === 'string') {
      const set = await getFilterSet(tx, b.filterSetId);
      const p = planFromFilterSet(set.filters, day);
      if (!p) return none('UNSUPPORTED', 'That saved filter set is for a report that no longer exists.');
      plan = p;
      inherited = {
        ...(set.filters.branchId ? { branchId: set.filters.branchId } : {}),
        ...(set.filters.productId ? { productId: set.filters.productId } : {}),
        ...(set.filters.customerId ? { customerId: set.filters.customerId } : {}),
      };
    } else {
      if (typeof b.question !== 'string') throw bad('question', 'is required (text), or give filterSetId');
      const prev = readMemory(b.previous);
      const r = planWithMemory(b.question, day, prev);
      plan = r.plan;
      followUp = r.followUp;
      if (r.followUp && prev) inherited = prev.filters;
      if (plan.state === 'MATCHED') names = extractNames(b.question);
    }
    if (plan.state !== 'MATCHED' || plan.report === null)
      return none(plan.state === 'NEEDS_CLARIFICATION' ? 'NEEDS_CLARIFICATION' : 'UNSUPPORTED', plan.message ?? 'I could not read that question.', {
        options: plan.options,
      });
    // a report the person may not open: not planned out, not run, not summarised
    if (plan.permission === null || !this.has(req, plan.permission)) return none('UNSUPPORTED', 'Your role cannot open that report.');
    const rep = REPORTS.find((r) => r.id === plan.report)!;
    const allowed = rep.filters ?? [];
    const w = this.who(req);
    const nm = await resolveNames(tx, w, scopeOf(req.subject!), allowed, names);
    // ids sent by the client (a choice made from an ambiguous answer) only narrow a report the person can already open
    const explicit: Filters = {};
    const given = obj(b.filters);
    for (const k of ['branchId', 'productId', 'customerId'] as const)
      if (typeof given[k] === 'string' && UUID.test(given[k] as string)) explicit[k] = given[k] as string;
    const keep = (f: Filters): Filters => ({
      ...(allowed.includes('branch') && f.branchId ? { branchId: f.branchId } : {}),
      ...(allowed.includes('product') && f.productId ? { productId: f.productId } : {}),
      ...(allowed.includes('customer') && f.customerId ? { customerId: f.customerId } : {}),
    });
    if (nm.notes.length > 0) return none('NEEDS_CLARIFICATION', `${nm.notes.join(' ')} Nothing was run.`, { plan });
    // a name the person has already chosen an id for is not asked again
    const chosen = new Set((Object.keys(explicit) as (keyof Filters)[]).map((k) => k.replace('Id', '')));
    const ask = nm.ask.filter((x) => !chosen.has(x.kind));
    if (ask.length > 0)
      return none('NEEDS_CLARIFICATION', `More than one ${ask[0]!.kind} matches "${ask[0]!.text}". Which one do you mean?`, {
        plan,
        ask,
        resolved: nm.resolved,
      });
    const filters = keep({ ...inherited, ...nm.filters, ...explicit });
    if (filters.productId && filters.customerId)
      return none('NEEDS_CLARIFICATION', 'Ask for one product or one customer at a time. Nothing was run.', { plan });
    const facts = await runReport(tx, w, plan, filters);
    const summary = draftReport(facts);
    const customerNames = plan.params.groupBy === 'customer' || filters.customerId !== undefined;
    return {
      state: 'ANSWERED',
      plan,
      followUp,
      message: null,
      options: [],
      ask: [],
      resolved: nm.resolved,
      filters,
      memory: memoryOf(plan, filters),
      summary,
      table: facts.rows.length ? { groupBy: facts.groupBy, rows: facts.rows.slice(0, 20).map((r) => ({ ...r })), truncated: facts.truncated } : null,
      customerNames,
    };
  }

  /** Runs the planned report under the caller's own access and returns the numbers and a short written summary made from them. Nothing is stored. */
  @Post('ai/reports/run')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  run(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    return this.read(req, async (tx) => {
      const a = await this.answer(tx, req, b, 'ai.report_run');
      await logInvocation(tx, {
        tool: 'ai.report_run',
        outcome: a.state === 'UNSUPPORTED' && a.message === 'Your role cannot open that report.' ? 'DENIED' : 'OK',
        input: { chars: typeof b.question === 'string' ? b.question.length : 0, followUp: a.followUp },
        output: { state: a.state, report: a.plan?.report ?? null, figures: a.summary?.figures ?? null },
        summary: `${a.state} ${a.plan?.report ?? ''}`,
      });
      const { customerNames: _c, ...out } = a;
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-379 drafts: saved with the figures, edited as new versions, optionally worded by the model ----------------------------------------------------
  /** Runs the report and SAVES the written summary as the person's draft (version 1, by templates). A report the role may not open gives no draft. */
  @Post('ai/reports/drafts')
  @RequirePermission('ai.assistant.use')
  makeDraft(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    res.status(200);
    return this.write(
      req,
      res,
      'ai.report_draft.create',
      async (tx) => {
        const a = await this.answer(tx, req, b, 'ai.report_draft');
        if (a.state !== 'ANSWERED' || !a.summary || !a.plan) {
          await logInvocation(tx, {
            tool: 'ai.report_draft',
            outcome: 'DENIED',
            input: { chars: typeof b.question === 'string' ? b.question.length : 0 },
            output: { state: a.state },
            summary: 'no draft: ' + a.state,
          });
          const { customerNames: _c, ...out } = a;
          return { ...out, saved: null, modelVersion: MODEL_VERSION };
        }
        const saved = await createDraft(tx, {
          report: a.plan.report!,
          title: `${a.summary.title}, ${a.plan.params.from ?? ''}${a.plan.params.to ? ' to ' + a.plan.params.to : ''}`.replace(/,\s*$/, ''),
          params: { ...a.plan.params, filters: a.filters, customerNames: a.customerNames },
          paragraphs: a.summary.paragraphs,
          figures: a.summary.figures,
          source: 'TEMPLATE',
        });
        await logInvocation(tx, {
          tool: 'ai.report_draft',
          outcome: 'OK',
          input: { chars: typeof b.question === 'string' ? b.question.length : 0 },
          output: a.summary.figures,
          summary: 'draft of ' + a.plan.report,
        });
        const { customerNames: _c, ...out } = a;
        return { ...out, saved, modelVersion: MODEL_VERSION };
      },
      b,
    );
  }
  private mayOpen(req: AuthedRequest, report: string): void {
    const rep = REPORTS.find((r) => r.id === report);
    if (!rep || !this.has(req, rep.permission)) throw new DomainError('FORBIDDEN', 'your role cannot open the report this draft is about');
  }
  @Get('ai/reports/drafts')
  @RequirePermission('ai.assistant.use')
  drafts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ limit?: string }>(q, ['limit']);
    return this.read(req, async (tx) => ({ items: (await listDrafts(tx, f.limit ? Number(f.limit) : 50)).filter((d) => this.canOpen(req, d.report)) }));
  }
  private canOpen(req: AuthedRequest, report: string): boolean {
    const rep = REPORTS.find((r) => r.id === report);
    return !!rep && this.has(req, rep.permission);
  }
  @Get('ai/reports/drafts/:id')
  @RequirePermission('ai.assistant.use')
  draft(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      const d = await getDraft(tx, id);
      this.mayOpen(req, d.report);
      return {
        ...d,
        versions: (await draftVersions(tx, id)).map((v) => ({
          version: v.version,
          source: v.source,
          modelVersion: v.modelVersion,
          editedBy: v.editedBy,
          note: v.note,
          createdAt: v.createdAt,
        })),
      };
    });
  }
  /** The person's own wording as a new version. Numbers that are not in the report are listed back, not refused. */
  @Post('ai/reports/drafts/:id/edit')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  editDraftRoute(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(
      req,
      res,
      'ai.report_draft.edit',
      async (tx) => {
        const cur = await getDraft(tx, id);
        this.mayOpen(req, cur.report);
        const r = await editDraft(tx, id, b);
        return { ...r, note: r.unknownNumbers.length ? 'Some numbers in your text are not in the report figures; check them before sharing.' : null };
      },
      { id, b },
    );
  }
  /**
   * OPTIONAL wording by the configured model. The model gets only the draft's own sentences and may only rephrase; every number in its text must already be in the report, otherwise the model
   * text is REFUSED and the draft stays as it is. Without a configured model the template draft stands. Reports grouped by or filtered to a customer are never sent to the model (names are personal data).
   */
  @Post('ai/reports/drafts/:id/polish')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  async polish(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    const loaded = await this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.report_polish');
      const d = await getDraft(tx, id);
      this.mayOpen(req, d.report);
      return { d, first: await templateParagraphs(tx, id) };
    });
    const { d, first } = loaded;
    const stand = (state: string, message: string, extra: Record<string, unknown> = {}) => ({
      state,
      message,
      draft: d,
      ...extra,
      modelVersion: this.cfg ? modelVersionOf(this.cfg) : null,
    });
    if (!this.cfg) return stand('NOT_CONFIGURED', 'No assistant model is configured, so the template wording stands.');
    if (d.params.customerNames === true) return stand('NOT_OFFERED', 'Reports about customers are not sent to the model; the template wording stands.');
    const { system, prompt } = polishPrompt(d.current.paragraphs);
    const started = Date.now();
    let text: string;
    try {
      text = await askModelText(this.cfg, system, prompt);
    } catch {
      await this.read(req, (tx) =>
        logInvocation(tx, {
          tool: 'ai.report_polish',
          outcome: 'ERROR',
          input: { id, chars: prompt.length },
          summary: 'the model could not be reached',
          modelVersion: modelVersionOf(this.cfg),
          durationMs: Date.now() - started,
        }),
      );
      return stand('MODEL_FAILED', 'The model could not be reached; the template wording stands.');
    }
    const paragraphs = paragraphsOf(text);
    const check = checkFigures(paragraphs.join('\n'), [...first, ...d.current.paragraphs, JSON.stringify(d.current.figures)]);
    const shapeOk = paragraphs.length >= 1 && paragraphs.length <= 12 && paragraphs.every((p) => p.length <= 1500);
    if (!check.ok || !shapeOk) {
      await this.read(req, (tx) =>
        logInvocation(tx, {
          tool: 'ai.report_polish',
          outcome: 'DENIED',
          input: { id, chars: prompt.length },
          output: { unknown: check.unknown },
          summary: check.ok ? 'refused: text too long or empty' : `refused: ${check.unknown.length} number(s) not in the report`,
          modelVersion: modelVersionOf(this.cfg),
          durationMs: Date.now() - started,
        }),
      );
      return stand(
        'REFUSED',
        check.ok
          ? 'The model text was refused (empty or too long); the template wording stands.'
          : 'The model text used numbers that are not in the report, so it was refused; the template wording stands.',
        { unknownNumbers: check.unknown },
      );
    }
    const model = modelVersionOf(this.cfg);
    const saved = await this.write(
      req,
      res,
      'ai.report_draft.polish',
      async (tx) => {
        const next = await addModelVersion(tx, id, { paragraphs, baseVersion: d.currentVersion, modelVersion: model });
        await logInvocation(tx, {
          tool: 'ai.report_polish',
          outcome: 'OK',
          input: { id, chars: prompt.length },
          output: { paragraphs: paragraphs.length },
          summary: 'worded by the model; figures checked',
          modelVersion: model,
          durationMs: Date.now() - started,
        });
        return next;
      },
      { id, v: d.currentVersion },
    );
    return { state: 'POLISHED', message: 'Every number in the new wording is in the report.', draft: saved, modelVersion: model };
  }

  // ---- UC-380 saved filter sets ---------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/reports/filter-sets')
  @RequirePermission('ai.assistant.use')
  filterSets(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listFilterSets(tx) }));
  }
  /** Saves the filters of an answer (send its `memory`) under a name, or an explicit `filters` object. Ids and a period only: no question text, no names. */
  @Post('ai/reports/filter-sets')
  @RequirePermission('ai.assistant.use')
  saveFilter(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    res.status(201);
    return this.write(
      req,
      res,
      'ai.report_filter_set.save',
      async (tx) => {
        let filters: unknown = b.filters;
        if (filters === undefined) {
          const m = readMemory(b.memory);
          if (!m) throw bad('memory', 'is required (the memory of an answer), or give filters');
          filters = filterSetFromMemory(m, await todayOf(tx));
        }
        return saveFilterSet(tx, { name: b.name, filters });
      },
      b,
    );
  }
  @Delete('ai/reports/filter-sets/:id')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  removeFilter(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.report_filter_set.delete', async (tx) => (await deleteFilterSet(tx, id), { ok: true }), { id });
  }

  // ---- UC-249 typed read tools for the chat assistant ---------------------------------------------------------------------------------------------------------
  /** Invoice lookup by number, customer name and/or dates. Customer names need customer.view; the branch scope applies. At most 20 rows. */
  @Get('ai/invoices/search')
  @RequirePermission('ai.assistant.use')
  invoiceSearch(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'sales.view', 'see invoices');
    const f = singleValued<{ number?: string; customer?: string; from?: string; to?: string; limit?: string }>(q, [
      'number',
      'customer',
      'from',
      'to',
      'limit',
    ]);
    if (!f.number && !f.customer && !f.from && !f.to) throw bad('number', 'give an invoice number, a customer name or a date range');
    for (const k of ['from', 'to'] as const) if (f[k] !== undefined && !ISO.test(f[k]!)) throw bad(k, 'must be a date like 2026-04-01');
    if (f.customer !== undefined) this.need(req, 'customer.view', 'search invoices by customer name');
    if ((f.number ?? f.customer ?? '').length > 60) throw bad('number', 'too long');
    const limit = Math.min(Math.max(Number(f.limit ?? 20) || 20, 1), 20);
    const named = this.has(req, 'customer.view');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.invoice_search');
      const rows = await listInvoices(tx, {
        ...(f.number ? { q: f.number } : f.customer ? { q: f.customer } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        scope: this.scope(req),
        limit: f.number && f.customer ? 100 : limit,
      });
      const picked =
        f.number && f.customer ? rows.filter((r) => (r.customerName ?? '').toLowerCase().includes(f.customer!.toLowerCase())).slice(0, limit) : rows;
      const items = picked.map((r) => ({
        id: r.id,
        number: r.number,
        status: r.status,
        date: r.invoiceDate,
        branchId: r.branchId,
        customer: named ? (r.customerName ?? 'Walk-in') : r.customerName ? 'Customer (name hidden)' : 'Walk-in',
        total: r.total,
        creditAmount: r.creditAmount,
        tender: r.tenderMode,
      }));
      await logInvocation(tx, {
        tool: 'ai.invoice_search',
        outcome: 'OK',
        input: { number: !!f.number, customer: !!f.customer, from: f.from ?? null, to: f.to ?? null },
        output: { n: items.length },
        summary: `${items.length} invoices`,
      });
      return { items, count: items.length, modelVersion: MODEL_VERSION };
    });
  }

  /** Why a product's stock moved: what came in, what went out and why, from the stock ledger (newest 200 movements in the window), with fixed sentences. No guess about causes. */
  @Get('ai/stock/investigate')
  @RequirePermission('ai.assistant.use')
  investigate(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'inventory.view', 'see stock');
    const f = singleValued<{ product?: string; branch?: string; days?: string }>(q, ['product', 'branch', 'days']);
    if (!f.product || !UUID.test(f.product)) throw bad('product', 'is required (an id)');
    if (f.branch !== undefined && !UUID.test(f.branch)) throw bad('branch', 'must be an id');
    if (f.branch && this.scope(req).length > 0 && !this.scope(req).includes(f.branch)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
    const days = f.days === undefined ? 30 : Number(f.days);
    if (!Number.isInteger(days) || days < 1 || days > 180) throw bad('days', 'must be a whole number from 1 to 180');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.stock_investigate');
      const day = await todayOf(tx);
      const from = new Date(Date.parse(`${day}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
      const l = await ledger(
        tx,
        { canSeeValue: this.has(req, 'inventory.value.view'), scope: this.scope(req) },
        { skuId: f.product, ...(f.branch ? { branchId: f.branch } : {}), from, limit: 200 },
      );
      const out = investigation(l.items, l.total, l.currentBalance, days, from, day);
      await logInvocation(tx, {
        tool: 'ai.stock_investigate',
        outcome: 'OK',
        input: f,
        output: { movements: out.movements, complete: out.complete },
        summary: `${out.movements} movements`,
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-268 strategy and roadmap drafts (owner approves), health score, weekly run ----------------------------------------------------------------------
  private strategyAccess(req: AuthedRequest): void {
    this.need(req, 'reports.financial', 'see strategy drafts (they contain sales, margin and collection figures)');
  }
  /** Writes (or refreshes, while still a draft) the monthly strategy or quarterly roadmap of a branch by the documented rules. It is a DRAFT: nothing is set until the owner approves it. */
  @Post('ai/strategy/generate')
  @RequirePermission('ai.assistant.use')
  generate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.strategyAccess(req);
    const b = obj(body);
    if (b.kind !== 'MONTHLY' && b.kind !== 'QUARTERLY') throw bad('kind', 'must be MONTHLY or QUARTERLY');
    const kind = b.kind;
    res.status(200);
    return this.write(
      req,
      res,
      'ai.strategy.generate',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.strategy');
        const branchId = await this.branchOf(tx, req, typeof b.branch === 'string' ? b.branch : undefined);
        const s = await strategyFor(tx, this.who(req), branchId, kind);
        if (s.state !== 'OK') {
          await logInvocation(tx, { tool: 'ai.strategy', outcome: 'OK', input: { kind, branchId }, output: { state: s.state }, summary: 'insufficient data' });
          return { state: s.state, reason: s.reason, strategy: null, modelVersion: MODEL_VERSION };
        }
        const { strategy, kept } = await saveStrategy(tx, branchId, s);
        await logInvocation(tx, {
          tool: 'ai.strategy',
          outcome: 'OK',
          input: { kind, branchId },
          output: { id: strategy.id, status: strategy.status, kept },
          summary: `${kind} ${strategy.periodLabel} ${strategy.status}`,
        });
        return {
          state: 'OK',
          reason: null,
          kept,
          note: kept ? `This period's strategy is already ${strategy.status.toLowerCase()}; it was not rewritten.` : null,
          strategy,
          modelVersion: MODEL_VERSION,
        };
      },
      b,
    );
  }
  /** The rules and thresholds the strategy drafts are built with (the method the owner approves or changes), so nobody has to guess how a number came about. */
  @Get('ai/strategy-method')
  @RequirePermission('ai.assistant.use')
  strategyMethod() {
    return {
      ...STRATEGY_METHOD,
      rules: [
        'Growth: sales of the last full month (quarter) against the one before; at or above the growth threshold = good, at or below minus the threshold = act, between = watch.',
        'Margin: margin percentage of the last period against the one before; a drop of the margin-drop points or more = act.',
        'Stock: products at or below their reorder level, the share of stock value not sold for 90 days and the share expired or expiring within 30 days.',
        'Collections: collection efficiency of the last 30 days against the act and good levels.',
        'Sales target: last period sales plus half of the growth (at most the growth cap); no growth planned when sales fell or stood still.',
        'Margin floor: the better of the last two margins. Collection target: the good level, or the last efficiency if higher.',
        'Every target shows its formula; a part that cannot be read is listed and its rule skipped. The output is always a DRAFT for the owner to edit and approve.',
      ],
      approval: 'POST /ai/strategy/:id/decide with the payloadHash of the content reviewed; any edit changes the hash.',
    };
  }
  @Get('ai/strategy')
  @RequirePermission('ai.assistant.use')
  strategies(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.strategyAccess(req);
    const f = singleValued<{ kind?: string; status?: string; limit?: string }>(q, ['kind', 'status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listStrategies(tx, { kind: f.kind, status: f.status, limit: f.limit ? Number(f.limit) : undefined }, this.scope(req)),
    }));
  }
  @Get('ai/strategy/:id')
  @RequirePermission('ai.assistant.use')
  strategy(@Req() req: AuthedRequest, @Param('id') id: string) {
    this.strategyAccess(req);
    return this.read(req, (tx) => getStrategy(tx, id, this.scope(req)));
  }
  /** The owner's edits to a draft: a note and findings dropped from the plan. */
  @Post('ai/strategy/:id/edit')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  strategyEdit(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.strategyAccess(req);
    const b = obj(body);
    return this.write(req, res, 'ai.strategy.edit', (tx) => editStrategy(tx, id, b, this.scope(req)), { id, b });
  }
  /** Approve or reject exactly what was reviewed: `payloadHash` must match the draft as it stands. */
  @Post('ai/strategy/:id/decide')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  strategyDecide(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    this.strategyAccess(req);
    const b = obj(body);
    return this.write(req, res, 'ai.strategy.decide', (tx) => decideStrategy(tx, id, b, this.scope(req)), { id, b });
  }

  /** The shop operations health score: a 0-100 sum of named components, each with its explanation; a component that could not be measured is said and left out of the score. */
  @Get('ai/health-score')
  @RequirePermission('ai.assistant.use')
  healthRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string }>(q, ['branch']);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.health_score');
      const branchId = await this.branchOf(tx, req, f.branch);
      const { health, asOf } = await healthFor(tx, this.who(req), branchId);
      await logInvocation(tx, {
        tool: 'ai.health_score',
        outcome: 'OK',
        input: { branchId },
        output: { score: health.score, complete: health.complete },
        summary: `score ${health.score ?? 'n/a'}`,
      });
      return { branchId, asOf, ...health, modelVersion: MODEL_VERSION };
    });
  }

  /** Runs the weekly insight job for this franchise now (the scheduler runs it once a week by itself). */
  @Post('ai/insights/weekly/run')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  weeklyRun(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.insights.weekly.run', (tx) => runWeeklyInsights(tx, { force: true }), {});
  }
}
