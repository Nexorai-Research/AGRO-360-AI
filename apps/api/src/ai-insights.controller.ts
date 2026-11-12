// M15 AI API, part 2: the daily exception digest (UC-371), weekly insights (UC-268), cash-flow risk (UC-377), seasonal anomaly (UC-375), cross-branch comparison (UC-386), report drafting (UC-379),
// the risk register and investigation cases (UC-385, UC-389) and the approval policy (UC-383). Thin adapter over #ai: the tenant comes ONLY from the token, every section of a scan is read through
// the owning module's public port under the caller's own permissions, and a section the caller may not see is listed as "not scanned" instead of being left out silently.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { branchStockDemand, weeklyDemandByProduct } from '#inventory';
import { purchaseAnalysis, salesAnalysis } from '#reporting';
import type { ReportAccess } from '#reporting';
import {
  MODEL_VERSION,
  addRiskNote,
  assertAiAllowed,
  activeSnoozeKeys,
  inbox,
  listJobRuns,
  listSnoozes,
  markAllRead,
  markRead,
  mergeDigests,
  snoozeItem,
  unsnoozeItem,
  crossBranch,
  draftReport,
  getRisk,
  getSetting,
  listPolicies,
  listRisks,
  logInvocation,
  planReport,
  raiseRisks,
  reopenRisk,
  riskSummary,
  savePolicy,
  seasonalAnomaly,
  setRiskStatus,
  weeklyInsights,
} from '#ai';
import type { Digest, ReportFacts } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import { cashRiskFor, scanBranch } from './ai-scan.ts';
import type { Who } from './ai-scan.ts';
import { runAiPass } from './ai-jobs.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const UUID = /^[0-9a-f-]{36}$/i;

