// Franchise-scope M11 slice B API: restricted ingredients, product registration, dealer authorisation, the document vault and expiry alerts, the pesticide / fertilizer / seed registers, rules and
// the evaluation log, recalls, batch traceability, complaint and incident cases, samples, quarantine, authenticity, regulator report templates and inspection evidence packs. Thin adapters over
// #compliance: the tenant comes ONLY from the verified token, every route declares a permission, every mutation requires an Idempotency-Key. Stock effects (a sample taken, stock destroyed) are
// raised here through the M05 port because M11 keeps no stock of its own.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import { enqueueMessage } from '#comms';
import type { Pool } from '#db';
import type { Tx } from '#kernel';
import { createAdjustment, submitAdjustment } from '#inventory';
import type { StockAccess } from '#inventory';
import { getCompanyProfile, listLicences } from '#org';
import { gstOutwardData } from '#sales';
import {
  acknowledgeAlert,
  activateRuleVersion,
  addCaseNote,
  addCustody,
  addFollowUp,
  addRestricted,
  addRuleVersion,
  addTemplateVersion,
  amendScope,
  approveRuleVersion,
  approveTemplateVersion,
  archiveDocument,
  buildRegister,
  caseStats,
  checkOnly,
  closeCase,
  closeIncident,
  closeRecall,
  closeSample,
  completeFollowUp,
  completeTask,
  createAuthorisation,
  createDocument,
  createEvidencePack,
  createRegistration,
  createRule,
  createTask,
  createTemplate,
  decideCase,
  disposeQuarantine,
  documentAccessLog,
  escalateCase,
  generateRun,
  getCase,
  getDocument,
  getEvaluation,
  getIncident,
  getPack,
  getQuarantine,
  getRecall,
  getRun,
  getSample,
  getSeedLot,
  gstr1Csv,
  gstr1For,
  hsnFor,
  listAlerts,
  listAuthenticity,
  listAuthorisations,
  listCases,
  listDocuments,
  listEvaluations,
  listIncidents,
  listPacks,
  listQuarantine,
  listRecalls,
  listRegistrations,
  listRestricted,
  listRuns,
  listSamples,
  listSeedLots,
  listTasks,
  listTemplates,
  logNotification,
  openCase,
  openQuarantine,
  openRecall,
  overrideReport,
  packZip,
  periodRange,
  previewVersion,
  quarantineRecall,
  recordAuthenticityCheck,
  recordExternalReport,
  recordResult,
  recordReturn,
  registerTotals,
  releaseQuarantine,
  renewDocument,
  renewRegistration,
  reportIncident,
  requirePeriod,
  restoreRegistration,
  restrictedImpact,
  retireRuleVersion,
  revokeAuthorisation,
  runCsv,
  saveSeedLot,
  submitRuleVersion,
  suspendRegistration,
  takeSample,
  testRuleVersion,
  toCsv,
  traceBatch,
  traceCsv,
  triageCase,
  withdrawRestricted,
  getRuleVersion,
  listRules,
  resolveBatches,
  SOURCE_COLUMNS,
  runExpiryAlerts,
} from '#compliance';
import type { DeductStock, RowsProvider, WriteOffFn } from '#compliance';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const badDate = (f: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${f}: must be a date (YYYY-MM-DD)`, { errors: [{ field: f, message: 'must be a date (YYYY-MM-DD)' }] });
const REG_KIND = { 'pesticide-register': 'PESTICIDE', 'fertilizer-register': 'FERTILIZER', 'seed-register': 'SEED' } as const;

@Controller()
export class ComplianceAgriController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private uid(req: AuthedRequest): string | undefined {
    return req.subject!.userId;
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private stock(req: AuthedRequest): StockAccess {
    return { canSeeValue: this.has(req, 'inventory.value.view'), scope: this.scope(req) };
  }
  private range(q: { from?: string | undefined; to?: string | undefined }): { from: string; to: string } {
    if (!isDate(q.from)) throw badDate('from');
    if (!isDate(q.to)) throw badDate('to');
    return { from: q.from, to: q.to };
  }

  // ---- UC-211 restricted ingredients ---------------------------------------------------------------------------------------------------------------
  @Get('compliance/restricted-ingredients') @RequirePermission('compliance.registers.view') restricted(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ scope?: string; status?: string }>(q, ['scope', 'status']);
    return this.read(req, async (tx) => ({
      items: await listRestricted(tx, { ...(f.scope ? { scope: f.scope.toUpperCase() } : {}), ...(f.status ? { status: f.status.toUpperCase() } : {}) }),
    }));
  }
  @Post('compliance/restricted-ingredients') @RequirePermission('compliance.restricted.manage') postRestricted(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.restricted.add', (tx) => addRestricted(tx, body, this.has(req, 'compliance.restricted.global'), this.uid(req)));
  }
  @Post('compliance/restricted-ingredients/:id/withdraw') @HttpCode(200) @RequirePermission('compliance.restricted.manage') withdrawRestrictedRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'compliance.restricted.withdraw',
      (tx) => withdrawRestricted(tx, id, body, this.has(req, 'compliance.restricted.global'), this.uid(req)),
      { id },
    );
  }
  @Get('compliance/restricted-ingredients/impact') @RequirePermission('compliance.registers.view') impact(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ onDate?: string }>(q, ['onDate']);
    return this.read(req, (tx) => restrictedImpact(tx, f.onDate));
  }

  // ---- UC-316 registrations / UC-317 authorisations ---------------------------------------------------------------------------------------------
  @Get('compliance/registrations') @RequirePermission('compliance.registers.view') registrations(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; skuId?: string; onDate?: string }>(q, ['status', 'skuId', 'onDate']);
    return this.read(req, async (tx) => ({
      items: await listRegistrations(tx, {
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.skuId ? { skuId: f.skuId } : {}),
        ...(f.onDate ? { onDate: f.onDate } : {}),
      }),
    }));
  }
  @Post('compliance/registrations') @RequirePermission('compliance.registration.manage') postRegistration(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.registration.create', (tx) => createRegistration(tx, body, this.uid(req)));
  }
  @Post('compliance/registrations/:id/renew') @HttpCode(200) @RequirePermission('compliance.registration.manage') renewReg(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.registration.renew', (tx) => renewRegistration(tx, id, this.clean(b), v), { id, v });
  }
  @Post('compliance/registrations/:id/suspend') @HttpCode(200) @RequirePermission('compliance.registration.manage') suspendReg(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.registration.suspend', (tx) => suspendRegistration(tx, id, this.clean(b), v), { id, v });
  }
  @Post('compliance/registrations/:id/restore') @HttpCode(200) @RequirePermission('compliance.registration.manage') restoreReg(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.version(req, obj(body));
    return this.write(req, res, 'compliance.registration.restore', (tx) => restoreRegistration(tx, id, v), { id, v });
  }
  @Get('compliance/authorisations') @RequirePermission('compliance.authorisation.manage') authorisations(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listAuthorisations(tx) }));
  }
  @Post('compliance/authorisations') @RequirePermission('compliance.authorisation.manage') postAuthorisation(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.authorisation.create', (tx) => createAuthorisation(tx, body, this.uid(req)));
  }
  @Post('compliance/authorisations/:id/revoke') @HttpCode(200) @RequirePermission('compliance.authorisation.manage') revokeAuth(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.authorisation.revoke', (tx) => revokeAuthorisation(tx, id), { id });
  }

  // ---- UC-212 / 328 documents, alerts, renewal tasks ---------------------------------------------------------------------------------------------
  @Get('compliance/documents') @RequirePermission('compliance.vault.view') documents(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; docType?: string; q?: string }>(q, ['status', 'docType', 'q']);
    return this.read(req, async (tx) => ({
      items: await listDocuments(tx, {
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.docType ? { docType: f.docType.toUpperCase() } : {}),
        ...(f.q ? { q: f.q } : {}),
      }),
    }));
  }
  @Post('compliance/documents') @RequirePermission('compliance.docs.manage') postDocument(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.document.create', (tx) => createDocument(tx, body, this.uid(req)));
  }
  @Get('compliance/documents/:id') @RequirePermission('compliance.vault.view') document(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getDocument(tx, id, this.uid(req)));
  }
  @Get('compliance/documents/:id/access-log') @RequirePermission('compliance.docs.manage') accessLog(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await documentAccessLog(tx, id) }));
  }
  @Post('compliance/documents/:id/renew') @HttpCode(200) @RequirePermission('compliance.docs.manage') renewDoc(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.document.renew', (tx) => renewDocument(tx, id, this.clean(b), v, this.uid(req)), { id, v });
  }
  @Post('compliance/documents/:id/archive') @HttpCode(200) @RequirePermission('compliance.docs.manage') archiveDoc(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.document.archive', (tx) => archiveDocument(tx, id), { id });
  }
  @Get('compliance/alerts') @RequirePermission('compliance.vault.view') alerts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ open?: string }>(q, ['open']);
    return this.read(req, async (tx) => ({ items: await listAlerts(tx, { open: f.open === 'true' }) }));
  }
  @Post('compliance/alerts/run') @HttpCode(200) @RequirePermission('compliance.docs.manage') runAlerts(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.alerts.run', (tx) => runExpiryAlerts(tx));
  }
  @Post('compliance/alerts/:id/acknowledge') @HttpCode(200) @RequirePermission('compliance.docs.manage') ackAlert(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.alert.ack', (tx) => acknowledgeAlert(tx, id, this.uid(req)), { id });
  }
  @Get('compliance/renewal-tasks') @RequirePermission('compliance.vault.view') tasks(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listTasks(tx, f.status?.toUpperCase()) }));
  }
  @Post('compliance/renewal-tasks') @RequirePermission('compliance.docs.manage') postTask(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.task.create', (tx) => createTask(tx, body, this.uid(req)));
  }
  @Post('compliance/renewal-tasks/:id/complete') @HttpCode(200) @RequirePermission('compliance.docs.manage') doneTask(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.task.complete', (tx) => completeTask(tx, id, body), { id });
  }

  // ---- UC-208 / 209 / 210 registers and seed lots -------------------------------------------------------------------------------------------------
  private registerOf(req: AuthedRequest, reg: keyof typeof REG_KIND, q: unknown) {
    const f = singleValued<{ period?: string; format?: string }>(q, ['period', 'format']);
    return this.read(req, async (tx) => {
      const period = requirePeriod(f.period);
      const r = await buildRegister(tx, REG_KIND[reg], period, this.scope(req));
      if (f.format === 'csv') return { fileName: `${reg}-${period}.csv`, mimeType: 'text/csv', content: registerCsv(r) };
      return { ...r, totals: registerTotals(r.rows) };
    });
  }
  @Get('compliance/pesticide-register') @RequirePermission('compliance.registers.view') pesticideRegister(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.registerOf(req, 'pesticide-register', q);
  }
  @Get('compliance/fertilizer-register') @RequirePermission('compliance.registers.view') fertilizerRegister(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.registerOf(req, 'fertilizer-register', q);
  }
  @Get('compliance/seed-register') @RequirePermission('compliance.registers.view') seedRegister(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.registerOf(req, 'seed-register', q);
  }
  @Get('compliance/seed-lots') @RequirePermission('compliance.registers.view') seedLots(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listSeedLots(tx) }));
  }
  @Post('compliance/seed-lots') @HttpCode(200) @RequirePermission('compliance.seed.manage') postSeedLot(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.seed_lot.save', (tx) => saveSeedLot(tx, body, this.uid(req)));
  }
  @Get('compliance/seed-lots/:id') @RequirePermission('compliance.registers.view') seedLot(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSeedLot(tx, id));
  }

  // ---- UC-329 rules / UC-330 evaluation -------------------------------------------------------------------------------------------------------------
  @Get('compliance/rules') @RequirePermission('compliance.evaluation.view') rules(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ subject?: string; status?: string }>(q, ['subject', 'status']);
    return this.read(req, async (tx) => ({
      items: await listRules(tx, { ...(f.subject ? { subject: f.subject.toUpperCase() } : {}), ...(f.status ? { status: f.status.toUpperCase() } : {}) }),
    }));
  }
  @Post('compliance/rules') @RequirePermission('compliance.rules.manage') postRule(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.rule.create', (tx) => createRule(tx, body, this.uid(req)));
  }
  @Get('compliance/rule-versions/:id') @RequirePermission('compliance.evaluation.view') ruleVersion(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRuleVersion(tx, id));
  }
  @Post('compliance/rules/:ruleId/versions') @RequirePermission('compliance.rules.manage') postRuleVersion(
    @Req() req: AuthedRequest,
    @Param('ruleId') ruleId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.rule.version', (tx) => addRuleVersion(tx, ruleId, body, this.uid(req)), { ruleId });
  }
  @Post('compliance/rule-versions/:id/test') @HttpCode(200) @RequirePermission('compliance.rules.manage') testRule(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.rule.test', (tx) => testRuleVersion(tx, id, body), { id });
  }
  @Post('compliance/rule-versions/:id/submit') @HttpCode(200) @RequirePermission('compliance.rules.manage') submitRule(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.rule.submit', (tx) => submitRuleVersion(tx, id, this.uid(req)), { id });
  }
  @Post('compliance/rule-versions/:id/approve') @HttpCode(200) @RequirePermission('compliance.rules.approve') approveRule(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.rule.approve', (tx) => approveRuleVersion(tx, id, this.uid(req)), { id });
  }
  @Post('compliance/rule-versions/:id/activate') @HttpCode(200) @RequirePermission('compliance.rules.approve') activateRule(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.rule.activate', (tx) => activateRuleVersion(tx, id), { id });
  }
  @Post('compliance/rule-versions/:id/retire') @HttpCode(200) @RequirePermission('compliance.rules.approve') retireRule(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.rule.retire', (tx) => retireRuleVersion(tx, id, this.uid(req)), { id });
  }
  /** A dry run: what the rules in force say about these facts. Nothing is stored. */
  @Post('compliance/evaluate') @HttpCode(200) @RequirePermission('compliance.evaluation.view') evaluate(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.read(req, (tx) => checkOnly(tx, body));
  }
  @Get('compliance/evaluations') @RequirePermission('compliance.evaluation.view') evaluations(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; outcome?: string; overriddenOnly?: string; skuId?: string; limit?: string }>(q, [
      'from',
      'to',
      'outcome',
      'overriddenOnly',
      'skuId',
      'limit',
    ]);
    return this.read(req, async (tx) => ({
      items: await listEvaluations(tx, {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.outcome ? { outcome: f.outcome.toUpperCase() } : {}),
        overriddenOnly: f.overriddenOnly === 'true',
        ...(f.skuId ? { skuId: f.skuId } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Get('compliance/evaluations/overrides') @RequirePermission('compliance.evaluation.view') overrides(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, (tx) => overrideReport(tx, this.range(f)));
  }
  @Get('compliance/evaluations/:id') @RequirePermission('compliance.evaluation.view') evaluationOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getEvaluation(tx, id));
  }

  // ---- UC-323 recalls / UC-324 trace ---------------------------------------------------------------------------------------------------------------------
  @Get('compliance/recalls') @RequirePermission('compliance.recall.manage') recalls(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listRecalls(tx, f.status ? { status: f.status.toUpperCase() } : {}) }));
  }
  @Post('compliance/recalls') @RequirePermission('compliance.recall.manage') postRecall(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.recall.open', (tx) => openRecall(tx, body, this.uid(req)));
  }
  @Get('compliance/recalls/:id') @RequirePermission('compliance.recall.manage') recall(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRecall(tx, id, { showPersonal: this.has(req, 'compliance.trace.pii') }));
  }
  @Post('compliance/recalls/:id/scope') @HttpCode(200) @RequirePermission('compliance.recall.manage') recallScope(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.recall.scope', (tx) => amendScope(tx, id, this.clean(b), v, this.uid(req)), { id, v });
  }
  @Post('compliance/recalls/:id/quarantine') @HttpCode(200) @RequirePermission('compliance.recall.manage') recallQuarantine(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.recall.quarantine', (tx) => quarantineRecall(tx, id, this.uid(req)), { id });
  }
  @Post('compliance/recalls/:id/notify') @HttpCode(200) @RequirePermission('compliance.recall.manage') recallNotify(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.recall.notify', (tx) => logNotification(tx, id, body), { id });
  }
  /**
   * UC-323: sends the recall notice to every customer who bought a recalled batch, through M14 (a safety notice goes as TRANSACTIONAL, so a customer who withdrew consent is suppressed and shown as such);
   * one message per customer and recall (repeating the call sends nothing twice). Each sent customer is logged on the recall. The provider is a mock until a real one is set up.
   */
  @Post('compliance/recalls/:id/send-notices') @HttpCode(200) @RequirePermission('compliance.recall.manage') recallSendNotices(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'compliance.recall.send_notices',
      async (tx) => {
        const d = await getRecall(tx, id, { showPersonal: true });
        if (d.status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the recall is closed');
        const ids = [...new Set(d.batches.flatMap((b) => b.customers.map((c) => c.customerId).filter((x): x is string => !!x)))];
        let queued = 0;
        let suppressed = 0;
        const sent: string[] = [];
        for (const customerId of ids) {
          const m = await enqueueMessage(tx, {
            customerId,
            purpose: 'TRANSACTIONAL',
            channel: 'WHATSAPP',
            templateKey: 'compliance.recall',
            bodies: {
              en: `Product recall ${d.caseNo}: ${d.title}. Please stop using the affected product and contact the shop.`,
              hi: `उत्पाद वापसी ${d.caseNo}: ${d.title}। कृपया प्रभावित उत्पाद का उपयोग बंद करें और दुकान से संपर्क करें।`,
              mr: `उत्पादन परत मागवणे ${d.caseNo}: ${d.title}. कृपया बाधित उत्पादन वापरणे थांबवा आणि दुकानाशी संपर्क साधा.`,
            },
            sourceType: 'compliance.recall',
            sourceId: id,
            dedupeKey: `recall:${id}:${customerId}`,
          });
          if (m.status === 'QUEUED') {
            queued++;
            sent.push(customerId);
          } else suppressed++;
        }
        if (sent.length) await logNotification(tx, id, { customerIds: sent, channel: 'WHATSAPP', template: 'compliance.recall' });
        return { customers: ids.length, queued, suppressed };
      },
      { id },
    );
  }
  @Post('compliance/recalls/:id/return') @HttpCode(200) @RequirePermission('compliance.recall.manage') recallReturn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.recall.return', (tx) => recordReturn(tx, id, body), { id });
  }
  @Post('compliance/recalls/:id/close') @HttpCode(200) @RequirePermission('compliance.recall.manage') recallClose(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.recall.close', (tx) => closeRecall(tx, id, this.clean(b), v), { id, v });
  }
  @Get('compliance/trace') @RequirePermission('compliance.trace.view') trace(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ batch?: string; invoice?: string; format?: string }>(q, ['batch', 'invoice', 'format']);
    return this.read(req, async (tx) => {
      const ids = await resolveBatches(tx, { ...(f.batch ? { batchId: f.batch } : {}), ...(f.invoice ? { invoiceId: f.invoice } : {}) });
      if (!ids.length) throw new DomainError('NOT_FOUND', 'no batch found for that query');
      const traces = [];
      for (const id of ids) traces.push(await traceBatch(tx, id, { showPersonal: this.has(req, 'compliance.trace.pii'), scope: this.scope(req) }));
      if (f.format === 'csv') return { fileName: 'trace.csv', mimeType: 'text/csv', content: traces.map((t) => traceCsv(t)).join('\n\n') };
      return { items: traces };
    });
  }

  // ---- UC-325 cases ------------------------------------------------------------------------------------------------------------------------------------------
  @Get('compliance/cases') @RequirePermission('compliance.case.manage') cases(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; kind?: string; batchId?: string; supplierId?: string }>(q, ['status', 'kind', 'batchId', 'supplierId']);
    return this.read(req, async (tx) => ({
      items: await listCases(tx, {
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.kind ? { kind: f.kind.toUpperCase() } : {}),
        ...(f.batchId ? { batchId: f.batchId } : {}),
        ...(f.supplierId ? { supplierId: f.supplierId } : {}),
      }),
    }));
  }
  @Get('compliance/cases/stats') @RequirePermission('compliance.case.manage') caseStatsRoute(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => caseStats(tx));
  }
  @Post('compliance/cases') @RequirePermission('compliance.case.manage') postCase(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.case.open', (tx) => openCase(tx, body, this.uid(req)));
  }
  @Get('compliance/cases/:id') @RequirePermission('compliance.case.manage') caseOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getCase(tx, id));
  }
  @Post('compliance/cases/:id/triage') @HttpCode(200) @RequirePermission('compliance.case.manage') caseTriage(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.case.triage', (tx) => triageCase(tx, id, this.clean(b), v), { id, v });
  }
  @Post('compliance/cases/:id/escalate') @HttpCode(200) @RequirePermission('compliance.case.manage') caseEscalate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.case.escalate', (tx) => escalateCase(tx, id, this.clean(b), v), { id, v });
  }
  @Post('compliance/cases/:id/notes') @HttpCode(200) @RequirePermission('compliance.case.manage') caseNote(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.case.note', (tx) => addCaseNote(tx, id, body), { id });
  }
  @Post('compliance/cases/:id/decide') @HttpCode(200) @RequirePermission('compliance.case.manage') caseDecide(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.case.decide', (tx) => decideCase(tx, id, this.clean(b), v), { id, v });
  }
  @Post('compliance/cases/:id/close') @HttpCode(200) @RequirePermission('compliance.case.manage') caseClose(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.case.close', (tx) => closeCase(tx, id, this.clean(b), v), { id, v });
  }

  // ---- UC-333 safety incidents --------------------------------------------------------------------------------------------------------------------------
  @Get('compliance/incidents') @RequirePermission('compliance.incident.view') incidents(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; severity?: string }>(q, ['status', 'severity']);
    return this.read(req, async (tx) => ({
      items: await listIncidents(tx, {
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.severity ? { severity: f.severity.toUpperCase() } : {}),
      }),
    }));
  }
  @Post('compliance/incidents') @RequirePermission('compliance.incident.report') postIncident(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.incident.report', (tx) => reportIncident(tx, body, this.uid(req)));
  }
  @Get('compliance/incidents/:id') @RequirePermission('compliance.incident.view') incident(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getIncident(tx, id));
  }
  @Post('compliance/incidents/:id/follow-ups') @HttpCode(200) @RequirePermission('compliance.incident.report') incidentFollow(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.incident.followup', (tx) => addFollowUp(tx, id, body, this.uid(req)), { id });
  }
  @Post('compliance/incident-follow-ups/:id/complete') @HttpCode(200) @RequirePermission('compliance.incident.report') followDone(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.incident.followup.done', (tx) => completeFollowUp(tx, id), { id });
  }
  @Post('compliance/incidents/:id/external-report') @HttpCode(200) @RequirePermission('compliance.incident.report') incidentReport(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'compliance.incident.external', (tx) => recordExternalReport(tx, id, this.clean(b), v), { id, v });
  }
  @Post('compliance/incidents/:id/close') @HttpCode(200) @RequirePermission('compliance.incident.report') incidentClose(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.version(req, obj(body));
    return this.write(req, res, 'compliance.incident.close', (tx) => closeIncident(tx, id, v), { id, v });
  }

  // ---- UC-326 samples ----------------------------------------------------------------------------------------------------------------------------------------
  private deduct(req: AuthedRequest, tx: Tx): DeductStock {
    return async (a) => {
      const wh = await tx.query<{ branch_id: string }>(`SELECT branch_id::text FROM org.warehouse WHERE id = $1`, [a.warehouseId]);
      if (!wh.rows[0]) return null;
      const adj = await createAdjustment(tx, this.stock(req), {
        branchId: wh.rows[0].branch_id,
        reasonCode: 'SAMPLE',
        remarks: `Sample ${a.sampleNo}`,
        adjustmentDate: a.date,
        lines: [{ warehouseId: a.warehouseId, skuId: a.skuId, batchId: a.batchId, qtyDelta: `-${a.qty}` }],
      });
      await submitAdjustment(tx, this.stock(req), adj.id);
      return adj.id;
    };
  }
  @Get('compliance/samples') @RequirePermission('compliance.sample.manage') samples(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; batchId?: string }>(q, ['status', 'batchId']);
    return this.read(req, async (tx) => ({
      items: await listSamples(tx, { ...(f.status ? { status: f.status.toUpperCase() } : {}), ...(f.batchId ? { batchId: f.batchId } : {}) }),
    }));
  }
  @Post('compliance/samples') @RequirePermission('compliance.sample.manage') postSample(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.sample.take', (tx) => takeSample(tx, body, this.deduct(req, tx), this.uid(req)));
  }
  @Get('compliance/samples/:id') @RequirePermission('compliance.sample.manage') sample(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSample(tx, id));
  }
  @Post('compliance/samples/:id/custody') @HttpCode(200) @RequirePermission('compliance.sample.manage') sampleCustody(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.sample.custody', (tx) => addCustody(tx, id, body, this.uid(req)), { id });
  }
  @Post('compliance/samples/:id/result') @HttpCode(200) @RequirePermission('compliance.sample.manage') sampleResult(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.sample.result', (tx) => recordResult(tx, id, body, this.uid(req)), { id });
  }
  @Post('compliance/samples/:id/close') @HttpCode(200) @RequirePermission('compliance.sample.manage') sampleClose(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.version(req, obj(body));
    return this.write(req, res, 'compliance.sample.close', (tx) => closeSample(tx, id, v), { id, v });
  }

  // ---- UC-327 quarantine -----------------------------------------------------------------------------------------------------------------------------------
  private writeOff(req: AuthedRequest, tx: Tx): WriteOffFn {
    return async (a) => {
      const stock = await tx.query<{ warehouse_id: string; branch_id: string; on_hand: string }>(
        `SELECT s.warehouse_id::text, w.branch_id::text, s.on_hand::text FROM inventory.stock_balance s JOIN org.warehouse w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id
          WHERE s.batch_id = $1 AND s.on_hand > 0`,
        [a.batchId],
      );
      let first: string | null = null;
      for (const s of stock.rows) {
        const adj = await createAdjustment(tx, this.stock(req), {
          branchId: s.branch_id,
          reasonCode: 'DAMAGE',
          remarks: `Destroyed under ${a.caseNo}: ${a.method}`.slice(0, 500),
          lines: [{ warehouseId: s.warehouse_id, skuId: a.skuId, batchId: a.batchId, qtyDelta: `-${s.on_hand}` }],
        });
        await submitAdjustment(tx, this.stock(req), adj.id);
        first ??= adj.id;
      }
      return first;
    };
  }
  @Get('compliance/quarantine') @RequirePermission('compliance.quarantine.manage') quarantines(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; batchId?: string }>(q, ['status', 'batchId']);
    return this.read(req, async (tx) => ({
      items: await listQuarantine(tx, { ...(f.status ? { status: f.status.toUpperCase() } : {}), ...(f.batchId ? { batchId: f.batchId } : {}) }),
    }));
  }
  @Post('compliance/quarantine') @RequirePermission('compliance.quarantine.manage') postQuarantine(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.quarantine.open', (tx) => openQuarantine(tx, body, undefined, this.uid(req)));
  }
  @Get('compliance/quarantine/:id') @RequirePermission('compliance.quarantine.manage') quarantineOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getQuarantine(tx, id));
  }
  @Post('compliance/quarantine/:id/release') @HttpCode(200) @RequirePermission('compliance.quarantine.approve') quarantineRelease(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.quarantine.release', (tx) => releaseQuarantine(tx, id, body, this.uid(req)), { id });
  }
  @Post('compliance/quarantine/:id/dispose') @HttpCode(200) @RequirePermission('compliance.quarantine.manage') quarantineDispose(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.quarantine.dispose', (tx) => disposeQuarantine(tx, id, body, this.writeOff(req, tx), this.uid(req)), { id });
  }

  // ---- UC-332 authenticity ------------------------------------------------------------------------------------------------------------------------------------
  @Get('compliance/authenticity-checks') @RequirePermission('compliance.authenticity.manage') authenticity(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ skuId?: string; batchId?: string; outcome?: string }>(q, ['skuId', 'batchId', 'outcome']);
    return this.read(req, async (tx) => ({
      items: await listAuthenticity(tx, {
        ...(f.skuId ? { skuId: f.skuId } : {}),
        ...(f.batchId ? { batchId: f.batchId } : {}),
        ...(f.outcome ? { outcome: f.outcome.toUpperCase() } : {}),
      }),
    }));
  }
  @Post('compliance/authenticity-checks') @RequirePermission('compliance.authenticity.manage') postAuthenticity(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.authenticity.record', (tx) => recordAuthenticityCheck(tx, body, this.uid(req)));
  }

  // ---- UC-331 regulator report templates ------------------------------------------------------------------------------------------------------------------
  /** Rows of a template source for a period: always the registers and logs, never typed in. */
  private provider(req: AuthedRequest, tx: Tx): RowsProvider {
    return async (key, from, to) => {
      const period = from.slice(0, 7);
      if (key === 'pesticide_register' || key === 'fertilizer_register' || key === 'seed_register') {
        const kind = key === 'pesticide_register' ? 'PESTICIDE' : key === 'fertilizer_register' ? 'FERTILIZER' : 'SEED';
        const r = await buildRegister(tx, kind, period, this.scope(req));
        if (kind === 'SEED') {
          const lots = new Map((await listSeedLots(tx)).map((l) => [l.batchId, l]));
          return r.rows.map((x) => ({
            ...x,
            sku: x.skuCode,
            variety: lots.get(x.batchId)?.variety ?? '',
            lotNo: lots.get(x.batchId)?.lotNo ?? x.batchNo,
            germination: lots.get(x.batchId)?.germinationPct ?? '',
            validTo: lots.get(x.batchId)?.validTo ?? '',
          }));
        }
        return r.rows.map((x) => ({ ...x, sku: x.skuCode, subsidised: '0' }));
      }
      if (key === 'licence_status')
        return (await listLicences(tx, { scope: this.scope(req) })).map((l) => ({
          type: l.licenceType,
          number: l.number,
          validTo: l.validTo,
          status: l.state,
        }));
      if (key === 'restricted_impact') {
        const imp = await restrictedImpact(tx, to);
        return imp.products.map((p) => ({ sku: p.skuCode, ingredient: p.ingredient, onHand: p.stock.reduce((a, s) => a + Number(s.qty), 0).toString() }));
      }
      if (key === 'evaluation_log')
        return (await listEvaluations(tx, { from, to, limit: 500 })).map((e) => ({
          onDate: e.onDate,
          subject: e.subject,
          outcome: e.outcome,
          overrideReason: e.overrideReason ?? '',
        }));
      if (key === 'recall_summary') return (await listRecalls(tx)).map((r) => ({ caseNo: r.caseNo, title: r.title, status: r.status, unresolved: '' }));
      if (key === 'hsn_summary') return (await hsnFor(tx, await gstOutwardData(tx, { from, to, scope: this.scope(req) }))).rows.map((h) => ({ ...h }));
      return [];
    };
  }
  @Get('compliance/report-sources') @RequirePermission('compliance.reports.manage') reportSources() {
    return { sources: Object.entries(SOURCE_COLUMNS).map(([key, columns]) => ({ key, columns })) };
  }
  @Get('compliance/report-templates') @RequirePermission('compliance.reports.manage') templates(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTemplates(tx) }));
  }
  @Post('compliance/report-templates') @RequirePermission('compliance.reports.manage') postTemplate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.template.create', (tx) => createTemplate(tx, body, this.uid(req)));
  }
  @Post('compliance/report-templates/:id/versions') @RequirePermission('compliance.reports.manage') postTemplateVersion(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.template.version', (tx) => addTemplateVersion(tx, id, body, this.uid(req)), { id });
  }
  @Get('compliance/report-template-versions/:id/preview') @RequirePermission('compliance.reports.manage') previewTemplate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
  ) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, (tx) => previewVersion(tx, id, this.provider(req, tx), this.range(f)));
  }
  @Post('compliance/report-template-versions/:id/approve') @HttpCode(200) @RequirePermission('compliance.reports.approve') approveTemplate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.template.approve', (tx) => approveTemplateVersion(tx, id, this.uid(req)), { id });
  }
  @Post('compliance/report-templates/:id/generate') @HttpCode(200) @RequirePermission('compliance.reports.manage') generateReport(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'compliance.report.generate', (tx) => generateRun(tx, id, body, this.provider(req, tx), undefined, this.uid(req)), { id });
  }
  @Get('compliance/report-runs') @RequirePermission('compliance.reports.manage') runs(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ templateId?: string }>(q, ['templateId']);
    return this.read(req, async (tx) => ({ items: await listRuns(tx, f.templateId) }));
  }
  @Get('compliance/report-runs/:id') @RequirePermission('compliance.reports.manage') runOne(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
  ) {
    const f = singleValued<{ format?: string }>(q, ['format']);
    return this.read(req, async (tx) => {
      const run = await getRun(tx, id);
      return f.format === 'csv' ? { fileName: `report-${id}.csv`, mimeType: 'text/csv', content: runCsv(run) } : run;
    });
  }

  // ---- UC-212 / 335 evidence packs --------------------------------------------------------------------------------------------------------------------------
  @Get('compliance/evidence-packs') @RequirePermission('compliance.evidence.export') packs(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listPacks(tx) }));
  }
  @Get('compliance/evidence-packs/:id') @RequirePermission('compliance.evidence.export') pack(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getPack(tx, id));
  }
  @Get('compliance/evidence-packs/:id/download') @RequirePermission('compliance.evidence.export') packDownload(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
  ) {
    return this.read(req, async (tx) => {
      const z = await packZip(tx, id);
      return { fileName: z.fileName, mimeType: 'application/zip', contentBase64: z.data.toString('base64') };
    });
  }
  /** Licences, the three registers, restricted-ingredient impact, recalls, the override report, the document list and the GSTR-1 / HSN summary of one month, frozen as a pack. */
  @Post('compliance/audit-pack') @RequirePermission('compliance.evidence.export') auditPack(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'compliance.evidence.create', async (tx) => {
      const b = obj(body);
      const period = requirePeriod(b.period);
      const r = periodRange(period);
      const files: Record<string, string> = {};
      for (const [name, kind] of [
        ['pesticide-register', 'PESTICIDE'],
        ['fertilizer-register', 'FERTILIZER'],
        ['seed-register', 'SEED'],
      ] as const)
        files[`${name}-${period}.csv`] = registerCsv(await buildRegister(tx, kind, period, this.scope(req)));
      const lic = await listLicences(tx, { scope: this.scope(req) });
      files['licences.csv'] = toCsv([
        ['Type', 'Number', 'Authority', 'Valid from', 'Valid to', 'State'],
        ...lic.map((l) => [l.licenceType, l.number, l.issuingAuthority, l.validFrom, l.validTo, l.state]),
      ]);
      const docs = await listDocuments(tx, {});
      files['documents.csv'] = toCsv([
        ['Type', 'Title', 'Number', 'Valid to', 'Expiry'],
        ...docs.map((d) => [d.docType, d.title, d.docNumber, d.validTo, d.expiry]),
      ]);
      const imp = await restrictedImpact(tx, r.to);
      files['restricted-ingredient-impact.csv'] = toCsv([
        ['Product', 'Ingredient', 'Restriction', 'Reference'],
        ...imp.products.map((p) => [p.skuCode, p.ingredient, p.restriction, p.reference]),
      ]);
      files['recalls.csv'] = toCsv([['Case', 'Title', 'Status', 'Opened'], ...(await listRecalls(tx)).map((x) => [x.caseNo, x.title, x.status, x.openedAt])]);
      const ov = await overrideReport(tx, r);
      files['overrides.csv'] = toCsv([['Date', 'Transaction', 'Outcome', 'Reason'], ...ov.rows.map((e) => [e.onDate, e.subject, e.outcome, e.overrideReason])]);
      if (this.has(req, 'compliance.gst.view')) {
        const out = await gstOutwardData(tx, { from: r.from, to: r.to, scope: this.scope(req) });
        const gstin: string | null = await getCompanyProfile(tx)
          .then((c) => c.gstin ?? null)
          .catch(() => null);
        files[`gstr1-${period}.csv`] = gstr1Csv(await gstr1For(tx, out, period, gstin), period);
      }
      const pack = await createEvidencePack(tx, { period, from: r.from, to: r.to }, files, this.uid(req));
      const z = await packZip(tx, pack.id);
      return { ...pack, fileName: z.fileName, contentBase64: z.data.toString('base64') };
    });
  }
}

function registerCsv(r: Awaited<ReturnType<typeof buildRegister>>): string {
  return toCsv([
    [`${r.kind} register`, r.period],
    ['Product', 'Batch', 'Opening', 'Receipts', 'Sales', 'Other', 'Closing', 'Stock on hand'],
    ...r.rows.map((x) => [x.skuCode, x.batchNo, x.opening, x.receipts, x.sales, x.other, x.closing, x.stockOnHand]),
    [],
    ['Sales', 'Date', 'Invoice', 'Product', 'Batch', 'Qty', 'Customer', 'Village', 'Farmer ref', 'Crop', 'Pest', 'Missing'],
    ...r.sales.map((s) => ['', s.date, s.invoice, s.skuCode, s.batchNo, s.qty, s.customer, s.village, s.farmerRef, s.crop, s.pest, s.missing.join('; ')]),
    [],
    ['Receipts', 'Date', 'Product', 'Batch', 'Qty', 'Supplier', 'Invoice'],
    ...r.receipts.map((x) => ['', x.date, x.skuCode, x.batchNo, x.qty, x.supplier, x.invoice]),
  ]);
}
