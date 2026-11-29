// M16 Integrations: what is connected to the franchise and whether it is working. Read only: nothing here changes a setting, and no key, secret or
// payment link is shown. Each tab is offered to a person who holds the right the server asks for it.
import { api } from '../api.js';
import { badge, fmtDate, h, money, section, table } from '../ui.js';
import { actionLabel } from '../admin-labels.js';
import { words } from '../area-models.js';
import { everyText, integrationModel, safeUrl } from '../integration-model.js';
import { tabbed } from './crm-admin.js';
import { attempt, bars, card, dashboard, tile, todo } from './dashboard-kit.js';

const BAD = new Set(['FAILED', 'CRITICAL', 'DISABLED', 'REVOKED', 'EXPIRED', 'BREACHED', 'DOWN']);
const GOOD = new Set(['ACTIVE', 'OK', 'SUCCEEDED', 'DELIVERED', 'CAPTURED', 'PASSED', 'MET', 'HEALTHY', 'DONE', 'COMPLETED']);
const state = (v) => (v ? badge(words(v), BAD.has(v) ? 'bad' : GOOD.has(v) ? 'ok' : 'warn') : '-');
const when = (v) => (v ? fmtDate(v) : '-');
const list = (title, columns, rows, empty) => section(title, table(columns, rows, empty, { tools: false }));
const items = async (path) => (await api('GET', `/integration/${path}`)).items ?? [];

async function integrationDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const ask = (permission, path) => attempt(can(permission), () => api('GET', `/integration/${path}`));
  const [health, alerts, jobs, connections, webhooks, devices, keys, backups] = await Promise.all([
    ask('integration.health.view', 'health'),
    ask('integration.health.view', 'alerts'),
    ask('integration.job.view', 'jobs'),
    ask('integration.connector.manage', 'connections'),
    ask('integration.webhook.manage', 'webhooks'),
    ask('integration.device.use', 'devices'),
    ask('integration.apikey.manage', 'api-keys'),
    ask('integration.backup.manage', 'backups'),
  ]);
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const m = integrationModel(
    {
      health: health?.data,
      alerts: alerts?.data?.items,
      jobs: jobs?.data?.items,
      connections: connections?.data?.items,
      webhooks: webhooks?.data?.items,
      devices: devices?.data?.items,
      keys: keys?.data?.items,
      backups: backups?.data,
    },
    { today },
  );
  const to = (key) => () => show(key);
  const n = (v) => (v === null ? '—' : String(v));

  const tiles = [
    health
      ? tile({
          tone: m.alerts ? 'orange' : 'green',
          icon: 'alert',
          label: 'Open alerts',
          value: n(m.alerts),
          note: `${m.critical} critical`,
          open: to('health'),
        })
      : null,
    jobs
      ? tile({
          tone: m.jobsFailed ? 'red' : 'green',
          icon: 'check-circle',
          label: 'Background jobs',
          value: n(m.jobs),
          note: `${m.jobsFailed} failed last time`,
          open: to('jobs'),
        })
      : null,
    connections
      ? tile({
          tone: 'blue',
          icon: 'shield',
          label: 'Active connections',
          value: n(m.connections),
          note: `${m.connectionsFailing} with failures`,
          open: to('connectors'),
        })
      : null,
    devices
      ? tile({ tone: 'blue', icon: 'user', label: 'Active devices', value: n(m.devices), note: `${m.calibrationDue} calibration overdue`, open: to('devices') })
      : null,
  ];
  const work = card(
    'Needs attention',
    null,
    todo([
      ...(health ? [{ icon: 'alert', tone: 'red', label: 'Critical alerts', count: health.data ? m.critical : undefined, open: to('health') }] : []),
      ...(jobs
        ? [{ icon: 'alert-circle', tone: 'orange', label: 'Jobs that failed last time', count: jobs.data ? m.jobsFailed : undefined, open: to('jobs') }]
        : []),
      ...(jobs ? [{ icon: 'alert-circle', tone: 'blue', label: 'Jobs that never ran', count: jobs.data ? m.jobsNeverRun : undefined, open: to('jobs') }] : []),
      ...(webhooks
        ? [{ icon: 'ban', tone: 'orange', label: 'Webhooks failing or disabled', count: webhooks.data ? m.webhooksFailing : undefined, open: to('webhooks') }]
        : []),
      ...(devices
        ? [{ icon: 'alert', tone: 'orange', label: 'Trade scales past calibration', count: devices.data ? m.calibrationDue : undefined, open: to('devices') }]
        : []),
      // an overdue recovery exercise is a to-do of its own, not grey text under a card (AUX-127)
      ...(health?.data && m.recoveryOverdue ? [{ icon: 'alert', tone: 'orange', label: 'Recovery exercise overdue', count: 1, open: to('backups') }] : []),
      ...(backups
        ? [{ icon: 'ban', tone: 'red', label: 'Backup storage not set up', count: backups.data ? Number(!m.backupConfigured) : undefined, open: to('backups') }]
        : []),
    ]),
  );
  const services = health?.data
    ? card(
        'Service health',
        `Overall: ${m.overall}${m.recoveryOverdue ? ' · recovery exercise overdue' : ''}`,
        table(
          [
            { title: 'Service', render: (s) => s.name },
            { title: 'State', render: (s) => s.state },
            { title: 'Available', render: (s) => (s.availability === null ? '-' : `${s.availability}%`) },
          ],
          m.services,
          'No service is measured.',
          { tools: false },
        ),
      )
    : null;
  const kinds = devices?.data
    ? card(
        'Devices by type',
        null,
        bars(
          m.byDeviceKind.map((r) => ({ ...r, shown: String(r.total) })),
          { empty: 'No device is registered.', open: to('devices') },
        ),
      )
    : null;
  return dashboard(tiles, [work, kinds], [services]);
}

