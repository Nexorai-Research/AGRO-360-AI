// M02 UC-025/026 policy, UC-404 events, UC-403 incidents - the franchise security centre.
import { api, qs } from '../api.js';
import { actionLabel, roleLabel } from '../admin-labels.js';
import { securityDashboard } from './security-dashboard.js';
import { plainText, action, badge, fmtDate, formDialog, h, page, place, section, table, toast } from '../ui.js';

const ROLES = ['franchise_admin', 'branch_manager', 'accountant', 'inventory_keeper', 'purchase_officer', 'hr_manager', 'field_officer', 'auditor', 'cashier'];
const SEV = { LOW: 'off', MEDIUM: 'warn', HIGH: 'bad', CRITICAL: 'bad' };
const NEXT = { OPEN: ['INVESTIGATING', 'RESOLVED'], INVESTIGATING: ['RESOLVED', 'OPEN'], RESOLVED: ['INVESTIGATING', 'CLOSED'], CLOSED: [] };

export async function securityPage(ctx) {
  const root = h('div');
  let statusFilter = '';
  // the Security centre itself, or the Dashboard view beside it
  let shown = 'centre';
  const title = 'Security centre';
  const subtitle = 'Password rules, two-factor requirements, suspicious-activity incidents and the sign-in event log.';
  const viewTabs = () =>
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      [
        ['centre', 'Security'],
        ['dashboard', 'Dashboard'],
      ].map(([key, label]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `tab${key === shown ? ' on' : ''}`,
            'aria-selected': key === shown ? 'true' : 'false',
            onClick: () => ((shown = key), load()),
          },
          label,
        ),
      ),
    );

  async function load() {
    if (shown === 'dashboard') {
      const host = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
      root.replaceChildren(page(title, subtitle, viewTabs(), host));
      try {
        host.replaceChildren(await securityDashboard(ctx, () => ((shown = 'centre'), load())));
      } catch (e) {
        host.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
      }
      return;
    }
    const [policy, incidents, events, users] = await Promise.all([
      api('GET', '/settings/security'),
      api('GET', `/security/incidents${qs({ status: statusFilter })}`),
      api('GET', '/security/events?limit=50'),
      // names for the event list; a person who may not read users sees the reference instead
      ctx.perms.includes('identity.user.manage') ? api('GET', '/users?limit=200').catch(() => null) : null,
    ]);
    const nameOf = new Map((users?.items ?? []).map((u) => [u.id, u.fullName || u.username]));

    const minLen = h('input', { type: 'number', min: 8, max: 64, value: policy.minLength });
    const hist = h('input', { type: 'number', min: 3, max: 24, value: policy.historyCount });
    const mfa = h(
      'div',
      { class: 'checks role-grid' },
      ROLES.map((r) =>
        h(
          'label',
          { class: 'check' },
          h('input', { type: 'checkbox', value: r, checked: policy.mfaRequiredRoles.includes(r) ? true : null }),
          h('span', {}, roleLabel(r)),
        ),
      ),
    );

    root.replaceChildren(
      page(
        title,
        subtitle,
        viewTabs(),
        section(
          'Password & 2FA policy',
          h('p', { class: 'muted' }, 'You can make the rules stricter than the platform minimum (8 characters, last 3 passwords) but never weaker.'),
          // said plainly where the Save button is, so nobody thinks a saved rule is already enforced (AUX-115)
          h(
            'div',
            { class: 'notice-bar', role: 'note' },
            h('span', {}, 'Not enforced yet: the sign-in service does not apply these password rules. Saving keeps the policy ready for when it does.'),
          ),
          h(
            'div',
            { class: 'grid2' },
            h('label', { class: 'field' }, h('span', {}, 'Minimum length'), minLen),
            h('label', { class: 'field' }, h('span', {}, 'Remember last N passwords'), hist),
          ),
          h('h3', {}, 'Roles that must use 2FA'),
          mfa,
          action(
            'Save policy',
            async () => {
              await api('PUT', '/settings/security', {
                version: policy.version,
                body: {
                  minLength: Number(minLen.value),
                  historyCount: Number(hist.value),
                  mfaRequiredRoles: [...mfa.querySelectorAll('input:checked')].map((i) => i.value),
                },
              });
              toast('Policy saved');
            },
            { cls: 'btn primary', after: load },
          ),
        ),
        section(
          'Incidents',
          h(
            'div',
            { class: 'toolbar' },
            h(
              'select',
              { onChange: (e) => ((statusFilter = e.target.value), load()) },
              [
                ['', 'All statuses'],
                ['OPEN', 'Open'],
                ['INVESTIGATING', 'Investigating'],
                ['RESOLVED', 'Resolved'],
                ['CLOSED', 'Closed'],
              ].map(([v, l]) => h('option', { value: v, selected: v === statusFilter || null }, l)),
            ),
            h('button', { class: 'btn', onClick: () => open() }, 'Open incident'),
          ),
          table(
            [
              {
                title: 'Incident',
                render: (i) =>
                  h(
                    'div',
                    {},
                    h('strong', {}, plainText(i.title)),
                    h('div', { class: 'muted small' }, i.source === 'ANOMALY_RULE' ? `Raised automatically: ${i.rule}` : 'Opened manually'),
                  ),
              },
              { title: 'Severity', render: (i) => badge(i.severity, SEV[i.severity]) },
              { title: 'Status', render: (i) => badge(i.status, i.status === 'CLOSED' ? 'off' : i.status === 'OPEN' ? 'bad' : 'warn') },
              { title: 'Opened', render: (i) => fmtDate(i.createdAt) },
              { title: '', render: (i) => action('Open', () => view(i.id)) },
            ],
            incidents.items,
            'No incidents.',
          ),
        ),
        section(
          'Recent sign-in & security events',
          table(
            [
              { title: 'When', render: (e) => fmtDate(e.at) },
              { title: 'Event', render: (e) => actionLabel(e.type) },
              { title: 'User', render: (e) => nameOf.get(e.userId) ?? e.userRef ?? '-' },
              { title: 'Location', render: (e) => place(e) },
            ],
            events.items,
            'No events recorded yet.',
          ),
        ),
      ),
    );
  }

  async function open() {
    await formDialog({
      title: 'Open incident',
      fields: [
        { name: 'title', label: 'What happened?', required: true, hint: '5-200 characters' },
        { name: 'severity', label: 'Severity', type: 'select', options: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((v) => ({ value: v, label: v })) },
      ],
      submit: (v) => api('POST', '/security/incidents', { body: v }).then(() => toast('Incident opened')),
    }).then((r) => r && load());
  }

  async function view(id) {
    const i = await api('GET', `/security/incidents/${id}`);
    const dlg = h('dialog', { class: 'modal wide' });
    const done = () => (dlg.close(), dlg.remove());
    const steps = NEXT[i.status].map((to) =>
      action(
        `Mark ${to.toLowerCase()}`,
        async () => {
          await api('POST', `/security/incidents/${i.id}:transition`, { version: i.version, body: { status: to } });
          toast(`Incident ${to.toLowerCase()}`);
          done();
          await load();
        },
        { cls: 'btn small' },
      ),
    );
    const note = h('textarea', { rows: 2, placeholder: 'Add an investigation note (kept permanently)' });
    dlg.append(
      h('h2', {}, i.title),
      h('p', {}, badge(i.severity, SEV[i.severity]), ' ', badge(i.status), ' ', h('span', { class: 'muted' }, `Opened ${fmtDate(i.createdAt)}`)),
      h('div', { class: 'row-actions' }, steps),
      h('h3', {}, 'Notes'),
      i.notes.length
        ? h(
            'ul',
            { class: 'notes' },
            i.notes.map((n) => h('li', {}, h('small', { class: 'muted' }, fmtDate(n.at)), h('p', {}, n.note))),
          )
        : h('p', { class: 'empty' }, 'No notes yet.'),
      i.status === 'CLOSED'
        ? null
        : h(
            'div',
            {},
            note,
            action(
              'Add note',
              async () => {
                await api('POST', `/security/incidents/${i.id}/notes`, { body: { note: note.value } });
                toast('Note added');
                done();
                await view(id);
              },
              { cls: 'btn small primary' },
            ),
          ),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onClick: done }, 'Close')),
    );
    document.body.append(dlg);
    dlg.showModal();
  }

  ctx.mount(root);
  await load();
}
