// Creates the template database used by the CI integration shards: migrations are applied ONCE here, and every test file then clones it
// (tests/helpers/db.ts honours PG_TEMPLATE_DB). Usage: PG_ADMIN_URL=... node --import ./scripts/dev/register.mjs scripts/ci/template-db.ts [name]
import { createTemplateDb } from '../../tests/helpers/db.ts';

const name = process.argv[2] ?? process.env.PG_TEMPLATE_DB ?? 'agro_ci_template';
const t0 = Date.now();
await createTemplateDb(name);
console.log(`template database "${name}" ready (${Date.now() - t0} ms); export PG_TEMPLATE_DB=${name}`);
