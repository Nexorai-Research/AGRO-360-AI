// Removes from every language dictionary (apps/web/src/i18n/<code>.js) the phrases that no screen or message contains any more (after extract.mjs found them rewritten or removed).
// Usage: node scripts/i18n/prune.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const DICT = path.join(ROOT, 'apps', 'web', 'src', 'i18n');
const live = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'web', 'i18n', 'source.json'), 'utf8')));
for (const f of fs.readdirSync(DICT).filter((x) => x.endsWith('.js'))) {
  const file = path.join(DICT, f);
  const text = fs.readFileSync(file, 'utf8');
  const head = text.slice(0, text.indexOf('export const D'));
  const dict = JSON.parse(text.replace(/^[^{]*/, '').replace(/;\s*$/, ''));
  const kept = Object.fromEntries(Object.entries(dict).filter(([k]) => live.has(k)));
  const gone = Object.keys(dict).length - Object.keys(kept).length;
  if (gone) fs.writeFileSync(file, `${head}export const D = ${JSON.stringify(kept, null, 1)};\n`);
  console.log(`${f.replace('.js', '')}: ${gone} removed, ${Object.keys(kept).length} kept`);
}
