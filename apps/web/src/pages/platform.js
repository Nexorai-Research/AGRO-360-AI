// M01 platform console: franchises (UC-001..008), plans and subscriptions (UC-010/011), entitlements (UC-422), audit viewer (UC-018).
// Visible only to platform operators; the API refuses everyone else regardless of what this file shows.
import { api, qs } from '../api.js';
import { action, badge, confirmDialog, fmtDate, formDialog, h, liveSearch, page, section, table, toast } from '../ui.js';

const STATUS_KIND = { ACTIVE: 'ok', DRAFT: 'warn', SUSPENDED: 'bad', TERMINATED: 'off' };

// GST state codes (the two digits of a GSTIN) with their names: the table shows the name, the forms pick from this list.
const STATES = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  10: 'Bihar',
  11: 'Sikkim',
  12: 'Arunachal Pradesh',
  13: 'Nagaland',
  14: 'Manipur',
  15: 'Mizoram',
  16: 'Tripura',
  17: 'Meghalaya',
  18: 'Assam',
  19: 'West Bengal',
  20: 'Jharkhand',
  21: 'Odisha',
  22: 'Chhattisgarh',
  23: 'Madhya Pradesh',
  24: 'Gujarat',
  26: 'Dadra and Nagar Haveli and Daman and Diu',
  27: 'Maharashtra',
  29: 'Karnataka',
  30: 'Goa',
  31: 'Lakshadweep',
  32: 'Kerala',
  33: 'Tamil Nadu',
  34: 'Puducherry',
  35: 'Andaman and Nicobar Islands',
  36: 'Telangana',
  37: 'Andhra Pradesh',
  38: 'Ladakh',
};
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
const planLine = (entitlements) => {
  const d = planDetails(entitlements);
  const users = d.limits.find(([n]) => n === 'Users')?.[1];
  return `${d.on.length} modules${users ? `, ${users} users` : ''}`;
};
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

  async function load() {
    const list = await api('GET', `/platform/franchises${qs({ ...filter, limit: 100 })}`);
    root.replaceChildren(
      page(
        'Franchises',
        'Every retailer on the platform. Contact details are masked unless you hold the PII permission.',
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
        table(
          [
            {
              title: 'Franchise',
              render: (f) => h('div', {}, h('strong', {}, f.displayName), h('div', { class: 'muted small' }, `${f.franchiseId} / ${f.code}`)),
            },
            { title: 'Plan', render: (f) => (f.plan ? `${f.plan.code} v${f.plan.versionNo}` : 'None') },
            { title: 'Location', render: (f) => f.city ?? h('span', { class: 'muted' }, 'Not set') },
            { title: 'State', render: (f) => stateName(f.stateCode) },
            {
              title: 'Contact',
              // the name and the number on their own lines, so neither runs into the other
              render: (f) =>
                f.contact
                  ? h('div', { class: 'contact-cell' }, h('strong', {}, f.contact.fullName ?? '-'), h('div', { class: 'muted small' }, f.contact.mobile ?? ''))
                  : '-',
            },
            {
              title: 'Admin login',
              hint: 'The sign-in id of the franchise owner, and whether they are using the issued password, have set their own, or have switched their account off.',
              render: (f) =>
                f.adminLogin
                  ? h('div', { class: 'login-cell' }, h('code', {}, f.adminLogin.loginId), loginState(f.adminLogin))
                  : h('span', { class: 'muted' }, 'Not recorded'),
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
                  action('Open', () => detail(f.id)),
                  f.adminLogin?.state === 'DEACTIVATED_BY_OWNER' ? action('Activate admin', () => activateAdmin(f), { cls: 'btn small primary' }) : null,
                ),
            },
          ],
          list.items,
          'No franchises yet.',
        ),
        list.unavailableMetrics?.length
          ? h('p', { class: 'muted small' }, `Not yet reported (the owning modules are not built): ${list.unavailableMetrics.join(', ')}.`)
          : null,
      ),
    );
  }

  /** The password column: a Show button that opens a dialog (the password is never in the list itself). */
  function passwordCell(f) {
    const a = f.adminLogin;
    if (!a) return h('span', { class: 'muted' }, '-');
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

  async function create() {
    const plans = await api('GET', '/platform/plans');
    const published = plans.items.flatMap((p) => p.versions.filter((v) => v.status === 'PUBLISHED').map((v) => ({ plan: p, v })));
    const versions = published.map(({ plan, v }) => ({ value: v.id, label: `${plan.name} v${v.versionNo} - ${planLine(v.entitlements)}` }));
    if (!versions.length) return toast('Publish a plan version first (Plans).', 'err');
    let result = null;
    await formDialog({
      title: 'New franchise',
      intro:
        'Creates the franchise and its day-one defaults, and a login for the first admin: a login ID and a one-time password are shown once when it is done.',
      submitLabel: 'Create franchise',
      onOpen: ({ inputs, rows }) => planHint(inputs.planVersionId, rows.planVersionId, published),
      fields: [
        { name: 'legalName', label: 'Legal name', required: true },
        { name: 'displayName', label: 'Display name', required: true },
        { name: 'businessType', label: 'Business type', required: true, value: 'Agro input retailer' },
        { name: 'stateCode', label: 'State', type: 'select', required: true, value: '27', options: stateOptions },
        { name: 'city', label: 'Location (city or district)', hint: 'Where the store operates, e.g. Pune' },
        { name: 'gstin', label: 'GSTIN (optional)' },
        { name: 'code', label: 'Franchise code (optional, 3-12 letters/digits)', hint: 'Cannot be changed later' },
        { name: 'planVersionId', label: 'Plan', type: 'select', options: versions, required: true, hint: 'What the plan includes is shown below the list' },
        { name: 'contactName', label: 'Admin full name', required: true },
        { name: 'contactMobile', label: 'Admin mobile', required: true },
        { name: 'contactEmail', label: 'Admin email', type: 'email', required: true },
      ],
      submit: async (v) => {
        const body = {
          legalName: v.legalName,
          displayName: v.displayName,
          businessType: v.businessType,
          stateCode: v.stateCode,
          planVersionId: v.planVersionId,
          contact: { fullName: v.contactName, mobile: v.contactMobile, email: v.contactEmail },
        };
        if (v.gstin) body.gstin = v.gstin;
        if (v.city) body.city = v.city;
        if (v.code) body.code = v.code;
        result = await api('POST', '/platform/franchises', { body });
      },
    });
    if (result) {
      toast(
        result.status === 'ACTIVE'
          ? `Franchise ${result.code} is active`
          : `Franchise ${result.code} created but provisioning is incomplete - open it and retry`,
        result.status === 'ACTIVE' ? 'ok' : 'err',
      );
      await load();
      if (result.adminCredentials) showCredentials(result.adminCredentials, result.displayName);
    }
  }

  /** Under a plan list: what the chosen version includes (modules and limits). */
  function planHint(select, row, published) {
    const box = h('div', { class: 'plan-hint' });
    row.append(box);
    const update = () => {
      const x = published.find((p) => p.v.id === select.value);
      box.replaceChildren(x ? planCard(x.v.entitlements) : '');
    };
    select.addEventListener('change', update);
    update();
  }

  async function detail(id) {
    const d = await api('GET', `/platform/franchises/${id}`);
    const dlg = h('dialog', { class: 'modal wide' });
    const done = () => (dlg.close(), dlg.remove());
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
        ['Location', d.city ?? 'Not set'],
        ['State / GSTIN', `${stateName(d.stateCode)} / ${d.gstin ?? '-'}`],
        ['Plan', d.subscription ? `${d.subscription.planCode} v${d.subscription.versionNo} (from ${fmtDate(d.subscription.effectiveFrom)})` : 'None'],
        ['Admin contact', d.contact ? `${d.contact.fullName ?? '-'} ${d.contact.mobile ?? ''} ${d.contact.email ?? ''}` : '-'],
        ['Created', fmtDate(d.createdAt)],
      ]),
      h('h3', {}, 'Owner login'),
      ownerLogin(d),
      h('h3', {}, 'Day-one setup'),
      table(
        [
          { title: 'Step', render: (s) => s.key },
          { title: 'Status', render: (s) => badge(s.status, s.status === 'DONE' ? 'ok' : s.status === 'FAILED' ? 'bad' : 'warn') },
          { title: 'Detail', render: (s) => s.lastError ?? '-' },
        ],
        d.provisioning.steps ?? [],
        'No setup steps recorded.',
      ),
      h('h3', {}, 'Entitlements'),
      table(
        [
          { title: 'Key', render: (e) => e.key },
          {
            title: 'Value',
            render: (e) => (e.kind === 'LIMIT' ? (e.limit === null || e.limit === undefined ? 'Unlimited' : String(e.limit)) : e.enabled ? 'Enabled' : 'Off'),
          },
          { title: 'Source', render: (e) => e.source ?? '-' },
        ],
        d.entitlements,
        'No entitlements (everything is denied).',
      ),
      h('p', { class: 'muted small' }, d.usage.reason),
      h('h3', {}, 'Recent activity'),
      table(
        [
          { title: 'When', render: (a) => fmtDate(a.at) },
          { title: 'Action', render: (a) => a.action },
          { title: 'Outcome', render: (a) => a.outcome },
        ],
        d.recentAudit,
        'None.',
      ),
      h(
        'div',
        { class: 'row-actions' },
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
              { cls: 'btn danger' },
            )
          : null,
        d.status === 'SUSPENDED'
          ? action('Reactivate', () => reasonCall(`/platform/franchises/${id}:reactivate`, 'Reactivate franchise', 'Users can sign in again.', reload))
          : null,
        d.status === 'DRAFT' || d.provisioning.status !== 'READY'
          ? action('Retry setup', () => api('POST', `/platform/franchises/${id}:reprovision`).then(() => (toast('Setup re-run'), reload())))
          : null,
        d.status === 'ACTIVE' || d.status === 'SUSPENDED' ? action('Change plan', () => changePlan(id, reload)) : null,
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

  async function changePlan(id, after) {
    const plans = await api('GET', '/platform/plans');
    const published = plans.items.flatMap((p) => p.versions.filter((v) => v.status === 'PUBLISHED').map((v) => ({ plan: p, v })));
    const versions = published.map(({ plan, v }) => ({ value: v.id, label: `${plan.name} v${v.versionNo} - ${planLine(v.entitlements)}` }));
    const r = await formDialog({
      title: 'Change plan',
      onOpen: ({ inputs, rows }) => planHint(inputs.planVersionId, rows.planVersionId, published),
      fields: [
        { name: 'planVersionId', label: 'New plan version', type: 'select', options: versions, required: true },
        { name: 'reason', label: 'Reason', type: 'textarea', required: true, hint: '10-500 characters' },
      ],
      submit: (v) => api('PUT', `/platform/franchises/${id}/subscription`, { body: { planVersionId: v.planVersionId, reason: v.reason } }),
    });
    if (r) {
      toast('Plan changed');
      await after();
    }
  }

  ctx.mount(root);
  await load();
}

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

