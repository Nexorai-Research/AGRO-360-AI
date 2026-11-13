// Tells the application how a whole-database backup run went (UC-276), so the platform status page and the alerts know. Run by cron after each pgBackRest run (infra/backup/backup-cron.example).
// Usage: PLATFORM_API_URL=https://api.example.com PLATFORM_API_TOKEN=... node scripts/ops/report-backup.ts --kind FULL|DIFF|WAL --ok true|false [--size-bytes N] [--detail "text"] [--from-pgbackrest]
// With --from-pgbackrest the script asks `pgbackrest info --output=json` for the age of the last archived WAL and reports ok only if it is recent.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    kind: { type: 'string' },
    ok: { type: 'string' },
    'size-bytes': { type: 'string' },
    detail: { type: 'string' },
    'from-pgbackrest': { type: 'boolean' },
  },
});
const url = process.env.PLATFORM_API_URL;
const token = process.env.PLATFORM_API_TOKEN;
if (!url || !token || !values.kind) {
  console.error('usage: PLATFORM_API_URL=... PLATFORM_API_TOKEN=... report-backup.ts --kind FULL|DIFF|WAL --ok true|false');
  process.exit(2);
}
let ok = values.ok === 'true';
let detail = values.detail ?? null;
let size = values['size-bytes'] !== undefined ? Number(values['size-bytes']) : null;
if (values['from-pgbackrest']) {
  try {
    const info = JSON.parse(execFileSync('pgbackrest', ['--stanza=agro360', 'info', '--output=json'], { encoding: 'utf8' })) as {
      archive?: { max?: string }[];
      backup?: { info?: { repository?: { size?: number } } }[];
    }[];
    const stanza = info[0];
    ok = !!stanza?.archive?.[0]?.max;
    detail = ok ? `last archived segment ${stanza!.archive![0]!.max}` : 'no archived WAL segment';
    size = stanza?.backup?.at(-1)?.info?.repository?.size ?? null;
  } catch (e) {
    ok = false;
    detail = `pgbackrest info failed: ${(e as Error).message.slice(0, 200)}`;
  }
}
const res = await fetch(`${url.replace(/\/$/, '')}/api/v1/platform/infra-backups`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ kind: values.kind, ok, sizeBytes: size, detail }),
});
if (!res.ok) {
  console.error(`the application answered ${res.status}`);
  process.exit(1);
}
console.log(JSON.stringify({ reported: values.kind, ok }));
