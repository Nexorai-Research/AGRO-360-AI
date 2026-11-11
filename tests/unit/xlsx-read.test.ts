import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateRawSync } from 'node:zlib';
import { toXlsx } from '../../modules/reporting/src/domain/xlsx.ts';
import { XlsxError, xlsxToGrid } from '../../modules/catalogue/src/domain/xlsx-read.ts';

// UC-061: the .xlsx reader of the product import. One test reads what our own writer makes; one builds the zip the way Excel does (deflate, shared strings, rich text, gaps).

/** A zip with deflated entries, like the files Excel and LibreOffice save. */
function zip(files: Record<string, string>, method: 0 | 8 = 8): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBuf = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(raw) >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc32(raw) >>> 0, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

test('reads what the M13 writer produces: text, numbers, quotes and a leading = stay as they were', () => {
  const buf = toXlsx(
    [
      { key: 'name', label: 'name' },
      { key: 'sellingPrice', label: 'sellingPrice' },
      { key: 'note', label: 'note' },
    ],
    [
      { name: 'Urea "46"', sellingPrice: '266.50', note: '=1+1' },
      { name: 'Seed & Co <A>', sellingPrice: '10', note: '' },
    ],
  );
  assert.deepEqual(xlsxToGrid(buf), [
    ['name', 'sellingPrice', 'note'],
    ['Urea "46"', '266.50', '=1+1'],
    ['Seed & Co <A>', '10'],
  ]);
});

test('reads an Excel-style file: deflated parts, shared strings with rich text, empty cells, a gap in the columns, booleans', () => {
  const files = {
    'xl/sharedStrings.xml': '<sst><si><t>name</t></si><si><r><t>Neem </t></r><r><t>oil</t></r></si><si><t xml:space="preserve">price</t></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c><c r="D1"><v>0</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="3"/><c r="C2"><v>120.5</v></c><c r="D2" t="b"><v>1</v></c></row>' +
      '<row r="3"/>' +
      '</sheetData></worksheet>',
  };
  for (const method of [8, 0] as const)
    assert.deepEqual(xlsxToGrid(zip(files, method)), [
      ['name', '', 'price', '0'],
      ['Neem oil', '', '120.5', 'true'],
    ]);
});

test('the first sheet is the lowest-numbered one, whatever order they are stored in', () => {
  const sheet = (v: string) => `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${v}</t></is></c></row></sheetData></worksheet>`;
  assert.deepEqual(xlsxToGrid(zip({ 'xl/worksheets/sheet2.xml': sheet('two'), 'xl/worksheets/sheet1.xml': sheet('one') })), [['one']]);
});

test('refuses what it cannot read, with a message: not a zip, no sheet, macros, too large, a zip bomb', () => {
  assert.throws(() => xlsxToGrid(Buffer.from('name,price\nUrea,10')), XlsxError);
  assert.throws(() => xlsxToGrid(zip({ 'readme.txt': 'hi' })), /no worksheet/);
  assert.throws(() => xlsxToGrid(zip({ 'xl/vbaProject.bin': 'x', 'xl/worksheets/sheet1.xml': '<worksheet/>' })), /macro/);
  assert.throws(() => xlsxToGrid(Buffer.alloc(4_000_001)), /too large/);
  // 50 MB of zeros deflates to about 50 KB: the declared unpacked size is over the limit
  assert.throws(() => xlsxToGrid(zip({ 'xl/worksheets/sheet1.xml': '0'.repeat(50_000_000) })), /too large/);
});
