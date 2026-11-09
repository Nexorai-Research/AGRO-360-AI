import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGstr1,
  buildGstr3b,
  fyLabelOf,
  hsnReport,
  itcOfBills,
  matchGstr2b,
  periodRange,
  rcmRuleFor,
  rcmTax,
  tdsFor,
  uqcOf,
} from '../../modules/compliance/src/domain/returns.ts';
import type { InBill, ItcConfig, OutData, OutInvoice } from '../../modules/compliance/src/domain/returns.ts';
import { csvCell, parseCsv, toCsv } from '../../modules/compliance/src/domain/csv.ts';

// M11 return data, pure rules: no database. Every figure is checked against the register the sections are built from.

const inv = (o: Partial<OutInvoice> & { number: string }): OutInvoice => ({
  id: o.number,
  date: '2026-11-05',
  docType: 'TAX_INVOICE',
  status: 'FINALIZED',
  customerId: null,
  customerName: null,
  customerGstin: null,
  placeOfSupply: '27',
  isB2b: false,
  total: '1180.00',
  roundOff: '0.00',
  taxable: '1000.00',
  cgst: '90.00',
  sgst: '90.00',
  igst: '0.00',
  taxes: [{ rate: '18', taxable: '1000.00', cgst: '90.00', sgst: '90.00', igst: '0.00' }],
  ...o,
});
const data = (invoices: OutInvoice[]): OutData => ({
  from: '2026-11-01',
  to: '2026-11-30',
  invoices,
  notes: [],
  hsn: [{ hsn: '31051000', uom: 'KG', description: 'NPK', qty: '10', taxable: '1000.00', cgst: '90.00', sgst: '90.00', igst: '0.00', rate: '18' }],
  missingHsn: [],
});
const OPT = { hsnDigits: 4, b2cLargeLimit: '250000', gstin: '27ABCDE1234F1Z5' };

test('GSTR-1 sections add up to the sales register', () => {
  const g = buildGstr1(
    data([
      inv({ number: 'A1', isB2b: true, customerGstin: '27AAAAA0000A1Z5', customerName: 'Buyer' }),
      inv({ number: 'A2' }),
      inv({
        number: 'A3',
        placeOfSupply: '29',
        total: '300000.00',
        taxable: '254237.29',
        cgst: '0.00',
        sgst: '0.00',
        igst: '45762.71',
        taxes: [{ rate: '18', taxable: '254237.29', cgst: '0.00', sgst: '0.00', igst: '45762.71' }],
      }),
      inv({ number: 'A4', taxes: [{ rate: '0', taxable: '1000.00', cgst: '0.00', sgst: '0.00', igst: '0.00' }], cgst: '0.00', sgst: '0.00', total: '1000.00' }),
      inv({ number: 'A5', status: 'CANCELLED' }),
    ]),
    OPT,
  );
  assert.equal(g.sections.b2b.length, 1);
  assert.equal(g.sections.b2cl.length, 1);
  assert.equal(g.sections.b2cs.length, 1);
  assert.equal(g.sections.exempt[0]!.taxable, '1000.00');
  assert.ok(
    g.checks.every((c) => c.ok),
    JSON.stringify(g.checks),
  );
  assert.equal(g.sections.docs[0]!.cancelled, 1);
  assert.equal(g.summary.invoices, 4);
});

test('GSTR-1 warns about a business invoice without GSTIN and about missing HSN, and lists amendments', () => {
  const d = data([inv({ number: 'B1', isB2b: true })]);
  d.missingHsn = [{ sku: 'X1', name: 'Thing', invoices: 2 }];
  const g = buildGstr1(d, {
    ...OPT,
    previous: [
      { number: 'B1', value: '999.00', kind: 'INVOICE' },
      { number: 'OLD', value: '5.00', kind: 'INVOICE' },
    ],
  });
  const codes = g.warnings.map((w) => w.code);
  assert.ok(codes.includes('B2B_NO_GSTIN') && codes.includes('HSN_MISSING'));
  assert.deepEqual(g.sections.amendments.map((a) => a.change).sort(), ['CHANGED', 'REMOVED']);
});