export async function auditPage(ctx) {
  const root = h('div');
  const filter = { action: '', franchiseId: '' };
  async function load() {
    const a = await api('GET', `/platform/audit${qs({ ...filter, limit: 100 })}`);
    root.replaceChildren(
      page(
        'Audit trail',
        'Every platform action: who, what, when and the outcome. Read-only.',
        h(
          'div',
          { class: 'toolbar' },
          liveSearch({
            id: 'platform-audit-action',
            placeholder: 'Action, e.g. platform.franchise.suspend',
            value: filter.action,
            onSearch: async (v) => ((filter.action = v), await load()),
          }),
          liveSearch({
            id: 'platform-audit-franchise',
            placeholder: 'Franchise uuid',
            value: filter.franchiseId,
            onSearch: async (v) => ((filter.franchiseId = v), await load()),
          }),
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
              ['Action', 'The event or operation that was run, for example platform.franchise.suspend.'],
              ['Target', 'The franchise, plan or other record the action was done to.'],
              ['Actor', 'Who ran it: the user id of the person, or "system" for a background job.'],
              ['Outcome', 'How it ended: Success, or Failed / Denied when it was refused.'],
            ].flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
          ),
        ),
        table(
          [
            { title: 'When', hint: 'Time the platform action happened.', render: (x) => fmtDate(x.at) },
            {
              title: 'Action',
              hint: 'The event or operation that was run, for example platform.franchise.suspend.',
              render: (x) => x.action,
            },
            {
              title: 'Target',
              hint: 'The franchise, plan or other record the action was done to (its type and the start of its id).',
              render: (x) => `${x.targetType}${x.targetId ? ` ${x.targetId.slice(0, 8)}` : ''}`,
            },
            {
              title: 'Actor',
              hint: 'Who ran the action: the user id of the person, or "system" for a background job.',
              render: (x) => (x.actorId ? x.actorId.slice(0, 8) : 'system'),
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
      ),
    );
  }
  ctx.mount(root);
  await load();
}
