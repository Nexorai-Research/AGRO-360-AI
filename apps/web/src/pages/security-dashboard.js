// The Dashboard view of the Security centre: who can sign in, what happened at sign-in this week and which incidents are still open.
import { api, qs } from '../api.js';
import { attempt, bars, card, dashboard, failed, tile, todo } from './dashboard-kit.js';
import { incidentModel, signInModel, userModel } from '../setup-models.js';

const EVENTS = 200; // the most the API gives in one answer
const SEVERITY_TONE = { Low: 'age-ok', Medium: 'age-warn', High: 'age-warn2', Critical: 'age-bad2' };

/** Every login of the franchise (the list comes in pages of 200). */
async function allUsers() {
  const items = [];
  let cursor;
  do {
    const r = await api('GET', `/users${qs({ limit: 200, cursor })}`);
    items.push(...r.items);
    cursor = r.next_cursor;
  } while (cursor && items.length < 2000);
  return items;
}

/** `toScreen` goes back to the Security centre itself, where the policy, incidents and events are. */
export async function securityDashboard(ctx, toScreen) {
  const can = (p) => ctx.perms.includes(p);
  const [events, incidents, policy, users, roles] = await Promise.all([
    api('GET', `/security/events?limit=${EVENTS}`),
    api('GET', '/security/incidents'),
    api('GET', '/settings/security'),
    attempt(can('identity.user.manage'), allUsers),
    attempt(can('identity.role.manage'), () => api('GET', '/roles')),
  ]);
  const sign = signInModel(events.items, { now: Date.now(), limit: EVENTS });
  const cases = incidentModel(incidents.items);
  const people = users?.data ? userModel(users.data) : null;
  const names = new Map((users?.data ?? []).map((u) => [u.id, u.fullName || u.username]));
  const more = sign.capped ? '+' : '';
  const weekNote = sign.capped ? `Counted from the newest ${EVENTS} events` : 'In the last 7 days';
  const toUsers = () => (location.hash = '#/users');

  const tiles = [
    users
      ? tile({
          tone: 'blue',
          icon: 'user',
          label: 'Active logins',
          value: people ? String(people.active) : '—',
          note: people ? `${people.invited} invited · ${people.deactivated} deactivated` : 'Could not load',
          open: toUsers,
        })
      : null,
    tile({ tone: 'green', icon: 'check-circle', label: 'Sign-ins', value: `${sign.signIns}${more}`, note: weekNote, open: toScreen }),
    // never "0+": the + only says the count reached the cap (AUX-117)
    tile({
      tone: sign.failed ? 'orange' : 'green',
      icon: 'alert',
      label: 'Failed sign-ins',
      value: `${sign.failed}${sign.failed ? more : ''}`,
      note: weekNote,
      open: toScreen,
    }),
    tile({
      tone: cases.open ? 'red' : 'green',
      icon: 'shield',
      label: 'Open incidents',
      value: String(cases.open),
      note: `${cases.serious} high or critical`,
      open: toScreen,
    }),
  ];

  const happened = card(
    'What happened',
    'Security events of the last 7 days',
    bars(
      sign.byType.map((r) => ({ ...r, shown: String(r.total) })),
      { empty: 'No event in the last 7 days.', open: toScreen },
    ),
    { open: toScreen },
  );
  const failedBy = card(
    'Who failed to sign in',
    'Last 7 days',
    bars(
      sign.failedBy.map((r) => ({ name: names.get(r.userId) ?? `User ${r.userId.slice(0, 8)}`, total: r.total, shown: String(r.total) })),
      { warm: true, empty: 'No failed sign-in by a known user.', open: toScreen },
    ),
  );
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'shield', tone: 'red', label: 'Incidents not resolved', count: cases.open, open: toScreen },
      { icon: 'ban', tone: 'red', label: 'Accounts locked this week', count: sign.locked, open: toScreen },
      { icon: 'alert-circle', tone: 'orange', label: 'Actions refused this week', count: sign.refused, open: toScreen },
      ...(users ? [{ icon: 'user', tone: 'blue', label: 'Invitations not accepted', count: people?.invited, open: toUsers }] : []),
    ]),
  );
  const severity = cases.open
    ? card(
        'Open incidents by severity',
        null,
        bars(
          cases.bySeverity.map((r) => ({ ...r, shown: String(r.total), tone: SEVERITY_TONE[r.name] })),
          { empty: '', open: toScreen },
        ),
      )
    : null;
  const roleCard = roles
    ? card(
        'Logins by role',
        `Two-step sign-in is required for ${policy.mfaRequiredRoles.length} role${policy.mfaRequiredRoles.length === 1 ? '' : 's'}`,
        roles.error
          ? failed(roles)
          : bars(
              roles.data.items
                .filter((r) => r.assignedUsers > 0)
                .sort((a, b) => b.assignedUsers - a.assignedUsers)
                .map((r) => ({
                  name: r.name,
                  total: r.assignedUsers,
                  shown: String(r.assignedUsers),
                  details: [
                    ['Logins', String(r.assignedUsers)],
                    ['Two-step sign-in', policy.mfaRequiredRoles.includes(r.systemKey) ? 'Required' : 'Not required'],
                  ],
                })),
              { empty: 'No role has a login.', open: () => (location.hash = '#/roles') },
            ),
      )
    : null;
  const userError = users?.error ? card('Logins', null, failed(users)) : null;

  return dashboard(tiles, [work, happened], [roleCard, failedBy, severity, userError]);
}
