// Merges hand-written translations (apps/web/i18n/hand/<code>.json: English phrase -> translation) into the language dictionaries (apps/web/src/i18n/<code>.js).
// A hand translation only FILLS a phrase that has none yet; it never replaces a machine translation that is already there. Every entry is checked first: the phrase must be
// one the app really uses (it is in source.json), the {0} {1} holes must be the same as in English, and it must not be empty or identical to the English text.
// Usage: node scripts/i18n/merge-hand.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const HAND = path.join(ROOT, 'apps', 'web', 'i18n', 'hand');
const DICT = path.join(ROOT, 'apps', 'web', 'src', 'i18n');
const source = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'web', 'i18n', 'source.json'), 'utf8')));
const holes = (s) => (s.match(/\{\d+\}/g) ?? []).sort().join(',');

fs.mkdirSync(DICT, { recursive: true });
let total = 0;
for (const f of fs.existsSync(HAND) ? fs.readdirSync(HAND).filter((x) => x.endsWith('.json')) : []) {
  const lang = f.replace(/\.json$/, '').replace(/-\d+$/, ''); // ne.json, ne-2.json, ne-3.json all belong to Nepali
  let hand;
  try {
    hand = JSON.parse(fs.readFileSync(path.join(HAND, f), 'utf8'));
  } catch (e) {
    console.log(`${lang}: not valid JSON (${e.message.slice(0, 60)}) - skipped`);
    continue;
  }
  const file = path.join(DICT, `${lang}.js`);
  const dict = fs.existsSync(file)
    ? JSON.parse(
        fs
          .readFileSync(file, 'utf8')
          .replace(/^[^{]*/, '')
          .replace(/;\s*$/, ''),
      )
    : {};
  let added = 0;
  let rejected = 0;
  for (const [en, tr] of Object.entries(hand)) {
    const ok = source.has(en) && typeof tr === 'string' && tr.trim() !== '' && tr.trim() !== en && holes(tr) === holes(en);
    if (!ok) {
      rejected++;
      continue;
    }
    if (!dict[en]) {
      dict[en] = tr.trim();
      added++;
    }
  }
  for (const en of Object.keys(dict)) if (!source.has(en)) delete dict[en]; // text that is no longer in the app (screens change) is dropped
  const sorted = Object.fromEntries(Object.entries(dict).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(
    file,
    `// Machine translation (Google Translate web endpoint) plus hand-written phrases, of the English text in apps/web/i18n/source.json. Review with a native speaker.\nexport const D = ${JSON.stringify(sorted, null, 1)};\n`,
  );
  total += added;
  console.log(`${lang}: +${added} filled, ${rejected} rejected, ${Object.keys(sorted).length} in the dictionary`);
}
console.log(`${total} phrases added`);
