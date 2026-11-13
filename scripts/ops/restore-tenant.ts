// Restores ONE franchise from a franchise backup file (M16 UC-276) into an EMPTY recovery database. See docs/engineering/runbook-backup-restore.md.
// Usage: INTEGRATION_SECRET=... node --import ./scripts/dev/register.mjs scripts/ops/restore-tenant.ts --file <x.a360bk> --tenant <franchise id> --database-url <superuser url>
// The database must already have the migrations and the franchise's own platform.tenant row. The connection must be allowed to set session_replication_role (a superuser).
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Pool } from '#db';
import { backupKeyFor, openBackup, readCounts, restoreInto } from '#integration';

const { values } = parseArgs({ options: { file: { type: 'string' }, tenant: { type: 'string' }, 'database-url': { type: 'string' } } });
const secret = process.env.INTEGRATION_SECRET ?? '';
if (!values.file || !values.tenant || !values['database-url'] || secret.length < 32) {
  console.error('usage: INTEGRATION_SECRET=<32+ characters> restore-tenant.ts --file <backup> --tenant <franchise id> --database-url <url>');
  process.exit(2);
}
if (/(^|[@/.])(prod|production)([.:/-]|$)/i.test(values['database-url']) && process.env.RESTORE_ALLOW_PRODUCTION !== 'yes') {
  console.error(
    'the database address looks like production; this tool restores into a recovery database. Set RESTORE_ALLOW_PRODUCTION=yes only if the platform team has agreed.',
  );
  process.exit(2);
}

const plain = openBackup(await readFile(values.file), backupKeyFor(secret, values.tenant));
const info = readCounts(plain);
if (!info.wellFormed) throw new Error('the backup file is not well formed');
if (info.tenantId !== values.tenant) throw new Error(`the backup belongs to franchise ${info.tenantId}, not ${values.tenant}`);

const pool = new Pool({ connectionString: values['database-url'], max: 1 });
const client = await pool.connect();
try {
  const t = await client.query('SELECT 1 FROM platform.tenant WHERE id = $1', [values.tenant]);
  if (t.rowCount === 0) throw new Error('the franchise has no platform.tenant row in this database; provision it first (runbook step 2)');
  const used = await client.query(`SELECT count(*)::int AS n FROM customer.customer WHERE tenant_id = $1`, [values.tenant]);
  if ((used.rows[0] as { n: number }).n > 0) throw new Error('the recovery database already holds customers of this franchise; it must be empty');
  await client.query('BEGIN');
  const written = await restoreInto(client as unknown as Parameters<typeof restoreInto>[0], plain);
  await client.query('COMMIT');
  const mismatch = Object.entries(info.counts).filter(([k, n]) => written[k] !== n);
  console.log(JSON.stringify({ restored: Object.keys(written).length, rows: Object.values(written).reduce((a, b) => a + b, 0), mismatch }, null, 2));
  if (mismatch.length) process.exitCode = 1;
} catch (e) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw e;
} finally {
  client.release();
  await pool.end();
}
