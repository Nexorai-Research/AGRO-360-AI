// M11 Compliance & Tax, GST side: GSTR-1 / GSTR-3B / HSN summary, input credit (register, GSTR-2B import, reconciliation, blocked credit), reverse charge and TDS / TCS.
// Every figure comes from the API (built from the sales and purchase registers); nothing here is a return filed with the portal. The agri-compliance screens are in compliance-agri.js.
import { complianceDashboard } from './compliance-dashboard.js';
import { api, qs } from '../api.js';
import { action, badge, confirmDialog, formDialog, h, pctText, section, table, toast, filteredTable, rowBtns, viewDialog } from '../ui.js';
import { tabbed } from './crm-admin.js';
import { agriTabs } from './compliance-agri.js';
import {
  amt,
  ask,
  dateRange,
  facts,
  localDay,
  money,
  modal,
  periodView,
  plain,
  post,
  printButton,
  put,
  saveText,
  st,
  textOrNull,
  thisMonth,
} from './compliance-ui.js';

// GSTR-1 reconciliation checks in words (AUX-185)
const GSTR_CHECKS = {
  'taxable-equals-register': 'Taxable value in the return matches the sales register',
  'tax-equals-register': 'Tax in the return matches the sales register',
};

const TAX_COLS = [
  { title: 'Rate %', render: (r) => r.rate },
  { title: 'Taxable', render: (r) => amt(r.taxable) },
  { title: 'IGST', render: (r) => amt(r.igst) },
  { title: 'CGST', render: (r) => amt(r.cgst) },
  { title: 'SGST', render: (r) => amt(r.sgst) },
];

