// M01 platform console: franchises (UC-001..008), plans and subscriptions (UC-010/011), entitlements (UC-422), audit viewer (UC-018).
// Visible only to platform operators; the API refuses everyone else regardless of what this file shows.
import { api, qs } from '../api.js';
import { action, badge, confirmDialog, fmtDate, formDialog, h, liveSearch, page, section, table, toast } from '../ui.js';
import { franchisesDashboard, platformAuditDashboard } from './platform-dashboards.js';
import { actionLabel } from '../admin-labels.js';
import { viewSwitch } from './view-switch.js';
import { LOOK_PERMISSION } from '../platform-ui.js';
import { STATES } from '../gst-states.js';

const STATUS_KIND = { ACTIVE: 'ok', DRAFT: 'warn', SUSPENDED: 'bad', TERMINATED: 'off' };

const METRIC_NAMES = { branchCount: 'number of branches', userCount: 'number of users', lastActivityAt: 'last activity', storageBytes: 'storage used' };
/** Day-one setup steps (the provisioners of each module) by the names people know. */
const STEP_NAMES = {
  'identity.defaults': 'Users and roles',
  'org.defaults': 'Shop and branch settings',
  'catalogue.defaults': 'Product catalogue',
  'finance.defaults': 'Accounting settings',
  'finance.structure': 'Chart of accounts',
  'customer.defaults': 'Customer settings',
};
/** An empty cell: a dash, with what is missing in the tooltip and for screen readers. */
const noValue = (why) => h('span', { class: 'no-value', title: why, 'aria-label': why }, '—');
const titleOutcome = (o) =>
  String(o ?? '').charAt(0) +
  String(o ?? '')
    .slice(1)
    .toLowerCase();
const stateName = (code) => (code ? `${STATES[code] ?? 'State'} (${code})` : '-');
const stateOptions = Object.entries(STATES)
  .sort(([a], [b]) => String(a).padStart(2, '0').localeCompare(String(b).padStart(2, '0')))
  .map(([value, label]) => ({ value: String(value).padStart(2, '0'), label: `${label} (${String(value).padStart(2, '0')})` }));

const MODULE_NAMES = {
  catalogue: 'Products',
  inventory: 'Inventory',
  procurement: 'Purchases',
  sales: 'Sales and billing',
  customer: 'Customers',
  credit: 'Credit and collections',
  finance: 'Accounts',
  compliance: 'Compliance and tax',
  hr: 'Staff and payroll',
  reporting: 'Reports',
  comms: 'Messages',
  ai: 'AI and intelligence',
  integration: 'Integrations',
};
const LIMIT_NAMES = {
  branches: 'Branches',
  users: 'Users',
  devices: 'Devices',
  skus: 'Products (SKUs)',
  invoices_per_month: 'Invoices per month',
  storage_bytes: 'Storage',
  ai_quota_units: 'AI quota',
  messages_per_month: 'Messages per month',
};
const limitText = (key, v) => {
  if (v === null || v === undefined) return 'Unlimited';
  if (key === 'storage_bytes') return v >= 1073741824 ? `${Math.round(v / 1073741824)} GB` : `${Math.round(v / 1048576)} MB`;
  return Number(v).toLocaleString('en-IN');
};
/** What a plan version includes, in words: the modules that are on and the limits. entitlements: { 'module.sales': true, 'limit.users': 25 | null }. */
function planDetails(entitlements) {
  const on = Object.entries(MODULE_NAMES)
    .filter(([k]) => entitlements[`module.${k}`] === true)
    .map(([, n]) => n);
  const off = Object.entries(MODULE_NAMES)
    .filter(([k]) => entitlements[`module.${k}`] === false)
    .map(([, n]) => n);
  const limits = Object.entries(LIMIT_NAMES)
    .filter(([k]) => `limit.${k}` in entitlements)
    .map(([k, n]) => [n, limitText(k, entitlements[`limit.${k}`])]);
  return { on, off, limits };
}
function planCard(entitlements) {
  const d = planDetails(entitlements);
  return h(
    'div',
    { class: 'plan-card' },
    h('div', {}, h('strong', {}, 'Modules included: '), d.on.length ? d.on.join(', ') : 'none'),
    d.off.length ? h('div', { class: 'muted small' }, `Not included: ${d.off.join(', ')}`) : null,
    h(
      'div',
      { class: 'plan-limits' },
      d.limits.map(([n, v]) => h('span', { class: 'plan-limit' }, h('span', { class: 'muted' }, `${n}: `), v)),
    ),
  );
}
/** The one-time login of a new franchise admin. Shown once; the password is not stored anywhere the console can read it again. */
/** One line about the owner's account: a switched-off account says so first, then what is known about the password. */
function loginState(a) {
  if (!a) return h('span', { class: 'muted' }, 'No login recorded');
  if (a.state === 'DEACTIVATED_BY_OWNER') return badge('Deactivated by the owner', 'bad');
  if (a.passwordStatus === 'CHANGED') return badge('Owner set their own password', 'ok');
  if (a.passwordStatus === 'TEMPORARY') return badge('Issued password in use', 'warn');
  return badge('Active', 'ok');
}

