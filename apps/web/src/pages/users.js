// M02 UC-027 / UC-026 / UC-031 / UC-032: franchise users, their roles and branches, and the admin security actions.
import { api, qs } from '../api.js';
import { branchLabel } from '../admin-labels.js';
import { plainText, action, badge, fmtDate, formDialog, h, liveSearch, page, place, table, toast } from '../ui.js';
import { usersDashboard } from './admin-dashboards.js';
import { viewSwitch } from './view-switch.js';

const STATUS_KIND = { ACTIVE: 'ok', PENDING_INVITE: 'warn', DEACTIVATED: 'off' };

export async function usersPage(ctx) {
  const root = h('div');
  let filter = { q: '', status: '' };
  let more = null; // cursor for the next page of users
  let loaded = [];
  let justAdded = null; // the person just created: shown at the top, highlighted, until the page is left or reloaded

  const view = viewSwitch('Users', () => load());
  const SUBTITLE = 'People who can sign in to your franchise. New users get an invitation email to set their own password.';

  async function load(cursor) {
    if (view.on)
      return root.replaceChildren(
        page(
          'Users',
          SUBTITLE,
          view.tabs(),
          view.body(() => usersDashboard(ctx, view.back)),
        ),
      );
    const [users, roles, branches] = await Promise.all([
      api('GET', `/users${qs({ ...filter, order: 'newest', limit: 50, cursor })}`),
      api('GET', '/roles'),
      api('GET', '/branches').catch(() => null), // names only: without them the column counts the branches
    ]);
    const branchName = new Map((branches?.items ?? []).map((b) => [b.id, b.name]));
    loaded = cursor ? [...loaded, ...users.items] : users.items;
    more = users.next_cursor;
    const roleName = new Map(roles.items.map((r) => [r.id, r.name]));
    const list = h(
      'div',
      {},
      table(
        [
          {
            title: 'Name',
            render: (u) =>
              h(
                'div',
                { class: 'cell-clip', title: `${u.fullName} (${u.username})` },
                h('strong', {}, plainText(u.fullName)),
                h('div', { class: 'muted small' }, u.username),
              ),
          },
          { title: 'Mobile', render: (u) => h('span', { class: 'nowrap' }, u.mobile) },
          { title: 'Roles', render: (u) => u.roleIds.map((id) => roleName.get(id) ?? '?').join(', ') || '-' },
          { title: 'Branches', render: (u) => branchLabel(u, branchName) },
          { title: 'Status', render: (u) => badge(u.status.replace('_', ' '), STATUS_KIND[u.status]) },
          { title: '', heading: 'Actions', render: (u) => rowActions(u, roles.items) },
        ],
        loaded,
        'No users match.',
        { tools: true, name: 'users', rowClass: (u) => (u.id === justAdded ? 'row-new' : '') },
      ),
      more ? h('button', { class: 'btn load-more', onClick: () => load(more) }, 'Load more users') : null, // fetches more from the server (AUX-015)
    );
    root.replaceChildren(
      page(
        'Users',
        SUBTITLE,
        view.tabs(),
        h(
          'div',
          { class: 'toolbar' },
          liveSearch({
            id: 'users',
            placeholder: 'Search name, username, mobile',
            value: filter.q,
            onSearch: (q) => ((filter.q = q), load()),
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
  // Branches come from the branch list so nobody has to type ids; if the list is not available to this role the old comma-separated box is the fallback.
  async function branchField(selected = []) {
    const list = await api('GET', '/branches').catch(() => null);
    const items = list?.items ?? list;
    if (!Array.isArray(items) || !items.length)
      return { name: 'branchIds', label: 'Branch ids (comma separated)', value: selected.join(', '), hint: 'Needed unless "all branches" is ticked.' };
    return {
      name: 'branchIds',
      label: 'Branches',
      type: 'select',
      multiple: true,
      value: selected,
      options: items.map((b) => ({ value: b.id, label: b.name })),
      hint: 'Needed unless "all branches" is ticked. Pick as many as you need.',
    };
  }
  /**
   * While "Access to all branches" is ticked the Branches box is greyed out and cannot be used (and any branches picked earlier are cleared, so none are left over); unticking gives it back at once.
   * Used as the form's onOpen. Works for the pick list and for the comma-separated fallback box.
   */
  const wireBranches = ({ inputs, rows }) => {
    const all = inputs.allBranches;
    const field = rows.branchIds;
    const control = inputs.branchIds;
    if (!all || !field || !control) return;
    const hint = field.querySelector('small');
    const hintText = hint?.textContent ?? '';
    const typed = field.querySelector('.tag-input');
    const sync = () => {
      const off = all.checked;
      field.classList.toggle('is-disabled', off);
      field.setAttribute('aria-disabled', String(off));
      control.disabled = off;
      if (typed) typed.disabled = off;
      if (off) {
        if (control.options) for (const o of control.options) o.selected = false;
        else control.value = '';
        control.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (hint) hint.textContent = off ? 'Not needed: this person can use every branch.' : hintText;
    };
    all.addEventListener('change', sync);
    sync();
  };
  const branchIdsOf = (v) =>
    Array.isArray(v.branchIds)
      ? v.branchIds
      : v.branchIds
        ? v.branchIds
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

  async function createUser(roles) {
    await formDialog({
      title: 'Add user',
      screen: 'users.create',
      onOpen: wireBranches,
      intro: 'The login name will be <username>@<your franchise code>. An invitation is emailed if you give an email address.',
      submitLabel: 'Create user',
      fields: [
        { name: 'fullName', label: 'Full name', required: true, attrs: { minlength: 2, maxlength: 120 } },
        {
          name: 'username',
          label: 'Username',
          required: true,
          hint: '3 to 40 characters: letters, numbers and . _ - @ +',
          attrs: { minlength: 3, maxlength: 40, pattern: '[A-Za-z0-9._@+\\-]{3,40}', title: 'Use 3 to 40 letters, numbers or . _ - @ +' },
        },
        {
          name: 'mobile',
          label: 'Mobile',
          required: true,
          hint: '10 digits starting 6, 7, 8 or 9. A +91 prefix or spaces are fine.',
          attrs: { type: 'tel', inputmode: 'tel', minlength: 10, maxlength: 16, title: 'A 10-digit mobile number starting 6 to 9' },
        },
        {
          name: 'email',
          label: 'Email',
          type: 'email',
          hint: 'Needed to send the invitation. Without an email the person cannot set a password or sign in.',
          attrs: { maxlength: 254, pattern: '[^@\\s]+@[^@\\s]+\\.[^@\\s]+', title: 'name@example.com' },
        },
        {
          name: 'roleIds',
          label: 'Roles',
          type: 'select',
          multiple: true,
          required: true,
          options: roleOptions(roles),
          hint: 'Pick as many roles as the person needs',
          placeholder: 'Select roles',
        },
        { name: 'allBranches', label: 'Access to all branches', type: 'checkbox' },
        await branchField(),
      ],
      submit: async (v) => {
        const created = await api('POST', '/users', {
          body: {
            fullName: v.fullName,
            username: v.username,
            mobile: v.mobile,
            email: v.email || null,
            roleIds: v.roleIds,
            allBranches: v.allBranches,
            branchIds: branchIdsOf(v),
          },
        });
        justAdded = created?.id ?? null;
        toast(
          v.email
            ? 'User created. The invitation is sent in the background.'
            : 'User created, but no email was given so no invitation was sent. Add an email so they can sign in.',
          v.email ? 'ok' : 'err',
        );
      },
    }).then((r) => r && load());
  }

  function rowActions(u, roles) {
    const wrap = h('div', { class: 'row-actions grouped' });
    const main = h('div', { class: 'ra-line' });
    // the two rare actions sit behind "More", so a row stays one line high
    const more = h('div', { class: 'ra-line' });
    wrap.append(main);
    main.append(
      action('Edit', () => edit(u, roles)),
      action('Sessions', () => sessions(u)),
    );
    if (u.status === 'DEACTIVATED')
      main.append(action('Reactivate', () => api('POST', `/users/${u.id}:reactivate`).then(() => toast('User reactivated')), { after: load }));
    else
      main.append(
        action(
          'Deactivate',
          async () => {
            await formDialog({
              title: 'Deactivate user',
              intro: `${u.fullName} will be signed out and cannot sign in again until reactivated.`,
              submitLabel: 'Deactivate',
              fields: [
                {
                  name: 'reason',
                  label: 'Reason (recorded in the audit trail)',
                  type: 'textarea',
                  required: true,
                  hint: 'At least 10 characters',
                  attrs: { minlength: 10, maxlength: 500 },
                },
              ],
              submit: async (v) => {
                await api('POST', `/users/${u.id}:deactivate`, { body: { reason: v.reason } });
                toast('User deactivated');
              },
            }).then((r) => r && load());
          },
          { cls: 'btn small danger' },
        ),
      );
    more.append(
      action('Unlock', () => reason('Unlock account', 'Clears a brute-force lockout.', `/users/${u.id}:unlock`, 'Account unlocked')),
      action('Reset 2FA', () =>
        reason('Reset two-factor authentication', 'The user must enrol their authenticator again at next sign-in.', `/users/${u.id}:reset-2fa`, '2FA reset'),
      ),
    );
    main.append(h('details', { class: 'more-actions' }, h('summary', { class: 'btn small' }, 'More'), more));
    return wrap;
  }

  async function reason(title, intro, path, done) {
    await formDialog({
      title,
      intro,
      fields: [
        {
          name: 'reason',
          label: 'Reason (recorded in the audit trail)',
          type: 'textarea',
          required: true,
          hint: 'At least 10 characters',
          attrs: { minlength: 10, maxlength: 500 },
        },
      ],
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
      onOpen: wireBranches,
      fields: [
        { name: 'fullName', label: 'Full name', value: u.fullName, required: true, attrs: { minlength: 2, maxlength: 120 } },
        {
          name: 'mobile',
          label: 'Mobile',
          value: u.mobile,
          required: true,
          hint: '10 digits starting 6, 7, 8 or 9.',
          attrs: { type: 'tel', inputmode: 'tel', minlength: 10, maxlength: 16 },
        },
        { name: 'email', label: 'Email', type: 'email', value: u.email ?? '', attrs: { maxlength: 254 } },
        { name: 'roleIds', label: 'Roles', type: 'select', multiple: true, value: u.roleIds, options: roleOptions(roles) },
        { name: 'allBranches', label: 'Access to all branches', type: 'checkbox', value: u.allBranches },
        await branchField(u.branchIds),
      ],
      submit: async (v) => {
        await api('PATCH', `/users/${u.id}`, {
          version: u.version,
          body: {
            fullName: v.fullName,
            // only a changed number is sent: an older number that no longer passes the mobile rule must not block a role or branch edit
            ...(v.mobile !== u.mobile ? { mobile: v.mobile } : {}),
            email: v.email || null,
            roleIds: v.roleIds,
            allBranches: v.allBranches,
            branchIds: branchIdsOf(v),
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
          { title: 'Location', render: (x) => place(x) },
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
