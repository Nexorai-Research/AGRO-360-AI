// What the administration, setup and platform dashboards show, worked out from the API answers. Pure; the screens only paint what these say.
import { countBy, licenceModel, words } from './area-models.js';

const DAY = 86_400_000;
const AREAS = { ai: 'AI', crm: 'CRM', hr: 'HR', org: 'Organisation', pos: 'Billing counter', comms: 'Messages' };
const areaName = (a) => AREAS[a] ?? words(a);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Midnight (local) at the start of the `days` calendar days that end today: the audit figures and the per-day bars cover the same time. */
export function windowStart(now, days = 7) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (days - 1));
  return d.getTime();
}
const since = (iso, now, days) => Date.parse(iso) >= now - days * DAY;
const monthOf = (iso) => String(iso ?? '').slice(0, 7);

/** The last `months` months up to `now`, oldest first, with how many of the dates fall in each. */
function byMonth(dates, now, months = 6) {
  const d = new Date(now);
  const keys = [];
  for (let i = months - 1; i >= 0; i--) keys.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return keys.map((k) => ({ month: `${MONTHS[Number(k.slice(5)) - 1]} ${k.slice(0, 4)}`, total: dates.filter((x) => monthOf(x) === k).length }));
}

/** The franchise's logins and what is wrong with them. A deactivated login needs no fixing, so it is left out of the gaps. */
export function userAdminModel(users, roles, branches, { now, top = 8 }) {
  const list = users ?? [];
  const live = list.filter((u) => u.status !== 'DEACTIVATED');
  const roleName = new Map((roles ?? []).map((r) => [r.id, r.name]));
  const branchName = new Map((branches ?? []).map((b) => [b.id, b.name]));
  const is = (s) => list.filter((u) => u.status === s).length;
  const flat = (ids, names) =>
    countBy(
      live.flatMap((u) => ids(u).filter((id) => names.has(id))),
      (id) => names.get(id),
      top,
    );
  return {
    total: list.length,
    active: is('ACTIVE'),
    invited: is('PENDING_INVITE'),
    deactivated: is('DEACTIVATED'),
    allBranches: live.filter((u) => u.allBranches).length,
    noRole: live.filter((u) => !(u.roleIds ?? []).length).length,
    noBranch: live.filter((u) => !u.allBranches && !(u.branchIds ?? []).length).length,
    noEmail: live.filter((u) => !u.email).length,
    recent: list.filter((u) => since(u.createdAt, now, 30)).length,
    byRole: flat((u) => u.roleIds ?? [], roleName),
    byBranch: flat((u) => (u.allBranches ? [] : (u.branchIds ?? [])), branchName),
  };
}

/** Roles, who holds them and which parts of the application they open. */
export function roleModel(roles, permissions, { top = 8 } = {}) {
  const list = roles ?? [];
  const used = (permissions ?? []).filter((p) => p.enabled !== false);
  const ranked = (value) =>
    list
      .map((r) => ({ name: r.name, total: value(r) }))
      .filter((r) => r.total > 0)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .slice(0, top);
  return {
    total: list.length,
    custom: list.filter((r) => !r.isSystem).length,
    unused: list.filter((r) => !r.assignedUsers).length,
    withLimits: list.filter((r) => Object.keys(r.limits ?? {}).length).length,
    permissions: used.length,
    permissionsOff: (permissions ?? []).length - used.length,
    byUsers: ranked((r) => r.assignedUsers ?? 0),
    byPermissions: ranked((r) => (r.permissions ?? []).length),
    byModule: countBy(used, (p) => areaName(p.module), top),
  };
}

