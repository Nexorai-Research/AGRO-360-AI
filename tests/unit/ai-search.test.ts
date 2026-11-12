import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAliasIndex, checkAlias, editDistance, normalizeText, searchProducts, soundKey, tokenize, transliterate } from '#ai';
import type { AliasPair, SearchDoc } from '#ai';

// UC-264: script folding, sound keys, typo tolerance, aliases and the explanation of every hit.
const ALIASES: AliasPair[] = [
  { term: 'makka', canonical: 'maize' },
  { term: 'मक्का', canonical: 'maize' },
  { term: 'kapas', canonical: 'cotton' },
  { term: 'कापूस', canonical: 'cotton' },
  { term: 'safed makkhi', canonical: 'whitefly' },
  { term: 'khad', canonical: 'fertilizer' },
  { term: 'यूरिया', canonical: 'urea' },
];
const DOCS: SearchDoc[] = [
  { id: 'p1', fields: { name: 'Maize Hybrid Seed 4kg', code: 'MZ-001', brand: 'Kaveri', category: 'Seeds', crop: 'Maize' } },
  { id: 'p2', fields: { name: 'Urea 45kg', localName: 'यूरिया', code: 'FT-010', category: 'Fertilizer' } },
  { id: 'p3', fields: { name: 'Imidacloprid 17.8 SL', code: 'PS-005', category: 'Insecticide', crop: 'Cotton' } },
  { id: 'p4', fields: { name: 'Whitefly Trap Sheet', code: 'TR-002', category: 'Traps' } },
  { id: 'p5', fields: { name: 'Mancozeb 75 WP', code: 'PS-006', brand: 'Dhanuka', category: 'Fungicide' } },
];
const idx = buildAliasIndex(ALIASES);
const ids = (q: string): string[] => searchProducts(q, DOCS, idx).map((h) => h.id);

test('Devanagari is read as Latin letters and spelling variants meet in one sound key', () => {
  assert.equal(transliterate('कपास'), 'kapaas');
  assert.equal(transliterate('मक्का'), 'makkaa');
  assert.equal(normalizeText('  Mancozeb-75  WP '), 'mancozeb 75 wp');
  assert.equal(soundKey('कपास'), soundKey('kapas'));
  assert.equal(soundKey('kapus'), soundKey('kapas'));
  assert.equal(soundKey('dhanuka'), soundKey('danuka'));
  assert.equal(soundKey('phosphate'), soundKey('fosfate'));
  assert.deepEqual(
    tokenize('Safed Makkhi').map((t) => t.text),
    ['safed', 'makkhi'],
  );
  assert.deepEqual(tokenize('!!! ---'), []);
});

test('edit distance counts a swapped pair as one change and stops early', () => {
  assert.equal(editDistance('urea', 'uera'), 1);
  assert.equal(editDistance('maize', 'maise'), 1);
  assert.equal(editDistance('abc', 'abc'), 0);
  assert.ok(editDistance('maize', 'tractor', 2) > 2);
});

test('English, Devanagari and Hinglish words find the same product; each hit says why', () => {
  assert.equal(ids('maize')[0], 'p1');
  assert.equal(ids('makka')[0], 'p1', 'Hinglish alias');
  assert.equal(ids('मक्का')[0], 'p1', 'Devanagari alias');
  const h = searchProducts('makka', DOCS, idx)[0]!;
  assert.equal(h.because[0]!.how, 'ALIAS');
  assert.deepEqual(h.because[0]!.via, { typed: 'makka', means: 'maize' });
  assert.equal(ids('urea')[0], 'p2');
  assert.equal(ids('yuriya')[0], 'p2', 'sound of the Hindi word, no alias needed or alias via the group');
  assert.equal(ids('यूरिया')[0], 'p2');
  assert.equal(ids('कापूस')[0], 'p3', 'cotton crop on the pesticide');
  assert.equal(ids('kapus')[0], 'p3');
});

test('a multi-word alias works as a phrase', () => {
  assert.equal(ids('safed makkhi')[0], 'p4');
  const h = searchProducts('safed makkhi', DOCS, idx)[0]!;
  assert.equal(h.because[0]!.how, 'ALIAS');
});

test('typos are tolerated by word length, short words are not', () => {
  const h = searchProducts('mancozeb', DOCS, idx);
  assert.equal(h[0]!.id, 'p5');
  assert.equal(h[0]!.because[0]!.how, 'EXACT');
  const t = searchProducts('mancozeeb', DOCS, idx)[0]!;
  assert.equal(t.id, 'p5');
  assert.equal(t.because[0]!.how, 'SOUND', 'a doubled vowel is the same sound');
  const t2 = searchProducts('manczeb', DOCS, idx)[0]!;
  assert.equal(t2.id, 'p5');
  assert.equal(t2.because[0]!.how, 'TYPO');
  assert.equal(t2.because[0]!.distance, 1);
  assert.deepEqual(ids('uea'), [], 'a three-letter word may not be off by one');
});

test('prefix, field weights and ranking: a name hit beats a category hit; every typed word must be found', () => {
  assert.equal(ids('mancoz')[0], 'p5');
  assert.equal(searchProducts('mancoz', DOCS, idx)[0]!.because[0]!.how, 'PREFIX');
  const docs: SearchDoc[] = [
    { id: 'a', fields: { name: 'Seed Drill', category: 'Equipment' } },
    { id: 'b', fields: { name: 'Equipment cover', category: 'Seeds' } },
  ];
  const r = searchProducts('seed', docs, buildAliasIndex([]));
  assert.equal(r[0]!.id, 'a');
  assert.ok(r[0]!.score > (r[1]?.score ?? 0));
  assert.deepEqual(ids('maize tractor'), [], 'all words must match');
  assert.deepEqual(ids('   '), []);
  assert.deepEqual(ids('zzzzqq'), []);
  assert.equal(searchProducts('seed', docs, buildAliasIndex([]), 1).length, 1, 'limit');
  assert.equal(searchProducts('mz-001', DOCS, idx)[0]!.because[0]!.field, 'code');
});

test('an alias group joins everything that shares a word, and the typed phrase itself is not an alias hit', () => {
  const i = buildAliasIndex([
    { term: 'corn', canonical: 'maize' },
    { term: 'makka', canonical: 'maize' },
  ]);
  const r = searchProducts('corn', [{ id: 'x', fields: { name: 'Makka seed' } }], i);
  assert.equal(r[0]!.id, 'x', 'corn = maize = makka');
  assert.equal(r[0]!.because[0]!.how, 'ALIAS');
});

test('checkAlias cleans the input and names the field that is wrong', () => {
  assert.deepEqual(checkAlias({ term: ' dhaan ', canonical: 'paddy', kind: 'CROP' }), { term: 'dhaan', canonical: 'paddy', kind: 'CROP', errors: [] });
  const bad = checkAlias({ term: '', canonical: 12, kind: 'COLOUR' });
  assert.deepEqual(bad.errors.map((e) => e.field).sort(), ['canonical', 'kind', 'term']);
  assert.equal(checkAlias({ term: 'kapas', canonical: 'kapus' }).errors[0]!.field, 'canonical', 'same sound is not an alias');
  assert.equal(checkAlias({ term: 'a b c d', canonical: 'x' }).errors[0]!.field, 'term');
  assert.equal(checkAlias({ term: '###', canonical: 'x' }).errors[0]!.message, 'must contain letters');
});
