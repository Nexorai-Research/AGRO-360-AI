import { inflateRawSync } from 'node:zlib';

// M04 UC-061: read the first sheet of an .xlsx file as a grid of text, without a spreadsheet library. An .xlsx is a zip of XML parts; the parts that matter are the sheet and, for files
// saved by Excel or LibreOffice, the shared strings. Anything that is not a plain zip of those parts (encrypted, macro, old .xls) is refused with a clear message, never guessed at.

/** The most one sheet may unpack to; a small zip that unpacks to gigabytes (a zip bomb) is refused. */
const MAX_PART_BYTES = 40_000_000;
export const MAX_XLSX_BYTES = 4_000_000;

export class XlsxError extends Error {}

interface Entry {
  name: string;
  method: number;
  size: number;
  uncompressed: number;
  offset: number;
}

function entries(buf: Buffer): Map<string, Entry> {
  // end-of-central-directory record: the last 22+ bytes, signature 0x06054b50
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new XlsxError('this is not an .xlsx file (no zip directory found)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Entry>();
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new XlsxError('the .xlsx file is damaged (bad zip directory)');
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    out.set(name, {
      name,
      method: buf.readUInt16LE(p + 10),
      size: buf.readUInt32LE(p + 20),
      uncompressed: buf.readUInt32LE(p + 24),
      offset: buf.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function read(buf: Buffer, e: Entry): string {
  if (e.uncompressed > MAX_PART_BYTES) throw new XlsxError('the sheet is too large to read');
  const h = e.offset;
  if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50) throw new XlsxError('the .xlsx file is damaged (bad zip entry)');
  const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
  const raw = buf.subarray(start, start + e.size);
  if (e.method === 0) return raw.toString('utf8');
  if (e.method === 8) {
    try {
      return inflateRawSync(raw, { maxOutputLength: MAX_PART_BYTES }).toString('utf8');
    } catch {
      throw new XlsxError('the sheet could not be unpacked (damaged or too large)');
    }
  }
  throw new XlsxError('the .xlsx file uses a compression this reader does not support');
}

const unescapeXml = (s: string): string =>
  s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** All text runs of one <si> or <is> element (rich text is split into several <t>). */
const textOf = (xml: string): string => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1]!)).join('');

function sharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!));
}

const colIndex = (ref: string): number => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** The first worksheet as rows of text; empty cells are ''. Numbers keep the text Excel stored; dates stay as the serial number (the product import has no date column). */
export function xlsxToGrid(buf: Buffer): string[][] {
  if (buf.length > MAX_XLSX_BYTES) throw new XlsxError('the file is too large (4 MB at most; 10,000 product rows fit easily)');
  const files = entries(buf);
  if (files.has('xl/vbaProject.bin')) throw new XlsxError('macro-enabled workbooks are not accepted; save the file as a plain .xlsx');
  const sheetName = [...files.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]))[0];
  if (!sheetName) throw new XlsxError('no worksheet was found in the file');
  const shared = sharedStrings(files.has('xl/sharedStrings.xml') ? read(buf, files.get('xl/sharedStrings.xml')!) : undefined);
  const sheet = read(buf, files.get(sheetName)!);
  const grid: string[][] = [];
  for (const row of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells: string[] = [];
    for (const c of (row[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const type = /\bt="([a-zA-Z]+)"/.exec(attrs)?.[1];
      const body = c[2] ?? '';
      let text: string;
      if (type === 's') text = shared[Number(/<v>(\d+)<\/v>/.exec(body)?.[1])] ?? '';
      else if (type === 'inlineStr') text = textOf(body);
      else if (type === 'b') text = /<v>1<\/v>/.test(body) ? 'true' : 'false';
      else text = unescapeXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '');
      const at = ref ? colIndex(ref) : cells.length;
      if (at > 16_384) throw new XlsxError('the sheet has too many columns');
      while (cells.length < at) cells.push('');
      cells[at] = text;
    }
    grid.push(cells);
    if (grid.length > 1_000_001) throw new XlsxError('the sheet has too many rows');
  }
  while (grid.length && grid[grid.length - 1]!.every((x) => x === '')) grid.pop(); // trailing empty rows
  return grid;
}
