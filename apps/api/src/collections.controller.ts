// Franchise-scope M09 collections API (UC-163, 165..175): promises to pay, follow-up tasks, reminders, cheques, interest runs, write-offs, settlements, guarantors, statements and the
// credit settings. Thin adapters over #credit: the tenant comes ONLY from the verified token, every route declares a permission, every mutation requires an Idempotency-Key and runs in
// one tenant transaction, and a branch-restricted user only sees and changes their branches (cross-branch answers 404).
import { Body, Controller, StreamableFile, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import { readIdempotencyKey } from './idempotency.ts';
import {
  addGuarantor,
  createAdjustment,
  listAdjustments,
  approveSettlement,
  approveWriteOff,
  bounceCheque,
  cancelInterestRun,
  cancelPromise,
  chequeEvents,
  clearCheque,
  collectionEfficiency,
  createInterestRun,
  createPromise,
  createStatementLink,
  customerStatement,
  depositCheque,
  evaluatePromises,
  generateCollectionTasks,
  getCheque,
  getCreditSettings,
  getInterestRun,
  getSettlement,
  getWriteOff,
  holdHistory,
  listCheques,
  listCollectionTasks,
  listGuarantors,
  listInterestRuns,
  listPromises,
  listReminderRules,
  listSettlements,
  listWriteOffs,
  postInterestRun,
  proposeSettlement,
  proposeWriteOff,
  reassignTask,
  recordTaskOutcome,
  recoverWriteOff,
  reminderLog,
  parseStatementShare,
  AGING_BUCKETS,
  receivablesAging,
  sharedStatementHtml,
  removeGuarantor,
  rejectSettlement,
  rejectWriteOff,
  renderStatementHtml,
  renderStatementPdf,
  runReminders,
  saveReminderRules,
  updateCreditSettings,
  waiveInterestLine,
} from '#credit';
import { enqueueMessage, messagesByIds } from '#comms';
import { Public, RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { collectionsPass, reminderEnqueue } from './collections-jobs.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const csvCell = (v: unknown): string => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (head: string[], rows: unknown[][]): string => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

@Controller()
export class CollectionsController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  /** The directory user whose territories and tasks are meant by "me". */
  private me(req: AuthedRequest): string {
    return req.subject!.directoryUserId ?? req.subject!.userId;
  }

  // ---- settings (interest, automatic hold, bounce charge, settlement limit) ----------------------------------------------------------------------------
  @Get('credit/settings') @RequirePermission('customer.ledger.view') settings(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getCreditSettings(tx));
  }
  @Put('credit/settings') @RequirePermission('credit.settings.manage') putSettings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'credit.settings.update', (tx) => updateCreditSettings(tx, this.clean(b), v), { v });
  }

  /** Runs the daily pass for this franchise now (the scheduler does the same once a day): promises, hold rules, follow-up list, interest draft (never posted), due reminders. */
  @Post('credit/collections/run') @HttpCode(200) @RequirePermission('credit.settings.manage') runPass(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.collections.run', (tx) => collectionsPass(tx));
  }

  // ---- UC-170 promises to pay ----------------------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/promises') @RequirePermission('customer.ledger.view') customerPromises(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listPromises(tx, { customerId: id }) }));
  }
  @Post('customers/:id/promises') @RequirePermission('credit.promise') postPromise(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'credit.promise.create', (tx) => createPromise(tx, id, body));
  }
  @Get('credit/promises') @RequirePermission('credit.promise') promises(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; dueBy?: string; limit?: string }>(q, ['status', 'dueBy', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listPromises(tx, {
        ...(f.status ? { status: f.status } : {}),
        ...(f.dueBy ? { dueBy: f.dueBy } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('credit/promises/:id/cancel') @HttpCode(200) @RequirePermission('credit.promise') cancelPromiseRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.promise.cancel', (tx) => cancelPromise(tx, id));
  }
  @Post('credit/promises/evaluate') @HttpCode(200) @RequirePermission('credit.followup.assign') evaluate(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.promise.evaluate', (tx) => evaluatePromises(tx));
  }

  // ---- UC-169 follow-up tasks ----------------------------------------------------------------------------------------------------------------------------
  @Get('credit/tasks') @RequirePermission('credit.followup') tasks(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; mine?: string; unassigned?: string; assignedTo?: string; limit?: string }>(q, [
      'status',
      'mine',
      'unassigned',
      'assignedTo',
      'limit',
    ]);
    const all = this.has(req, 'credit.followup.assign');
    return this.read(req, async (tx) => ({
      items: await listCollectionTasks(tx, {
        ...(f.status ? { status: f.status } : {}),
        // an officer sees only their own tasks; the manager sees every task of the branches in scope
        ...(!all || f.mine === 'true' ? { assignedTo: this.me(req) } : f.assignedTo ? { assignedTo: f.assignedTo } : {}),
        ...(all && f.unassigned === 'true' ? { unassigned: true } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
        branchScope: this.scope(req),
      }),
    }));
  }
  @Post('credit/tasks/generate') @HttpCode(200) @RequirePermission('credit.followup.assign') generate(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.task.generate', (tx) => generateCollectionTasks(tx));
  }
  @Get('credit/tasks/efficiency') @RequirePermission('credit.followup.assign') efficiency(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, async (tx) => {
      const to = f.to ?? (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
      const from = f.from ?? `${to.slice(0, 7)}-01`;
      return collectionEfficiency(tx, { from, to, branchScope: this.scope(req) });
    });
  }
  @Post('credit/tasks/:id/outcome') @HttpCode(200) @RequirePermission('credit.followup') outcome(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.task.outcome', (tx) =>
      recordTaskOutcome(tx, id, body, { userId: this.me(req), all: this.has(req, 'credit.followup.assign') }, this.scope(req)),
    );
  }
  @Post('credit/tasks/:id/assign') @HttpCode(200) @RequirePermission('credit.followup.assign') assign(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.task.assign', (tx) => reassignTask(tx, id, body, this.scope(req)));
  }

  // ---- UC-168 reminders ----------------------------------------------------------------------------------------------------------------------------------
  @Get('credit/reminder-rules') @RequirePermission('credit.reminders') rules(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listReminderRules(tx) }));
  }
  @Put('credit/reminder-rules') @RequirePermission('credit.reminders') putRules(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.reminders.save', async (tx) => ({ items: await saveReminderRules(tx, body) }));
  }
  /** The delivery log: what the reminder job decided, with the state of the message M14 holds for it (queued, sent, failed, suppressed and why). */
  @Get('credit/reminders/log') @RequirePermission('credit.reminders') remindersLog(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ customerId?: string; limit?: string }>(q, ['customerId', 'limit']);
    return this.read(req, async (tx) => {
      const rows = await reminderLog(tx, { ...(f.customerId ? { customerId: f.customerId } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}) });
      const msgs = await messagesByIds(
        tx,
        rows.flatMap((r) => (r.messageId ? [r.messageId] : [])),
      );
      return { items: rows.map((r) => ({ ...r, message: r.messageId ? (msgs.get(r.messageId) ?? null) : null })) };
    });
  }
  @Post('credit/reminders/run') @HttpCode(200) @RequirePermission('credit.reminders') runRem(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'credit.reminders.run', (tx) => runReminders(tx, reminderEnqueue(tx)));
  }

  // ---- UC-171 cheques ------------------------------------------------------------------------------------------------------------------------------------
  @Get('cheques') @RequirePermission('customer.ledger.view') cheques(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; customerId?: string; postDated?: string; limit?: string }>(q, ['status', 'customerId', 'postDated', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listCheques(tx, {
        ...(f.status ? { status: f.status } : {}),
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.postDated === 'true' ? { postDated: true } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
        branchScope: this.scope(req),
      }),
    }));
  }
  @Get('cheques/:id') @RequirePermission('customer.ledger.view') cheque(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ cheque: await getCheque(tx, id, this.scope(req)), events: await chequeEvents(tx, id) }));
  }
  @Post('cheques/:id/deposit') @HttpCode(200) @RequirePermission('receipt.cheque') deposit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.cheque.deposit', (tx) => depositCheque(tx, id, body, this.scope(req)));
  }
  @Post('cheques/:id/clear') @HttpCode(200) @RequirePermission('receipt.cheque') clear(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.cheque.clear', (tx) => clearCheque(tx, id, body, this.scope(req)));
  }
  @Post('cheques/:id/bounce') @HttpCode(200) @RequirePermission('receipt.cheque') bounce(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.cheque.bounce', (tx) => bounceCheque(tx, id, body, this.scope(req)));
  }

  // ---- UC-163 interest runs ------------------------------------------------------------------------------------------------------------------------------
  @Get('credit/interest-runs') @RequirePermission('credit.interest') interestRuns(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listInterestRuns(tx) }));
  }
  @Post('credit/interest-runs') @RequirePermission('credit.interest') postRun(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'credit.interest.draft', (tx) => createInterestRun(tx, body));
  }
  @Get('credit/interest-runs/:id') @RequirePermission('credit.interest') interestRun(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getInterestRun(tx, id));
  }
  @Post('credit/interest-runs/:id/post') @HttpCode(200) @RequirePermission('credit.interest') postInterest(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.interest.post', (tx) => postInterestRun(tx, id, this.scope(req), body));
  }
  @Post('credit/interest-runs/:id/cancel') @HttpCode(200) @RequirePermission('credit.interest') cancelRun(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.interest.cancel', (tx) => cancelInterestRun(tx, id, body));
  }
  @Post('credit/interest-runs/:id/lines/:lineId/waive') @HttpCode(200) @RequirePermission('credit.interest') waive(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('lineId') lineId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.interest.waive', (tx) => waiveInterestLine(tx, id, lineId, body));
  }

  // ---- UC-173 write-offs ---------------------------------------------------------------------------------------------------------------------------------
  @Get('credit/write-offs') @RequirePermission('reports.receivables') writeOffs(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; customerId?: string; from?: string; to?: string }>(q, ['status', 'customerId', 'from', 'to']);
    return this.read(req, (tx) =>
      listWriteOffs(tx, {
        ...(f.status ? { status: f.status } : {}),
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        branchScope: this.scope(req),
      }),
    );
  }
  @Get('credit/write-offs/export.csv') @RequirePermission('reports.receivables') async writeOffsCsv(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    const r = await this.read(req, (tx) => listWriteOffs(tx, { branchScope: this.scope(req) }));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="write-offs.csv"');
    return toCsv(
      ['Number', 'Customer', 'Amount', 'Status', 'Reason', 'Proposed at', 'Decided at', 'Recovered'],
      r.items.map((w) => [w.number, w.customerName, w.amount, w.status, w.reason, w.proposedAt, w.decidedAt ?? '', w.recovered]),
    );
  }
  @Post('credit/write-offs') @RequirePermission('credit.writeoff') postWriteOff(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'credit.writeoff.propose', (tx) => proposeWriteOff(tx, body, this.scope(req)));
  }
  // ---- UC-356 customer credit / debit adjustments --------------------------------------------------------------------------------------------------------
  @Get('credit/adjustments') @RequirePermission('reports.receivables') adjustments(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ customerId?: string }>(q, ['customerId']);
    return this.read(req, (tx) => listAdjustments(tx, f.customerId ? { customerId: f.customerId } : {}));
  }
  @Post('credit/adjustments') @RequirePermission('credit.adjustment') postAdjustment(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    // the Idempotency-Key header is the key the domain stores; a client cannot choose a different one in the body
    const { idempotencyKey: _ignored, ...rest } = obj(body);
    const key = readIdempotencyKey(req.headers);
    return this.write(req, res, 'credit.adjustment.create', (tx) => createAdjustment(tx, { ...rest, idempotencyKey: key }, this.scope(req)));
  }
  @Get('credit/write-offs/:id') @RequirePermission('reports.receivables') writeOff(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getWriteOff(tx, id, this.scope(req)));
  }
  @Post('credit/write-offs/:id/approve') @HttpCode(200) @RequirePermission('credit.writeoff.approve') approveWo(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.writeoff.approve', (tx) => approveWriteOff(tx, id, body, this.scope(req)));
  }
  @Post('credit/write-offs/:id/reject') @HttpCode(200) @RequirePermission('credit.writeoff.approve') rejectWo(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.writeoff.reject', (tx) => rejectWriteOff(tx, id, body, this.scope(req)));
  }
  @Post('credit/write-offs/:id/recover') @HttpCode(200) @RequirePermission('credit.writeoff') recoverWo(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.writeoff.recover', (tx) => recoverWriteOff(tx, id, body, this.scope(req)));
  }

  // ---- UC-175 settlements --------------------------------------------------------------------------------------------------------------------------------
  @Get('credit/settlements') @RequirePermission('reports.receivables') settlements(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; customerId?: string }>(q, ['status', 'customerId']);
    return this.read(req, async (tx) => ({
      items: await listSettlements(tx, {
        ...(f.status ? { status: f.status } : {}),
        ...(f.customerId ? { customerId: f.customerId } : {}),
        branchScope: this.scope(req),
      }),
    }));
  }
  @Post('credit/settlements') @RequirePermission('credit.settlement') postSettlement(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'credit.settlement.propose', (tx) => proposeSettlement(tx, body, this.scope(req)));
  }
  @Get('credit/settlements/:id') @RequirePermission('reports.receivables') settlement(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSettlement(tx, id, this.scope(req)));
  }
  @Post('credit/settlements/:id/approve') @HttpCode(200) @RequirePermission('credit.settlement') approveSt(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.settlement.approve', (tx) =>
      approveSettlement(tx, id, body, { unlimited: this.has(req, 'credit.settlement.unlimited') }, this.scope(req)),
    );
  }
  @Post('credit/settlements/:id/reject') @HttpCode(200) @RequirePermission('credit.settlement') rejectSt(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.settlement.reject', (tx) => rejectSettlement(tx, id, body, this.scope(req)));
  }

  // ---- UC-174 guarantors ---------------------------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/guarantors') @RequirePermission('customer.ledger.view') guarantors(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => listGuarantors(tx, id));
  }
  @Post('customers/:id/guarantors') @RequirePermission('credit.guarantor') postGuarantor(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'credit.guarantor.add', (tx) => addGuarantor(tx, id, body));
  }
  @Delete('customers/:id/guarantors/:gid') @RequirePermission('credit.guarantor') deleteGuarantor(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('gid') gid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.guarantor.remove', (tx) => removeGuarantor(tx, id, gid));
  }

  // ---- UC-172 hold history -------------------------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/hold-history') @RequirePermission('customer.ledger.view') holds(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await holdHistory(tx, id) }));
  }

  // ---- UC-166 statement ----------------------------------------------------------------------------------------------------------------------------------
  @Get('customers/:id/statement') @RequirePermission('customer.ledger.view') statement(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
  ) {
    const f = singleValued<{ from?: string; to?: string; language?: string }>(q, ['from', 'to', 'language']);
    return this.read(req, (tx) => customerStatement(tx, id, { from: f.from ?? null, to: f.to ?? null, language: lang(f.language) }));
  }
  @Get('customers/:id/statement.html') @RequirePermission('customer.ledger.view') async statementHtml(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ from?: string; to?: string; language?: string }>(q, ['from', 'to', 'language']);
    const html = await this.read(req, (tx) => renderStatementHtml(tx, id, { from: f.from ?? null, to: f.to ?? null, language: lang(f.language) }));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return html;
  }
  @Get('customers/:id/statement.pdf') @RequirePermission('customer.ledger.view') async statementPdf(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    const pdf = await this.read(req, (tx) => renderStatementPdf(tx, id, { from: f.from ?? null, to: f.to ?? null }));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="statement.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(pdf);
  }
  /** A secure link to the statement; with `send: true` it also goes to the customer on WhatsApp through M14 (consent and quiet hours apply there). */
  @Post('customers/:id/statement/share') @HttpCode(200) @RequirePermission('receipt.create') share(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    // the right to take payments is not the right to read the ledger: sharing a statement needs both
    if (!this.has(req, 'customer.ledger.view')) throw new DomainError('FORBIDDEN', 'not permitted');
    return this.write(req, res, 'credit.statement.share', async (tx) => {
      const p = parseStatementShare(body);
      const link = await createStatementLink(tx, id, { from: p.from, to: p.to, language: p.language, ttlDays: p.ttlDays });
      const path = `/api/v1/public/statements/${link.token}`;
      const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
      const proto = String(req.headers['x-forwarded-proto'] ?? 'http');
      const url = host ? `${proto}://${host}${path}` : path;
      let message: { id: string; status: string; reason: string | null } | null = null;
      if (p.send) {
        message = await enqueueMessage(tx, {
          customerId: id,
          purpose: 'TRANSACTIONAL',
          channel: 'WHATSAPP',
          templateKey: 'credit.statement',
          bodies: { en: `Your account statement is ready: ${url}`, hi: `आपका खाता विवरण तैयार है: ${url}`, mr: `तुमचे खाते विवरण तयार आहे: ${url}` },
          sourceType: 'credit.statement',
          sourceId: id,
        });
      }
      return { path, url, expiresAt: link.expiresAt, language: link.language, message };
    });
  }
  /** Public link: opens exactly one customer's statement for the holder of an unexpired token. Rate limited like every route. */
  @Public() @Get('public/statements/:token') async publicStatement(@Param('token') token: string, @Res({ passthrough: true }) res: Res) {
    const html = await sharedStatementHtml(this.pool, token);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('Cache-Control', 'no-store');
    return html;
  }

  // ---- UC-167 ageing export ------------------------------------------------------------------------------------------------------------------------------
  @Get('reports/receivables/aging.csv') @RequirePermission('reports.receivables') async agingCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ asOn?: string; village?: string; categoryId?: string; officerId?: string; territoryId?: string }>(q, [
      'asOn',
      'village',
      'categoryId',
      'officerId',
      'territoryId',
    ]);
    const r = await this.read(req, async (tx) => {
      const asOn = f.asOn ?? (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
      return receivablesAging(tx, asOn, {
        branchScope: this.scope(req),
        ...(f.village ? { village: f.village } : {}),
        ...(f.categoryId ? { categoryId: f.categoryId } : {}),
        ...(f.officerId ? { officerId: f.officerId === 'me' ? this.me(req) : f.officerId } : {}),
        ...(f.territoryId ? { territoryId: f.territoryId } : {}),
      });
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="receivables-aging-${r.asOn}.csv"`);
    return toCsv(
      ['Customer', ...AGING_BUCKETS, 'Total', 'Advance on account'],
      [
        ...r.rows.map((x) => [x.customerName, ...AGING_BUCKETS.map((b) => x.buckets[b]), x.total, x.onAccount]),
        ['TOTAL', ...AGING_BUCKETS.map((b) => r.totals[b]), '', ''],
      ],
    );
  }
}

function lang(v: string | undefined): 'en' | 'hi' | 'mr' | null {
  if (v === undefined) return null;
  if (v === 'en' || v === 'hi' || v === 'mr') return v;
  throw new DomainError('VALIDATION_FAILED', 'language: must be one of en, hi, mr', { errors: [{ field: 'language', message: 'must be one of en, hi, mr' }] });
}