/** Audit events of the last `days` days. `areaPart` picks the part of "identity.user.create" that names the area. */
export function auditModel(events, { now, days = 7, areaPart = 0, top = 8 }) {
  const start = windowStart(now, days);
  const list = (events ?? []).filter((e) => Date.parse(e.at) >= start);
  const bad = list.filter((e) => e.outcome !== 'SUCCESS');
  const actor = (e) => e.actorName || (e.actorId ? `User ${e.actorId.slice(0, 8)}` : 'System');
  const dayKey = (t) => new Date(t).toDateString();
  const counts = new Map();
  for (const e of list) counts.set(dayKey(e.at), (counts.get(dayKey(e.at)) ?? 0) + 1);
  const byDay = [];
  for (let i = days - 1; i >= 0; i--) byDay.push({ at: now - i * DAY, total: counts.get(dayKey(now - i * DAY)) ?? 0 });
  return {
    total: list.length,
    failed: bad.length,
    people: new Set(list.filter((e) => e.actorId).map((e) => e.actorId)).size,
    signIns: list.filter((e) => e.action === 'identity.session.sign_in').length,
    byArea: countBy(list, (e) => areaName(String(e.action).split('.')[areaPart] ?? e.action), top),
    byActor: countBy(list, actor, top),
    failedActions: countBy(bad, (e) => e.action, top),
    byDay,
  };
}

/** Product imports. `statusOf` is the status the Import history screen shows: Checked, Applied or Failed. */
export function importModel(jobs, { now, statusOf, top = 8 }) {
  const list = jobs ?? [];
  const is = (s) => list.filter((j) => statusOf(j) === s).length;
  const sum = (key) => list.reduce((n, j) => n + Number(j.result?.[key] ?? 0), 0);
  return {
    total: list.length,
    applied: is('Applied'),
    checked: is('Checked'),
    failed: is('Failed'),
    withErrors: list.filter((j) => Number(j.errorRows) > 0).length,
    created: sum('created'),
    updated: sum('updated'),
    rowsFailed: sum('failed'),
    byStatus: countBy(list, statusOf),
    byMonth: byMonth(
      list.map((j) => j.createdAt),
      now,
    ),
    worst: list
      .filter((j) => Number(j.errorRows) > 0)
      .sort((a, b) => Number(b.errorRows) - Number(a.errorRows))
      .slice(0, top)
      .map((j) => ({ filename: j.filename, createdAt: j.createdAt, total: Number(j.errorRows), rows: Number(j.totalRows) })),
  };
}

/** The housekeeping behind Customer tools. A merge can be undone for 7 days. */
export function customerToolsModel({ duplicates, merges, segments, groups, jobs }, { now, top = 8 }) {
  const live = (groups ?? []).filter((g) => g.status === 'ACTIVE');
  return {
    duplicates: (duplicates ?? []).length,
    undoable: (merges ?? []).filter((m) => m.status === 'MERGED' && since(m.mergedAt, now, 7)).length,
    segments: (segments ?? []).filter((s) => s.status === 'ACTIVE').length,
    groups: live.length,
    members: live.reduce((n, g) => n + Number(g.memberCount ?? 0), 0),
    emptyGroups: live.filter((g) => !Number(g.memberCount)).length,
    imports: (jobs ?? []).length,
    notApplied: (jobs ?? []).filter((j) => j.status !== 'COMMITTED').length,
    bySize: live
      .map((g) => ({ name: g.name, total: Number(g.memberCount ?? 0) }))
      .filter((g) => g.total > 0)
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .slice(0, top),
    byKind: countBy(live, (g) => words(g.kind), top),
  };
}

const COMPANY_FIELDS = [
  ['gstin', 'GSTIN'],
  ['pan', 'PAN'],
  ['stateCode', 'State code'],
  ['address', 'Address'],
  ['contactPhone', 'Contact phone'],
  ['contactEmail', 'Contact email'],
];

/** How complete the organisation setup is. A part that was not read is `null`, not zero. */
export function settingsModel({ branches, warehouses, licences, years, modes, company }, { top = 8 } = {}) {
  const open = (branches ?? []).filter((b) => b.status === 'ACTIVE');
  const stores = (warehouses ?? []).filter((w) => w.status === 'ACTIVE');
  const names = new Map(open.map((b) => [b.id, b.name]));
  return {
    branches: branches ? open.length : null,
    warehouses: warehouses ? stores.length : null,
    branchesWithoutWarehouse: branches && warehouses ? open.filter((b) => !stores.some((w) => w.branchId === b.id)).length : null,
    licences: licences ? licenceModel(licences, { top }) : null,
    openYear: years ? (years.find((y) => y.status === 'OPEN')?.label ?? '') : null,
    modes: modes ? modes.filter((m) => m.enabled).length : null,
    companyMissing: company ? COMPANY_FIELDS.filter(([k]) => !company[k]).map(([, label]) => label) : null,
    byKind: countBy(stores, (w) => words(w.kind), top),
    byBranch: countBy(
      stores.filter((w) => names.has(w.branchId)),
      (w) => names.get(w.branchId),
      top,
    ),
  };
}

