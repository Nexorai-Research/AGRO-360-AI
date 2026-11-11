// M05 Inventory, Batch & Warehouse: stock view, ledger, opening stock, adjustments, transfers, expiry, reorder rules and alerts, valuation.
// Screens only shape the experience; the API authorises and validates every call. Quantities travel as text so no precision is lost.
// NOT yet exercised in a real browser (see docs/modules/M05-status.md): API behaviour is covered by tests, the screens are not.
import { api, qs } from '../api.js';
import { action, badge, formDialog, h, page, section, table, toast } from '../ui.js';

const TABS = [
  { key: 'stock', label: 'Stock', need: 'inventory.view' },
  { key: 'ledger', label: 'Stock ledger', need: 'inventory.view' },
  { key: 'opening', label: 'Opening stock', need: 'inventory.opening' },
  { key: 'adjust', label: 'Adjustments', need: 'inventory.view' },
  { key: 'transfer', label: 'Transfers', need: 'inventory.view' },
  { key: 'expiry', label: 'Expiry & batches', need: 'inventory.view' },
  { key: 'reorder', label: 'Reorder & alerts', need: 'inventory.view' },
  { key: 'valuation', label: 'Valuation', need: 'inventory.value.view' },
];
const num = (v) =>
  v === null || v === undefined
    ? '-'
    : String(v)
        .replace(/(\.\d*?)0+$/, '$1')
        .replace(/\.$/, '');
