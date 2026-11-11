import { AGING_BUCKETS } from '../domain/procurement.ts';
import type { payablesAging, purchaseRegister, supplierLedger } from './reports.ts';

// UC-105 / UC-110 spreadsheet exports. Procurement builds the table (columns and rows, amounts kept as text so no precision is lost); the API layer turns it into CSV or XLSX with the M13
// writer, because M06 may not import M13 (module DAG). Nothing here reads the database: the tables are made from the reports' own results, so an export can never differ from the screen.

export interface ExportTable {
  name: string;
  columns: { key: string; label: string }[];
  rows: Record<string, string | number | null>[];
}

export function ledgerTable(r: Awaited<ReturnType<typeof supplierLedger>>): ExportTable {
  return {
    name: `supplier-ledger-${r.code}`,
    columns: [
      { key: 'date', label: 'Date' },
      { key: 'document', label: 'Document' },
      { key: 'reference', label: 'Reference' },
      { key: 'purpose', label: 'Type' },
      { key: 'debit', label: 'Debit' },
      { key: 'credit', label: 'Credit' },
      { key: 'balance', label: 'Balance (owed to supplier)' },
    ],
    rows: [
      { date: '', document: 'Opening balance', reference: null, purpose: '', debit: null, credit: null, balance: r.opening },
      ...r.entries.map((e) => ({
        date: e.date,
        document: e.document,
        reference: e.reference,
        purpose: e.purpose,
        debit: e.debit,
        credit: e.credit,
        balance: e.balance,
      })),
      { date: '', document: 'Closing balance', reference: null, purpose: '', debit: null, credit: null, balance: r.closing },
    ],
  };
}

export function agingTable(r: Awaited<ReturnType<typeof payablesAging>>): ExportTable {
  return {
    name: 'payables-aging',
    columns: [
      { key: 'supplier', label: 'Supplier' },
      ...AGING_BUCKETS.map((b) => ({ key: b, label: b === 'NOT_DUE' ? 'Not due' : `${b} days` })),
      { key: 'total', label: 'Total outstanding' },
      { key: 'advance', label: 'Unallocated advance' },
    ],
    rows: [
      ...r.rows.map((x) => ({ supplier: x.supplierName, ...x.buckets, total: x.total, advance: x.unallocatedAdvance })),
      { supplier: `TOTAL as on ${r.asOf}`, ...r.totals, total: r.total, advance: null },
    ],
  };
}

export function registerTable(r: Awaited<ReturnType<typeof purchaseRegister>>): ExportTable {
  return {
    name: 'purchase-register',
    columns: [
      { key: 'type', label: 'Type' },
      { key: 'date', label: 'Date' },
      { key: 'number', label: 'Number' },
      { key: 'supplier', label: 'Supplier' },
      { key: 'gstin', label: 'GSTIN' },
      { key: 'invoiceNo', label: 'Supplier invoice' },
      { key: 'taxable', label: 'Taxable value' },
      { key: 'cgst', label: 'CGST' },
      { key: 'sgst', label: 'SGST' },
      { key: 'igst', label: 'IGST' },
      { key: 'total', label: 'Total' },
      { key: 'status', label: 'Status' },
    ],
    rows: [
      ...r.rows.map((x) => ({
        type: x.type,
        date: x.date,
        number: x.number,
        supplier: x.supplierName,
        gstin: x.gstin,
        invoiceNo: x.invoiceNo,
        taxable: x.taxable,
        cgst: x.cgst,
        sgst: x.sgst,
        igst: x.igst,
        total: x.total,
        status: x.status,
      })),
      { type: 'TOTAL', date: '', number: null, supplier: '', gstin: null, invoiceNo: null, ...r.totals, status: '' },
    ],
  };
}