function showCredentials(c, franchiseName) {
  const dlg = h('dialog', { class: 'modal' });
  const done = () => (dlg.close(), dlg.remove());
  const copy = async (text, what) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast('Copy is not available here; select the text and copy it', 'err');
    }
  };
  const row = (label, value, copyLabel) =>
    h(
      'div',
      { class: 'cred-row' },
      h('div', { class: 'muted small' }, label),
      h(
        'div',
        { class: 'cred-value' },
        h('code', {}, value),
        copyLabel ? h('button', { type: 'button', class: 'btn small', onClick: () => copy(value, copyLabel) }, 'Copy') : null,
      ),
    );
  dlg.append(
    h('h2', {}, c.status !== 'READY' ? 'Login not created' : c.again ? 'Owner login' : 'Login created'),
    c.status === 'READY'
      ? h(
          'div',
          {},
          h(
            'p',
            { class: 'muted' },
            `Share these with the owner of ${franchiseName}. They sign in with the franchise login below and must choose a new password at the first sign-in.`,
          ),
          row('Login ID', c.loginId, 'Login ID'),
          row('Temporary password', c.temporaryPassword, 'Password'),
          c.again
            ? h(
                'p',
                { class: 'muted small' },
                'This is the password issued at creation. It stops being shown when the owner chooses their own. Every look is recorded in the audit trail.',
              )
            : h(
                'p',
                { class: 'form-error' },
                'Copy it before closing. You can also see it again later from the franchise list (Show) until the owner chooses their own password.',
              ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onClick: () =>
                copy(
                  `Login ID: ${c.loginId}
Temporary password: ${c.temporaryPassword}`,
                  'Login details',
                ),
            },
            'Copy both',
          ),
        )
      : h('div', {}, h('p', { class: 'form-error' }, c.reason), c.loginId ? row('Login ID (when the password is set)', c.loginId, 'Login ID') : null),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onClick: done }, 'Done')),
  );
  dlg.addEventListener('cancel', done);
  document.body.append(dlg);
  dlg.showModal();
}