const healthTab = async () => {
  const [alerts, findings] = await Promise.all([items('alerts'), items('integrity/findings')]);
  return h(
    'div',
    {},
    list(
      'Alerts',
      [
        { title: 'Alert', render: (a) => h('div', {}, h('strong', {}, a.subject), h('div', { class: 'muted small' }, a.message)) },
        { title: 'Severity', render: (a) => state(a.severity) },
        { title: 'Status', render: (a) => state(a.status) },
        { title: 'Times', render: (a) => String(a.occurrences) },
        { title: 'Last seen', render: (a) => when(a.lastSeen) },
      ],
      alerts,
      'No alert.',
    ),
    list(
      'Data integrity findings',
      [
        { title: 'Check', render: (f) => actionLabel(f.checkKey) },
        { title: 'About', render: (f) => f.subject },
        { title: 'Severity', render: (f) => state(f.severity) },
        { title: 'Status', render: (f) => state(f.status) },
        { title: 'Last seen', render: (f) => when(f.lastSeen) },
      ],
      findings,
      'No finding.',
    ),
  );
};

const jobsTab = async () => {
  const [jobs, runs] = await Promise.all([items('jobs'), items('job-runs')]);
  return h(
    'div',
    {},
    list(
      'Background jobs',
      [
        { title: 'Job', render: (j) => h('div', { title: j.key }, h('strong', {}, j.title)) }, // the job's code stays in the hover text (AUX-126)
        { title: 'Switched on', render: (j) => (j.enabled ? 'Yes' : 'No') },
        { title: 'Runs', render: (j) => everyText(j.intervalMinutes) },
        { title: 'Last run', render: (j) => when(j.lastRun?.startedAt) },
        { title: 'Result', render: (j) => state(j.lastRun?.status) },
      ],
      jobs,
      'No job.',
    ),
    list(
      'Recent runs',
      [
        { title: 'Job', render: (r) => actionLabel(r.jobKey) },
        { title: 'Started', render: (r) => when(r.startedAt) },
        { title: 'Result', render: (r) => state(r.status) },
        { title: 'Problem', render: (r) => r.error ?? r.skipReason ?? '-' },
      ],
      runs.slice(0, 50),
      'No run recorded yet.',
    ),
  );
};

const connectorsTab = async () => {
  const [connections, available] = await Promise.all([items('connections'), items('connectors')]);
  return h(
    'div',
    {},
    list(
      'Connections',
      [
        { title: 'Name', render: (c) => c.name },
        { title: 'Type', render: (c) => actionLabel(c.connectorKey) },
        { title: 'Environment', render: (c) => words(c.environment) },
        { title: 'Status', render: (c) => state(c.status) },
        { title: 'Last success', render: (c) => when(c.lastSuccessAt) },
        { title: 'Failures in a row', render: (c) => String(c.failureStreak ?? 0) },
      ],
      connections,
      'Nothing is connected.',
    ),
    list(
      'Available connectors',
      [
        { title: 'Connector', render: (c) => c.title },
        { title: 'Category', render: (c) => words(c.category) },
        { title: 'Certified', render: (c) => (c.certified ? 'Yes' : 'No') },
        { title: 'Data kept in', render: (c) => c.dataResidency ?? '-' },
      ],
      available,
      'No connector.',
    ),
  );
};

const paymentsTab = async () =>
  list(
    'Online payments',
    [
      { title: 'Reference', render: (p) => p.reference },
      { title: 'Amount', render: (p) => money(p.amount) },
      { title: 'Received', render: (p) => money(p.capturedAmount) },
      { title: 'Method', render: (p) => words(p.method) },
      { title: 'Status', render: (p) => state(p.status) },
      { title: 'Created', render: (p) => when(p.createdAt) },
    ],
    await items('payments'),
    'No online payment yet.',
  );

