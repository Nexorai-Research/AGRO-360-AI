// M15 AI API, package C2: customer credit risk with history (UC-258), collection plan with M09 links, best day and channel (UC-259), supplier price checks (UC-376), cash-flow outlook with
// payroll, tax, season and bank (UC-377), and budget / product scenarios that can be saved (UC-378). Thin adapter over #ai: the tenant comes ONLY from the token and every figure is read through the
// owning module's public port under the caller's own permissions. Nothing here writes to M06, M09, M10, M11 or M12: the only rows written are the AI's own (invocation log, saved scenarios).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { demandSeries } from '#inventory';
import { NO_EXTRA_ACCESS, getProduct, priceFor } from '#catalogue';
import { billLineRates, gstInwardData, leadDaysForProduct, onOrderQty, payablesDue, purchaseRateHistory } from '#procurement';
import { bankCheck, cashPosition, collectionsByMonth, customerSignals } from '#reporting';
import type { ReportAccess } from '#reporting';
import { collectionLinks, receiptRhythm } from '#credit';
import { consentState, getPreference } from '#customer';
import { payrollOutlook } from '#hr';
import { gstr3bFor, periodDates } from '#compliance';
import { gstOutwardData } from '#sales';
import {
  MODEL_VERSION,
  addDays,
  assertAiAllowed,
  assessCashFlow,
  assessCashFlowPlus,
  bankCrossCheck,
  bestWeekday,
  checkRate,
  collectionPriority,
  creditHistory,
  creditRisk,
  daysBetween,
  deleteScenario,
  followUpState,
  fundBudget,
  getScenario,
  getSetting,
  gstOutflow,
  listRecommendations,
  listScenarios,
  logInvocation,
  parseBudgetInputs,
  parseChanges,
  payrollOutflow,
  pickChannel,
  runScenario,
  saveScenario,
  seasonIndex,
  supplierView,
} from '#ai';
import type { BudgetCandidate, ConsentState, Outflow, ReorderInput, ReorderPayload } from '#ai';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';
import { toLineRate } from './ai-feeds-jobs.ts';
import { today } from './ai-scan.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const UUID = /^[0-9a-f-]{36}$/i;
const idOf = (v: unknown, k: string): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw bad(k, 'is required (an id)');
  return v;
};
const optNum = (v: unknown, k: string, min: number, max: number): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) throw bad(k, `must be a number from ${min} to ${max}`);
  return n;
};
const CHANNELS = ['WHATSAPP', 'SMS', 'EMAIL'] as const;

