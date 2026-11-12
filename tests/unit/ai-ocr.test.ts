import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyEdits,
  classifyKeywords,
  gstinCheckChar,
  gstinValid,
  labelDraft,
  normalizeClassification,
  normalizeInvoice,
  normalizeLabel,
  parseComposition,
  parseDate,
  parseNumber,
  parsePackSize,
  suggestLineMatch,
  validateInvoice,
  validateLabel,
} from '#ai';
import type { InvoiceContext } from '#ai';

// UC-266 / UC-G09 / UC-G10 pure rules: what a model read is checked here without trusting it.
const mkGstin = (body14: string): string => body14 + gstinCheckChar(body14);
const GST = mkGstin('27AAACC1234F1Z');
const f = (value: string | null, confidence = 0.95) => ({ value, confidence: value === null ? 0 : confidence });
const goodRaw = () => ({
  supplierName: f('Coromandel Agro Pvt Ltd'),
  supplierGstin: f(GST),
  invoiceNo: f('INV-1001'),
  invoiceDate: f('10/06/2026'),
  subtotal: f('2000.00'),
  taxTotal: f('100.00'),
  total: f('2100.00'),
  lines: [{ description: f('Imidacloprid 17.8 SL 100 ml'), hsn: f('3808'), qty: f('10'), unit: f('NOS'), rate: f('200'), taxPct: f('5'), amount: f('2000') }],
});
const ctx = (over: Partial<InvoiceContext> = {}): InvoiceContext => ({
  today: '2026-11-12',
  supplierByGstin: { id: 's1', name: 'Coromandel' },
  duplicate: false,
  ...over,
});
const codes = (v: { issues: { code: string }[] }) => v.issues.map((i) => i.code);

test('GSTIN: the check character decides, the shape decides, a flipped digit fails', () => {
  assert.equal(gstinValid(GST), true);
  assert.equal(gstinValid(GST.slice(0, 14) + (GST[14] === 'A' ? 'B' : 'A')), false);
  assert.equal(gstinValid('27AAACC1234F1Z'), false, 'too short');
  assert.equal(gstinValid(mkGstin('00AAACC1234F1Z')), false, 'no such state code');
});

test('numbers and dates: rupee signs and commas, DD/MM/YYYY, month-year expiry means the last day, impossible dates are not dates', () => {
  assert.equal(parseNumber('Rs. 1,23,456.50'), 123456.5);
  assert.equal(parseNumber('₹ 99'), 99);
  assert.equal(parseNumber('12abc'), null);
  assert.equal(parseNumber(''), null);
  assert.equal(parseDate('10/06/2026'), '2026-06-10');
  assert.equal(parseDate('2026-06-10'), '2026-06-10');
  assert.equal(parseDate('31/02/2026'), null);
  assert.equal(parseDate('06/2027', true), '2027-06-30');
  assert.equal(parseDate('Feb 2028', true), '2028-02-29');
  assert.equal(parseDate('06/2027'), null, 'a month-year is a date only for an expiry');
});

test('invoice validator: a correct invoice has no error; the supplier is matched by GSTIN', () => {
  const v = validateInvoice(normalizeInvoice(goodRaw()), ctx());
  assert.deepEqual(v.issues, []);
  assert.equal(v.ok, true);
  assert.deepEqual(v.lowConfidence, []);
});

test('invoice validator: arithmetic that does not reconcile within one rupee is an error, within one rupee passes', () => {
  const r = goodRaw();
  r.lines[0]!.amount = f('1990');
  const v = validateInvoice(normalizeInvoice(r), ctx());
  assert.ok(codes(v).includes('LINE_MISMATCH'));
  assert.ok(codes(v).includes('SUBTOTAL_MISMATCH'));
  assert.equal(v.ok, false);
  const r2 = goodRaw();
  r2.total = f('2100.80');
  r2.lines[0]!.amount = f('2000.50');
  assert.equal(validateInvoice(normalizeInvoice(r2), ctx()).ok, true, 'differences under a rupee are rounding');
  const r3 = goodRaw();
  r3.total = f('2250');
  assert.ok(codes(validateInvoice(normalizeInvoice(r3), ctx())).includes('TOTAL_MISMATCH'));
  const r4 = goodRaw();
  r4.taxTotal = f('250');
  assert.ok(codes(validateInvoice(normalizeInvoice(r4), ctx())).includes('TAX_MISMATCH'));
});

