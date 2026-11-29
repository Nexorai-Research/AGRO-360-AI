// What the Integrations dashboard shows, worked out from the API answers, and what may be shown of an address. Pure.
import { countBy, words } from './area-models.js';

const list = (x) => x ?? [];

/** A web address without its query and sign-in parts, where a token or password can sit. */
export function safeUrl(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(address not readable)';
  }
}

/** A part the person may not read stays `null`, so the screen shows a dash and not a zero. */
export function integrationModel({ health, alerts, jobs, connections, webhooks, devices, keys, backups }, { today }) {
  const openAlerts = list(alerts).filter((a) => a.status !== 'RESOLVED' && a.status !== 'ACKNOWLEDGED');
  const enabled = list(jobs).filter((j) => j.enabled);
  return {
    overall: health ? words(health.overall) : null,
    services: health ? list(health.services).map((s) => ({ name: words(s.service), state: words(s.state), availability: s.availability })) : null,
    recoveryOverdue: health ? Boolean(health.disasterRecovery?.overdue) : null,
    alerts: alerts ? openAlerts.length : null,
    critical: openAlerts.filter((a) => a.severity === 'CRITICAL').length,
    jobs: jobs ? enabled.length : null,
    jobsFailed: enabled.filter((j) => j.lastRun?.status === 'FAILED').length,
    jobsNeverRun: enabled.filter((j) => !j.lastRun).length,
    connections: connections ? list(connections).filter((c) => c.status === 'ACTIVE').length : null,
    connectionsFailing: list(connections).filter((c) => Number(c.failureStreak) > 0).length,
    webhooks: webhooks ? list(webhooks).filter((w) => w.status === 'ACTIVE').length : null,
    webhooksFailing: list(webhooks).filter((w) => Number(w.failureStreak) > 0 || w.status === 'DISABLED').length,
    devices: devices ? list(devices).filter((d) => d.status === 'ACTIVE').length : null,
    calibrationDue: list(devices).filter((d) => d.legalForTrade && d.calibrationDue && d.calibrationDue < today).length,
    keys: keys ? list(keys).filter((k) => k.status === 'ACTIVE').length : null,
    keysUnused: list(keys).filter((k) => k.status === 'ACTIVE' && !k.lastUsedAt).length,
    backups: backups ? list(backups.items).length : null,
    backupConfigured: backups ? Boolean(backups.configured) : null,
    byDeviceKind: countBy(list(devices), (d) => words(d.kind)),
  };
}

/** How often a job runs, in words: 1440 minutes is "Daily", 60 is "Hourly" (AUX-126). */
export function everyText(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return '-';
  if (m % 1440 === 0) return m === 1440 ? 'Daily' : `Every ${m / 1440} days`;
  if (m % 60 === 0) return m === 60 ? 'Hourly' : `Every ${m / 60} hours`;
  return `Every ${m} min`;
}
