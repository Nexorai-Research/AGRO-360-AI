// M11 Compliance & Tax, agri-input side: registers, restricted ingredients, registrations, authorisations, document vault, rules, evaluations, recalls and trace, cases and incidents, samples,
// quarantine, authenticity checks and regulator report templates. Each tab shows only when the signed-in role holds its permission (the API checks again).
import { api, qs } from '../api.js';
import { action, formDialog, h, section, table, toast, filteredTable, rowBtns, viewDialog } from '../ui.js';
import {
  amt,
  ask,
  listTab,
  localDay,
  modal,
  periodView,
  plain,
  post,
  printButton,
  put,
  qtyText,
  saveText,
  st,
  textOrNull,
  titleCase,
} from './compliance-ui.js';

/** A register row names the product, with its code after it (AUX-187); `code` is what the row has when no name came with it. */
const productText = (x, code) => (x.skuName ? `${x.skuName}${code ? ` (${code})` : ''}` : code);

const skuOptions = async () => [
  { value: '', label: '-' },
  ...((await api('GET', '/products?limit=300').catch(() => ({ items: [] }))).items ?? []).map((s) => ({ value: s.id, label: `${s.code} ${s.name}` })),
];
const batchOptions = async () => [
  { value: '', label: '-' },
  ...((await api('GET', '/inventory/batches?limit=500').catch(() => ({ items: [] }))).items ?? []).map((b) => ({
    value: `${b.skuId}|${b.id}`,
    label: `${b.skuCode} / ${b.batchNo}`,
  })),
];
const splitBatch = (v) => {
  const [skuId, batchId] = String(v || '').split('|');
  return { skuId: skuId || null, batchId: batchId || null };
};
const SEVERITY = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((v) => ({ value: v, label: plain(v) }));