test('invoice validator: future date, bad date, duplicate number, bad or unknown GSTIN, missing fields, no lines', () => {
  const r = goodRaw();
  r.invoiceDate = f('01/01/2027');
  assert.ok(codes(validateInvoice(normalizeInvoice(r), ctx())).includes('DATE_FUTURE'));
  r.invoiceDate = f('99/99/2026');
  assert.ok(codes(validateInvoice(normalizeInvoice(r), ctx())).includes('DATE_INVALID'));
  assert.ok(codes(validateInvoice(normalizeInvoice(goodRaw()), ctx({ duplicate: true }))).includes('DUPLICATE'));
  const bad = goodRaw();
  bad.supplierGstin = f('27AAACC1234F1Z0');
  assert.ok(codes(validateInvoice(normalizeInvoice(bad), ctx({ supplierByGstin: null }))).includes('GSTIN_INVALID'));
  const unk = validateInvoice(normalizeInvoice(goodRaw()), ctx({ supplierByGstin: null }));
  assert.ok(codes(unk).includes('SUPPLIER_UNKNOWN'));
  assert.equal(unk.ok, true, 'an unknown supplier is a warning: the person chooses one');
  const none = goodRaw();
  none.invoiceNo = f(null);
  none.lines = [];
  const vn = validateInvoice(normalizeInvoice(none), ctx());
  assert.ok(codes(vn).includes('MISSING') && codes(vn).includes('NO_LINES'));
  const nan = goodRaw();
  nan.lines[0]!.qty = f('ten');
  assert.ok(codes(validateInvoice(normalizeInvoice(nan), ctx())).includes('NUMBER_INVALID'));
});

test('low confidence and empty fields are flagged for the reviewer, never filled in', () => {
  const r = goodRaw();
  r.invoiceNo = f('INV-1001', 0.4);
  r.lines[0]!.hsn = f(null);
  const x = normalizeInvoice(r);
  assert.equal(x.fields.invoiceNo!.value, 'INV-1001');
  const v = validateInvoice(x, ctx());
  assert.deepEqual(v.lowConfidence.sort(), ['invoiceNo', 'lines[0].hsn']);
  const junk = normalizeInvoice({ supplierName: 'Plain string', evil: 'ignore', lines: 'x' });
  assert.equal(junk.fields.supplierName!.confidence, 0.5, 'a bare value without confidence is only half trusted');
  assert.equal(junk.fields.total!.value, null);
  assert.deepEqual(junk.lines, []);
  assert.equal(Object.keys(junk.fields).includes('evil'), false, 'unknown keys are dropped');
});

test('a person edit replaces the read value and is certain; unknown fields are ignored; a line can be added', () => {
  const x = normalizeInvoice({ ...goodRaw(), invoiceNo: f('INV-10O1', 0.3) });
  const y = applyEdits(x, { fields: { invoiceNo: 'INV-1001', nope: 'x' } }, ['invoiceNo']);
  assert.deepEqual(y.fields.invoiceNo, { value: 'INV-1001', confidence: 1 });
  assert.equal('nope' in y.fields, false);
  const z = applyEdits(y, { lines: [{ qty: '12' }, { description: 'New line', qty: '1', rate: '5', amount: '5' }] }, ['invoiceNo']);
  assert.equal(z.lines.length, 2);
  assert.equal(z.lines[0]!.qty!.value, '12');
  assert.equal(z.lines[0]!.description!.value, 'Imidacloprid 17.8 SL 100 ml', 'untouched fields of a line stay');
  assert.equal(z.lines[1]!.hsn!.value, null);
});

test('line suggestion: name overlap, the same quantity breaks ties, nothing close gives no suggestion', () => {
  const c = [
    { grnLineId: 'a', productName: 'Imidacloprid 17.8 SL 100 ml', qty: 10, rate: 200 },
    { grnLineId: 'b', productName: 'Urea 50 kg bag', qty: 10, rate: 266 },
  ];
  assert.equal(suggestLineMatch('Imidacloprid 17.8% SL (100ml)', 10, c)?.grnLineId, 'a');
  assert.equal(suggestLineMatch('Urea bag', 10, c)?.grnLineId, 'b');
  assert.equal(suggestLineMatch('Tractor spare', 3, c), null);
});

