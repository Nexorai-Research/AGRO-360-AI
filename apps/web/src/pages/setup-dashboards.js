// The Dashboard view of Customer tools, Settings, Configuration and My account.
import { api } from '../api.js';
import { fmtDate } from '../ui.js';
import { words } from '../area-models.js';
import { formLabel } from '../admin-labels.js';
import { attempt, bars, card, dashboard, failed, nothing, tile, todo } from './dashboard-kit.js';
import { accountModel, configModel, customerToolsModel, settingsModel } from '../admin-models.js';

const ranked = (rows) => rows.map((r) => ({ ...r, shown: String(r.total) }));
/** A figure that was not read shows a dash, not a zero. */
const shown = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));

/** `show(key)` moves to a tab of Customer tools. */
export async function customerToolsDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const [duplicates, merges, segments, groups, jobs] = await Promise.all([
    attempt(true, () => api('GET', '/customers/duplicates')),
    attempt(can('customer.merge'), () => api('GET', '/customers/merges')),
    attempt(can('customer.segment'), () => api('GET', '/customer-segments')),
    attempt(true, () => api('GET', '/customer-groups')),
    attempt(can('customer.import'), () => api('GET', '/customers/import-jobs')),
  ]);
  const m = customerToolsModel(
    {
      duplicates: duplicates.data?.items,
      merges: merges?.data?.items,
      segments: segments?.data?.items,
      groups: groups.data?.items,
      jobs: jobs?.data?.items,
    },
    { now: Date.now() },
  );
  const to = (key) => () => show(key);
  const read = (part, value) => (part?.data ? String(value) : '—');

  const tiles = [
    tile({
      tone: m.duplicates ? 'orange' : 'green',
      icon: 'alert',
      label: 'Possible duplicates',
      value: read(duplicates, m.duplicates),
      note: 'Records to check',
      open: to('duplicates'),
    }),
    tile({ tone: 'blue', icon: 'user', label: 'Active groups', value: read(groups, m.groups), note: `${m.members} members`, open: to('groups') }),
    segments
      ? tile({ tone: 'green', icon: 'check-circle', label: 'Segments', value: read(segments, m.segments), note: 'Saved customer lists', open: to('segments') })
      : null,
    jobs
      ? tile({
          tone: 'blue',
          icon: 'alert-circle',
          label: 'Customer imports',
          value: read(jobs, m.imports),
          note: `${m.notApplied} not applied`,
          open: to('import'),
        })
      : null,
  ];
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'alert', tone: 'orange', label: 'Possible duplicates', count: duplicates.data ? m.duplicates : undefined, open: to('duplicates') },
      { icon: 'user', tone: 'orange', label: 'Groups with no member', count: groups.data ? m.emptyGroups : undefined, open: to('groups') },
      ...(merges
        ? [
            {
              icon: 'alert-circle',
              tone: 'blue',
              label: 'Merges that can still be undone',
              count: merges.data ? m.undoable : undefined,
              open: to('duplicates'),
            },
          ]
        : []),
      ...(jobs ? [{ icon: 'ban', tone: 'orange', label: 'Imports not applied', count: jobs.data ? m.notApplied : undefined, open: to('import') }] : []),
    ]),
  );
  const bySize = card(
    'Largest groups',
    'By members',
    groups.error ? failed(groups) : bars(ranked(m.bySize), { empty: 'No group has a member.', open: to('groups') }),
  );
  const byKind = card('Groups by type', null, groups.error ? failed(groups) : bars(ranked(m.byKind), { empty: 'No group yet.', open: to('groups') }));
  return dashboard(tiles, [work], [bySize, byKind]);
}

/** `show(key)` moves to a tab of Settings. */
export async function settingsDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const [branches, warehouses, licences, years, modes, company] = await Promise.all([
    attempt(true, () => api('GET', '/branches')),
    attempt(true, () => api('GET', '/warehouses')),
    attempt(true, () => api('GET', '/licences')),
    attempt(true, () => api('GET', '/financial-years')),
    attempt(true, () => api('GET', '/settings/payment-modes')),
    attempt(can('org.company.manage'), () => api('GET', '/settings/company')),
  ]);
  const items = (part) => part?.data && (part.data.items ?? part.data);
  const m = settingsModel({
    branches: items(branches),
    warehouses: items(warehouses),
    licences: items(licences),
    years: items(years),
    modes: items(modes),
    company: company?.data,
  });
  const to = (key) => () => show(key);
  const lic = m.licences;

  const tiles = [
    tile({ tone: 'blue', icon: 'check-circle', label: 'Branches', value: shown(m.branches), note: 'Active', open: to('branches') }),
    tile({ tone: 'green', icon: 'check-circle', label: 'Warehouses', value: shown(m.warehouses), note: 'Active', open: to('warehouses') }),
    tile({
      tone: lic && (lic.expired || lic.expiring) ? 'orange' : 'green',
      icon: 'shield',
      label: 'Licences',
      value: shown(lic?.total),
      note: lic ? `${lic.expired} expired · ${lic.expiring} expiring` : 'Could not load',
      open: to('licences'),
    }),
    tile({
      tone: m.openYear === '' ? 'red' : 'blue',
      icon: 'alert-circle',
      label: 'Financial year',
      value: shown(m.openYear),
      note: m.openYear === '' ? 'No year is open' : 'Open now',
      open: to('years'),
    }),
  ];
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'ban', tone: 'red', label: 'Licences expired', count: lic?.expired, open: to('licences') },
      { icon: 'alert', tone: 'orange', label: 'Licences expiring soon', count: lic?.expiring, open: to('licences') },
      { icon: 'alert-circle', tone: 'orange', label: 'Branches with no warehouse', count: m.branchesWithoutWarehouse ?? undefined, open: to('warehouses') },
      ...(company ? [{ icon: 'alert', tone: 'orange', label: 'Company details not filled', count: m.companyMissing?.length, open: to('company') }] : []),
    ]),
  );
  const missing = m.companyMissing?.length
    ? card(
        'Company details to fill',
        'Used on bills and returns',
        // a checklist, not a bar chart: a full green bar read as "done" for a detail that is missing (AUX-153)
        todo(m.companyMissing.map((name) => ({ icon: 'alert', tone: 'orange', label: name, count: 'Missing', open: to('company') }))),
      )
    : null;
  const byKind = card(
    'Warehouses by type',
    null,
    warehouses.error ? failed(warehouses) : bars(ranked(m.byKind), { empty: 'No warehouse yet.', open: to('warehouses') }),
  );
  const byBranch = card(
    'Warehouses by branch',
    null,
    warehouses.error ? failed(warehouses) : bars(ranked(m.byBranch), { empty: 'No warehouse yet.', open: to('warehouses') }),
  );
  const pay = card(
    'Payment modes',
    m.modes === null ? null : `${m.modes} switched on`,
    modes.error
      ? failed(modes)
      : bars(
          items(modes).map((x) => ({ name: words(x.code), total: 1, shown: x.enabled ? 'On' : 'Off', tone: x.enabled ? 'age-ok' : 'age-warn' })),
          { empty: 'No payment mode.', open: to('payments') },
        ),
  );
  return dashboard(tiles, [work, missing, pay], [byKind, byBranch]);
}

