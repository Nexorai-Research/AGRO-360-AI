// Runs every live end-to-end script (e2e/*.mjs except this runner and lib.mjs) one after another and fails if any fails. Add a file here for each new module.
// Prerequisites (see docs/ci.md): the stack from `npm run env:setup`, plus `npm run api:dev` (KEYCLOAK_ADMIN_PASSWORD set) and `npm run worker:dev`.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = import.meta.dirname;
const scripts = readdirSync(dir)
  .filter((f) => f.endsWith('.mjs') && f !== 'run.mjs' && f !== 'lib.mjs')
  .sort();
const results = [];
for (const s of scripts) {
  console.log(`\n######## ${s}`);
  const r = spawnSync(process.execPath, [join(dir, s)], { stdio: 'inherit' });
  results.push([s, r.status === 0]);
}
console.log('\n######## summary');
for (const [s, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'} ${s}`);
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