export async function franchisesPage(ctx) {
  const root = h('div');
  const filter = { q: '', status: '' };

  const view = viewSwitch('Franchises', () => load(), 'Franchise summary');
  const SUBTITLE = 'Every retailer on the platform. Contact details are hidden unless you have permission to see personal details.';

  async function load() {
    if (view.on)
      return root.replaceChildren(
        page(
          'Franchises',
          SUBTITLE,
          view.tabs(),
          view.body(() => franchisesDashboard(ctx, view.back, stateName)),
        ),
      );
    const list = await api('GET', `/platform/franchises${qs({ ...filter, limit: 100 })}`);
    root.replaceChildren(
      page(
        'Franchises',
        SUBTITLE,
        view.tabs(),
        h(
          'div',
          { class: 'toolbar' },
          liveSearch({
            id: 'franchise-q',
            placeholder: 'Search name, code, id, GSTIN',
            value: filter.q,
            onSearch: async (v) => ((filter.q = v), await load()),
          }),
          h(
            'select',
            { onChange: (e) => ((filter.status = e.target.value), load()) },
            ['', 'DRAFT', 'ACTIVE', 'SUSPENDED', 'TERMINATED'].map((v) =>
              h('option', { value: v, selected: v === filter.status || null }, v || 'All statuses'),
            ),
          ),
          h('button', { class: 'btn primary', onClick: () => create() }, 'New franchise'),
        ),
        openOnRowClick(
          table(
            [
              {
                title: 'Franchise',
                render: (f) => h('div', {}, h('strong', {}, f.displayName), h('div', { class: 'muted small' }, `${f.franchiseId} / ${f.code}`)),
              },
              { title: 'Location', render: (f) => f.city ?? noValue('Not set') },
              { title: 'State', render: (f) => (f.stateCode ? stateName(f.stateCode) : noValue('Not set')) },
              {
                title: 'Contact',
                // the name and the number on their own lines, so neither runs into the other
                render: (f) =>
                  f.contact
                    ? h(
                        'div',
                        { class: 'contact-cell' },
                        h('strong', {}, f.contact.fullName ?? '-'),
                        h('div', { class: 'muted small' }, f.contact.mobile ?? ''),
                      )
                    : noValue('Not set'),
              },
              {
                title: 'Admin login',
                hint: 'The sign-in id of the franchise owner, and whether they are using the issued password, have set their own, or have switched their account off.',
                render: (f) =>
                  f.adminLogin ? h('div', { class: 'login-cell' }, h('code', {}, f.adminLogin.loginId), loginState(f.adminLogin)) : noValue('Not recorded'),
              },
              {
                title: 'Password',
                hint: 'The one-time password issued at creation, shown on request until the owner chooses their own. What an owner chooses is never visible.',
                render: (f) => passwordCell(f),
              },
              { title: 'Status', render: (f) => badge(f.status, STATUS_KIND[f.status]) },
              {
                title: '',
                render: (f) =>
                  h(
                    'span',
                    { class: 'row-actions' },
                    action('View details', () => detail(f.id)),
                    f.adminLogin?.state === 'DEACTIVATED_BY_OWNER' ? action('Activate admin', () => activateAdmin(f), { cls: 'btn small primary' }) : null,
                  ),
              },
            ],
            list.items,
            filter.q || filter.status ? 'No franchise matches this search.' : 'No franchises yet.',
          ),
        ),
        list.items.length
          ? h(
              'p',
              { class: 'muted small' },
              'A dash means nothing is recorded yet. Open the franchise: use Edit to add details, or "Issue a new login" to make a login.',
            )
          : null,
        list.unavailableMetrics?.length
          ? h('p', { class: 'muted small' }, `Not available yet in this list: ${list.unavailableMetrics.map((m) => METRIC_NAMES[m] ?? m).join(', ')}.`)
          : null,
      ),
    );
  }

  /** The password column: a Show button that opens a dialog (the password is never in the list itself). */
  function passwordCell(f) {
    const a = f.adminLogin;
    if (!a) return noValue('Not recorded');
    if (a.passwordStatus === 'CHANGED')
      return h('span', { class: 'muted small', title: 'The owner chose their own password; nobody can see it.' }, `Changed ${fmtDate(a.passwordChangedAt)}`);
    if (a.passwordStatus === 'NOT_STORED')
      return h(
        'span',
        { class: 'muted small', title: 'The password is not kept (no key is set up) or was never recorded. Use "Issue a new login".' },
        'Not kept',
      );
    return action('Show', () => showStored(f.id, f.displayName), { cls: 'btn small' });
  }

  /** Shows the login id and the issued password of one franchise (the look is audited by the server). */
  async function showStored(id, name) {
    const r = await api('GET', `/platform/franchises/${id}/admin-login`);
    if (!r.adminLogin) return toast('No login is recorded for this franchise yet. Use "Issue a new login".', 'err');
    if (r.password === null) {
      toast(
        r.adminLogin.passwordStatus === 'CHANGED'
          ? 'The owner has chosen their own password: it cannot be shown.'
          : 'The issued password is not kept for this franchise.',
        'err',
      );
      return;
    }
    showCredentials({ status: 'READY', loginId: r.adminLogin.loginId, temporaryPassword: r.password, mustChangePassword: true, again: true }, name);
  }

  async function activateAdmin(f) {
    const ok = await confirmDialog(
      'Activate the admin account?',
      `${f.displayName} - the owner switched their own account off. Activating it lets them sign in again with the same login id and password.`,
      'Activate',
    );
    if (!ok) return false;
    await api('POST', `/platform/franchises/${f.id}:activate-admin`, { body: {} });
    toast('The admin account is active again');
    await load();
    return true;
  }

  /** Adds "choose the screen look" to what the new franchise already has. */
  async function allowScreenLook(id) {
    const path = `/platform/franchises/${id}/access`;
    const { allowed } = await api('GET', path);
    await api('PUT', path, { body: { permissions: [...allowed, LOOK_PERMISSION] } });
  }

  async function create() {
    let result = null;
    let lookFailed = false;
    await formDialog({
      title: 'New franchise',
      className: 'two-column',
      intro: 'A login for the first admin is made too. The franchise starts with Administration and Settings only; add the rest in Access control.',
      submitLabel: 'Create franchise',
      fields: [
        { name: 'legalName', label: 'Legal name', required: true, section: 'Business details' },
        { name: 'displayName', label: 'Display name', required: true },
        { name: 'businessType', label: 'Business type', required: true, value: 'Agro input retailer' },
        { name: 'stateCode', label: 'State', type: 'select', required: true, value: '27', options: stateOptions },
        { name: 'city', label: 'Location (city or district)', hint: 'Where the store operates, e.g. Pune' },
        { name: 'gstin', label: 'GSTIN (optional)' },
        { name: 'code', label: 'Franchise code (optional, 3-12 letters/digits)', hint: 'Cannot be changed later' },
        { name: 'contactName', label: 'Admin full name', required: true, section: 'Admin details' },
        { name: 'contactMobile', label: 'Admin mobile', required: true },
        {
          name: 'contactEmail',
          label: 'Admin email',
          type: 'email',
          required: true,
          serverField: 'contact.email',
          hint: 'Use an email address that no other account or franchise already uses',
        },
        {
          name: 'screenLook',
          label: 'Let this franchise choose its screen look (Green or Blue)',
          type: 'checkbox',
          section: 'Screens',
          hint: 'Off: their screens stay in the Green look. You can change this later in Access control.',
        },
      ],
      submit: async (v) => {
        const body = {
          legalName: v.legalName,
          displayName: v.displayName,
          businessType: v.businessType,
          stateCode: v.stateCode,
          contact: { fullName: v.contactName, mobile: v.contactMobile, email: v.contactEmail },
        };
        if (v.gstin) body.gstin = v.gstin;
        if (v.city) body.city = v.city;
        if (v.code) body.code = v.code;
        result = await api('POST', '/platform/franchises', { body });
        // the franchise exists by now: a failure here is said, and never makes the form create it a second time
        if (v.screenLook && result.status === 'ACTIVE') await allowScreenLook(result.id).catch(() => (lookFailed = true));
      },
    });
    if (result) {
      toast(
        result.status === 'ACTIVE'
          ? `Franchise ${result.code} is active`
          : `Franchise ${result.code} created but provisioning is incomplete - open it and retry`,
        result.status === 'ACTIVE' ? 'ok' : 'err',
      );
      if (lookFailed) toast('The screen look could not be switched on. Please switch it on in Access control.', 'err');
      await load();
      if (result.adminCredentials) showCredentials(result.adminCredentials, result.displayName);
    }
  }

  async function detail(id) {
    const d = await api('GET', `/platform/franchises/${id}`);
    const dlg = h('dialog', { class: 'modal wide' });
    const done = () => {
      window.removeEventListener('hashchange', done);
      dlg.close();
      dlg.remove();
    };
    const reload = async () => (done(), await detail(id), await load());
    const dl = (pairs) =>
      h(
        'dl',
        { class: 'facts' },
        pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v ?? '-')]),
      );
    dlg.append(
      h('h2', {}, d.displayName),
      h('p', {}, badge(d.status, STATUS_KIND[d.status]), d.statusReason ? h('span', { class: 'muted' }, ` ${d.statusReason}`) : null),
      dl([
        ['Franchise id / code', `${d.franchiseId} / ${d.code}`],
        ['Legal name', d.legalName],
        ['Business type', d.businessType],
        ['Location', d.city ?? noValue('Not set')],
        ['State / GSTIN', h('span', {}, d.stateCode ? stateName(d.stateCode) : noValue('Not set'), ' / ', d.gstin ?? noValue('Not set'))],
        [
          'Admin contact',
          d.contact
            ? h(
                'span',
                { class: 'contact-lines' },
                h('span', {}, d.contact.fullName ?? '-'),
                h('span', {}, d.contact.mobile ?? ''),
                h('span', {}, d.contact.email ?? ''),
              )
            : noValue('Not set'),
        ],
        ['Created', fmtDate(d.createdAt)],
      ]),
      h('h3', {}, 'Owner login'),
      ownerLogin(d),
      h('h3', {}, 'Day-one setup'),
      table(
        [
          { title: 'Step', render: (s) => STEP_NAMES[s.key] ?? actionLabel(s.key) },
          { title: 'Status', render: (s) => badge(s.status, s.status === 'DONE' ? 'ok' : s.status === 'FAILED' ? 'bad' : 'warn') },
          { title: 'Detail', render: (s) => s.lastError ?? noValue('Nothing to report') },
        ],
        d.provisioning.steps ?? [],
        'No setup steps recorded.',
      ),
      h('h3', {}, 'What this franchise can use'),
      h('p', { class: 'muted' }, 'Which menus, pages and features the franchise and its people can see and use is set on the Access control screen.'),
      h('p', {}, h('a', { class: 'btn', href: `#/franchise-access/${d.id}` }, 'Open access control')),
      d.usage.reason ? h('p', { class: 'muted small' }, 'Branch, user, activity and storage figures are not available yet.') : null,
      h('h3', {}, 'Recent activity'),
      table(
        [
          { title: 'When', render: (a) => fmtDate(a.at) },
          { title: 'Action', render: (a) => actionLabel(a.action) },
          { title: 'Outcome', render: (a) => badge(titleOutcome(a.outcome), a.outcome === 'SUCCESS' ? 'ok' : 'bad') },
        ],
        d.recentAudit,
        'None.',
      ),
      h(
        'div',
        { class: 'row-actions detail-actions' },
        d.status === 'ACTIVE'
          ? action(
              'Suspend',
              () =>
                reasonCall(
                  `/platform/franchises/${id}:suspend`,
                  'Suspend franchise',
                  "All of this franchise's users are refused within seconds and their sessions are ended.",
                  reload,
                ),
              { cls: 'btn danger apart' },
            )
          : null,
        d.status === 'SUSPENDED'
          ? action('Reactivate', () => reasonCall(`/platform/franchises/${id}:reactivate`, 'Reactivate franchise', 'Users can sign in again.', reload))
          : null,
        d.status === 'DRAFT' || d.provisioning.status !== 'READY'
          ? action('Retry setup', () => api('POST', `/platform/franchises/${id}:reprovision`).then(() => (toast('Setup re-run'), reload())))
          : null,
        d.status !== 'TERMINATED' ? action('Edit', () => editFranchise(d, reload)) : null,
        d.status === 'ACTIVE' || d.status === 'SUSPENDED'
          ? action('Issue a new login', async () => {
              if (
                !(await confirmDialog(
                  'Issue a new login?',
                  `A new one-time password is made for the owner of ${d.displayName}. The old password stops working and the owner must choose a new one at the next sign-in.`,
                  'Issue login',
                ))
              )
                return;
              showCredentials(await api('POST', `/platform/franchises/${id}:issue-admin-login`, { body: {} }), d.displayName);
            })
          : null,
        h('button', { class: 'btn', onClick: done }, 'Close'),
      ),
    );
    document.body.append(dlg);
    dlg.showModal();
    dlg.scrollTop = 0; // focusing the first button (in the sticky bar) would otherwise scroll the title out of sight
    window.addEventListener('hashchange', done); // leaving the page (a link in the popup, Back) closes it
  }

  /** The owner's login in the detail dialog: id, account state, password status and the buttons that fit. */
  function ownerLogin(d) {
    const a = d.adminLogin;
    if (!a) return h('p', { class: 'muted' }, 'No login is recorded for this franchise. Use "Issue a new login".');
    const note =
      a.state === 'DEACTIVATED_BY_OWNER'
        ? `The owner switched their own account off on ${fmtDate(a.stateChangedAt)}. They cannot sign in until you activate it.`
        : a.passwordStatus === 'CHANGED'
          ? `The owner chose their own password on ${fmtDate(a.passwordChangedAt)}. It cannot be shown; use "Issue a new login" if they are locked out.`
          : a.passwordStatus === 'TEMPORARY'
            ? `The password issued on ${fmtDate(a.passwordIssuedAt)} is still in use. The owner must choose their own at the first sign-in.`
            : 'The issued password is not kept for this franchise.';
    return h(
      'div',
      { class: 'owner-login' },
      h('div', { class: 'owner-login-row' }, h('span', { class: 'muted small' }, 'Login id'), h('code', {}, a.loginId), loginState(a)),
      h('p', { class: 'muted small' }, note),
      h(
        'div',
        { class: 'row-actions' },
        a.passwordStatus === 'TEMPORARY' ? action('Show password', () => showStored(d.id, d.displayName)) : null,
        a.state === 'DEACTIVATED_BY_OWNER'
          ? action('Activate admin account', async () => ((await activateAdmin({ id: d.id, displayName: d.displayName })) ? reopenDetail(d.id) : null), {
              cls: 'btn small primary',
            })
          : null,
      ),
    );
  }
  async function reopenDetail(id) {
    document.querySelector('dialog.modal.wide[open]')?.remove();
    await detail(id);
  }

  async function editFranchise(d, after) {
    const r = await formDialog({
      title: `Edit ${d.displayName}`,
      className: 'two-column',
      fields: [
        { name: 'displayName', label: 'Display name', required: true, value: d.displayName },
        { name: 'legalName', label: 'Legal name', required: true, value: d.legalName ?? '' },
        { name: 'businessType', label: 'Business type', required: true, value: d.businessType ?? '' },
        { name: 'stateCode', label: 'State', type: 'select', required: true, value: d.stateCode ?? '27', options: stateOptions },
        { name: 'city', label: 'Location (city or district)', value: d.city ?? '' },
        { name: 'address', label: 'Address', value: d.address ?? '' },
        { name: 'gstin', label: 'GSTIN', value: d.gstin ?? '' },
      ],
      submit: (v) =>
        api('PATCH', `/platform/franchises/${d.id}`, {
          version: d.version,
          body: {
            displayName: v.displayName,
            legalName: v.legalName,
            businessType: v.businessType,
            stateCode: v.stateCode,
            city: v.city || null,
            address: v.address || null,
            gstin: v.gstin || null,
          },
        }),
    });
    if (r) {
      toast('Franchise saved');
      await after();
    }
  }

  async function reasonCall(path, title, intro, after) {
    const r = await formDialog({
      title,
      intro,
      fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true, hint: '10-500 characters' }],
      submit: (v) => api('POST', path, { body: { reason: v.reason } }),
    });
    if (r) {
      toast('Done');
      await after();
    }
  }

  ctx.mount(root);
  await load();
}

