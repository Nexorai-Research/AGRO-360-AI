// M03 Organisation & Configuration screens (UC-036..045). One page with tabs; each tab is a small, independent section. The server enforces every rule
// (permissions, branch scope, locks, validation); this file only collects input and shows what the API answers.
import { accessSection } from './access.js';
import { api, qs } from '../api.js';
import { action, badge, confirmDialog, formDialog, h, htmlPreview, page, pctText, rowActions, searchableSelect, section, table, toast } from '../ui.js';
import { openWarehouseDashboard } from './record-dashboards.js';
import { settingsDashboard } from './setup-dashboards.js';
import { words } from '../area-models.js';
import { STATES } from '../gst-states.js';

/** A note naming the details a bill would print blank, or nothing when they are all filled. */
const billBlanks = (c) => {
  const missing = [!c.stateCode && 'state', !c.address && 'registered address', !c.contactPhone && 'phone'].filter(Boolean);
  return missing.length ? h('div', { class: 'notice-bar', role: 'note' }, h('span', {}, `Bills will print without: ${missing.join(', ')}.`)) : null;
};

const TABS = [
  ['company', 'Company'],
  ['branches', 'Branches'],
  ['warehouses', 'Warehouses'],
  ['licences', 'Licences'],
  ['years', 'Financial years'],
  ['tax', 'Tax'],
  ['numbering', 'Numbering'],
  ['print', 'Print'],
  ['payments', 'Payment modes'],
  ['general', 'General'],
  ['access', 'Access control'],
];
const STATE_KIND = {
  VALID: 'ok',
  EXPIRING: 'warn',
  EXPIRED: 'bad',
  NOT_YET_VALID: 'off',
  REVOKED: 'off',
  ACTIVE: 'ok',
  INACTIVE: 'off',
  OPEN: 'ok',
  LOCKED: 'off',
};
const split = (s) =>
  s
    ? s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];
const nz = (v) => (v === '' ? null : v);
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const isoDay = (d) => d.toISOString().slice(0, 10);

/** Every settings list gets a search box and a pager (rows per page, previous / next) even when it is short. */
const list = (columns, items, empty, name, searchPlaceholder, filters) =>
  table(columns, items, empty, { name: `settings-${name}`, pager: true, search: true, searchPlaceholder, filters });

/** A labelled dropdown for a list's filter row; `flt[key]` holds the choice so the list can redraw with it kept. */
function filterSelect(flt, key, label, options, redraw) {
  return h(
    'label',
    { class: 'inline-filter' },
    h('span', {}, label),
    h(
      'select',
      { class: 'tool-select', onChange: (e) => ((flt[key] = e.target.value), redraw()) },
      [{ value: '', label: 'All' }, ...options].map((o) => h('option', { value: o.value, selected: o.value === flt[key] || null }, o.label)),
    ),
  );
}

/** Read-only look at one record: label / value pairs and a Close button. */
function viewDialog(title, pairs) {
  const dlg = h('dialog', { class: 'modal' });
  const close = () => (dlg.close(), dlg.remove());
  dlg.append(
    h('h2', {}, title),
    h(
      'dl',
      { class: 'view-list' },
      pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v === null || v === undefined || v === '' ? '-' : v)]),
    ),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onClick: close }, 'Close')),
  );
  dlg.addEventListener('cancel', close);
  document.body.append(dlg);
  dlg.showModal();
}

