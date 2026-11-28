// Choosing a language changed only part of the landing page: many of its phrases had no translation. These languages translate every one of them.
// The phrases are the ones the signed-out page shows, product tour included (demo product, batch and person names are left out on purpose).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain browser module without types
import { makeTranslator } from '../../apps/web/src/i18n-dom.js';

const phrases = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'landing-phrases.json'), 'utf8')) as string[];

// names and codes that stay in English letters in every language
const KEPT = /AGRO|ERP|GST|AI\b|UPI|INV|WhatsApp|Medhavya Systems/g;

for (const lang of ['hi', 'mr', 'bn', 'te', 'ta', 'ur', 'gu', 'kn', 'ml', 'or', 'pa', 'as', 'ne']) {
  test(`the whole landing page has words in ${lang}`, async () => {
    const { D } = (await import(`../../apps/web/src/i18n/${lang}.js`)) as { D: Record<string, string> };
    const translator = makeTranslator(D) as { tr: (s: string) => string | null };
    assert.deepEqual(
      phrases.filter((p) => translator.tr(p) === null),
      [],
    );
  });

  // a sentence with no entry of its own was taken apart by a short pattern ("{0} to {1}") and came out half English
  test(`no landing page sentence is left half English in ${lang}`, async () => {
    const { D } = (await import(`../../apps/web/src/i18n/${lang}.js`)) as { D: Record<string, string> };
    const translator = makeTranslator(D) as { tr: (s: string) => string | null };
    const halfEnglish = phrases.filter((p) => /[A-Za-z]{2,}/.test((translator.tr(p) ?? p).replace(KEPT, '')));
    assert.deepEqual(halfEnglish, []);
  });
}

test('long scripts get a smaller landing headline so it does not slide under the header', () => {
  const css = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'landing.css'), 'utf8');
  const rule = css.match(/html:is\(([^)]*\)[^{]*)\.sc-copy h1\s*\{([^}]*)\}/);
  for (const lang of ['mr', 'bn', 'as', 'te', 'kn', 'ta', 'ml']) assert.ok(rule?.[1]?.includes(`[lang='${lang}']`), lang);
  assert.match(rule?.[2] ?? '', /font-size:[^;]*vh/);
});
