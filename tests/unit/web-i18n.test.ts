import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UI_LANGUAGES } from '#kernel';

// @ts-expect-error plain browser module without types
const data = (await import('../../apps/web/src/i18n-data.js')) as {
  FULL_TABLES: Record<string, string[]>;
  KEYS: string[];
  LANGS: [string, string][];
  RTL: Set<string>;
  TRANSLATIONS: Record<string, Record<string, string>>;
};
const { FULL_TABLES, KEYS, LANGS, RTL, TRANSLATIONS } = data;

test('the header offers exactly the languages the API accepts, English first', () => {
  assert.deepEqual(
    LANGS.map(([code]) => code),
    [...UI_LANGUAGES],
  );
  assert.equal(LANGS.length, 23, 'English plus the 22 scheduled languages');
  assert.equal(new Set(LANGS.map(([, name]) => name)).size, LANGS.length, 'every language has its own name');
});

test('every complete table has one non-empty entry per phrase', () => {
  for (const [lang, words] of Object.entries(FULL_TABLES)) {
    assert.equal(words.length, KEYS.length, `${lang} has ${words.length} entries, expected ${KEYS.length}`);
    for (const [i, w] of words.entries()) assert.ok(typeof w === 'string' && w.trim() !== '', `${lang}: empty entry for "${KEYS[i]}"`);
    assert.ok(TRANSLATIONS[lang], `${lang} is in TRANSLATIONS`);
  }
});

test('no translation is the English text (a copy-paste slip) except words that are written the same', () => {
  const same = new Set(['Platform']); // none expected; keep the list explicit
  for (const [lang, table] of Object.entries(TRANSLATIONS))
    for (const [k, v] of Object.entries(table as Record<string, string>)) if (!same.has(k)) assert.notEqual(v, k, `${lang}: "${k}" is untranslated`);
});

test('only Urdu and Kashmiri are right to left; every language with a table is in the header', () => {
  assert.deepEqual([...RTL].sort(), ['ks', 'ur']);
  for (const lang of Object.keys(TRANSLATIONS))
    assert.ok(
      LANGS.some(([c]) => c === lang),
      `${lang} is missing from the header list`,
    );
});

test('every language dictionary is well formed: known phrases, same {0} {1} holes as English, no empty text', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../../apps/web/src/i18n/', import.meta.url);
  const source = new Set(JSON.parse(readFileSync(new URL('../../apps/web/i18n/source.json', import.meta.url), 'utf8')) as string[]);
  const holes = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort().join(',');
  const codes = readdirSync(dir).filter((f) => f.endsWith('.js'));
  assert.ok(codes.length >= 15, 'dictionaries are present');
  for (const f of codes) {
    const code = f.replace('.js', '');
    assert.ok(
      LANGS.some(([c]) => c === code),
      `${f} is not a language of the header`,
    );
    const mod = (await import(new URL(f, dir).href)) as { D: Record<string, string> };
    for (const [en, tr] of Object.entries(mod.D)) {
      assert.ok(source.has(en), `${code}: "${en}" is not a phrase of the app (run extract.mjs)`);
      assert.ok(typeof tr === 'string' && tr.trim() !== '', `${code}: empty translation for "${en}"`);
      assert.equal(holes(tr), holes(en), `${code}: holes differ for "${en}"`);
    }
  }
});

test('the header lists every one of the 22 scheduled languages of the Eighth Schedule (audit of the language selector)', () => {
  const EIGHTH_SCHEDULE = [
    'Assamese',
    'Bengali',
    'Bodo',
    'Dogri',
    'Gujarati',
    'Hindi',
    'Kannada',
    'Kashmiri',
    'Konkani',
    'Maithili',
    'Malayalam',
    'Manipuri',
    'Marathi',
    'Nepali',
    'Odia',
    'Punjabi',
    'Sanskrit',
    'Santali',
    'Sindhi',
    'Tamil',
    'Telugu',
    'Urdu',
  ];
  // header code per language (ISO 639); the header shows each language in its own script
  const CODE: Record<string, string> = {
    Assamese: 'as',
    Bengali: 'bn',
    Bodo: 'brx',
    Dogri: 'doi',
    Gujarati: 'gu',
    Hindi: 'hi',
    Kannada: 'kn',
    Kashmiri: 'ks',
    Konkani: 'kok',
    Maithili: 'mai',
    Malayalam: 'ml',
    Manipuri: 'mni',
    Marathi: 'mr',
    Nepali: 'ne',
    Odia: 'or',
    Punjabi: 'pa',
    Sanskrit: 'sa',
    Santali: 'sat',
    Sindhi: 'sd',
    Tamil: 'ta',
    Telugu: 'te',
    Urdu: 'ur',
  };
  assert.equal(EIGHTH_SCHEDULE.length, 22);
  const offered = new Set(LANGS.map(([c]) => c));
  for (const name of EIGHTH_SCHEDULE) assert.ok(offered.has(CODE[name]!), `${name} (${CODE[name]}) is missing from the header`);
  assert.deepEqual([...offered].filter((c) => c !== 'en').sort(), Object.values(CODE).sort(), 'nothing else is offered besides English');
});
