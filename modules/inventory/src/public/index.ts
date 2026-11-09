// Public surface of M05 Inventory, Batch & Warehouse (#inventory).
export { issueForSale, receiveStock } from '../application/stock.ts';
export type { IssueRequest, Allocation } from '../application/stock.ts';
export { warehouseHasStock, skuActivityProbe } from '../application/probes.ts';

export { postMovement, ensureBatch, fefoCandidates, splitFefo } from '../application/movements.ts';
export type { PostMovement, PostedMovement, BatchSpec, FefoBatch, FefoSlice } from '../application/movements.ts';
export { stockInquiry, ledger, productMovements, listBatches } from '../application/ledger.ts';
export type { StockRow, StockFilter, MovementRow, LedgerFilter, BatchRow, BatchFilter } from '../application/ledger.ts';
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
  monthlyDemand,
} from '../application/reorder.ts';
export type { MonthlyDemand } from '../application/reorder.ts';
export type { ReorderRuleView, ReorderSuggestion } from '../application/reorder.ts';
export { refreshLowStock, refreshNearExpiry, markExpiredBatches, runStockJobs, listAlerts } from '../application/alerts.ts';
export type { AlertRow } from '../application/alerts.ts';
export { valuation, checkBalanceIntegrity } from '../application/valuation.ts';
export type { ValuationReport, ValuationRow, IntegrityIssue } from '../application/valuation.ts';
export { inventoryReconciliation } from '../application/reconciliation.ts';
export type { InventoryReconciliation, ReconciliationRow } from '../application/reconciliation.ts';
export type { StockAccess } from '../application/common.ts';
