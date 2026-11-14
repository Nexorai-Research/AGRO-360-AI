// WP-01: starts / removes the local DISPOSABLE PostgreSQL cluster that the test guard (scripts/ci/disposable-cluster.ts) accepts.
//   npm run db:test:up     one throw-away PostgreSQL 16 container, data on tmpfs (nothing persists), published ONLY on 127.0.0.1:55433, marker database + cluster token created
//   npm run db:test:down   removes that one container (and only it: the name AND the label must match; the development compose stack is never touched)
// It never uses the development database (port 5433) and never reads the development environment variables. Nothing here runs unless a person types the command.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIRM_ENV, CONFIRM_VALUE, DEFAULT_TEST_ADMIN_URL, MARKER_DB, TOKEN_ENV } from './disposable-cluster.ts';

export const CONTAINER = 'agro360-pgtest';
export const HOST_PORT = 55433;
export const LABEL_NAME = 'agro360.disposable';
export const IMAGE = 'postgres:16';

/** The exact arguments of `docker run`: loopback-only publish, tmpfs data directory, a label that `down` insists on. */
export function runArgs(): string[] {
  return [
    'run',
    '-d',
    '--name',
    CONTAINER,
    '--label',
    `${LABEL_NAME}=true`,
    '--tmpfs',
    '/var/lib/postgresql/data',
    '-e',
    'POSTGRES_PASSWORD=postgres',
    '-p',
    `127.0.0.1:${HOST_PORT}:5432`,
    IMAGE,
  ];
}
export const newToken = (): string => randomBytes(16).toString('hex');
/** `down` removes a container only when BOTH the name and the label say it is the disposable one. */
export const mayRemove = (name: string, label: string): boolean => name === CONTAINER && label === 'true';

const docker = (args: string[]): string => execFileSync('docker', args, { encoding: 'utf8' }).trim();

function up(): void {
  if (docker(['ps', '-a', '--filter', `name=^/${CONTAINER}$`, '-q']))
    throw new Error(`container ${CONTAINER} already exists; run "npm run db:test:down" first`);
  docker(runArgs());
  for (let i = 0; ; i++) {
    try {
      docker(['exec', CONTAINER, 'pg_isready', '-U', 'postgres']);
      break;
    } catch {
      if (i > 60) throw new Error('the disposable PostgreSQL did not become ready in 60 s');
      execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},1000)']);
    }
  }
  const token = newToken();
  docker(['exec', CONTAINER, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE ${MARKER_DB}`]);
  docker(['exec', CONTAINER, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `COMMENT ON DATABASE ${MARKER_DB} IS '${token}'`]);
  const dir = join(process.cwd(), '.tmp-smoke'); // git-ignored
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'disposable-cluster.env');
  writeFileSync(file, `PG_ADMIN_URL=${DEFAULT_TEST_ADMIN_URL}\n${CONFIRM_ENV}=${CONFIRM_VALUE}\n${TOKEN_ENV}=${token}\n`);
  console.log(`disposable cluster ${CONTAINER} ready on 127.0.0.1:${HOST_PORT} (tmpfs). Variables written to ${file}. To use them:`);
  console.log(`  bash:        export PG_ADMIN_URL=${DEFAULT_TEST_ADMIN_URL} ${CONFIRM_ENV}=${CONFIRM_VALUE} ${TOKEN_ENV}=${token}`);
  console.log(`  PowerShell:  $env:PG_ADMIN_URL='${DEFAULT_TEST_ADMIN_URL}'; $env:${CONFIRM_ENV}='${CONFIRM_VALUE}'; $env:${TOKEN_ENV}='${token}'`);
}

function down(): void {
  const found = docker(['ps', '-a', '--filter', `name=^/${CONTAINER}$`, '--format', '{{.Names}}']);
  if (!found) {
    console.log(`no container named ${CONTAINER}; nothing to remove`);
    return;
  }
  const label = docker(['inspect', '-f', `{{index .Config.Labels "${LABEL_NAME}"}}`, CONTAINER]);
  if (!mayRemove(found, label)) throw new Error(`refusing to remove "${found}": it does not carry the ${LABEL_NAME}=true label`);
  docker(['rm', '-f', CONTAINER]);
  console.log(`${CONTAINER} removed`);
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd === 'up') up();
  else if (cmd === 'down') down();
  else {
    console.error('usage: node scripts/ci/disposable-db.ts up|down');
    process.exit(2);
  }
}
