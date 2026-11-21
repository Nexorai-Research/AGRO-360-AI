// Public surface of M03 Organisation & Configuration. Other modules may import ONLY from here (#org).
export { allocateNumber, fyLabel, configureSeries, listSeries, ensureSeriesForBranch, ensureSeriesForFy } from '../application/series.ts';
export type { SeriesView } from '../application/series.ts';
export { allBranchesExist, listBranches, getBranch, createBranch, updateBranch, deactivateBranch, reactivateBranch } from '../application/branches.ts';
export type { BranchView, BranchDeps } from '../application/branches.ts';
export {
  listWarehouses,
  getWarehouse,
  createWarehouse,
  updateWarehouse,
  deactivateWarehouse,
  reactivateWarehouse,
  listBins,
  createBin,
  updateBin,
  assertWarehousesUsable,
  assertBranchActive,
  warehouseFacts,
} from '../application/warehouses.ts';
export type { WarehouseView, BinView, WarehouseFacts } from '../application/warehouses.ts';
export { getCompanyProfile, getCompanyProfileAsOf, updateCompanyProfile } from '../application/profile.ts';
export type { CompanyProfile } from '../application/profile.ts';
export {
  listLicences,
  getLicence,
  createLicence,
  updateLicence,
  checkLicenceForSale,
  assertLicenceAllowsSale,
  licenceRenewalSweep,
} from '../application/licences.ts';
export type { LicenceView, SaleLicenceCheck, LicenceState } from '../application/licences.ts';
export {
  listFinancialYears,
  listPeriods,
  createFinancialYear,
  editFinancialYear,
  deleteFinancialYear,
  lockPeriod,
  unlockPeriod,
  lockFinancialYear,
  assertPostingDateOpen,
  financialYearLabelFor,
  ensureCurrentFinancialYear,
} from '../application/financial-years.ts';
export type { FinancialYearView, PeriodView, PostingPeriod } from '../application/financial-years.ts';
export {
  listTaxRates,
  createTaxRate,
  taxRateOn,
  listHsnMap,
  mapHsn,
  resolveHsnTax,
  getTaxSetting,
  updateTaxSetting,
  salesDocumentType,
} from '../application/tax.ts';
export type { TaxRateView, HsnMapView, TaxSettingView } from '../application/tax.ts';
export {
  listPrintTemplates,
  getPrintTemplate,
  savePrintTemplate,
  deletePrintTemplate,
  restorePrintTemplate,
  listRemovedPrintTypes,
  renderPreview,
} from '../application/print.ts';
export type { PrintTemplateView, Preview } from '../application/print.ts';
export {
  listPaymentModes,
  savePaymentMode,
  deletePaymentMode,
  restorePaymentMode,
  enabledPaymentModes,
  requireEnabledPaymentMode,
} from '../application/payment-modes.ts';
export type { PaymentModeView } from '../application/payment-modes.ts';
export { getPolicies, updatePolicies, getSetting, getCostingMethod } from '../application/settings.ts';
export type { PolicyView } from '../application/settings.ts';
export { orgProvisioner } from '../application/provision.ts';
export type { StockProbe, LedgerDirectory, UserDirectory } from '../application/common.ts';
export { isSellableKind, DOC_TYPES, GST_DOC_TYPES, PAYMENT_CODES, WAREHOUSE_KINDS, PAPERS, SETTINGS } from '../domain/org.ts';
export { listConfigurableScreens, getFieldConfig, saveFieldConfig, getMenuConfig, saveMenuConfig } from '../application/platform-config.ts';
export type { FieldConfigView, MenuConfigView } from '../application/platform-config.ts';
export {
  uploadDocument,
  replaceDocument,
  setDocumentActive,
  deleteDocument,
  getDocument,
  listDocuments,
  listDocumentVersions,
  documentDashboard,
  downloadDocument,
} from '../application/documents.ts';
export type { DocumentView, DocumentVersionView, DocumentFilter } from '../application/documents.ts';
export { FIELD_REGISTRY, MENU_REGISTRY } from '../domain/platform-config.ts';
