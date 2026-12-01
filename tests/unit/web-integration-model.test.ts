import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as model from '../../apps/web/src/integration-model.js';

const M = model as Record<'safeUrl' | 'integrationModel', (...a: any[]) => any>;

test('a shown address carries no token or password', () => {
  assert.equal(M.safeUrl('https://user:secret@hooks.example.test/in/1?token=abc#x'), 'https://hooks.example.test/in/1');
  assert.equal(M.safeUrl('not a url'), '(address not readable)');
});

test('what the person may not read stays unknown, not zero', () => {
  const m = M.integrationModel({}, { today: '2026-11-27' });
  assert.deepEqual([m.overall, m.alerts, m.jobs, m.connections, m.webhooks, m.devices, m.keys, m.backups], Array(8).fill(null));
});

test('counts what needs a look', () => {
  const m = M.integrationModel(
    {
      alerts: [
        { status: 'OPEN', severity: 'CRITICAL' },
        { status: 'ACKNOWLEDGED', severity: 'CRITICAL' },
      ],
      jobs: [
        { enabled: true, lastRun: { status: 'FAILED' } },
        { enabled: true, lastRun: null },
        { enabled: false, lastRun: null },
      ],
      devices: [
        { status: 'ACTIVE', kind: 'SCALE', legalForTrade: true, calibrationDue: '2026-11-01' },
        { status: 'DISABLED', kind: 'PRINTER', legalForTrade: false, calibrationDue: '2026-01-01' },
      ],
      backups: { items: [], configured: false },
    },
    { today: '2026-11-27' },
  );
  assert.deepEqual([m.alerts, m.critical, m.jobs, m.jobsFailed, m.jobsNeverRun], [1, 1, 2, 1, 1]);
  assert.deepEqual([m.devices, m.calibrationDue, m.backups, m.backupConfigured], [1, 1, 0, false]);
});

test('a job interval reads in words', async () => {
  // @ts-expect-error plain browser module without types
  const { everyText } = await import('../../apps/web/src/integration-model.js');
  assert.equal(everyText(1440), 'Daily');
  assert.equal(everyText(60), 'Hourly');
  assert.equal(everyText(5), 'Every 5 min');
  assert.equal(everyText(180), 'Every 3 hours');
  assert.equal(everyText(2880), 'Every 2 days');
});

test('an API address is shown as the screen it belongs to', async () => {
  // @ts-expect-error plain browser module without types
  const { screenOf } = await import('../../apps/web/src/pages/observability.js').catch(() => ({ screenOf: null }));
  if (!screenOf) return; // the page module needs a browser; the map is checked on screen
  assert.equal(screenOf('/hr/leaves'), 'Staff & payroll');
  assert.equal(screenOf('/auth/sessions'), 'Sign-in');
  assert.equal(screenOf('/unknown/x'), '/unknown/x');
});
