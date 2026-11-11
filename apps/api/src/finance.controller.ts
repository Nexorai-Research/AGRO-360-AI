// Franchise-scope M10 Accounting & Finance API (UC-176..199): chart of accounts and groups, cost centres, vouchers (journal, payment, receipt, contra), opening balances, bank accounts, periods
// and the financial reports. Thin adapters over #finance: the tenant comes ONLY from the verified token, every route declares a permission, every mutation requires an Idempotency-Key and
// runs in one tenant transaction, and a branch-restricted user is limited to their branches in SQL.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import {
  cashByBranch,
  listPostingRules,
  postGatewayFee,
  postIneligibleInputTax,
  renderVoucherHtml,
  setPostingRule,
  approveVoucher,
  balanceSheet,
  cancelVoucher,
  cashBook,
  createAccount,
  createBankAccount,
  createCostCentre,
  createGroup,
  createVoucher,
  dayBook,
  generalLedger,
  getAccount,
  getBankAccount,
  getFinanceSettings,
  getJournal,
  getOpening,
  getVoucher,
  listAccounts,
  listBankAccounts,
  listCostCentres,
  listGroups,
  listJournals,
  listVouchers,
  lockPeriod,
  periodsOverview,
  postVoucher,
  profitLoss,
  profitLossByDimension,
  rejectVoucher,
  reverseJournalById,
  reverseVoucher,
  saveOpening,
  submitVoucher,
  toCsv,
  trialBalance,
  unlockPeriod,
  updateAccount,
  updateBankAccount,
  updateCostCentre,
  updateFinanceSettings,
  updateVoucher,
} from '#finance';
import type { BankCipher, FinanceAccess, VoucherKind } from '#finance';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { controlChecks } from './finance-checks.ts';
import { PDF_MIME, XLSX_MIME, toPdf, toXlsx } from '#reporting';
import type { Cell, ExportColumn } from '#reporting';
import { KYC_CIPHER, PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const KINDS: Readonly<Record<string, VoucherKind>> = { journal: 'JOURNAL', payment: 'PAYMENT', receipt: 'RECEIPT', contra: 'CONTRA' };
const flag = (v: string | undefined): boolean | undefined => (v === undefined ? undefined : v === 'true' || v === '1');
const csv = (res: Res, name: string, head: string[], rows: unknown[][]): string => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  return toCsv(head, rows);
};

type RangeQ = { from?: string; to?: string; asOn?: string; branchId?: string; costCentreId?: string; includeZero?: string };
const RANGE = ['from', 'to', 'asOn', 'branchId', 'costCentreId', 'includeZero'] as const;
const pick = (q: RangeQ) => ({
  ...(q.from ? { from: q.from } : {}),
  ...(q.to ? { to: q.to } : {}),
  ...(q.asOn ? { asOn: q.asOn } : {}),
  ...(q.branchId ? { branchId: q.branchId } : {}),
  ...(q.costCentreId ? { costCentreId: q.costCentreId } : {}),
  ...(q.includeZero === 'true' ? { includeZero: true } : {}),
});