export async function configurationDashboard(ctx, toScreen) {
  const [list, menu] = await Promise.all([api('GET', '/config/fields'), api('GET', '/config/menu')]);
  const screens = await Promise.all(list.items.map((s) => api('GET', `/config/fields/${s.screen}`)));
  const m = configModel(screens, menu.items);
  const per = (key, empty) =>
    bars(
      m.screens.map((s) => ({ name: formLabel(s.screen), total: s[key], shown: String(s[key]) })),
      { empty, open: toScreen },
    );

  const tiles = [
    tile({ tone: 'blue', icon: 'alert-circle', label: 'Configurable fields', value: String(m.fields), note: `On ${m.screens.length} forms`, open: toScreen }),
    tile({ tone: m.hidden ? 'orange' : 'green', icon: 'ban', label: 'Fields hidden', value: String(m.hidden), note: 'Not shown on forms', open: toScreen }),
    tile({ tone: 'green', icon: 'check-circle', label: 'Fields made required', value: String(m.madeRequired), note: 'Optional by default', open: toScreen }),
    tile({ tone: 'blue', icon: 'user', label: 'Menu entries renamed', value: String(m.menuRenamed), note: `Of ${m.menu} entries`, open: toScreen }),
  ];
  return dashboard(
    tiles,
    [card('Fields per form', null, per('fields', 'No form can be configured.')), card('Hidden fields per form', null, per('hidden', 'No field is hidden.'))],
    [
      card('Required fields you added', null, per('madeRequired', 'No field was made required.')),
      card('Renamed fields per form', null, per('renamed', 'No field was renamed.')),
    ],
  );
}

export async function accountDashboard(ctx, toScreen) {
  const [sessions, devices] = await Promise.all([attempt(true, () => api('GET', '/auth/sessions')), attempt(true, () => api('GET', '/devices'))]);
  const m = accountModel({ sessions: sessions.data?.items, devices: devices.data?.items }, { now: Date.now() });
  const s = (v) => (sessions.data ? String(v) : '—');
  const d = (v) => (devices.data ? String(v) : '—');

  const tiles = [
    tile({ tone: 'blue', icon: 'user', label: 'Sign-in sessions', value: s(m.sessions), note: `${s(m.today)} used in the last day`, open: toScreen }),
    tile({ tone: m.old ? 'orange' : 'green', icon: 'alert', label: 'Not used for 7 days', value: s(m.old), note: 'Sessions still open', open: toScreen }),
    tile({ tone: 'green', icon: 'check-circle', label: 'My devices', value: d(m.registered), note: 'Registered', open: toScreen }),
    tile({ tone: 'blue', icon: 'ban', label: 'Revoked devices', value: d(m.revoked), note: 'Cannot be used', open: toScreen }),
  ];
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'alert', tone: 'orange', label: 'Sessions not used for 7 days', count: sessions.data ? m.old : undefined, open: toScreen },
      { icon: 'alert-circle', tone: 'orange', label: 'Devices never seen', count: devices.data ? m.neverSeen : undefined, open: toScreen },
    ]),
  );
  const list = devices.data?.items.filter((x) => x.status === 'REGISTERED') ?? [];
  const mine = card(
    'Registered devices',
    null,
    devices.error
      ? failed(devices)
      : list.length
        ? bars(
            list.map((x) => ({ name: x.name, total: 1, shown: fmtDate(x.registeredAt) })),
            { empty: '', open: toScreen },
          )
        : nothing('No device is registered.'),
  );
  const byBrowser = card('Sessions by browser', null, sessions.error ? failed(sessions) : bars(ranked(m.byBrowser), { empty: 'No session.', open: toScreen }));
  const byPlace = card('Sessions by place', null, sessions.error ? failed(sessions) : bars(ranked(m.byPlace), { empty: 'No session.', open: toScreen }));
  return dashboard(tiles, [work, mine], [byBrowser, byPlace]);
}
