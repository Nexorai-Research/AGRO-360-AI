// Public surface of M11 Compliance & Tax (#compliance): the GST engine and the sale-time regulatory checks. GSTR returns, ITC, reverse charge, TDS/TCS, registers and the
// e-invoice / e-way bill integrations are not built (docs/modules/M11-status.md).
export { computeTaxLine, computeTaxDocument, splitGst, placeOfSupply, isValidGstin, amountInWords, GSTIN_PATTERN } from '../domain/tax.ts';
export type { TaxKind, TaxLineInput, TaxLineResult, TaxOptions, TaxDocumentResult } from '../domain/tax.ts';
export { taxForSkus, assertSaleCompliance } from '../application/sale-rules.ts';
export type { SaleLineTax, SaleLineFacts, SaleCheck } from '../application/sale-rules.ts';

// Slice A: GST return data, input credit, reverse charge, TDS / TCS (UC-201..206).
export * from '../application/settings.ts';
export * from '../application/returns.ts';
export * from '../application/itc.ts';
export * from '../application/rcm.ts';
export * from '../application/tds.ts';
export { gstr1Csv, gstr3bCsv, toCsv } from '../domain/csv.ts';
export { gstr1OfflineJson, buildGstr1, buildGstr3b, periodRange as periodDates, fyLabelOf } from '../domain/returns.ts';
export type { Gstr1, Gstr3b, OutData, InData, InBill } from '../domain/returns.ts';
export * from '../application/restricted.ts';
export * from '../application/registrations.ts';
export * from '../application/authorisations.ts';
export * from '../application/documents.ts';
export * from '../application/registers.ts';
export * from '../application/rules.ts';
export * from '../application/evaluate.ts';
export * from '../application/recalls.ts';
export * from '../application/trace.ts';
export * from '../application/cases.ts';
export * from '../application/incidents.ts';
export * from '../application/samples.ts';
export * from '../application/quarantine.ts';
export * from '../application/authenticity.ts';
export * from '../application/templates.ts';
export * from '../application/evidence.ts';
export { openComplianceAlerts } from '../application/ai-feeds.ts';
export type { OpenComplianceAlert } from '../application/ai-feeds.ts';

export { agroComplianceFacts } from '../application/ai-agro.ts';
export type { AgroComplianceFact } from '../application/ai-agro.ts';
