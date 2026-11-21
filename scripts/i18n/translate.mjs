// Machine-translates apps/web/i18n/source.json into each language and writes apps/web/src/i18n/<code>.js (loaded on demand when a user picks that language).
// It only translates phrases that have no translation yet, so it can be run again after extract.mjs finds new text, and it can be interrupted and resumed.
//
// ENGINE: Google Translate's public web endpoint (translate.googleapis.com, client=gtx) - no key, unofficial, rate limited. It is fine for building a first full translation
// of an internal tool; for production use the official Cloud Translation API (same request shape, add an API key) and have native speakers review the result.
// Bodo and Kashmiri are not offered by that endpoint, so those two keep their hand-written shell words and show English elsewhere until someone supplies them.
//
// Usage: node scripts/i18n/translate.mjs [lang ...]     (default: every supported language)
//        node scripts/i18n/translate.mjs ta --limit 40   (try the first 40 phrases only, prints them instead of writing)
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SOURCE = path.join(ROOT, 'apps', 'web', 'i18n', 'source.json');
const OUTDIR = path.join(ROOT, 'apps', 'web', 'src', 'i18n');

/** App language code -> the engine's code. */
const MT = {
  hi: 'hi',
  bn: 'bn',
  te: 'te',
  mr: 'mr',
  ta: 'ta',
  ur: 'ur',
  gu: 'gu',
  kn: 'kn',
  ml: 'ml',
  or: 'or',
  pa: 'pa',
  as: 'as',
  mai: 'mai',
  sat: 'sat',
  ne: 'ne',
  sd: 'sd',
  kok: 'kok',
  doi: 'doi',
  mni: 'mni-Mtei',
  sa: 'sa',
};

const args = process.argv.slice(2);
const limitAt = args.indexOf('--limit');
const limit = limitAt >= 0 ? Number(args[limitAt + 1]) : 0;
const langs = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--limit');
const wanted = langs.length ? langs : Object.keys(MT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Pause between requests. The public endpoint answers "too many requests" if it is asked faster than this for long; raise it (TRANSLATE_DELAY_MS) if that happens. */
const DELAY = Number(process.env.TRANSLATE_DELAY_MS ?? 1500);

// `{0}` is a value filled in at run time. The engine would translate or move a bare brace, so each one travels as a made-up word it leaves alone.
const protect = (s) => s.replace(/\{(\d+)\}/g, (_, n) => `Qx${n}z`);
const restore = (s) => s.replace(/Qx(\d+)z/gi, (_, n) => `{${n}}`);
const holes = (s) => (s.match(/\{\d+\}/g) ?? []).sort().join(',');

async function request(code, text) {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const r = await fetch('https://translate.googleapis.com/translate_a/single', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client: 'gtx', sl: 'en', tl: code, dt: 't', q: text }),
        signal: AbortSignal.timeout(30000),
      });
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      if (!r.ok) throw new Error(`HTTP ${r.status} (this language is not offered)`);
      return await r.json();
    } catch (e) {
      if (/not offered/.test(String(e.message))) throw e;
      await sleep(6000 * (attempt + 1)); // a rate limit needs a real pause, not a quick retry
    }
  }
  throw new Error('the translation service kept refusing; try again later');
}

/** Translates a batch of phrases (one per line); returns one translation per phrase, or null where the line could not be matched back. */
async function batch(code, phrases) {
  const data = await request(code, phrases.map(protect).join('\n'));
  const segs = data[0] ?? [];
  const results = [];
  let i = 0;
  for (const p of phrases) {
    const want = protect(p).replace(/\s+/g, '').toLowerCase();
    let seen = '';
    let text = '';
    while (i < segs.length && seen.length < want.length) {
      seen += String(segs[i][1] ?? '')
        .replace(/\s+/g, '')
        .toLowerCase();
      text += String(segs[i][0] ?? '');
      i++;
    }
    results.push(seen === want ? text.replace(/\s+/g, ' ').trim() : null);
  }
  return results;
}

const source = JSON.parse(fs.readFileSync(SOURCE, 'utf8')).slice(0, limit || undefined);
fs.mkdirSync(OUTDIR, { recursive: true });

for (const lang of wanted) {
  const code = MT[lang];
  if (!code) {
    console.log(`${lang}: not offered by the engine - skipped`);
    continue;
  }
  const file = path.join(OUTDIR, `${lang}.js`);
  const dict = {};
  if (fs.existsSync(file))
    Object.assign(
      dict,
      JSON.parse(
        fs
          .readFileSync(file, 'utf8')
          .replace(/^[^{]*/, '')
          .replace(/;\s*$/, ''),
      ),
    );
  const todo = source.filter((s) => !dict[s]);
  let done = 0;
  let skipped = 0;
  const started = Date.now();
  for (let at = 0; at < todo.length;) {
    // about 2500 characters a request keeps the response whole
    let chars = 0;
    const chunk = [];
    while (at + chunk.length < todo.length && (chars < 2500 || chunk.length < 1)) {
      const next = todo[at + chunk.length];
      chars += next.length + 1;
      chunk.push(next);
    }
    let results;
    try {
      results = await batch(code, chunk);
    } catch (e) {
      console.log(`${lang}: ${e.message}`);
      break;
    }
    // a line that could not be matched is retried on its own
    for (let k = 0; k < chunk.length; k++) {
      let t = results[k];
      if (t === null) {
        await sleep(DELAY);
        t = (await batch(code, [chunk[k]]).catch(() => [null]))[0];
      }
      t = t === null ? null : restore(t);
      if (t && holes(t) === holes(chunk[k]) && t !== chunk[k]) {
        dict[chunk[k]] = t;
        done++;
      } else skipped++;
    }
    at += chunk.length;
    await sleep(DELAY);
  }
  if (limit) {
    for (const [k, v] of Object.entries(dict).slice(0, limit)) console.log(`${k}  ->  ${v}`);
    console.log(`${lang}: ${done} translated, ${skipped} kept in English (sample run, nothing written)`);
    continue;
  }
  if (!Object.keys(dict).length) {
    console.log(`${lang}: nothing translated, no file written`);
    continue;
  }
  // only phrases the screens still contain are kept (a phrase that was rewritten or removed leaves the dictionary)
  const live = new Set(JSON.parse(fs.readFileSync(SOURCE, 'utf8')));
  const sorted = Object.fromEntries(
    Object.entries(dict)
      .filter(([k]) => live.has(k))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  fs.writeFileSync(
    file,
    `// Machine translation (Google Translate web endpoint) of the English phrases in apps/web/i18n/source.json. Generated by scripts/i18n/translate.mjs; review with a native speaker.\nexport const D = ${JSON.stringify(sorted, null, 1)};\n`,
  );
  console.log(`${lang}: ${done} new, ${skipped} left in English, ${Object.keys(sorted).length} in the file (${Math.round((Date.now() - started) / 1000)}s)`);
}
