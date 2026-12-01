// The Dashboard view of the administration screens: Users, Roles & permissions, Audit trail and Import history.
import { api, qs } from '../api.js';
import { fmtDate } from '../ui.js';
import { barChart } from './report-kit.js';
import { attempt, bars, card, dashboard, failed, tile, todo } from './dashboard-kit.js';
import { auditModel, importModel, roleModel, userAdminModel, windowStart } from '../admin-models.js';

/** Every item of a list that comes in pages. `capped` = there were more pages than were read. */
async function allPages(path, params, pages) {
  const items = [];
  let cursor;
  for (let i = 0; i < pages; i++) {
    const r = await api('GET', `${path}${qs({ ...params, limit: 200, cursor })}`);
    items.push(...r.items);
    cursor = r.next_cursor;
    if (!cursor) break;
  }
  return { items, capped: Boolean(cursor) };
}
const ranked = (rows, extra = {}) => rows.map((r) => ({ ...r, shown: String(r.total), ...extra }));

export async function usersDashboard(ctx, toScreen) {
  const [users, roles, branches] = await Promise.all([allPages('/users', {}, 10), api('GET', '/roles'), attempt(true, () => api('GET', '/branches'))]);
  const m = userAdminModel(users.items, roles.items, branches.data?.items, { now: Date.now() });

  const tiles = [
    tile({ tone: 'blue', icon: 'user', label: 'Active users', value: String(m.active), note: `${m.total} logins in all`, open: toScreen }),
    tile({ tone: m.invited ? 'orange' : 'green', icon: 'alert', label: 'Invite pending', value: String(m.invited), note: 'Not signed in yet', open: toScreen }),
    tile({ tone: 'red', icon: 'ban', label: 'Deactivated', value: String(m.deactivated), note: 'Cannot sign in', open: toScreen }),
    tile({
      tone: 'green',
      icon: 'check-circle',
      label: 'Added in 30 days',
      value: String(m.recent),
      note: `${m.allBranches} can use every branch`,
      open: toScreen,
    }),
  ];
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'user', tone: 'orange', label: 'Invitations not accepted', count: m.invited, open: toScreen },
      { icon: 'ban', tone: 'red', label: 'Users with no role', count: m.noRole, open: toScreen },
      { icon: 'alert-circle', tone: 'orange', label: 'Users with no branch', count: m.noBranch, open: toScreen },
      { icon: 'alert', tone: 'blue', label: 'Users with no email', count: m.noEmail, open: toScreen },
    ]),
  );
  const byRole = card('Users by role', 'Active and invited', bars(ranked(m.byRole), { empty: 'No user has a role.', open: toScreen }));
  const byBranch = card(
    'Users by branch',
    'Users limited to chosen branches',
    branches.error ? failed(branches) : bars(ranked(m.byBranch), { empty: 'No user is limited to a branch.', open: toScreen }),
  );
  return dashboard(tiles, [work], [byRole, byBranch]);
}

export async function rolesDashboard(ctx, toScreen) {
  const [roles, permissions] = await Promise.all([api('GET', '/roles'), api('GET', '/permissions')]);
  const m = roleModel(roles.items, permissions.items);

  const tiles = [
    tile({ tone: 'blue', icon: 'shield', label: 'Roles', value: String(m.total), note: `${m.custom} made by you`, open: toScreen }),
    tile({
      tone: m.unused ? 'orange' : 'green',
      icon: 'user',
      label: 'Roles with no user',
      value: String(m.unused),
      note: 'Nobody holds them',
      open: toScreen,
    }),
    tile({
      tone: 'green',
      icon: 'check-circle',
      label: 'Permissions',
      value: String(m.permissions),
      note: m.permissionsOff ? `Open to your franchise; ${m.permissionsOff} switched off by your plan` : 'Open to your franchise',
      open: toScreen,
    }), // says why it can differ from the Roles tab (AUX-113)
    tile({ tone: 'blue', icon: 'alert-circle', label: 'Roles with limits', value: String(m.withLimits), note: 'Approval limits set', open: toScreen }),
  ];
  return dashboard(
    tiles,
    [
      card('Users by role', null, bars(ranked(m.byUsers), { empty: 'No role has a user.', open: toScreen })),
      card('Permissions by area', null, bars(ranked(m.byModule), { empty: 'No permission is available.', open: toScreen })),
    ],
    [card('Permissions per role', 'Widest access first', bars(ranked(m.byPermissions), { empty: 'No role has a permission.', open: toScreen }))],
  );
}

