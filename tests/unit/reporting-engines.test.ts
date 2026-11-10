import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DATASETS,
  DEFAULT_SEASONS,
  METRICS,
  allowedTiles,
  compareSeason,
  csvCell,
  makeTile,
  metricById,
  seasonOf,
  toCsv,
  toXlsx,
  validateSeasons,
  validateView,
  visibleMetrics,
} from '#reporting';

test('metric registry: unique ids, every metric is fully described and unsigned', () => {
  assert.equal(new Set(METRICS.map((m) => m.id)).size, METRICS.length);
  for (const m of METRICS) {
    assert.ok(m.definition && m.formula && m.source && m.reconcilesTo && m.permission.startsWith('reports.'), m.id);
    assert.equal(m.signedOff, false, `${m.id} needs Finance sign-off (D2906-OD-01)`);
  }
  assert.equal(metricById('net_sales')?.name, 'Net sales');
  assert.equal(metricById('nope'), null);
});
test('metrics: cost and margin are hidden without reports.financial', () => {
  const sales = visibleMetrics(['reports.sales']).map((m) => m.id);
  assert.ok(sales.includes('net_sales'));
  assert.ok(!sales.includes('gross_margin') && !sales.includes('stock_value') && !sales.includes('product_profitability'));
  assert.ok(visibleMetrics(['reports.financial']).some((m) => m.id === 'gross_margin'));
  assert.deepEqual(visibleMetrics([]), []);
});

test('csv: quoting, BOM, CRLF and null cells', () => {
  const out = toCsv(
    [
      { key: 'a', label: 'Name' },
      { key: 'b', label: 'Qty' },
    ],
    [
      { a: 'Urea, 50kg', b: 3 },
      { a: 'say "hi"', b: null },
    ],
  );
  assert.equal(out, '﻿Name,Qty\r\n"Urea, 50kg",3\r\n"say ""hi""",\r\n');
});
test('csv: formula injection is neutralised but negative numbers stay numbers', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell('Hindi: खाद'), 'Hindi: खाद');
});
test('csv: limits', () => {
  assert.throws(() => toCsv([], []), RangeError);
  assert.throws(() => toCsv([{ key: 'a', label: 'a' }], new Array(50_001).fill({ a: 1 })), RangeError);
});

test('seasons: defaults are valid and wrap the year end correctly', () => {
  assert.deepEqual(validateSeasons(DEFAULT_SEASONS), []);
  assert.deepEqual(seasonOf('2026-07-15'), { code: 'KHARIF', year: 2026 });
  assert.deepEqual(seasonOf('2026-12-01'), { code: 'RABI', year: 2026 });
  assert.deepEqual(seasonOf('2027-02-10'), { code: 'RABI', year: 2026 }); // Rabi 2026 runs Nov 2026 - Mar 2027
  assert.deepEqual(seasonOf('2026-04-30'), { code: 'ZAID', year: 2026 });
});
test('seasons: overlaps and bad months are reported', () => {
  const errs = validateSeasons([
    { code: 'A', name: 'A', startMonth: 1, endMonth: 6 },
    { code: 'B', name: 'B', startMonth: 6, endMonth: 9 },
    { code: 'C', name: 'C', startMonth: 0, endMonth: 3 },
  ]);
  assert.ok(errs.some((e) => e.includes('month 6 is already in A')));
  assert.ok(errs.some((e) => e.includes('C: code must') || e.includes('C: months must be 1 to 12')));
  assert.ok(validateSeasons([]).length > 0);
});
test('seasons: same season across years, with change percent', () => {
  const r = compareSeason(
    [
      { date: '2025-07-01', key: 'Urea', value: 100 },
      { date: '2026-08-01', key: 'Urea', value: 150 },
      { date: '2026-12-01', key: 'Urea', value: 999 }, // Rabi, not Kharif
      { date: '2026-07-05', key: 'Seed', value: 40 },
    ],
    'KHARIF',
  );
  assert.deepEqual(
    r.rows.map((x) => x.key),
    ['Urea', 'Seed'],
  );
  assert.deepEqual(r.rows[0]!.years, [
    { year: 2025, value: 100 },
    { year: 2026, value: 150 },
  ]);
  assert.equal(r.rows[0]!.changePct, 50);
  assert.equal(r.rows[1]!.changePct, null);
});