/** A click anywhere on a row does what the row's first button does; buttons, links and boxes in the row keep their own click. */
const openOnRowClick = (list) =>
  h(
    'div',
    {
      class: 'click-rows',
      onClick: (e) => {
        if (e.target.closest('button, a, input, label, select') || String(window.getSelection())) return;
        e.target.closest('tbody tr')?.querySelector('.row-actions button')?.click();
      },
    },
    list,
  );

export async function plansPage(ctx) {
  const root = h('div');
  async function load() {
    const plans = await api('GET', '/platform/plans');
    root.replaceChildren(
      page(
        'Plans',
        'A plan version is immutable once published; to change what a plan offers, publish a new version.',
        h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => create() }, 'New plan')),
        plans.items.length
          ? plans.items.map((p) =>
              section(
                `${p.name} (${p.code})`,
                badge(p.status, p.status === 'ACTIVE' ? 'ok' : 'off'),
                table(
                  [
                    { title: 'Version', render: (v) => `v${v.versionNo}` },
                    { title: 'Status', render: (v) => badge(v.status, v.status === 'PUBLISHED' ? 'ok' : v.status === 'DRAFT' ? 'warn' : 'off') },
                    { title: 'Includes', render: (v) => planCard(v.entitlements) },
                    { title: 'Published', render: (v) => fmtDate(v.publishedAt) },
                  ],
                  p.versions,
                  'No versions.',
                ),
              ),
            )
          : h('p', { class: 'empty' }, 'No plans yet.'),
      ),
    );
  }
  async function create() {
    await formDialog({
      title: 'New plan',
      fields: [
        { name: 'code', label: 'Plan code', required: true, hint: 'Uppercase letters/digits' },
        { name: 'name', label: 'Plan name', required: true },
      ],
      submit: (v) => api('POST', '/platform/plans', { body: v }).then(() => toast('Plan created (add and publish a version via the API for now)')),
    }).then((r) => r && load());
  }
  ctx.mount(root);
  await load();
}

