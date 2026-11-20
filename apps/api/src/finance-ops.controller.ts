// Franchise-scope M10 slice B API: expenses and their approval, petty cash, bank statements and reconciliation, budgets, the exception queue, year-end closing, accounting export, cash flow,
// working capital, consolidation, inter-branch transactions and the tax-liability check. Thin adapters over #finance: the tenant comes ONLY from the verified token, every route declares a
// permission, every mutation requires an Idempotency-Key and runs in one tenant transaction, and a branch-restricted user is limited to their branches in SQL.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, add, dec, sub, toFixed } from '#kernel';
import type { Pool } from '#db';
import { billsDue, purchaseRegister } from '#procurement';
import { receivablesDue } from '#credit';
import { payrollDue } from '#hr';
import { salesRegister } from '#sales';
import {
  acceptSuggestion,
  accountMovement,
  acknowledgeException,
  approveBudget,
  approveCount,
  approveExpense,
  autoMatch,
  budgetVariance,
  buildForecast,
  cashAndBankBalance,
  cashFlowActual,
  closeYear,
  consolidation,
  countFund,
  createBudget,
  createEntryFromLine,
  createExpense,
  createFund,
  createIntercompany,
  createTemplate,
  expenseReport,
  generateRecurring,
  getBudget,
  getExpense,
  importStatement,
  listBudgets,
  listCounts,
  listExceptions,
  listExpenses,
  listExports,
  listFunds,
  listIntercompany,
  listLines,
  listMappings,
  listTemplates,
  matchManually,
  payExpense,
  pettyExpense,
  recurringExpensesNext,
  reconciliationStatement,
  rejectBudget,
  rejectCount,
  rejectExpense,
  reopenReconciliation,
  replenishFund,
  resolveException,
  reverseExpense,
  reviseBudget,
  runExport,
  saveMappings,
  seasonalCash,
  setTemplateActive,
  signReconciliation,
  submitBudget,
  deleteBudget,
  submitExpense,
  deleteExpense,
  unmatch,
  updateBudget,
  updateExpense,
  updateFund,
  workingCapital,
  yearEndView,
} from '#finance';
import type { FinanceAccess } from '#finance';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { returnsComparison, runExceptionChecks } from './finance-checks.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const ist = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

