// M08 back-office screens: complaints board, villages & territories, crop master, groups, import / merge / segments, loyalty, consent registry, events & greetings.
// Each screen is a set of tabs; a tab shows only when the signed-in role holds its permission (the API checks again).
import { customerToolsDashboard } from './setup-dashboards.js';
import { complaintsDashboard } from './complaints-dashboard.js';
import { engagementDashboard } from './engagement-dashboard.js';
import { territoriesDashboard } from './territories-dashboard.js';
import { api, qs } from '../api.js';
import { config } from '../config.js';
import { action, badge, confirmDialog, downloadBlob, fmtDate, formDialog, h, page, section, table, toast } from '../ui.js';
import { money } from '../ui.js';
import { complaintTable } from './customers.js';
import { barChart } from './report-kit.js';
import { words } from '../area-models.js';
/** The screen's main create button in the green primary style, as on the other pages (AUX-173, AUX-204). */
const asPrimary = (b) => ((b.className = 'btn primary'), b);

const opt = (list, v, l) => list.map((x) => ({ value: x[v], label: typeof l === 'function' ? l(x) : x[l] }));
const SEASONS = ['KHARIF', 'RABI', 'ZAID', 'PERENNIAL'].map((s) => ({ value: s, label: s.charAt(0) + s.slice(1).toLowerCase() }));

// the screen the app was loaded on: a reload of it keeps its tab; once the person moves to another screen this is cleared
let loadedOn = typeof location === 'undefined' ? null : location.hash;
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => (loadedOn = null), { once: true });

/** Tabs helper: tabs = [[key, label, allowed, render]]; remembers the last tab per screen for the session.
 *  A screen whose first tab is its Dashboard opens on the Dashboard when it is opened from another screen (the remembered tab is kept on a reload). */
export function tabbed(ctx, name, title, sub, tabs) {
  const ok = tabs.filter((t) => t[2]);
  const host = h('div');
  const bar = h('div', { class: `tabs${tabs.length > 8 ? ' tabs-fill' : ''}`, role: 'tablist' });
  let cur = sessionStorage.getItem(`agro360.tab.${name}`);
  if (ok[0]?.[0] === 'dashboard' && location.hash !== loadedOn) cur = 'dashboard';
  if (!ok.some((t) => t[0] === cur)) cur = ok[0]?.[0];
  // show() redraws the tab on screen; show('key') first moves to that tab (a name that is not a tab of this screen is ignored)
  const show = async (to) => {
    if (typeof to === 'string' && ok.some((t) => t[0] === to)) {
      cur = to;
      sessionStorage.setItem(`agro360.tab.${name}`, to);
    }
    bar.replaceChildren(
      ...ok.map(([k, label]) =>
        h(
          'button',
          {
            class: `tab${k === cur ? ' on' : ''}`,
            role: 'tab',
            'aria-selected': k === cur ? 'true' : 'false',
            onClick: () => ((cur = k), sessionStorage.setItem(`agro360.tab.${name}`, k), show()),
          },
          label,
        ),
      ),
    );
    host.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      host.replaceChildren(await ok.find((t) => t[0] === cur)[3](show));
    } catch (e) {
      host.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
  };
  if (!ok.length) {
    ctx.mount(page(title, sub, h('p', { class: 'empty' }, 'Your role does not include any part of this screen. Ask your franchise admin if you need access.')));
    return;
  }
  ctx.mount(page(title, sub, bar, host));
  return show();
}

// ---- complaints board (UC-143 / 152) -----------------------------------------------------------------------------------------------------------------------------
export async function complaintsPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return tabbed(ctx, 'complaints', 'Complaints', 'Tickets from farmers, with the date each is due.', [
    ['dashboard', 'Dashboard', true, (show) => complaintsDashboard(ctx, show)],
    [
      'board',
      'Open tickets',
      true,
      async (show) => {
        const r = await api('GET', `/complaints${qs({ open: 'true', limit: 200 })}`);
        return h(
          'div',
          {},
          can('customer.complaint.resolve')
            ? action(
                'Check for late tickets',
                async () => toast(`${(await api('POST', '/crm/complaints/sla-sweep', { body: {} })).escalated ?? 0} escalated`),
                { after: show },
              )
            : null,
          complaintTable(r.items, can, show),
        );
      },
    ],
    ['all', 'All tickets', true, async (show) => complaintTable((await api('GET', `/complaints${qs({ limit: 200 })}`)).items, can, show)],
    [
      'trends',
      'Trends',
      true,
      async () => {
        const r = await api('GET', '/crm/complaints/trends');
        return h(
          'div',
          {},
          section(
            'Summary',
            h(
              'p',
              {},
              `${r.total} complaints, ${r.open} open, ${r.breached} past their due date`,
              r.avgResolutionHours === null ? '' : `, average ${r.avgResolutionHours} hours to resolve`,
              r.avgRating === null ? '' : `, average rating ${r.avgRating}`,
              '.',
            ),
          ),
          section(
            'By batch',
            table(
              [
                { title: 'Batch', render: (x) => x.batchNo },
                { title: 'Complaints', render: (x) => String(x.complaints) },
              ],
              r.byBatch ?? [],
              'No complaint names a batch yet. When a complaint is raised against a batch number, it is counted here.',
              { tools: false },
            ),
          ),
          section(
            'By category',
            barChart(
              Object.entries(r.byCategory ?? {}).map(([k, v]) => ({ label: words(k), value: v })),
              { format: (v) => String(Math.round(Number(v))), title: 'Complaints by category' },
            ),
            table(
              [
                { title: 'Category', render: (x) => words(x[0]) },
                { title: 'Complaints', render: (x) => String(x[1]) },
              ],
              Object.entries(r.byCategory ?? {}),
              'No complaints yet.',
              { tools: false },
            ),
          ),
          section(
            'By severity',
            table(
              [
                { title: 'Severity', render: (x) => words(x[0]) },
                { title: 'Complaints', render: (x) => String(x[1]) },
              ],
              Object.entries(r.bySeverity ?? {}),
              'No complaints yet.',
              { tools: false },
            ),
          ),
        );
      },
    ],
  ]);
}

