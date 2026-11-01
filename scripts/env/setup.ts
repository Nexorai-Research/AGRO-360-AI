// One-command environment setup: containers -> wait -> Keycloak realm/users -> dev DB + seed -> Python venv -> doctor.
// Idempotent: safe to re-run at any time (`npm run env:setup`).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const step = (title: string, cmd: string, args: string[], opts: { optional?: boolean } = {}): void => {
  console.log(`\n=== ${title}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: false });
  if (r.status !== 0) {
    if (opts.optional) {
      console.warn(`(optional step failed: ${title})`);
      return;
    }
    console.error(`\nSETUP STOPPED at: ${title} (exit ${r.status})`);
    process.exit(r.status ?? 1);
  }
};
const node = process.execPath;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

step('Start containers (PostgreSQL, Redis, S3 storage, Keycloak, Mailpit, Jaeger)', 'docker', ['compose', '-f', 'infra/docker/compose.yml', 'up', '-d']);

console.log('\n=== Wait for containers to become healthy');
const want = ['agro360-db', 'agro360-redis', 'agro360-keycloak'];
const t0 = Date.now();
for (;;) {
  const states = want.map((n) => {
    const r = spawnSync('docker', ['inspect', '-f', '{{.State.Health.Status}}', n], { encoding: 'utf8' });
    return `${n}=${(r.stdout || 'missing').trim()}`;
  });
  console.log(states.join('  '));
  if (states.every((s) => s.endsWith('=healthy'))) break;
  if (Date.now() - t0 > 5 * 60_000) {
    console.error('containers did not become healthy within 5 minutes');
    process.exit(1);
  }
  await sleep(6000);
}

step('Keycloak realm, clients, roles, dev users', node, ['scripts/env/keycloak-bootstrap.ts']);
step('Dev database: migrate + seed demo tenants', node, ['scripts/env/seed-dev.ts']);
step('Franchise directory: demo plan, system roles, users linked to Keycloak', node, ['scripts/env/seed-directory.ts']);

const venvPython = join(
  root,
  'services',
  'ai',
  '.venv',
  process.platform === 'win32' ? 'Scripts' : 'bin',
  process.platform === 'win32' ? 'python.exe' : 'python',
);
if (!existsSync(venvPython)) step('Python venv for the AI tier', 'python', ['-m', 'venv', 'services/ai/.venv'], { optional: true });
if (existsSync(venvPython))
  step('Python packages (AI tier toolchain)', venvPython, ['-m', 'pip', 'install', '--quiet', '-r', 'services/ai/requirements-dev.txt'], { optional: true });

step('Environment doctor', node, ['scripts/env/doctor.ts', '--wait']);
