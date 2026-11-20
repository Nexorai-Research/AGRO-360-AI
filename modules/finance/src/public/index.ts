// Public surface of M10 Accounting & Finance (#finance).
export { postJournal, reverseJournal } from '../application/posting.ts';
export type { PostJournalRequest, PostingLine } from '../application/posting.ts';
export { allActiveAccounts } from '../application/accounts.ts';
export { ensureAccount } from '../application/chart.ts';
export { financeProvisioner, DEFAULT_CHART } from '../application/provision.ts';
export { partyLedger, partyBalance, accountBalance } from '../application/ledger.ts';
export type { LedgerEntry } from '../application/ledger.ts';

// UC-176..199 (M10 slice A): chart of accounts, cost centres, vouchers, bank accounts, periods and the financial reports.
export {
  ensureStructure,
  financeStructureProvisioner,
  listGroups,
  createGroup,
  listAccounts,
  getAccount,
  createAccount,
  updateAccount,
  listCostCentres,
  createCostCentre,
  updateCostCentre,
  getSettings as getFinanceSettings,
  updateSettings as updateFinanceSettings,
} from '../application/chart.ts';
export type { GroupView, AccountView, CostCentreView } from '../application/chart.ts';
export {
  createVoucher,
  updateVoucher,
  getVoucher,
  listVouchers,
  postVoucher,
  submitVoucher,
  approveVoucher,
  rejectVoucher,
  cancelVoucher,
  reverseVoucher,
  reverseJournalById,
  listJournals,
  getJournal,
  getOpening,
  saveOpening,
} from '../application/vouchers.ts';
export type { VoucherView, VoucherLineView, JournalView, OpeningView } from '../application/vouchers.ts';
export { listBankAccounts, getBankAccount, createBankAccount, updateBankAccount, bankNotConfigured } from '../application/bank.ts';
export type { BankAccountView, BankCipher } from '../application/bank.ts';
export { periodsOverview, lockPeriod, unlockPeriod } from '../application/periods.ts';
export type { PeriodRow, YearRow } from '../application/periods.ts';
export {
  trialBalance,
  profitLoss,
  balanceSheet,
  generalLedger,
  dayBook,
  cashBook,
  profitLossByDimension,
  balanceRows,
  fyStartOf,
} from '../application/reports.ts';
export type { LedgerRow, BookAccount, BookDay } from '../application/reports.ts';
export { cashDepositsOn } from '../application/deposits.ts';
export { accountBalancesByBranch } from '../application/balances.ts';
export { draftJournalVoucher, aiVoucherAccountsUsable } from '../application/ai-drafts.ts';
export type { AiVoucherDraft } from '../application/ai-drafts.ts';
export type { FinanceAccess } from '../application/common.ts';
export { FULL_ACCESS } from '../application/common.ts';
export { toCsv, VOUCHER_KINDS, DEFAULT_GROUPS } from '../domain/finance.ts';
export type { FinanceSettings, VoucherKind, TrialBalance, ProfitLoss, BalanceSheet } from '../domain/finance.ts';

// Slice B: expenses, petty cash, bank reconciliation, budgets, exceptions, year-end, export, cash flow, working capital, consolidation and inter-branch.
export {
  createExpense,
  getExpense,
  listExpenses,
  updateExpense,
  submitExpense,
  deleteExpense,
  approveExpense,
  rejectExpense,
  payExpense,
  reverseExpense,
  expenseReport,
  listTemplates,
  createTemplate,
  setTemplateActive,
  generateRecurring,
} from '../application/expenses.ts';
export type { ExpenseView, TemplateView } from '../application/expenses.ts';
export { listFunds, createFund, updateFund, pettyExpense, replenishFund, listCounts, countFund, approveCount, rejectCount } from '../application/petty.ts';
export type { FundView, CountView } from '../application/petty.ts';
export {
  importStatement,
  autoMatch,
  listLines,
  acceptSuggestion,
  matchManually,
  unmatch,
  createEntryFromLine,
  reconciliationStatement,
  signReconciliation,
  reopenReconciliation,
} from '../application/bank-rec.ts';
export type { ImportResult, LineView, RecStatement } from '../application/bank-rec.ts';
export {
  listBudgets,
  getBudget,
  createBudget,
  updateBudget,
  reviseBudget,
  submitBudget,
  deleteBudget,
  approveBudget,
  rejectBudget,
  budgetVariance,
} from '../application/budget.ts';
export type { BudgetView } from '../application/budget.ts';
export { raiseException, clearException, listExceptions, acknowledgeException, resolveException } from '../application/exceptions.ts';
export type { ExceptionView } from '../application/exceptions.ts';
export { yearEndView, closeYear } from '../application/yearend.ts';
export type { YearEndView, Check } from '../application/yearend.ts';
export { listMappings, saveMappings, runExport, listExports } from '../application/export.ts';
export type { ExportResult, MappingRow } from '../application/export.ts';
export {
  cashFlowActual,
  seasonalCash,
  recurringExpensesNext,
  cashAndBankBalance,
  workingCapital,
  consolidation,
  createIntercompany,
  listIntercompany,
} from '../application/analysis.ts';
export type { CashFlowActual, ConsolidationColumn, IntercompanyView } from '../application/analysis.ts';
export { accountMovement } from '../application/balances.ts';
export { buildForecast } from '../domain/finance-b.ts';
export {
  listPostingRules,
  setPostingRule,
  resolvePostingAccount,
  postIneligibleInputTax,
  postGatewayFee,
  cashByBranch,
  renderVoucherHtml,
  POSTING_RULE_DEFAULTS,
} from '../application/more.ts';
export type { PostingRuleView, BranchCash } from '../application/more.ts';
