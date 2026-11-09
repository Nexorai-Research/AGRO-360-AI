// M03 Organisation & Configuration screens (UC-036..045). One page with tabs; each tab is a small, independent section. The server enforces every rule
// (permissions, branch scope, locks, validation); this file only collects input and shows what the API answers.
import { api, qs } from '../api.js';
import { action, badge, formDialog, h, htmlPreview, page, section, table, toast } from '../ui.js';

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

export async function settingsPage(ctx) {
  const perms = new Set(ctx.perms ?? []);
  const root = h('div');
  let tab = sessionStorageGet('agro360.settingsTab') || 'company';
  if (!TABS.some(([k]) => k === tab)) tab = 'company';
  const body = h('div');
  const can = (p) => perms.has(p);

  const sections = {
    company: async () => {
      if (!can('org.company.manage')) return h('p', { class: 'empty' }, 'You do not have permission to view the company profile.');
      const c = await api('GET', '/settings/company');
      const inputs = {};
      const f = (name, label, value, hint) => {
        inputs[name] = h('input', { type: 'text', value: value ?? '' });
        return h('label', { class: 'field' }, h('span', {}, label), inputs[name], hint ? h('small', {}, hint) : null);
      };
      return section(
        'Company profile',
        h(
          'p',
          { class: 'muted' },
          'This identity is printed on every document. A GSTIN change applies to new documents only. Logo upload is pending the storage decision.',
        ),
        h(
          'div',
          { class: 'grid2' },
          f('legalName', 'Legal name', c.legalName),
          f('tradeName', 'Trade name', c.tradeName),
          f('gstin', 'GSTIN', c.gstin, '15 characters; must contain the PAN'),
          f('pan', 'PAN', c.pan, '5 letters, 4 digits, 1 letter'),
          f('stateCode', 'State code', c.stateCode),
          f('address', 'Registered address', c.address),
          f('contactPhone', 'Phone', c.contactPhone),
          f('contactEmail', 'Email', c.contactEmail),
          f('bankName', 'Bank name (invoice footer)', c.bankName),
          f('bankAccountHolder', 'Account holder', c.bankAccountHolder),
          f('bankAccountNumber', 'Account number', c.bankAccountNumber),
          f('bankIfsc', 'IFSC', c.bankIfsc),
          f('signatoryName', 'Authorised signatory', c.signatoryName),
          f('signatoryDesignation', 'Signatory designation', c.signatoryDesignation),
        ),
        action(
          'Save company profile',
          async () => {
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
      );
    },

    branches: async () => {
      const list = await api('GET', '/branches');
      const manage = can('org.branch.manage');
      return section(
        'Branches',
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => editBranch() }, 'Add branch')) : null,
        table(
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
              title: '',
              render: (b) =>
                manage
                  ? h(
                      'div',
                      { class: 'row-actions' },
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
                    )
                  : null,
            },
          ],
          list.items,
          'No branches.',
        ),
      );
    },

    warehouses: async () => {
      const [branches, whs] = await Promise.all([api('GET', '/branches'), api('GET', '/warehouses')]);
      const name = new Map(branches.items.map((b) => [b.id, b.name]));
      const manage = can('org.warehouse.manage');
      return section(
        'Warehouses (godowns)',
        h(
          'p',
          { class: 'muted' },
          'Stock is always held in a warehouse. Quarantine, damaged, in-transit and vendor-return warehouses are never sellable. Each branch keeps at least one active sellable warehouse.',
        ),
        manage
          ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => editWarehouse(null, branches.items) }, 'Add warehouse'))
          : null,
        table(
          [
            { title: 'Warehouse', render: (w) => h('div', {}, h('strong', {}, w.name), h('div', { class: 'muted small' }, w.code)) },
            { title: 'Branch', render: (w) => name.get(w.branchId) ?? '-' },
            { title: 'Type', render: (w) => w.kind.replace(/_/g, ' ').toLowerCase() },
            { title: 'Sellable', render: (w) => (w.sellable ? 'Yes' : 'No') },
            { title: 'Status', render: (w) => badge(w.status, STATE_KIND[w.status]) },
            {
              title: '',
              render: (w) =>
                h(
                  'div',
                  { class: 'row-actions' },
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
        ),
      );
    },

    licences: async () => {
      const [branches, lic] = await Promise.all([api('GET', '/branches'), api('GET', '/licences')]);
      const name = new Map(branches.items.map((b) => [b.id, b.name]));
      const manage = can('org.licence.manage');
      return section(
        'Agro licences',
        h(
          'p',
          { class: 'muted' },
          'Selling a regulated category needs a valid licence at the branch. A licence shows Expiring within the configured number of days (General tab).',
        ),
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => editLicence(null, branches.items) }, 'Add licence')) : null,
        table(
          [
            {
              title: 'Licence',
              render: (l) =>
                h('div', {}, h('strong', {}, l.number), h('div', { class: 'muted small' }, `${l.licenceType.toLowerCase()} - ${l.issuingAuthority}`)),
            },
            { title: 'Branch', render: (l) => name.get(l.branchId) ?? '-' },
            { title: 'Categories', render: (l) => l.categories.join(', ') },
            { title: 'Valid', render: (l) => `${l.validFrom} to ${l.validTo}` },
            { title: 'Status', render: (l) => badge(l.state.replace(/_/g, ' '), STATE_KIND[l.state]) },
            { title: '', render: (l) => (manage ? action('Edit', () => editLicence(l, branches.items)) : null) },
          ],
          lic.items,
          'No licences recorded.',
        ),
      );
    },

    years: async () => {
      const ys = await api('GET', '/financial-years');
      const manage = can('org.financial_year.manage');
      return section(
        'Financial years',
        h('p', { class: 'muted' }, 'Years cannot overlap or leave gaps. Documents must fall in an open month. Locking is permanent.'),
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => addYear(ys.items) }, 'Add next year')) : null,
        table(
          [
            { title: 'Year', render: (y) => y.label },
            { title: 'From', render: (y) => y.startDate },
            { title: 'To', render: (y) => y.endDate },
            { title: 'Status', render: (y) => badge(y.status, STATE_KIND[y.status]) },
            { title: '', render: (y) => action('Months', () => periods(y, manage)) },
          ],
          ys.items,
          'No financial years.',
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
          table(
            [
              { title: 'Code', render: (r) => r.code },
              { title: 'Name', render: (r) => r.name },
              { title: 'Rate %', render: (r) => r.ratePct },
              { title: 'Effective from', render: (r) => r.effectiveFrom },
            ],
            rates.current,
            'No rates.',
          ),
          h(
            'details',
            {},
            h('summary', {}, `Rate history (${rates.history.length})`),
            table(
              [
                { title: 'Code', render: (r) => r.code },
                { title: 'Rate %', render: (r) => r.ratePct },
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
          table(
            [
              { title: 'Document', render: (x) => x.docType.replace(/_/g, ' ').toLowerCase() },
              { title: 'Prefix', render: (x) => x.prefix },
              { title: 'Padding', render: (x) => x.padding },
              { title: 'Next number', render: (x) => x.nextExample },
              { title: 'Issued', render: (x) => x.issued },
              { title: '', render: (x) => (manage ? action(x.issued > 0 ? 'View' : 'Edit', () => editSeries(x, draw)) : null) },
            ],
            s.items,
            'No series for this branch and year.',
          ),
        );
      };
      const pick = (items, key, label) =>
        h(
          'select',
          { onChange: (e) => ((sel[key] = e.target.value), draw()) },
          items.map((i) => h('option', { value: i[label[0]], selected: i[label[0]] === sel[key] || null }, i[label[1]])),
        );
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
      return section(
        'Print templates',
        h(
          'p',
          { class: 'muted' },
          'Choose paper size and which fields print. The HSN column and licence numbers cannot be hidden on a tax invoice. Previews use sample data.',
        ),
        table(
          [
            { title: 'Document', render: (x) => x.docType.replace(/_/g, ' ').toLowerCase() },
            { title: 'Paper', render: (x) => x.paper.replace(/_/g, ' ').toLowerCase() },
            { title: 'Saved', render: (x) => (x.isDefault ? 'Default' : 'Customised') },
            {
              title: '',
              render: (x) =>
                h(
                  'div',
                  { class: 'row-actions' },
                  manage ? action('Edit', () => editTemplate(x)) : null,
                  manage ? action('Preview', () => preview(x.docType)) : null,
                ),
            },
          ],
          t.items,
          'No templates.',
        ),
      );
    },

    payments: async () => {
      const m = await api('GET', '/settings/payment-modes');
      const manage = can('org.payment_mode.manage');
      return section(
        'Payment modes',
        h(
          'p',
          { class: 'muted' },
          'A mode can only be enabled once it is linked to a ledger account from the chart of accounts. Cash and bank ledgers are listed first.',
        ),
        table(
          [
            { title: 'Mode', render: (x) => x.code.replace(/_/g, ' ').toLowerCase() },
            { title: 'Enabled', render: (x) => badge(x.enabled ? 'Enabled' : 'Off', x.enabled ? 'ok' : 'off') },
            { title: 'Ledger account', render: (x) => (x.ledgerAccountId ? x.ledgerAccountId.slice(0, 8) : '-') },
            { title: 'UPI address', render: (x) => x.upiVpa ?? '-' },
            { title: '', render: (x) => (manage ? action('Edit', () => editMode(x)) : null) },
          ],
          m.items,
          'No payment modes.',
        ),
      );
    },

    general: async () => {
      const p = await api('GET', '/settings/general');
      const manage = can('org.settings.manage');
      const inputs = {};
      const rows = Object.entries(p.settings).map(([key, s]) => {
        let el;
        if (s.type === 'bool') el = h('input', { type: 'checkbox', checked: s.value ? true : null, disabled: manage ? null : true });
        else if (s.type === 'enum')
          el = h(
            'select',
            { disabled: manage ? null : true },
            ['IN_APP', 'SMS', 'EMAIL', 'WHATSAPP'].map((v) => h('option', { value: v, selected: v === s.value || null }, v)),
          );
        else el = h('input', { type: 'text', value: s.value ?? '', disabled: manage ? null : true, placeholder: s.type === 'time' ? 'HH:MM' : '' });
        inputs[key] = { el, s };
        return h(
          'label',
          { class: s.type === 'bool' ? 'check' : 'field' },
          h('span', {}, s.description),
          el,
          s.specifiedBySource ? null : h('small', {}, 'Default proposed - not specified in the requirements; confirm with the business owner'),
        );
      });
      const method = h(
        'select',
        {},
        ['WEIGHTED_AVERAGE', 'FIFO'].map((v) =>
          h('option', { value: v, selected: v === p.costingMethod.effective || null }, v.replace('_', ' ').toLowerCase()),
        ),
      );
      const eff = h('input', { type: 'text', placeholder: 'First day of the next financial year, YYYY-MM-DD' });
      return section(
        'General business policies',
        h('div', { class: 'grid2' }, rows),
        manage
          ? action(
              'Save policies',
              async () => {
                const settings = {};
                for (const [key, { el, s }] of Object.entries(inputs)) {
                  let v;
                  if (s.type === 'bool') v = el.checked;
                  else if (s.type === 'int') v = Number(el.value);
                  else if (s.type === 'time') v = el.value.trim() === '' ? null : el.value.trim();
                  else v = el.value;
                  if (v !== s.value) settings[key] = v;
                }
                if (!Object.keys(settings).length) return toast('Nothing changed');
                await api('PUT', '/settings/general', { body: { settings } });
                toast('Policies saved');
              },
              { cls: 'btn primary', after: render },
            )
          : null,
        h('h3', {}, 'Costing method'),
        h(
          'p',
          { class: 'muted' },
          `In force now: ${p.costingMethod.effective.replace('_', ' ').toLowerCase()}. It can only change at the start of a financial year, so a change is scheduled for that date.${p.costingMethod.scheduled.length ? ` Scheduled: ${p.costingMethod.scheduled.map((c) => `${c.method.replace('_', ' ').toLowerCase()} from ${c.effectiveFrom}`).join(', ')}.` : ''}`,
        ),
        manage
          ? h(
              'div',
              { class: 'toolbar' },
              method,
              eff,
              action(
                'Schedule change',
                () =>
                  api('PUT', '/settings/general', { body: { costingMethod: method.value, costingEffectiveFrom: eff.value.trim() } }).then(() =>
                    toast('Costing change scheduled'),
                  ),
                { after: render },
              ),
            )
          : null,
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
        { name: 'stateCode', label: 'State code', value: b?.stateCode ?? '' },
        { name: 'gstin', label: 'GSTIN (if separately registered)', value: b?.gstin ?? '' },
        { name: 'phone', label: 'Phone', value: b?.phone ?? '' },
        { name: 'managerUserId', label: 'Manager (user id)', value: b?.managerUserId ?? '' },
        { name: 'openingDate', label: 'Opening date (YYYY-MM-DD)', value: b?.openingDate ?? '' },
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

  const KINDS = ['SELLABLE', 'STORE_SHELF', 'GODOWN', 'QUARANTINE', 'DAMAGED', 'IN_TRANSIT', 'VENDOR_RETURN'].map((v) => ({
    value: v,
    label: v.replace(/_/g, ' ').toLowerCase(),
  }));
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
              { name: 'number', label: 'Licence number', required: true },
            ]),
        { name: 'issuingAuthority', label: 'Issuing authority', required: true, value: l?.issuingAuthority },
        { name: 'validFrom', label: 'Valid from (YYYY-MM-DD)', required: true, value: l?.validFrom },
        { name: 'validTo', label: 'Valid to (YYYY-MM-DD)', required: true, value: l?.validTo },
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
      submit: async (v) => {
        const common = { issuingAuthority: v.issuingAuthority, validFrom: v.validFrom, validTo: v.validTo, categories: split(v.categories) };
        if (l) await api('PATCH', `/licences/${l.id}`, { version: l.version, body: { ...common, status: v.status } });
        else await api('POST', '/licences', { body: { branchId: v.branchId, licenceType: v.licenceType, number: v.number, ...common } });
        toast(l ? 'Licence updated' : 'Licence added');
      },
    }).then((r) => r && render());

  const addYear = (years) =>
    formDialog({
      title: 'Add financial year',
      intro: 'It must start the day after the latest year ends. The end date defaults to one year later.',
      fields: [
        { name: 'startDate', label: 'Start date (YYYY-MM-DD)', required: true, value: years.length ? nextDay(years.at(-1).endDate) : '' },
        { name: 'endDate', label: 'End date (optional)' },
      ],
      submit: (v) =>
        api('POST', '/financial-years', { body: v.endDate ? v : { startDate: v.startDate } }).then(() =>
          toast('Financial year created with its monthly periods and number series'),
        ),
    }).then((r) => r && render());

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

  const addRate = (current) =>
    formDialog({
      title: 'Add or change a tax rate',
      intro: 'Existing rates are kept. The new rate applies to documents dated on or after its effective date.',
      fields: [
        { name: 'code', label: 'Tax code', required: true, hint: 'Reuse a code to change its rate, or a new one (e.g. GST5)', value: '' },
        { name: 'name', label: 'Name', required: true },
        { name: 'kind', label: 'Kind', type: 'select', options: ['GST', 'EXEMPT', 'NIL', 'NON_GST'].map((v) => ({ value: v, label: v })) },
        { name: 'ratePct', label: 'Rate %', required: true, value: '' },
        { name: 'effectiveFrom', label: 'Effective from (YYYY-MM-DD)', required: true },
        { name: 'reason', label: 'Reason / notification reference' },
      ],
      submit: (v) =>
        api('POST', '/settings/tax-rates', {
          body: { code: v.code, name: v.name, kind: v.kind, ratePct: v.ratePct, effectiveFrom: v.effectiveFrom, reason: nz(v.reason) },
        }).then(() => toast('Rate added')),
    }).then((r) => (void current, r && render()));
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
          options: current.map((r) => ({ value: r.code, label: `${r.code} (${r.ratePct}%)` })),
        },
        { name: 'effectiveFrom', label: 'Effective from (YYYY-MM-DD)', required: true },
      ],
      submit: (v) => api('POST', '/settings/hsn-tax', { body: v }).then(() => toast('HSN mapped')),
    }).then((r) => r && render());

  const editSeries = (s, redraw) =>
    formDialog({
      title: `${s.docType.replace(/_/g, ' ').toLowerCase()} series (${s.fy})`,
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
      title: `${t.docType.replace(/_/g, ' ').toLowerCase()} template`,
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
      h('h2', {}, `Preview - ${docType.replace(/_/g, ' ').toLowerCase()} (${p.paper.replace(/_/g, ' ').toLowerCase()}, ${p.widthMm} mm)`),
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
      title: `${m.code.replace(/_/g, ' ').toLowerCase()} payment mode`,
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
        ...(m.code === 'UPI' ? [{ name: 'upiVpa', label: 'UPI address (for the QR code)', value: m.upiVpa ?? '' }] : []),
      ],
      submit: (v) =>
        api('PUT', '/settings/payment-modes', {
          version: m.version,
          body: { code: m.code, enabled: v.enabled, ledgerAccountId: nz(v.ledgerAccountId), ...(m.code === 'UPI' ? { upiVpa: nz(v.upiVpa) } : {}) },
        }).then(() => toast('Payment mode saved')),
    }).then((r) => r && render());
  };

  // ---- shell ------------------------------------------------------------------------------------------------------------------------------
  async function render() {
    const bar = h(
      'div',
      { class: 'tabs', role: 'tablist' },
      TABS.map(([k, label]) =>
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
    root.replaceChildren(page('Settings', 'Organisation and configuration for your franchise.', bar, body));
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