/** What this franchise has changed on its forms and menu. */
export function configModel(screens, menu) {
  const rows = (screens ?? []).map((s) => {
    const fields = s.fields ?? [];
    return {
      screen: s.screen,
      fields: fields.length,
      hidden: fields.filter((f) => !f.visible).length,
      madeRequired: fields.filter((f) => f.required && !f.locked).length,
      renamed: fields.filter((f) => Object.keys(f.labels ?? {}).length).length,
    };
  });
  const sum = (key) => rows.reduce((n, r) => n + r[key], 0);
  return {
    screens: rows,
    fields: sum('fields'),
    hidden: sum('hidden'),
    madeRequired: sum('madeRequired'),
    renamed: sum('renamed'),
    menu: (menu ?? []).length,
    menuRenamed: (menu ?? []).filter((m) => Object.keys(m.labels ?? {}).length).length,
  };
}

/** The signed-in person's own sessions and devices. */
export function accountModel({ sessions, devices }, { now, top = 8 }) {
  const open = sessions ?? [];
  const registered = (devices ?? []).filter((d) => d.status === 'REGISTERED');
  return {
    sessions: open.length,
    today: open.filter((s) => since(s.lastAccessAt, now, 1)).length,
    old: open.filter((s) => !since(s.lastAccessAt, now, 7)).length,
    registered: registered.length,
    revoked: (devices ?? []).length - registered.length,
    neverSeen: registered.filter((d) => !d.lastSeenAt).length,
    byBrowser: countBy(open, (s) => s.browser || 'Unknown', top),
    byPlace: countBy(open, (s) => s.location || 'Unknown', top),
  };
}

/** The platform's franchises. */
export function franchiseModel(franchises, { now, top = 8 }) {
  const list = franchises ?? [];
  const is = (s) => list.filter((f) => f.status === s).length;
  return {
    total: list.length,
    active: is('ACTIVE'),
    draft: is('DRAFT'),
    suspended: is('SUSPENDED'),
    terminated: is('TERMINATED'),
    recent: list.filter((f) => since(f.createdAt, now, 30)).length,
    temporary: list.filter((f) => f.adminLogin?.passwordStatus === 'TEMPORARY').length,
    ownerOff: list.filter((f) => f.adminLogin?.state === 'DEACTIVATED_BY_OWNER').length,
    noLogin: list.filter((f) => !f.adminLogin).length,
    byStatus: countBy(list, (f) => words(f.status), top),
    byState: countBy(list, (f) => f.stateCode || 'Unknown', top),
    byCity: countBy(list, (f) => f.city || 'Not set', top),
    byMonth: byMonth(
      list.map((f) => f.createdAt),
      now,
    ),
  };
}

/** What each franchise may use. rows: { id, name, restricted, allowed: code[], catalogue: { code, module }[] }. */
export function accessModel(rows, { top = 8 } = {}) {
  const list = rows ?? [];
  const limited = list.filter((r) => r.restricted);
  const modules = list.flatMap((r) => {
    const allowed = new Set(r.allowed);
    return [...new Set((r.catalogue ?? []).filter((p) => allowed.has(p.code)).map((p) => p.module))];
  });
  return {
    total: list.length,
    restricted: limited.length,
    unrestricted: list.length - limited.length,
    empty: limited.filter((r) => !r.allowed.length).length,
    fewest: limited
      .map((r) => ({ id: r.id, name: r.name, total: r.allowed.length, of: (r.catalogue ?? []).length }))
      .sort((a, b) => a.total - b.total || a.name.localeCompare(b.name))
      .slice(0, top),
    byModule: countBy(modules, areaName, top),
  };
}