test('views: a valid definition passes; unknown field, bad operator and margin without permission fail', () => {
  const ok = {
    dataset: 'sales_lines',
    columns: ['product', 'value'],
    groupBy: ['product'],
    filters: [{ field: 'value', op: 'gte', value: 100 }],
    sort: [{ field: 'value', dir: 'desc' }],
    limit: 100,
  };
  assert.deepEqual(validateView(ok, ['reports.sales']), []);
  assert.ok(validateView({ ...ok, columns: ['product; DROP TABLE x'] }, []).some((e) => e.includes('unknown field')));
  assert.ok(validateView({ ...ok, filters: [{ field: 'value', op: 'like', value: 1 }] }, []).some((e) => e.includes('op')));
  assert.ok(validateView({ ...ok, columns: ['product', 'margin'], groupBy: undefined }, ['reports.sales']).some((e) => e.includes('needs a permission')));
  assert.deepEqual(validateView({ ...ok, columns: ['product', 'margin'], groupBy: ['product'] }, ['reports.financial']), []);
  assert.ok(validateView({ dataset: 'users', columns: ['a'] }, []).length > 0);
  assert.ok(validateView(null, []).length > 0);
});
test('views: grouping rules, text-only contains, numeric value types, limit', () => {
  assert.ok(validateView({ dataset: 'sales_lines', columns: ['product', 'branch'], groupBy: ['product'] }, []).some((e) => e.includes('with grouping')));
  assert.ok(validateView({ dataset: 'sales_lines', columns: ['value'], groupBy: ['value'] }, []).some((e) => e.includes('measure cannot be grouped')));
  assert.ok(
    validateView({ dataset: 'sales_lines', columns: ['value'], filters: [{ field: 'value', op: 'contains', value: 'x' }] }, []).some((e) =>
      e.includes('text fields only'),
    ),
  );
  assert.ok(
    validateView({ dataset: 'sales_lines', columns: ['value'], filters: [{ field: 'value', op: 'eq', value: 'x' }] }, []).some((e) =>
      e.includes('must be a number'),
    ),
  );
  assert.ok(validateView({ dataset: 'sales_lines', columns: ['value'], limit: 99999 }, []).some((e) => e.includes('limit')));
  for (const d of Object.values(DATASETS)) for (const m of d.measures) assert.equal(d.fields[m]?.type, 'number');
});

test('tiles: real zero, missing data and permission filtering', () => {
  const base = { id: 't', label: 'Net sales', period: { from: '2026-11-01', to: '2026-11-09' }, asOf: '2026-11-09T10:00:00Z', link: '/reports/sales-register' };
  assert.equal(makeTile({ ...base, value: '1250.50' }).state, 'OK');
  const zero = makeTile({ ...base, value: '0.0000' });
  assert.equal(zero.state, 'NO_ACTIVITY');
  assert.equal(zero.value, '0.0000');
  const missing = makeTile({ ...base, value: undefined });
  assert.equal(missing.state, 'INSUFFICIENT_DATA');
  assert.equal(missing.value, null);
  assert.equal(makeTile({ ...base, value: 'NaN' }).state, 'INSUFFICIENT_DATA');
  assert.deepEqual(allowedTiles([{ permission: 'a' }, { permission: 'b' }], ['b']), [{ permission: 'b' }]);
});

test('XLSX export: a valid zip with the sheet, numbers as numbers, text that looks like a formula kept as text, headings in bold', () => {
  const buf = toXlsx(
    [
      { key: 'name', label: 'Product' },
      { key: 'value', label: 'Net sales' },
      { key: 'code', label: 'Code' },
    ],
    [
      { name: '=HYPERLINK("x")', value: '1250.50', code: '0012' },
      { name: 'Urea & <more>', value: 3, code: null },
    ],
  );
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'zip local header');
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50, 'zip end record');
  const entries = buf.readUInt16LE(buf.length - 22 + 10);
  assert.equal(entries, 6);
  const text = buf.toString('utf8');
  for (const part of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/styles.xml']) assert.ok(text.includes(part), part);
  assert.ok(text.includes('<c r="B2"><v>1250.50</v></c>'), 'a decimal string becomes a number');
  assert.ok(text.includes('<c r="C2" t="inlineStr"><is><t xml:space="preserve">0012</t></is></c>'), 'a code with a leading zero stays text');
  assert.ok(text.includes('=HYPERLINK(&quot;x&quot;)') && !text.includes('<f>'), 'never a formula');
  assert.ok(text.includes('Urea &amp; &lt;more&gt;'), 'markup is escaped');
  assert.ok(text.includes('<c r="A1" s="1" t="inlineStr">'), 'bold heading');
  assert.throws(() => toXlsx([], []), RangeError);
});