@Controller()
export class AiFeedsController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private need(req: AuthedRequest, ...codes: string[]): void {
    for (const c of codes) if (!this.has(req, c)) throw new DomainError('FORBIDDEN', `this needs the permission ${c}`);
  }
  private access(req: AuthedRequest): ReportAccess {
    const uid = req.subject!.directoryUserId ?? req.subject!.userId;
    return { scope: this.scope(req), perms: req.subject!.permissions ?? [], roles: req.subject!.roles, ...(uid ? { userId: uid } : {}) };
  }

  // ---- UC-258 one customer's credit risk and its history ------------------------------------------------------------------------------------------------------
  private async oneCustomer(tx: Tx, req: AuthedRequest, id: string) {
    if (!UUID.test(id)) throw new DomainError('NOT_FOUND', 'customer not found');
    const c = (await customerSignals(tx, this.access(req), { limit: 2000 })).items.find((x) => x.customerId === id);
    // a customer outside the caller's branches looks exactly like one that does not exist
    if (!c) throw new DomainError('NOT_FOUND', 'customer not found');
    return c;
  }
  @Get('ai/customers/:id/credit-risk')
  @RequirePermission('ai.assistant.use')
  creditOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    this.need(req, 'reports.receivables');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.credit_risk');
      const c = await this.oneCustomer(tx, req, id);
      const risk = creditRisk(c);
      const h = await creditHistory(tx, id, 180);
      const last = h.points[h.points.length - 1];
      await logInvocation(tx, {
        tool: 'ai.credit_risk',
        outcome: 'OK',
        input: { one: true },
        output: { state: risk.state, band: risk.band },
        summary: 'credit risk of one customer',
      });
      return {
        ...risk,
        previous: last ? { day: last.day, score: last.score, band: last.band } : null,
        trend: h.trend,
        // The M09 decision hook: M09 does not call the AI (ADR 0018) and its own limit / hold engine does not use this score. The screen shows the score beside the credit decision.
        decisionHook: {
          mode: 'READ_ONLY_BESIDE_THE_DECISION',
          note: 'Shown beside the credit decision in M09 for the person to weigh. M09 does not call the AI and its limit, hold and credit check do not use this score; the decision stays with a person (tier T3).',
          changesLimit: false,
          blocksSale: false,
        },
        modelVersion: MODEL_VERSION,
      };
    });
  }
  @Get('ai/customers/:id/credit-risk/history')
  @RequirePermission('ai.assistant.use')
  creditOneHistory(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    this.need(req, 'reports.receivables');
    const f = singleValued<{ days?: string }>(q, ['days']);
    const days = optNum(f.days, 'days', 1, 1100) ?? 180;
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.credit_risk');
      const c = await this.oneCustomer(tx, req, id);
      const h = await creditHistory(tx, id, days);
      await logInvocation(tx, {
        tool: 'ai.credit_risk',
        outcome: 'OK',
        input: { history: true, days },
        output: { points: h.points.length },
        summary: 'credit score history',
      });
      return { label: c.label, ...h, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-259 collection plan: the ranked list with what M09 already has, the best weekday and the channel ------------------------------------------------------
  @Get('ai/customers/collection-plan')
  @RequirePermission('ai.assistant.use')
  collectionPlan(@Req() req: AuthedRequest) {
    this.need(req, 'reports.receivables');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.collection_plan');
      const sig = await customerSignals(tx, this.access(req));
      const top = collectionPriority(sig.items, 20);
      const ids = top.map((t) => t.customerId);
      const links = await collectionLinks(tx, ids, this.scope(req));
      const rhythm = await receiptRhythm(tx, ids, this.scope(req));
      const canChannel = this.has(req, 'customer.view');
      const items = [];
      for (const t of top) {
        const l = links.get(t.customerId)!;
        const r = rhythm.get(t.customerId)!;
        let channel: ReturnType<typeof pickChannel> | null = null;
        if (canChannel) {
          const pref = await getPreference(tx, t.customerId);
          const states: Record<string, ConsentState> = {};
          for (const ch of CHANNELS) states[ch] = await consentState(tx, t.customerId, 'TRANSACTIONAL', ch);
          channel = pickChannel(pref.preferredChannel, states);
        }
        items.push({
          ...t,
          followUp: followUpState({ task: l.task, promise: l.promise }),
          bestDay: bestWeekday(r.byWeekday),
          channel,
          channelNote: canChannel ? null : 'the preferred channel is customer data and needs customer.view',
        });
      }
      await logInvocation(tx, {
        tool: 'ai.collection_plan',
        outcome: 'OK',
        input: { scope: this.scope(req).length },
        output: { listed: items.length },
        summary: `collection plan ${items.length} customers`,
      });
      return {
        items,
        asOf: sig.asOf,
        note: "A suggestion for the person who chases. Tasks and promises are worked in M09; messages go through M14 with the customer's consent and a person's approval. Nothing was created or sent.",
        modelVersion: MODEL_VERSION,
      };
    });
  }

  // ---- UC-376 supplier price checks ----------------------------------------------------------------------------------------------------------------------------
  /** Pure rule check of a rate before a bill line is posted. The purchase screen calls this; the bill is never blocked and nothing is written. */
  @Post('ai/anomalies/price-check')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  priceCheck(@Req() req: AuthedRequest, @Body() body: unknown) {
    this.need(req, 'purchase.view');
    const b = obj(body);
    const product = idOf(b.product, 'product');
    const supplier = idOf(b.supplier, 'supplier');
    const rate = typeof b.rate === 'number' ? b.rate : typeof b.rate === 'string' && /^\d+(\.\d{1,6})?$/.test(b.rate) ? Number(b.rate) : NaN;
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1_000_000_000) throw bad('rate', 'must be a number above zero');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.price_check');
      const lines = await billLineRates(tx, { skuId: product, invoiceWithinDays: 730, scope: this.scope(req), limit: 500 });
      const check = checkRate(lines.map(toLineRate), supplier, rate);
      await logInvocation(tx, {
        tool: 'ai.price_check',
        outcome: 'OK',
        input: { product, supplier, rate },
        output: { verdict: check.verdict },
        summary: `price check ${check.verdict}`,
      });
      return {
        ...check,
        product,
        supplier,
        rate,
        basis: 'posted supplier bill lines of the last 2 years',
        blocksBill: false,
        writes: 'NONE' as const,
        modelVersion: MODEL_VERSION,
      };
    });
  }
  @Get('ai/anomalies/suppliers')
  @RequirePermission('ai.assistant.use')
  suppliers(@Req() req: AuthedRequest, @Query() q: unknown) {
    this.need(req, 'purchase.view');
    const f = singleValued<{ days?: string; minPct?: string }>(q, ['days', 'minPct']);
    const days = optNum(f.days, 'days', 30, 1100) ?? 365;
    const minPct = optNum(f.minPct, 'minPct', 1, 100);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.price_anomaly');
      const lines = await billLineRates(tx, { invoiceWithinDays: days, scope: this.scope(req), limit: 20000 });
      const view = supplierView(lines.map(toLineRate), minPct);
      await logInvocation(tx, {
        tool: 'ai.price_anomaly',
        outcome: 'OK',
        input: { days },
        output: { state: view.state, suppliers: view.items.length },
        summary: `supplier view ${view.items.length} suppliers`,
      });
      return { ...view, days, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-377 cash-flow outlook --------------------------------------------------------------------------------------------------------------------------------
  /** GST payable estimate of M11: the return for the month before the next 20th (the month so far when the 20th has passed). Null when it cannot be worked out. */
  private async gstFacts(tx: Tx, req: AuthedRequest, day: string) {
    const dom = Number(day.slice(8, 10));
    const [y, m] = day.slice(0, 7).split('-').map(Number) as [number, number];
    const pad = (n: number): string => String(n).padStart(2, '0');
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
    const next = m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
    const period = dom <= 20 ? prev : day.slice(0, 7);
    const dueDate = `${dom <= 20 ? day.slice(0, 7) : next}-20`;
    const r = periodDates(period);
    const g = await gstr3bFor(
      tx,
      await gstOutwardData(tx, { from: r.from, to: r.to, scope: this.scope(req) }),
      await gstInwardData(tx, { from: r.from, to: r.to, scope: this.scope(req) }),
      period,
      null,
    );
    return { period, dueDate, payable: Number(g.payable.total), partial: dom > 20 };
  }
  @Get('ai/cashflow/outlook')
  @RequirePermission('ai.assistant.use')
  cashOutlook(@Req() req: AuthedRequest) {
    this.need(req, 'reports.financial', 'reports.receivables');
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.cashflow_outlook');
      const day = await today(tx);
      const settings = await getSetting(tx);
      const cp = await cashPosition(tx, this.access(req));
      const pay = await payablesDue(tx, { scope: this.scope(req) });
      const base = {
        cashAndBank: cp.cashAndBank,
        receivables: cp.receivables,
        payables: pay,
        collectedShare: cp.collectedShare90,
        buffer: settings.minCashBuffer,
      };
      const season = seasonIndex((await collectionsByMonth(tx, this.scope(req), 24)).months, day);
      const outflows: Outflow[] = [];
      const statements: string[] = [];
      // payroll amounts are salary data: only for people who may see salaries; for anyone else the projection says it is not included and shows no amount
      let payroll: { included: boolean; reason: string | null } = { included: false, reason: 'needs hr.salary.view' };
      if (this.has(req, 'hr.salary.view')) {
        const p = payrollOutflow(await payrollOutlook(tx, this.scope(req)), day);
        if (p.outflow) outflows.push(p.outflow);
        if (p.missing) statements.push(p.missing);
        payroll = { included: p.outflow !== null, reason: p.missing };
      } else statements.push('Expected payroll is not included: you do not have access to salary figures (hr.salary.view).');
      let tax: { included: boolean; reason: string | null } = { included: false, reason: 'needs compliance.gst.view' };
      if (this.has(req, 'compliance.gst.view')) {
        const t = gstOutflow(await this.gstFacts(tx, req, day), day);
        if (t.outflow) outflows.push(t.outflow);
        if (t.missing) statements.push(t.missing);
        tax = { included: t.outflow !== null, reason: t.missing ?? (t.outflow ? null : 'no GST is payable for the period') };
      } else statements.push('Expected GST payment is not included: you do not have access to GST return data (compliance.gst.view).');
      const projection = assessCashFlowPlus(base, season, outflows, statements);
      const bank = bankCrossCheck((await bankCheck(tx, this.scope(req))).accounts, day);
      await logInvocation(tx, {
        tool: 'ai.cashflow_outlook',
        outcome: 'OK',
        input: {},
        output: { state: projection.state, severity: projection.severity, bankFlag: bank.anyFlag },
        summary: `cash outlook ${projection.state} ${projection.severity ?? ''}`,
      });
      return { ...projection, payroll, tax, bank, asOf: day, modelVersion: MODEL_VERSION };
    });
  }

  // ---- UC-378 scenarios ----------------------------------------------------------------------------------------------------------------------------------------
  /** Reorder input of one product at one branch, from M05 and M06 (same facts as the single-product forecast). */
  private async productInput(tx: Tx, req: AuthedRequest, b: Record<string, unknown>) {
    const skuId = idOf(b.product, 'product');
    const branchId = idOf(b.branch, 'branch');
    if (this.scope(req).length > 0 && !this.scope(req).includes(branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
    const day = await today(tx);
    const s = await demandSeries(tx, { canSeeValue: false, scope: this.scope(req) }, { skuId, branchId, periods: 26, periodDays: 7 });
    const first = s.firstMovementDate;
    const marked: (number | null)[] = s.history.map((v, i) => {
      const weekEnd = addDays(day, -(26 - 1 - i) * 7);
      return first === null || weekEnd < first ? null : v;
    });
    const start = marked.findIndex((x) => x !== null);
    const history = start < 0 ? [] : marked.slice(start);
    const lt = optNum(b.leadTimeDays, 'leadTimeDays', 0, 180);
    const observed = lt === undefined ? await leadDaysForProduct(tx, skuId) : null;
    const open = await onOrderQty(tx, skuId, branchId);
    const input: ReorderInput = {
      history,
      periodDays: 7,
      onHand: Number(s.onHand),
      reserved: Number(s.reserved),
      onOrder: Number(open.purchaseOrders) + Number(open.requisitions),
      leadTimeDays: lt ?? observed?.days ?? 7,
      safetyDays: optNum(b.safetyDays, 'safetyDays', 0, 90) ?? 3,
      today: day,
    };
    return { skuId, branchId, input };
  }
  private async productScenario(tx: Tx, req: AuthedRequest, b: Record<string, unknown>) {
    const changes = parseChanges(b.changes);
    const p = await this.productInput(tx, req, b);
    let unitCost: number | null = null;
    if (changes.purchaseQty !== undefined || changes.purchasePriceChangePct !== undefined) {
      this.need(req, 'purchase.view');
      unitCost = (await purchaseRateHistory(tx, p.skuId, 1, this.scope(req)))[0]?.rate ?? null;
    }
    const out = runScenario(p.input, changes, { unitCost });
    return {
      inputs: {
        product: p.skuId,
        branch: p.branchId,
        changes,
        ...(b.leadTimeDays !== undefined ? { leadTimeDays: b.leadTimeDays } : {}),
        ...(b.safetyDays !== undefined ? { safetyDays: b.safetyDays } : {}),
      },
      out,
      fingerprint: out.fingerprint,
    };
  }
  /** Cash that can be spent: the lowest projected balance over the next 30 days less the owner's buffer. Null when the books have no cash or bank account. */
  private async cashHeadroom(tx: Tx, req: AuthedRequest): Promise<{ headroom: number | null; note: string }> {
    const settings = await getSetting(tx);
    const cp = await cashPosition(tx, this.access(req));
    const risk = assessCashFlow({
      cashAndBank: cp.cashAndBank,
      receivables: cp.receivables,
      payables: await payablesDue(tx, { scope: this.scope(req) }),
      collectedShare: cp.collectedShare90,
      buffer: settings.minCashBuffer,
    });
    if (risk.state !== 'OK') return { headroom: null, note: risk.reason ?? 'no cash information' };
    const low = Math.min(...risk.horizons.map((h) => h.projected));
    const buffer = settings.minCashBuffer ?? 0;
    return {
      headroom: Math.max(0, Math.round((low - buffer) * 100) / 100),
      note: `Cash headroom ${Math.max(0, Math.round((low - buffer) * 100) / 100)}: the lowest projected balance of the next 30 days (${low}) less the owner's cash buffer (${buffer}). Payroll and tax outflows are not part of this figure.`,
    };
  }
  private async budgetScenario(tx: Tx, req: AuthedRequest, raw: unknown) {
    this.need(req, 'purchase.view');
    const inputs = parseBudgetInputs(raw);
    if (inputs.useCash) this.need(req, 'reports.financial');
    const cash = inputs.useCash ? await this.cashHeadroom(tx, req) : { headroom: null, note: '' };
    if (inputs.useCash && cash.headroom === null) throw new DomainError('INSUFFICIENT_DATA', `cannot limit by cash: ${cash.note}`);
    const day = await today(tx);
    const open = (await listRecommendations(tx, { kind: 'inventory.reorder', limit: 200 }, this.scope(req))).filter(
      (r) => ['PRESENTED', 'ACCEPTED', 'APPROVED'].includes(r.status) && Date.parse(r.expiresAt) > Date.now(),
    );
    const candidates: BudgetCandidate[] = [];
    for (const r of open.slice(0, 100)) {
      const p = r.payload as unknown as ReorderPayload;
      const rate = (await purchaseRateHistory(tx, p.skuId, 1, this.scope(req)))[0]?.rate ?? null;
      const sell = await priceFor(tx, { skuId: p.skuId, ...(r.branchId ? { branchId: r.branchId } : {}) }).then(
        (x) => Number(x.price),
        () => null,
      );
      const name = await getProduct(tx, p.skuId, NO_EXTRA_ACCESS).then(
        (x) => x.name,
        () => p.skuId,
      );
      candidates.push({
        recommendationId: r.id,
        skuId: p.skuId,
        skuName: name,
        branchId: r.branchId ?? p.branchId,
        quantity: Number(p.quantity),
        unitCost: rate,
        sellingPrice: sell,
        daysOfCover: p.stockoutDate ? Math.max(0, daysBetween(day, p.stockoutDate)) : null,
        leadTimeDays: p.leadTimeDays,
        safetyDays: p.safetyDays,
        dailyDemand: p.dailyDemand,
      });
    }
    const note: string[] = [
      `${candidates.length} open reorder recommendation(s) considered.`,
      'The unit cost is the newest purchase-order rate of each product.',
    ];
    if (inputs.useCash) note.push(cash.note);
    const out = fundBudget(candidates, inputs, cash.headroom, note);
    return { inputs: { ...inputs }, out, fingerprint: out.fingerprint };
  }
  @Post('ai/scenarios/product')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  productScenarioRoute(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.scenario');
      const r = await this.productScenario(tx, req, b);
      await logInvocation(tx, {
        tool: 'ai.scenario',
        outcome: 'OK',
        input: r.inputs,
        output: { fingerprint: r.fingerprint },
        summary: 'product scenario ' + r.fingerprint,
      });
      return { ...r.out, modelVersion: MODEL_VERSION };
    });
  }
  @Post('ai/scenarios/budget')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  budgetScenarioRoute(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.read(req, async (tx) => {
      await assertAiAllowed(tx, 'ai.scenario_budget');
      const r = await this.budgetScenario(tx, req, body);
      await logInvocation(tx, {
        tool: 'ai.scenario_budget',
        outcome: 'OK',
        input: r.inputs,
        output: { fingerprint: r.fingerprint, funded: r.out.funded },
        summary: 'budget scenario ' + r.fingerprint,
      });
      return { ...r.out, modelVersion: MODEL_VERSION };
    });
  }

  // saved scenarios: the question is stored, the server runs it again to produce the stored answer (a client cannot store an answer it made up); per person
  @Post('ai/scenarios/saved')
  @RequirePermission('ai.assistant.use')
  saveRoute(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    if (b.kind !== 'PRODUCT' && b.kind !== 'BUDGET') throw bad('kind', 'must be PRODUCT or BUDGET');
    res.status(201);
    return this.write(req, res, 'ai.scenario.save', async (tx) => {
      await assertAiAllowed(tx, 'ai.scenario_save');
      const r = b.kind === 'PRODUCT' ? await this.productScenario(tx, req, obj(b.inputs)) : await this.budgetScenario(tx, req, b.inputs);
      return saveScenario(tx, {
        name: b.name,
        kind: b.kind as 'PRODUCT' | 'BUDGET',
        inputs: r.inputs as Record<string, unknown>,
        fingerprint: r.fingerprint,
        result: r.out as unknown as Record<string, unknown>,
      });
    });
  }
  @Get('ai/scenarios/saved')
  @RequirePermission('ai.assistant.use')
  listSaved(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listScenarios(tx) }));
  }
  @Get('ai/scenarios/saved/:id')
  @RequirePermission('ai.assistant.use')
  getSaved(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getScenario(tx, id));
  }
  @Delete('ai/scenarios/saved/:id')
  @HttpCode(200)
  @RequirePermission('ai.assistant.use')
  deleteSaved(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'ai.scenario.delete', async (tx) => {
      await deleteScenario(tx, id);
      return { deleted: true };
    });
  }
}
