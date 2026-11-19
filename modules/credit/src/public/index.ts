// Public surface of M09 Credit & Collections (#credit). Built: limit (with role limit and season limit), terms, hold (manual, automatic rules, history), receivables, receipts with allocation
// and unallocation, ledger, statement, ageing (UC-161..167, 172), promise to pay, follow-up tasks, reminders, cheques, interest runs, write-off, settlement discount, guarantors (UC-163, 168..175).
export { createAdjustment, getAdjustment, listAdjustments, CREDIT_ACCOUNTS, DEBIT_ACCOUNTS } from '../application/adjustments.ts';
export type { AdjustmentView } from '../application/adjustments.ts';
export {
  listTerms,
  createTerm,
  getCreditAccount,
  setCreditLimit,
  limitHistory,
  setCreditHold,
  holdHistory,
  holdRuleBreach,
  checkCredit,
  overdueSummary,
  seasonOutstanding,
  dueDateOn,
  registerReceivable,
  receivableOf,
  settleReceivable,
  customerOutstanding,
  cashReceivedInShift,
  createReceipt,
  allocateReceipt,
  unallocateReceipt,
  getReceipt,
  listReceipts,
  customerLedger,
  receivablesAging,
  outstandingSql,
  postOpeningDue,
  customersOutstandingAbove,
  customersOnCreditHold,
  assignDefaultTerm,
  reclassCustomerBalance,
  undoReclassCustomerBalance,
} from '../application/credit.ts';
export type { TermView, CreditAccountView, CreditCheck, ReceiptView, AgingRow, HoldHistoryRow, HoldSource } from '../application/credit.ts';
export { getSettings as getCreditSettingsRaw } from '../application/common.ts';
export type { CreditSettings } from '../application/common.ts';
export {
  getCreditSettings,
  updateCreditSettings,
  createPromise,
  getPromise,
  listPromises,
  cancelPromise,
  evaluatePromises,
  generateCollectionTasks,
  listCollectionTasks,
  getCollectionTask,
  recordTaskOutcome,
  reassignTask,
  collectionEfficiency,
  applyHoldRules,
  listReminderRules,
  saveReminderRules,
  runReminders,
  runPromiseReminders,
  reminderLog,
} from '../application/collections.ts';
export type { PromiseView, TaskView, EfficiencyRow, ReminderRuleView, ReminderEnqueue, ReminderLogRow } from '../application/collections.ts';
export { listCheques, getCheque, chequeEvents, depositCheque, clearCheque, bounceCheque } from '../application/cheques.ts';
export type { ChequeView, ChequeStatus } from '../application/cheques.ts';
export {
  listInterestRuns,
  getInterestRun,
  createInterestRun,
  waiveInterestLine,
  cancelInterestRun,
  postInterestRun,
  draftMonthlyInterest,
} from '../application/interest.ts';
export type { InterestRunView, InterestLineView } from '../application/interest.ts';
export {
  listWriteOffs,
  getWriteOff,
  proposeWriteOff,
  approveWriteOff,
  rejectWriteOff,
  recoverWriteOff,
  listSettlements,
  getSettlement,
  proposeSettlement,
  approveSettlement,
  rejectSettlement,
  listGuarantors,
  addGuarantor,
  removeGuarantor,
} from '../application/writeoff.ts';
export type { WriteOffView, SettlementView, GuarantorView } from '../application/writeoff.ts';
export { customerStatement, renderStatementHtml, createStatementLink, sharedStatementHtml } from '../application/statement.ts';
export { renderStatementPdf, PdfDoc } from '../application/statement-pdf.ts';
export type { Statement, StatementLine } from '../application/statement.ts';
export { runCollectionsPass } from '../application/jobs.ts';
export { agingBucket, dueDateFor, AGING_BUCKETS, TERM_KINDS } from '../domain/credit.ts';
export { parseStatementShare, overdueBalanceDays, interestFromBalanceDays, promiseState, afterQuietHours, renderReminder } from '../domain/collections.ts';
export { receivablesReconciliation, receivablesDue } from '../application/reconciliation.ts';
export type { ControlReconciliation } from '../application/reconciliation.ts';
export { collectionLinks, receiptRhythm } from '../application/ai-feeds.ts';
export type { CollectionLink, ReceiptRhythm } from '../application/ai-feeds.ts';
