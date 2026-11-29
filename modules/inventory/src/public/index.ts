// Public surface of M05 Inventory, Batch & Warehouse (#inventory).
export { issueForSale, receiveStock } from '../application/stock.ts';
export type { IssueRequest, Allocation } from '../application/stock.ts';
export { warehouseHasStock, skuActivityProbe } from '../application/probes.ts';

export { postMovement, ensureBatch, fefoCandidates, splitFefo } from '../application/movements.ts';
export type { PostMovement, PostedMovement, BatchSpec, FefoBatch, FefoSlice } from '../application/movements.ts';
export { stockInquiry, ledger, productMovements, listBatches, quickStock } from '../application/ledger.ts';
export type { StockRow, StockFilter, MovementRow, LedgerFilter, BatchRow, BatchFilter, QuickStock } from '../application/ledger.ts';
export { postOpeningStock, listOpeningStock, getOpeningStock, INVENTORY_ACCOUNT, OPENING_EQUITY_ACCOUNT } from '../application/opening.ts';
export type { OpeningResult } from '../application/opening.ts';
export {
  createAdjustment,
  getAdjustment,
  listAdjustments,
  submitAdjustment,
  approveAdjustment,
  rejectAdjustment,
  cancelAdjustment,
} from '../application/adjustments.ts';
export type { AdjustmentView, AdjustmentLineView } from '../application/adjustments.ts';
export { createTransfer, getTransfer, listTransfers, moveToDamaged, writeOffStock } from '../application/transfers.ts';
export type { TransferView, WriteOffView } from '../application/transfers.ts';
export { blockBatch, unblockBatch, requestExtension, decideExtension, getExtension, listExtensions, batchHistory } from '../application/batches.ts';
export type { ExtensionView } from '../application/batches.ts';
export {
  listReorderRules,
  saveReorderRules,
  bulkReorderByCategory,
  deleteReorderRule,
  effectiveRule,
  suggestReorder,
  demandSeries,
} from '../application/reorder.ts';
export type { DemandSeries } from '../application/reorder.ts';
export type { ReorderRuleView, ReorderSuggestion, LeadTimePort } from '../application/reorder.ts';
export { refreshLowStock, refreshNearExpiry, markExpiredBatches, runStockJobs, listAlerts } from '../application/alerts.ts';
export { lowStockRequisitionDraft } from '../application/reorder.ts';
export type { LowStockRequisitionDraft } from '../application/reorder.ts';
export type { AlertRow } from '../application/alerts.ts';
export { valuation, checkBalanceIntegrity } from '../application/valuation.ts';
export type { ValuationReport, ValuationRow, IntegrityIssue } from '../application/valuation.ts';
export { inventoryReconciliation } from '../application/reconciliation.ts';
export type { InventoryReconciliation, ReconciliationRow } from '../application/reconciliation.ts';
export type { StockAccess } from '../application/common.ts';

export { startCount, getCount, listCounts, recordCounts, submitCount, approveCount, rejectCount, cancelCount } from '../application/counts.ts';
export type { CountView, CountLineView } from '../application/counts.ts';
export { adjustLandedCost } from '../application/cost-adjust.ts';
export type { CostAdjustResult } from '../application/cost-adjust.ts';

export {
  reserveStock,
  getReservation,
  listReservations,
  releaseReservation,
  extendReservation,
  expireReservations,
  consumeReservation,
} from '../application/reservations.ts';
export type { ReservationView, ReservationLineView, ReservationStatus } from '../application/reservations.ts';
export { registerSerials, sellSerial, returnSerial, scrapSerial, getSerial, listSerials, scanBarcode } from '../application/serials.ts';
export type { SerialView, ScanResult } from '../application/serials.ts';
export { movementGenealogy, batchGenealogy } from '../application/genealogy.ts';
export type { MovementGenealogy, BatchGenealogy, GenealogyMovement } from '../application/genealogy.ts';

// UC-072 / 087 / 300 / 313 inter-branch transfer, UC-303 / 304 safety stock and lot size, UC-314 capacity, UC-315 cycle plans, UC-310 investigations.
export * from '../application/interbranch.ts';
export * from '../application/safety.ts';
export { setCapacity, removeCapacity, utilisation, assertCapacity } from '../application/capacity.ts';
export type { CapacityRow } from '../application/capacity.ts';
export * from '../application/cycle-plan.ts';
export * from '../application/investigations.ts';
export * from '../application/fifo.ts';
export * from '../application/loading.ts';
export { expiryExposure } from '../application/ai-feeds.ts';
export type { ExpiryExposure } from '../application/ai-feeds.ts';
export { weeklyDemandByProduct, branchStockDemand } from '../application/ai-scan.ts';
export type { ProductDemand, BranchStock } from '../application/ai-scan.ts';
export { receivedSince } from '../application/ai-scan.ts';
export type { ReceivedSince } from '../application/ai-scan.ts';
export { adjustmentSignals } from '../application/ai-adjustments.ts';
export type { AdjustmentSignal } from '../application/ai-adjustments.ts';
export { soldBetween } from '../application/ai-forecast-feeds.ts';
export { draftBranchTransfer } from '../application/ai-drafts.ts';
export type { AiTransferDraft } from '../application/ai-drafts.ts';

export { sellableStockAtBranch } from '../application/ai-agro.ts';
export { stockDocumentNumbers } from '../application/document-numbers.ts';