/** The end of a financial year that starts on `startIso`: one year later, minus a day. */
function yearEnd(startIso) {
  const d = new Date(`${startIso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(d.getUTCDate() - 1);
  return isoDay(d);
}

/** Small live message under an input (green when fine, red when not). */
function liveNote(input, check) {
  const note = h('small', { class: 'live-hint', 'aria-live': 'polite' });
  const run = () => {
    const msg = check(input.value);
    note.textContent = msg ?? '';
    note.className = msg ? 'live-hint bad' : 'live-hint';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  };
  input.addEventListener('input', run);
  return { note, run };
}

export async function settingsPage(ctx) {
  const perms = new Set(ctx.perms ?? []);
  const root = h('div');
  const tabs = TABS.filter(([k]) => (k !== 'company' || perms.has('org.company.manage')) && (k !== 'access' || perms.has('identity.user.manage')));
  // the Dashboard is the first tab, as on the other screens, but Settings still opens on the tab it opened on before
  const first = tabs[0]?.[0];
  tabs.unshift(['dashboard', 'Dashboard']);
  let tab = sessionStorageGet('agro360.settingsTab') || first;
  if (!tabs.some(([k]) => k === tab)) tab = first;
  const body = h('div');
  const can = (p) => perms.has(p);

  let branchNames = new Map();
  const openTab = (key) => {
    if (!tabs.some(([k]) => k === key)) return;
    tab = key;
    sessionStorageSet('agro360.settingsTab', key);
    render();
  };
  const sections = {
    dashboard: () => settingsDashboard(ctx, openTab),
    access: () => accessSection(ctx),
    company: async () => {
      if (!can('org.company.manage')) return h('p', { class: 'empty' }, 'You do not have permission to view the company profile.');
      const c = await api('GET', '/settings/company');
      const inputs = {};
      const notes = {};
      const UPPER_FIELDS = new Set(['gstin', 'pan', 'stateCode', 'bankIfsc']);
      const MAXLEN = { gstin: 15, pan: 10, stateCode: 2, bankIfsc: 11, contactPhone: 11 };
      const f = (name, label, value, hint) => {
        // the state is picked from the GST list by name instead of typing its 2-digit code (AUX-157)
        inputs[name] =
          name === 'stateCode'
            ? h(
                'select',
                {},
                h('option', { value: '' }, 'Choose the state'),
                ...Object.entries(STATES).map(([code, st]) => h('option', { value: code, selected: code === value || null }, `${st} (${code})`)),
              )
            : h('input', { type: 'text', value: value ?? '', maxlength: MAXLEN[name], autocomplete: 'off' });
        if (UPPER_FIELDS.has(name)) inputs[name].addEventListener('input', () => (inputs[name].value = inputs[name].value.toUpperCase()));
        if (name === 'contactPhone') inputs[name].addEventListener('input', () => (inputs[name].value = inputs[name].value.replace(/\D/g, '').slice(0, 11)));
        notes[name] = h('small', { class: 'live-hint', 'aria-live': 'polite' });
        return h('label', { class: 'field' }, h('span', {}, label), inputs[name], hint ? h('small', {}, hint) : null, notes[name]);
      };
      // real-time checks under GSTIN, PAN, state code and IFSC
      const problems = () => {
        const gstin = inputs.gstin.value.trim();
        const pan = inputs.pan.value.trim();
        const state = inputs.stateCode.value.trim();
        const ifsc = inputs.bankIfsc.value.trim();
        const phone = inputs.contactPhone.value.trim();
        return {
          contactPhone: !phone
            ? 'Phone is required'
            : !/^\d+$/.test(phone)
              ? 'Digits only'
              : phone.length < 10
                ? `${10 - phone.length} more digit${10 - phone.length === 1 ? '' : 's'} needed (10 digits; 11 with the STD code for a landline)`
                : phone.length === 11 && !phone.startsWith('0')
                  ? 'An 11-digit landline number starts with 0 (the STD code)'
                  : null,
          gstin: !gstin
            ? null
            : gstin.length < 15
              ? `${15 - gstin.length} more character${15 - gstin.length === 1 ? '' : 's'} needed (15 in all)`
              : !GSTIN_RE.test(gstin)
                ? 'Not a valid GSTIN. Example: 27ABCDE1234F1Z5'
                : pan && gstin.slice(2, 12) !== pan
                  ? 'The GSTIN must contain the PAN (characters 3 to 12)'
                  : state && gstin.slice(0, 2) !== state
                    ? 'The first two digits of the GSTIN must match the state code'
                    : null,
          pan: pan && !PAN_RE.test(pan) ? 'Format: 5 letters, 4 digits, 1 letter. Example: ABCDE1234F' : null,
          stateCode: state && !/^[0-9]{2}$/.test(state) ? 'A 2-digit GST state code, for example 27' : null,
          bankIfsc: ifsc && !IFSC_RE.test(ifsc) ? 'Format: 4 letters, 0, then 6 letters or digits. Example: SBIN0001234' : null,
        };
      };
      // a box complains once the person has typed in it, or on Save; a saved value that is wrong says so at once
      const touched = new Set();
      const showProblems = (all = false) => {
        const p = problems();
        for (const [k, found] of Object.entries(p)) {
          const msg = all || touched.has(k) || inputs[k].value.trim() ? found : null;
          notes[k].textContent = msg ?? (inputs[k].value.trim() && k === 'gstin' ? 'Looks good' : '');
          notes[k].className = msg ? 'live-hint bad' : 'live-hint';
          inputs[k].setAttribute('aria-invalid', msg ? 'true' : 'false');
        }
        return Object.values(p).some(Boolean);
      };
      queueMicrotask(() => {
        for (const k of ['gstin', 'pan', 'stateCode', 'bankIfsc', 'contactPhone'])
          inputs[k].addEventListener('input', () => {
            touched.add(k);
            showProblems();
          });
        showProblems();
      });
      const isDirty = () => Object.entries(inputs).some(([k, el]) => el.value.trim() !== String(c[k] ?? ''));
      const group = (title, ...fields) => h('div', { class: 'form-group' }, h('h3', {}, title), h('div', { class: 'grid2' }, ...fields));
      return section(
        'Company profile',
        h('p', { class: 'muted' }, 'This identity is printed on every document. A GSTIN change applies to new documents only.'),
        // what a bill would print blank (AUX-157)
        billBlanks(c),
        group(
          'Business identity',
          f('legalName', 'Legal name', c.legalName),
          f('tradeName', 'Trade name', c.tradeName),
          f('gstin', 'GSTIN', c.gstin, '15 characters; must contain the PAN'),
          f('pan', 'PAN', c.pan, '5 letters, 4 digits, 1 letter'),
          f('stateCode', 'State code', c.stateCode),
          f('address', 'Registered address', c.address),
        ),
        group(
          'Contact',
          f('contactPhone', 'Phone *', c.contactPhone, '10 digits for a mobile; 11 digits with the STD code (starting 0) for a landline'),
          f('contactEmail', 'Email', c.contactEmail),
        ),
        group(
          'Bank details (printed at the foot of invoices)',
          f('bankName', 'Bank name', c.bankName),
          f('bankAccountHolder', 'Account holder', c.bankAccountHolder),
          f('bankAccountNumber', 'Account number', c.bankAccountNumber),
          f('bankIfsc', 'IFSC', c.bankIfsc),
        ),
        group(
          'Signatory',
          f('signatoryName', 'Authorised signatory', c.signatoryName),
          f('signatoryDesignation', 'Signatory designation', c.signatoryDesignation),
        ),
        h(
          'div',
          { class: 'form-actions' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onClick: async () => {
                if (
                  isDirty() &&
                  !(await confirmDialog('Discard changes?', 'Your unsaved edits will be replaced with the saved company profile.', 'Discard changes'))
                )
                  return;
                for (const [k, el] of Object.entries(inputs)) el.value = c[k] ?? '';
                touched.clear();
                showProblems();
              },
            },
            'Cancel',
          ),
          action(
            'Save company profile',
            async () => {
              if (showProblems(true)) throw new Error('Fix the highlighted fields before saving');
              const patch = {};
              for (const [k, el] of Object.entries(inputs)) {
                const v = el.value.trim();
                if (k === 'legalName') patch[k] = v;
                else patch[k] = nz(v);
              }
              const r = await api('PUT', '/settings/company', { version: c.version, body: patch });
              toast(r.warnings?.length ? 'Saved. The GSTIN change applies to new documents only.' : 'Company profile saved');
            },
            { cls: 'btn primary', after: render },
          ),
        ),
      );
    },

    branches: async () => {
      const rows = await api('GET', '/branches');
      const manage = can('org.branch.manage');
      return section(
        'Branches',
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => editBranch() }, 'Add branch')) : null,
        list(
          [
            {
              title: 'Branch',
              render: (b) => h('div', {}, h('strong', {}, b.name), h('div', { class: 'muted small' }, `${b.code}${b.isHeadOffice ? ' - head office' : ''}`)),
            },
            { title: 'State / GSTIN', render: (b) => `${b.stateCode ?? '-'} / ${b.gstin ?? '-'}` },
            { title: 'Phone', render: (b) => b.phone ?? '-' },
            { title: 'Opened', render: (b) => b.openingDate ?? '-' },
            { title: 'Status', render: (b) => badge(b.status, STATE_KIND[b.status]) },
            {
              heading: 'Actions',
              render: (b) =>
                h(
                  'div',
                  { class: 'row-actions' },
                  action('View', () => viewBranch(b)),
                  ...(manage
                    ? [
                        b.status === 'ACTIVE' ? action('Edit', () => editBranch(b)) : null,
                        b.status === 'ACTIVE' && !b.isHeadOffice
                          ? action(
                              'Deactivate',
                              () =>
                                reasonDialog(
                                  'Deactivate branch',
                                  'The branch disappears from the branch switcher. Stock and documents are kept.',
                                  `/branches/${b.id}:deactivate`,
                                  'Branch deactivated',
                                ),
                              { cls: 'btn small danger' },
                            )
                          : null,
                        b.status === 'INACTIVE'
                          ? action('Reactivate', () => api('POST', `/branches/${b.id}:reactivate`).then(() => toast('Branch reactivated')), { after: render })
                          : null,
                      ]
                    : []),
                ),
            },
          ],
          rows.items,
          'No branches.',
          'branches',
          'Search branch name, code or GSTIN',
        ),
      );
    },

    warehouses: async () => {
      const [branches, whs] = await Promise.all([api('GET', '/branches'), api('GET', '/warehouses')]);
      const name = new Map(branches.items.map((b) => [b.id, b.name]));
      branchNames = name;
      const manage = can('org.warehouse.manage');
      return section(
        'Warehouses (godowns)',
        h(
          'p',
          { class: 'muted' },
          'Stock is always held in a warehouse. Quarantine, damaged, in-transit, transit-loss, buffer-stock, returnable and vendor-return warehouses are never sellable. Each branch keeps at least one active sellable warehouse.',
        ),
        manage
          ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => editWarehouse(null, branches.items) }, 'Add warehouse'))
          : null,
        list(
          [
            { title: 'Warehouse', render: (w) => h('div', {}, h('strong', {}, w.name), h('div', { class: 'muted small' }, w.code)) },
            { title: 'Branch', render: (w) => name.get(w.branchId) ?? '-' },
            { title: 'Type', render: (w) => words(w.kind) },
            { title: 'Sellable', render: (w) => (w.sellable ? 'Yes' : 'No') },
            { title: 'Status', render: (w) => badge(w.status, STATE_KIND[w.status]) },
            {
              heading: 'Actions',
              render: (w) =>
                h(
                  'div',
                  { class: 'row-actions' },
                  action('View', () => viewWarehouse(w)),
                  can('inventory.view') ? action('Dashboard', () => openWarehouseDashboard(ctx, w, branchNames.get(w.branchId))) : null,
                  action('Bins', () => bins(w)),
                  manage && w.status === 'ACTIVE' ? action('Edit', () => editWarehouse(w, branches.items)) : null,
                  manage && w.status === 'ACTIVE'
                    ? action(
                        'Deactivate',
                        () =>
                          reasonDialog(
                            'Deactivate warehouse',
                            'A warehouse that holds stock cannot be deactivated.',
                            `/warehouses/${w.id}:deactivate`,
                            'Warehouse deactivated',
                          ),
                        { cls: 'btn small danger' },
                      )
                    : null,
                  manage && w.status === 'INACTIVE'
                    ? action('Reactivate', () => api('POST', `/warehouses/${w.id}:reactivate`).then(() => toast('Warehouse reactivated')), { after: render })
                    : null,
                ),
            },
          ],
          whs.items,
          'No warehouses.',
          'warehouses',
          'Search in this list…',
        ),
      );
    },

    licences: async () => {
      const [branches, lic] = await Promise.all([api('GET', '/branches'), api('GET', '/licences')]);
      const name = new Map(branches.items.map((b) => [b.id, b.name]));
      const manage = can('org.licence.manage');
      const alertDays = (await api('GET', '/settings/general').catch(() => null))?.settings?.['licence.expiring_days']?.value;
      const flt = { state: '', branchId: '' };
      const holder = h('div');
      const draw = () => {
        const items = lic.items.filter((l) => (!flt.state || l.state === flt.state) && (!flt.branchId || l.branchId === flt.branchId));
        holder.replaceChildren(
          list(
            [
              {
                title: 'Licence',
                render: (l) => h('div', {}, h('strong', {}, l.number), h('div', { class: 'muted small' }, `${words(l.licenceType)} - ${l.issuingAuthority}`)),
              },
              { title: 'Branch', render: (l) => name.get(l.branchId) ?? '-' },
              { title: 'Categories', render: (l) => l.categories.join(', ') },
              { title: 'Valid', render: (l) => `${l.validFrom} to ${l.validTo}` },
              {
                title: 'Status',
                render: (l) =>
                  h(
                    'span',
                    {},
                    badge(l.state.replace(/_/g, ' '), STATE_KIND[l.state]),
                    l.state === 'EXPIRING' ? h('div', { class: 'muted small' }, `${l.daysToExpiry} day${l.daysToExpiry === 1 ? '' : 's'} left`) : null,
                  ),
              },
              {
                heading: 'Actions',
                render: (l) =>
                  rowActions({
                    view: () => viewLicence(l, name),
                    edit: manage ? () => editLicence(l, branches.items) : null,
                    remove:
                      manage && l.recordStatus === 'ACTIVE'
                        ? () => api('PATCH', `/licences/${l.id}`, { version: l.version, body: { status: 'REVOKED' } }).then(() => toast('Licence revoked'))
                        : null,
                    what: `${l.number} will be marked revoked and can no longer be used to sell regulated products. The record stays in the register for audit.`,
                    after: render,
                  }),
              },
            ],
            items,
            'No licences match.',
            'licences',
            'Search licence number, issuing authority or category',
            [
              pick('state', 'Status', [
                { value: 'VALID', label: 'Valid' },
                { value: 'EXPIRING', label: 'Expiring soon' },
                { value: 'EXPIRED', label: 'Expired' },
                { value: 'NOT_YET_VALID', label: 'Not yet valid' },
                { value: 'REVOKED', label: 'Revoked' },
              ]),
              pick(
                'branchId',
                'Branch',
                branches.items.map((b) => ({ value: b.id, label: b.name })),
              ),
            ],
          ),
        );
      };
      const pick = (key, label, options) => filterSelect(flt, key, label, options, draw);
      draw();
      return section(
        'Agro licences',
        h(
          'p',
          { class: 'muted' },
          `Selling a regulated category needs a valid licence at the branch. A licence shows Expiring within ${alertDays ?? 'the configured number of'} days (set in the General tab).`,
        ),
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => editLicence(null, branches.items) }, 'Add licence')) : null,
        holder,
      );
    },

    years: async () => {
      const ys = await api('GET', '/financial-years');
      const manage = can('org.financial_year.manage');
      return section(
        'Financial years',
        h('p', { class: 'muted' }, 'Years cannot overlap or leave gaps. Documents must fall in an open month. Locking is permanent.'),
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => addYear(ys.items) }, 'Add next year')) : null,
        list(
          [
            { title: 'Year', render: (y) => y.label },
            { title: 'From', render: (y) => y.startDate },
            { title: 'To', render: (y) => y.endDate },
            { title: 'Status', render: (y) => badge(y.status, STATE_KIND[y.status]) },
            {
              heading: 'Actions',
              render: (y) =>
                h(
                  'div',
                  { class: 'row-actions' },
                  action('View', () =>
                    viewDialog(`Financial year ${y.label}`, [
                      ['Year', y.label],
                      ['Starts', y.startDate],
                      ['Ends', y.endDate],
                      ['Status', y.status === 'LOCKED' ? 'Locked (read only, permanent)' : 'Open'],
                    ]),
                  ),
                  action('Months', () => periods(y, manage)),
                  manage ? yearButton('Edit', y, !yearEditable(y), yearWhyNot(y, 'edit'), () => editYear(y, ys.items)) : null,
                  manage
                    ? yearButton('Delete', y, !yearDeletable(y, ys.items), yearWhyNot(y, 'delete', ys.items), () => deleteYear(y), 'btn small danger')
                    : null,
                ),
            },
          ],
          ys.items,
          'No financial years.',
          'years',
          'Search by year, e.g. 2026, or status',
        ),
      );
    },

    tax: async () => {
      const [rates, hsn, setting] = await Promise.all([api('GET', '/settings/tax-rates'), api('GET', '/settings/hsn-tax'), api('GET', '/settings/tax')]);
      const manage = can('org.tax.manage');
      return h(
        'div',
        {},
        section(
          'Tax rates',
          h(
            'p',
            { class: 'muted' },
            'Rates are never edited: a change adds a new rate with an effective date, and older documents keep the rate valid on their date. No GST percentage is pre-filled: enter the rates your tax advisor confirms.',
          ),
          manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => addRate(rates.current) }, 'Add or change a rate')) : null,
          list(
            [
              { title: 'Code', render: (r) => r.code },
              { title: 'Name', render: (r) => r.name },
              { title: 'Rate %', render: (r) => pctText(r.ratePct) },
              { title: 'Effective from', render: (r) => r.effectiveFrom },
              {
                heading: 'Actions',
                render: (r) =>
                  rowActions({
                    view: () =>
                      viewDialog(`Tax rate ${r.code}`, [
                        ['Code', r.code],
                        ['Name', r.name],
                        ['Kind', r.kind],
                        ['Rate %', pctText(r.ratePct)],
                        ['Effective from', r.effectiveFrom],
                        ['Note', r.reason],
                      ]),
                    edit: manage ? () => addRate(rates.current, r) : null,
                  }),
              },
            ],
            rates.current,
            'No rates.',
            'tax-rates',
          ),
          h(
            'details',
            {},
            h('summary', {}, `Rate history (${rates.history.length})`),
            table(
              [
                { title: 'Code', render: (r) => r.code },
                { title: 'Rate %', render: (r) => pctText(r.ratePct) },
                { title: 'From', render: (r) => r.effectiveFrom },
                { title: 'Note', render: (r) => r.reason ?? '-' },
              ],
              rates.history,
              '',
            ),
          ),
        ),
        section(
          'HSN to tax mapping',
          manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn', onClick: () => addHsn(rates.current) }, 'Map an HSN code')) : null,
          table(
            [
              { title: 'HSN', render: (m) => m.hsnCode },
              { title: 'Tax code', render: (m) => m.taxCode },
              { title: 'Effective from', render: (m) => m.effectiveFrom },
            ],
            hsn.current,
            'No HSN codes mapped.',
          ),
        ),
        section(
          'Tax settings',
          (() => {
            const comp = h('input', { type: 'checkbox', checked: setting.compositionScheme ? true : null, disabled: manage ? null : true });
            const round = h(
              'select',
              { disabled: manage ? null : true },
              [
                ['PAISA', 'To the paisa'],
                ['RUPEE', 'To the nearest rupee'],
              ].map(([v, l]) => h('option', { value: v, selected: v === setting.rounding || null }, l)),
            );
            return h(
              'div',
              {},
              h('label', { class: 'check' }, comp, h('span', {}, 'Composition dealer (issues a bill of supply instead of a tax invoice)')),
              h('label', { class: 'field' }, h('span', {}, 'Tax rounding'), round),
              manage
                ? action(
                    'Save tax settings',
                    () =>
                      api('PUT', '/settings/tax', { version: setting.version, body: { compositionScheme: comp.checked, rounding: round.value } }).then(() =>
                        toast('Tax settings saved'),
                      ),
                    { cls: 'btn primary', after: render },
                  )
                : null,
            );
          })(),
        ),
      );
    },

    numbering: async () => {
      const [branches, years] = await Promise.all([api('GET', '/branches'), api('GET', '/financial-years')]);
      const sel = { branchId: branches.items[0]?.id, fy: years.items.at(-1)?.label };
      const holder = h('div');
      const manage = can('org.numbering.manage');
      const draw = async () => {
        const s = await api('GET', `/settings/number-series${qs(sel)}`);
        holder.replaceChildren(
          list(
            [
              { title: 'Document', render: (x) => words(x.docType) },
              { title: 'Prefix', render: (x) => x.prefix },
              { title: 'Padding', render: (x) => x.padding },
              { title: 'Next number', render: (x) => x.nextExample },
              { title: 'Issued', render: (x) => x.issued },
              {
                heading: 'Actions',
                render: (x) =>
                  rowActions({
                    view: () =>
                      viewDialog(`${words(x.docType)} series (${x.fy ?? sel.fy})`, [
                        ['Prefix', x.prefix],
                        ['Digits', x.padding],
                        ['Next number', x.nextExample],
                        ['Numbers issued', x.issued],
                        ['Editable', x.issued > 0 ? 'No - numbers were issued, so the series is frozen' : 'Yes'],
                      ]),
                    edit: manage && x.issued === 0 ? () => editSeries(x, draw) : null,
                  }),
              },
            ],
            s.items,
            'No series for this branch and year.',
            'numbering',
            'Search document type or prefix',
          ),
        );
      };
      const pick = (items, key, label) => {
        const select = h(
          'select',
          { 'aria-label': key === 'branchId' ? 'Branch' : 'Financial year', onChange: (e) => ((sel[key] = e.target.value), draw()) },
          items.map((i) => h('option', { value: i[label[0]], selected: i[label[0]] === sel[key] || null }, i[label[1]])),
        );
        // many branches: type to find one instead of scrolling a long list
        return items.length > 15 ? searchableSelect(select, { placeholder: 'Search branch' }).box : select;
      };
      await draw();
      return section(
        'Document numbering',
        h(
          'p',
          { class: 'muted' },
          'Numbers are gapless and unique per branch and year. GST invoice numbers are at most 16 characters. Once a number has been issued, its prefix and counter are frozen.',
        ),
        h('div', { class: 'toolbar' }, pick(branches.items, 'branchId', ['id', 'name']), pick(years.items, 'fy', ['label', 'label'])),
        holder,
      );
    },

    print: async () => {
      const t = await api('GET', '/settings/print-templates');
      const manage = can('org.print.manage');
      const flt = { paper: '', saved: '', from: '', to: '' };
      const holder = h('div');
      const draw = () => {
        const items = t.items.filter(
          (x) =>
            (!flt.paper || x.paper === flt.paper) &&
            (!flt.saved || (flt.saved === 'DEFAULT') === Boolean(x.isDefault)) &&
            // the dates narrow to templates saved in that period; a template never saved has no date, so it drops out once a date is chosen
            (!flt.from || (x.updatedAt && x.updatedAt >= flt.from)) &&
            (!flt.to || (x.updatedAt && x.updatedAt <= flt.to)),
        );

        holder.replaceChildren(
          list(
            [
              { title: 'Document', render: (x) => words(x.docType) },
              { title: 'Paper', render: (x) => words(x.paper) },
              { title: 'Saved', render: (x) => (x.isDefault ? 'Default' : 'Customised') },
              {
                heading: 'Actions',
                render: (x) =>
                  h(
                    'span',
                    { class: 'row-actions' },
                    rowActions({
                      view: () =>
                        viewDialog(`${words(x.docType)} template`, [
                          ['Paper', words(x.paper)],
                          ['Saved', x.isDefault ? 'Default' : 'Customised'],
                          ...FLAGS.map(([k, label]) => [label, x[k] ? 'Printed' : 'Hidden']),
                          ['Terms', x.terms],
                          ['Footer', x.footer],
                        ]),
                      edit: manage ? () => editTemplate(x) : null,
                      remove: manage
                        ? () =>
                            api('POST', '/settings/print-templates:delete', { body: { docType: x.docType } }).then(() =>
                              toast('Template deleted. You can add it back with Add template.'),
                            )
                        : null,
                      what: `The ${words(x.docType)} template will be deleted from this list. Documents of this type still print with the standard default layout, and issued documents are not changed. You can add the template back later with Add template.`,
                      after: render,
                    }),
                    manage ? action('Preview', () => preview(x.docType)) : null,
                  ),
              },
            ],
            items,
            'No templates match.',
            'print',
            undefined,
            [
              pick('paper', 'Paper size', [
                { value: 'A4', label: 'A4' },
                { value: 'A5', label: 'A5' },
                { value: 'THERMAL_3IN', label: '3-inch thermal' },
                { value: 'THERMAL_2IN', label: '2-inch thermal' },
              ]),
              pick('saved', 'Saved', [
                { value: 'DEFAULT', label: 'Default' },
                { value: 'CUSTOM', label: 'Custom' },
              ]),
              dateFilter('from', 'Saved from'),
              dateFilter('to', 'Saved to'),
            ],
          ),
        );
      };
      const pick = (key, label, options) => filterSelect(flt, key, label, options, draw);
      const dateFilter = (key, label) =>
        h(
          'label',
          { class: 'inline-filter' },
          h('span', {}, label),
          h('input', {
            type: 'date',
            class: 'tool-select',
            'aria-label': label,
            value: flt[key],
            onChange: (e) => {
              flt[key] = e.target.value;
              if (flt.from && flt.to && flt.to < flt.from) toast('"Saved to" is before "Saved from"', 'err');
              draw();
            },
          }),
        );
      draw();
      return section(
        'Print templates',
        h(
          'p',
          { class: 'muted' },
          'Choose paper size and which fields print. The HSN column and licence numbers cannot be hidden on a tax invoice. Previews use sample data.',
        ),
        manage && t.removed?.length
          ? h(
              'div',
              { class: 'toolbar' },
              h(
                'button',
                {
                  class: 'btn primary',
                  onClick: () =>
                    formDialog({
                      title: 'Add template',
                      intro: 'Pick a deleted template to add back to the list. It comes back with the default layout.',
                      submitLabel: 'Add template',
                      fields: [
                        {
                          name: 'docType',
                          label: 'Document',
                          type: 'select',
                          required: true,
                          options: t.removed.map((d) => ({ value: d, label: words(d) })),
                        },
                      ],
                      submit: (v) =>
                        api('POST', '/settings/print-templates:restore', { body: { docType: v.docType } }).then(() => toast('Template added back')),
                    }).then((r) => r && render()),
                },
                'Add template',
              ),
            )
          : null,
        holder,
      );
    },

    payments: async () => {
      const m = await api('GET', '/settings/payment-modes');
      const manage = can('org.payment_mode.manage');
      // show the ledger account by its code and name (as the chart of accounts does), not by the first characters of its id; a role that may not read the chart sees the short id
      const ledgerNames = new Map();
      try {
        for (const a of (await api('GET', '/finance/accounts?active=true')).items) ledgerNames.set(a.id, `${a.code} - ${a.name}`);
      } catch {
        /* the chart of accounts is not readable for this role */
      }
      const ledgerLabel = (id) => (id ? (ledgerNames.get(id) ?? `${id.slice(0, 8)}...`) : '-');
      const flt = { enabled: '' };
      const pick = (key, label, options) => filterSelect(flt, key, label, options, draw);
      const holder = h('div');
      const draw = () => {
        const items = m.items.filter((x) => !flt.enabled || (flt.enabled === 'ON') === Boolean(x.enabled));
        holder.replaceChildren(
          list(
            [
              { title: 'Mode', render: (x) => words(x.code) },
              { title: 'Enabled', render: (x) => badge(x.enabled ? 'Enabled' : 'Off', x.enabled ? 'ok' : 'off') },
              { title: 'Ledger account', render: (x) => ledgerLabel(x.ledgerAccountId) },
              { title: 'UPI address', render: (x) => x.upiVpa ?? (x.code === 'UPI' ? 'Not set - click Edit to add' : '-') },
              {
                heading: 'Actions',
                render: (x) =>
                  h(
                    'span',
                    { class: 'row-actions' },
                    rowActions({
                      view: () =>
                        viewDialog(`${words(x.code)} payment mode`, [
                          ['Status', x.enabled ? 'Enabled' : 'Off'],
                          ['Ledger account', ledgerLabel(x.ledgerAccountId)],
                          ['UPI address', x.upiVpa],
                        ]),
                      edit: manage ? () => editMode(x) : null,
                    }),
                    manage
                      ? action(
                          x.enabled ? 'Disable' : 'Enable',
                          async () => {
                            // a mode can only be switched on once a ledger account is linked: take the person to the form that sets it
                            if (!x.enabled && !x.ledgerAccountId) {
                              toast('Link a ledger account first, then enable the mode.', 'err');
                              return editMode(x);
                            }
                            if (!x.enabled && x.code === 'UPI' && !x.upiVpa) {
                              toast('Add the UPI address (for example shop@upi) before enabling UPI.', 'err');
                              return editMode(x);
                            }
                            await api('PUT', '/settings/payment-modes', {
                              version: x.version,
                              body: { code: x.code, enabled: !x.enabled, ledgerAccountId: x.ledgerAccountId },
                            });
                            toast(x.enabled ? 'Payment mode disabled' : 'Payment mode enabled');
                          },
                          { cls: x.enabled ? 'btn small' : 'btn small primary', after: render },
                        )
                      : null,
                    rowActions({
                      remove: manage
                        ? () =>
                            api('POST', '/settings/payment-modes:delete', { body: { code: x.code } }).then(() =>
                              toast('Payment mode deleted. You can add it back with Add payment mode.'),
                            )
                        : null,
                      what: `${words(x.code)} will be deleted from this list and switched off, so it can no longer be taken at billing. Its ledger link is cleared. Payments already recorded are not changed. You can add it back later with Add payment mode.`,
                      after: render,
                    }),
                  ),
              },
            ],
            items,
            'No payment modes match.',
            'payments',
            undefined,
            [
              pick('enabled', 'Status', [
                { value: 'ON', label: 'Enabled' },
                { value: 'OFF', label: 'Off' },
              ]),
            ],
          ),
        );
      };
      draw();
      return section(
        'Payment modes',
        h(
          'p',
          { class: 'muted' },
          'A mode can only be enabled once it is linked to a ledger account from the chart of accounts. Cash and bank ledgers are listed first.',
        ),
        manage && m.removed?.length
          ? h(
              'div',
              { class: 'toolbar' },
              h(
                'button',
                {
                  class: 'btn primary',
                  onClick: () =>
                    formDialog({
                      title: 'Add payment mode',
                      intro: 'Pick a deleted payment mode to add back to the list. It comes back switched off: edit it to link a ledger account and enable it.',
                      submitLabel: 'Add payment mode',
                      fields: [
                        {
                          name: 'code',
                          label: 'Payment mode',
                          type: 'select',
                          required: true,
                          options: m.removed.map((c) => ({ value: c, label: words(c) })),
                        },
                      ],
                      submit: (v) => api('POST', '/settings/payment-modes:restore', { body: { code: v.code } }).then(() => toast('Payment mode added back')),
                    }).then((r) => r && render()),
                },
                'Add payment mode',
              ),
            )
          : null,
        holder,
      );
    },

    general: async () => {
      const p = await api('GET', '/settings/general');
      const manage = can('org.settings.manage');
      const inputs = {};
      // internal requirement codes such as (UC-134) or (UC-313, D2902-OD-01) are for the team, not for the person using the screen
      const clean = (t) => t.replace(/\s*\((?:UC|D\d)[^)]*\)/g, '').trim();
      const GROUPS = [
        ['Inventory policies', (k) => k.startsWith('inventory.')],
        ['Loyalty and billing', (k) => k.startsWith('sales.') || k.startsWith('credit.')],
        ['Licences and alerts', (k) => k.startsWith('alerts.') || k.startsWith('licence.')],
        ['Store timings', (k) => k.startsWith('business.')],
      ];
      const saveBar = h('div', { class: 'form-actions sticky-save', hidden: true });
      const markDirty = () => (saveBar.hidden = !manage);
      const fieldFor = (key, s) => {
        let el;
        let note = null;
        if (s.type === 'bool') el = h('input', { type: 'checkbox', checked: s.value ? true : null, disabled: manage ? null : true });
        else if (s.type === 'enum')
          el = h(
            'select',
            { disabled: manage ? null : true },
            ['IN_APP', 'SMS', 'EMAIL', 'WHATSAPP'].map((v) => h('option', { value: v, selected: v === s.value || null }, v.replace('_', ' '))),
          );
        else if (s.type === 'time') el = h('input', { type: 'time', step: 1800, value: s.value ?? '', disabled: manage ? null : true });
        else {
          el = h('input', { type: 'number', min: 0, step: 1, value: s.value ?? '', disabled: manage ? null : true });
          if (/_pct$/.test(key)) {
            el.min = 1;
            el.max = 100;
            const live = liveNote(el, (v) => (v !== '' && (Number(v) < 1 || Number(v) > 100) ? 'Enter a percentage from 1 to 100' : null));
            note = live.note;
          }
        }
        el.addEventListener('input', markDirty);
        el.addEventListener('change', markDirty);
        inputs[key] = { el, s };
        return h('label', { class: s.type === 'bool' ? 'check' : 'field' }, h('span', {}, clean(s.description)), el, note);
      };
      const cards = GROUPS.map(([title, test]) => {
        const keys = Object.entries(p.settings).filter(([k]) => test(k));
        return keys.length
          ? h(
              'div',
              { class: 'policy-card' },
              h('h3', {}, title),
              h(
                'div',
                { class: 'grid2' },
                keys.map(([k, s]) => fieldFor(k, s)),
              ),
            )
          : null;
      });
      const method = h(
        'select',
        { 'aria-label': 'Costing method' },
        ['WEIGHTED_AVERAGE', 'FIFO'].map((v) => h('option', { value: v, selected: v === p.costingMethod.effective || null }, words(v))),
      );
      const eff = h('input', { type: 'date', 'aria-label': 'Costing change effective from' });
      saveBar.append(
        h('span', { class: 'muted' }, 'You have unsaved changes.'),
        h('button', { type: 'button', class: 'btn', onClick: () => render() }, 'Cancel'),
        action(
          'Save policies',
          async () => {
            const settings = {};
            for (const [key, { el, s }] of Object.entries(inputs)) {
              let v;
              if (s.type === 'bool') v = el.checked;
              else if (s.type === 'int') {
                v = Number(el.value);
                if (/_pct$/.test(key) && (v < 1 || v > 100)) throw new Error('A percentage must be between 1 and 100');
              } else if (s.type === 'time') v = el.value.trim() === '' ? null : el.value.trim();
              else v = el.value;
              if (v !== s.value) settings[key] = v;
            }
            if (!Object.keys(settings).length) return toast('Nothing changed');
            await api('PUT', '/settings/general', { body: { settings } });
            toast('Policies saved');
          },
          { cls: 'btn primary', after: render },
        ),
      );
      return section(
        'General business policies',
        h('div', { class: 'policy-cards' }, cards),
        manage ? saveBar : null,
        h(
          'div',
          { class: 'policy-card' },
          h('h3', {}, 'Costing method'),
          h(
            'p',
            { class: 'muted' },
            `In force now: ${words(p.costingMethod.effective)}. It can only change at the start of a financial year, so a change is scheduled for that date.${p.costingMethod.scheduled.length ? ` Scheduled: ${p.costingMethod.scheduled.map((c) => `${words(c.method)} from ${c.effectiveFrom}`).join(', ')}.` : ''}`,
          ),
          manage
            ? h(
                'div',
                { class: 'toolbar' },
                method,
                eff,
                action(
                  'Schedule change',
                  async () => {
                    if (!eff.value) throw new Error('Pick the date the new costing method starts (the first day of a financial year)');
                    const ok = await confirmDialog(
                      'Change the costing method?',
                      `Stock will be valued by ${words(method.value)} from ${eff.value}. This changes cost of goods sold and profit from that date, and must follow your accounting and tax compliance rules. Check with your accountant before you continue.`,
                      'Schedule change',
                    );
                    if (!ok) return;
                    await api('PUT', '/settings/general', { body: { costingMethod: method.value, costingEffectiveFrom: eff.value.trim() } });
                    toast('Costing change scheduled');
                  },
                  { after: render },
                ),
              )
            : null,
        ),
      );
    },
  };

  // ---- dialogs ----------------------------------------------------------------------------------------------------------------------------
  const reasonDialog = (title, intro, path, done) =>
    formDialog({
      title,
      intro,
      fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true, hint: 'At least 10 characters' }],
      submit: async (v) => {
        await api('POST', path, { body: { reason: v.reason } });
        toast(done);
      },
    }).then((r) => r && render());

  const editBranch = (b) =>
    formDialog({
      title: b ? `Edit ${b.code}` : 'Add branch',
      fields: [
        ...(b ? [] : [{ name: 'code', label: 'Branch code', required: true, hint: '2-10 letters or digits; cannot change later' }]),
        { name: 'name', label: 'Name', required: true, value: b?.name },
        { name: 'address', label: 'Address', value: b?.address ?? '' },
        {
          name: 'stateCode',
          label: 'State code',
          value: b?.stateCode ?? '',
          hint: '2-digit GST state code, for example 27',
          attrs: { maxlength: 2, pattern: '[0-9]{2}', placeholder: 'e.g. 27' },
        },
        { name: 'gstin', label: 'GSTIN (if separately registered)', value: b?.gstin ?? '', attrs: { maxlength: 15, placeholder: 'e.g. 27ABCDE1234F1Z5' } },
        { name: 'phone', label: 'Phone', value: b?.phone ?? '' },
        {
          name: 'managerUserId',
          label: 'Manager (user id)',
          value: b?.managerUserId ?? '',
          hint: 'The login id of the manager, for example u32948',
          attrs: { placeholder: 'e.g. u32948' },
        },
        { name: 'openingDate', label: 'Opening date', type: 'date', value: b?.openingDate ?? '', attrs: { max: '2100-12-31' } },
      ],
      submit: async (v) => {
        const data = {
          name: v.name,
          address: nz(v.address),
          stateCode: nz(v.stateCode),
          gstin: nz(v.gstin),
          phone: nz(v.phone),
          managerUserId: nz(v.managerUserId),
          openingDate: nz(v.openingDate),
        };
        if (b) await api('PATCH', `/branches/${b.id}`, { version: b.version, body: data });
        else await api('POST', '/branches', { body: { code: v.code, ...data } });
        toast(b ? 'Branch updated' : 'Branch created with a default warehouse and number series');
      },
    }).then((r) => r && render());

  const viewBranch = (b) =>
    viewDialog(`${b.name} (${b.code})`, [
      ['Branch code', b.code],
      ['Name', b.name],
      ['Head office', b.isHeadOffice ? 'Yes' : 'No'],
      ['Address', b.address],
      ['State code', b.stateCode],
      ['GSTIN', b.gstin],
      ['Phone', b.phone],
      ['Manager (user id)', b.managerUserId],
      ['Opening date', b.openingDate],
      ['Status', b.status],
    ]);
  const viewWarehouse = (w) =>
    viewDialog(`${w.name} (${w.code})`, [
      ['Warehouse code', w.code],
      ['Name', w.name],
      ['Branch', branchNames.get(w.branchId)],
      ['Type', words(w.kind)],
      ['Sellable', w.sellable ? 'Yes' : 'No'],
      ['Status', w.status],
    ]);
  const viewLicence = (l, names) =>
    viewDialog(`Licence ${l.number}`, [
      ['Licence number', l.number],
      ['Type', words(l.licenceType)],
      ['Branch', names.get(l.branchId)],
      ['Issuing authority', l.issuingAuthority],
      ['Valid from', l.validFrom],
      ['Valid to', l.validTo],
      ['Categories', l.categories.join(', ')],
      ['Status', l.state.replace(/_/g, ' ')],
    ]);

  const KINDS = ['SELLABLE', 'STORE_SHELF', 'GODOWN', 'BUFFER_STOCK', 'QUARANTINE', 'DAMAGED', 'IN_TRANSIT', 'TRANSIT_LOSS', 'RETURNABLE', 'VENDOR_RETURN'].map(
    (v) => ({
      value: v,
      label: words(v),
    }),
  );
  const editWarehouse = (w, branches) =>
    formDialog({
      title: w ? `Edit ${w.code}` : 'Add warehouse',
      fields: [
        ...(w
          ? []
          : [
              {
                name: 'branchId',
                label: 'Branch',
                type: 'select',
                required: true,
                options: branches.filter((b) => b.status === 'ACTIVE').map((b) => ({ value: b.id, label: b.name })),
              },
              { name: 'code', label: 'Warehouse code', required: true },
            ]),
        { name: 'name', label: 'Name', required: true, value: w?.name },
        { name: 'kind', label: 'Type', type: 'select', options: KINDS, value: w?.kind ?? 'SELLABLE' },
      ],
      submit: async (v) => {
        if (w) await api('PATCH', `/warehouses/${w.id}`, { version: w.version, body: { name: v.name, kind: v.kind } });
        else await api('POST', '/warehouses', { body: { branchId: v.branchId, code: v.code, name: v.name, kind: v.kind } });
        toast(w ? 'Warehouse updated' : 'Warehouse created');
      },
    }).then((r) => r && render());

  async function bins(w) {
    const list = await api('GET', `/warehouses/${w.id}/bins`);
    const dlg = h('dialog', { class: 'modal wide' });
    const done = () => (dlg.close(), dlg.remove());
    dlg.append(
      h('h2', {}, `Bins - ${w.name}`),
      table(
        [
          { title: 'Label', render: (b) => b.label },
          { title: 'Rack', render: (b) => b.rack ?? '-' },
          { title: 'Shelf', render: (b) => b.shelf ?? '-' },
          { title: 'Status', render: (b) => badge(b.active ? 'Active' : 'Off', b.active ? 'ok' : 'off') },
          {
            title: '',
            render: (b) =>
              can('org.warehouse.manage')
                ? action(b.active ? 'Deactivate' : 'Activate', () =>
                    api('PATCH', `/bins/${b.id}`, { body: { active: !b.active } }).then(() => (done(), bins(w))),
                  )
                : null,
          },
        ],
        list.items,
        'No bins.',
      ),
      can('org.warehouse.manage')
        ? h(
            'button',
            {
              class: 'btn',
              onClick: () =>
                formDialog({
                  title: 'Add bin',
                  fields: [
                    { name: 'label', label: 'Label', required: true },
                    { name: 'rack', label: 'Rack' },
                    { name: 'shelf', label: 'Shelf' },
                  ],
                  submit: (v) => api('POST', `/warehouses/${w.id}/bins`, { body: { label: v.label, rack: nz(v.rack), shelf: nz(v.shelf) } }),
                }).then((r) => r && (done(), bins(w))),
            },
            'Add bin',
          )
        : null,
      h('div', { class: 'actions' }, h('button', { class: 'btn', onClick: done }, 'Close')),
    );
    document.body.append(dlg);
    dlg.showModal();
  }

  const editLicence = (l, branches) =>
    formDialog({
      title: l ? `Edit ${l.number}` : 'Add licence',
      fields: [
        ...(l
          ? []
          : [
              { name: 'branchId', label: 'Branch', type: 'select', required: true, options: branches.map((b) => ({ value: b.id, label: b.name })) },
              {
                name: 'licenceType',
                label: 'Type',
                type: 'select',
                options: ['FERTILIZER', 'PESTICIDE', 'SEED'].map((v) => ({ value: v, label: v.toLowerCase() })),
              },
              { name: 'number', label: 'Licence number', required: true, attrs: { placeholder: 'e.g. LIC-2026-001' } },
            ]),
        {
          name: 'issuingAuthority',
          label: 'Issuing authority',
          required: true,
          value: l?.issuingAuthority,
          attrs: { placeholder: 'e.g. Department of Agriculture' },
        },
        { name: 'validFrom', label: 'Valid from', type: 'date', required: true, value: l?.validFrom },
        { name: 'validTo', label: 'Valid to', type: 'date', required: true, value: l?.validTo, hint: 'Must be later than the valid-from date' },
        { name: 'categories', label: 'Permitted product categories (comma separated codes)', required: true, value: l?.categories.join(', ') },
        ...(l
          ? [
              {
                name: 'status',
                label: 'Record status',
                type: 'select',
                value: l.recordStatus,
                options: [
                  { value: 'ACTIVE', label: 'Active' },
                  { value: 'REVOKED', label: 'Revoked' },
                ],
              },
            ]
          : []),
      ],
      onOpen: ({ inputs }) => {
        const range = () => {
          const bad = inputs.validFrom.value && inputs.validTo.value && inputs.validTo.value <= inputs.validFrom.value;
          inputs.validTo.setCustomValidity(bad ? 'Valid to must be later than valid from' : '');
          inputs.validTo.setAttribute('aria-invalid', bad ? 'true' : 'false');
          if (inputs.validFrom.value) inputs.validTo.min = nextDay(inputs.validFrom.value);
          if (bad) inputs.validTo.reportValidity();
        };
        inputs.validFrom.addEventListener('change', range);
        inputs.validTo.addEventListener('change', range);
      },
      submit: async (v) => {
        if (v.validTo <= v.validFrom) throw new Error('Valid to must be later than valid from');
        const common = { issuingAuthority: v.issuingAuthority, validFrom: v.validFrom, validTo: v.validTo, categories: split(v.categories) };
        if (l) await api('PATCH', `/licences/${l.id}`, { version: l.version, body: { ...common, status: v.status } });
        else await api('POST', '/licences', { body: { branchId: v.branchId, licenceType: v.licenceType, number: v.number, ...common } });
        toast(l ? 'Licence updated' : 'Licence added');
      },
    }).then((r) => r && render());

  // Edit / Delete on a financial year: allowed only while nothing is booked in it (the server and the database enforce the same rule)
  const yearEditable = (y) => y.status === 'OPEN' && !y.inUse;
  const yearDeletable = (y, all) => yearEditable(y) && y.future && all.at(-1)?.id === y.id;
  const yearWhyNot = (y, what, all = []) => {
    if (y.status === 'LOCKED') return 'A locked year cannot be changed';
    if (y.inUse) return 'Something is booked in this year (a locked month, an issued document number, a budget or a year-end close)';
    if (what === 'delete' && !y.future) return 'A year that has already started cannot be removed';
    if (what === 'delete' && all.at(-1)?.id !== y.id) return 'Only the last year can be removed, so there is no gap between years';
    return '';
  };
  const yearButton = (label, y, disabled, why, fn, cls = 'btn small') => {
    const b = action(label, fn, { cls });
    if (disabled) {
      b.disabled = true;
      b.classList.add('is-unavailable');
      b.title = why;
      b.setAttribute('aria-label', `${label} (not available)`); // the reason is the button's title, read out with it
    }
    return b;
  };
  const editYear = (y, years) => {
    const i = years.findIndex((x) => x.id === y.id);
    const prev = years[i - 1];
    const next = years[i + 1];
    return formDialog({
      title: `Edit financial year ${y.label}`,
      intro:
        'Dates can change only while nothing is booked in the year. The months are rebuilt for the new dates. ' +
        (prev ? `The start stays the day after ${prev.label} ends. ` : '') +
        (next ? `The end stays the day before ${next.label} starts.` : ''),
      fields: [
        {
          name: 'startDate',
          label: 'Start date',
          type: 'date',
          required: true,
          value: y.startDate,
          ...(prev ? { hint: 'Fixed by the previous year', attrs: { readonly: true } } : {}),
        },
        {
          name: 'endDate',
          label: 'End date',
          type: 'date',
          required: true,
          value: y.endDate,
          ...(next ? { hint: 'Fixed by the next year', attrs: { readonly: true } } : {}),
        },
      ],
      onOpen: ({ inputs }) => {
        const note = liveNote(inputs.endDate, (v) =>
          v && inputs.startDate.value && v <= inputs.startDate.value ? 'End date must be after the start date' : null,
        );
        inputs.endDate.after(note.note);
        inputs.startDate.addEventListener('change', () => {
          if (!next && inputs.startDate.value) inputs.endDate.value = yearEnd(inputs.startDate.value);
          note.run();
        });
      },
      submit: (v) => {
        if (v.endDate <= v.startDate) throw new Error('End date must be after the start date');
        return api('PUT', `/financial-years/${y.id}`, { body: { startDate: v.startDate, endDate: v.endDate } }).then(() => toast('Financial year updated'));
      },
    }).then((r) => r && render());
  };
  const deleteYear = (y) =>
    formDialog({
      title: `Delete financial year ${y.label}`,
      intro: `${y.label} (${y.startDate} to ${y.endDate}) has not started and nothing is booked in it. Its months and unused number series are removed with it. You can add the year again later.`,
      submitLabel: 'Delete year',
      fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true, hint: 'At least 10 characters' }],
      submit: (v) => api('POST', `/financial-years/${y.id}:delete`, { body: { reason: v.reason } }).then(() => toast('Financial year deleted')),
    }).then((r) => r && render());

  const addYear = (years) => {
    const expectedStart = years.length ? nextDay(years.at(-1).endDate) : '';
    return formDialog({
      title: 'Add financial year',
      intro: 'It must start the day after the latest year ends. Picking the start date fills the end date (one year later, less a day); you can change it.',
      fields: [
        { name: 'startDate', label: 'Start date', type: 'date', required: true, value: expectedStart },
        { name: 'endDate', label: 'End date (optional)', type: 'date', value: expectedStart ? yearEnd(expectedStart) : '' },
      ],
      onOpen: ({ inputs }) => {
        let edited = false;
        const startNote = liveNote(inputs.startDate, (v) =>
          v && expectedStart && v < expectedStart
            ? `Overlaps the latest year. It must start on ${expectedStart}`
            : v && expectedStart && v > expectedStart
              ? `Leaves a gap. It must start on ${expectedStart}`
              : null,
        );
        const endNote = liveNote(inputs.endDate, (v) =>
          v && inputs.startDate.value && v <= inputs.startDate.value ? 'End date must be after the start date' : null,
        );
        inputs.startDate.after(startNote.note);
        inputs.endDate.after(endNote.note);
        inputs.endDate.addEventListener('input', () => (edited = true));
        inputs.startDate.addEventListener('change', () => {
          if (!edited) inputs.endDate.value = yearEnd(inputs.startDate.value);
          startNote.run();
          endNote.run();
        });
        startNote.run();
      },
      submit: (v) => {
        if (expectedStart && v.startDate !== expectedStart) throw new Error(`The new year must start on ${expectedStart}, the day after the latest year ends`);
        if (v.endDate && v.endDate <= v.startDate) throw new Error('End date must be after the start date');
        return api('POST', '/financial-years', { body: v.endDate ? v : { startDate: v.startDate } }).then(() =>
          toast('Financial year created with its monthly periods and number series'),
        );
      },
    }).then((r) => r && render());
  };

  async function periods(y, manage) {
    const list = await api('GET', `/financial-years/${y.id}/periods`);
    const dlg = h('dialog', { class: 'modal wide' });
    const done = () => (dlg.close(), dlg.remove());
    dlg.append(
      h('h2', {}, `Months of ${y.label}`),
      table(
        [
          { title: 'Month', render: (p) => p.label },
          { title: 'From', render: (p) => p.startDate },
          { title: 'To', render: (p) => p.endDate },
          { title: 'Status', render: (p) => badge(p.status, STATE_KIND[p.status]) },
          {
            title: '',
            render: (p) =>
              manage && p.status === 'OPEN'
                ? action(
                    'Lock',
                    () =>
                      formDialog({
                        title: `Lock ${p.label}`,
                        intro: 'Locking is permanent: nothing can be posted into this month afterwards.',
                        submitLabel: 'Lock month',
                        fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }],
                        submit: (v) => api('POST', `/accounting-periods/${p.id}:lock`, { body: { reason: v.reason } }),
                      }).then((r) => r && (done(), periods(y, manage))),
                    { cls: 'btn small danger' },
                  )
                : null,
          },
        ],
        list.items,
        'No periods.',
      ),
      h(
        'div',
        { class: 'actions' },
        manage && y.status === 'OPEN'
          ? action(
              'Lock the whole year',
              () =>
                formDialog({
                  title: `Lock ${y.label}`,
                  intro: 'Locks every month and makes the year immutable. This cannot be undone.',
                  submitLabel: 'Lock year',
                  fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }],
                  submit: (v) => api('POST', `/financial-years/${y.id}:lock`, { body: { reason: v.reason } }),
                }).then((r) => r && (done(), render())),
              { cls: 'btn danger' },
            )
          : null,
        h('button', { class: 'btn', onClick: done }, 'Close'),
      ),
    );
    document.body.append(dlg);
    dlg.showModal();
  }

  const addRate = (current, from) =>
    formDialog({
      title: from ? `Change tax rate ${from.code}` : 'Add or change a tax rate',
      intro: 'Existing rates are kept. The new rate applies to documents dated on or after its effective date.',
      fields: [
        {
          name: 'code',
          label: 'Tax code',
          required: true,
          hint: 'Reuse a code to change its rate, or a new one (e.g. GST5)',
          value: from?.code ?? '',
          attrs: { maxlength: 20 },
        },
        { name: 'name', label: 'Name', required: true, value: from?.name ?? '' },
        { name: 'kind', label: 'Kind', type: 'select', value: from?.kind, options: ['GST', 'EXEMPT', 'NIL', 'NON_GST'].map((v) => ({ value: v, label: v })) },
        {
          name: 'ratePct',
          label: 'Rate %',
          type: 'number',
          stepper: false,
          required: true,
          value: from?.ratePct ?? '',
          hint: 'Between 0 and 100',
          attrs: { min: 0, max: 100, step: 'any' },
        },
        { name: 'effectiveFrom', label: 'Effective from', type: 'date', required: true },
        { name: 'reason', label: 'Reason / notification reference' },
      ],
      onOpen: ({ inputs }) => {
        inputs.code.addEventListener('input', () => (inputs.code.value = inputs.code.value.toUpperCase()));
        const codeNote = liveNote(inputs.code, (v) => {
          const hit = current.find((r) => r.code === v.trim().toUpperCase());
          return hit ? `Code in use (${pctText(hit.ratePct)}% from ${hit.effectiveFrom}). Saving adds a new rate for this code.` : null;
        });
        codeNote.note.className = 'live-hint';
        inputs.code.after(codeNote.note);
        inputs.code.addEventListener('input', () => {
          if (codeNote.note.textContent) codeNote.note.className = 'live-hint';
          inputs.code.setAttribute('aria-invalid', 'false');
        });
        const rateNote = liveNote(inputs.ratePct, (v) => (v !== '' && (Number(v) < 0 || Number(v) > 100) ? 'A rate must be between 0 and 100' : null));
        inputs.ratePct.after(rateNote.note);
      },
      submit: (v) => {
        if (Number(v.ratePct) < 0 || Number(v.ratePct) > 100) throw new Error('A rate must be between 0 and 100');
        return api('POST', '/settings/tax-rates', {
          body: { code: v.code, name: v.name, kind: v.kind, ratePct: v.ratePct, effectiveFrom: v.effectiveFrom, reason: nz(v.reason) },
        }).then(() => toast('Rate added'));
      },
    }).then((r) => r && render());
  const addHsn = (current) =>
    formDialog({
      title: 'Map an HSN code to a tax code',
      fields: [
        { name: 'hsnCode', label: 'HSN code (4, 6 or 8 digits)', required: true },
        {
          name: 'taxCode',
          label: 'Tax code',
          type: 'select',
          required: true,
          options: current.map((r) => ({ value: r.code, label: `${r.code} (${pctText(r.ratePct)}%)` })),
        },
        { name: 'effectiveFrom', label: 'Effective from', type: 'date', required: true },
      ],
      submit: (v) => api('POST', '/settings/hsn-tax', { body: v }).then(() => toast('HSN mapped')),
    }).then((r) => r && render());

  const editSeries = (s, redraw) =>
    formDialog({
      title: `${words(s.docType)} series (${s.fy})`,
      intro: s.issued > 0 ? `${s.issued} number(s) already issued, so this series is frozen.` : 'No number has been issued yet, so you can still change it.',
      fields: [
        { name: 'prefix', label: 'Prefix', required: true, value: s.prefix, hint: 'Letters, digits, / and - only' },
        { name: 'padding', label: 'Digits', required: true, value: String(s.padding) },
        { name: 'nextNumber', label: 'Next number', required: true, value: String(s.nextNumber) },
      ],
      submitLabel: s.issued > 0 ? 'Close' : 'Save',
      submit: async (v) => {
        if (s.issued > 0) return;
        await api('PUT', '/settings/number-series', {
          body: { branchId: s.branchId, docType: s.docType, fy: s.fy, prefix: v.prefix, padding: Number(v.padding), nextNumber: Number(v.nextNumber) },
        });
        toast('Series saved');
      },
    }).then((r) => r && redraw());

  const FLAGS = [
    ['showLogo', 'Logo'],
    ['showLicenceNumbers', 'Licence numbers'],
    ['showBatch', 'Batch'],
    ['showExpiry', 'Expiry'],
    ['showHsn', 'HSN'],
    ['showTerms', 'Terms'],
    ['showUpiQr', 'UPI QR'],
  ];
  const editTemplate = (t) =>
    formDialog({
      title: `${words(t.docType)} template`,
      fields: [
        {
          name: 'paper',
          label: 'Paper',
          type: 'select',
          value: t.paper,
          options: [
            ['A4', 'A4'],
            ['A5', 'A5'],
            ['THERMAL_3IN', '3-inch thermal (80 mm)'],
            ['THERMAL_2IN', '2-inch thermal (58 mm)'],
          ].map(([value, label]) => ({ value, label })),
        },
        ...FLAGS.map(([k, label]) => ({ name: k, label: `Show ${label.toLowerCase()}`, type: 'checkbox', value: t[k] })),
        { name: 'terms', label: 'Terms and conditions', type: 'textarea', value: t.terms ?? '' },
        { name: 'footer', label: 'Footer', value: t.footer ?? '' },
      ],
      submit: (v) =>
        api('PUT', '/settings/print-templates', {
          version: t.version,
          body: { docType: t.docType, paper: v.paper, ...Object.fromEntries(FLAGS.map(([k]) => [k, v[k]])), terms: nz(v.terms), footer: nz(v.footer) },
        }).then(() => toast('Template saved')),
    }).then((r) => r && render());
  async function preview(docType) {
    const p = await api('POST', '/settings/print-templates:preview', { body: { docType } });
    const dlg = h('dialog', { class: 'modal wide' });
    const host = h('div', { class: 'preview-host' });
    dlg.append(
      h('h2', {}, `Preview - ${words(docType)} (${words(p.paper)}, ${p.widthMm} mm)`),
      host,
      h('div', { class: 'actions' }, h('button', { class: 'btn', onClick: () => (dlg.close(), dlg.remove()) }, 'Close')),
    );
    document.body.append(dlg);
    dlg.showModal();
    htmlPreview(host, p.html);
  }

  const editMode = async (m) => {
    // the ledger comes from the chart of accounts (M10): cash and bank ledgers first, then the rest; if the user may not see the chart, the id can still be typed
    let ledgers;
    try {
      const all = (await api('GET', '/finance/accounts?active=true')).items.filter((a) => a.type === 'ASSET' || a.type === 'LIABILITY');
      ledgers = [...all.filter((a) => a.cashBank), ...all.filter((a) => !a.cashBank)].map((a) => ({ value: a.id, label: `${a.code} - ${a.name}` }));
    } catch {
      ledgers = null;
    }
    return formDialog({
      title: `${words(m.code)} payment mode`,
      fields: [
        { name: 'enabled', label: 'Enabled', type: 'checkbox', value: m.enabled },
        ledgers
          ? {
              name: 'ledgerAccountId',
              label: 'Ledger account',
              type: 'select',
              value: m.ledgerAccountId ?? '',
              options: [{ value: '', label: '(none)' }, ...ledgers],
              hint: 'Required before the mode can be enabled',
            }
          : { name: 'ledgerAccountId', label: 'Ledger account id', value: m.ledgerAccountId ?? '', hint: 'Required before the mode can be enabled' },
        ...(m.code === 'UPI'
          ? [
              {
                name: 'upiVpa',
                label: 'UPI address (for the QR code)',
                value: m.upiVpa ?? '',
                hint: 'Example: shopname@okbank. Shown in the UPI address column and on the QR code.',
              },
            ]
          : []),
      ],
      submit: (v) => {
        if (m.code === 'UPI' && v.upiVpa && !/^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,31}$/.test(v.upiVpa.trim()))
          throw new Error('Enter a valid UPI address, for example shopname@okbank');
        if (m.code === 'UPI' && v.enabled && !v.upiVpa?.trim()) throw new Error('Add the UPI address before enabling UPI');
        return api('PUT', '/settings/payment-modes', {
          version: m.version,
          body: { code: m.code, enabled: v.enabled, ledgerAccountId: nz(v.ledgerAccountId), ...(m.code === 'UPI' ? { upiVpa: nz(v.upiVpa?.trim()) } : {}) },
        }).then(() => toast('Payment mode saved'));
      },
    }).then((r) => r && render());
  };

  // ---- shell ------------------------------------------------------------------------------------------------------------------------------
  async function render() {
    const bar = h(
      'div',
      { class: 'tabs', role: 'tablist' },
      tabs.map(([k, label]) =>
        h(
          'button',
          {
            class: `tab${k === tab ? ' on' : ''}`,
            role: 'tab',
            'aria-selected': k === tab ? 'true' : 'false',
            onClick: () => ((tab = k), sessionStorageSet('agro360.settingsTab', k), render()),
          },
          label,
        ),
      ),
    );
    body.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    // a role that holds org.config.view but no manage permission (cashier, stock keeper...) can look, not change: say so once instead of leaving them to hunt for buttons
    const canChange = [...perms].some((p) => /^org\.[a-z_]+\.manage$/.test(p));
    root.replaceChildren(
      page(
        'Settings',
        'Organisation and configuration for your franchise.',
        canChange ? null : h('p', { class: 'muted' }, 'You can view these settings. Only your franchise admin can change them.'),
        bar,
        body,
      ),
    );
    try {
      body.replaceChildren(await sections[tab]());
    } catch (e) {
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
    }
  }
  ctx.mount(root);
  await render();
}

function nextDay(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
function sessionStorageGet(k) {
  try {
    return sessionStorage.getItem(k);
  } catch {
    return null;
  }
}
function sessionStorageSet(k, v) {
  try {
    sessionStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
}
