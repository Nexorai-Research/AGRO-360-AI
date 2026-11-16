import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error plain module without types
import { WAKE_CONFIG, validateWakeConfig, buildKeywordsFile, buildRuntimeJson } from '../src/wake-config.mjs';

const validate = validateWakeConfig as (c?: unknown, v?: string[]) => { ok: boolean; errors: string[] };
const keywords = buildKeywordsFile as (c?: unknown, v?: string[]) => string;
const runtime = buildRuntimeJson as (c?: unknown) => string;
const cfg = WAKE_CONFIG as { phrases: Array<Record<string, unknown>>; engine: Record<string, unknown> } & Record<string, unknown>;

const assets = new URL('../android/app/src/main/assets/wake/', import.meta.url);
const read = (p: string) => {
  try {
    return readFileSync(new URL(p, assets), 'utf8');
  } catch {
    return null; // android/ assets are not present in every checkout
  }
};
const vocabText = read('model/tokens.txt');
const vocab = vocabText
  ? vocabText
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => l.split(' ')[0] as string)
  : undefined;

test('the shipped config is valid, with and without the model vocabulary', () => {
  assert.deepEqual(validate(cfg).errors, []);
  if (vocab) assert.deepEqual(validate(cfg, vocab).errors, []);
});

test('keywords file has one "tokens :boost #threshold @id" line per phrase', () => {
  const lines = keywords(cfg).trim().split('\n');
  assert.equal(lines.length, cfg.phrases.length);
  assert.equal(lines[0], '▁HE Y ▁A G RO :1.5 #0.3 @HEY_AGRO');
  for (const l of lines) assert.match(l, /^(\S+ )+:[\d.]+ #[\d.]+ @[A-Z0-9_]+$/u);
});

test('generated android assets match the config (run node scripts/gen-wake-assets.mjs if this fails)', () => {
  const k = read('keywords.txt');
  const r = read('wake-config.json');
  if (k === null || r === null) return;
  assert.equal(k, keywords(cfg, vocab));
  assert.equal(r, runtime(cfg));
});

test('validation rejects bad numbers, unknown tokens, short phrases and duplicate ids', () => {
  const bad = (patch: Record<string, unknown>) => validate({ ...cfg, ...patch }, vocab ?? ['a']);
  assert.equal(bad({ sampleRate: 8000 }).ok, false);
  assert.equal(bad({ engine: { ...cfg.engine, keywordsThreshold: 2 } }).ok, false);
  assert.equal(bad({ phrases: [] }).ok, false);
  assert.equal(bad({ phrases: [{ id: 'X', tokens: ['▁A', 'B'], boost: 1, threshold: 0.2 }] }).ok, false);
  assert.equal(bad({ phrases: [{ id: 'bad id', tokens: ['A', 'B', 'C'], boost: 1, threshold: 0.2 }] }).ok, false);
  const dup = { id: 'A', tokens: ['A', 'B', 'C'], boost: 1, threshold: 0.2 };
  assert.equal(bad({ phrases: [dup, dup] }).ok, false);
  assert.match(validate(cfg, ['▁HE']).errors.join(), /not in tokens\.txt/);
  assert.throws(() => keywords({ ...cfg, phrases: [] }));
  assert.equal(validate(null).ok, false);
});
