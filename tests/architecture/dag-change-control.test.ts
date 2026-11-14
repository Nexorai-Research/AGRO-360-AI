import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// WP-16: change control for the approved module dependency DAG. The DAG (docs/architecture/module-dag.json) is pinned by a deterministic hash that is bound to the decision it
// implements (decisionRef) in docs/architecture/module-dag.approval.json. Changing the DAG without updating that record fails here. This is change DETECTION plus an honest
// approval status: it does not prove who approved a change (reviewer identities and CODEOWNERS are an owner decision, H-03) and it never reports an approval that has no approver.
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f: string): string => readFileSync(join(root, 'docs', 'architecture', f), 'utf8');

interface Dag {
  _comment?: string;
  directories: Record<string, string>;
  allowedImports: Record<string, string[]>;
  consumersNeverCalledByCore: string[];
}
interface Record_ {
  schema: string;
  decisionRef: string;
  hashScope: string[];
  dagSha256: string;
  approvalStatus: string;
  approvers: string[];
}

/** Canonical form: object keys sorted, arrays treated as sets (sorted), so formatting and ordering never change the hash. */
function canonical(v: unknown): string {
  if (Array.isArray(v))
    return `[${v
      .map((x) => canonical(x))
      .sort()
      .join(',')}]`;
  if (v !== null && typeof v === 'object')
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}
const dagHash = (d: Dag): string =>
  createHash('sha256')
    .update(canonical({ directories: d.directories, allowedImports: d.allowedImports, consumersNeverCalledByCore: d.consumersNeverCalledByCore }))
    .digest('hex');

const dag = JSON.parse(read('module-dag.json')) as Dag;
const rec = JSON.parse(read('module-dag.approval.json')) as Record_;

test('WP-16: the DAG equals the one pinned in the decision record (an unrecorded DAG change fails)', () => {
  assert.equal(rec.schema, 'agro360.dag-decision/1');
  assert.deepEqual(rec.hashScope, ['directories', 'allowedImports', 'consumersNeverCalledByCore']);
  assert.match(rec.dagSha256, /^[0-9a-f]{64}$/);
  assert.equal(
    dagHash(dag),
    rec.dagSha256,
    'module-dag.json changed: record the change and its decision in docs/architecture/module-dag.approval.json (reviewed by the owners)',
  );
});

test('WP-16: the record is bound to the decision the DAG itself names', () => {
  assert.ok(rec.decisionRef.trim().length > 0, 'a decision reference is required');
  assert.ok((dag._comment ?? '').includes(rec.decisionRef), `module-dag.json must state the same decision reference (${rec.decisionRef})`);
});

test('WP-16: an approval is never claimed without approvers', () => {
  assert.ok(['UNRESOLVED', 'APPROVED'].includes(rec.approvalStatus));
  assert.ok(Array.isArray(rec.approvers));
  if (rec.approvalStatus === 'APPROVED') {
    assert.ok(rec.approvers.length > 0, 'APPROVED needs at least one named approver');
    for (const a of rec.approvers) assert.ok(typeof a === 'string' && a.trim().length > 0 && !/<|placeholder|todo/i.test(a), `invalid approver "${a}"`);
  } else {
    assert.deepEqual(rec.approvers, [], 'UNRESOLVED means no approver is recorded: do not list unconfirmed names');
  }
});

test('WP-16: the hash is deterministic and detects every kind of DAG change (self-test)', () => {
  const copy = (): Dag => JSON.parse(JSON.stringify(dag)) as Dag;
  const base = dagHash(dag);
  // formatting, key order and edge order do not matter
  const shuffled = copy();
  shuffled.allowedImports = Object.fromEntries(
    Object.entries(shuffled.allowedImports)
      .reverse()
      .map(([k, v]) => [k, [...v].reverse()]),
  );
  shuffled.consumersNeverCalledByCore.reverse();
  assert.equal(dagHash(shuffled), base);
  // a new edge, a removed edge, a new module, a changed consumer list, a changed directory all change it (a stale approval cannot cover a different DAG)
  const added = copy();
  added.allowedImports.M13 = ['M10'];
  const removed = copy();
  removed.allowedImports.M07 = removed.allowedImports.M07!.slice(1);
  const module_ = copy();
  module_.directories.extra = 'M99';
  module_.allowedImports.M99 = [];
  const consumers = copy();
  consumers.consumersNeverCalledByCore.pop();
  const dirs = copy();
  dirs.directories.platform = 'M02';
  for (const changed of [added, removed, module_, consumers, dirs]) assert.notEqual(dagHash(changed), base);
  assert.notEqual(dagHash(added), rec.dagSha256, 'a different DAG does not match the recorded approval');
});