export async function compliancePage(ctx) {
  const can = (p) => ctx.perms.includes(p);

  // ---- UC-201 GSTR-1 -------------------------------------------------------------------------------------------------------------------------------------
  const gstr1Tab = async () => {
    let sec = 'b2b';
    const render = async (period) => {
      const g = await api('GET', `/gst/gstr1${qs({ period })}`);
      const host = h('div');
      const S = g.sections;
      const tabs = {
        b2b: [
          'B2B',
          () =>
            table(
              [
                { title: 'GSTIN', render: (r) => r.ctin },
                { title: 'Customer', render: (r) => r.name ?? '' },
                { title: 'Invoices', render: (r) => r.invoices.length },
                { title: 'Value', render: (r) => amt(r.invoices.reduce((a, i) => a + Number(i.value), 0)) },
              ],
              S.b2b,
              'No business-to-business invoices.',
              { tools: false },
            ),
        ],
        b2cl: [
          'B2C large',
          () =>
            table(
              [
                { title: 'Invoice', render: (r) => r.number },
                { title: 'Date', render: (r) => r.date },
                { title: 'Place', render: (r) => r.pos ?? '' },
                { title: 'Value', render: (r) => amt(r.value) },
              ],
              S.b2cl,
              'None.',
              { tools: false },
            ),
        ],
        b2cs: [
          'B2C small',
          () =>
            table([{ title: 'Supply', render: (r) => plain(r.supply) }, { title: 'Place', render: (r) => r.pos ?? '' }, ...TAX_COLS], S.b2cs, 'None.', {
              tools: false,
            }),
        ],
        cdn: [
          'Credit notes',
          () =>
            table(
              [
                { title: 'GSTIN', render: (r) => r.ctin },
                { title: 'Note', render: (r) => r.number },
                { title: 'Invoice', render: (r) => r.invoiceNumber },
                { title: 'Value', render: (r) => amt(r.value) },
              ],
              [...S.cdnr.flatMap((c) => c.notes.map((n) => ({ ...n, ctin: c.ctin }))), ...S.cdnur.map((n) => ({ ...n, ctin: '(unregistered)' }))],
              'No credit notes.',
              { tools: false },
            ),
        ],
        exempt: [
          'Exempt / nil',
          () =>
            table(
              [
                { title: 'Supply', render: (r) => plain(r.supply) },
                { title: 'Registered', render: (r) => (r.registered ? 'yes' : 'no') },
                { title: 'Taxable', render: (r) => amt(r.taxable) },
              ],
              S.exempt,
              'None.',
              { tools: false },
            ),
        ],
        hsn: [
          'HSN',
          () =>
            table(
              [
                { title: 'HSN', render: (r) => r.hsn },
                { title: 'UQC', render: (r) => r.uqc },
                { title: 'Description', render: (r) => r.description },
                { title: 'Qty', render: (r) => r.qty },
                ...TAX_COLS,
              ],
              S.hsn,
              'None.',
              { tools: false },
            ),
        ],
        docs: [
          'Documents',
          () =>
            table(
              [
                { title: 'Kind', render: (r) => plain(r.kind) },
                { title: 'From', render: (r) => r.from },
                { title: 'To', render: (r) => r.to },
                { title: 'Total', render: (r) => r.total },
                { title: 'Cancelled', render: (r) => r.cancelled },
                { title: 'Net', render: (r) => r.net },
              ],
              S.docs,
              'None.',
              { tools: false },
            ),
        ],
        amend: [
          'Amendments',
          () =>
            table(
              [
                { title: 'Document', render: (r) => r.number },
                { title: 'Change', render: (r) => plain(r.change) },
                { title: 'Before', render: (r) => (r.before ? amt(r.before) : '') },
                { title: 'After', render: (r) => (r.after ? amt(r.after) : '') },
              ],
              S.amendments,
              'Nothing changed since the last snapshot.',
              { tools: false },
            ),
        ],
      };
      const bar = h('div', { class: 'tabs', role: 'tablist' });
      const draw = () => {
        bar.replaceChildren(
          ...Object.entries(tabs).map(([k, [label]]) => h('button', { class: `tab${k === sec ? ' on' : ''}`, onClick: () => ((sec = k), draw()) }, label)),
        );
        put(host, tabs[sec][1]());
      };
      draw();
      const dl = (format) => async () => {
        const f = await api('GET', `/gst/gstr1/export${qs({ period, format })}`);
        saveText(f.fileName, f.mimeType, f.content);
      };
      return h(
        'div',
        {},
        h(
          'p',
          {},
          `Net outward supplies: ${money(g.summary.taxable)} taxable, tax ${money(g.summary.tax)} (${g.summary.invoices} invoices, ${g.summary.notes} credit notes).`,
        ),
        g.snapshot
          ? h(
              'p',
              { class: 'muted' },
              `Frozen snapshot v${g.snapshot.version} (${g.snapshot.createdAt.slice(0, 10)}). Documents changed since then are listed under Amendments.`,
            )
          : h('p', { class: 'muted' }, 'Not frozen yet.'),
        ...g.checks.map((c) =>
          h(
            'p',
            { class: c.ok ? 'muted' : 'form-error' },
            // the check in words, not its code (AUX-185)
            `${c.ok ? '✓' : '✗ Does not match:'} ${GSTR_CHECKS[c.key] ?? plain(c.key)} (register ${money(c.expected)}, return ${money(c.actual)})`,
          ),
        ),
        g.warnings.length ? section('Warnings', h('ul', {}, ...g.warnings.map((w) => h('li', {}, w.message)))) : null,
        h(
          'div',
          { class: 'toolbar' },
          can('compliance.gst.snapshot')
            ? action('Freeze snapshot', async () => {
                const ack = g.warnings.length
                  ? await confirmDialog('Warnings present', `${g.warnings.length} warning(s) will be frozen with the data. Continue?`, 'Freeze anyway')
                  : true;
                if (!ack) return;
                await post('/gst/gstr1/snapshot', { period, acknowledgeWarnings: g.warnings.length > 0 }, 'Snapshot frozen');
                return reload();
              })
            : null,
          action('Download JSON', dl('json')),
          action('Download CSV', dl('csv'), { cls: 'btn small tool' }),
          printButton(),
        ),
        h(
          'p',
          { class: 'muted' },
          'JSON follows the offline tool structure; check it against the currently published schema before use. Filing happens outside this system.',
        ),
        bar,
        host,
      );
    };
    const v = periodView(render);
    const reload = () => v.reload();
    return v.el;
  };

  // ---- UC-202 GSTR-3B -------------------------------------------------------------------------------------------------------------------------------------
  const gstr3bTab = async () => {
    const render = async (period) => {
      const g = await api('GET', `/gst/gstr3b${qs({ period })}`);
      const row = (label, v) => ({ label, igst: v.igst, cgst: v.cgst, sgst: v.sgst });
      const rows = [
        row(`Outward taxable (taxable ${money(g.outward.taxable)})`, g.outward),
        row(`Reverse charge (taxable ${money(g.reverseCharge.taxable)})`, g.reverseCharge),
        row('Input credit available', g.itc.eligible),
        row('Credit reversed (debit notes)', g.itc.reversed),
        row('Blocked, not claimed', g.itc.blocked),
        row('Net input credit', g.itc.net),
        row('Liability', g.liability),
        row('Payable after credit', g.payable),
        row('Credit carried forward', g.creditCarried),
      ];
      return h(
        'div',
        {},
        h(
          'p',
          { class: g.matchesGstr1 ? 'muted' : 'form-error' },
          g.matchesGstr1 ? 'Outward side agrees with GSTR-1.' : 'GSTR-1 section checks do not hold: fix those first.',
        ),
        table(
          [
            { title: 'Head', render: (r) => r.label },
            { title: 'IGST', render: (r) => amt(r.igst) },
            { title: 'CGST', render: (r) => amt(r.cgst) },
            { title: 'SGST', render: (r) => amt(r.sgst) },
          ],
          rows,
          '',
          { tools: false },
        ),
        h('p', {}, `Exempt / nil supplies: ${money(g.exempt.taxable)}. Total payable: ${money(g.payable.total)}`),
        ...g.notes.map((n) => h('p', { class: 'muted' }, n)),
        h(
          'div',
          { class: 'toolbar' },
          g.snapshot ? h('span', { class: 'muted' }, `Snapshot v${g.snapshot.version} frozen. `) : null,
          can('compliance.gst.snapshot') ? action('Freeze snapshot', () => post('/gst/gstr3b/snapshot', { period }, 'Snapshot frozen').then(reload)) : null,
          action(
            'Download CSV',
            async () => {
              const f = await api('GET', `/gst/gstr3b${qs({ period, format: 'csv' })}`).catch(() => null);
              if (f?.content) saveText(f.fileName, f.mimeType, f.content);
              else toast('Use Print to save this page.');
            },
            { cls: 'btn small tool' },
          ),
          printButton(),
        ),
      );
    };
    const v = periodView(render);
    const reload = () => v.reload();
    return v.el;
  };

  // ---- UC-203 HSN summary ---------------------------------------------------------------------------------------------------------------------------------
  const hsnTab = async () => {
    const host = h('div');
    // neither date can be in the future and From can never be after To; each calendar is brought to the middle of the screen so it opens downward
    const range = dateRange({ from: `${thisMonth()}-01`, to: localDay(), onChange: () => go() });
    const { from, to } = range;
    const viewHsn = (x) =>
      viewDialog(`HSN ${x.hsn}`, [
        ['Description', x.description],
        ['Unit (UQC)', x.uqc],
        ['Quantity', x.qty],
        ['Tax rate %', x.rate],
        ['Taxable value', money(x.taxable)],
        ['IGST', money(x.igst)],
        ['CGST', money(x.cgst)],
        ['SGST', money(x.sgst)],
        ['Total value', money(x.value)],
      ]);
    const go = async () => {
      try {
        const r = await api('GET', `/gst/hsn-summary${qs({ from: from.value, to: to.value })}`);
        put(
          host,
          h('p', { class: 'muted' }, `${r.hsnDigits}-digit HSN. Taxable ${money(r.totals.taxable)}, tax ${money(r.totals.tax)}.`),
          r.errors.length
            ? section('Products without an HSN code', h('ul', {}, ...r.errors.map((e) => h('li', {}, `${e.sku} ${e.name} (${e.invoices} invoices)`))))
            : null,
          filteredTable({
            name: 'compliance-hsn',
            rows: r.rows,
            empty: 'No sales in this period.',
            searchPlaceholder: 'Search by HSN code or description...',
            filters: [
              {
                label: 'All tax rates',
                options: [...new Set(r.rows.map((x) => String(x.rate)))].map((v) => [v, `${v}%`]),
                test: (x, v) => String(x.rate) === v,
              },
            ],
            columns: [
              { title: 'HSN', render: (x) => x.hsn },
              { title: 'UQC', render: (x) => x.uqc },
              { title: 'Description', render: (x) => x.description },
              { title: 'Qty', render: (x) => x.qty },
              ...TAX_COLS,
              { title: 'Value', render: (x) => amt(x.value) },
              {
                heading: 'Actions',
                render: (x) =>
                  rowBtns([
                    { label: 'View', run: () => viewHsn(x) },
                    {
                      label: 'Edit',
                      hint: 'The HSN code of a product is changed on Products > Tax mapping',
                      run: () => {
                        sessionStorage.setItem('agro360.productTab', 'tax');
                        location.hash = '#/products';
                      },
                    },
                  ]),
              },
            ],
          }),
        );
      } catch (e) {
        put(host, h('p', { class: 'form-error' }, e.message));
      }
    };
    go();
    return h('div', {}, h('div', { class: 'toolbar' }, h('label', {}, 'From ', from), h('label', {}, 'To ', to), printButton()), host);
  };

  // ---- UC-204 input tax credit ---------------------------------------------------------------------------------------------------------------------------
  const itcTab = async () => {
    const render = async (period) => {
      const [reg, rec] = await Promise.all([api('GET', `/gst/itc-register${qs({ period })}`), api('GET', `/gst/itc-reconciliation${qs({ period })}`)]);
      const decide = (b) =>
        formDialog({
          title: `Input credit of ${b.number}`,
          fields: [
            {
              name: 'decision',
              label: 'Decision',
              type: 'select',
              value: 'CLAIM',
              options: [
                { value: 'CLAIM', label: 'Claim' },
                { value: 'BLOCK', label: 'Block' },
              ],
            },
            { name: 'reason', label: 'Reason', required: true },
          ],
          submit: (v) => post(`/gst/bills/${b.billId}/itc-decision`, v),
        }).then((x) => x && reload());
      const withTax = reg.rows.filter((r) => r.status !== 'NO_TAX');
      // one decision and reason for every bill with tax this month, instead of one dialog per bill (AUX-186)
      const decideAll = () =>
        formDialog({
          title: `Input credit of ${withTax.length} bill${withTax.length === 1 ? '' : 's'}`,
          intro: 'The same decision and reason are recorded on every bill with tax in this month. Bills without tax are left out.',
          fields: [
            {
              name: 'decision',
              label: 'Decision',
              type: 'select',
              value: 'CLAIM',
              options: [
                { value: 'CLAIM', label: 'Claim' },
                { value: 'BLOCK', label: 'Block' },
              ],
            },
            { name: 'reason', label: 'Reason', required: true },
          ],
          submit: async (v) => {
            const failed = [];
            for (const b of withTax)
              await api('POST', `/gst/bills/${b.billId}/itc-decision`, { body: v }).catch((e) => failed.push(`${b.number}: ${e.message}`));
            toast(
              `${withTax.length - failed.length} decided${failed.length ? `, ${failed.length} not (${failed.slice(0, 3).join('; ')})` : ''}.`,
              failed.length ? 'err' : 'ok',
            );
          },
        }).then((x) => x && reload());
      const noTax = reg.rows.length - withTax.length;
      return h(
        'div',
        {},
        h(
          'p',
          {},
          `Tax on bills ${money(reg.totals.tax)}: eligible ${money(reg.totals.eligible)}, blocked ${money(reg.totals.blocked)}.${noTax ? ` ${noTax} bill${noTax === 1 ? ' has' : 's have'} no tax and need no decision.` : ''}`,
        ),
        can('compliance.itc.manage') && withTax.length > 1
          ? h('div', { class: 'toolbar' }, action(`Decide for all ${withTax.length} bills with tax`, decideAll))
          : null,
        table(
          [
            { title: 'Bill', render: (r) => r.number },
            { title: 'Supplier', render: (r) => r.supplierName },
            { title: 'Supplier invoice', render: (r) => r.supplierInvoiceNo },
            { title: 'Tax', render: (r) => amt(r.tax) },
            { title: 'Status', render: (r) => st(r.status) },
            { title: 'Reason', render: (r) => r.reason ?? '' },
            // a bill without tax has no credit to claim or block, so it has no Decide button (AUX-186)
            { title: '', render: (r) => (can('compliance.itc.manage') && r.status !== 'NO_TAX' ? action('Decide', () => decide(r)) : '') },
          ],
          reg.rows,
          'No purchase bills in this month.',
          { tools: false },
        ),
        section(
          'Match with GSTR-2B',
          can('compliance.itc.manage')
            ? action('Import GSTR-2B', () =>
                formDialog({
                  title: 'Import GSTR-2B',
                  intro: 'Choose the portal JSON or an Excel export saved as CSV (columns: GSTIN, invoice number, date, taxable, CGST, SGST, IGST).',
                  fields: [{ name: 'file', label: 'File', type: 'file', required: true, accept: '.json,.csv,.txt' }],
                  submit: async (v) => {
                    const file = v.file;
                    const content = await file.text();
                    const r = await post('/gst/gstr2b/import', { period, fileName: file.name, content }, 'Imported');
                    if (r.rejected?.length) toast(`${r.rejected.length} row(s) could not be read`);
                  },
                }).then((x) => x && reload()),
              )
            : null,
          rec.imported
            ? h(
                'p',
                { class: 'muted' },
                `Tolerance ${money(rec.tolerance)}. ${Object.entries(rec.counts)
                  .map(([k, n]) => `${plain(k)}: ${n}`)
                  .join(', ')}`,
              )
            : h('p', { class: 'muted' }, 'No GSTR-2B imported for this month.'),
          table(
            [
              { title: 'Status', render: (r) => st(r.status) },
              { title: 'Supplier GSTIN', render: (r) => r.supplierGstin },
              { title: 'Invoice', render: (r) => r.invoiceNo },
              { title: 'Books', render: (r) => (r.bookTax ? amt(r.bookTax) : '') },
              { title: 'Portal', render: (r) => (r.portalTax ? amt(r.portalTax) : '') },
              { title: 'Difference', render: (r) => (r.difference ? amt(r.difference) : '') },
              { title: 'What to do', render: (r) => r.note },
            ],
            rec.rows,
            'Nothing to reconcile.',
            { tools: false },
          ),
        ),
      );
    };
    const v = periodView(render);
    const reload = () => v.reload();
    return v.el;
  };

  const blocksTab = async (show) => {
    const r = await api('GET', '/gst/itc-blocks');
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, 'Products or categories whose input tax is not claimed. The reason comes from your tax adviser; no list is built in.'),
      can('compliance.itc.manage')
        ? action('Block a product or category', async () => {
            const [skus, cats] = await Promise.all([
              api('GET', '/products?limit=200').catch(() => ({ items: [] })),
              api('GET', '/product-categories').catch(() => ({ items: [] })),
            ]);
            const ok = await formDialog({
              title: 'Block input credit',
              fields: [
                {
                  name: 'kind',
                  label: 'Applies to',
                  type: 'select',
                  value: 'SKU',
                  options: [
                    { value: 'SKU', label: 'Product' },
                    { value: 'CATEGORY', label: 'Category' },
                  ],
                },
                {
                  name: 'sku',
                  label: 'Product',
                  type: 'select',
                  options: [{ value: '', label: '-' }, ...(skus.items ?? []).map((s) => ({ value: s.id, label: `${s.code} ${s.name}` }))],
                },
                {
                  name: 'cat',
                  label: 'Category',
                  type: 'select',
                  options: [{ value: '', label: '-' }, ...(cats.items ?? []).map((c) => ({ value: c.id, label: c.name }))],
                },
                { name: 'reason', label: 'Reason', required: true },
              ],
              submit: (v) => post('/gst/itc-blocks', { kind: v.kind, refId: v.kind === 'SKU' ? v.sku : v.cat, reason: v.reason }),
            });
            if (ok) show();
          })
        : null,
      table(
        [
          { title: 'Kind', render: (b) => plain(b.kind) },
          { title: 'Name', render: (b) => b.name },
          { title: 'Reason', render: (b) => b.reason },
          {
            title: '',
            render: (b) => (can('compliance.itc.manage') ? action('Remove', () => post(`/gst/itc-blocks/${b.id}/remove`, {}, 'Removed').then(show)) : ''),
          },
        ],
        r.items,
        'No blocked credit configured.',
        { tools: false },
      ),
    );
  };

  // ---- UC-205 reverse charge -------------------------------------------------------------------------------------------------------------------------------
  const rcmTab = async (show) => {
    const [rules, entries] = await Promise.all([api('GET', '/rcm/rules'), api('GET', '/rcm/entries')]);
    const manage = can('compliance.rcm.manage');
    return h(
      'div',
      {},
      section(
        'Who is under reverse charge',
        h('p', { class: 'muted' }, 'You decide who it applies to: nothing is added for you. Ask your tax adviser which suppliers or products to add.'),
        manage
          ? action('Add a rule', async () => {
              const [sup, cats] = await Promise.all([
                api('GET', '/procurement/suppliers?limit=200').catch(() => ({ items: [] })),
                api('GET', '/product-categories').catch(() => ({ items: [] })),
              ]);
              const ok = await formDialog({
                title: 'New reverse charge rule',
                fields: [
                  { name: 'name', label: 'Name', required: true },
                  {
                    name: 'appliesTo',
                    label: 'Applies to',
                    type: 'select',
                    value: 'UNREGISTERED_SUPPLIER',
                    options: [
                      { value: 'UNREGISTERED_SUPPLIER', label: 'Unregistered suppliers' },
                      { value: 'SUPPLIER', label: 'One supplier' },
                      { value: 'CATEGORY', label: 'A product category' },
                    ],
                  },
                  {
                    name: 'supplier',
                    label: 'Supplier',
                    type: 'select',
                    options: [{ value: '', label: '-' }, ...(sup.items ?? []).map((s) => ({ value: s.id, label: s.name }))],
                  },
                  {
                    name: 'cat',
                    label: 'Category',
                    type: 'select',
                    options: [{ value: '', label: '-' }, ...(cats.items ?? []).map((c) => ({ value: c.id, label: c.name }))],
                  },
                ],
                submit: (v) =>
                  post('/rcm/rules', {
                    name: v.name,
                    appliesTo: v.appliesTo,
                    refId: v.appliesTo === 'SUPPLIER' ? v.supplier : v.appliesTo === 'CATEGORY' ? v.cat : null,
                  }),
              });
              if (ok) show();
            })
          : null,
        table(
          [
            { title: 'Name', render: (r) => r.name },
            { title: 'Applies to', render: (r) => `${plain(r.appliesTo)}${r.refName ? `: ${r.refName}` : ''}` },
            { title: 'Active', render: (r) => (r.active ? 'yes' : 'no') },
            {
              title: '',
              render: (r) =>
                manage
                  ? action(r.active ? 'Switch off' : 'Switch on', () => api('PATCH', `/rcm/rules/${r.id}`, { body: { active: !r.active } }).then(show))
                  : '',
            },
          ],
          rules.items,
          'No rules yet.',
          { tools: false },
        ),
      ),
      section(
        'Self-invoices',
        table(
          [
            { title: 'Self-invoice', render: (e) => e.selfInvoiceNo },
            { title: 'Date', render: (e) => e.entryDate },
            { title: 'Supplier', render: (e) => e.supplierName },
            { title: 'Taxable', render: (e) => amt(e.taxable) },
            { title: 'Tax', render: (e) => amt(Number(e.igst) + Number(e.cgst) + Number(e.sgst)) },
            { title: 'Credit', render: (e) => (e.itcClaimable ? 'claimable' : 'not claimed') },
            { title: 'Status', render: (e) => st(e.status) },
            {
              title: '',
              render: (e) =>
                manage && e.status === 'POSTED'
                  ? action('Reverse', () =>
                      ask('Reverse the entry', 'Reason', () => post(`/rcm/entries/${e.id}/reverse`, {}, 'Reversed')).then((x) => x && show()),
                    )
                  : '',
            },
          ],
          entries.items,
          'No reverse-charge entries. Open a purchase bill without tax from the supplier and record it from the Purchases screen, or by the API.',
          { tools: false },
        ),
      ),
    );
  };

  // ---- UC-206 TDS / TCS ------------------------------------------------------------------------------------------------------------------------------------
  const tdsTab = async (show) => {
    const [cfg, set] = await Promise.all([api('GET', '/tax/tds-config'), api('GET', '/compliance/settings')]);
    const manage = can('compliance.tds.manage');
    const { from, to } = dateRange({ from: `${thisMonth()}-01`, to: localDay(), onChange: () => loadRep() });
    const rep = h('div');
    const loadRep = async () => {
      try {
        const r = await api('GET', `/reports/tds${qs({ from: from.value, to: to.value })}`);
        put(
          rep,
          h('p', {}, `Total deducted or collected: ${money(r.total)}`),
          table(
            [
              { title: 'Section', render: (x) => x.section },
              { title: 'Party', render: (x) => x.partyName },
              { title: 'Documents', render: (x) => x.documents },
              { title: 'Base', render: (x) => amt(x.base) },
              { title: 'Charged on', render: (x) => amt(x.deductOn) },
              { title: 'Amount', render: (x) => amt(x.amount) },
              { title: 'PAN', render: (x) => (x.panMissing ? 'missing (higher rate)' : 'ok') },
            ],
            r.rows,
            'Nothing recorded in this period. Use "Run for this period".',
            { tools: false },
          ),
        );
      } catch (e) {
        put(rep, h('p', { class: 'form-error' }, e.message));
      }
    };
    loadRep();
    return h(
      'div',
      {},
      section(
        'Switch',
        h('p', {}, `TDS / TCS is ${set.tdsEnabled ? 'on' : 'off'}.`),
        can('compliance.settings.manage')
          ? action(set.tdsEnabled ? 'Turn off' : 'Turn on', () =>
              api('PUT', '/compliance/settings', { body: { tdsEnabled: !set.tdsEnabled }, version: set.version }).then(show),
            )
          : null,
      ),
      section(
        'Sections, rates and thresholds',
        h('p', { class: 'muted' }, 'Enter what your tax adviser gives you. A change is a new row from a new date; old rows stay.'),
        manage
          ? action('Add a section', () =>
              formDialog({
                title: 'New TDS / TCS section',
                fields: [
                  { name: 'code', label: 'Section code', required: true },
                  { name: 'name', label: 'Name', required: true },
                  {
                    name: 'kind',
                    label: 'Kind',
                    type: 'select',
                    value: 'TDS',
                    options: [
                      { value: 'TDS', label: 'TDS (from suppliers)' },
                      { value: 'TCS', label: 'TCS (from customers)' },
                    ],
                  },
                  {
                    name: 'partyType',
                    label: 'Party',
                    type: 'select',
                    value: 'SUPPLIER',
                    options: [
                      { value: 'SUPPLIER', label: 'Supplier' },
                      { value: 'CUSTOMER', label: 'Customer' },
                    ],
                  },
                  { name: 'ratePct', label: 'Rate %', type: 'number', required: true },
                  { name: 'ratePctNoPan', label: 'Rate % when PAN is missing', type: 'number', required: true },
                  { name: 'annualThreshold', label: 'Yearly threshold', type: 'number', value: '0' },
                  { name: 'effectiveFrom', label: 'From', type: 'date', value: localDay(), required: true },
                ],
                submit: (v) => api('PUT', '/tax/tds-config', { body: { ...v, kind: v.kind, partyType: v.partyType } }).then(() => toast('Section saved')),
              }).then((x) => x && show()),
            )
          : null,
        table(
          [
            { title: 'Code', render: (s) => s.code },
            { title: 'Kind', render: (s) => s.kind },
            { title: 'Name', render: (s) => s.name },
            { title: 'Rate %', render: (s) => pctText(s.ratePct) },
            { title: 'No PAN %', render: (s) => pctText(s.ratePctNoPan) },
            { title: 'Threshold', render: (s) => amt(s.annualThreshold) },
            { title: 'From', render: (s) => s.effectiveFrom },
            { title: '', render: (s) => (s.current ? st('ACTIVE') : '') },
          ],
          cfg.items,
          'No section configured.',
          { tools: false },
        ),
      ),
      section(
        'Report',
        h(
          'div',
          { class: 'toolbar' },
          h('label', {}, 'From ', from),
          h('label', {}, 'To ', to),
          manage && set.tdsEnabled
            ? action('Run for this period', () => post('/tax/tds/run', { from: from.value, to: to.value }, 'Recorded').then(loadRep))
            : null,
          printButton(),
        ),
        rep,
      ),
    );
  };

  const settingsTab = async (show) => {
    const s = await api('GET', '/compliance/settings');
    // the at-a-glance numbers come from other screens' APIs; one that fails or is not allowed simply shows a dash
    const [snaps, missing, alerts] = await Promise.all([
      api('GET', '/gst/snapshots').catch(() => null),
      api('GET', '/products/missing-hsn').catch(() => null),
      api('GET', '/compliance/alerts').catch(() => null),
    ]);
    const card = (title, value, note, tone) =>
      h(
        'div',
        { class: `metric-card${tone ? ` ${tone}` : ''}` },
        h('div', { class: 'metric-title' }, title),
        h('div', { class: 'metric-value' }, value),
        h('div', { class: 'metric-note muted small' }, note),
      );
    const onOff = (v) => badge(v ? 'On' : 'Off', v ? 'ok' : 'off');
    const latest = snaps?.items?.[0];
    const missingN = missing?.total ?? null;
    const openAlerts = alerts?.items ? alerts.items.filter((a) => !a.acknowledgedAt).length : null;
    const dashboard = h(
      'div',
      { class: 'metric-grid' },
      card(
        'Frozen returns',
        snaps ? String(snaps.items.length) : '-',
        latest ? `Latest: ${latest.returnType} ${latest.period} v${latest.version}` : 'Nothing frozen yet',
      ),
      card(
        'Products without HSN',
        missingN === null ? '-' : String(missingN),
        missingN === 0 ? 'Every active product has an HSN or tax category' : 'Fix them on Products > Tax mapping before go-live',
        missingN ? 'warn' : '',
      ),
      card(
        'Expiry alerts to act on',
        openAlerts === null ? '-' : String(openAlerts),
        `Raised ${s.docAlertDays.join(', ')} days before a licence or document expires`,
        openAlerts ? 'warn' : '',
      ),
      card('Reverse charge', onOff(s.rcmEnabled), s.rcmEnabled ? 'Self-invoices can be raised for reverse-charge purchases' : 'Not applied to purchases'),
      card('TDS / TCS', onOff(s.tdsEnabled), s.tdsEnabled ? 'Deducted or collected as configured on the TDS / TCS tab' : 'Switched off'),
    );
    const group = (title, ...rows) => h('section', { class: 'card settings-group' }, h('h3', {}, title), facts(rows));
    return h(
      'div',
      {},
      dashboard,
      h(
        'div',
        { class: 'settings-groups' },
        group('GST returns', ['HSN digits in the summary', `${s.hsnDigits} digits`], ['Large B2C invoice above', money(s.b2cLargeLimit)]),
        group('Input credit', ['GSTR-2B match tolerance', money(s.itcTolerance)]),
        group('Switches', ['Reverse charge', onOff(s.rcmEnabled)], ['TDS / TCS', onOff(s.tdsEnabled)]),
        group('Alerts', ['Expiry alerts (days before)', s.docAlertDays.join(', ')]),
      ),
      can('compliance.settings.manage')
        ? h(
            'div',
            { class: 'toolbar' },
            action('Change settings', () =>
              formDialog({
                title: 'Compliance settings',
                fields: [
                  {
                    name: 'hsnDigits',
                    label: 'HSN digits',
                    type: 'select',
                    required: true,
                    value: String(s.hsnDigits),
                    options: ['4', '6', '8'].map((d) => ({ value: d, label: `${d} digits` })),
                  },
                  { name: 'itcTolerance', label: 'Match tolerance (amount)', type: 'number', value: s.itcTolerance },
                  { name: 'b2cLargeLimit', label: 'Large B2C limit', type: 'number', value: s.b2cLargeLimit },
                  { name: 'docAlertDays', label: 'Alert lead times in days (comma separated)', value: s.docAlertDays.join(',') },
                  { name: 'rcmEnabled', label: 'Reverse charge on', type: 'checkbox', value: s.rcmEnabled },
                ],
                submit: (v) => {
                  const days = String(textOrNull(v.docAlertDays) ?? '60,30,7')
                    .split(',')
                    .map((x) => x.trim());
                  // every lead time must be a whole number of days: a stray letter or a trailing comma is an error, not a hidden NaN
                  if (days.some((x) => !/^[1-9][0-9]{0,3}$/.test(x)))
                    throw new Error('Alert lead times must be whole numbers of days separated by commas, for example 60,30,7');
                  return api('PUT', '/compliance/settings', {
                    version: s.version,
                    body: {
                      hsnDigits: Number(v.hsnDigits),
                      itcTolerance: v.itcTolerance,
                      b2cLargeLimit: v.b2cLargeLimit,
                      docAlertDays: days.map(Number),
                      rcmEnabled: v.rcmEnabled,
                    },
                  }).then(() => toast('Settings saved'));
                },
              }).then((x) => x && show()),
            ),
          )
        : null,
    );
  };

  const snapshotsTab = async () => {
    const r = await api('GET', '/gst/snapshots');
    const viewSnapshot = async (s) =>
      modal(
        `${s.returnType} ${s.period} v${s.version}`,
        h('pre', { class: 'code' }, JSON.stringify((await api('GET', `/gst/snapshots/${s.id}`)).payload, null, 2).slice(0, 20000)),
      );
    return filteredTable({
      name: 'compliance-snapshots',
      rows: r.items,
      empty: 'Nothing frozen yet.',
      searchPlaceholder: 'Search by return, month or checksum...',
      filters: [
        { label: 'All returns', options: [...new Set(r.items.map((s) => s.returnType))].map((v) => [v, v]), test: (s, v) => s.returnType === v },
        // a month or a day that has not come yet cannot be picked
        { label: 'Return month', type: 'month', max: thisMonth(), test: (s, v) => s.period === v },
        { label: 'Frozen on', type: 'date', max: localDay(), test: (s, v) => s.createdAt.slice(0, 10) === v },
      ],
      columns: [
        { title: 'Return', render: (s) => s.returnType },
        { title: 'Month', render: (s) => s.period },
        { title: 'Version', render: (s) => s.version },
        { title: 'Frozen on', render: (s) => s.createdAt.slice(0, 10) },
        { title: 'Checksum', render: (s) => s.checksum.slice(0, 12) },
        {
          heading: 'Actions',
          render: (s) =>
            rowBtns([
              { label: 'View', run: () => viewSnapshot(s) },
              {
                label: 'Edit',
                disabled: true,
                why: 'A frozen return is a fixed record and is never edited. To change the figures, freeze a new version from the GSTR-1 or GSTR-3B tab.',
              },
            ]),
        },
      ],
    });
  };

  return tabbed(
    ctx,
    'compliance',
    'Compliance & tax',
    'Return data, input credit and regulatory records for a qualified person to review. Nothing here is filed with a portal.',
    [
      ['dashboard', 'Dashboard', can('compliance.gst.view') || can('compliance.registers.view'), (show) => complianceDashboard(ctx, show)],
      ['gstr1', 'GSTR-1', can('compliance.gst.view'), gstr1Tab],
      ['gstr3b', 'GSTR-3B', can('compliance.gst.view'), gstr3bTab],
      ['hsn', 'HSN summary', can('compliance.gst.view'), hsnTab],
      ['itc', 'Input credit', can('compliance.gst.view'), itcTab],
      ['blocks', 'Blocked credit', can('compliance.gst.view'), blocksTab],
      ['rcm', 'Reverse charge', can('compliance.gst.view'), rcmTab],
      ['tds', 'TDS / TCS', can('compliance.gst.view'), tdsTab],
      ['snapshots', 'Frozen returns', can('compliance.gst.view'), snapshotsTab],
      ...agriTabs(ctx),
      ['settings', 'Settings', can('compliance.gst.view'), settingsTab],
    ],
  );
}