@Controller()
export class AiInsightsController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  /** Who is looking: their branches and their permissions, so a finding is shown only to a person who may see what it is made of. */
  private viewer(req: AuthedRequest): { scope: readonly string[]; perms: readonly string[] } {
    return { scope: req.subject!.branchScope, perms: req.subject!.permissions ?? [] };
  }
  private stockAccess(req: AuthedRequest) {
    return { canSeeValue: this.has(req, 'inventory.value.view'), scope: this.scope(req) };
  }
  private reportAccess(req: AuthedRequest): ReportAccess {
    const uid = req.subject!.directoryUserId ?? req.subject!.userId;
    return { scope: this.scope(req), perms: req.subject!.permissions ?? [], roles: req.subject!.roles, ...(uid ? { userId: uid } : {}) };
  }
  /** The branch a scan is about: the one asked for, else the first branch the person may work in. */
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

  private who(req: AuthedRequest): Who {
    const uid = req.subject!.directoryUserId ?? req.subject!.userId;
    return { perms: req.subject!.permissions ?? [], scope: this.scope(req), roles: req.subject!.roles, ...(uid ? { userId: uid } : {}) };
  }
  /** Reads every part of the franchise the caller may see and builds the digest. A part the caller may not see is named in notScanned. */
  private scan(tx: Tx, req: AuthedRequest, branchId: string, hidden?: ReadonlySet<string>) {
    return scanBranch(tx, this.who(req), branchId, hidden ? { hidden } : {});
  }
  private cashRisk(tx: Tx, req: AuthedRequest, buffer: number | null) {
    return cashRiskFor(tx, this.who(req), buffer);
  }

  // ---- UC-371 daily exception digest ---------------------------------------------------------------------------------------------------------------------------
  /** The digest of one branch, or of every branch the person works in with ?branch=all. Snoozed items are hidden and counted. */
  @Get('ai/digest')
  @RequirePermission('ai.assistant.use')
  digest(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string }>(q, ['branch']);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.digest');
      const hidden = await activeSnoozeKeys(tx);
      if (f.branch === 'all') {
        const ids =
          this.scope(req).length > 0
            ? [...this.scope(req)]
            : (await tx.query<{ id: string }>(`SELECT id FROM org.branch ORDER BY seq, id`)).rows.map((x) => x.id);
        const parts = [];
        let day = '';
        for (const id of ids) {
          const s = await this.scan(tx, req, id, hidden);
          day = s.today;
          parts.push(s.digest);
        }
        const merged = mergeDigests(parts, { hidden });
        await logInvocation(tx, {
          tool: 'ai.digest',
          outcome: 'OK',
          input: { branches: ids.length },
          output: merged.counts,
          summary: `${merged.total} exceptions in ${ids.length} branches`,
        });
        return { date: day, branchId: null, branches: ids.length, ...merged, modelVersion: MODEL_VERSION };
      }
      const branchId = await this.branchOf(tx, req, f.branch);
      const s = await this.scan(tx, req, branchId, hidden);
      await logInvocation(tx, { tool: 'ai.digest', outcome: 'OK', input: { branchId }, output: s.digest.counts, summary: s.digest.total + ' exceptions' });
      return { date: s.today, branchId, ...s.digest, scanned: s.scanned, modelVersion: MODEL_VERSION };
    });
  }
  @Post('ai/digest/snooze')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  snooze(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.digest.snooze', (tx) => snoozeItem(tx, obj(body)), obj(body));
  }
  @Post('ai/digest/unsnooze')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  unsnooze(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.digest.unsnooze', async (tx) => (await unsnoozeItem(tx, obj(body).dedupeKey), { ok: true }), obj(body));
  }
  @Get('ai/digest/snoozes')
  @RequirePermission('ai.assistant.use')
  snoozes(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listSnoozes(tx) }));
  }

  // ---- UC-371 inbox and scheduled runs ---------------------------------------------------------------------------------------------------------------------
  /** What the scheduled runs found, for the people who may see it: their branches, their permissions. Unread first. */
  @Get('ai/inbox')
  @RequirePermission('ai.assistant.use')
  inboxRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ unread?: string; limit?: string }>(q, ['unread', 'limit']);
    return this.read(req, (tx) => inbox(tx, this.viewer(req), { unreadOnly: f.unread === 'true', limit: f.limit ? Number(f.limit) : 50 }));
  }
  @Post('ai/inbox/read-all')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  readAll(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.inbox.read-all', async (tx) => ({ marked: await markAllRead(tx, this.viewer(req)) }), {});
  }
  @Post('ai/inbox/:id/read')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  readOne(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.inbox.read', async (tx) => (await markRead(tx, this.viewer(req), id), { ok: true }), { id });
  }
  /** Runs the scheduled pass now, for this franchise, ignoring the once-a-day claim (the owner asked for it). */
  @Post('ai/jobs/run')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  runJobs(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.jobs.run', (tx) => runAiPass(tx, { force: true }), {});
  }
  @Get('ai/jobs')
  @RequirePermission('ai.governance.manage')
  jobs(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listJobRuns(tx, 100) }));
  }

  // ---- UC-268 weekly insights ---------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/insights/weekly')
  @RequirePermission('ai.assistant.use')
  weekly(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branch?: string }>(q, ['branch']);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.weekly_insights');
      const branchId = await this.branchOf(tx, req, f.branch);
      const s = await this.scan(tx, req, branchId);
      const day = (n: number): string => new Date(Date.parse(`${s.today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      let thisWeek: number | null = null;
      let lastWeek: number | null = null;
      if (this.has(req, 'reports.sales')) {
        const a = this.reportAccess(req);
        thisWeek = Number((await salesAnalysis(tx, a, { from: day(-6), to: day(0), branchId, groupBy: 'branch', limit: 1 })).totals.netSales);
        lastWeek = Number((await salesAnalysis(tx, a, { from: day(-13), to: day(-7), branchId, groupBy: 'branch', limit: 1 })).totals.netSales);
      } else s.digest.notScanned.push('sales (needs reports.sales)');
      const out = weeklyInsights({
        weekEnd: s.today,
        salesThisWeek: thisWeek,
        salesLastWeek: lastWeek,
        movers: s.movers,
        digest: s.digest,
        overdueTotal: s.overdueTotal,
        cash: s.cash,
      });
      await logInvocation(tx, { tool: 'ai.weekly_insights', outcome: 'OK', input: { branchId }, output: out.counts, summary: out.headline.slice(0, 120) });
      return { branchId, ...out, notScanned: s.digest.notScanned, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-377 cash-flow risk ----------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/cashflow')
  @RequirePermission('ai.assistant.use')
  cashflow(@Req() req: AuthedRequest) {
    if (!this.has(req, 'reports.financial') || !this.has(req, 'reports.receivables'))
      throw new DomainError('FORBIDDEN', 'cash-flow data needs financial and receivables report access');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.cashflow');
      const settings = await getSetting(tx);
      const out = await this.cashRisk(tx, req, settings.minCashBuffer);
      await logInvocation(tx, {
        tool: 'ai.cashflow',
        outcome: 'OK',
        input: {},
        output: { state: out.state, severity: out.severity },
        summary: out.state + ' ' + (out.severity ?? ''),
      });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-375 seasonal anomaly --------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/anomalies/seasonal')
  @RequirePermission('ai.assistant.use')
  seasonalRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    if (!this.has(req, 'inventory.view')) throw new DomainError('FORBIDDEN', 'you may not see stock');
    const f = singleValued<{ product?: string; branch?: string }>(q, ['product', 'branch']);
    if (!f.product || !UUID.test(f.product)) throw bad('product', 'is required (an id)');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.seasonal_anomaly');
      const branchId = await this.branchOf(tx, req, f.branch);
      const prod = (await weeklyDemandByProduct(tx, this.stockAccess(req), { branchId, periods: 60, limit: 200 })).items.find((p) => p.skuId === f.product);
      const out = prod
        ? seasonalAnomaly(prod.history)
        : {
            state: 'INSUFFICIENT_DATA' as const,
            reason: 'this product has not sold at this branch in the last 8 weeks',
            anomaly: false,
            ratio: null,
            direction: null,
            current: null,
            lastYear: null,
            detail: 'no recent sales',
          };
      await logInvocation(tx, { tool: 'ai.seasonal_anomaly', outcome: 'OK', input: f, output: out, summary: out.state + (out.anomaly ? ' anomaly' : '') });
      return { ...out, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-386 cross-branch ------------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/branches/compare')
  @RequirePermission('ai.assistant.use')
  branches(@Req() req: AuthedRequest, @Query() q: unknown) {
    if (!this.has(req, 'inventory.view')) throw new DomainError('FORBIDDEN', 'you may not see stock');
    const f = singleValued<{ product?: string }>(q, ['product']);
    if (!f.product || !UUID.test(f.product)) throw bad('product', 'is required (an id)');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.cross_branch');
      const d = await branchStockDemand(tx, this.stockAccess(req), f.product!);
      const out = crossBranch(d.branches);
      await logInvocation(tx, {
        tool: 'ai.cross_branch',
        outcome: 'OK',
        input: f,
        output: { state: out.state, transfers: out.transfers.length },
        summary: out.transfers.length + ' transfers suggested',
      });
      return { ...out, asOf: d.asOf, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-379 report drafting ---------------------------------------------------------------------------------------------------------------------------------
  @Post('ai/reports/draft')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  draft(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    if (typeof b.question !== 'string') throw bad('question', 'is required (text)');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.report_draft');
      const today = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d;
      const plan = planReport(b.question as string, today);
      if (plan.state !== 'MATCHED' || plan.permission === null || !this.has(req, plan.permission)) {
        await logInvocation(tx, {
          tool: 'ai.report_draft',
          outcome: 'DENIED',
          input: { chars: (b.question as string).length },
          output: { state: plan.state },
          summary: 'no draft: ' + plan.state,
        });
        return {
          state: plan.state === 'MATCHED' ? 'UNSUPPORTED' : plan.state,
          draft: null,
          plan: null,
          message: plan.state === 'MATCHED' ? 'Your role cannot open that report.' : plan.message,
          options: plan.options,
          modelVersion: MODEL_VERSION,
        };
      }
      const a = this.reportAccess(req);
      const p = plan.params;
      let facts: ReportFacts | null = null;
      if (plan.report === 'sales') {
        const r = await salesAnalysis(tx, a, { from: p.from, to: p.to, groupBy: p.groupBy, limit: p.limit ? Number(p.limit) : 10 });
        facts = {
          title: 'Sales',
          from: r.from,
          to: r.to,
          groupBy: r.groupBy,
          totalLabel: 'net sales',
          total: Number(r.totals.netSales),
          bills: r.totals.bills,
          previousChangePct: r.previous.changePct === null ? null : Number(r.previous.changePct),
          rows: r.rows.map((x) => ({ label: x.label, value: Number(x.netSales), sharePct: x.sharePct === null ? null : Number(x.sharePct) })),
          truncated: r.truncated,
        };
      } else if (plan.report === 'purchases') {
        const r = await purchaseAnalysis(tx, a, { from: p.from, to: p.to, groupBy: p.groupBy, limit: p.limit ? Number(p.limit) : 10 });
        facts = {
          title: 'Purchases',
          from: r.from,
          to: r.to,
          groupBy: r.groupBy,
          totalLabel: 'purchases',
          total: Number(r.totals.value),
          bills: r.totals.bills,
          previousChangePct: null,
          rows: r.rows.map((x) => ({ label: x.label, value: Number(x.value), sharePct: x.sharePct === null ? null : Number(x.sharePct) })),
          truncated: r.truncated,
        };
      }
      if (!facts) {
        await logInvocation(tx, {
          tool: 'ai.report_draft',
          outcome: 'OK',
          input: { chars: (b.question as string).length },
          output: { state: 'PLAN_ONLY' },
          summary: 'plan only: ' + plan.report,
        });
        return {
          state: 'PLAN_ONLY',
          draft: null,
          plan,
          message: 'A written draft is available for sales and purchases; for this report open the path in the plan.',
          options: [],
          modelVersion: MODEL_VERSION,
        };
      }
      const draft = draftReport(facts);
      await logInvocation(tx, {
        tool: 'ai.report_draft',
        outcome: 'OK',
        input: { chars: (b.question as string).length },
        output: draft.figures,
        summary: 'draft of ' + plan.report,
      });
      return { state: 'DRAFTED', draft, plan, message: null, options: [], modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-385 / UC-389 risk register and cases ---------------------------------------------------------------------------------------------------------------
  /** Runs the digest scan and puts its findings into the register (no duplicates of an open finding). */
  @Post('ai/risks/scan')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  riskScan(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const branch = typeof b.branch === 'string' ? b.branch : undefined;
    return this.write(
      req,
      res,
      'ai.risk.scan',
      async (tx) => {
        await assertAiAllowed(tx, 'ai.risk_scan');
        const branchId = await this.branchOf(tx, req, branch);
        const s = await this.scan(tx, req, branchId);
        const full: Digest = s.digest; // the register holds the most severe findings the digest shows (at most 30 per scan)
        const r = await raiseRisks(
          tx,
          full.items.map((x) => ({
            kind: x.kind,
            severity: x.severity,
            subjectRef: x.subjectRef,
            branchId: x.branchId,
            title: x.title,
            detail: { detail: x.detail, link: x.link, ...x.facts },
            dedupeKey: x.dedupeKey,
          })),
        );
        await logInvocation(tx, { tool: 'ai.risk_scan', outcome: 'OK', input: { branchId }, output: r, summary: `${r.created} new, ${r.refreshed} refreshed` });
        return { ...r, found: full.total, notScanned: full.notScanned };
      },
      { branch },
    );
  }
  @Get('ai/risks')
  @RequirePermission('ai.recommendation.view')
  risks(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; kind?: string; severity?: string; limit?: string }>(q, ['status', 'kind', 'severity', 'limit']);
    return this.read(req, async (tx) => ({
      summary: await riskSummary(tx, this.viewer(req)),
      items: await listRisks(tx, { status: f.status, kind: f.kind, severity: f.severity, limit: f.limit ? Number(f.limit) : undefined }, this.viewer(req)),
    }));
  }
  @Get('ai/risks/:id')
  @RequirePermission('ai.recommendation.view')
  risk(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRisk(tx, id, this.viewer(req)));
  }
  @Post('ai/risks/:id/notes')
  @RequirePermission('ai.recommendation.decide')
  riskNote(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.risk.note', (tx) => addRiskNote(tx, id, obj(body).note, this.viewer(req)), { id });
  }
  /** A closed case is reopened by a DIFFERENT person than the one who closed it, with a reason. */
  @Post('ai/risks/:id/reopen')
  @HttpCode(200)
  @RequirePermission('ai.governance.manage')
  riskReopen(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.risk.reopen', (tx) => reopenRisk(tx, id, obj(body), this.viewer(req)), { id });
  }
  @Post('ai/risks/:id/status')
  @HttpCode(200)
  @RequirePermission('ai.recommendation.decide')
  riskStatus(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.risk.status', (tx) => setRiskStatus(tx, id, obj(body), this.viewer(req)), { id });
  }

  // ---- UC-383 approval policy --------------------------------------------------------------------------------------------------------------------------------
  @Get('ai/policies')
  @RequirePermission('ai.governance.manage')
  policies(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listPolicies(tx) }));
  }
  @Put('ai/policies/:action')
  @RequirePermission('ai.governance.manage')
  putPolicy(@Req() req: AuthedRequest, @Param('action') action: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'ai.policy.update', (tx) => savePolicy(tx, action, this.clean(b), v), { v, action });
  }
}