const AUDIT_DAYS = 7;

/** The audit figures, drawn the same way for a franchise and for the platform. */
export function auditView(model, capped, toScreen) {
  const more = capped ? '+' : '';
  const note = capped ? 'Counted from the newest events' : 'In the last 7 days';
  const tiles = [
    tile({ tone: 'blue', icon: 'alert-circle', label: 'Events', value: `${model.total}${more}`, note, open: toScreen }),
    tile({ tone: model.failed ? 'orange' : 'green', icon: 'alert', label: 'Failed or refused', value: `${model.failed}${more}`, note, open: toScreen }),
    tile({ tone: 'green', icon: 'user', label: 'People active', value: String(model.people), note, open: toScreen }),
    tile({
      tone: 'blue',
      icon: 'check-circle',
      label: 'Busiest day',
      value: String(Math.max(...model.byDay.map((d) => d.total))),
      note: 'Events in one day',
      open: toScreen,
    }),
  ];
  const days = model.byDay.map((d) => ({ name: new Date(d.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), total: d.total }));
  return dashboard(
    tiles,
    [
      // days run left to right, so it is a column chart (AUX-120)
      card(
        'Events per day',
        'Last 7 days',
        barChart(
          days.map((d) => ({ label: d.name, value: d.total })),
          { format: (v) => String(Math.round(Number(v))), title: 'Events per day' },
        ),
      ),
      card('Failed or refused actions', null, bars(ranked(model.failedActions), { warm: true, empty: 'Nothing failed.', open: toScreen })),
    ],
    [
      card('Activity by area', null, bars(ranked(model.byArea), { empty: 'No event in the last 7 days.', open: toScreen })),
      card('Most active', null, bars(ranked(model.byActor), { empty: 'No event in the last 7 days.', open: toScreen })),
    ],
  );
}

export async function auditDashboard(ctx, toScreen) {
  const now = Date.now();
  const events = await allPages('/audit', { from: new Date(windowStart(now, AUDIT_DAYS)).toISOString() }, 10);
  return auditView(auditModel(events.items, { now }), events.capped, toScreen);
}

export async function importDashboard(ctx, toScreen, statusOf) {
  const jobs = await allPages('/products/import-jobs', {}, 25);
  const m = importModel(jobs.items, { now: Date.now(), statusOf });
  const toProducts = () => {
    sessionStorage.setItem('agro360.productTab', 'io');
    location.hash = '#/products';
  };

  const tiles = [
    tile({ tone: 'blue', icon: 'alert-circle', label: 'Imports', value: String(m.total), note: `${m.applied} applied`, open: toScreen }),
    tile({ tone: 'green', icon: 'check-circle', label: 'Products created', value: String(m.created), note: `${m.updated} updated`, open: toScreen }),
    tile({
      tone: m.rowsFailed ? 'orange' : 'green',
      icon: m.rowsFailed ? 'alert' : 'check-circle', // a green warning sign read as a problem when nothing failed (AUX-152)
      label: 'Rows that failed',
      value: String(m.rowsFailed),
      note: 'In applied imports',
      open: toScreen,
    }),
    tile({ tone: m.failed ? 'red' : 'green', icon: 'ban', label: 'Failed imports', value: String(m.failed), note: 'No row went in', open: toScreen }),
  ];
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'alert-circle', tone: 'orange', label: 'Checked but not applied', count: m.checked, open: toProducts },
      { icon: 'alert', tone: 'orange', label: 'Files with row errors', count: m.withErrors, open: toScreen },
      { icon: 'ban', tone: 'red', label: 'Failed imports', count: m.failed, open: toScreen },
    ]),
  );
  return dashboard(
    tiles,
    [work, card('Imports by status', null, bars(ranked(m.byStatus), { empty: 'No imports yet.', open: toScreen }))],
    [
      card(
        'Imports by month',
        'Last 6 months',
        bars(
          m.byMonth.map((r) => ({ name: r.month, total: r.total, shown: String(r.total) })),
          { empty: 'No import in the last 6 months.', open: toScreen },
        ),
      ),
      card(
        'Files with the most errors',
        null,
        bars(
          m.worst.map((r) => ({
            name: r.filename ?? fmtDate(r.createdAt),
            total: r.total,
            shown: String(r.total),
            details: [
              ['Rows with errors', String(r.total)],
              ['Rows in file', String(r.rows)],
            ],
          })),
          { warm: true, empty: 'No file had errors.', open: toScreen },
        ),
      ),
    ],
  );
}