test('HSN summary cuts the code to the configured digit level and maps the unit', () => {
  const r = hsnReport(data([]), { hsnDigits: 4 });
  assert.equal(r.rows[0]!.hsn, '3105');
  assert.equal(r.rows[0]!.uqc, 'KGS');
  assert.equal(hsnReport(data([]), { hsnDigits: 6 }).rows[0]!.hsn, '310510');
  assert.equal(uqcOf('kg'), 'KGS');
  assert.equal(uqcOf('weird'), 'OTH');
  assert.equal(uqcOf('weird', { WEIRD: 'BAG' }), 'BAG');
});

const bill = (o: Partial<InBill> & { id: string }): InBill => ({
  number: o.id,
  supplierInvoiceNo: `INV/${o.id}`,
  date: '2026-11-03',
  branchId: 'b',
  supplierId: 's1',
  supplierName: 'Supplier',
  supplierGstin: '27AAAAA0000A1Z5',
  supplierPan: 'AAAAA0000A',
  intraState: true,
  taxable: '1000.00',
  cgst: '90.00',
  sgst: '90.00',
  igst: '0.00',
  total: '1180.00',
  lines: [{ skuId: 'k1', categoryId: 'c1', taxable: '1000.00', taxPct: '18', tax: '180.00' }],
  ...o,
});
const NO_CFG: ItcConfig = { blockedSkus: new Set(), blockedCategories: new Set(), decisions: new Map() };

test('input credit: eligible, no GSTIN, blocked product (whole and partly), and a person decision wins', () => {
  const two = bill({
    id: 'p',
    taxable: '2000.00',
    cgst: '180.00',
    sgst: '180.00',
    lines: [
      { skuId: 'k1', categoryId: null, taxable: '1000.00', taxPct: '18', tax: '180.00' },
      { skuId: 'k2', categoryId: null, taxable: '1000.00', taxPct: '18', tax: '180.00' },
    ],
  });
  const cfg: ItcConfig = { ...NO_CFG, blockedSkus: new Set(['k2']) };
  const r = itcOfBills(
    [
      bill({ id: 'a' }),
      bill({ id: 'n', supplierGstin: null }),
      two,
      bill({ id: 'k', lines: [{ skuId: 'k2', categoryId: null, taxable: '1000.00', taxPct: '18', tax: '180.00' }] }),
    ],
    cfg,
  );
  assert.equal(r[0]!.status, 'ELIGIBLE');
  assert.equal(r[1]!.status, 'NO_GSTIN');
  assert.equal(r[2]!.status, 'PARTLY_BLOCKED');
  assert.equal(r[2]!.eligible.cgst, '90.00');
  assert.equal(r[2]!.blocked.sgst, '90.00');
  assert.equal(r[3]!.status, 'BLOCKED');
  const d = itcOfBills([bill({ id: 'k', supplierGstin: null })], {
    ...NO_CFG,
    decisions: new Map([['k', { decision: 'CLAIM' as const, reason: 'confirmed' }]]),
  });
  assert.equal(d[0]!.status, 'ELIGIBLE');
});

test('GSTR-2B matching: matched within tolerance, mismatch, missing on either side', () => {
  const books = itcOfBills(
    [bill({ id: '1', supplierInvoiceNo: 'INV-1' }), bill({ id: '2', supplierInvoiceNo: 'INV-2' }), bill({ id: '3', supplierInvoiceNo: 'INV-3' })],
    NO_CFG,
  );
  const g = '27AAAAA0000A1Z5';
  const line = (n: string, c: string, s: string) => ({ supplierGstin: g, invoiceNo: n, invoiceDate: null, taxable: '1000', cgst: c, sgst: s, igst: '0' });
  const rows = matchGstr2b(books, new Set(['1', '2', '3']), [line('inv 1', '90.50', '90.00'), line('INV-2', '50.00', '50.00'), line('INV-9', '10', '10')], '1');
  const by = Object.fromEntries(rows.map((r) => [r.invoiceNo, r.status]));
  assert.equal(by['INV-1'], 'MATCHED');
  assert.equal(by['INV-2'], 'MISMATCH');
  assert.equal(by['INV-3'], 'MISSING_IN_2B');
  assert.equal(by['INV-9'], 'MISSING_IN_BOOKS');
  assert.equal(rows[0]!.status, 'MISMATCH');
});

