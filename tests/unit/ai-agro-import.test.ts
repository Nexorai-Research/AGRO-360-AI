import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { AGRO_CSV_COLUMNS, AGRO_CSV_TEMPLATE, parseCsv, readKnowledgeCsv } from '#ai';

// The agronomy knowledge CSV import: the file reader. Pure.
const refused = (fn: () => unknown) => assert.throws(fn, (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED');

test('the CSV reader handles quotes, commas and line breaks inside quotes, doubled quotes, CRLF, LF, a byte-order mark and blank lines', () => {
  const text = '﻿a,b,c\r\n1,"x, y",3\r\n"line\nbreak","say ""hi""",\n\n4,5,6';
  assert.deepEqual(parseCsv(text), [
    ['a', 'b', 'c'],
    ['1', 'x, y', '3'],
    ['line\nbreak', 'say "hi"', ''],
    ['4', '5', '6'],
  ]);
  assert.deepEqual(parseCsv('a,b\rc,d\r'), [
    ['a', 'b'],
    ['c', 'd'],
  ]);
  refused(() => parseCsv('a,"open'));
});

test('the template is the header of the known columns; a file is read into entry bodies with the line of each row; empty cells are left out and lists are split on semicolons', () => {
  assert.equal(AGRO_CSV_TEMPLATE, AGRO_CSV_COLUMNS.join(',') + '\r\n');
  const rows = readKnowledgeCsv(
    'kind,crop,nameEn,symptoms,ingredients,source,sourceRef,doseText\r\n' +
      'DISEASE,Tomato,Early blight,"rings; yellowing ; ",,ICAR,Bulletin 12,\r\n' +
      'PEST,Cotton,Whitefly,"leaf curl",imidacloprid;thiamethoxam,KVK,Local note,\r\n',
  );
  assert.deepEqual(rows, [
    { line: 2, body: { kind: 'DISEASE', crop: 'Tomato', nameEn: 'Early blight', symptoms: ['rings', 'yellowing'], source: 'ICAR', sourceRef: 'Bulletin 12' } },
    {
      line: 3,
      body: {
        kind: 'PEST',
        crop: 'Cotton',
        nameEn: 'Whitefly',
        symptoms: ['leaf curl'],
        ingredients: ['imidacloprid', 'thiamethoxam'],
        source: 'KVK',
        sourceRef: 'Local note',
      },
    },
  ]);
});

test('a file that is not the template is refused whole: empty, header only, unknown or missing or repeated column, too many rows, too large', () => {
  refused(() => readKnowledgeCsv(''));
  refused(() => readKnowledgeCsv(AGRO_CSV_TEMPLATE));
  refused(() => readKnowledgeCsv('kind,crop,nameEn,source,sourceRef,colour\r\nA,B,C,D,E,F\r\n'));
  refused(() => readKnowledgeCsv('kind,crop,nameEn\r\nA,B,C\r\n'));
  refused(() => readKnowledgeCsv('kind,crop,nameEn,source,sourceRef,crop\r\nA,B,C,D,E,F\r\n'));
  refused(() => readKnowledgeCsv('kind,crop,nameEn,source,sourceRef\r\n' + 'A,B,C,D,E\r\n'.repeat(501)));
  refused(() => readKnowledgeCsv('kind,crop,nameEn,source,sourceRef\r\n' + 'x'.repeat(1_000_001)));
  assert.equal(readKnowledgeCsv('kind,crop,nameEn,source,sourceRef\r\n' + 'A,B,C,D,E\r\n'.repeat(500)).length, 500);
});
