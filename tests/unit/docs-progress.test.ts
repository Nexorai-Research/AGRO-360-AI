import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, parseTracker } from '../../scripts/docs/progress.ts';

test('docs/PROGRESS.md is generated from the trackers and is up to date (run: npm run docs:progress)', () => {
  const file = readFileSync(join(import.meta.dirname, '..', '..', 'docs', 'PROGRESS.md'), 'utf8');
  assert.equal(file, build(), 'docs/PROGRESS.md is stale - run: npm run docs:progress');
});

test('tracker parser: counts status buckets from the first word and keeps notes', () => {
  const md = [
    '| UC | Title | Rel. | Status | Notes |',
    '| --- | --- | --- | --- | --- |',
    '| UC-001 | Create thing | R0 | DONE (API) | all good |',
    '| UC-002 | Other | R0 | PARTIAL / BLOCKED | needs M14 |',
    '| UC-003 | Third | R5 | PENDING | not started |',
    '| UC-004 | Fourth | R0 | BLOCKED | decision |',
    '| not a row | x | y | DONE | z |',
  ].join('\n');
  const rows = parseTracker(md);
  assert.deepEqual(
    rows.map((r) => r.bucket),
    ['DONE', 'PARTIAL', 'PENDING', 'BLOCKED'],
  );
  assert.equal(rows[1]!.note, 'needs M14');
});