// ---- villages, territories, crop master ----------------------------------------------------------------------------------------------------------------------------
export async function territoriesPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return tabbed(
    ctx,
    'territories',
    'Villages & territories',
    'The master list customers pick their village from, grouped into territories for field officers.',
    [
      [
        'villages',
        'Villages',
        true,
        async (show) => {
          const r = await api('GET', '/villages?limit=1000');
          return h(
            'div',
            {},
            can('territory.manage')
              ? h(
                  'div',
                  { class: 'actions' },
                  asPrimary(
                    action('Add village', () =>
                      formDialog({
                        title: 'New village',
                        fields: [
                          { name: 'stateCode', label: 'State code', value: '27', required: true },
                          { name: 'district', label: 'District', required: true },
                          { name: 'taluka', label: 'Taluka', required: true },
                          { name: 'name', label: 'Village', required: true },
                          { name: 'pin', label: 'PIN' },
                        ],
                        submit: async (x) => api('POST', '/villages', { body: Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) }),
                      }).then((x) => x && show()),
                    ),
                  ),
                  action('Import CSV', () =>
                    formDialog({
                      title: 'Import villages',
                      intro: 'Columns: stateCode,district,taluka,name,pin',
                      fields: [{ name: 'file', label: 'CSV file', type: 'file', accept: '.csv', required: true }],
                      submit: async (x) => {
                        const rr = await api('POST', '/villages/import', { body: { csv: await x.file.text() } });
                        const parts = [`${rr.created} added`, `${rr.duplicates ?? 0} already existed`, `${rr.failed ?? 0} rejected`];
                        // say which rows were rejected and why, instead of dropping them without a word
                        const why = (rr.errors ?? []).slice(0, 5).map((e) => `row ${e.row}: ${e.message}`);
                        toast(`${parts.join(', ')} (of ${rr.total} rows).${why.length ? ' ' + why.join(' | ') : ''}`, rr.failed ? 'err' : 'ok');
                      },
                    }).then((x) => x && show()),
                  ),
                )
              : null,
            table(
              [
                { title: 'Village', render: (v) => v.name },
                { title: 'Taluka', render: (v) => v.taluka },
                { title: 'District', render: (v) => v.district },
                { title: 'PIN', render: (v) => v.pin ?? '-' },
                { title: 'Status', render: (v) => badge(v.status, v.status === 'ACTIVE' ? 'ok' : 'off') },
                {
                  title: '',
                  render: (v) =>
                    can('territory.manage')
                      ? h(
                          'span',
                          { class: 'row-actions' },
                          action('Edit', () =>
                            formDialog({
                              title: `Edit ${v.name}`,
                              fields: [
                                { name: 'stateCode', label: 'State code', value: v.stateCode, required: true, hint: 'GST state code: 27 for Maharashtra' },
                                { name: 'district', label: 'District', value: v.district, required: true },
                                { name: 'taluka', label: 'Taluka', value: v.taluka, required: true },
                                { name: 'name', label: 'Village', value: v.name, required: true },
                                { name: 'pin', label: 'PIN', value: v.pin ?? '' },
                              ],
                              submit: async (x) => api('PATCH', `/villages/${v.id}`, { version: v.version, body: { ...x, pin: x.pin === '' ? null : x.pin } }),
                            }).then((x) => x && show()),
                          ),
                          action(
                            v.status === 'ACTIVE' ? 'Deactivate' : 'Activate',
                            async () => {
                              const off = v.status === 'ACTIVE';
                              if (
                                off &&
                                !(await confirmDialog(
                                  'Deactivate village',
                                  `${v.name} will no longer be offered for new customers. Existing customers keep it.`,
                                  'Deactivate',
                                ))
                              )
                                return;
                              await api('PATCH', `/villages/${v.id}`, { version: v.version, body: { status: off ? 'INACTIVE' : 'ACTIVE' } });
                            },
                            { after: show },
                          ),
                        )
                      : '',
                },
              ],
              r.items,
              'No villages yet.',
              { name: 'villages' },
            ),
          );
        },
      ],
      ['dashboard', 'Dashboard', true, (show) => territoriesDashboard(ctx, show)],
      [
        'territories',
        'Territories & officers',
        true,
        async (show) => {
          const [r, vs] = await Promise.all([api('GET', '/territories'), api('GET', '/villages?limit=1000')]);
          const users = can('territory.assign') ? await api('GET', '/users').catch(() => ({ items: [] })) : { items: [] };
          // only users who hold the Field Officer role can be assigned (the server refuses anyone else), so offer only them
          const roleList = can('territory.assign') ? await api('GET', '/roles').catch(() => null) : null;
          const officerRole = roleList?.items?.find((x) => x.systemKey === 'field_officer');
          // fail closed: when the role cannot be found, offer nobody (and say why) rather than every active user
          let officerProblem = null;
          if (officerRole) users.items = users.items.filter((u) => u.status !== 'DEACTIVATED' && (u.roleIds ?? []).includes(officerRole.id));
          else if (can('territory.assign')) {
            users.items = [];
            officerProblem =
              'Field officers could not be loaded, so nobody can be assigned right now. Reload the page or check that the Field Officer role exists.';
          }
          return h(
            'div',
            {},
            officerProblem ? h('p', { class: 'form-error', role: 'alert' }, officerProblem) : null,
            can('territory.manage')
              ? action('New territory', () =>
                  formDialog({
                    title: 'New territory',
                    fields: [
                      { name: 'name', label: 'Name', required: true },
                      {
                        name: 'villageIds',
                        label: 'Villages (a village belongs to one territory)',
                        type: 'select',
                        multiple: true,
                        options: opt(vs.items, 'id', (v) => `${v.name}, ${v.taluka}, ${v.district}`),
                      },
                    ],
                    submit: async (x) => api('POST', '/territories', { body: { name: x.name, villageIds: x.villageIds } }),
                  }).then((x) => x && show()),
                )
              : null,
            table(
              [
                { title: 'Territory', render: (t) => t.name },
                { title: 'Villages', render: (t) => String(t.villageCount ?? t.villages?.length ?? 0) },
                { title: 'Field officers', render: (t) => (t.assignees ?? []).map((a) => a.fullName ?? a.name ?? a.userId.slice(0, 8)).join(', ') || '-' },
                {
                  title: '',
                  render: (t) =>
                    h(
                      'span',
                      { class: 'row-actions' },
                      can('territory.manage')
                        ? action('Edit', async () => {
                            const cur = await api('GET', `/territories/${t.id}`);
                            await formDialog({
                              title: `Edit ${cur.name}`,
                              intro: 'A village belongs to one territory: moving it here takes it out of the other.',
                              fields: [
                                { name: 'name', label: 'Name', value: cur.name, required: true },
                                {
                                  name: 'status',
                                  label: 'Status',
                                  type: 'select',
                                  value: cur.status,
                                  options: [
                                    { value: 'ACTIVE', label: 'Active' },
                                    { value: 'INACTIVE', label: 'Inactive' },
                                  ],
                                },
                                {
                                  name: 'villageIds',
                                  label: 'Villages',
                                  type: 'select',
                                  multiple: true,
                                  value: cur.villages.map((x) => x.id),
                                  options: opt(vs.items, 'id', (v) => `${v.name}, ${v.taluka}, ${v.district}`),
                                },
                              ],
                              submit: async (x) => api('PATCH', `/territories/${t.id}`, { version: cur.version, body: x }),
                            }).then((x) => x && show());
                          })
                        : null,
                      can('territory.assign')
                        ? action('Assign officers', () =>
                            formDialog({
                              title: `Officers for ${t.name}`,
                              intro: 'Only users with the Field Officer role can be assigned. The previous assignment is kept as history.',
                              fields: [
                                {
                                  name: 'userIds',
                                  label: 'Officers',
                                  type: 'select',
                                  multiple: true,
                                  value: (t.assignees ?? []).map((a) => a.userId),
                                  options: opt(users.items, 'id', (u) => u.fullName ?? u.displayName ?? u.name ?? u.username ?? u.email ?? u.id),
                                },
                              ],
                              submit: async (x) => api('PUT', `/territories/${t.id}/assignees`, { body: { userIds: x.userIds } }),
                            }).then((x) => x && show()),
                          )
                        : null,
                    ),
                },
              ],
              r.items,
              'No territories yet.',
              { tools: false },
            ),
          );
        },
      ],
      [
        'crops',
        'Crop master',
        true,
        async (show) => {
          const r = await api('GET', '/crops');
          return h(
            'div',
            {},
            h('p', { class: 'muted' }, 'The starter list is general knowledge and marked "unreviewed" until the owner confirms it for your region.'),
            can('customer.crop')
              ? action('Add crop', () =>
                  formDialog({
                    title: 'New crop',
                    fields: [
                      { name: 'name', label: 'Name', required: true },
                      { name: 'durationDays', label: 'Days from sowing to harvest', type: 'number', required: true },
                      { name: 'seasons', label: 'Seasons', type: 'select', multiple: true, options: SEASONS },
                    ],
                    submit: async (x) => api('POST', '/crops', { body: { name: x.name, durationDays: Number(x.durationDays), seasons: x.seasons } }),
                  }).then((x) => x && show()),
                )
              : null,
            table(
              [
                { title: 'Crop', render: (c) => c.name },
                { title: 'Days to harvest', render: (c) => String(c.durationDays) },
                { title: 'Seasons', render: (c) => (c.seasons ?? []).join(', ').toLowerCase() },
                {
                  title: 'Review',
                  render: (c) =>
                    c.reviewed
                      ? badge('reviewed', 'ok')
                      : can('agri.reference.manage')
                        ? action('Mark reviewed', () => api('POST', `/crops/${c.id}:review`, { body: {} }).then(() => toast('Reviewed')), { after: show })
                        : badge('unreviewed', 'warn'),
                },
              ],
              r.items,
              'No crops.',
              { name: 'crops' },
            ),
          );
        },
      ],
    ],
  );
}

