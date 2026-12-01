// The Dashboard view of the platform console's Franchises, Access control and Audit trail screens.
import { api, qs } from '../api.js';
import { attempt, bars, card, dashboard, nothing, tile, todo } from './dashboard-kit.js';
import { actionLabel } from '../admin-labels.js';
import { auditView } from './admin-dashboards.js';
import { accessModel, auditModel, franchiseModel, windowStart } from '../admin-models.js';

const ACCESS_READS = 40; // one call per franchise: kept well inside the per-person request limit
const ranked = (rows) => rows.map((r) => ({ ...r, shown: String(r.total) }));

async function franchises() {
  const items = [];
  let cursor;
  do {
    const r = await api('GET', `/platform/franchises${qs({ limit: 100, cursor })}`);
    items.push(...r.items);
    cursor = r.next_cursor;
  } while (cursor && items.length < 1000);
  return items;
}

/** `stateName` turns a GST state code into the name the Franchises table shows. */
export async function franchisesDashboard(ctx, toScreen, stateName) {
  const m = franchiseModel(await franchises(), { now: Date.now() });
  const tiles = [
    tile({ tone: 'blue', icon: 'user', label: 'Franchises', value: String(m.total), note: `${m.recent} added in 30 days`, open: toScreen }),
    tile({ tone: 'green', icon: 'check-circle', label: 'Active', value: String(m.active), note: `${m.terminated} terminated`, open: toScreen }),
    tile({ tone: m.draft ? 'orange' : 'green', icon: 'alert', label: 'Setup not finished', value: String(m.draft), note: 'Still draft', open: toScreen }),
    tile({ tone: m.suspended ? 'red' : 'green', icon: 'ban', label: 'Suspended', value: String(m.suspended), note: 'Users cannot sign in', open: toScreen }),
  ];
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'alert', tone: 'orange', label: 'Setup not finished', count: m.draft, open: toScreen },
      { icon: 'alert-circle', tone: 'orange', label: 'Owners still on the issued password', count: m.temporary, open: toScreen },
      { icon: 'ban', tone: 'red', label: 'Owner switched their account off', count: m.ownerOff, open: toScreen },
      { icon: 'user', tone: 'blue', label: 'No owner login recorded', count: m.noLogin, open: toScreen },
    ]),
  );
  const added = card(
    'Franchises added',
    'Last 6 months',
    bars(
      m.byMonth.map((r) => ({ name: r.month, total: r.total, shown: String(r.total) })),
      { empty: 'No franchise added in the last 6 months.', open: toScreen },
    ),
  );
  return dashboard(
    tiles,
    [work, added],
    [
      card('By status', null, bars(ranked(m.byStatus), { empty: 'No franchise yet.', open: toScreen })),
      card(
        'By state',
        null,
        bars(ranked(m.byState.map((r) => ({ ...r, name: r.name === 'Unknown' ? 'Not set' : stateName(r.name) }))), {
          empty: 'No franchise yet.',
          open: toScreen,
        }),
      ),
      card('By location', null, bars(ranked(m.byCity), { empty: 'No franchise yet.', open: toScreen })),
    ],
  );
}

/** `choose(id)` opens one franchise on the Access control screen. */
export async function accessDashboard(ctx, toScreen, choose) {
  const all = (await franchises()).filter((f) => f.status !== 'TERMINATED');
  const asked = all.slice(0, ACCESS_READS);
  const read = await Promise.all(asked.map((f) => attempt(true, () => api('GET', `/platform/franchises/${f.id}/access`))));
  const rows = read.flatMap((r, i) =>
    r.data ? [{ id: asked[i].id, name: asked[i].displayName, restricted: r.data.restricted, allowed: r.data.allowed, catalogue: r.data.catalogue }] : [],
  );
  const m = accessModel(rows);
  const missed = asked.length - rows.length;
  const scope = all.length > asked.length ? `Newest ${rows.length} of ${all.length} franchises` : `${rows.length} franchises`;

  const tiles = [
    tile({ tone: 'blue', icon: 'user', label: 'Franchises checked', value: String(m.total), note: scope, open: toScreen }),
    tile({ tone: 'green', icon: 'check-circle', label: 'Restricted', value: String(m.restricted), note: 'Only ticked features', open: toScreen }),
    tile({
      tone: m.unrestricted ? 'orange' : 'green',
      icon: 'alert',
      label: 'Not restricted',
      value: String(m.unrestricted),
      note: 'Can use everything',
      open: toScreen,
    }),
    tile({ tone: m.empty ? 'red' : 'green', icon: 'ban', label: 'Nothing switched on', value: String(m.empty), note: 'Restricted to nothing', open: toScreen }),
  ];
  const work = card(
    'Needs attention',
    missed ? `${missed} could not be read` : null,
    todo([
      { icon: 'alert', tone: 'orange', label: 'Franchises that can use everything', count: m.unrestricted, open: toScreen },
      { icon: 'ban', tone: 'red', label: 'Franchises with nothing switched on', count: m.empty, open: toScreen },
    ]),
  );
  const fewest = card(
    'Fewest permissions',
    'Restricted franchises',
    m.fewest.length
      ? bars(
          m.fewest.map((r) => ({ name: r.name, total: Math.max(r.total, 1), shown: `${r.total} of ${r.of}`, open: () => choose(r.id) })),
          { empty: '', open: toScreen },
        )
      : nothing('No franchise is restricted.'),
  );
  const byModule = card('Franchises per area', 'How many can use each', bars(ranked(m.byModule), { empty: 'No franchise can use any area.', open: toScreen }));
  return dashboard(tiles, [work, fewest], [byModule]);
}

export async function platformAuditDashboard(ctx, toScreen) {
  const now = Date.now();
  const from = new Date(windowStart(now)).toISOString();
  const items = [];
  let cursor;
  for (let i = 0; i < 10; i++) {
    const r = await api('GET', `/platform/audit${qs({ from, limit: 200, cursor })}`);
    items.push(...r.items);
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  // "platform.franchise.suspend": the second part names the area, every platform action starts with "platform"
  const named = items.map((e) => ({
    ...e,
    actorName: e.actorId ? (e.actorId === ctx.userSub ? 'You' : `Another platform user (${e.actorId.slice(0, 8)})`) : 'System',
  }));
  const model = auditModel(named, { now, areaPart: 1 });
  const failedActions = model.failedActions.map((r) => ({ ...r, name: actionLabel(r.name) }));
  return auditView({ ...model, failedActions }, Boolean(cursor), toScreen);
}