const money = (v) => (v === null || v === undefined ? 'hidden' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const STATUS_KIND = {
  DRAFT: 'off',
  SUBMITTED: 'warn',
  APPROVED: 'ok',
  REJECTED: 'err',
  CANCELLED: 'off',
  POSTED: 'ok',
  ACTIVE: 'ok',
  QUARANTINED: 'warn',
  EXPIRED: 'err',
  CLOSED: 'off',
  PENDING: 'warn',
};

export async function inventoryPage(ctx) {
  const has = (p) => ctx.perms.includes(p);
  const tabs = TABS.filter((t) => has(t.need));
  const root = h('div');
  let current = tabs[0]?.key;
  let lookups = null;

  async function load() {
    if (!lookups) {
      const [branches, warehouses] = await Promise.all([api('GET', '/branches'), api('GET', '/warehouses')]);
      lookups = {
        branches: branches.items ?? branches,
        warehouses: warehouses.items ?? warehouses,
        products: [],
      };
      const p = await api('GET', `/products${qs({ limit: 200, status: 'ACTIVE' })}`).catch(() => ({ items: [] }));
      lookups.products = p.items;
    }
  }
  const whName = (id) => lookups.warehouses.find((w) => w.id === id)?.name ?? '?';
  const skuOptions = () => lookups.products.map((p) => ({ value: p.id, label: `${p.code} - ${p.name}` }));
  const whOptions = (filter = () => true) => lookups.warehouses.filter(filter).map((w) => ({ value: w.id, label: `${w.name} (${w.kind})` }));
  const branchOptions = () => lookups.branches.map((b) => ({ value: b.id, label: b.name }));

  const views = { stock, ledger, opening, adjust, transfer, expiry, reorder, valuation };
  async function show() {
    const body = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
    root.replaceChildren(
      page(
        'Inventory',
        'Stock by branch, warehouse and batch. Every number is a sum of the stock ledger; corrections are new documents, never edits.',
        h(
          'div',
          { class: 'tabs', role: 'tablist' },
          tabs.map((t) => h('button', { class: `tab${t.key === current ? ' on' : ''}`, role: 'tab', onClick: () => ((current = t.key), show()) }, t.label)),
        ),
        body,
      ),
    );
    try {
      body.replaceChildren(await views[current]());
    } catch (e) {
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
    }
  }
  const refresh = () => show();

  // ---- UC-068 stock ---------------------------------------------------------------------------------------------------------------------
  const stockFilter = { q: '', branch: '' };
  async function stock() {
    const r = await api('GET', `/inventory/stock${qs({ q: stockFilter.q, branch: stockFilter.branch, limit: 200 })}`);
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: 'Search product code or name',
          value: stockFilter.q,
          onChange: (e) => ((stockFilter.q = e.target.value.trim()), refresh()),
        }),
        h(
          'select',
          { onChange: (e) => ((stockFilter.branch = e.target.value), refresh()) },
          [{ value: '', label: 'All branches' }, ...branchOptions()].map((o) =>
            h('option', { value: o.value, selected: o.value === stockFilter.branch || null }, o.label),
          ),
        ),
      ),
      table(
        [
          { title: 'Product', render: (x) => h('div', {}, h('strong', {}, x.skuName), h('div', { class: 'muted small' }, x.skuCode)) },
          { title: 'Branch / warehouse', render: (x) => `${x.branchName} / ${x.warehouseCode}${x.sellable ? '' : ' (not sellable)'}` },
          { title: 'Batch', render: (x) => (x.batchNo ? `${x.batchNo}${x.expiryDate ? ` - exp ${x.expiryDate}` : ''}` : '-') },
          { title: 'On hand', render: (x) => num(x.onHand) },
          { title: 'Reserved', render: (x) => num(x.reserved) },
          { title: 'Available', render: (x) => num(x.available) },
          { title: 'In transit', render: (x) => num(x.inTransit) },
          { title: 'Value', render: (x) => (x.value === null ? 'hidden' : money(x.value)) },
        ],
        r.items,
        'No stock yet. Post opening stock to load what you hold today.',
      ),
      h('p', { class: 'muted small' }, `${r.total} rows. Value is shown only to people allowed to see cost.`),
    );
  }

  // ---- UC-067 / UC-084 ledger -----------------------------------------------------------------------------------------------------------
  const ledgerFilter = { product: '', type: '' };
  async function ledger() {
    const r = await api('GET', `/inventory/ledger${qs({ product: ledgerFilter.product, type: ledgerFilter.type, limit: 200 })}`);
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h(
          'select',
          { onChange: (e) => ((ledgerFilter.product = e.target.value), refresh()) },
          [{ value: '', label: 'All products' }, ...skuOptions()].map((o) =>
            h('option', { value: o.value, selected: o.value === ledgerFilter.product || null }, o.label),
          ),
        ),
        h(
          'select',
          { onChange: (e) => ((ledgerFilter.type = e.target.value), refresh()) },
          [
            '',
            'OPENING',
            'GRN_RECEIPT',
            'SALE_ISSUE',
            'TRANSFER_OUT',
            'TRANSFER_IN',
            'ADJUST_PLUS',
            'ADJUST_MINUS',
            'QUARANTINE_OUT',
            'QUARANTINE_IN',
            'DAMAGE_WRITEOFF',
          ].map((t) => h('option', { value: t, selected: t === ledgerFilter.type || null }, t || 'All movement types')),
        ),
      ),
      table(
        [
          { title: 'Date', render: (m) => m.businessDate },
          { title: 'Type', render: (m) => m.movementType },
          { title: 'Product', render: (m) => `${m.skuCode}${m.batchNo ? ` / ${m.batchNo}` : ''}` },
          { title: 'Warehouse', render: (m) => m.warehouseCode },
          { title: 'Qty', render: (m) => num(m.qty) },
          { title: 'Value', render: (m) => (m.value === null ? 'hidden' : money(m.value)) },
          { title: 'Document', render: (m) => (m.sourceType ? `${m.sourceType}${m.reasonCode ? ` (${m.reasonCode})` : ''}` : '-') },
          { title: 'Running balance', render: (m) => num(m.runningBalance) },
        ],
        r.items,
        'No movements match.',
      ),
      r.currentBalance !== null
        ? h('p', { class: 'muted small' }, `Current balance for this product: ${num(r.currentBalance)}`)
        : h('p', { class: 'muted small' }, 'Pick one product to see its running balance.'),
    );
  }

  // ---- UC-066 opening stock -----------------------------------------------------------------------------------------------------------------
  async function opening() {
    const list = await api('GET', '/inventory/opening');
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h('button', { class: 'btn primary', onClick: () => openingDialog() }, 'Enter opening stock'),
        h('button', { class: 'btn', onClick: () => openingImport() }, 'Import CSV'),
      ),
      h('p', { class: 'muted' }, 'Opening stock is posted once per product and batch, with a matching journal against Opening Balance Equity.'),
      table(
        [
          { title: 'As on', render: (o) => o.asOnDate },
          { title: 'Warehouse', render: (o) => whName(o.warehouseId) },
          { title: 'Lines', render: (o) => o.lineCount },
          { title: 'Value', render: (o) => money(o.totalValue) },
          { title: 'Late', render: (o) => (o.late ? badge('after transactions', 'warn') : '-') },
        ],
        list.items,
        'No opening stock posted yet.',
      ),
    );
  }
  function openingDialog() {
    return formDialog({
      title: 'Opening stock (one line; use import for many)',
      fields: [
        { name: 'warehouseId', label: 'Warehouse', type: 'select', required: true, options: whOptions((w) => w.status === 'ACTIVE') },
        { name: 'asOnDate', label: 'As on date', type: 'date', required: true },
        { name: 'skuId', label: 'Product', type: 'select', required: true, options: skuOptions() },
        { name: 'batchNo', label: 'Batch number', hint: 'Needed for batch-tracked products' },
        { name: 'expiryDate', label: 'Expiry date', type: 'date', hint: 'Needed for products that expire' },
        { name: 'qty', type: 'number', label: 'Quantity (base unit)', required: true },
        { name: 'unitCost', type: 'number', label: 'Unit cost', required: true },
        { name: 'reason', label: 'Reason', hint: 'Required when other stock transactions already exist in the warehouse (Franchise Admin only)' },
      ],
      submit: async (v) => {
        const line = { skuId: v.skuId, qty: v.qty, unitCost: v.unitCost };
        if (v.batchNo) line.batchNo = v.batchNo;
        if (v.expiryDate) line.expiryDate = v.expiryDate;
        const body = { warehouseId: v.warehouseId, asOnDate: v.asOnDate, lines: [line] };
        if (v.reason) body.reason = v.reason;
        await api('POST', '/inventory/opening', { body });
      },
    }).then((r) => r && (toast('Opening stock posted'), refresh()));
  }
  function openingImport() {
    return formDialog({
      title: 'Import opening stock',
      intro:
        'Paste CSV with the header: skuCode,batchNo,mfgDate,expiryDate,qty,unitCost. The file is checked in full first; nothing is posted if any row is wrong.',
      fields: [
        { name: 'warehouseId', label: 'Warehouse', type: 'select', required: true, options: whOptions((w) => w.status === 'ACTIVE') },
        { name: 'asOnDate', label: 'As on date', type: 'date', required: true },
        { name: 'csv', label: 'CSV rows', type: 'textarea', required: true },
        { name: 'reason', label: 'Reason (only if stock transactions already exist)' },
      ],
      submitLabel: 'Check and post',
      submit: async (v) => {
        const rows = v.csv
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const head = rows
          .shift()
          ?.split(',')
          .map((x) => x.trim());
        if (!head || !head.includes('skuCode') || !head.includes('qty') || !head.includes('unitCost'))
          throw new Error('The first line must be the header: skuCode,batchNo,mfgDate,expiryDate,qty,unitCost');
        const lines = rows.map((r) => {
          const c = r.split(',').map((x) => x.trim());
          const o = {};
          head.forEach((k, i) => c[i] && (o[k] = c[i]));
          return o;
        });
        const body = { warehouseId: v.warehouseId, asOnDate: v.asOnDate, lines };
        if (v.reason) body.reason = v.reason;
        const dry = await api('POST', '/inventory/opening/import', { body: { ...body, dryRun: true } });
        await api('POST', '/inventory/opening/import', { body });
        toast(`${dry.lineCount} lines posted, value ${money(dry.totalValue)}`);
      },
    }).then((r) => r && refresh());
  }

  // ---- UC-070 adjustments ---------------------------------------------------------------------------------------------------------------------
  async function adjust() {
    const r = await api('GET', '/inventory/adjustments?limit=100');
    return h(
      'div',
      {},
      has('inventory.adjust.create')
        ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => adjustDialog() }, 'New adjustment'))
        : null,
      h('p', { class: 'muted' }, 'An adjustment needs a reason and a second person to approve it. A rejected adjustment stays on record with no stock effect.'),
      table(
        [
          { title: 'Number', render: (a) => a.number },
          { title: 'Date', render: (a) => a.adjustmentDate },
          { title: 'Reason', render: (a) => a.reasonCode },
          { title: 'Value', render: (a) => (a.totalValue === null ? '-' : money(a.totalValue)) },
          { title: 'Status', render: (a) => badge(a.status, STATUS_KIND[a.status]) },
          { title: '', render: (a) => adjustActions(a) },
        ],
        r.items,
        'No adjustments yet.',
      ),
    );
  }
  function adjustActions(a) {
    const out = [];
    if (a.status === 'DRAFT' && has('inventory.adjust.create')) {
      out.push(action('Submit', () => api('POST', `/inventory/adjustments/${a.id}/submit`), { after: refresh }));
      out.push(action('Cancel', () => api('POST', `/inventory/adjustments/${a.id}/cancel`), { after: refresh }));
    }
    if (a.status === 'SUBMITTED' && has('inventory.adjust.approve')) {
      out.push(action('Approve', () => api('POST', `/inventory/adjustments/${a.id}/approve`), { cls: 'btn small primary', after: refresh }));
      out.push(
        action(
          'Reject',
          async () => {
            const v = await formDialog({ title: `Reject ${a.number}`, fields: [{ name: 'note', label: 'Reason', required: true }], submitLabel: 'Reject' });
            if (v) await api('POST', `/inventory/adjustments/${a.id}/reject`, { body: { note: v.note } });
          },
          { after: refresh },
        ),
      );
    }
    if (a.status === 'SUBMITTED' && has('inventory.adjust.create'))
      out.push(action('Withdraw', () => api('POST', `/inventory/adjustments/${a.id}/cancel`), { after: refresh }));
    return h('div', { class: 'row-actions' }, out);
  }
  async function adjustDialog() {
    const batches = await api('GET', '/inventory/batches?withStockOnly=true&limit=500');
    const options = batches.items.map((b) => ({ value: `${b.skuId}|${b.id}`, label: `${b.skuCode} / ${b.batchNo} (on hand ${num(b.onHand)})` }));
    return formDialog({
      title: 'New stock adjustment',
      fields: [
        { name: 'branchId', label: 'Branch', type: 'select', required: true, options: branchOptions() },
        { name: 'warehouseId', label: 'Warehouse', type: 'select', required: true, options: whOptions((w) => w.status === 'ACTIVE') },
        {
          name: 'reasonCode',
          label: 'Reason',
          type: 'select',
          required: true,
          options: ['DAMAGE', 'LEAKAGE', 'THEFT', 'SAMPLE', 'FOUND', 'OTHER'].map((x) => ({ value: x, label: x })),
        },
        { name: 'batch', label: 'Product / batch', type: 'select', required: true, options },
        { name: 'qtyDelta', type: 'number', label: 'Quantity (use - for a decrease)', required: true },
        { name: 'unitCost', type: 'number', label: 'Unit cost (stock found only)' },
        { name: 'remarks', label: 'Remarks' },
      ],
      submit: async (v) => {
        const [skuId, batchId] = v.batch.split('|');
        const line = { warehouseId: v.warehouseId, skuId, batchId, qtyDelta: v.qtyDelta };
        if (v.unitCost) line.unitCost = v.unitCost;
        const body = { branchId: v.branchId, reasonCode: v.reasonCode, lines: [line] };
        if (v.remarks) body.remarks = v.remarks;
        await api('POST', '/inventory/adjustments', { body });
      },
    }).then((r) => r && (toast('Draft saved - submit it for approval'), refresh()));
  }

  // ---- UC-071 / UC-078 / UC-080 transfers ------------------------------------------------------------------------------------------------------
  async function transfer() {
    const r = await api('GET', '/inventory/transfers?limit=100');
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        has('inventory.transfer') ? h('button', { class: 'btn primary', onClick: () => transferDialog() }, 'New transfer') : null,
        has('inventory.damage') ? h('button', { class: 'btn', onClick: () => damageDialog() }, 'Move to damaged stock') : null,
        has('inventory.damage') ? h('button', { class: 'btn', onClick: () => writeOffDialog() }, 'Write off') : null,
      ),
      h(
        'p',
        { class: 'muted' },
        'Transfers inside a branch move stock at cost with no journal. Earliest-expiring batches go first unless you choose a batch. Transfers between branches are not available yet.',
      ),
      table(
        [
          { title: 'Number', render: (t) => t.number },
          { title: 'Date', render: (t) => t.transferDate },
          { title: 'From', render: (t) => whName(t.fromWarehouseId) },
          { title: 'To', render: (t) => whName(t.toWarehouseId) },
          { title: 'Purpose', render: (t) => badge(t.purpose, t.purpose === 'TRANSFER' ? 'ok' : 'warn') },
          { title: 'Status', render: (t) => badge(t.status, STATUS_KIND[t.status]) },
        ],
        r.items,
        'No transfers yet.',
      ),
    );
  }
  function transferDialog() {
    return formDialog({
      title: 'Transfer stock between warehouses of a branch',
      fields: [
        { name: 'fromWarehouseId', label: 'From', type: 'select', required: true, options: whOptions((w) => w.status === 'ACTIVE') },
        { name: 'toWarehouseId', label: 'To', type: 'select', required: true, options: whOptions((w) => w.status === 'ACTIVE') },
        { name: 'skuId', label: 'Product', type: 'select', required: true, options: skuOptions() },
        { name: 'qty', type: 'number', label: 'Quantity (base unit)', required: true },
        { name: 'remarks', label: 'Remarks' },
      ],
      submit: async (v) => {
        const body = { fromWarehouseId: v.fromWarehouseId, toWarehouseId: v.toWarehouseId, lines: [{ skuId: v.skuId, qty: v.qty }] };
        if (v.remarks) body.remarks = v.remarks;
        await api('POST', '/inventory/transfers/internal', { body });
      },
    }).then((r) => r && (toast('Transfer posted'), refresh()));
  }
  function damageDialog() {
    return formDialog({
      title: 'Move stock to damaged stock',
      fields: [
        { name: 'fromWarehouseId', label: 'From', type: 'select', required: true, options: whOptions((w) => w.sellable) },
        { name: 'skuId', label: 'Product', type: 'select', required: true, options: skuOptions() },
        { name: 'qty', type: 'number', label: 'Quantity', required: true },
        {
          name: 'reasonCode',
          label: 'Reason',
          type: 'select',
          required: true,
          options: ['DAMAGED', 'LEAKAGE', 'PEST', 'MOISTURE', 'EXPIRED', 'OTHER'].map((x) => ({ value: x, label: x })),
        },
      ],
      submit: (v) =>
        api('POST', '/inventory/damage', { body: { fromWarehouseId: v.fromWarehouseId, reasonCode: v.reasonCode, lines: [{ skuId: v.skuId, qty: v.qty }] } }),
    }).then((r) => r && (toast('Moved to damaged stock'), refresh()));
  }
  function writeOffDialog() {
    return formDialog({
      title: 'Write off damaged or expired stock',
      intro: 'Posts a loss against Inventory write-off. Above your limit, raise a stock adjustment with reason DAMAGE instead.',
      fields: [
        { name: 'warehouseId', label: 'Warehouse (damaged / quarantine)', type: 'select', required: true, options: whOptions((w) => !w.sellable) },
        { name: 'skuId', label: 'Product', type: 'select', required: true, options: skuOptions() },
        { name: 'qty', type: 'number', label: 'Quantity', required: true },
        {
          name: 'reasonCode',
          label: 'Reason',
          type: 'select',
          required: true,
          options: ['DAMAGED', 'LEAKAGE', 'PEST', 'MOISTURE', 'EXPIRED', 'OTHER'].map((x) => ({ value: x, label: x })),
        },
      ],
      submitLabel: 'Write off',
      submit: (v) =>
        api('POST', '/inventory/damage/write-off', { body: { warehouseId: v.warehouseId, reasonCode: v.reasonCode, lines: [{ skuId: v.skuId, qty: v.qty }] } }),
    }).then((r) => r && (toast('Written off'), refresh()));
  }

  // ---- UC-077 / UC-078 expiry --------------------------------------------------------------------------------------------------------------------
  async function expiry() {
    const [near, expired, ext] = await Promise.all([
      api('GET', '/inventory/batches?expiringWithinDays=60&limit=200'),
      api('GET', '/inventory/batches?expired=true&limit=200'),
      api('GET', '/inventory/batch-extensions?status=PENDING'),
    ]);
    const cols = [
      { title: 'Product', render: (b) => `${b.skuCode} - ${b.skuName}` },
      { title: 'Batch', render: (b) => b.batchNo },
      { title: 'Expiry', render: (b) => `${b.expiryDate ?? '-'}${b.daysToExpiry !== null ? ` (${b.daysToExpiry} days)` : ''}` },
      { title: 'On hand', render: (b) => num(b.onHand) },
      { title: 'Value at risk', render: (b) => (b.valueAtRisk === null ? 'hidden' : money(b.valueAtRisk)) },
      { title: 'Status', render: (b) => badge(b.status, STATUS_KIND[b.status]) },
      { title: '', render: (b) => batchActions(b) },
    ];
    return h(
      'div',
      {},
      has('inventory.jobs.run')
        ? h(
            'div',
            { class: 'toolbar' },
            action(
              'Run expiry & alert jobs now',
              async () => {
                const r = await api('POST', '/inventory/jobs/run');
                toast(`${r.expired} batches marked expired, ${r.nearExpiry.opened} near-expiry and ${r.lowStock.opened} low-stock alerts opened`);
              },
              { cls: 'btn', after: refresh },
            ),
          )
        : null,
      section('Expiring within 60 days', table(cols, near.items, 'Nothing is close to expiry.')),
      section('Expired stock (blocked from sale)', table(cols, expired.items, 'No expired stock on hand.')),
      section(
        'Expiry extensions waiting for approval',
        table(
          [
            { title: 'Batch', render: (x) => `${x.skuCode} / ${x.batchNo}` },
            { title: 'New expiry', render: (x) => x.newExpiry },
            { title: 'Reason', render: (x) => x.reason },
            { title: 'Document', render: (x) => x.documentRef },
            {
              title: '',
              render: (x) =>
                has('inventory.batch.extend.approve')
                  ? h('div', { class: 'row-actions' }, [
                      action(
                        'Approve',
                        async () => {
                          const v = await formDialog({ title: 'Approve extension', fields: [{ name: 'note', label: 'Note', required: true }] });
                          if (v) await api('POST', `/inventory/batch-extensions/${x.id}/approve`, { body: { note: v.note } });
                        },
                        { cls: 'btn small primary', after: refresh },
                      ),
                      action(
                        'Reject',
                        async () => {
                          const v = await formDialog({ title: 'Reject extension', fields: [{ name: 'note', label: 'Reason', required: true }] });
                          if (v) await api('POST', `/inventory/batch-extensions/${x.id}/reject`, { body: { note: v.note } });
                        },
                        { after: refresh },
                      ),
                    ])
                  : '-',
            },
          ],
          ext.items,
          'No pending requests.',
        ),
      ),
    );
  }
  function batchActions(b) {
    const out = [];
    const ask = async (title, label) => formDialog({ title, fields: [{ name: 'reason', label, required: true }] });
    if (b.status === 'ACTIVE' && has('inventory.batch.manage'))
      out.push(
        action(
          'Block',
          async () => {
            const v = await ask(`Block ${b.batchNo}`, 'Reason');
            if (v) await api('POST', `/inventory/batches/${b.id}/block`, { body: { reason: v.reason } });
          },
          { after: refresh },
        ),
      );
    if (b.status === 'QUARANTINED' && has('inventory.batch.unblock'))
      out.push(
        action(
          'Release',
          async () => {
            const v = await ask(`Release ${b.batchNo}`, 'Reason');
            if (v) await api('POST', `/inventory/batches/${b.id}/unblock`, { body: { reason: v.reason } });
          },
          { after: refresh },
        ),
      );
    if (['EXPIRED', 'ACTIVE', 'QUARANTINED'].includes(b.status) && has('inventory.batch.manage'))
      out.push(
        action(
          'Request extension',
          async () => {
            const v = await formDialog({
              title: `Extend expiry of ${b.batchNo}`,
              intro: 'A different person must approve. Note the re-test certificate or document number; uploading the file itself is not available yet.',
              fields: [
                { name: 'newExpiry', label: 'New expiry date', type: 'date', required: true },
                { name: 'reason', label: 'Reason', required: true },
                { name: 'documentRef', label: 'Document reference', required: true },
              ],
            });
            if (v) await api('POST', `/inventory/batches/${b.id}/extend`, { body: v });
          },
          { after: refresh },
        ),
      );
    return h('div', { class: 'row-actions' }, out);
  }

  // ---- UC-075 / UC-076 / UC-302 reorder rules and alerts ----------------------------------------------------------------------------------------
  async function reorder() {
    const [rules, alerts] = await Promise.all([api('GET', '/inventory/reorder-rules?limit=200'), api('GET', '/alerts?type=LOW_STOCK')]);
    return h(
      'div',
      {},
      section(
        'Low-stock alerts',
        table(
          [
            { title: 'Product', render: (a) => `${a.skuCode} - ${a.skuName}` },
            { title: 'Branch', render: (a) => a.branchName },
            { title: 'Available', render: (a) => num(a.qty) },
            { title: 'Reorder level', render: (a) => num(a.threshold) },
            { title: 'Since', render: (a) => a.openedAt.slice(0, 10) },
          ],
          alerts.items,
          'No open alerts - stock is above every reorder level.',
        ),
        h(
          'p',
          { class: 'muted small' },
          'Alerts open once per product and branch and close themselves when stock recovers. Sending them by SMS/WhatsApp needs the communications module (not built).',
        ),
      ),
      section(
        'Reorder levels',
        has('inventory.reorder.manage')
          ? h(
              'div',
              { class: 'toolbar' },
              h('button', { class: 'btn primary', onClick: () => ruleDialog() }, 'Set reorder level'),
              h('button', { class: 'btn', onClick: () => suggestDialog() }, 'Suggest from sales'),
            )
          : null,
        table(
          [
            { title: 'Product', render: (x) => `${x.skuCode} - ${x.skuName}` },
            { title: 'Branch', render: (x) => x.branchName ?? 'All branches (default)' },
            { title: 'Minimum', render: (x) => num(x.minQty) },
            { title: 'Reorder at', render: (x) => num(x.reorderLevel) },
            { title: 'Maximum', render: (x) => num(x.maxQty) },
            { title: 'Order qty', render: (x) => num(x.reorderQty) },
          ],
          rules.items,
          'No reorder levels set.',
        ),
      ),
    );
  }
  function ruleDialog(preset = {}) {
    return formDialog({
      title: 'Reorder level',
      intro: 'Minimum <= reorder level <= maximum. Leave the branch empty to set the default for every branch without its own rule.',
      fields: [
        { name: 'skuId', label: 'Product', type: 'select', required: true, options: skuOptions(), value: preset.skuId },
        {
          name: 'branchId',
          label: 'Branch',
          type: 'select',
          options: [{ value: '', label: 'All branches (default)' }, ...branchOptions()],
          value: preset.branchId ?? '',
        },
        { name: 'minQty', type: 'number', label: 'Minimum', required: true, value: preset.minQty },
        { name: 'reorderLevel', type: 'number', label: 'Reorder level', required: true, value: preset.reorderLevel },
        { name: 'maxQty', type: 'number', label: 'Maximum', required: true, value: preset.maxQty },
        { name: 'reorderQty', type: 'number', label: 'Reorder quantity', required: true, value: preset.reorderQty },
      ],
      submit: (v) => {
        const [mn, rl, mx] = [Number(v.minQty), Number(v.reorderLevel), Number(v.maxQty)];
        if (!(mn <= rl && rl <= mx))
          throw new Error('Minimum must not be more than the reorder level, and the reorder level must not be more than the maximum');
        const rule = { skuId: v.skuId, minQty: v.minQty, reorderLevel: v.reorderLevel, maxQty: v.maxQty, reorderQty: v.reorderQty };
        if (v.branchId) rule.branchId = v.branchId;
        return api('PUT', '/inventory/reorder-rules', { body: { rules: [rule] } });
      },
    }).then((r) => r && (toast('Saved'), refresh()));
  }
  async function suggestDialog() {
    const v = await formDialog({
      title: 'Suggest a reorder level from sales',
      intro: 'Uses the last 90 days of sales of this product at the branch. Nothing is saved until you accept it.',
      fields: [
        { name: 'skuId', label: 'Product', type: 'select', required: true, options: skuOptions() },
        { name: 'branchId', label: 'Branch', type: 'select', required: true, options: branchOptions() },
        { name: 'leadTimeDays', type: 'number', label: 'Supplier lead time (days)', required: true, value: '7' },
        { name: 'safetyDays', type: 'number', label: 'Safety days', required: true, value: '3' },
      ],
      submitLabel: 'Calculate',
    });
    if (!v) return;
    const s = await api(
      'GET',
      `/inventory/reorder-suggestion${qs({ product: v.skuId, branch: v.branchId, leadTimeDays: v.leadTimeDays, safetyDays: v.safetyDays })}`,
    );
    return ruleDialog({
      skuId: v.skuId,
      branchId: v.branchId,
      minQty: s.suggestedMinQty,
      reorderLevel: s.suggestedReorderLevel,
      maxQty: s.suggestedMaxQty,
      reorderQty: s.suggestedReorderQty,
    });
  }

  // ---- UC-079 valuation ---------------------------------------------------------------------------------------------------------------------
  const valFilter = { asOn: '', groupBy: 'sku' };
  async function valuation() {
    const r = await api('GET', `/inventory/valuation${qs(valFilter)}`);
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h('label', {}, 'As on ', h('input', { type: 'date', value: valFilter.asOn, onChange: (e) => ((valFilter.asOn = e.target.value), refresh()) })),
        h(
          'select',
          { onChange: (e) => ((valFilter.groupBy = e.target.value), refresh()) },
          [
            ['sku', 'By product and branch'],
            ['warehouse', 'By warehouse'],
          ].map(([v, l]) => h('option', { value: v, selected: v === valFilter.groupBy || null }, l)),
        ),
      ),
      r.warning ? h('p', { class: 'form-error' }, r.warning) : null,
      h(
        'p',
        {},
        h('strong', {}, `Total value as on ${r.asOn}: ${money(r.totalValue)}`),
        ` - quantity ${num(r.totalQty)} - valued at ${r.valuedBy.replace('_', ' ').toLowerCase()}`,
      ),
      table(
        [
          { title: 'Product', render: (x) => `${x.skuCode} - ${x.skuName}` },
          { title: 'Branch', render: (x) => x.branchName + (x.warehouseCode ? ` / ${x.warehouseCode}` : '') },
          { title: 'Quantity', render: (x) => num(x.qty) },
          { title: 'Average cost', render: (x) => (x.avgCost === null ? '-' : money(x.avgCost)) },
          { title: 'Value', render: (x) => money(x.value) },
        ],
        r.rows,
        'No stock on that date.',
      ),
    );
  }

  ctx.mount(root);
  await load();
  await show();
}