// ---- groups, import, merge, segments ---------------------------------------------------------------------------------------------------------------------------------
export async function customerToolsPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const tools = [
    [
      'import',
      'Import customers',
      can('customer.import'),
      async (show) => {
        const [jobs, branches] = await Promise.all([api('GET', '/customers/import-jobs'), api('GET', '/branches')]);
        const upload = () =>
          formDialog({
            title: 'Import customers',
            intro: 'Upload the CSV, check the preview, then confirm. Nothing is saved until you confirm.',
            submitLabel: 'Check file',
            fields: [
              { name: 'branchId', label: 'Branch (for opening dues)', type: 'select', options: opt(branches.items, 'id', 'name') },
              { name: 'file', label: 'CSV file', type: 'file', accept: '.csv', required: true },
              { name: 'asOnDate', label: 'Opening dues as on', type: 'date' },
            ],
            submit: async (x) => {
              const r = await api('POST', '/customers/import', {
                body: { csv: await x.file.text(), branchId: x.branchId, filename: x.file.name, ...(x.asOnDate ? { asOnDate: x.asOnDate } : {}) },
              });
              await preview(r);
            },
          }).then(() => show());
        const preview = (r) =>
          formDialog({
            title: `Preview: ${r.totalRows} rows`,
            intro: `${r.validRows} ready, ${r.duplicateRows} duplicate(s) (will be skipped), ${r.errorRows} with errors. Opening dues: ${money(r.openingTotal)}.${
              r.errors.length
                ? ` First problems: ${r.errors
                    .slice(0, 5)
                    .map((e) => `row ${e.row} ${e.column}: ${e.message}`)
                    .join('; ')}`
                : ''
            }`,
            submitLabel: r.errorRows ? 'Import the valid rows' : 'Import',
            fields: [],
            submit: async () => {
              const c = await api('POST', `/customers/import/${r.jobId}/commit`, { body: { mode: 'ROW_WISE' } });
              toast(`${c.result.created} customers created, ${c.result.skipped} skipped`);
            },
          });
        return h(
          'div',
          {},
          h(
            'div',
            { class: 'actions' },
            action('Upload CSV', upload, { cls: 'btn primary' }),
            action('Download template', async () =>
              downloadBlob(
                'customer-import-template.csv',
                new Blob([await (await fetch(`${config.apiBase}/customers/import/template`, { headers: await authHeader() })).text()], { type: 'text/csv' }),
              ),
            ),
          ),
          table(
            [
              { title: 'When', render: (j) => fmtDate(j.createdAt) },
              { title: 'File', render: (j) => j.filename ?? '-' },
              { title: 'Rows', render: (j) => String(j.totalRows) },
              { title: 'Created', render: (j) => String(j.result?.created ?? '-') },
              { title: 'Status', render: (j) => badge(j.status, j.status === 'COMMITTED' ? 'ok' : 'warn') },
            ],
            jobs.items,
            'No imports yet.',
            { tools: false },
          ),
        );
      },
    ],
    [
      'duplicates',
      'Duplicates & merge',
      can('customer.merge') || can('customer.view'),
      async (show) => {
        const [g, m] = await Promise.all([api('GET', '/customers/duplicates'), can('customer.merge') ? api('GET', '/customers/merges') : { items: [] }]);
        return h(
          'div',
          {},
          h(
            'div',
            { class: 'toolbar' },
            action('Scan again', async () => {}, { after: show }),
            h(
              'span',
              { class: 'muted small' },
              'Customers are matched on mobile number, name and village. The list is recalculated each time you open or scan.',
            ),
          ),
          section(
            'Possible duplicates',
            table(
              [
                { title: 'Customers', render: (x) => x.customers.map((c) => `${c.code} ${c.name} ${c.mobile ?? ''}`).join('  |  ') },
                { title: 'Why', render: (x) => `${x.reason ?? 'similar'} (${Math.round(x.score * 100)}%)` },
                {
                  title: '',
                  render: (x) =>
                    can('customer.merge')
                      ? action('Merge', () =>
                          formDialog({
                            title: 'Merge customers',
                            intro: 'The record you choose to keep stays; the other one is closed and its history follows. Undo is possible for 7 days.',
                            fields: [
                              { name: 'survivorId', label: 'Keep', type: 'select', options: opt(x.customers, 'id', (c) => `${c.code} ${c.name}`) },
                              { name: 'reason', label: 'Reason', required: true },
                            ],
                            submit: async (y) => {
                              const other = x.customers.find((c) => c.id !== y.survivorId);
                              await api('POST', '/customers/merge', { body: { survivorId: y.survivorId, mergedId: other.id, reason: y.reason } });
                              toast('Merged');
                            },
                          }).then((r) => r && show()),
                        )
                      : '',
                },
              ],
              g.items,
              'No duplicates found. Every active customer has a different mobile number, or a name too different to match. Use Scan again after adding or importing customers.',
              { tools: false },
            ),
          ),
          can('customer.merge')
            ? section(
                'Merge history',
                table(
                  [
                    { title: 'When', render: (x) => fmtDate(x.mergedAt) },
                    { title: 'Kept', render: (x) => x.survivorCode },
                    { title: 'Merged', render: (x) => x.mergedCode },
                    { title: 'Status', render: (x) => badge(x.status, x.status === 'MERGED' ? 'warn' : 'off') },
                    {
                      title: '',
                      render: (x) =>
                        x.status === 'MERGED'
                          ? action('Undo', () => api('POST', `/customers/merges/${x.id}:undo`).then(() => toast('Undone')), { after: show })
                          : '',
                    },
                  ],
                  m.items,
                  'No merges yet. When two customers are merged, the record kept, the one closed and the reason are listed here.',
                  { tools: false },
                ),
              )
            : null,
        );
      },
    ],
    [
      'segments',
      'Segments',
      can('customer.segment'),
      async (show) => {
        const r = await api('GET', '/customer-segments');
        return h(
          'div',
          {},
          action(
            'New segment',
            () =>
              formDialog({
                title: 'New segment',
                intro: 'A list of customers by rules, e.g. crop = Cotton and land over 2 acres.',
                fields: [
                  { name: 'name', label: 'Name', required: true },
                  {
                    name: 'field',
                    label: 'Rule field',
                    type: 'select',
                    options: ['crop', 'village', 'category', 'landAcres', 'lastPurchaseDays', 'spend', 'outstanding'].map((x) => ({ value: x, label: x })),
                  },
                  { name: 'op', label: 'Operator', type: 'select', options: ['eq', 'gt', 'lt', 'gte', 'lte', 'in'].map((x) => ({ value: x, label: x })) },
                  { name: 'value', label: 'Value', required: true },
                ],
                submit: async (x) => {
                  const num = ['landAcres', 'lastPurchaseDays', 'spend', 'outstanding'].includes(x.field);
                  const value = x.op === 'in' ? x.value.split(',').map((s) => s.trim().toLowerCase()) : num ? Number(x.value) : x.value;
                  await api('POST', '/customer-segments', { body: { name: x.name, rules: [{ field: x.field, op: x.op, value }] } });
                },
              }).then((x) => x && show()),
            { cls: 'btn primary' },
          ),
          table(
            [
              { title: 'Segment', render: (s) => s.name },
              { title: 'Rules', render: (s) => s.rules.map((q) => `${q.field} ${q.op} ${q.value}`).join(' and ') },
              { title: 'Status', render: (s) => badge(s.status, s.status === 'ACTIVE' ? 'ok' : 'off') },
              {
                title: '',
                render: (s) =>
                  action('Preview', async () => {
                    const p = await api('GET', `/customer-segments/${s.id}/preview`);
                    toast(p.belowMinimumCohort ? `${p.count} customers (too few to show details)` : `${p.count} customers`);
                  }),
              },
            ],
            r.items,
            'No segments yet.',
            { tools: false },
          ),
        );
      },
    ],
    [
      'cohorts',
      'Retention',
      can('customer.segment'),
      async () => {
        const r = await api('GET', '/customer-segments/cohorts?months=6');
        const width = Math.max(1, ...r.items.map((c) => c.counts.length));
        const cols = [
          { title: 'First bought in', render: (c) => c.cohort },
          {
            title: 'Customers',
            render: (c) =>
              c.hidden
                ? h(
                    'span',
                    {
                      class: 'badge off',
                      title: `Fewer than ${r.minimumCohort} customers first bought in ${c.cohort}. Small groups are hidden so no single person can be identified.`,
                    },
                    `too few to show (under ${r.minimumCohort})`,
                  )
                : String(c.size),
          },
        ];
        for (let k = 1; k < width; k++)
          cols.push({ title: `+${k} mo`, render: (c) => (c.hidden ? '' : `${Math.round(((c.counts[k] ?? 0) / c.size) * 100)}%`) });
        return h(
          'div',
          {},
          h(
            'p',
            { class: 'muted' },
            `Share of each month's new customers who bought again later. Groups under ${r.minimumCohort} customers are not shown; a month appears with its customer count and repeat share once at least ${r.minimumCohort} customers first bought in it.`,
          ),
          table(cols, r.items, 'No purchases recorded yet.', { tools: false }),
        );
      },
    ],
    [
      'groups',
      'Groups',
      true,
      async (show) => {
        const r = await api('GET', '/customer-groups');
        const manage = can('customer.group'); // the API's permission for groups (it was checked under a code that does not exist, so the buttons never showed)
        const customerOptions = async () =>
          (await api('GET', `/customers${qs({ status: 'ACTIVE', limit: 500 })}`)).items.map((c) => ({
            value: c.id,
            label: `${c.name} - ${c.mobile ?? c.code}`,
          }));
        const KINDS = [
          ['FARMER_GROUP', 'Farmer group'],
          ['FPO', 'FPO'],
          ['SHG', 'Self-help group'],
          ['COOPERATIVE', 'Cooperative'],
          ['OTHER', 'Other'],
        ];
        const members = async (g0) => {
          const g = await api('GET', `/customer-groups/${g0.id}`);
          const cust = await customerOptions();
          const inGroup = new Set(g.members.map((m) => m.customerId));
          await formDialog({
            title: `Members of ${g.name}`,
            intro: `${g.members.length} member${g.members.length === 1 ? '' : 's'}: ${g.members.map((m) => `${m.name} (${m.role.toLowerCase()})`).join(', ') || 'none yet'}.`,
            submitLabel: 'Apply',
            fields: [
              {
                name: 'add',
                label: 'Add customers',
                type: 'select',
                multiple: true,
                options: cust.filter((c) => !inGroup.has(c.value)),
                hint: 'Pick as many as you need',
              },
              {
                name: 'remove',
                label: 'Remove members',
                type: 'select',
                multiple: true,
                options: g.members.map((m) => ({ value: m.customerId, label: `${m.name} (${m.role.toLowerCase()})` })),
              },
            ],
            submit: async (x) => {
              if (!x.add.length && !x.remove.length) throw new Error('Pick customers to add or members to remove');
              await api('POST', `/customer-groups/${g.id}/members`, { body: { add: x.add.map((customerId) => ({ customerId })), remove: x.remove } });
            },
          }).then((x) => x && show());
        };
        return h(
          'div',
          {},
          manage
            ? action('New group', async () => {
                const cust = await customerOptions();
                await formDialog({
                  title: 'New group',
                  fields: [
                    { name: 'name', label: 'Name', required: true },
                    { name: 'kind', label: 'Type', type: 'select', options: KINDS.map(([value, label]) => ({ value, label })) },
                    { name: 'leaderId', label: 'Leader', type: 'select', required: true, options: cust },
                  ],
                  submit: async (x) => api('POST', '/customer-groups', { body: { name: x.name, kind: x.kind, leaderCustomerId: x.leaderId } }),
                }).then((x) => x && show());
              })
            : null,
          table(
            [
              { title: 'Code', render: (g) => g.code },
              { title: 'Name', render: (g) => g.name },
              { title: 'Type', render: (g) => KINDS.find(([k]) => k === g.kind)?.[1] ?? g.kind },
              { title: 'Members', render: (g) => String(g.memberCount) },
              { title: 'Status', render: (g) => badge(g.status, g.status === 'ACTIVE' ? 'ok' : 'off') },
              { title: '', render: (g) => (manage && g.status === 'ACTIVE' ? action('Members', () => members(g)) : '') },
            ],
            r.items,
            'No groups yet.',
            { tools: false },
          ),
        );
      },
    ],
  ];
  // the Dashboard comes after the first tab the role may use, so the screen still opens where it did
  tools.splice(tools.findIndex((x) => x[2]) + 1, 0, ['dashboard', 'Dashboard', true, (show) => customerToolsDashboard(ctx, show)]);
  return tabbed(ctx, 'ctools', 'Customer tools', 'Bring in old registers, clean up duplicates, build lists and manage groups.', tools);
}