@Controller()
export class FinanceOpsController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private access(req: AuthedRequest): FinanceAccess {
    return { scope: req.subject!.branchScope, perms: req.subject!.permissions ?? [] };
  }
  private wholeFranchise(req: AuthedRequest, what: string): void {
    if (req.subject!.branchScope.length > 0) throw new DomainError('FORBIDDEN', `${what} covers every branch; ask a user without a branch restriction`);
  }

  // ---- UC-185 / 367 expenses ----------------------------------------------------------------------------------------------------------------------------
  @Get('finance/expenses') @RequirePermission('finance.account.view') expenses(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; from?: string; to?: string; q?: string; limit?: string }>(q, ['status', 'from', 'to', 'q', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listExpenses(tx, this.access(req), {
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('finance/expenses') @RequirePermission('finance.expense.create') postExpense(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.expense.create', (tx) => createExpense(tx, this.access(req), body));
  }
  @Get('finance/expenses/:id') @RequirePermission('finance.account.view') expense(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getExpense(tx, id));
  }
  @Put('finance/expenses/:id') @RequirePermission('finance.expense.create') putExpense(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.expense.update', (tx) => updateExpense(tx, this.access(req), id, this.clean(b), v), { id, v });
  }
  @Delete('finance/expenses/:id') @HttpCode(204) @RequirePermission('finance.expense.create') async deleteExp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    await this.write(
      req,
      res,
      'finance.expense.delete',
      async (tx) => {
        await deleteExpense(tx, id);
        return null;
      },
      { id },
    );
  }
  @Post('finance/expenses/:id/submit') @HttpCode(200) @RequirePermission('finance.expense.create') submitExp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.expense.submit', (tx) => submitExpense(tx, id), { id });
  }
  @Post('finance/expenses/:id/approve') @HttpCode(200) @RequirePermission('finance.expense.approve') approveExp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.expense.approve', (tx) => approveExpense(tx, id), { id });
  }
  @Post('finance/expenses/:id/reject') @HttpCode(200) @RequirePermission('finance.expense.approve') rejectExp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.expense.reject', (tx) => rejectExpense(tx, id, body), { id });
  }
  @Post('finance/expenses/:id/pay') @HttpCode(200) @RequirePermission('finance.expense.pay') payExp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.expense.pay', (tx) => payExpense(tx, this.access(req), id, body), { id });
  }
  @Post('finance/expenses/:id/reverse') @HttpCode(200) @RequirePermission('finance.voucher.reverse') reverseExp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.expense.reverse', (tx) => reverseExpense(tx, id, body), { id });
  }
  @Get('reports/expenses') @RequirePermission('reports.financial') expensesReport(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, (tx) => expenseReport(tx, this.access(req), { ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) }));
  }
  @Get('finance/expense-templates') @RequirePermission('finance.account.view') templates(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTemplates(tx) }));
  }
  @Post('finance/expense-templates') @RequirePermission('finance.expense.create') postTemplate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.expense_template.create', (tx) => createTemplate(tx, this.access(req), body));
  }
  @Post('finance/expense-templates/generate') @HttpCode(200) @RequirePermission('finance.expense.create') generate(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.expense_template.generate', (tx) => generateRecurring(tx));
  }
  @Patch('finance/expense-templates/:id') @RequirePermission('finance.expense.create') patchTemplate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.expense_template.update', (tx) => setTemplateActive(tx, id, b.active === true, v), { id, v });
  }

  // ---- UC-198 petty cash --------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/petty-cash') @RequirePermission('finance.account.view') funds(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listFunds(tx, this.access(req)) }));
  }
  @Post('finance/petty-cash') @RequirePermission('finance.pettycash.manage') postFund(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.petty.create', (tx) => createFund(tx, this.access(req), body));
  }
  @Patch('finance/petty-cash/:id') @RequirePermission('finance.pettycash.manage') patchFund(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.petty.update', (tx) => updateFund(tx, this.access(req), id, this.clean(b), v), { id, v });
  }
  @Post('finance/petty-cash/:id/expense') @RequirePermission('finance.pettycash.manage') pettyExp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.petty.expense', (tx) => pettyExpense(tx, this.access(req), id, body), { id });
  }
  @Post('finance/petty-cash/:id/replenish') @RequirePermission('finance.pettycash.manage') replenish(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.petty.replenish', (tx) => replenishFund(tx, this.access(req), id, body), { id });
  }
  @Get('finance/petty-cash/:id/counts') @RequirePermission('finance.account.view') counts(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listCounts(tx, this.access(req), id) }));
  }
  @Post('finance/petty-cash/:id/count') @RequirePermission('finance.pettycash.manage') count(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.petty.count', (tx) => countFund(tx, this.access(req), id, body), { id });
  }
  @Post('finance/petty-cash/counts/:id/approve') @HttpCode(200) @RequirePermission('finance.voucher.approve') approvePettyCount(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.petty.count.approve', (tx) => approveCount(tx, this.access(req), id), { id });
  }
  @Post('finance/petty-cash/counts/:id/reject') @HttpCode(200) @RequirePermission('finance.voucher.approve') rejectPettyCount(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.petty.count.reject', (tx) => rejectCount(tx, this.access(req), id, body), { id });
  }

  // ---- UC-187 / 358 / 359 bank statements and reconciliation ----------------------------------------------------------------------------------------
  @Post('finance/bank-statements/import') @RequirePermission('finance.bankrec.manage') importBank(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.bankrec.import', (tx) => importStatement(tx, this.access(req), body));
  }
  @Get('finance/bank-statements/lines') @RequirePermission('finance.account.view') bankLines(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ bankAccountId?: string; status?: string; limit?: string }>(q, ['bankAccountId', 'status', 'limit']);
    if (!f.bankAccountId)
      throw new DomainError('VALIDATION_FAILED', 'bankAccountId: is required', { errors: [{ field: 'bankAccountId', message: 'is required' }] });
    return this.read(req, async (tx) => ({
      items: await listLines(tx, this.access(req), {
        bankAccountId: f.bankAccountId!,
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('finance/bank-statements/:bankAccountId/auto-match') @HttpCode(200) @RequirePermission('finance.bankrec.manage') autoMatchRoute(
    @Req() req: AuthedRequest,
    @Param('bankAccountId') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.bankrec.automatch', (tx) => autoMatch(tx, this.access(req), id), { id });
  }
  @Post('finance/bank-lines/:id/accept') @HttpCode(200) @RequirePermission('finance.bankrec.manage') acceptLine(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.bankrec.accept', (tx) => acceptSuggestion(tx, this.access(req), id), { id });
  }
  @Post('finance/bank-lines/:id/match') @HttpCode(200) @RequirePermission('finance.bankrec.manage') matchLine(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.bankrec.match', (tx) => matchManually(tx, this.access(req), id, body), { id });
  }
  @Post('finance/bank-lines/:id/unmatch') @HttpCode(200) @RequirePermission('finance.bankrec.manage') unmatchLine(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.bankrec.unmatch', (tx) => unmatch(tx, this.access(req), id), { id });
  }
  @Post('finance/bank-lines/:id/entry') @HttpCode(200) @RequirePermission('finance.bankrec.manage') entryLine(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.bankrec.entry', (tx) => createEntryFromLine(tx, this.access(req), id, body), { id });
  }
  @Get('finance/bank-reconciliation/:bankAccountId') @RequirePermission('finance.account.view') recStatement(
    @Req() req: AuthedRequest,
    @Param('bankAccountId') id: string,
    @Query() q: unknown,
  ) {
    const f = singleValued<{ asOn?: string; statementBalance?: string }>(q, ['asOn', 'statementBalance']);
    return this.read(req, (tx) => reconciliationStatement(tx, this.access(req), id, f.asOn ?? ist(), f.statementBalance));
  }
  @Post('finance/bank-reconciliation/:bankAccountId/sign') @HttpCode(200) @RequirePermission('finance.bankrec.manage') signRec(
    @Req() req: AuthedRequest,
    @Param('bankAccountId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.bankrec.sign', (tx) => signReconciliation(tx, this.access(req), id, body), { id });
  }
  @Post('finance/bank-reconciliation/:bankAccountId/reopen') @HttpCode(200) @RequirePermission('finance.period.reopen') reopenRec(
    @Req() req: AuthedRequest,
    @Param('bankAccountId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    return this.write(
      req,
      res,
      'finance.bankrec.reopen',
      async (tx) => {
        await reopenReconciliation(tx, this.access(req), id, String(b.asOn ?? ''), String(b.reason ?? ''));
        return { reopened: true };
      },
      { id },
    );
  }

  // ---- UC-366 budgets -------------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/budgets') @RequirePermission('finance.account.view') budgets(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listBudgets(tx) }));
  }
  @Post('finance/budgets') @RequirePermission('finance.budget.manage') postBudget(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.budget.create', (tx) => createBudget(tx, body));
  }
  @Post('finance/budgets/revise') @RequirePermission('finance.budget.manage') reviseBudgetRoute(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.budget.revise', (tx) => reviseBudget(tx, String(obj(body).fyLabel ?? '')));
  }
  @Get('finance/budgets/:id') @RequirePermission('finance.account.view') budget(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getBudget(tx, id));
  }
  @Put('finance/budgets/:id') @RequirePermission('finance.budget.manage') putBudget(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.budget.update', (tx) => updateBudget(tx, id, body), { id });
  }
  @Delete('finance/budgets/:id') @HttpCode(204) @RequirePermission('finance.budget.manage') async deleteBudgetRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    await this.write(
      req,
      res,
      'finance.budget.delete',
      async (tx) => {
        await deleteBudget(tx, id);
        return null;
      },
      { id },
    );
  }
  @Post('finance/budgets/:id/submit') @HttpCode(200) @RequirePermission('finance.budget.manage') submitBudgetRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.budget.submit', (tx) => submitBudget(tx, id), { id });
  }
  @Post('finance/budgets/:id/approve') @HttpCode(200) @RequirePermission('finance.budget.approve') approveBudgetRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.budget.approve', (tx) => approveBudget(tx, id), { id });
  }
  @Post('finance/budgets/:id/reject') @HttpCode(200) @RequirePermission('finance.budget.approve') rejectBudgetRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.budget.reject', (tx) => rejectBudget(tx, id, body), { id });
  }
  @Get('reports/budget-variance') @RequirePermission('reports.financial') variance(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ fyLabel?: string; from?: string; to?: string; branchId?: string }>(q, ['fyLabel', 'from', 'to', 'branchId']);
    if (!f.fyLabel) throw new DomainError('VALIDATION_FAILED', 'fyLabel: is required', { errors: [{ field: 'fyLabel', message: 'is required' }] });
    return this.read(req, (tx) =>
      budgetVariance(tx, this.access(req), {
        fyLabel: f.fyLabel!,
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.branchId ? { branchId: f.branchId } : {}),
      }),
    );
  }

  // ---- UC-368 exception queue -------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/exceptions') @RequirePermission('finance.account.view') exceptions(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; code?: string }>(q, ['status', 'code']);
    return this.read(req, async (tx) => ({
      items: await listExceptions(tx, { ...(f.status ? { status: f.status.toUpperCase() } : {}), ...(f.code ? { code: f.code } : {}) }),
    }));
  }
  @Post('finance/exceptions/run-checks') @HttpCode(200) @RequirePermission('finance.exception.manage') runChecks(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    this.wholeFranchise(req, 'the reconciliation checks');
    return this.write(req, res, 'finance.exception.run', (tx) => runExceptionChecks(tx));
  }
  @Post('finance/exceptions/:id/acknowledge') @HttpCode(200) @RequirePermission('finance.exception.manage') ack(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.exception.ack', (tx) => acknowledgeException(tx, id), { id });
  }
  @Post('finance/exceptions/:id/resolve') @HttpCode(200) @RequirePermission('finance.exception.manage') resolve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.exception.resolve', (tx) => resolveException(tx, id, body), { id });
  }

  // ---- UC-196 year-end -----------------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/year-end/:fyId') @RequirePermission('finance.account.view') yearEnd(@Req() req: AuthedRequest, @Param('fyId') id: string) {
    return this.read(req, (tx) => yearEndView(tx, id));
  }
  @Post('finance/year-end/:fyId/close') @HttpCode(200) @RequirePermission('finance.yearend.close') close(
    @Req() req: AuthedRequest,
    @Param('fyId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    this.wholeFranchise(req, 'the year-end closing');
    return this.write(req, res, 'finance.yearend.close', (tx) => closeYear(tx, id, body), { id });
  }

  // ---- UC-200 / 369 export ---------------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/export/mappings') @RequirePermission('finance.export.run') mappings(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listMappings(tx) }));
  }
  @Put('finance/export/mappings') @RequirePermission('finance.export.run') putMappings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.export.mapping', (tx) => saveMappings(tx, body));
  }
  @Post('finance/export') @HttpCode(200) @RequirePermission('finance.export.run') runExportRoute(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    this.wholeFranchise(req, 'the accounting export');
    return this.write(req, res, 'finance.export.run', (tx) => runExport(tx, body));
  }
  @Get('finance/export/history') @RequirePermission('finance.export.run') exportHistory(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listExports(tx) }));
  }

  // ---- cash flow, working capital, consolidation, tax check ---------------------------------------------------------------------------------------------------
  @Get('reports/cash-flow') @RequirePermission('reports.financial') cashFlow(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; branchId?: string }>(q, ['from', 'to', 'branchId']);
    return this.read(req, (tx) =>
      cashFlowActual(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.branchId ? { branchId: f.branchId } : {}),
      }),
    );
  }
  @Get('reports/cash-flow/forecast') @RequirePermission('reports.financial') forecast(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ days?: string }>(q, ['days']);
    this.wholeFranchise(req, 'the cash-flow forecast');
    const days = Math.min(Math.max(Number(f.days ?? 90) || 90, 30), 180);
    return this.read(req, async (tx) => {
      const from = ist();
      const to = addDays(from, days);
      const [opening, recv, bills, recurring, payroll] = await Promise.all([
        cashAndBankBalance(tx, this.access(req)),
        receivablesDue(tx, { from, to }),
        billsDue(tx, { from, to }),
        recurringExpensesNext(tx, days),
        payrollDue(tx),
      ]);
      return {
        from,
        to,
        days,
        ...buildForecast({ openingCash: opening, receivablesDue: recv, billsDue: bills, recurringExpenses: recurring, payrollDue: payroll, days }),
      };
    });
  }
  @Get('reports/working-capital') @RequirePermission('reports.financial') wc(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOn?: string; days?: string }>(q, ['asOn', 'days']);
    return this.read(req, async (tx) => ({
      ...(await workingCapital(tx, this.access(req), { ...(f.asOn ? { asOn: f.asOn } : {}), ...(f.days ? { days: Number(f.days) } : {}) })),
      seasonal: await seasonalCash(tx, this.access(req), 12),
    }));
  }
  @Get('reports/consolidation') @RequirePermission('reports.financial') consolidationRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOn?: string; from?: string }>(q, ['asOn', 'from']);
    return this.read(req, (tx) => consolidation(tx, this.access(req), { ...(f.asOn ? { asOn: f.asOn } : {}), ...(f.from ? { from: f.from } : {}) }));
  }
  /** UC-360: the tax in the sales and purchase registers against what the books hold on the output and input tax accounts. A difference is shown, never adjusted. */
  @Get('reports/tax-reconciliation') @RequirePermission('reports.financial') taxRec(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    this.wholeFranchise(req, 'the tax reconciliation');
    return this.read(req, async (tx) => {
      const to = f.to ?? ist();
      const y = Number(to.slice(0, 4));
      const from = f.from ?? `${Number(to.slice(5, 7)) >= 4 ? y : y - 1}-04-01`;
      const sales = await salesRegister(tx, { from, to, scope: [] });
      const purchases = await purchaseRegister(tx, { from, to });
      const taxOf = (t: Record<string, string>): bigint => add(add(dec(t.cgst ?? '0'), dec(t.sgst ?? '0')), dec(t.igst ?? '0'));
      const outReg = taxOf(sales.totals as Record<string, string>);
      const inReg = taxOf(purchases.totals as Record<string, string>);
      const outBooks = -dec(await accountMovement(tx, { code: '2200', from, to }));
      const inBooks = dec(await accountMovement(tx, { code: '1300', from, to }));
      const m = (v: bigint): string => toFixed(v, 2);
      const monthStart = `${to.slice(0, 7)}-01`;
      const gstr3b = await returnsComparison(tx, { from: monthStart, to, movement: (code) => accountMovement(tx, { code, from: monthStart, to }) });
      return {
        from,
        to,
        gstr3b,
        output: { register: m(outReg), books: m(outBooks), difference: m(sub(outReg, outBooks)), reconciled: sub(outReg, outBooks) === 0n, account: '2200' },
        input: { register: m(inReg), books: m(inBooks), difference: m(sub(inReg, inBooks)), reconciled: sub(inReg, inBooks) === 0n, account: '1300' },
        netPayableByRegisters: m(sub(outReg, inReg)),
        netPayableByBooks: m(sub(outBooks, inBooks)),
        note: 'Data for a qualified person to review; this is not a return and not tax advice.',
      };
    });
  }

  // ---- UC-370 inter-branch ---------------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/intercompany') @RequirePermission('finance.account.view') intercompany(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listIntercompany(tx, this.access(req)) }));
  }
  @Post('finance/intercompany') @RequirePermission('finance.intercompany.manage') postIntercompany(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.intercompany.create', (tx) => createIntercompany(tx, this.access(req), body));
  }
}
