// Runs translate.mjs for each language and keeps going when the public endpoint's quota runs out: it waits (the quota refills after a while) and tries the same language
// again, so a long list can be left alone until it is finished. Safe to stop and start again - finished phrases are never translated twice.
// A language is finished when a round gains nothing while the service is accepting requests (the few phrases left are ones the engine returns unchanged).
// Usage: node scripts/i18n/translate-all.mjs ne sd kok doi mni sa
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const root = path.resolve(import.meta.dirname, '..', '..');
const langs = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const source = JSON.parse(fs.readFileSync(path.join(root, 'apps', 'web', 'i18n', 'source.json'), 'utf8'));
const stamp = () => new Date().toLocaleTimeString();
const missing = (lang) => {
  const f = path.join(root, 'apps', 'web', 'src', 'i18n', `${lang}.js`);
  if (!fs.existsSync(f)) return source.length;
  const have = JSON.parse(
    fs
      .readFileSync(f, 'utf8')
      .replace(/^[^{]*/, '')
      .replace(/;\s*$/, ''),
  );
  return source.filter((s) => !have[s]).length;
};
const accepting = async () => {
  try {
    const r = await fetch('https://translate.googleapis.com/translate_a/single', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client: 'gtx', sl: 'en', tl: 'hi', dt: 't', q: 'Save' }),
    });
    return r.status === 200;
  } catch {
    return false;
  }
};

for (const lang of langs) {
  for (let round = 1; round <= 60; round++) {
    const before = missing(lang);
    while (!(await accepting())) {
      console.log(`${stamp()}  waiting for the quota to refill...`);
      await sleep(60_000);
    }
    console.log(`${stamp()}  ${lang}: ${before} phrases without a translation (round ${round})`);
    spawnSync(process.execPath, [path.join(root, 'scripts', 'i18n', 'translate.mjs'), lang], {
      stdio: 'inherit',
      env: { ...process.env, TRANSLATE_DELAY_MS: '1500' },
    });
    const after = missing(lang);
    if (after < before) continue; // progress: go again until nothing more can be gained
    if (await accepting()) break; // nothing gained although the service was fine: these are the phrases that stay English
    await sleep(120_000);
  }
  console.log(`${stamp()}  ${lang}: finished, ${missing(lang)} phrases stay in English`);
}
console.log('ALL DONE');