async function authHeader() {
  const { accessToken } = await import('../auth.js');
  return { Authorization: `Bearer ${await accessToken()}` };
}

// ---- engagement: loyalty, consent, calendar, greetings, messages -----------------------------------------------------------------------------------------------
export async function engagementPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return tabbed(ctx, 'engage', 'Engagement', 'Loyalty tiers, what customers agreed to, the farming calendar and greetings.', [
    [
      'loyalty',
      'Loyalty tiers',
      true,
      async (show) => {
        const r = await api('GET', '/crm/loyalty/tiers');
        return h(
          'div',
          {},
          can('crm.loyalty.manage')
            ? h(
                'div',
                { class: 'actions' },
                action('Add tier', () =>
                  formDialog({
                    title: 'New tier',
                    fields: [
                      { name: 'name', label: 'Name', required: true },
                      { name: 'rank', label: 'Rank (1 = lowest)', type: 'number', required: true },
                      { name: 'minSpend', label: 'Spend needed', type: 'number', required: true },
                      { name: 'minInvoices', label: 'Bills needed', type: 'number' },
                      { name: 'discountPct', label: 'Discount %', type: 'number' },
                      { name: 'benefits', label: 'Benefits' },
                    ],
                    submit: async (x) =>
                      api('POST', '/crm/loyalty/tiers', {
                        body: {
                          name: x.name,
                          rank: Number(x.rank),
                          minSpend: Number(x.minSpend),
                          ...(x.minInvoices ? { minInvoices: Number(x.minInvoices) } : {}),
                          ...(x.discountPct ? { discountPct: Number(x.discountPct) } : {}),
                          ...(x.benefits ? { benefits: x.benefits } : {}),
                        },
                      }),
                  }).then((x) => x && show()),
                ),
                action('Recalculate all tiers', async () => {
                  const p = await api('POST', '/crm/loyalty/recompute', { body: {} });
                  toast(`${p.changed ?? 0} customers changed tier, ${p.pointsAdded ?? 0} purchase points added`);
                }),
              )
            : null,
          table(
            [
              { title: 'Rank', render: (t) => String(t.rank) },
              { title: 'Tier', render: (t) => t.name },
              { title: 'Spend', render: (t) => money(t.minSpend) },
              { title: 'Bills', render: (t) => String(t.minInvoices ?? 0) },
              { title: 'Discount', render: (t) => `${t.discountPct ?? 0}%` },
              { title: 'Benefits', render: (t) => t.benefits ?? '-' },
            ],
            r.items,
            'No tiers yet.',
            { tools: false },
          ),
        );
      },
    ],
    ['dashboard', 'Dashboard', true, (show) => engagementDashboard(ctx, show)],
    [
      'consent',
      'Consent',
      true,
      async (show) => {
        const [p, cov] = await Promise.all([
          api('GET', '/crm/consent/purposes'),
          can('privacy.consent.manage') ? api('GET', '/crm/consent/coverage') : { rows: [] },
        ]);
        const named = new Map((p.items ?? []).map((x) => [x.code, x.name]));
        const purposeName = (code) => named.get(code) ?? code;
        const CHANNELS = { SMS: 'SMS', WHATSAPP: 'WhatsApp', EMAIL: 'Email', CALL: 'Phone call' };
        const channelName = (code) => CHANNELS[code] ?? code;
        return h(
          'div',
          {},
          section(
            'Purposes',
            can('privacy.consent.manage')
              ? action('Add purpose', () =>
                  formDialog({
                    title: 'New purpose',
                    fields: [
                      { name: 'code', label: 'Code (CAPITALS)', required: true },
                      { name: 'name', label: 'Name', required: true },
                      { name: 'description', label: 'Description' },
                    ],
                    submit: async (x) => api('POST', '/crm/consent/purposes', { body: Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) }),
                  }).then((x) => x && show()),
                )
              : null,
            table(
              [
                { title: 'Code', render: (x) => x.code },
                { title: 'Name', render: (x) => x.name },
                { title: 'Status', render: (x) => (x.status === 'ACTIVE' ? 'Active' : 'Retired') },
                {
                  title: 'Wording',
                  render: (x) =>
                    x.wordingVersion === null ? 'No wording yet' : `v${x.wordingVersion}${String(x.wording?.en ?? '').startsWith('DRAFT') ? ' (draft)' : ''}`,
                },
                {
                  title: '',
                  render: (x) =>
                    can('privacy.consent.manage')
                      ? h(
                          'span',
                          { class: 'row-actions' },
                          // a purpose that is not wanted any more (for example one made while testing) is retired here: it leaves every customer's consent list, the history stays
                          ['TRANSACTIONAL', 'PROMOTIONAL', 'DATA_ADVISORY'].includes(x.code)
                            ? ''
                            : action(
                                x.status === 'ACTIVE' ? 'Retire' : 'Reactivate',
                                async () => {
                                  if (
                                    x.status === 'ACTIVE' &&
                                    !(await confirmDialog(
                                      'Retire this purpose?',
                                      `${x.name} will no longer be asked for or shown on customers. Consents already given stay in the history.`,
                                      'Retire',
                                    ))
                                  )
                                    return;
                                  await api('POST', `/crm/consent/purposes/${x.code}/status`, {
                                    body: { status: x.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
                                  });
                                  await show();
                                },
                                { cls: 'btn small secondary' },
                              ),
                          action('New wording', () =>
                            formDialog({
                              title: `Wording for ${x.name}`,
                              intro: 'Customers who agree later are recorded against this version.',
                              fields: [
                                { name: 'en', label: 'English', type: 'textarea', value: x.wording?.en ?? '', required: true },
                                { name: 'hi', label: 'Hindi', type: 'textarea', value: x.wording?.hi ?? '' },
                                { name: 'mr', label: 'Marathi', type: 'textarea', value: x.wording?.mr ?? '' },
                              ],
                              submit: async (y) =>
                                api('POST', `/crm/consent/purposes/${x.code}/wording`, {
                                  body: Object.fromEntries(Object.entries(y).filter(([, z]) => z !== '')),
                                }),
                            }).then((y) => y && show()),
                          ),
                        )
                      : '',
                },
              ],
              p.items,
              'None.',
              { tools: false },
            ),
          ),
          can('privacy.consent.manage')
            ? section(
                'Coverage: how many customers agreed',
                table(
                  [
                    { title: 'Purpose', render: (x) => purposeName(x.purpose) },
                    { title: 'Channel', render: (x) => channelName(x.channel) },
                    { title: 'Agreed', render: (x) => String(x.granted) },
                    { title: 'Of customers', render: () => String(cov.activeCustomers) },
                    { title: '%', render: (x) => `${x.coveragePct}%` },
                  ],
                  // when nobody has agreed to anything yet, one sentence says so instead of a table of zeros (AUX-175)
                  cov.rows.some((x) => Number(x.granted) > 0) ? cov.rows : [],
                  `None of the ${cov.activeCustomers} active customers has agreed to any message yet. Record a customer's consent on their page (Customers > open a customer > Consent).`,
                  { tools: false },
                ),
              )
            : null,
        );
      },
    ],
    [
      'calendar',
      'Farming calendar',
      true,
      async (show) => {
        const r = await api('GET', `/crm/events${qs({ from: new Date().toISOString().slice(0, 10) })}`);
        return h(
          'div',
          {},
          can('crm.calendar.manage')
            ? action('Add event', () =>
                formDialog({
                  title: 'New event',
                  fields: [
                    { name: 'title', label: 'Title', required: true },
                    {
                      name: 'kind',
                      label: 'Type',
                      type: 'select',
                      options: ['FESTIVAL', 'MELA', 'SEASON', 'WEATHER', 'OTHER'].map((x) => ({ value: x, label: x.toLowerCase() })),
                    },
                    { name: 'startDate', label: 'Starts', type: 'date', required: true },
                    { name: 'endDate', label: 'Ends', type: 'date' },
                    { name: 'source', label: 'Where did you hear of it?' },
                  ],
                  submit: async (x) => api('POST', '/crm/events', { body: Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) }),
                }).then((x) => x && show()),
              )
            : null,
          table(
            [
              { title: 'When', render: (e) => `${e.startDate}${e.endDate ? ` to ${e.endDate}` : ''}` },
              { title: 'Event', render: (e) => e.title },
              { title: 'Type', render: (e) => e.kind.toLowerCase() },
              { title: 'Source', render: (e) => e.source ?? '-' },
            ],
            r.items,
            'No events ahead.',
            { tools: false },
          ),
        );
      },
    ],
    [
      'greetings',
      'Greetings & messages',
      can('crm.greeting.manage'),
      async (show) => {
        const [rules, msgs] = await Promise.all([api('GET', '/crm/greetings'), api('GET', '/crm/messages?limit=50')]);
        return h(
          'div',
          {},
          h(
            'p',
            { class: 'muted' },
            'Messages go only to customers who agreed. Until an SMS / WhatsApp provider is connected they stay "queued" and are not sent.',
          ),
          h(
            'div',
            { class: 'actions' },
            action('Add greeting', () =>
              formDialog({
                title: 'New greeting',
                intro: "Use {name} for the customer's first name.",
                fields: [
                  { name: 'name', label: 'Name', required: true },
                  {
                    name: 'occasion',
                    label: 'When',
                    type: 'select',
                    options: [
                      { value: 'DATE', label: 'On a date every year' },
                      { value: 'BIRTHDAY', label: "On the customer's birthday" },
                    ],
                  },
                  { name: 'month', label: 'Month (for a date)', type: 'number', step: '1', attrs: { min: '1', max: '12' } },
                  { name: 'day', label: 'Day (for a date)', type: 'number', step: '1', attrs: { min: '1', max: '31' } },
                  { name: 'channel', label: 'Channel', type: 'select', options: ['SMS', 'WHATSAPP'].map((x) => ({ value: x, label: x })) },
                  { name: 'templateEn', label: 'Message', type: 'textarea', required: true },
                ],
                submit: async (x) =>
                  api('POST', '/crm/greetings', {
                    body: Object.fromEntries(
                      Object.entries(x)
                        .filter(([, y]) => y !== '')
                        .map(([k, y]) => [k, k === 'month' || k === 'day' ? Number(y) : y]),
                    ),
                  }),
              }).then((x) => x && show()),
            ),
            action(
              'Run now',
              async () => {
                const r = await api('POST', '/crm/comms/process', { body: {} });
                toast(`${r.greetings.queued} greeting(s) queued${r.providerConfigured ? '' : ' (no provider connected: not sent)'}`);
              },
              { after: show },
            ),
          ),
          section(
            'Greeting rules',
            table(
              [
                { title: 'Name', render: (g) => g.name },
                { title: 'When', render: (g) => (g.occasion === 'DATE' ? `${g.day}/${g.month}` : g.occasion.toLowerCase()) },
                { title: 'Channel', render: (g) => g.channel },
                { title: 'Message', render: (g) => g.templateEn },
              ],
              rules.items,
              'None.',
              { tools: false },
            ),
          ),
          section(
            'Recent messages',
            table(
              [
                { title: 'When', render: (m) => fmtDate(m.createdAt) },
                { title: 'To', render: (m) => m.customerName ?? m.customerId.slice(0, 8) },
                { title: 'Channel', render: (m) => m.channel },
                { title: 'Purpose', render: (m) => m.purpose.toLowerCase() },
                {
                  title: 'Status',
                  render: (m) => badge(m.status, m.status === 'SENT' ? 'ok' : m.status === 'SUPPRESSED' || m.status === 'FAILED' ? 'bad' : 'warn'),
                },
                { title: 'Why not sent', render: (m) => m.suppressReason ?? '' },
              ],
              msgs.items,
              'No messages yet.',
              { tools: false },
            ),
          ),
        );
      },
    ],
  ]);
}
