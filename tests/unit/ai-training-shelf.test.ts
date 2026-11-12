import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareShelf, countCandidates, gradeQuiz, makeQuiz, parseShelfReply, rankPassages, splitPassages } from '#ai';
import type { TrainingDoc } from '#ai';

// UC-G13 training retrieval/quiz and UC-G16 shelf comparison: pure parts.
const doc = (id: string, title: string, body: string, version = 1): TrainingDoc => ({ id, title, source: `SOP ${id}`, version, body });
const SPILL = doc(
  'a',
  'Pesticide spill handling',
  'If a pesticide container leaks, keep customers away from the area. Cover the spill with sand or sawdust and sweep it into a labelled container. Never wash the spill into a drain.\n\nReport every spill to the branch manager on the same day.',
);
const BILL = doc(
  'b',
  'Billing a regulated product',
  'Before billing a regulated product, check the licence number of the customer. The invoice must show the batch number and the expiry date of every item.',
);

test('ranking quotes the best passage with its source and version; no match gives nothing', () => {
  const hits = rankPassages('what to do when a pesticide spills', [SPILL, BILL]);
  assert.equal(hits[0]?.itemId, 'a');
  assert.match(hits[0]!.text, /sand or sawdust/);
  assert.deepEqual([hits[0]!.source, hits[0]!.version], ['SOP a', 1]);
  assert.equal(rankPassages('licence number batch', [SPILL, BILL])[0]?.itemId, 'b');
  assert.deepEqual(rankPassages('quantum entanglement', [SPILL, BILL]), []);
  assert.deepEqual(rankPassages('anything', []), []);
  assert.deepEqual(rankPassages('the of and', [SPILL]), [], 'only filler words');
});

test('passages split on blank lines and long paragraphs at sentence ends', () => {
  assert.equal(splitPassages(SPILL).length, 2);
  const long = doc('c', 'Long', Array.from({ length: 30 }, (_, i) => `Sentence number ${i} about storage of fertiliser bags.`).join(' '));
  const ps = splitPassages(long);
  assert.ok(ps.length > 2 && ps.every((p) => p.text.length <= 470));
});

test('a quiz is fixed for a document version, hides nothing but the word, and is graded server side', () => {
  const q1 = makeQuiz(SPILL);
  const q2 = makeQuiz(SPILL);
  assert.deepEqual(q1, q2);
  assert.ok(q1.length >= 1);
  for (const q of q1) {
    assert.match(q.prompt, /_____/);
    assert.ok(q.options.length >= 3 && q.answer >= 0 && q.answer < q.options.length);
  }
  const right = q1.map((q) => ({ id: q.id, option: q.answer }));
  assert.deepEqual(gradeQuiz(q1, right), { score: q1.length, total: q1.length, passed: true });
  const wrong = q1.map((q) => ({ id: q.id, option: (q.answer + 1) % q.options.length }));
  assert.equal(gradeQuiz(q1, wrong).passed, false);
  assert.equal(gradeQuiz(q1, []).score, 0);
  assert.deepEqual(makeQuiz(doc('d', 'Tiny', 'Wash hands after every use.')), []);
});

const cands = [
  { id: 'u', name: 'Urea 50kg' },
  { id: 'd', name: 'DAP 50kg' },
];
test('the vision reply is read strictly: bad entries dropped, unknown ids unmatched, repeats added', () => {
  const r = parseShelfReply(
    'Here:\n```json\n[{"id":"u","count":12,"confidence":0.9},{"id":"u","count":3,"confidence":0.7},{"id":"zzz","name":"Mystery","count":4,"confidence":0.8},{"id":"d","count":-1,"confidence":0.5},{"id":"d","count":2,"confidence":1.5}]\n```',
    cands,
  );
  assert.equal(r.dropped, 2);
  assert.deepEqual(r.estimates[0], { skuId: 'u', label: 'Urea 50kg', count: 15, confidence: 0.7 });
  assert.equal(r.estimates[1]?.skuId, null);
  assert.deepEqual(parseShelfReply('no json here', cands), { estimates: [], dropped: 0 });
});

test('comparison: within tolerance matches, beyond it is short or over, low confidence and unseen stock are labelled, nothing is invented', () => {
  const sys = [
    { skuId: 'u', name: 'Urea', qty: 100 },
    { skuId: 'd', name: 'DAP', qty: 20 },
    { skuId: 'p', name: 'Potash', qty: 8 },
    { skuId: 'g', name: 'Glyphosate', qty: 5 },
  ];
  const rows = compareShelf(
    [
      { skuId: 'u', label: 'Urea', count: 93, confidence: 0.9 },
      { skuId: 'd', label: 'DAP', count: 30, confidence: 0.9 },
      { skuId: 'p', label: 'Potash', count: 2, confidence: 0.3 },
      { skuId: null, label: 'Mystery', count: 4, confidence: 0.9 },
    ],
    sys,
  );
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(by.Urea!.flag, 'MATCH');
  assert.equal(by.DAP!.flag, 'OVER');
  assert.equal(by.DAP!.variance, 10);
  assert.equal(by.Potash!.flag, 'LOW_CONFIDENCE');
  assert.equal(by.Glyphosate!.flag, 'NOT_SEEN');
  assert.equal(by.Glyphosate!.estimated, null);
  assert.equal(by.Mystery!.flag, 'UNMATCHED');
  assert.deepEqual(countCandidates(rows), ['d']);
});
