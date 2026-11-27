// What the Security, Villages & territories, Engagement and AI dashboards show, worked out from the API answers. Pure; the screens only paint what
// these say.
import { countBy, words } from './area-models.js';

const DAY = 86_400_000;

/**
 * Sign-in events of the last `days` days. The API gives only the newest `limit` events, so when even the oldest one it gave is inside the window
 * the counts are a floor, not the whole figure (`capped`).
 */
export function signInModel(events, { now, days = 7, limit = 200, top = 8 }) {
  const list = events ?? [];
  const since = now - days * DAY;
  const recent = list.filter((e) => Date.parse(e.at) >= since);
  const failed = recent.filter((e) => e.type === 'LOGIN_FAILED');
  const known = failed.filter((e) => e.userId);
  return {
    capped: list.length >= limit && recent.length === list.length,
    signIns: recent.filter((e) => e.type === 'LOGIN_SUCCESS').length,
    failed: failed.length,
    locked: recent.filter((e) => e.type === 'ACCOUNT_LOCKED').length,
    refused: recent.filter((e) => e.type === 'PERMISSION_DENIED').length,
    byType: countBy(recent, (e) => words(e.type)),
    failedBy: countBy(known, (e) => e.userId, top).map((r) => ({ userId: r.name, total: r.total })),
  };
}

/** The franchise's logins by state. */
export function userModel(users) {
  const list = users ?? [];
  const is = (s) => list.filter((u) => u.status === s).length;
  return { total: list.length, active: is('ACTIVE'), invited: is('PENDING_INVITE'), deactivated: is('DEACTIVATED') };
}

/** Incidents not yet resolved or closed, and how many of those are serious. */
export function incidentModel(incidents) {
  const open = (incidents ?? []).filter((i) => i.status === 'OPEN' || i.status === 'INVESTIGATING');
  return {
    open: open.length,
    serious: open.filter((i) => i.severity === 'HIGH' || i.severity === 'CRITICAL').length,
    bySeverity: countBy(open, (i) => words(i.severity)),
  };
}

/** The village master and the territories made from it. Inactive villages and territories are left out. */
export function territoryModel(villages, territories, { top = 8 } = {}) {
  const v = (villages ?? []).filter((x) => x.status === 'ACTIVE');
  const t = (territories ?? []).filter((x) => x.status === 'ACTIVE');
  const staffed = t.filter((x) => (x.assignees ?? []).length);
  return {
    villages: v.length,
    unassigned: v.filter((x) => !x.territoryId).length,
    territories: t.length,
    staffed: staffed.length,
    withoutOfficer: t.length - staffed.length,
    empty: t.filter((x) => !Number(x.villageCount)).length,
    byCustomers: t
      .map((x) => ({ name: x.name, total: Number(x.customerCount || 0), villages: Number(x.villageCount || 0) }))
      .filter((x) => x.total > 0)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .slice(0, top),
    byDistrict: countBy(v, (x) => x.district || 'Unknown', top),
  };
}

/** Where the customers are. `unlinked` are the ones whose village was not picked from the village master. */
export function customerPlaceModel(customers, { top = 8 } = {}) {
  const list = (customers ?? []).filter((c) => c.status === 'ACTIVE');
  const linked = list.filter((c) => c.villageId);
  return {
    total: list.length,
    unlinked: list.length - linked.length,
    byVillage: countBy(linked, (c) => c.village || 'Unknown', top),
  };
}

/** Consent per purpose: the channel on which the most customers agreed (a customer may agree on several, so channels are never added up). */
export function consentModel(coverage, purposes) {
  const names = new Map((purposes ?? []).map((p) => [p.code, p.name]));
  const live = (purposes ?? []).filter((p) => p.status === 'ACTIVE');
  const wanted = new Set(live.map((p) => p.code));
  const best = new Map();
  for (const r of coverage?.rows ?? []) {
    if (purposes && !wanted.has(r.purpose)) continue;
    const was = best.get(r.purpose);
    if (!was || r.granted > was.granted) best.set(r.purpose, r);
  }
  return {
    customers: Number(coverage?.activeCustomers ?? 0),
    purposes: [...best.values()].map((r) => ({
      code: r.purpose,
      name: names.get(r.purpose) ?? words(r.purpose),
      channel: words(r.channel),
      granted: r.granted,
      pct: r.coveragePct,
    })),
    noWording: live.filter((p) => p.wordingVersion === null).length,
    draftWording: live.filter((p) => String(p.wording?.en ?? '').startsWith('DRAFT')).length,
  };
}

/** Calendar events that have not ended, the nearest first. Dates are calendar days (YYYY-MM-DD). */
export function eventModel(events, today, { within = 30, top = 8 } = {}) {
  const daysTo = (d) => Math.round((Date.parse(d) - Date.parse(today)) / DAY);
  const ahead = (events ?? [])
    .filter((e) => (e.endDate ?? e.startDate) >= today)
    .map((e) => ({ title: e.title, kind: words(e.kind), startDate: e.startDate, inDays: Math.max(0, daysTo(e.startDate)) }))
    .sort((a, b) => a.inDays - b.inDays || a.title.localeCompare(b.title));
  return { soon: ahead.filter((e) => e.inDays <= within).length, next: ahead.slice(0, top) };
}

/** Messages to customers by state. */
export function messageModel(messages) {
  const list = messages ?? [];
  const is = (s) => list.filter((m) => m.status === s).length;
  return { total: list.length, queued: is('QUEUED'), failed: is('FAILED'), suppressed: is('SUPPRESSED'), byStatus: countBy(list, (m) => words(m.status)) };
}

/** AI risk findings still to be dealt with. The API already lists the most severe first. */
export function riskModel(risks, { top = 8 } = {}) {
  const open = (risks ?? []).filter((r) => r.status === 'OPEN' || r.status === 'ACKNOWLEDGED');
  return {
    open: open.length,
    urgent: open.filter((r) => r.severity === 'HIGH').length,
    unclaimed: open.filter((r) => r.status === 'OPEN').length,
    byKind: countBy(open, (r) => words(r.kind)),
    bySeverity: countBy(open, (r) => words(r.severity)),
    first: open.slice(0, top),
  };
}