/** The platform actions offered by the audit filter (what the list already shows is added to them). */
const AUDIT_ACTIONS = [
  'create',
  'update',
  'activate',
  'suspend',
  'reactivate',
  'terminate',
  'reprovision',
  'access.update',
  'admin_credentials',
  'admin_password_viewed',
  'admin_password_changed',
  'admin_activated',
  'admin_deactivated',
  'provision.step',
]
  .map((a) => `platform.franchise.${a}`)
  .concat(
    [
      'plan.create',
      'plan.retire',
      'plan.version.create',
      'plan.version.update',
      'plan.version.publish',
      'plan.version.retire',
      'subscription.assign',
      'support.request',
      'support.approve',
      'support.deny',
      'support.use',
      'support.end',
      'support.revoke',
      'data.export',
      'branding.set',
      'announcement.create',
      'announcement.published',
      'announcement.withdrawn',
    ].map((a) => `platform.${a}`),
  );

export async function auditPage(ctx) {
  const root = h('div');
  const filter = { action: '', franchiseId: '' };
  const view = viewSwitch('Events', () => load(), 'Audit summary');
  const SUBTITLE = 'Every platform action: who, what, when and the outcome. Read-only.';
  /** One filter of the audit list as a drop-down of [value, label]; the chosen value stays selected. */
  const auditSelect = (key, label, all, options) =>
    h(
      'select',
      { 'aria-label': label, onChange: (e) => ((filter[key] = e.target.value), load()) },
      [['', all], ...options.sort((x, y) => x[1].localeCompare(y[1]))].map(([value, text]) =>
        h('option', { value, selected: value === filter[key] || null }, text),
      ),
    );
  async function load() {
    if (view.on)
      return root.replaceChildren(
        page(
          'Audit trail',
          SUBTITLE,
          view.tabs(),
          view.body(() => platformAuditDashboard(ctx, view.back)),
        ),
      );
    const [a, known] = await Promise.all([
      api('GET', `/platform/audit${qs({ ...filter, limit: 100 })}`),
      api('GET', '/platform/franchises?limit=100').catch(() => null), // names only
    ]);
    const franchiseName = new Map((known?.items ?? []).map((f) => [f.id, f.displayName]));
    const target = (x) => franchiseName.get(x.targetId) ?? `${x.targetType}${x.targetId ? ` ${x.targetId.slice(0, 8)}` : ''}`;
    root.replaceChildren(
      page(
        'Audit trail',
        SUBTITLE,
        view.tabs(),
        h(
          'div',
          { class: 'toolbar' },
          auditSelect(
            'action',
            'Action',
            'All actions',
            [...new Set([...AUDIT_ACTIONS, ...a.items.map((x) => x.action)])].map((c) => [c, actionLabel(c)]),
          ),
          auditSelect(
            'franchiseId',
            'Franchise',
            'All franchises',
            (known?.items ?? []).map((f) => [f.id, `${f.displayName} (${f.code})`]),
          ),
        ),
        table(
          [
            { title: 'When', hint: 'Time the platform action happened.', render: (x) => fmtDate(x.at) },
            {
              title: 'Action',
              hint: 'The event or operation that was run.',
              render: (x) => actionLabel(x.action),
            },
            {
              title: 'Target',
              hint: 'The franchise the action was done to; for other records, the type and the start of the id.',
              render: target,
            },
            {
              title: 'Actor',
              hint: 'Who ran the action: the user id of the person, or "system" for a background job.',
              render: (x) => (x.actorId ? (x.actorId === ctx.userSub ? 'You' : x.actorId.slice(0, 8)) : 'system'),
            },
            {
              title: 'Outcome',
              hint: 'How it ended: Success, or Failed / Denied when it was refused.',
              render: (x) => badge(titleOutcome(x.outcome), x.outcome === 'SUCCESS' ? 'ok' : 'bad'),
            },
          ],
          a.items,
          'No audit events match.',
          { tools: true, name: 'platform-audit' },
        ),
        h(
          'details',
          { class: 'legend' },
          h('summary', {}, 'What do these columns mean?'),
          h(
            'dl',
            { class: 'facts' },
            [
              ['When', 'Time the platform action happened.'],
              ['Action', 'The event or operation that was run, for example Franchise suspend.'],
              ['Target', 'The franchise, plan or other record the action was done to.'],
              ['Actor', 'Who ran it: the user id of the person, or "system" for a background job.'],
              ['Outcome', 'How it ended: Success, or Failed / Denied when it was refused.'],
            ].flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
          ),
        ),
      ),
    );
  }
  ctx.mount(root);
  await load();
}
