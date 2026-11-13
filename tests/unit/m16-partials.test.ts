import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configureErrorSink, reportError, reportOf } from '../../apps/api/src/error-sink.ts';

// M16 partials: the scale line parser (UC-G15) and the error sink (UC-278). Pure; no network.
/* global globalThis */
// @ts-expect-error plain browser module without types
const { parseScaleLine, stableReading } = (await import('../../apps/web/src/offline/scale-protocol.js')) as {
  parseScaleLine: (l: unknown) => { weight: string; unit: string; stable: boolean; kind: string } | null;
  stableReading: (lines: string[], need?: number) => { weight: string; unit: string } | null;
};
void globalThis;

test('scale lines: the common formats become one reading, anything else is nothing', () => {
  assert.deepEqual(parseScaleLine('ST,GS,   12.500kg'), { weight: '12.500', unit: 'kg', stable: true, kind: 'GROSS' });
  assert.deepEqual(parseScaleLine('US,GS,    0.240 kg\r\n'), { weight: '0.240', unit: 'kg', stable: false, kind: 'GROSS' });
  assert.deepEqual(parseScaleLine('ST,NT,+  2.5 g'), { weight: '2.5', unit: 'g', stable: true, kind: 'NET' });
  assert.deepEqual(parseScaleLine('  12.500 kg  S'), { weight: '12.500', unit: 'kg', stable: true, kind: 'GROSS' });
  assert.deepEqual(parseScaleLine('   0.240 kg  M'), { weight: '0.240', unit: 'kg', stable: false, kind: 'GROSS' });
  assert.deepEqual(parseScaleLine('12.5 kg'), { weight: '12.5', unit: 'kg', stable: false, kind: 'GROSS' }, 'nothing says it settled: not stable');
  for (const bad of ['', '   ', 'OL,GS,  0.000kg', 'ST,GS,  12.5 lb', 'hello', 'ST,XX,1kg', null, undefined, 42])
    assert.equal(parseScaleLine(bad), null, String(bad));
});

test('scale lines: a reading counts only after the same stable weight arrives several times in a row', () => {
  const s = (w: string) => `ST,GS,${w}kg`;
  assert.deepEqual(stableReading([s('12.500'), s('12.500'), s('12.500')]), { weight: '12.500', unit: 'kg', stable: true, kind: 'GROSS' });
  assert.equal(stableReading([s('12.500'), s('12.500')]), null, 'not enough lines yet');
  assert.equal(stableReading([s('12.500'), s('12.510'), s('12.500')]), null, 'the weight is still moving');
  assert.equal(stableReading(['US,GS,12.500kg', s('12.500'), s('12.500')]), null, 'one unstable line in the window');
  assert.equal(stableReading([s('0.000'), s('0.000'), s('0.000')]), null, 'an empty pan is not a load');
  assert.equal(stableReading(['noise', s('3.000'), s('3.000'), s('3.000')], 3)?.weight, '3.000', 'lines that are not readings are skipped');
  assert.equal(stableReading([s('3.000')], 1)?.weight, '3.000', 'a scale that sends one stable line is accepted after it');
});

test('error sink: only server errors are sent, at most one every ten seconds, with no query string, no ids in the path and no message text', () => {
  const sent: string[] = [];
  configureErrorSink('https://errors.example.com/hook', async (_u, body) => void sent.push(body));
  const req = {
    status: 500,
    code: 'INTERNAL',
    method: 'post',
    url: '/api/v1/customers/0192a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b/anonymize?mobile=9876543210',
    correlationId: 'corr-1',
    franchiseId: 'tenant-1',
  };
  assert.equal(reportError({ ...req, status: 404 }, 1_000_000), false, 'a 404 is not an error to track');
  assert.equal(reportError(req, 1_000_000), true);
  assert.equal(reportError(req, 1_005_000), false, 'within ten seconds');
  assert.equal(reportError(req, 1_011_000), true);
  assert.equal(sent.length, 2);
  const doc = JSON.parse(sent[0]!);
  assert.deepEqual(Object.keys(doc).sort(), ['at', 'code', 'correlationId', 'droppedSinceLast', 'franchiseId', 'method', 'path', 'status']);
  assert.equal(doc.path, '/api/v1/customers/:id/anonymize');
  assert.equal(doc.method, 'POST');
  assert.ok(!sent[0]!.includes('9876543210'), 'no query values');
  assert.equal(JSON.parse(sent[1]!).droppedSinceLast, 1);
  configureErrorSink(null);
  assert.equal(reportError(req, 2_000_000), false, 'no address configured: nothing is sent');
  configureErrorSink('ftp://nope.example.com');
  assert.equal(reportError(req, 3_000_000), false, 'only http(s) addresses');
  assert.equal(reportOf({ status: 503, code: 'X', method: 'get', url: '/a?b=1' }, new Date('2026-11-13T10:00:00Z')).at, '2026-11-13T10:00:00.000Z');
  configureErrorSink(null);
});
