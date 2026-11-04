// Public surface of M11 Compliance & Tax (#compliance): the GST engine and the sale-time regulatory checks. GSTR returns, ITC, reverse charge, TDS/TCS, registers and the
// e-invoice / e-way bill integrations are not built (docs/modules/M11-status.md).
export { computeTaxLine, computeTaxDocument, splitGst, placeOfSupply, isValidGstin, amountInWords, GSTIN_PATTERN } from '../domain/tax.ts';
export type { TaxKind, TaxLineInput, TaxLineResult, TaxOptions, TaxDocumentResult } from '../domain/tax.ts';
export { taxForSkus, assertSaleCompliance } from '../application/sale-rules.ts';
export type { SaleLineTax, SaleLineFacts, SaleCheck } from '../application/sale-rules.ts';
