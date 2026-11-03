// Public surface of M05 Inventory, Batch & Warehouse (#inventory).
export { issueForSale, receiveStock } from '../application/stock.ts';
export type { IssueRequest, Allocation } from '../application/stock.ts';
export { warehouseHasStock, skuActivityProbe } from '../application/probes.ts';