const devicesTab = async () =>
  list(
    'Devices',
    [
      { title: 'Name', render: (d) => d.name },
      { title: 'Type', render: (d) => words(d.kind) },
      { title: 'Model', render: (d) => d.model ?? '-' },
      { title: 'Counter', render: (d) => d.counter ?? '-' },
      { title: 'Status', render: (d) => state(d.status) },
      { title: 'Last heard', render: (d) => when(d.lastHeartbeatAt) },
      { title: 'Calibration due', render: (d) => d.calibrationDue ?? '-' },
    ],
    await items('devices'),
    'No device is registered.',
  );

const webhooksTab = async () => {
  const [hooks, deliveries] = await Promise.all([items('webhooks'), items('webhook-deliveries')]);
  return h(
    'div',
    {},
    list(
      'Webhooks',
      [
        { title: 'Name', render: (w) => w.name },
        { title: 'Sends to', render: (w) => safeUrl(w.url) },
        { title: 'Events', render: (w) => (w.eventTypes ?? []).map(actionLabel).join(', ') },
        { title: 'Status', render: (w) => state(w.status) },
        { title: 'Failures in a row', render: (w) => String(w.failureStreak ?? 0) },
      ],
      hooks,
      'No webhook is set up.',
    ),
    list(
      'Recent deliveries',
      [
        { title: 'Event', render: (d) => actionLabel(d.eventType) },
        { title: 'Status', render: (d) => state(d.status) },
        { title: 'Attempts', render: (d) => String(d.attempts) },
        { title: 'Last attempt', render: (d) => when(d.lastAttemptAt) },
        { title: 'Problem', render: (d) => d.lastError ?? '-' },
      ],
      deliveries.slice(0, 50),
      'Nothing was sent yet.',
    ),
  );
};

const keysTab = async () =>
  list(
    'API keys',
    [
      { title: 'Name', render: (k) => k.name },
      { title: 'Starts with', render: (k) => k.prefix },
      { title: 'May do', render: (k) => (k.scopes ?? []).map(actionLabel).join(', ') },
      { title: 'Status', render: (k) => state(k.status) },
      { title: 'Last used', render: (k) => when(k.lastUsedAt) },
      { title: 'Expires', render: (k) => when(k.expiresAt) },
    ],
    await items('api-keys'),
    'No API key has been made.',
  );

const backupsTab = async () => {
  const backups = await api('GET', '/integration/backups');
  return h(
    'div',
    {},
    backups.configured ? null : h('p', { class: 'muted' }, 'Backup storage is not set up, so no backup can be taken yet.'),
    list(
      'Backups',
      [
        { title: 'Started', render: (b) => when(b.startedAt) },
        { title: 'Type', render: (b) => words(b.kind) },
        { title: 'Status', render: (b) => state(b.status) },
        { title: 'Records', render: (b) => String(b.rowCount ?? '-') },
        { title: 'Encrypted', render: (b) => (b.encrypted ? 'Yes' : 'No') },
        { title: 'Problem', render: (b) => b.error ?? '-' },
      ],
      backups.items ?? [],
      'No backup yet.',
    ),
  );
};

const retentionTab = async () =>
  list(
    'How long records are kept',
    [
      { title: 'Records', render: (r) => r.title },
      { title: 'Kept for', render: (r) => `${r.retainDays} days` },
      { title: 'Shortest allowed', render: (r) => `${r.floorDays} days` },
      { title: 'Legal hold', render: (r) => (r.legalHold ? 'Yes' : 'No') },
    ],
    await items('retention'),
    'No rule.',
  );

export async function integrationPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return tabbed(
    ctx,
    'integrations',
    'Integrations',
    'What is connected to your franchise and whether it is working. This screen only shows; it changes nothing.',
    [
      ['dashboard', 'Dashboard', true, (show) => integrationDashboard(ctx, show)],
      ['health', 'Health & alerts', can('integration.health.view'), healthTab],
      ['jobs', 'Jobs', can('integration.job.view'), jobsTab],
      ['connectors', 'Connections', can('integration.connector.manage'), connectorsTab],
      ['payments', 'Online payments', can('integration.payment.use'), paymentsTab],
      ['devices', 'Devices', can('integration.device.use'), devicesTab],
      ['webhooks', 'Webhooks', can('integration.webhook.manage'), webhooksTab],
      ['keys', 'API keys', can('integration.apikey.manage'), keysTab],
      ['backups', 'Backups', can('integration.backup.manage'), backupsTab],
      ['retention', 'Data retention', can('integration.retention.manage'), retentionTab],
    ],
  );
}