@Controller()
export class FinanceController extends CrmBase {
  private readonly cipher: BankCipher | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(KYC_CIPHER) cipher: BankCipher | null) {
    super(pool);
    this.cipher = cipher;
  }
  private access(req: AuthedRequest): FinanceAccess {
    return { scope: req.subject!.branchScope, perms: req.subject!.permissions ?? [] };
  }

  // ---- UC-176 chart of accounts ------------------------------------------------------------------------------------------------------------------------
  @Get('finance/accounts') @RequirePermission('finance.account.view') accounts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ type?: string; active?: string; cashBank?: string; q?: string; balances?: string }>(q, [
      'type',
      'active',
      'cashBank',
      'q',
      'balances',
    ]);
    return this.read(req, async (tx) => ({
      items: await listAccounts(tx, {
        ...(f.type ? { type: f.type } : {}),
        ...(flag(f.active) !== undefined ? { active: flag(f.active)! } : {}),
        ...(flag(f.cashBank) ? { cashBank: true } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(flag(f.balances) ? { withBalances: true } : {}),
      }),
    }));
  }
  @Get('finance/accounts/:id') @RequirePermission('finance.account.view') account(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getAccount(tx, id));
  }
  @Post('finance/accounts') @RequirePermission('finance.account.manage') postAccount(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.account.create', (tx) => createAccount(tx, body));
  }
  @Patch('finance/accounts/:id') @RequirePermission('finance.account.manage') patchAccount(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.account.update', (tx) => updateAccount(tx, id, this.clean(b), v), { id, v });
  }
  @Get('finance/account-groups') @RequirePermission('finance.account.view') groups(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listGroups(tx) }));
  }
  @Post('finance/account-groups') @RequirePermission('finance.account.manage') postGroup(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.group.create', (tx) => createGroup(tx, body));
  }

  // ---- UC-194 cost centres ------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/cost-centres') @RequirePermission('finance.account.view') costCentres(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ active?: string }>(q, ['active']);
    return this.read(req, async (tx) => ({ items: await listCostCentres(tx, flag(f.active) === undefined ? {} : { active: flag(f.active)! }) }));
  }
  @Post('finance/cost-centres') @RequirePermission('finance.account.manage') postCostCentre(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.cost_centre.create', (tx) => createCostCentre(tx, body));
  }
  @Patch('finance/cost-centres/:id') @RequirePermission('finance.account.manage') patchCostCentre(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.cost_centre.update', (tx) => updateCostCentre(tx, id, this.clean(b), v), { id, v });
  }

  // ---- settings -------------------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/settings') @RequirePermission('finance.account.view') settings(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getFinanceSettings(tx));
  }
  @Put('finance/settings') @RequirePermission('finance.settings.manage') putSettings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.settings.update', (tx) => updateFinanceSettings(tx, this.clean(b), v), { v });
  }

  // ---- UC-182..184 vouchers ----------------------------------------------------------------------------------------------------------------------------
  @Get('finance/vouchers') @RequirePermission('finance.account.view') vouchers(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ kind?: string; status?: string; from?: string; to?: string; q?: string; limit?: string }>(q, [
      'kind',
      'status',
      'from',
      'to',
      'q',
      'limit',
    ]);
    return this.read(req, async (tx) => ({
      items: await listVouchers(tx, this.access(req), {
        ...(f.kind ? { kind: f.kind.toUpperCase() } : {}),
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('finance/vouchers/:kind') @RequirePermission('finance.voucher.create') postVoucherRoute(
    @Req() req: AuthedRequest,
    @Param('kind') kind: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const k = KINDS[kind];
    if (!k) throw new DomainError('NOT_FOUND', 'voucher type not found');
    res.status(201);
    return this.write(req, res, `finance.voucher.create.${kind}`, (tx) => createVoucher(tx, this.access(req), k, body), { kind });
  }
  // ---- UC-177 / 178 / 179 / 180 / 183 -------------------------------------------------------------------------------------------------------------
  @Get('finance/posting-rules') @RequirePermission('finance.account.view') postingRules(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => listPostingRules(tx));
  }
  @Post('finance/posting-rules') @RequirePermission('finance.settings.manage') postingRuleSet(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.posting_rule.set', (tx) => setPostingRule(tx, body));
  }
  @Post('finance/ineligible-input-tax') @HttpCode(200) @RequirePermission('finance.voucher.create') ineligibleItc(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.itc.ineligible', (tx) => postIneligibleInputTax(tx, this.access(req), body));
  }
  @Post('finance/gateway-fees') @HttpCode(200) @RequirePermission('finance.voucher.create') gatewayFee(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.gateway_fee.post', (tx) => postGatewayFee(tx, this.access(req), body));
  }
  @Get('reports/cash-by-branch') @RequirePermission('reports.financial') cashByBranchRoute(@Req() req: AuthedRequest, @Query('asOn') asOn?: string) {
    return this.read(req, (tx) => cashByBranch(tx, this.access(req), { ...(asOn ? { asOn } : {}) }));
  }
  @Get('finance/vouchers/:id/print') @RequirePermission('finance.account.view') async voucherPrint(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = await this.read(req, (tx) => getVoucher(tx, id));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return new StreamableFile(Buffer.from(renderVoucherHtml(v as never), 'utf8'));
  }
  @Get('finance/vouchers/:id') @RequirePermission('finance.account.view') voucher(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getVoucher(tx, id));
  }
  @Put('finance/vouchers/:id') @RequirePermission('finance.voucher.create') putVoucher(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.voucher.update', (tx) => updateVoucher(tx, this.access(req), id, this.clean(b), v), { id, v });
  }
  @Post('finance/vouchers/:id/post') @HttpCode(200) @RequirePermission('finance.voucher.create') post(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.voucher.post', (tx) => postVoucher(tx, this.access(req), id), { id });
  }
  @Post('finance/vouchers/:id/submit') @HttpCode(200) @RequirePermission('finance.voucher.create') submit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.voucher.submit', (tx) => submitVoucher(tx, id), { id });
  }
  @Post('finance/vouchers/:id/approve') @HttpCode(200) @RequirePermission('finance.voucher.approve') approve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.voucher.approve', (tx) => approveVoucher(tx, this.access(req), id), { id });
  }
  @Post('finance/vouchers/:id/reject') @HttpCode(200) @RequirePermission('finance.voucher.approve') reject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.voucher.reject', (tx) => rejectVoucher(tx, id, body), { id });
  }
  @Post('finance/vouchers/:id/cancel') @HttpCode(200) @RequirePermission('finance.voucher.create') cancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.voucher.cancel', (tx) => cancelVoucher(tx, id), { id });
  }
  @Post('finance/vouchers/:id/reverse') @HttpCode(200) @RequirePermission('finance.voucher.reverse') reverse(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.voucher.reverse', (tx) => reverseVoucher(tx, id, body), { id });
  }

  // ---- journals ("accounting entries" of any document), UC-197 ----------------------------------------------------------------------------------
  @Get('finance/journals') @RequirePermission('finance.account.view') journals(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ sourceType?: string; sourceId?: string; from?: string; to?: string; type?: string; limit?: string }>(q, [
      'sourceType',
      'sourceId',
      'from',
      'to',
      'type',
      'limit',
    ]);
    return this.read(req, async (tx) => ({
      items: await listJournals(tx, this.access(req), {
        ...(f.sourceType ? { sourceType: f.sourceType } : {}),
        ...(f.sourceId ? { sourceId: f.sourceId } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.type ? { type: f.type } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Get('finance/journals/:id') @RequirePermission('finance.account.view') journal(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getJournal(tx, this.access(req), id));
  }
  @Post('finance/journals/:id/reverse') @HttpCode(200) @RequirePermission('finance.voucher.reverse') reverseJournal(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.journal.reverse', (tx) => reverseJournalById(tx, id, body), { id });
  }

  // ---- UC-177 opening balances ----------------------------------------------------------------------------------------------------------------------------
  @Get('finance/opening-balances') @RequirePermission('finance.account.view') opening(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getOpening(tx));
  }
  @Post('finance/opening-balances') @RequirePermission('finance.opening.manage') postOpening(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.opening.save', (tx) => saveOpening(tx, this.access(req), body));
  }

  // ---- UC-186 bank accounts --------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/bank-accounts') @RequirePermission('finance.account.view') banks(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ active?: string }>(q, ['active']);
    return this.read(req, async (tx) => ({
      items: await listBankAccounts(tx, this.access(req), flag(f.active) === undefined ? {} : { active: flag(f.active)! }),
    }));
  }
  @Get('finance/bank-accounts/:id') @RequirePermission('finance.account.view') bank(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getBankAccount(tx, this.access(req), id));
  }
  @Post('finance/bank-accounts') @RequirePermission('finance.bank.manage') postBank(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'finance.bank.create', (tx) => createBankAccount(tx, this.access(req), this.cipher, body));
  }
  @Patch('finance/bank-accounts/:id') @RequirePermission('finance.bank.manage') patchBank(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'finance.bank.update', (tx) => updateBankAccount(tx, this.access(req), id, this.clean(b), v), { id, v });
  }

  // ---- UC-195 periods ------------------------------------------------------------------------------------------------------------------------------------------
  @Get('finance/periods') @RequirePermission('finance.account.view') periods(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await periodsOverview(tx) }));
  }
  @Post('finance/periods/:id/lock') @HttpCode(200) @RequirePermission('finance.period.lock') lock(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.period.lock', (tx) => lockPeriod(tx, id, body), { id });
  }
  @Post('finance/periods/:id/unlock') @HttpCode(200) @RequirePermission('finance.period.reopen') unlock(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'finance.period.unlock', (tx) => unlockPeriod(tx, id, body), { id });
  }

  // ---- D2708 section 7: each sub-ledger against its control account (receivables 1100, payables 2010, inventory 1200, GRNI 2100) -------------------------------------
  @Get('finance/reconciliation') @RequirePermission('reports.financial') async reconciliation(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOn?: string }>(q, ['asOn']);
    // a control account holds the whole franchise, so a branch-restricted user cannot be given a partial answer
    if (req.subject!.branchScope.length > 0)
      throw new DomainError('FORBIDDEN', 'the control-account reconciliation covers every branch; ask a user without a branch restriction');
    const stock = this.has(req, 'inventory.value.view');
    return this.read(req, (tx) => controlChecks(tx, { asOn: f.asOn, stock }));
  }

  // ---- reports (UC-188..193, 199): JSON, and the same figures as CSV -----------------------------------------------------------------------------------------
  @Get('reports/trial-balance') @RequirePermission('reports.financial') tb(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<RangeQ>(q, RANGE);
    return this.read(req, (tx) => trialBalance(tx, this.access(req), pick(f)));
  }
  @Get('reports/trial-balance.csv') @RequirePermission('reports.financial') async tbCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<RangeQ>(q, RANGE);
    const r = await this.read(req, (tx) => trialBalance(tx, this.access(req), pick(f)));
    return csv(
      res,
      `trial-balance-${r.to}.csv`,
      ['Code', 'Account', 'Group', 'Opening Dr', 'Opening Cr', 'Debit', 'Credit', 'Closing Dr', 'Closing Cr'],
      [
        ...r.rows.map((x) => [x.code, x.name, x.groupName ?? '', x.openingDr, x.openingCr, x.debit, x.credit, x.closingDr, x.closingCr]),
        ['', 'Total', '', r.totals.openingDr, r.totals.openingCr, r.totals.debit, r.totals.credit, r.totals.closingDr, r.totals.closingCr],
      ],
    );
  }
  /** UC-190: the same trial balance as an Excel file or a PDF (built-in writers, no library). */
  private async tbTable(req: AuthedRequest, q: unknown) {
    const f = singleValued<RangeQ>(q, RANGE);
    const r = await this.read(req, (tx) => trialBalance(tx, this.access(req), pick(f)));
    const columns: ExportColumn[] = [
      { key: 'code', label: 'Code' },
      { key: 'name', label: 'Account' },
      { key: 'group', label: 'Group' },
      { key: 'openingDr', label: 'Opening Dr' },
      { key: 'openingCr', label: 'Opening Cr' },
      { key: 'debit', label: 'Debit' },
      { key: 'credit', label: 'Credit' },
      { key: 'closingDr', label: 'Closing Dr' },
      { key: 'closingCr', label: 'Closing Cr' },
    ];
    const rows: Record<string, Cell>[] = [
      ...r.rows.map((x) => ({
        code: x.code,
        name: x.name,
        group: x.groupName ?? '',
        openingDr: x.openingDr,
        openingCr: x.openingCr,
        debit: x.debit,
        credit: x.credit,
        closingDr: x.closingDr,
        closingCr: x.closingCr,
      })),
      { code: '', name: 'Total', group: '', ...r.totals },
    ];
    return { columns, rows, to: r.to };
  }
  @Get('reports/trial-balance.xlsx') @RequirePermission('reports.financial') async tbXlsx(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const t = await this.tbTable(req, q);
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="trial-balance-${t.to}.xlsx"`);
    return new StreamableFile(toXlsx(t.columns, t.rows, 'Trial balance'));
  }
  @Get('reports/trial-balance.pdf') @RequirePermission('reports.financial') async tbPdf(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const t = await this.tbTable(req, q);
    res.setHeader('Content-Type', PDF_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="trial-balance-${t.to}.pdf"`);
    return new StreamableFile(toPdf(t.columns, t.rows, 'Trial balance'));
  }
  @Get('reports/profit-loss') @RequirePermission('reports.financial') pl(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<RangeQ & { compare?: string }>(q, [...RANGE, 'compare']);
    return this.read(req, (tx) => profitLoss(tx, this.access(req), { ...pick(f), compare: flag(f.compare) === true }));
  }
  @Get('reports/profit-loss.csv') @RequirePermission('reports.financial') async plCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<RangeQ>(q, RANGE);
    const r = await this.read(req, (tx) => profitLoss(tx, this.access(req), pick(f)));
    const rows: unknown[][] = [];
    for (const s of r.current.sections) {
      rows.push([s.label, '', s.total]);
      for (const l of s.lines) rows.push([`  ${l.name}`, l.code, l.amount]);
    }
    rows.push(['Gross profit', '', r.current.grossProfit], ['Net profit', '', r.current.netProfit]);
    return csv(res, `profit-loss-${r.to}.csv`, ['Line', 'Code', 'Amount'], rows);
  }
  @Get('reports/profit-loss/by-branch') @RequirePermission('reports.financial') plBranch(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; dimension?: string }>(q, ['from', 'to', 'dimension']);
    return this.read(req, (tx) =>
      profitLossByDimension(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.dimension === 'cost_centre' ? { dimension: 'cost_centre' as const } : {}),
      }),
    );
  }
  @Get('reports/profit-loss/by-branch.csv') @RequirePermission('reports.financial') async plBranchCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ from?: string; to?: string; dimension?: string }>(q, ['from', 'to', 'dimension']);
    const r = await this.read(req, (tx) =>
      profitLossByDimension(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.dimension === 'cost_centre' ? { dimension: 'cost_centre' as const } : {}),
      }),
    );
    const cols = [...r.columns.map((c) => c.name), 'Consolidated'];
    const line = (label: string, pick: (p: (typeof r)['consolidated']) => string): unknown[] => [
      label,
      ...r.columns.map((c) => pick(c.pl)),
      pick(r.consolidated),
    ];
    return csv(
      res,
      `profit-loss-by-${r.dimension}-${r.to}.csv`,
      ['Line', ...cols],
      [
        line('Net sales', (p) => p.netSales),
        line('Cost of sales', (p) => p.costOfSales),
        line('Gross profit', (p) => p.grossProfit),
        line('Operating expenses', (p) => p.operatingExpenses),
        line('Other income', (p) => p.otherIncome),
        line('Net profit', (p) => p.netProfit),
      ],
    );
  }
  @Get('reports/balance-sheet') @RequirePermission('reports.financial') bs(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<RangeQ>(q, RANGE);
    return this.read(req, (tx) => balanceSheet(tx, this.access(req), pick(f)));
  }
  @Get('reports/balance-sheet.csv') @RequirePermission('reports.financial') async bsCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<RangeQ>(q, RANGE);
    const r = await this.read(req, (tx) => balanceSheet(tx, this.access(req), pick(f)));
    const rows: unknown[][] = [];
    for (const [title, secs] of [
      ['Assets', r.assets],
      ['Liabilities', r.liabilities],
      ['Equity', r.equity],
    ] as const) {
      rows.push([title, '', '']);
      for (const s of secs) {
        rows.push([`  ${s.label}`, '', s.total]);
        for (const l of s.lines) rows.push([`    ${l.name}`, l.code, l.amount]);
      }
    }
    rows.push(['Total assets', '', r.totalAssets], ['Total liabilities and equity', '', String(Number(r.totalLiabilities) + Number(r.totalEquity))]);
    return csv(res, `balance-sheet-${r.asOn}.csv`, ['Line', 'Code', 'Amount'], rows);
  }
  @Get('reports/general-ledger') @RequirePermission('reports.financial') gl(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<RangeQ & { accountId?: string; limit?: string }>(q, [...RANGE, 'accountId', 'limit']);
    if (!f.accountId) throw new DomainError('VALIDATION_FAILED', 'accountId: is required', { errors: [{ field: 'accountId', message: 'is required' }] });
    return this.read(req, (tx) => generalLedger(tx, this.access(req), { ...pick(f), accountId: f.accountId!, ...(f.limit ? { limit: Number(f.limit) } : {}) }));
  }
  @Get('reports/general-ledger.csv') @RequirePermission('reports.financial') async glCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<RangeQ & { accountId?: string; limit?: string }>(q, [...RANGE, 'accountId', 'limit']);
    if (!f.accountId) throw new DomainError('VALIDATION_FAILED', 'accountId: is required', { errors: [{ field: 'accountId', message: 'is required' }] });
    const r = await this.read(req, (tx) =>
      generalLedger(tx, this.access(req), { ...pick(f), accountId: f.accountId!, ...(f.limit ? { limit: Number(f.limit) } : {}) }),
    );
    return csv(
      res,
      `ledger-${r.code}-${r.to}.csv`,
      ['Date', 'Voucher', 'Source', 'Narration', 'Debit', 'Credit', 'Balance'],
      [
        ['', '', '', 'Opening balance', '', '', r.opening],
        ...r.entries.map((e) => [e.date, e.voucherNo ?? '', e.sourceType, e.narration ?? e.purpose, e.debit, e.credit, e.running]),
        ['', '', '', 'Closing balance', r.debit, r.credit, r.closing],
      ],
    );
  }
  @Get('reports/day-book') @RequirePermission('reports.financial') day(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; type?: string; limit?: string }>(q, ['from', 'to', 'type', 'limit']);
    return this.read(req, (tx) =>
      dayBook(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.type ? { type: f.type } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    );
  }
  @Get('reports/day-book.csv') @RequirePermission('reports.financial') async dayCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ from?: string; to?: string; type?: string; limit?: string }>(q, ['from', 'to', 'type', 'limit']);
    const r = await this.read(req, (tx) =>
      dayBook(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.type ? { type: f.type } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    );
    return csv(
      res,
      `day-book-${r.to}.csv`,
      ['Date', 'Voucher', 'Source', 'Purpose', 'Narration', 'Debit', 'Credit'],
      r.journals.map((j) => [j.date, j.voucherNo ?? '', j.sourceType, j.purpose, j.narration ?? '', j.debit, j.credit]),
    );
  }
  private book(kind: 'CASH' | 'BANK', req: AuthedRequest, q: unknown) {
    const f = singleValued<{ accountId?: string; from?: string; to?: string; branchId?: string; detail?: string }>(q, [
      'accountId',
      'from',
      'to',
      'branchId',
      'detail',
    ]);
    return this.read(req, (tx) =>
      cashBook(tx, this.access(req), kind, {
        ...(f.accountId ? { accountId: f.accountId } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.branchId ? { branchId: f.branchId } : {}),
        ...(flag(f.detail) ? { detail: true } : {}),
      }),
    );
  }
  @Get('reports/cash-book') @RequirePermission('reports.financial') cashBookRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.book('CASH', req, q);
  }
  @Get('reports/bank-book') @RequirePermission('reports.financial') bankBookRoute(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.book('BANK', req, q);
  }
  private async bookCsv(kind: 'CASH' | 'BANK', req: AuthedRequest, q: unknown, res: Res): Promise<string> {
    const r = await this.book(kind, req, q);
    return csv(
      res,
      `${kind.toLowerCase()}-book-${r.to}.csv`,
      ['Ledger', 'Date', 'Opening', 'Receipts', 'Payments', 'Closing'],
      r.accounts.flatMap((a) => a.days.map((d) => [`${a.code} ${a.name}`, d.date, d.opening, d.receipts, d.payments, d.closing])),
    );
  }
  @Get('reports/cash-book.csv') @RequirePermission('reports.financial') cashBookCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.bookCsv('CASH', req, q, res);
  }
  @Get('reports/bank-book.csv') @RequirePermission('reports.financial') bankBookCsv(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.bookCsv('BANK', req, q, res);
  }
}
