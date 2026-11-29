// Public surface of M07 Sales, POS & Billing (#sales).
export { finalizeInvoice, finalizeInvoiceInTx, previewInvoice, previewInTx, openShiftOf } from '../application/finalize-invoice.ts';
export type { FinalizeInvoiceCommand, FinalizeInvoiceResult, TenderMode, TenderInput, LineInput } from '../application/finalize-invoice.ts';
export { createSalesReturn, getSalesReturn, listSalesReturns, cancelInvoice } from '../application/returns.ts';
export type { ReturnView } from '../application/returns.ts';
export {
  getSalesSettings,
  updateSalesSettings,
  openShift,
  closeShift,
  getShift,
  listShifts,
  addCashMovement,
  dayEndSummary,
  closeDay,
  listDayEnds,
  holdCart,
  listHeldCarts,
  deleteHeldCart,
  resumeHeldCart,
} from '../application/pos.ts';
export type { SalesSettings, ShiftView } from '../application/pos.ts';
export { autoCloseDue, listDayEndSchedules, postponeDayEnd, setDayEndSchedule } from '../application/dayend-schedule.ts';
export type { ScheduleView as DayEndScheduleView } from '../application/dayend-schedule.ts';
export {
  getInvoice,
  listInvoices,
  customerPurchases,
  customerPurchaseFacts,
  customerPurchaseStats,
  customersWhoBought,
  customerCohorts,
  renderInvoiceHtml,
  createShareLink,
  sharedInvoiceHtml,
  salesRegister,
  registerCsv,
  hsnSummary,
} from '../application/documents.ts';
export type { InvoiceView, InvoiceFilter, RegisterRow } from '../application/documents.ts';
export { NO_SALES_ACCESS, FULL_SALES_ACCESS, NO_LIMITS, allocateBillDiscount, slice, withinPct, REFUND_MODES, TENDER_MODES } from '../domain/sales.ts';
export type { SalesAccess, SalesDeps, LimitKey } from '../domain/sales.ts';
export { gstOutwardData } from '../application/gst-data.ts';
export type { OutwardData, OutwardInvoice, OutwardNote, OutwardHsnRow, TaxByRate } from '../application/gst-data.ts';
export {
  createQuotation,
  createSalesOrder,
  getDocument,
  listDocuments,
  sendQuotation,
  acceptQuotation,
  rejectQuotation,
  cancelDocument,
  quotationToOrder,
  convertToInvoice,
} from '../application/sales-documents.ts';
export type { DocView, DocLine, DocKind, ConvertExtras } from '../application/sales-documents.ts';
export { createChallan, getChallan, listChallans, markDelivered, markReturned, cancelChallan } from '../application/challans.ts';
export type { ChallanView } from '../application/challans.ts';
export * from '../application/m07-extras.ts';
export { renderInvoicePdf } from '../application/invoice-pdf.ts';
export { renderCreditNotePdf } from '../application/credit-note-pdf.ts';
export { salesSignals } from '../application/ai-feeds.ts';
export type { SalesSignalInvoice, SalesSignalRefund } from '../application/ai-feeds.ts';
export { salesDocumentNumbers } from '../application/document-numbers.ts';