export function agriTabs(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const C = (p) => `/compliance/${p}`;

  // ---- UC-208 / 209 / 210 registers ----------------------------------------------------------------------------------------------------------------------
  const registerTab = (path, title) => async () => {
    const render = async (period) => {
      const r = await api('GET', `${C(path)}${qs({ period })}`);
      const rows = r.rows ?? r.items ?? [];
      const moved = (x) => [x.receipts, x.sales, x.other].some((v) => Number(v ?? 0) !== 0);
      const label = (x) => `${x.skuCode ?? x.sku ?? x.product ?? ''}${x.batchNo ? ` / ${x.batchNo}` : ''}`;
      const viewRow = (x) =>
        viewDialog(label(x), [
          ['Register', title],
          ['Month', period],
          ['Opening qty', qtyText(x.opening)],
          ['Received qty', qtyText(x.receipts)],
          ['Sold qty', qtyText(x.sales)],
          ['Other qty', qtyText(x.other ?? 0)],
          ['Closing qty', qtyText(x.closing)],
          ['Missing capture data', x.missing?.length ? x.missing.join(', ') : 'None'],
        ]);
      return h(
        'div',
        {},
        h('p', { class: 'muted' }, `${title}, ${period}. Built from stock movements and sales, not typed. Missing capture data is marked.`),
        filteredTable({
          name: `compliance-${path}`,
          rows,
          empty: 'No movement in this month.',
          searchPlaceholder: 'Search by product code or batch...',
          filters: [
            {
              label: 'Any activity',
              options: [
                ['MOVED', 'With movement'],
                ['QUIET', 'No movement'],
              ],
              test: (x, v) => (moved(x) ? 'MOVED' : 'QUIET') === v,
            },
            {
              label: 'Any capture data',
              options: [
                ['MISSING', 'Missing capture data'],
                ['COMPLETE', 'Complete'],
              ],
              test: (x, v) => (x.missing?.length ? 'MISSING' : 'COMPLETE') === v,
            },
          ],
          columns: [
            { title: 'Product', render: (x) => productText(x, x.skuCode ?? x.sku ?? x.product ?? '') },
            { title: 'Batch', render: (x) => x.batchNo ?? '' },
            // register figures are quantities of stock, never rupees: "qty" in the titles keeps the money-column rule from putting a rupee sign on them
            { title: 'Opening qty', render: (x) => qtyText(x.opening) },
            { title: 'Received qty', render: (x) => qtyText(x.receipts) },
            { title: 'Sold qty', render: (x) => qtyText(x.sales) },
            {
              title: 'Other qty',
              hint: 'Adjustments, transfers and returns in the month; a minus means stock went out.',
              render: (x) => qtyText(x.other ?? 0),
            },
            { title: 'Closing qty', render: (x) => qtyText(x.closing) },
            { title: 'Missing', render: (x) => (x.missing?.length ? x.missing.join(', ') : '') },
            {
              heading: 'Actions',
              render: (x) =>
                rowBtns([
                  { label: 'View', run: () => viewRow(x) },
                  {
                    label: 'Edit',
                    disabled: true,
                    why: 'A register row is built from stock movements and sales and is not typed. Correct the receipt, sale or stock adjustment it comes from.',
                  },
                ]),
            },
          ],
        }),
      );
    };
    // a month that has not started cannot be picked
    const v = periodView(render, { extra: [printButton()] });
    return v.el;
  };

  const seedLotsTab = async (show) =>
    listTab(
      {
        path: C('seed-lots'),
        intro: 'Seed lots with germination, test date and validity. A lot past its validity cannot be sold.',
        cols: [
          { title: 'Product', render: (x) => productText(x, x.skuCode ?? '') },
          { title: 'Batch', render: (x) => x.batchNo ?? '' },
          { title: 'Variety', render: (x) => x.variety },
          { title: 'Producer', render: (x) => x.producer ?? '' },
          { title: 'Germination %', render: (x) => x.germinationPct },
          { title: 'Tested', render: (x) => x.testDate },
          { title: 'Valid to', render: (x) => x.validTo },
        ],
        create: can('compliance.seed.manage')
          ? {
              label: 'Add seed lot',
              form: {
                title: 'Seed lot',
                fields: [
                  { name: 'batch', label: 'Batch', type: 'select', required: true, options: await batchOptions() },
                  { name: 'variety', label: 'Variety', required: true },
                  { name: 'producer', label: 'Producer' },
                  { name: 'lotNo', label: 'Lot number' },
                  { name: 'germinationPct', label: 'Germination % (0-100)', type: 'number', required: true },
                  {
                    name: 'testDate',
                    label: 'Test date',
                    type: 'date',
                    required: true,
                    attrs: { max: localDay() },
                    hint: 'A test that has already happened: not a future date',
                  },
                  { name: 'validTo', label: 'Valid to', type: 'date', required: true, notBefore: 'testDate' },
                ],
                submit: (v) =>
                  post(C('seed-lots'), {
                    batchId: splitBatch(v.batch).batchId,
                    variety: v.variety,
                    producer: textOrNull(v.producer),
                    lotNo: textOrNull(v.lotNo),
                    germinationPct: v.germinationPct,
                    testDate: v.testDate,
                    validTo: v.validTo,
                  }),
              },
            }
          : null,
      },
      show,
    );

  // ---- UC-211 restricted ingredients ------------------------------------------------------------------------------------------------------------------------
  const restrictedTab = async (show) => {
    const impact = await api('GET', C('restricted-ingredients/impact')).catch(() => null);
    const list = await listTab(
      {
        path: C('restricted-ingredients'),
        intro:
          'The global list is the regulator list, entered with its reference; the local list is your own. A listed ingredient blocks purchase and sale from its effective date.',
        cols: [
          { title: 'Ingredient', render: (x) => x.name },
          { title: 'List', render: (x) => plain(x.scope) },
          { title: 'Restriction', render: (x) => plain(x.restriction) },
          { title: 'Reference', render: (x) => x.reference },
          { title: 'From', render: (x) => x.effectiveFrom },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        create: can('compliance.restricted.manage')
          ? {
              label: 'Add restriction',
              form: {
                title: 'Restricted ingredient',
                fields: [
                  { name: 'name', label: 'Ingredient', required: true },
                  {
                    name: 'scope',
                    label: 'List',
                    type: 'select',
                    value: 'LOCAL',
                    options: [
                      { value: 'LOCAL', label: 'Local (this franchise)' },
                      ...(can('compliance.restricted.global') ? [{ value: 'GLOBAL', label: 'Global' }] : []),
                    ],
                  },
                  {
                    name: 'restriction',
                    label: 'Restriction',
                    type: 'select',
                    value: 'BANNED',
                    options: [
                      { value: 'BANNED', label: 'Banned' },
                      { value: 'RESTRICTED', label: 'Restricted' },
                    ],
                  },
                  { name: 'reference', label: 'Reference (notification, order)', required: true },
                  { name: 'reason', label: 'Reason' },
                  {
                    name: 'effectiveFrom',
                    label: 'Effective from',
                    type: 'date',
                    value: localDay(),
                    required: true,
                    hint: 'A future date is allowed: the restriction starts then',
                  },
                ],
                submit: (v) => post(C('restricted-ingredients'), { ...v, reason: textOrNull(v.reason) }),
              },
            }
          : null,
        rowActions: can('compliance.restricted.manage')
          ? [
              {
                label: 'Withdraw',
                show: (x) => x.status === 'ACTIVE',
                run: (x) =>
                  ask('Withdraw restriction', 'Reason', (v) => post(C(`restricted-ingredients/${x.id}/withdraw`), { reason: v.reason }, 'Withdrawn')).then(
                    (r) => r && show(),
                  ),
              },
            ]
          : [],
      },
      show,
    );
    const rows = impact?.items ?? impact?.rows ?? [];
    return h(
      'div',
      {},
      list,
      section(
        'Affected stock',
        table(
          [
            { title: 'Product', render: (x) => productText(x, x.skuCode ?? x.code ?? '') },
            { title: 'Name', render: (x) => x.name ?? x.skuName ?? '' },
            { title: 'Ingredient', render: (x) => x.ingredient ?? '' },
            { title: 'On hand', render: (x) => amt(x.onHand ?? x.qty) },
          ],
          rows,
          'No stock is affected.',
          { tools: false },
        ),
      ),
    );
  };

  // ---- UC-316 registrations, UC-317 authorisations ---------------------------------------------------------------------------------------------------------
  const registrationsTab = async (show) =>
    listTab(
      {
        path: C('registrations'),
        intro:
          'Registration numbers are checked for format only. A product with a lapsed or suspended registration cannot be sold unless a recorded override exists.',
        cols: [
          { title: 'Product', render: (x) => productText(x, x.skuCode ?? x.sku ?? '') },
          { title: 'Number', render: (x) => x.regNumber },
          { title: 'Valid to', render: (x) => x.validTo },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        create: can('compliance.registration.manage')
          ? {
              label: 'Add registration',
              form: {
                title: 'Product registration',
                fields: [
                  { name: 'skuId', label: 'Product', type: 'select', required: true, options: await skuOptions() },
                  { name: 'regNumber', label: 'Registration number', required: true },
                  { name: 'issuingAuthority', label: 'Issuing authority' },
                  {
                    name: 'validFrom',
                    label: 'Valid from (issue date)',
                    type: 'date',
                    required: true,
                    attrs: { max: localDay() },
                    hint: 'The day it was issued: not a future date',
                  },
                  {
                    name: 'validTo',
                    label: 'Valid to',
                    type: 'date',
                    required: true,
                    notBefore: 'validFrom',
                    hint: 'May be a future date, never before the issue date',
                  },
                  { name: 'documentRef', label: 'Document reference' },
                ],
                submit: (v) => post(C('registrations'), { ...v, issuingAuthority: textOrNull(v.issuingAuthority), documentRef: textOrNull(v.documentRef) }),
              },
            }
          : null,
        rowActions: can('compliance.registration.manage')
          ? [
              {
                label: 'Suspend',
                show: (x) => x.status !== 'SUSPENDED',
                run: (x) =>
                  ask('Suspend registration', 'Reason', (v) =>
                    api('POST', C(`registrations/${x.id}/suspend`), { body: { reason: v.reason }, version: x.version }),
                  ).then((r) => r && show()),
              },
              {
                label: 'Restore',
                show: (x) => x.status === 'SUSPENDED',
                run: (x) => api('POST', C(`registrations/${x.id}/restore`), { body: {}, version: x.version }).then(() => (toast('Restored'), show())),
              },
            ]
          : [],
      },
      show,
    );

  const authorisationsTab = async (show) =>
    listTab(
      {
        path: C('authorisations'),
        intro: 'Proof that the franchise may deal in a manufacturer or brand. A purchase order for an unauthorised brand shows a warning.',
        cols: [
          { title: 'Manufacturer / brand', render: (x) => x.manufacturerName ?? x.brandName ?? '' },
          { title: 'Scope', render: (x) => x.scopeNote ?? '' },
          { title: 'Territory', render: (x) => x.territory ?? '' },
          { title: 'Valid to', render: (x) => x.validTo },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        create: can('compliance.authorisation.manage')
          ? {
              label: 'Add authorisation',
              form: {
                title: 'Dealer authorisation',
                fields: [
                  {
                    name: 'manufacturerId',
                    label: 'Manufacturer',
                    type: 'select',
                    options: [
                      { value: '', label: '-' },
                      ...((await api('GET', '/manufacturers').catch(() => ({ items: [] }))).items ?? []).map((m) => ({ value: m.id, label: m.name })),
                    ],
                  },
                  {
                    name: 'brandId',
                    label: 'Brand',
                    type: 'select',
                    options: [
                      { value: '', label: '-' },
                      ...((await api('GET', '/brands').catch(() => ({ items: [] }))).items ?? []).map((m) => ({ value: m.id, label: m.name })),
                    ],
                  },
                  { name: 'scopeNote', label: 'Product class / scope' },
                  { name: 'territory', label: 'Territory' },
                  { name: 'validFrom', label: 'Valid from', type: 'date', required: true },
                  { name: 'validTo', label: 'Valid to', type: 'date', required: true },
                  { name: 'documentRef', label: 'Letter / certificate reference', required: true },
                ],
                submit: (v) =>
                  post(C('authorisations'), {
                    manufacturerId: textOrNull(v.manufacturerId),
                    brandId: textOrNull(v.brandId),
                    scopeNote: textOrNull(v.scopeNote),
                    territory: textOrNull(v.territory),
                    validFrom: v.validFrom,
                    validTo: v.validTo,
                    documentRef: v.documentRef,
                  }),
              },
            }
          : null,
        rowActions: can('compliance.authorisation.manage')
          ? [
              {
                label: 'Revoke',
                show: (x) => x.status === 'ACTIVE',
                run: (x) => ask('Revoke authorisation', 'Reason', () => post(C(`authorisations/${x.id}/revoke`), {}, 'Revoked')).then((r) => r && show()),
              },
            ]
          : [],
      },
      show,
    );

  // ---- UC-212 / 328 vault ----------------------------------------------------------------------------------------------------------------------------------------
  const vaultTab = async (show) => {
    const [alerts, tasks] = await Promise.all([
      api('GET', C('alerts')).catch(() => ({ items: [] })),
      api('GET', C('renewal-tasks')).catch(() => ({ items: [] })),
    ]);
    const docs = await listTab(
      {
        path: C('documents'),
        cols: [
          { title: 'Type', render: (x) => plain(x.docType) },
          { title: 'Title', render: (x) => x.title },
          { title: 'Number', render: (x) => x.docNumber ?? '' },
          { title: 'Valid to', render: (x) => x.validTo ?? '' },
          { title: 'Expiry', render: (x) => (x.expiry ? st(x.expiry) : '') },
          { title: 'Reference', render: (x) => x.fileRef ?? '' },
        ],
        create: can('compliance.docs.manage')
          ? {
              label: 'Add document',
              form: {
                title: 'Compliance document',
                intro: 'The file itself is not stored yet; record where it is kept (scan name, shelf, link).',
                fields: [
                  {
                    name: 'docType',
                    label: 'Type',
                    type: 'select',
                    value: 'LICENCE',
                    options: ['LICENCE', 'REGISTRATION', 'AUTHORISATION', 'SDS', 'CERTIFICATE', 'REGISTER', 'RETURN', 'INSPECTION', 'OTHER'].map((v) => ({
                      value: v,
                      label: plain(v),
                    })),
                  },
                  { name: 'title', label: 'Title', required: true },
                  { name: 'docNumber', label: 'Number' },
                  { name: 'issuingAuthority', label: 'Issuing authority' },
                  { name: 'validFrom', label: 'Valid from', type: 'date' },
                  { name: 'validTo', label: 'Valid to', type: 'date' },
                  { name: 'fileRef', label: 'Where the file is kept' },
                ],
                submit: (v) =>
                  post(C('documents'), Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'docType' || k === 'title' ? x : textOrNull(x)]))),
              },
            }
          : null,
      },
      show,
    );
    return h(
      'div',
      {},
      can('compliance.docs.manage')
        ? h(
            'div',
            { class: 'toolbar' },
            action('Check expiries now', () => post(C('alerts/run'), {}, 'Checked').then(show)),
          )
        : null,
      section(
        'Expiring or expired',
        table(
          [
            { title: 'What', render: (a) => a.title },
            { title: 'Due', render: (a) => a.dueDate },
            { title: 'Lead days', render: (a) => a.leadDays },
            {
              title: '',
              render: (a) =>
                !a.acknowledgedAt && can('compliance.docs.manage')
                  ? action('Acknowledge', () => post(C(`alerts/${a.id}/acknowledge`), {}, 'Acknowledged').then(show))
                  : '',
            },
          ],
          alerts.items,
          'Nothing is about to expire.',
          { tools: false },
        ),
      ),
      section(
        'Renewal tasks',
        table(
          [
            { title: 'Task', render: (t) => t.title },
            { title: 'Due', render: (t) => t.dueDate },
            { title: 'Status', render: (t) => st(t.status) },
            {
              title: '',
              render: (t) =>
                t.status === 'OPEN' && can('compliance.docs.manage')
                  ? action('Done', () => post(C(`renewal-tasks/${t.id}/complete`), {}, 'Done').then(show))
                  : '',
            },
          ],
          tasks.items,
          'No renewal task.',
          { tools: false },
        ),
      ),
      section('Documents', docs),
      can('compliance.evidence.export')
        ? section(
            'Audit pack',
            h('p', { class: 'muted' }, 'A ZIP of licences, registers and GST summaries for a period, with a list of files and their checksums.'),
            action('Create audit pack', async () => {
              const ok = await formDialog({
                title: 'Audit pack',
                fields: [{ name: 'period', label: 'Month', type: 'month', required: true, value: localDay().slice(0, 7) }],
                submit: async (v) => {
                  const p = await post(C('audit-pack'), { period: v.period }, 'Pack created');
                  if (p.contentBase64) {
                    const bin = Uint8Array.from(atob(p.contentBase64), (c) => c.charCodeAt(0));
                    saveText(p.fileName ?? `${p.packNo ?? 'audit-pack'}.zip`, 'application/zip', bin);
                  }
                },
              });
              if (ok) show();
            }),
          )
        : null,
    );
  };

  // ---- UC-329 rules ----------------------------------------------------------------------------------------------------------------------------------------------
  const rulesTab = async (show) => {
    const r = await api('GET', C('rules'));
    const manage = can('compliance.rules.manage');
    const approve = can('compliance.rules.approve');
    const rows = (r.items ?? []).flatMap((rule) =>
      rule.versions?.length ? rule.versions.map((v) => ({ ...v, code: rule.code, name: rule.name, ruleId: rule.id })) : [{ ...rule, ruleId: rule.id }],
    );
    return h(
      'div',
      {},
      h(
        'p',
        { class: 'muted' },
        'A rule is never edited: each change is a new version that is tested, approved by a different person and then takes effect on its date. Every rule names the legal register entry that backs it.',
      ),
      manage
        ? action('New rule', () =>
            formDialog({
              title: 'New rule',
              fields: [
                { name: 'code', label: 'Code', required: true },
                { name: 'name', label: 'Name', required: true },
                {
                  name: 'subject',
                  label: 'Applies to',
                  type: 'select',
                  value: 'SALE',
                  options: ['SALE', 'PURCHASE', 'ORDER'].map((v) => ({ value: v, label: plain(v) })),
                },
                { name: 'jurisdiction', label: 'Jurisdiction', required: true },
                { name: 'legalSource', label: 'Legal register entry (LR-...)', required: true },
                { name: 'condition', label: 'Condition (JSON, e.g. {"regulatedType":"PESTICIDE"})', type: 'textarea', required: true },
                {
                  name: 'outcome',
                  label: 'Outcome',
                  type: 'select',
                  value: 'BLOCK',
                  options: ['ALLOW', 'BLOCK', 'REQUIRE_APPROVAL', 'REQUIRE_DOCUMENT'].map((v) => ({ value: v, label: plain(v) })),
                },
                { name: 'message', label: 'Message shown', required: true },
                { name: 'overridable', label: 'May be overridden with a reason', type: 'checkbox' },
                {
                  name: 'effectiveFrom',
                  label: 'Effective from',
                  type: 'date',
                  value: localDay(),
                  required: true,
                  hint: 'A future date is allowed: the rule version starts then',
                },
              ],
              submit: (v) => {
                let condition;
                try {
                  condition = JSON.parse(v.condition);
                } catch {
                  throw new Error('Condition must be valid JSON');
                }
                return post(C('rules'), { ...v, condition });
              },
            }).then((x) => x && show()),
          )
        : null,
      table(
        [
          { title: 'Code', render: (x) => x.code },
          { title: 'Name', render: (x) => x.name },
          { title: 'Version', render: (x) => x.version ?? '' },
          { title: 'Outcome', render: (x) => (x.outcome ? st(x.outcome) : '') },
          { title: 'From', render: (x) => x.effectiveFrom ?? '' },
          { title: 'Status', render: (x) => (x.status ? st(x.status) : '') },
          {
            title: '',
            render: (x) =>
              h(
                'span',
                { class: 'row-actions' },
                ...[
                  manage && x.status === 'DRAFT' ? action('Test', () => post(C(`rule-versions/${x.id}/test`), {}, 'Tested').then(show)) : null,
                  manage && x.status === 'DRAFT' ? action('Submit', () => post(C(`rule-versions/${x.id}/submit`), {}, 'Submitted').then(show)) : null,
                  approve && x.status === 'SUBMITTED' ? action('Approve', () => post(C(`rule-versions/${x.id}/approve`), {}, 'Approved').then(show)) : null,
                  approve && x.status === 'APPROVED' && !x.inForce
                    ? action('Activate', () => post(C(`rule-versions/${x.id}/activate`), {}, 'Activated').then(show))
                    : null,
                  approve && x.status === 'APPROVED' ? action('Retire', () => post(C(`rule-versions/${x.id}/retire`), {}, 'Retired').then(show)) : null,
                ].filter(Boolean),
              ),
          },
        ],
        rows,
        'No rules yet.',
        { tools: false },
      ),
    );
  };

  // ---- UC-207 / 330 evaluations ------------------------------------------------------------------------------------------------------------------------------
  const evaluationsTab = async () => {
    const from = h('input', { type: 'date', value: `${localDay().slice(0, 7)}-01`, max: localDay(), 'aria-label': 'Since' });
    const host = h('div');
    const go = async () => {
      try {
        const r = await api('GET', C(`evaluations${qs({ from: from.value, to: localDay() })}`));
        put(
          host,
          table(
            [
              { title: 'Date', render: (x) => x.onDate },
              { title: 'Subject', render: (x) => plain(x.subject) },
              { title: 'Outcome', render: (x) => st(x.outcome) },
              { title: 'Rules', render: (x) => (x.decisions ?? []).map((d) => d.ruleCode ?? d.source).join(', ') },
              { title: 'Override', render: (x) => (x.overriddenBy ? `yes: ${x.overrideReason ?? ''}` : '') },
              { title: '', render: (x) => action('Why', () => modal('Decision', h('pre', { class: 'code' }, JSON.stringify(x.decisions, null, 2)))) },
            ],
            r.items ?? [],
            'No decisions stored in this period.',
            { tools: false },
          ),
        );
      } catch (e) {
        put(host, h('p', { class: 'form-error' }, e.message));
      }
    };
    from.addEventListener('change', go);
    go();
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, 'Every regulated sale stores the rules and versions that decided it. Overrides are listed with their reason.'),
      h('div', { class: 'toolbar' }, h('label', {}, 'Since ', from)),
      host,
    );
  };

  // ---- UC-323 / 324 recalls and trace ------------------------------------------------------------------------------------------------------------------------
  const traceTab = async () => {
    const opts = await batchOptions();
    const host = h('div');
    const sel = h('select', {}, ...opts.map((o) => h('option', { value: o.value }, o.label)));
    sel.addEventListener('change', async () => {
      const { batchId } = splitBatch(sel.value);
      if (!batchId) return put(host);
      try {
        const t = await api('GET', C(`trace${qs({ batch: batchId })}`));
        put(
          host,
          h(
            'p',
            { class: t.reconciles ? 'muted' : 'form-error' },
            t.reconciles
              ? 'The trace agrees with the stock movements of the batch.'
              : `The trace differs from stock movements: ${JSON.stringify(t.differences ?? '')}`,
          ),
          table(
            [
              { title: 'Date', render: (x) => x.date ?? x.at ?? '' },
              { title: 'What', render: (x) => plain(x.kind ?? x.type ?? '') },
              { title: 'Document', render: (x) => x.docNo ?? x.number ?? '' },
              { title: 'Party', render: (x) => x.customer ?? x.party ?? '' },
              { title: 'Qty', render: (x) => amt(x.qty) },
            ],
            t.events ?? t.rows ?? t.items ?? [],
            'No movement for this batch.',
            { tools: false },
          ),
        );
      } catch (e) {
        put(host, h('p', { class: 'form-error' }, e.message));
      }
    });
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, 'From the supplier receipt to every sale and return of one batch. Customer details are hidden unless your role allows them.'),
      h('label', {}, 'Batch ', sel),
      host,
    );
  };
  const recallsTab = async (show) => {
    const batches = await batchOptions();
    const list = await listTab(
      {
        path: C('recalls'),
        cols: [
          { title: 'Case', render: (x) => x.caseNo },
          { title: 'Title', render: (x) => x.title },
          { title: 'Source', render: (x) => plain(x.source) },
          { title: 'Severity', render: (x) => st(x.severity) },
          { title: 'Found', render: (x) => x.metrics?.found ?? '' },
          { title: 'Quarantined', render: (x) => x.metrics?.quarantinedUnits ?? '' },
          { title: 'Returned', render: (x) => x.metrics?.returned ?? '' },
          { title: 'Unresolved', render: (x) => x.metrics?.unresolved ?? '' },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        create: can('compliance.recall.manage')
          ? {
              label: 'Open recall',
              form: {
                title: 'Open recall',
                fields: [
                  { name: 'title', label: 'Title', required: true },
                  {
                    name: 'source',
                    label: 'Source',
                    type: 'select',
                    value: 'MANUFACTURER',
                    options: ['MANUFACTURER', 'REGULATOR', 'INTERNAL'].map((v) => ({ value: v, label: plain(v) })),
                  },
                  { name: 'noticeRef', label: 'Notice reference' },
                  { name: 'reason', label: 'Reason', type: 'textarea', required: true },
                  { name: 'severity', label: 'Severity', type: 'select', value: 'MEDIUM', options: SEVERITY },
                  { name: 'batch', label: 'Batch in scope', type: 'select', options: batches },
                ],
                submit: (v) => {
                  const b = splitBatch(v.batch);
                  return post(C('recalls'), {
                    title: v.title,
                    source: v.source,
                    noticeRef: textOrNull(v.noticeRef),
                    reason: v.reason,
                    severity: v.severity,
                    ...(b.skuId ? { scope: [{ skuId: b.skuId, batchId: b.batchId }] } : {}),
                  });
                },
              },
            }
          : null,
        rowActions: [
          {
            label: 'Open',
            run: async (x) =>
              modal(`${x.caseNo} ${x.title}`, h('pre', { class: 'code' }, JSON.stringify(await api('GET', C(`recalls/${x.id}`)), null, 2).slice(0, 20000))),
          },
          ...(can('compliance.recall.manage')
            ? [
                { label: 'Quarantine', show: (x) => x.status !== 'CLOSED', run: (x) => post(C(`recalls/${x.id}/quarantine`), {}, 'Quarantined').then(show) },
                {
                  label: 'Close',
                  show: (x) => x.status !== 'CLOSED',
                  run: (x) =>
                    ask('Close recall', 'Closing note', (v) => post(C(`recalls/${x.id}/close`), { note: v.reason, acceptUnresolved: true }, 'Closed')).then(
                      (r) => r && show(),
                    ),
                },
              ]
            : []),
        ],
      },
      show,
    );
    return list;
  };

  // ---- UC-325 / 333 cases and incidents -------------------------------------------------------------------------------------------------------------------
  const casesTab = async (show) => {
    const batches = await batchOptions();
    const cases = await listTab(
      {
        path: C('cases'),
        cols: [
          { title: 'Case', render: (x) => x.caseNo },
          { title: 'Kind', render: (x) => plain(x.kind) },
          { title: 'Description', render: (x) => x.description },
          { title: 'Severity', render: (x) => st(x.severity) },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        create: can('compliance.case.manage')
          ? {
              label: 'Log complaint or incident',
              form: {
                title: 'Product case',
                fields: [
                  {
                    name: 'kind',
                    label: 'Kind',
                    type: 'select',
                    value: 'COMPLAINT',
                    options: [
                      { value: 'COMPLAINT', label: 'Complaint' },
                      { value: 'INCIDENT', label: 'Incident' },
                    ],
                  },
                  { name: 'batch', label: 'Batch', type: 'select', options: batches },
                  { name: 'description', label: 'What happened', type: 'textarea', required: true },
                  { name: 'severity', label: 'Severity', type: 'select', value: 'LOW', options: SEVERITY },
                ],
                submit: (v) => {
                  const b = splitBatch(v.batch);
                  return post(C('cases'), { kind: v.kind, skuId: b.skuId, batchId: b.batchId, description: v.description, severity: v.severity });
                },
              },
            }
          : null,
        rowActions: can('compliance.case.manage')
          ? [
              { label: 'Triage', show: (x) => x.status === 'OPEN', run: (x) => post(C(`cases/${x.id}/triage`), {}, 'Triaged').then(show) },
              { label: 'Escalate', show: (x) => x.status !== 'CLOSED', run: (x) => post(C(`cases/${x.id}/escalate`), {}, 'Escalated').then(show) },
              {
                label: 'Close',
                show: (x) => x.status !== 'CLOSED',
                run: (x) => ask('Close case', 'Outcome', (v) => post(C(`cases/${x.id}/close`), { outcome: v.reason }, 'Closed')).then((r) => r && show()),
              },
            ]
          : [],
      },
      show,
    );
    const incidents = can('compliance.incident.view')
      ? await listTab(
          {
            path: C('incidents'),
            intro: 'Safety incidents are restricted. Only counts are kept, never names or health details.',
            cols: [
              { title: 'No.', render: (x) => x.incidentNo },
              { title: 'Type', render: (x) => plain(x.incidentType) },
              { title: 'Date', render: (x) => x.occurredOn },
              { title: 'People', render: (x) => x.peopleAffected },
              { title: 'Severity', render: (x) => st(x.severity) },
              { title: 'Status', render: (x) => st(x.status) },
            ],
            create: can('compliance.incident.report')
              ? {
                  label: 'Report incident',
                  form: {
                    title: 'Safety incident',
                    fields: [
                      {
                        name: 'incidentType',
                        label: 'Type',
                        type: 'select',
                        options: ['EXPOSURE', 'POISONING', 'SPILL', 'FIRE', 'CROP_DAMAGE', 'ANIMAL_HARM', 'STORAGE', 'OTHER'].map((v) => ({
                          value: v,
                          label: plain(v),
                        })),
                      },
                      { name: 'severity', label: 'Severity', type: 'select', value: 'LOW', options: SEVERITY },
                      { name: 'batch', label: 'Batch', type: 'select', options: batches },
                      { name: 'location', label: 'Location' },
                      {
                        name: 'occurredOn',
                        label: 'Date',
                        type: 'date',
                        value: localDay(),
                        required: true,
                        attrs: { max: localDay() },
                        hint: 'An incident has already happened: not a future date',
                      },
                      { name: 'peopleAffected', label: 'People affected (number)', type: 'number', value: '0' },
                      { name: 'summary', label: 'Summary', type: 'textarea', required: true },
                    ],
                    submit: (v) => {
                      const b = splitBatch(v.batch);
                      return post(C('incidents'), {
                        type: v.incidentType,
                        severity: v.severity,
                        skuId: b.skuId,
                        batchId: b.batchId,
                        location: textOrNull(v.location),
                        occurredOn: v.occurredOn,
                        peopleAffected: Number(v.peopleAffected || 0),
                        summary: v.summary,
                      });
                    },
                  },
                }
              : null,
          },
          show,
        )
      : null;
    return h('div', {}, section('Complaints and incidents', cases), incidents ? section('Safety incidents', incidents) : null);
  };

  // ---- UC-326 samples ----------------------------------------------------------------------------------------------------------------------------------------------
  const samplesTab = async (show) => {
    const batches = await batchOptions();
    const wh = (await api('GET', '/warehouses').catch(() => ({ items: [] }))).items ?? [];
    return listTab(
      {
        path: C('samples'),
        searchPlaceholder: 'Search by sample number, product, batch...',
        filters: [
          { label: 'All purposes', options: ['INTERNAL', 'AUTHORITY'].map((v) => [v, titleCase(v)]), test: (x, v) => x.purpose === v },
          { label: 'All statuses', options: ['TAKEN', 'RESULT_RECORDED', 'CLOSED'].map((v) => [v, titleCase(v)]), test: (x, v) => x.status === v },
          { label: 'Taken on', type: 'date', max: localDay(), test: (x, v) => x.takenOn === v },
        ],
        rowButtons: (x) => [
          {
            label: 'View',
            run: () =>
              viewDialog(`Sample ${x.sampleNo}`, [
                ['Product', x.skuCode],
                ['Batch', x.batchNo],
                ['Quantity', qtyText(x.qty)],
                ['Purpose', titleCase(x.purpose)],
                ['Authority', x.authority],
                ['Taken by', x.takenBy],
                ['Taken on', x.takenOn],
                ['Status', titleCase(x.status)],
              ]),
          },
          { label: 'Edit', disabled: true, why: 'A sample cannot be edited: its quantity has already left stock. Record the Result or the Custody instead.' },
          {
            label: 'Delete',
            danger: true,
            disabled: true,
            why: 'A sample cannot be deleted: it left stock through a recorded adjustment and is part of the custody trail.',
          },
        ],
        cols: [
          { title: 'Sample', render: (x) => x.sampleNo },
          { title: 'Product', render: (x) => productText(x, x.skuCode ?? '') },
          { title: 'Batch', render: (x) => x.batchNo ?? '' },
          { title: 'Qty', render: (x) => qtyText(x.qty) },
          { title: 'Purpose', render: (x) => titleCase(x.purpose) },
          { title: 'Taken', render: (x) => x.takenOn },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        create: can('compliance.sample.manage')
          ? {
              label: 'Take sample',
              form: {
                title: 'Take a sample',
                intro: 'The quantity leaves stock through an adjustment with a reason.',
                fields: [
                  { name: 'batch', label: 'Batch', type: 'select', required: true, options: batches },
                  { name: 'warehouseId', label: 'Warehouse', type: 'select', required: true, options: wh.map((w) => ({ value: w.id, label: w.name })) },
                  { name: 'qty', label: 'Quantity', type: 'number', required: true },
                  {
                    name: 'purpose',
                    label: 'Purpose',
                    type: 'select',
                    value: 'INTERNAL',
                    options: [
                      { value: 'INTERNAL', label: 'Internal' },
                      { value: 'AUTHORITY', label: 'Authority' },
                    ],
                  },
                  { name: 'authority', label: 'Authority' },
                  { name: 'takenBy', label: 'Taken by', required: true },
                  { name: 'takenOn', label: 'Date', type: 'date', value: localDay(), required: true, attrs: { max: localDay() } },
                ],
                submit: (v) => {
                  const b = splitBatch(v.batch);
                  return post(C('samples'), {
                    batchId: b.batchId,
                    warehouseId: v.warehouseId,
                    qty: v.qty,
                    purpose: v.purpose,
                    authority: textOrNull(v.authority),
                    takenBy: v.takenBy,
                    takenOn: v.takenOn,
                  });
                },
              },
            }
          : null,
        rowActions: can('compliance.sample.manage')
          ? [
              {
                label: 'Result',
                show: (x) => x.status !== 'CLOSED' && x.status !== 'RESULT_RECORDED',
                run: (x) =>
                  formDialog({
                    title: `Result of ${x.sampleNo}`,
                    fields: [
                      {
                        name: 'outcome',
                        label: 'Outcome',
                        type: 'select',
                        value: 'PASS',
                        options: ['PASS', 'FAIL', 'INCONCLUSIVE'].map((v) => ({ value: v, label: plain(v) })),
                      },
                      { name: 'lab', label: 'Laboratory' },
                      { name: 'reportRef', label: 'Report reference' },
                      { name: 'detail', label: 'Detail', type: 'textarea' },
                      {
                        name: 'batchAction',
                        label: 'Batch',
                        type: 'select',
                        value: 'NONE',
                        options: [
                          { value: 'NONE', label: 'Leave as is' },
                          { value: 'QUARANTINE', label: 'Quarantine' },
                        ],
                      },
                    ],
                    submit: (v) =>
                      post(
                        C(`samples/${x.id}/result`),
                        {
                          outcome: v.outcome,
                          lab: textOrNull(v.lab),
                          reportRef: textOrNull(v.reportRef),
                          detail: textOrNull(v.detail),
                          batchAction: v.batchAction,
                        },
                        'Result recorded',
                      ),
                  }).then((r) => r && show()),
              },
              {
                label: 'Custody',
                show: (x) => x.status !== 'CLOSED',
                run: (x) =>
                  formDialog({
                    title: `Custody of ${x.sampleNo}`,
                    fields: [
                      { name: 'fromParty', label: 'From', required: true },
                      { name: 'toParty', label: 'To', required: true },
                      { name: 'note', label: 'Note' },
                    ],
                    submit: (v) => post(C(`samples/${x.id}/custody`), { from: v.fromParty, to: v.toParty, note: textOrNull(v.note) }),
                  }).then((r) => r && show()),
              },
            ]
          : [],
      },
      show,
    );
  };

  // ---- UC-327 quarantine -------------------------------------------------------------------------------------------------------------------------------------------
  const quarantineTab = async (show) => {
    const batches = await batchOptions();
    const manage = can('compliance.quarantine.manage');
    return listTab(
      {
        path: C('quarantine'),
        intro: 'A quarantined batch cannot be sold. Release needs a different person to approve; destruction records the method and a witness.',
        cols: [
          { title: 'Case', render: (x) => x.caseNo },
          { title: 'Product', render: (x) => productText(x, x.skuCode ?? '') },
          { title: 'Batch', render: (x) => x.batchNo ?? '' },
          { title: 'Reason', render: (x) => plain(x.reasonCode) },
          { title: 'Detail', render: (x) => x.reason },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        create: manage
          ? {
              label: 'Quarantine a batch',
              form: {
                title: 'Quarantine a batch',
                fields: [
                  { name: 'batch', label: 'Batch', type: 'select', required: true, options: batches },
                  {
                    name: 'reasonCode',
                    label: 'Reason',
                    type: 'select',
                    value: 'SUSPECT',
                    options: ['CONTAMINATION', 'SUSPECT', 'RECALL', 'AUTHENTICITY', 'SAMPLE_FAIL', 'RESTRICTED_INGREDIENT', 'OTHER'].map((v) => ({
                      value: v,
                      label: plain(v),
                    })),
                  },
                  { name: 'reason', label: 'Details', type: 'textarea', required: true },
                ],
                submit: (v) => {
                  const b = splitBatch(v.batch);
                  return post(C('quarantine'), { batchId: b.batchId, reasonCode: v.reasonCode, reason: v.reason });
                },
              },
            }
          : null,
        rowActions: [
          ...(can('compliance.quarantine.approve')
            ? [
                {
                  label: 'Release',
                  show: (x) => x.status === 'QUARANTINED',
                  run: (x) =>
                    ask('Release stock', 'Why it is safe to sell', (v) => post(C(`quarantine/${x.id}/release`), { note: v.reason }, 'Released')).then(
                      (r) => r && show(),
                    ),
                },
              ]
            : []),
          ...(manage
            ? [
                {
                  label: 'Dispose',
                  show: (x) => x.status === 'QUARANTINED',
                  run: (x) =>
                    formDialog({
                      title: `Dispose ${x.caseNo}`,
                      intro: 'Destroying writes the stock off; returning sends it back to the supplier.',
                      fields: [
                        {
                          name: 'action',
                          label: 'Action',
                          type: 'select',
                          value: 'DESTROY',
                          options: [
                            { value: 'DESTROY', label: 'Destroy (written off)' },
                            { value: 'RETURN', label: 'Return to supplier' },
                          ],
                        },
                        { name: 'method', label: 'Method', required: true },
                        { name: 'witness', label: 'Witness (needed to destroy)' },
                        { name: 'evidenceRef', label: 'Evidence reference' },
                      ],
                      submit: (v) =>
                        post(
                          C(`quarantine/${x.id}/dispose`),
                          { action: v.action, method: v.method, witness: textOrNull(v.witness), evidenceRef: textOrNull(v.evidenceRef) },
                          'Done',
                        ),
                    }).then((r) => r && show()),
                },
              ]
            : []),
        ],
      },
      show,
    );
  };

  // ---- UC-332 authenticity ---------------------------------------------------------------------------------------------------------------------------------------------
  const authenticityTab = async (show) => {
    const batches = await batchOptions();
    return listTab(
      {
        path: C('authenticity-checks'),
        intro: 'Record a manufacturer code or QR check. A failed check puts the batch in quarantine.',
        searchPlaceholder: 'Search by product, code or date...',
        filters: [
          { label: 'Any place', options: ['RECEIPT', 'SALE', 'STOCK', 'OTHER'].map((v) => [v, titleCase(v)]), test: (x, v) => x.context === v },
          { label: 'Any result', options: ['VERIFIED', 'FAILED', 'UNVERIFIABLE'].map((v) => [v, titleCase(v)]), test: (x, v) => x.outcome === v },
          { label: 'Checked on', type: 'date', max: localDay(), test: (x, v) => (x.checkedAt ?? '').slice(0, 10) === v },
        ],
        rowButtons: (x) => [
          {
            label: 'View',
            run: () =>
              viewDialog(`Authenticity check ${(x.checkedAt ?? '').slice(0, 10)}`, [
                ['Product', x.skuCode],
                ['Batch', x.batchNo],
                ['Code or QR text', x.codeText],
                ['Where', titleCase(x.context)],
                ['Result', titleCase(x.outcome)],
                ['Note', x.note],
              ]),
          },
          { label: 'Edit', disabled: true, why: 'A check is an audit record and is not edited. Record a new check if the result changed.' },
          {
            label: 'Delete',
            danger: true,
            disabled: true,
            why: 'A check is an audit record and is never deleted. A failed check has already put its batch in quarantine.',
          },
        ],
        cols: [
          { title: 'Date', render: (x) => (x.checkedAt ?? '').slice(0, 10) },
          { title: 'Product', render: (x) => productText(x, x.skuCode ?? '') },
          { title: 'Code', render: (x) => x.codeText },
          { title: 'Where', render: (x) => titleCase(x.context) },
          { title: 'Result', render: (x) => st(x.outcome) },
        ],
        create: can('compliance.authenticity.manage')
          ? {
              label: 'Record check',
              form: {
                title: 'Authenticity check',
                fields: [
                  { name: 'batch', label: 'Batch', type: 'select', required: true, options: batches },
                  { name: 'codeText', label: 'Code or QR text', required: true },
                  {
                    name: 'context',
                    label: 'Where',
                    type: 'select',
                    value: 'RECEIPT',
                    options: ['RECEIPT', 'SALE', 'STOCK', 'OTHER'].map((v) => ({ value: v, label: plain(v) })),
                  },
                  {
                    name: 'outcome',
                    label: 'Result',
                    type: 'select',
                    value: 'VERIFIED',
                    options: ['VERIFIED', 'FAILED', 'UNVERIFIABLE'].map((v) => ({ value: v, label: plain(v) })),
                  },
                  { name: 'note', label: 'Note' },
                ],
                submit: (v) => {
                  const b = splitBatch(v.batch);
                  return post(C('authenticity-checks'), {
                    skuId: b.skuId,
                    batchId: b.batchId,
                    code: v.codeText,
                    context: v.context,
                    outcome: v.outcome,
                    note: textOrNull(v.note),
                  });
                },
              },
            }
          : null,
      },
      show,
    );
  };

  // ---- UC-331 report templates ------------------------------------------------------------------------------------------------------------------------------------
  const templatesTab = async (show) => {
    const r = await api('GET', C('report-templates'));
    const manage = can('compliance.reports.manage');
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, 'Regulator report templates take their data from the registers. Filing is outside the system.'),
      manage
        ? action('New template', () =>
            formDialog({
              title: 'Report template',
              fields: [
                { name: 'code', label: 'Code', required: true },
                { name: 'name', label: 'Name', required: true },
                { name: 'jurisdiction', label: 'Jurisdiction', required: true },
                { name: 'legalRef', label: 'Legal register entry', required: true },
                {
                  name: 'sourceKey',
                  label: 'Data from',
                  type: 'select',
                  value: 'pesticide_register',
                  options: [
                    'pesticide_register',
                    'fertilizer_register',
                    'seed_register',
                    'licence_status',
                    'restricted_impact',
                    'evaluation_log',
                    'recall_summary',
                    'hsn_summary',
                  ].map((v) => ({ value: v, label: plain(v) })),
                },
                { name: 'columns', label: 'Columns (keys of the source, comma separated)', required: true },
                {
                  name: 'periodKind',
                  label: 'Period',
                  type: 'select',
                  value: 'MONTH',
                  options: ['MONTH', 'QUARTER', 'YEAR', 'ANY'].map((v) => ({ value: v, label: plain(v) })),
                },
              ],
              submit: (v) =>
                post(C('report-templates'), {
                  code: v.code,
                  name: v.name,
                  jurisdiction: v.jurisdiction,
                  legalRef: v.legalRef,
                  sourceKey: v.sourceKey,
                  periodKind: v.periodKind,
                  columns: v.columns
                    .split(',')
                    .map((k) => ({ key: k.trim() }))
                    .filter((c) => c.key),
                }),
            }).then((x) => x && show()),
          )
        : null,
      table(
        [
          { title: 'Code', render: (t) => t.code },
          { title: 'Name', render: (t) => t.name },
          { title: 'Data from', render: (t) => plain(t.sourceKey) },
          { title: 'Version', render: (t) => t.version ?? '' },
          { title: 'Status', render: (t) => (t.status ? st(t.status) : '') },
          {
            title: '',
            render: (t) =>
              h(
                'span',
                { class: 'row-actions' },
                ...[
                  can('compliance.reports.approve') && t.draftVersionId
                    ? action('Approve', () => post(C(`report-template-versions/${t.draftVersionId}/approve`), {}, 'Approved').then(show))
                    : null,
                  manage && t.approvedVersion
                    ? action('Generate', async () => {
                        const ok = await formDialog({
                          title: `Generate ${t.code}`,
                          fields: [
                            { name: 'from', label: 'From', type: 'date', required: true },
                            { name: 'to', label: 'To', type: 'date', required: true },
                          ],
                          submit: (v) => post(C(`report-templates/${t.id}/generate`), { from: v.from, to: v.to }, 'Generated'),
                        });
                        if (ok) show();
                      })
                    : null,
                ].filter(Boolean),
              ),
          },
        ],
        (r.items ?? []).map((t) => {
          const vs = t.versions ?? [];
          const top = vs[0];
          return {
            ...t,
            version: top?.version ?? '',
            status: top?.status ?? '',
            draftVersionId: vs.find((x) => x.status === 'DRAFT')?.id ?? null,
            approvedVersion: vs.some((x) => x.status === 'APPROVED'),
          };
        }),
        'No template yet.',
        { tools: false },
      ),
    );
  };

  const reg = (p) => can('compliance.registers.view') && p;
  return [
    ['pesticide', 'Pesticide register', can('compliance.registers.view'), registerTab('pesticide-register', 'Pesticide stock and sale register')],
    ['fertilizer', 'Fertilizer register', can('compliance.registers.view'), registerTab('fertilizer-register', 'Fertilizer stock and sale register')],
    ['seed', 'Seed register', can('compliance.registers.view'), registerTab('seed-register', 'Seed lot register')],
    ['seedlots', 'Seed lots', reg(true), seedLotsTab],
    ['restricted', 'Restricted ingredients', can('compliance.restricted.manage') || can('compliance.registers.view'), restrictedTab],
    ['registrations', 'Product registrations', can('compliance.registration.manage') || can('compliance.registers.view'), registrationsTab],
    ['authorisations', 'Dealer authorisations', can('compliance.authorisation.manage'), authorisationsTab],
    ['vault', 'Document vault', can('compliance.vault.view') || can('compliance.docs.manage'), vaultTab],
    ['rules', 'Rules', can('compliance.rules.manage') || can('compliance.rules.approve'), rulesTab],
    ['evaluations', 'Decisions & overrides', can('compliance.evaluation.view'), evaluationsTab],
    ['recalls', 'Recalls', can('compliance.recall.manage'), recallsTab],
    ['trace', 'Batch trace', can('compliance.trace.view'), traceTab],
    ['cases', 'Cases & incidents', can('compliance.case.manage') || can('compliance.incident.report'), casesTab],
    ['samples', 'Samples', can('compliance.sample.manage'), samplesTab],
    ['quarantine', 'Quarantine', can('compliance.quarantine.manage') || can('compliance.quarantine.approve'), quarantineTab],
    ['authenticity', 'Authenticity', can('compliance.authenticity.manage'), authenticityTab],
    ['templates', 'Report templates', can('compliance.reports.manage'), templatesTab],
  ];
}
