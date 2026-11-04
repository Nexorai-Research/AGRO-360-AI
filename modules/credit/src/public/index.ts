// Public surface of M09 Credit & Collections (#credit). Built: limit, terms, hold, receivables, receipts with allocation, ledger, ageing (UC-161, 162, 164, 165, 166, 167, 172 manual).
export {
  listTerms,
  createTerm,
  getCreditAccount,
  setCreditLimit,
  limitHistory,
  setCreditHold,
  checkCredit,
  dueDateOn,
  registerReceivable,
  receivableOf,
  settleReceivable,
  customerOutstanding,
  cashReceivedInShift,
  createReceipt,
  allocateReceipt,
  getReceipt,
  listReceipts,
  customerLedger,
  receivablesAging,
  outstandingSql,
} from '../application/credit.ts';
export type { TermView, CreditAccountView, CreditCheck, ReceiptView, AgingRow } from '../application/credit.ts';
export { agingBucket, dueDateFor, AGING_BUCKETS, TERM_KINDS } from '../domain/credit.ts';