test('reverse charge: applicability comes from rules; tax is computed on the taxable value', () => {
  const b = bill({ id: 'r', supplierGstin: null });
  assert.equal(rcmRuleFor(b, []), null);
  assert.equal(rcmRuleFor(b, [{ id: 'r1', appliesTo: 'UNREGISTERED_SUPPLIER', refId: null }])?.id, 'r1');
  assert.equal(rcmRuleFor(bill({ id: 'x' }), [{ id: 'r1', appliesTo: 'UNREGISTERED_SUPPLIER', refId: null }]), null);
  assert.equal(rcmRuleFor(bill({ id: 'x' }), [{ id: 'r2', appliesTo: 'CATEGORY', refId: 'c1' }])?.id, 'r2');
  assert.deepEqual(rcmTax([{ taxable: '1000', ratePct: '18' }], true), { taxable: '1000.00', cgst: '90.00', sgst: '90.00', igst: '0.00' });
  assert.equal(rcmTax([{ taxable: '1000', ratePct: '5' }], false).igst, '50.00');
});

test('GSTR-3B nets credit notes, adds reverse charge and carries a credit', () => {
  const g1 = buildGstr1(data([inv({ number: 'A1' })]), OPT);
  const itc = itcOfBills([bill({ id: 'a', cgst: '200.00', sgst: '200.00', taxable: '4000.00' })], NO_CFG);
  const g = buildGstr3b(g1, itc, [{ taxable: '100.00', cgst: '9.00', sgst: '9.00', igst: '0.00', claimable: true }], []);
  assert.equal(g.liability.cgst, '99.00');
  assert.equal(g.itc.net.cgst, '209.00');
  assert.equal(g.payable.total, '0.00');
  assert.equal(g.creditCarried.cgst, '110.00');
  assert.equal(g.matchesGstr1, true);
});

test('TDS / TCS: nothing below the threshold, the crossing document pays on the excess, a missing PAN pays the higher rate', () => {
  const rule = { ratePct: '1', ratePctNoPan: '5', annualThreshold: '5000000' };
  assert.equal(tdsFor(rule, '1000000', '0', 'AAAAA0000A').amount, '0.00');
  const cross = tdsFor(rule, '2000000', '4000000', 'AAAAA0000A');
  assert.equal(cross.deductOn, '1000000.0000');
  assert.equal(cross.amount, '10000.00');
  assert.equal(cross.crossedThreshold, true);
  const after = tdsFor(rule, '100000', '6000000', null);
  assert.equal(after.amount, '5000.00');
  assert.equal(after.panMissing, true);
  assert.equal(tdsFor({ ...rule, annualThreshold: '0' }, '1000', '0', 'AAAAA0000A').amount, '10.00');
});

test('periods and financial years', () => {
  assert.deepEqual(periodRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(periodRange('2028-02').to, '2028-02-29');
  assert.throws(() => periodRange('2026-13'));
  assert.equal(fyLabelOf('2026-11-05'), '2026-27');
  assert.equal(fyLabelOf('2027-03-31'), '2026-27');
  assert.equal(fyLabelOf('2027-04-01'), '2027-28');
});

test('CSV: formulas are neutralised, quotes doubled, and the reader round-trips', () => {
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('-12.50'), '-12.50');
  assert.equal(csvCell('a,"b"'), '"a,""b"""');
  const text = toCsv([
    ['a', 'b,c'],
    ['1', 'x\ny'],
  ]);
  assert.deepEqual(parseCsv(text), [
    ['a', 'b,c'],
    ['1', 'x\ny'],
  ]);
  assert.deepEqual(parseCsv('﻿h1,h2\r\n1,2\r\n'), [
    ['h1', 'h2'],
    ['1', '2'],
  ]);
});
