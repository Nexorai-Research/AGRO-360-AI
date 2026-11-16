// Usage (from apps/mobile): node scripts/gen-wake-assets.mjs        regenerate the wake assets after editing src/wake-config.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WAKE_CONFIG, buildKeywordsFile, buildRuntimeJson } from '../src/wake-config.mjs';

const dir = fileURLToPath(new URL('../android/app/src/main/assets/wake/', import.meta.url));
const vocab = readFileSync(`${dir}model/tokens.txt`, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => l.split(' ')[0]);
writeFileSync(`${dir}keywords.txt`, buildKeywordsFile(WAKE_CONFIG, vocab));
writeFileSync(`${dir}wake-config.json`, buildRuntimeJson(WAKE_CONFIG));
console.log('wrote keywords.txt and wake-config.json');
