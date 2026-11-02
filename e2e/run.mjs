// Runs every live end-to-end spec (e2e/specs/*.mjs) one after another and fails if any fails or times out. Add a spec file for each new module; helpers live in lib.mjs
// outside the specs folder, so nothing needs to be excluded by name.
// Prerequisites (see docs/ci.md): the stack from `npm run env:setup`, plus `npm run api:dev` (KEYCLOAK_ADMIN_PASSWORD set) and `npm run worker:dev`.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dirname, 'specs');
const specs = readdirSync(dir)
  .filter((f) => f.endsWith('.mjs'))
  .sort();
if (specs.length === 0) {
  console.error('no e2e specs found in e2e/specs');
  process.exit(1);
}
const results = [];
for (const s of specs) {
  console.log(`\n######## ${s}`);
  // a hung spec must not block the job until its timeout: five minutes is far above the normal runtime (about a minute)
  const r = spawnSync(process.execPath, [join(dir, s)], { stdio: 'inherit', timeout: 300_000 });
  if (r.error) console.error(`${s}: ${r.error.message}`);
  results.push([s, r.status === 0]);
}
console.log('\n######## summary');
for (const [s, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'} ${s}`);
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