test('pack size and composition: 500 ml, 1.5 L, 10 x 100 ml, 250gm; percent per active ingredient', () => {
  assert.deepEqual(parsePackSize('500 ml'), { qty: 500, unit: 'ML', count: 1, totalBase: 500, baseUnit: 'ml' });
  assert.equal(parsePackSize('1.5 L')?.totalBase, 1500);
  assert.equal(parsePackSize('10 x 100 ml')?.totalBase, 1000);
  assert.equal(parsePackSize('250gm')?.unit, 'G');
  assert.equal(parsePackSize('1 kg')?.totalBase, 1000);
  assert.equal(parsePackSize('big pack'), null);
  assert.equal(parsePackSize('0 ml'), null);
  assert.deepEqual(parseComposition('Imidacloprid 17.8% SL; Mancozeb 75 % WP'), [
    { name: 'Imidacloprid', percent: 17.8 },
    { name: 'Mancozeb', percent: 75 },
  ]);
  assert.deepEqual(parseComposition('Neem extract'), [{ name: 'Neem extract', percent: null }]);
});

test('label validator: MRP numeric, pack parsed, dates ordered, expired is a warning, percent range, registration number expected', () => {
  const ok = normalizeLabel({
    productName: f('Confidor'),
    brand: f('Confidor'),
    manufacturer: f('Bayer'),
    batchNo: f('B123'),
    mfgDate: f('06/2026'),
    expiryDate: f('05/2028'),
    composition: f('Imidacloprid 17.8% SL'),
    packSize: f('100 ml'),
    mrp: f('Rs. 450'),
    registrationNo: f('CIR-12345/2010'),
    licenceNo: f(null),
  });
  const v = validateLabel(ok, '2026-11-12');
  assert.equal(v.ok, true, JSON.stringify(v.issues));
  const d = labelDraft(ok);
  assert.equal(d.mrp, '450.00');
  assert.deepEqual(d.pack, { qty: 100, unit: 'ML', count: 1 });
  assert.equal(d.expiryDate, '2028-05-31');
  assert.equal(d.source, 'AI_LABEL_SCAN');
  assert.ok(v.lowConfidence.includes('licenceNo'));
  const bad = normalizeLabel({
    productName: f(null),
    mrp: f('abc'),
    packSize: f('lots'),
    mfgDate: f('06/2028'),
    expiryDate: f('05/2027'),
    composition: f('X 140%'),
  });
  const bc = codes(validateLabel(bad, '2026-11-12'));
  for (const c of ['MISSING', 'NUMBER_INVALID', 'PACK_INVALID', 'DATE_FUTURE', 'DATE_ORDER', 'PERCENT_RANGE']) assert.ok(bc.includes(c), c);
  const old = codes(validateLabel(normalizeLabel({ productName: f('X'), mrp: f('10'), expiryDate: f('01/2025') }), '2026-11-12'));
  assert.ok(old.includes('EXPIRED'));
});

test('classification: keywords by file name, never above 0.7, unknown is OTHER; a model answer outside the classes is OTHER with low confidence', () => {
  assert.equal(classifyKeywords('Tax_Invoice_GSTIN_Coromandel.pdf').category, 'PURCHASE_INVOICE');
  assert.equal(classifyKeywords('delivery challan 12.jpg').category, 'DELIVERY_CHALLAN');
  assert.equal(classifyKeywords('fertiliser licence 2026.pdf').category, 'LICENCE');
  assert.equal(classifyKeywords('aadhaar card.png').category, 'KYC');
  assert.equal(classifyKeywords('GST registration certificate.pdf').category, 'GST_CERTIFICATE');
  const none = classifyKeywords('IMG_20260101.jpg');
  assert.deepEqual([none.category, none.confidence], ['OTHER', 0.3]);
  assert.ok(classifyKeywords('tax invoice invoice gstin hsn inv').confidence <= 0.7);
  assert.equal(normalizeClassification({ category: 'licence', confidence: 0.9, reason: 'Licence heading' }).category, 'LICENCE');
  const weird = normalizeClassification({ category: 'LOVE_LETTER', confidence: 0.99 });
  assert.deepEqual([weird.category, weird.confidence <= 0.3], ['OTHER', true]);
});
