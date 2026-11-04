// M02 UC-027 / UC-026 / UC-031 / UC-032: franchise users, their roles and branches, and the admin security actions.
import { api, qs } from '../api.js';
import { action, badge, fmtDate, formDialog, h, page, table, toast } from '../ui.js';

const STATUS_KIND = { ACTIVE: 'ok', PENDING_INVITE: 'warn', DEACTIVATED: 'off' };

export async function usersPage(ctx) {
  const root = h('div');
  let filter = { q: '', status: '' };
  let more = null; // cursor for the next page of users
  let loaded = [];

  async function load(cursor) {
    const [users, roles] = await Promise.all([api('GET', `/users${qs({ ...filter, limit: 50, cursor })}`), api('GET', '/roles')]);
    loaded = cursor ? [...loaded, ...users.items] : users.items;
    more = users.next_cursor;
    const roleName = new Map(roles.items.map((r) => [r.id, r.name]));
    const list = h(
      'div',
      {},
      table(
        [
          { title: 'Name', render: (u) => h('div', {}, h('strong', {}, u.fullName), h('div', { class: 'muted small' }, u.username)) },
          { title: 'Mobile', render: (u) => u.mobile },
          { title: 'Roles', render: (u) => u.roleIds.map((id) => roleName.get(id) ?? '?').join(', ') || '-' },
          { title: 'Branches', render: (u) => (u.allBranches ? 'All branches' : u.branchIds.length ? `${u.branchIds.length} assigned` : 'None (no access)') },
          { title: 'Status', render: (u) => badge(u.status.replace('_', ' '), STATUS_KIND[u.status]) },
          { title: '', render: (u) => rowActions(u, roles.items) },
        ],
        loaded,
        'No users match.',
        { tools: true, name: 'users' },
      ),
      more ? h('button', { class: 'btn', onClick: () => load(more) }, 'Load more') : null,
    );
    root.replaceChildren(
      page(
        'Users',
        'People who can sign in to your franchise. New users get an invitation email to set their own password.',
        h(
          'div',
          { class: 'toolbar' },
          h('input', {
            type: 'search',
            placeholder: 'Search name, username, mobile',
            value: filter.q,
            onChange: (e) => ((filter.q = e.target.value.trim()), load()),
          }),
          h(
            'select',
            { onChange: (e) => ((filter.status = e.target.value), load()) },
            [
              ['', 'All statuses'],
              ['ACTIVE', 'Active'],
              ['PENDING_INVITE', 'Pending invite'],
              ['DEACTIVATED', 'Deactivated'],
            ].map(([v, l]) => h('option', { value: v, selected: v === filter.status || null }, l)),
          ),
          h('button', { class: 'btn primary', onClick: () => createUser(roles.items) }, 'Add user'),
        ),
        list,
      ),
    );
  }

  const roleOptions = (roles) => roles.map((r) => ({ value: r.id, label: r.name }));

  async function createUser(roles) {
    await formDialog({
      title: 'Add user',
      screen: 'users.create',
      intro: 'The login name will be <username>@<your franchise code>. An invitation is emailed if you give an email address.',
      submitLabel: 'Create user',
      fields: [
        { name: 'fullName', label: 'Full name', required: true },
        { name: 'username', label: 'Username', required: true, hint: 'Letters, digits, dot, dash, underscore' },
        { name: 'mobile', label: 'Mobile (10 digits)', required: true },
        { name: 'email', label: 'Email', type: 'email' },
        {
          name: 'roleIds',
          label: 'Roles',
          type: 'select',
          multiple: true,
          required: true,
          options: roleOptions(roles),
          hint: 'Hold Ctrl / Cmd to pick more than one',
        },
        { name: 'allBranches', label: 'Access to all branches', type: 'checkbox' },
        { name: 'branchIds', label: 'Branch ids (comma separated)', hint: 'Needed unless "all branches" is ticked. Branch management arrives with M03.' },
      ],
      submit: async (v) => {
        await api('POST', '/users', {
          body: {
            fullName: v.fullName,
            username: v.username,
            mobile: v.mobile,
            email: v.email || null,
            roleIds: v.roleIds,
            allBranches: v.allBranches,
            branchIds: v.branchIds
              ? v.branchIds
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
          },
        });
        toast('User created. The invitation is sent in the background.');
      },
    }).then((r) => r && load());
  }

  function rowActions(u, roles) {
    const wrap = h('div', { class: 'row-actions' });
    wrap.append(
      action('Edit', () => edit(u, roles)),
      action('Sessions', () => sessions(u)),
    );
    if (u.status === 'DEACTIVATED')
      wrap.append(action('Reactivate', () => api('POST', `/users/${u.id}:reactivate`).then(() => toast('User reactivated')), { after: load }));
    else
      wrap.append(
        action(
          'Deactivate',
          async () => {
            await formDialog({
              title: 'Deactivate user',
              intro: `${u.fullName} will be signed out and cannot sign in again until reactivated.`,
              submitLabel: 'Deactivate',
              fields: [{ name: 'reason', label: 'Reason (recorded in the audit trail)', type: 'textarea', required: true, hint: 'At least 10 characters' }],
              submit: async (v) => {
                await api('POST', `/users/${u.id}:deactivate`, { body: { reason: v.reason } });
                toast('User deactivated');
              },
            }).then((r) => r && load());
          },
          { cls: 'btn small danger' },
        ),
      );
    wrap.append(
      action('Unlock', () => reason('Unlock account', 'Clears a brute-force lockout.', `/users/${u.id}:unlock`, 'Account unlocked')),
      action('Reset 2FA', () =>
        reason('Reset two-factor authentication', 'The user must enrol their authenticator again at next sign-in.', `/users/${u.id}:reset-2fa`, '2FA reset'),
      ),
    );
    return wrap;
  }

  async function reason(title, intro, path, done) {
    await formDialog({
      title,
      intro,
      fields: [{ name: 'reason', label: 'Reason (recorded in the audit trail)', type: 'textarea', required: true, hint: 'At least 10 characters' }],
      submit: async (v) => {
        await api('POST', path, { body: { reason: v.reason } });
        toast(done);
      },
    });
  }

  async function edit(u, roles) {
    await formDialog({
      title: `Edit ${u.username}`,
      screen: 'users.edit',
      fields: [
        { name: 'fullName', label: 'Full name', value: u.fullName, required: true },
        { name: 'email', label: 'Email', type: 'email', value: u.email ?? '' },
        { name: 'roleIds', label: 'Roles', type: 'select', multiple: true, value: u.roleIds, options: roleOptions(roles) },
        { name: 'allBranches', label: 'Access to all branches', type: 'checkbox', value: u.allBranches },
        { name: 'branchIds', label: 'Branch ids (comma separated)', value: u.branchIds.join(', ') },
      ],
      submit: async (v) => {
        await api('PATCH', `/users/${u.id}`, {
          version: u.version,
          body: {
            fullName: v.fullName,
            email: v.email || null,
            roleIds: v.roleIds,
            allBranches: v.allBranches,
            branchIds: v.branchIds
              ? v.branchIds
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
          },
        });
        toast('User updated');
      },
    }).then((r) => r && load());
  }

  async function sessions(u) {
    const s = await api('GET', `/users/${u.id}/sessions`);
    const dlg = h('dialog', { class: 'modal wide' });
    const body = () =>
      table(
        [
          { title: 'Started', render: (x) => fmtDate(x.startedAt) },
          { title: 'Last active', render: (x) => fmtDate(x.lastAccessAt) },
          { title: 'IP (masked)', render: (x) => x.ip ?? '-' },
          { title: 'Browser', render: (x) => x.browser ?? '-' },
          {
            title: '',
            render: (x) =>
              action('Sign out', async () => {
                await api('DELETE', `/users/${u.id}/sessions/${x.id}`);
                toast('Session ended');
                dlg.close();
                dlg.remove();
                await sessions(u);
              }),
          },
        ],
        s.items,
        'No active sessions.',
      );
    dlg.append(
      h('h2', {}, `Sessions - ${u.fullName}`),
      body(),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onClick: () => (dlg.close(), dlg.remove()) }, 'Close')),
    );
    document.body.append(dlg);
    dlg.showModal();
  }

  ctx.mount(root);
  await load();
}
