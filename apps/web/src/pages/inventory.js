// M05 Inventory, Batch & Warehouse: stock view, ledger, opening stock, adjustments, transfers, expiry, reorder rules and alerts, valuation.
// Screens only shape the experience; the API authorises and validates every call. Quantities travel as text so no precision is lost.
// NOT yet exercised in a real browser (see docs/modules/M05-status.md): API behaviour is covered by tests, the screens are not.
import { api, qs } from '../api.js';
import { actionLabel } from '../admin-labels.js';
import { inventoryDashboard } from './inventory-dashboard.js';
import {
  actionGroup,
  action,
  actionRow,
  badge,
  confirmDialog,
  filteredTable,
  formDialog,
  h,
  page,
  peekHandoff,
  rowBtns,
  section,
  toast,
  viewDialog,
} from '../ui.js';

const TABS = [
  { key: 'dashboard', label: 'Dashboard', need: 'inventory.view' },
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
/** PART_RECEIVED -> "Part Received": the values stay in capitals for the API, the screen shows Title Case. */
const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
/** Movement types read as plain words: GRN_RECEIPT is a Goods Receipt. */
const movementLabel = (t) => ({ GRN_RECEIPT: 'Goods Receipt' })[t] ?? titleCase(t);
// the person's own calendar day (not the UTC day, which is yesterday in India before 5:30 am)
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** A read-only list inside a dialog. */
const vTable = (heads, rows) =>
  h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      {},
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          heads.map((t) => h('th', {}, t)),
        ),
      ),
      h(
        'tbody',
        {},
        rows.map((r) =>
          h(
            'tr',
            {},
            r.map((c) => h('td', {}, c ?? '')),
          ),
        ),
      ),
    ),
  );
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
  const handed = peekHandoff();
  if (handed?.tab && tabs.some((t) => t.key === handed.tab)) current = handed.tab;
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
  // a stock row names its warehouse as the counter and the pickers do ("Shop"), not by its code; the code stands in for one that is not in the list
  const whOf = (row) => lookups.warehouses.find((w) => w.id === row.warehouseId)?.name ?? row.warehouseCode;
  const skuOptions = () => lookups.products.map((p) => ({ value: p.id, label: `${p.code} - ${p.name}` }));
  const whOptions = (filter = () => true) => lookups.warehouses.filter(filter).map((w) => ({ value: w.id, label: `${w.name} (${w.kind})` }));
  const branchOptions = () => lookups.branches.map((b) => ({ value: b.id, label: b.name }));

  const views = {
    dashboard: () => inventoryDashboard(ctx, (key) => tabs.some((t) => t.key === key) && ((current = key), show())),
    stock,
    ledger,
    opening,
    adjust,
    transfer,
    expiry,
    reorder,
    valuation,
  };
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
  const stockFilter = { branch: '' };
  /** The last movements of a product at a warehouse, for the View dialogs: stock is a sum of exactly these rows. */
  const recentMovements = async (skuId, warehouseId) => {
    const m = await api('GET', `/inventory/ledger${qs({ product: skuId, warehouse: warehouseId, limit: 10 })}`).catch(() => ({ items: [] }));
    return m.items.length
      ? vTable(
          ['Date', 'Type', 'Qty', 'Document'],
          m.items.map((x) => [
            x.businessDate,
            movementLabel(x.movementType),
            num(x.qty),
            x.sourceType ? `${actionLabel(x.sourceType)}${x.reasonCode ? ` (${titleCase(x.reasonCode)})` : ''}` : '-',
          ]),
        )
      : null;
  };
  async function stock() {
    // every page of the answer, so the list's own search covers all the stock (the second search box above it is gone)
    const items = [];
    let total = 0;
    for (let off = 0; off < 10000; off += 200) {
      const r = await api('GET', `/inventory/stock${qs({ branch: stockFilter.branch, limit: 200, offset: off })}`);
      total = r.total;
      items.push(...r.items);
      if (!r.items.length || items.length >= total) break;
    }
    const viewStock = async (x) =>
      viewDialog(`${x.skuCode} - ${x.skuName}`, [
        ['Branch / warehouse', `${x.branchName} / ${whOf(x)}${x.sellable ? '' : ' (not sellable)'}`],
        ['Batch', x.batchNo ? `${x.batchNo}${x.expiryDate ? ` - expires ${x.expiryDate}` : ''}` : null],
        ['On hand', num(x.onHand)],
        ['Reserved', num(x.reserved)],
        ['Available', num(x.available)],
        ['In transit', num(x.inTransit)],
        ['Average cost', x.avgCost === null ? 'hidden' : money(x.avgCost)],
        ['Value', x.value === null ? 'hidden' : money(x.value)],
        ['Latest movements', await recentMovements(x.skuId, x.warehouseId)],
      ]);
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h(
          'select',
          { 'aria-label': 'Branch', onChange: (e) => ((stockFilter.branch = e.target.value), refresh()) },
          [{ value: '', label: 'All branches' }, ...branchOptions()].map((o) =>
            h('option', { value: o.value, selected: o.value === stockFilter.branch || null }, o.label),
          ),
        ),
      ),
      filteredTable({
        name: 'inventory-stock',
        rows: items,
        empty: 'No stock yet. Post opening stock to load what you hold today.',
        searchPlaceholder: 'Search product code, name, batch, warehouse...',
        columns: [
          { title: 'Product', render: (x) => h('div', {}, h('strong', {}, x.skuName), h('div', { class: 'muted small' }, x.skuCode)) },
          { title: 'Branch / warehouse', render: (x) => `${x.branchName} / ${whOf(x)}${x.sellable ? '' : ' (not sellable)'}` },
          { title: 'Batch', render: (x) => (x.batchNo ? `${x.batchNo}${x.expiryDate ? ` - exp ${x.expiryDate}` : ''}` : '-') },
          { title: 'On hand', render: (x) => num(x.onHand) },
          { title: 'Reserved', render: (x) => num(x.reserved) },
          { title: 'Available', render: (x) => num(x.available) },
          { title: 'In transit', render: (x) => num(x.inTransit) },
          { title: 'Value', render: (x) => (x.value === null ? 'hidden' : money(x.value)) },
          {
            heading: 'Actions',
            render: (x) =>
              rowBtns([
                { label: 'View', run: () => viewStock(x) },
                {
                  label: 'Edit',
                  disabled: !has('inventory.adjust.create') || !x.batchId,
                  why: 'Stock is a sum of the stock ledger and is not edited directly. Changing it needs a stock adjustment (and a batch to adjust).',
                  hint: 'Stock is not edited directly: this opens a stock adjustment for this batch',
                  run: async () => {
                    const was = current;
                    current = 'adjust';
                    const saved = await adjustDialog({ branchId: x.branchId, warehouseId: x.warehouseId, batch: `${x.skuId}|${x.batchId}` });
                    if (!saved) current = was;
                  },
                },
                {
                  label: 'Delete',
                  danger: true,
                  disabled: true,
                  why: 'Stock cannot be deleted. Use Adjustments to correct a count, or Transfers > Write off for damaged or expired stock.',
                },
              ]),
          },
        ],
      }),
      h(
        'p',
        { class: 'muted small' },
        `${total} rows. Value is shown only to people allowed to see cost. Edit opens a stock adjustment; the full history is on the Stock ledger tab.`,
      ),
    );
  }

  // ---- UC-067 / UC-084 ledger -----------------------------------------------------------------------------------------------------------
  const ledgerFilter = { product: '', type: '' };
  const MOVEMENT_TYPES = [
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
  ];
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
          { 'aria-label': 'Product', onChange: (e) => ((ledgerFilter.product = e.target.value), refresh()) },
          [{ value: '', label: 'All products' }, ...skuOptions()].map((o) =>
            h('option', { value: o.value, selected: o.value === ledgerFilter.product || null }, o.label),
          ),
        ),
        h(
          'select',
          { 'aria-label': 'Movement type', onChange: (e) => ((ledgerFilter.type = e.target.value), refresh()) },
          [['', 'All movement types'], ...MOVEMENT_TYPES.map((t) => [t, movementLabel(t)])].map(([t, l]) =>
            h('option', { value: t, selected: t === ledgerFilter.type || null }, l),
          ),
        ),
      ),
      h('p', { class: 'muted small' }, 'Stock ledger entries are history written by documents (receipts, sales, adjustments, transfers); they are read-only.'),
      filteredTable({
        name: 'inventory-ledger',
        rows: r.items,
        empty: 'No movements match.',
        searchPlaceholder: 'Search product, batch, warehouse, document...',
        columns: [
          { title: 'Date', render: (m) => m.businessDate },
          { title: 'Type', render: (m) => movementLabel(m.movementType) },
          // the product by name, with its code and batch under it (AUX-134)
          {
            title: 'Product',
            render: (m) => h('span', {}, m.skuName ?? m.skuCode, h('div', { class: 'muted small' }, `${m.skuCode}${m.batchNo ? ` · batch ${m.batchNo}` : ''}`)),
          },
          { title: 'Warehouse', render: (m) => whOf(m) },
          { title: 'Qty', render: (m) => num(m.qty) },
          { title: 'Value', render: (m) => (m.value === null ? 'hidden' : money(m.value)) },
          {
            title: 'Document',
            render: (m) =>
              m.sourceType
                ? h(
                    'span',
                    {},
                    `${actionLabel(m.sourceType)}${m.reasonCode ? ` (${titleCase(m.reasonCode)})` : ''}`,
                    m.sourceNo ? h('div', { class: 'muted small' }, m.sourceNo) : '',
                  )
                : '-',
          },
          { title: 'Running balance', render: (m) => num(m.runningBalance) },
        ],
      }),
      r.currentBalance !== null
        ? h('p', { class: 'muted small' }, `Current balance for this product: ${num(r.currentBalance)}`)
        : h('p', { class: 'muted small' }, 'Pick one product to see its running balance.'),
    );
  }

  // ---- UC-066 opening stock -----------------------------------------------------------------------------------------------------------------
  async function opening() {
    const list = await api('GET', '/inventory/opening');
    const viewOpening = async (o) => {
      const d = await api('GET', `/inventory/opening/${o.id}`);
      await viewDialog(`Opening stock as on ${d.asOnDate}`, [
        ['Warehouse', whName(d.warehouseId)],
        ['Value', money(d.totalValue)],
        ['Posted after other transactions', d.late ? `Yes - ${d.reason ?? ''}` : 'No'],
        [
          'Lines',
          vTable(
            ['Product', 'Batch', 'Expiry', 'Qty', 'Unit cost'],
            d.lines.map((l) => [`${l.skuCode} ${l.skuName}`, l.batchNo, l.expiryDate, num(l.qty), money(l.unitCost)]),
          ),
        ],
      ]);
    };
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
      filteredTable({
        name: 'inventory-opening',
        rows: list.items,
        empty: 'No opening stock posted yet.',
        searchPlaceholder: 'Search by warehouse or date...',
        filters: [
          {
            label: 'All warehouses',
            options: [...new Set(list.items.map((o) => o.warehouseId))].map((id) => [id, whName(id)]),
            test: (o, v) => o.warehouseId === v,
          },
          { label: 'From date', type: 'date', test: (o, v) => o.asOnDate >= v },
          { label: 'To date', type: 'date', test: (o, v) => o.asOnDate <= v },
        ],
        columns: [
          { title: 'As on', render: (o) => o.asOnDate },
          { title: 'Warehouse', render: (o) => whName(o.warehouseId) },
          { title: 'Lines', render: (o) => o.lineCount },
          { title: 'Value', render: (o) => money(o.totalValue) },
          { title: 'Late', render: (o) => (o.late ? badge('After transactions', 'warn') : '-') },
          {
            heading: 'Actions',
            render: (o) =>
              rowBtns([
                { label: 'View', run: () => viewOpening(o) },
                { label: 'Edit', disabled: true, why: 'Posted opening stock is a ledger record and cannot be edited. Correct it with a stock adjustment.' },
                {
                  label: 'Delete',
                  danger: true,
                  disabled: true,
                  why: 'Posted opening stock cannot be deleted (the stock ledger is never erased). Correct it with a stock adjustment.',
                },
              ]),
          },
        ],
      }),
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
  const REASONS = ['DAMAGE', 'LEAKAGE', 'THEFT', 'SAMPLE', 'FOUND', 'OTHER'];
  async function adjust() {
    const r = await api('GET', '/inventory/adjustments?limit=200');
    const viewAdjustment = async (a) => {
      const d = await api('GET', `/inventory/adjustments/${a.id}`);
      await viewDialog(`Adjustment ${d.number}`, [
        ['Status', titleCase(d.status)],
        ['Date', d.adjustmentDate],
        ['Reason', titleCase(d.reasonCode)],
        ['Value', d.totalValue === null ? null : money(d.totalValue)],
        ['Remarks', d.remarks],
        ['Decision note', d.decisionNote],
        [
          'Lines',
          vTable(
            ['Product', 'Batch', 'Warehouse', 'Change', 'Unit cost'],
            (d.lines ?? []).map((l) => [
              `${l.skuCode} ${l.skuName}`,
              l.batchNo,
              whName(l.warehouseId),
              num(l.qtyDelta),
              l.unitCost === null ? '-' : money(l.unitCost),
            ]),
          ),
        ],
      ]);
    };
    const waiting = r.items.filter((a) => a.status === 'SUBMITTED');
    const approveAll = async () => {
      if (
        !(await confirmDialog(
          `Approve ${waiting.length} adjustment${waiting.length === 1 ? '' : 's'}?`,
          `Every submitted adjustment below changes stock once approved. Ones you raised yourself are skipped: a second person must approve them.`,
          'Approve all',
        ))
      )
        return;
      let done = 0;
      const failed = [];
      for (const a of waiting) {
        try {
          await api('POST', `/inventory/adjustments/${a.id}/approve`);
          done += 1;
        } catch (e) {
          failed.push(`${a.number}: ${e.message}`);
        }
      }
      toast(
        `${done} approved${failed.length ? `, ${failed.length} not approved (${failed.slice(0, 3).join('; ')}${failed.length > 3 ? '; …' : ''})` : ''}.`,
        failed.length && !done ? 'err' : 'ok',
      );
      await refresh();
    };
    return h(
      'div',
      {},
      has('inventory.adjust.create') || (has('inventory.adjust.approve') && waiting.length)
        ? h(
            'div',
            { class: 'toolbar' },
            // the approver can approve every waiting adjustment at once instead of row by row (AUX-136)
            has('inventory.adjust.approve') && waiting.length ? action(`Approve all waiting (${waiting.length})`, approveAll, { cls: 'btn' }) : null,
            has('inventory.adjust.create') ? h('button', { class: 'btn primary', onClick: () => adjustDialog() }, 'New adjustment') : null,
          )
        : null,
      h('p', { class: 'muted' }, 'An adjustment needs a reason and a second person to approve it. A rejected adjustment stays on record with no stock effect.'),
      filteredTable({
        name: 'inventory-adjustments',
        rows: r.items,
        empty: 'No adjustments yet.',
        searchPlaceholder: 'Search by number, reason, status...',
        filters: [
          {
            label: 'All statuses',
            options: ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED'].map((s) => [s, titleCase(s)]),
            test: (a, v) => a.status === v,
          },
          { label: 'All reasons', options: REASONS.map((s) => [s, titleCase(s)]), test: (a, v) => a.reasonCode === v },
          { label: 'From date', type: 'date', test: (a, v) => a.adjustmentDate >= v },
          { label: 'To date', type: 'date', test: (a, v) => a.adjustmentDate <= v },
        ],
        columns: [
          { title: 'Number', render: (a) => a.number },
          { title: 'Date', render: (a) => a.adjustmentDate },
          { title: 'Reason', render: (a) => titleCase(a.reasonCode) },
          { title: 'Value', render: (a) => (a.totalValue === null ? '-' : money(a.totalValue)) },
          { title: 'Status', render: (a) => badge(titleCase(a.status), STATUS_KIND[a.status]) },
          { heading: 'Actions', render: (a) => adjustActions(a, viewAdjustment) },
        ],
      }),
    );
  }
  function adjustActions(a, viewAdjustment) {
    const deletable = ['DRAFT', 'SUBMITTED'].includes(a.status) && has('inventory.adjust.create');
    return actionGroup(
      rowBtns([
        { label: 'View', run: () => viewAdjustment(a) },
        { label: 'Edit', disabled: true, why: 'An adjustment cannot be edited. Delete the draft and raise a new one.' },
        {
          label: 'Delete',
          danger: true,
          disabled: !deletable,
          why: 'Only a draft or a submitted adjustment can be deleted. An approved or rejected one stays on record.',
          run: async () => {
            if (!(await confirmDialog('Delete adjustment?', `${a.number} will be cancelled: it stays on record with no effect on stock.`, 'Delete'))) return;
            await api('POST', `/inventory/adjustments/${a.id}/cancel`);
            toast('Adjustment deleted.');
            await refresh();
          },
        },
      ]),
      actionRow(
        a.status === 'DRAFT' && has('inventory.adjust.create')
          ? action('Submit', () => api('POST', `/inventory/adjustments/${a.id}/submit`), { after: refresh })
          : null,
        a.status === 'SUBMITTED' && has('inventory.adjust.approve')
          ? [
              action('Approve', () => api('POST', `/inventory/adjustments/${a.id}/approve`), { cls: 'btn small primary', after: refresh }),
              action(
                'Reject',
                async () => {
                  const v = await formDialog({
                    title: `Reject ${a.number}`,
                    fields: [{ name: 'note', label: 'Reason', required: true }],
                    submitLabel: 'Reject',
                  });
                  if (v) await api('POST', `/inventory/adjustments/${a.id}/reject`, { body: { note: v.note } });
                },
                { after: refresh },
              ),
            ]
          : null,
      ),
    );
  }
  async function adjustDialog(preset = {}) {
    const batches = await api('GET', '/inventory/batches?withStockOnly=true&limit=500');
    const options = batches.items.map((b) => ({ value: `${b.skuId}|${b.id}`, label: `${b.skuCode} / ${b.batchNo} (on hand ${num(b.onHand)})` }));
    return formDialog({
      title: 'New stock adjustment',
      fields: [
        { name: 'branchId', label: 'Branch', type: 'select', required: true, value: preset.branchId, options: branchOptions() },
        {
          name: 'warehouseId',
          label: 'Warehouse',
          type: 'select',
          required: true,
          value: preset.warehouseId,
          options: whOptions((w) => w.status === 'ACTIVE'),
        },
        {
          name: 'reasonCode',
          label: 'Reason',
          type: 'select',
          required: true,
          options: REASONS.map((x) => ({ value: x, label: titleCase(x) })),
        },
        { name: 'batch', label: 'Product / batch', type: 'select', required: true, value: preset.batch, searchable: true, options },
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
    }).then(async (r) => {
      if (!r) return false;
      toast('Draft saved - submit it for approval');
      await refresh();
      return true;
    });
  }

  // ---- UC-071 / UC-078 / UC-080 transfers ------------------------------------------------------------------------------------------------------
  async function transfer() {
    const r = await api('GET', '/inventory/transfers?limit=200');
    const viewTransfer = async (t) => {
      const d = await api('GET', `/inventory/transfers/${t.id}`);
      await viewDialog(`Transfer ${d.number}`, [
        ['Status', titleCase(d.status)],
        ['Purpose', titleCase(d.purpose)],
        ['Date', d.transferDate],
        ['From', whName(d.fromWarehouseId)],
        ['To', whName(d.toWarehouseId)],
        ['Reason', d.reasonCode ? titleCase(d.reasonCode) : null],
        ['Remarks', d.remarks],
        [
          'Items',
          vTable(
            ['Product', 'Batch', 'Qty', 'Unit cost'],
            (d.lines ?? []).map((l) => [`${l.skuCode} ${l.skuName}`, l.batchNo, num(l.qty), l.unitCost === null ? '-' : money(l.unitCost)]),
          ),
        ],
      ]);
    };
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
      filteredTable({
        name: 'inventory-transfers',
        rows: r.items,
        empty: 'No transfers yet.',
        searchPlaceholder: 'Search by number, warehouse, status...',
        filters: [
          { label: 'All purposes', options: [...new Set(r.items.map((t) => t.purpose))].map((s) => [s, titleCase(s)]), test: (t, v) => t.purpose === v },
          { label: 'All statuses', options: [...new Set(r.items.map((t) => t.status))].map((s) => [s, titleCase(s)]), test: (t, v) => t.status === v },
          { label: 'From date', type: 'date', test: (t, v) => t.transferDate >= v },
          { label: 'To date', type: 'date', test: (t, v) => t.transferDate <= v },
        ],
        columns: [
          { title: 'Number', render: (t) => t.number },
          { title: 'Date', render: (t) => t.transferDate },
          { title: 'From', render: (t) => whName(t.fromWarehouseId) },
          { title: 'To', render: (t) => whName(t.toWarehouseId) },
          { title: 'Purpose', render: (t) => badge(titleCase(t.purpose), t.purpose === 'TRANSFER' ? 'ok' : 'warn') },
          { title: 'Status', render: (t) => badge(titleCase(t.status), STATUS_KIND[t.status]) },
          {
            heading: 'Actions',
            render: (t) =>
              rowBtns([
                { label: 'View', run: () => viewTransfer(t) },
                {
                  label: 'Edit',
                  disabled: true,
                  why: 'A posted transfer has already moved the stock and cannot be edited. Transfer it back if it was a mistake.',
                },
                {
                  label: 'Delete',
                  danger: true,
                  disabled: true,
                  why: 'A posted transfer cannot be deleted (the stock ledger is never erased). Transfer the stock back instead.',
                },
              ]),
          },
        ],
      }),
    );
  }
  function transferDialog() {
    return formDialog({
      title: 'Transfer stock between warehouses of a branch',
      fields: [
        { name: 'fromWarehouseId', label: 'From', type: 'select', required: true, options: whOptions((w) => w.status === 'ACTIVE') },
        { name: 'toWarehouseId', label: 'To', type: 'select', required: true, options: whOptions((w) => w.status === 'ACTIVE') },
        { name: 'skuId', label: 'Product', type: 'select', required: true, searchable: true, options: skuOptions() },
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
  const DAMAGE_REASONS = ['DAMAGED', 'LEAKAGE', 'PEST', 'MOISTURE', 'EXPIRED', 'OTHER'];
  function damageDialog() {
    return formDialog({
      title: 'Move stock to damaged stock',
      fields: [
        { name: 'fromWarehouseId', label: 'From', type: 'select', required: true, options: whOptions((w) => w.sellable) },
        { name: 'skuId', label: 'Product', type: 'select', required: true, searchable: true, options: skuOptions() },
        { name: 'qty', type: 'number', label: 'Quantity', required: true },
        {
          name: 'reasonCode',
          label: 'Reason',
          type: 'select',
          required: true,
          options: DAMAGE_REASONS.map((x) => ({ value: x, label: titleCase(x) })),
        },
      ],
      submit: (v) =>
        api('POST', '/inventory/damage', { body: { fromWarehouseId: v.fromWarehouseId, reasonCode: v.reasonCode, lines: [{ skuId: v.skuId, qty: v.qty }] } }),
    }).then((r) => r && (toast('Moved to damaged stock'), refresh()));
  }
  function writeOffDialog() {
    return formDialog({
      title: 'Write off damaged or expired stock',
      intro: 'Posts a loss against Inventory write-off. Above your limit, raise a stock adjustment with reason Damage instead.',
      fields: [
        { name: 'warehouseId', label: 'Warehouse (damaged / quarantine)', type: 'select', required: true, options: whOptions((w) => !w.sellable) },
        { name: 'skuId', label: 'Product', type: 'select', required: true, searchable: true, options: skuOptions() },
        { name: 'qty', type: 'number', label: 'Quantity', required: true },
        {
          name: 'reasonCode',
          label: 'Reason',
          type: 'select',
          required: true,
          options: DAMAGE_REASONS.map((x) => ({ value: x, label: titleCase(x) })),
        },
      ],
      submitLabel: 'Write off',
      submit: (v) =>
        api('POST', '/inventory/damage/write-off', { body: { warehouseId: v.warehouseId, reasonCode: v.reasonCode, lines: [{ skuId: v.skuId, qty: v.qty }] } }),
    }).then((r) => r && (toast('Written off'), refresh()));
  }

  // ---- UC-077 / UC-078 expiry --------------------------------------------------------------------------------------------------------------------
  let expiryDays = 90;
  async function expiry() {
    const [near, expired, ext] = await Promise.all([
      api('GET', `/inventory/batches?expiringWithinDays=${expiryDays}&limit=200`),
      api('GET', '/inventory/batches?expired=true&limit=200'),
      api('GET', '/inventory/batch-extensions?status=PENDING'),
    ]);
    const viewBatch = (b) =>
      viewDialog(`${b.skuCode} - ${b.skuName}`, [
        ['Batch', b.batchNo],
        ['Status', titleCase(b.status)],
        ['Expiry', `${b.expiryDate ?? '-'}${b.daysToExpiry !== null ? ` (${b.daysToExpiry} days)` : ''}`],
        ['On hand', num(b.onHand)],
        ['Value at risk', b.valueAtRisk === null ? 'hidden' : money(b.valueAtRisk)],
      ]);
    const cols = [
      { title: 'Product', render: (b) => `${b.skuCode} - ${b.skuName}` },
      { title: 'Batch', render: (b) => b.batchNo },
      { title: 'Expiry', render: (b) => `${b.expiryDate ?? '-'}${b.daysToExpiry !== null ? ` (${b.daysToExpiry} days)` : ''}` },
      { title: 'On hand', render: (b) => num(b.onHand) },
      { title: 'Value at risk', render: (b) => (b.valueAtRisk === null ? 'hidden' : money(b.valueAtRisk)) },
      { title: 'Status', render: (b) => badge(titleCase(b.status), STATUS_KIND[b.status]) },
      { heading: 'Actions', render: (b) => batchActions(b, viewBatch) },
    ];
    const batchFilters = (rows) => [
      { label: 'All statuses', options: [...new Set(rows.map((b) => b.status))].map((s) => [s, titleCase(s)]), test: (b, v) => b.status === v },
    ];
    const viewExt = (x) =>
      viewDialog(`Extension for ${x.skuCode} / ${x.batchNo}`, [
        ['New expiry', x.newExpiry],
        ['Reason', x.reason],
        ['Document', x.documentRef],
      ]);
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
      section(
        `Expiring within ${expiryDays} days`,
        // the Dashboard counts 90 days, so the tab opens at 90 too; another window can be chosen (AUX-137)
        h(
          'label',
          { class: 'filter-date' },
          h('span', {}, 'Window'),
          h(
            'select',
            { onChange: (e) => ((expiryDays = Number(e.target.value)), refresh()) },
            [30, 60, 90, 180].map((d) => h('option', { value: d, selected: d === expiryDays || null }, `${d} days`)),
          ),
        ),
        filteredTable({
          name: 'inventory-expiring',
          rows: near.items,
          empty: 'Nothing is close to expiry.',
          searchPlaceholder: 'Search product code, name, batch...',
          filters: batchFilters(near.items),
          columns: cols,
        }),
      ),
      section(
        'Expired stock (blocked from sale)',
        filteredTable({
          name: 'inventory-expired',
          rows: expired.items,
          empty: 'No expired stock on hand.',
          searchPlaceholder: 'Search product code, name, batch...',
          filters: batchFilters(expired.items),
          columns: cols,
        }),
      ),
      section(
        'Expiry extensions waiting for approval',
        filteredTable({
          name: 'inventory-extensions',
          rows: ext.items,
          empty: 'No pending requests.',
          searchPlaceholder: 'Search batch, reason, document...',
          columns: [
            { title: 'Batch', render: (x) => `${x.skuCode} / ${x.batchNo}` },
            { title: 'New expiry', render: (x) => x.newExpiry },
            { title: 'Reason', render: (x) => x.reason },
            { title: 'Document', render: (x) => x.documentRef },
            {
              heading: 'Actions',
              render: (x) =>
                actionGroup(
                  rowBtns([
                    { label: 'View', run: () => viewExt(x) },
                    { label: 'Edit', disabled: true, why: 'A request cannot be edited. Approve or reject it, then raise a new one.' },
                    { label: 'Delete', danger: true, disabled: true, why: 'A request is decided with Approve or Reject; it is not deleted.' },
                  ]),
                  has('inventory.batch.extend.approve')
                    ? actionRow([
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
                    : null,
                ),
            },
          ],
        }),
      ),
    );
  }
  function batchActions(b, viewBatch) {
    const ask = async (title, label) => formDialog({ title, fields: [{ name: 'reason', label, required: true }] });
    const canExtend = ['EXPIRED', 'ACTIVE', 'QUARANTINED'].includes(b.status) && has('inventory.batch.manage');
    const extend = async () => {
      const v = await formDialog({
        title: `Extend expiry of ${b.batchNo}`,
        intro: 'A different person must approve. Note the re-test certificate or document number; uploading the file itself is not available yet.',
        fields: [
          { name: 'newExpiry', label: 'New expiry date', type: 'date', required: true },
          { name: 'reason', label: 'Reason', required: true },
          { name: 'documentRef', label: 'Document reference', required: true },
        ],
      });
      if (v) {
        await api('POST', `/inventory/batches/${b.id}/extend`, { body: v });
        await refresh();
      }
    };
    return actionGroup(
      rowBtns([
        { label: 'View', run: () => viewBatch(b) },
        {
          label: 'Edit',
          disabled: !canExtend,
          why: 'A batch is changed only by extending its expiry (needs the inventory.batch.manage permission and a second person to approve).',
          hint: 'Request an expiry extension for this batch',
          run: extend,
        },
        {
          label: 'Delete',
          danger: true,
          disabled: true,
          why: 'A batch is never deleted (it is part of the stock history). Block it, or write the stock off under Transfers.',
        },
      ]),
      actionRow(
        b.status === 'ACTIVE' && has('inventory.batch.manage')
          ? action(
              'Block',
              async () => {
                const v = await ask(`Block ${b.batchNo}`, 'Reason');
                if (v) await api('POST', `/inventory/batches/${b.id}/block`, { body: { reason: v.reason } });
              },
              { after: refresh },
            )
          : null,
        b.status === 'QUARANTINED' && has('inventory.batch.unblock')
          ? action(
              'Release',
              async () => {
                const v = await ask(`Release ${b.batchNo}`, 'Reason');
                if (v) await api('POST', `/inventory/batches/${b.id}/unblock`, { body: { reason: v.reason } });
              },
              { after: refresh },
            )
          : null,
      ),
    );
  }

  // ---- UC-075 / UC-076 / UC-302 reorder rules and alerts ----------------------------------------------------------------------------------------
  async function reorder() {
    const [rules, alerts] = await Promise.all([api('GET', '/inventory/reorder-rules?limit=200'), api('GET', '/alerts?type=LOW_STOCK')]);
    const ruleFor = (skuId, branchId) =>
      rules.items.find((x) => x.skuId === skuId && x.branchId === branchId) ?? rules.items.find((x) => x.skuId === skuId && x.branchId === null) ?? {};
    const viewAlert = (a) =>
      viewDialog(`Low stock - ${a.skuCode} ${a.skuName}`, [
        ['Branch', a.branchName],
        ['Available now', num(a.qty)],
        ['Reorder level', num(a.threshold)],
        ['Short by', a.threshold === null ? null : num(Number(a.threshold) - Number(a.qty))],
        ['Open since', a.openedAt.slice(0, 10)],
      ]);
    const viewRule = (x) =>
      viewDialog(`${x.skuCode} - ${x.skuName}`, [
        ['Branch', x.branchName ?? 'All branches (default)'],
        ['Minimum', num(x.minQty)],
        ['Reorder at', num(x.reorderLevel)],
        ['Maximum', num(x.maxQty)],
        ['Order quantity', num(x.reorderQty)],
      ]);
    return h(
      'div',
      {},
      section(
        'Low-stock alerts',
        filteredTable({
          name: 'inventory-alerts',
          rows: alerts.items,
          empty: 'No open alerts - stock is above every reorder level.',
          searchPlaceholder: 'Search product or branch...',
          filters: [
            { label: 'All branches', options: [...new Set(alerts.items.map((a) => a.branchName))].map((b) => [b, b]), test: (a, v) => a.branchName === v },
          ],
          rowClass: () => 'row-alert',
          columns: [
            { title: 'Product', render: (a) => `${a.skuCode} - ${a.skuName}` },
            { title: 'Branch', render: (a) => a.branchName },
            { title: 'Available', render: (a) => h('span', { class: 'low-qty' }, [badge('Low', 'bad'), ' ', num(a.qty)]) },
            { title: 'Reorder level', render: (a) => num(a.threshold) },
            { title: 'Since', render: (a) => a.openedAt.slice(0, 10) },
            {
              heading: 'Actions',
              render: (a) =>
                rowBtns([
                  { label: 'View', run: () => viewAlert(a) },
                  {
                    label: 'Edit',
                    disabled: !has('inventory.reorder.manage'),
                    why: 'You need the inventory.reorder.manage permission',
                    hint: 'Change the reorder level for this product and branch',
                    run: () => ruleDialog({ ...ruleFor(a.skuId, a.branchId), skuId: a.skuId, branchId: a.branchId }),
                  },
                  {
                    label: 'Delete',
                    danger: true,
                    disabled: true,
                    why: 'An alert closes by itself when stock recovers or the reorder level is lowered. It is not deleted.',
                  },
                ]),
            },
          ],
        }),
        h(
          'p',
          { class: 'muted small' },
          'Alerts open once per product and branch and close themselves when stock recovers. Sending them by SMS or WhatsApp is not available yet.',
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
        filteredTable({
          name: 'inventory-rules',
          rows: rules.items,
          empty: 'No reorder levels set.',
          searchPlaceholder: 'Search product or branch...',
          filters: [
            {
              label: 'All branches',
              options: [...new Set(rules.items.map((x) => x.branchName ?? 'All branches (default)'))].map((b) => [b, b]),
              test: (x, v) => (x.branchName ?? 'All branches (default)') === v,
            },
          ],
          columns: [
            { title: 'Product', render: (x) => `${x.skuCode} - ${x.skuName}` },
            { title: 'Branch', render: (x) => x.branchName ?? 'All branches (default)' },
            { title: 'Minimum', render: (x) => num(x.minQty) },
            { title: 'Reorder at', render: (x) => num(x.reorderLevel) },
            { title: 'Maximum', render: (x) => num(x.maxQty) },
            { title: 'Order qty', render: (x) => num(x.reorderQty) },
            {
              heading: 'Actions',
              render: (x) =>
                rowBtns([
                  { label: 'View', run: () => viewRule(x) },
                  {
                    label: 'Edit',
                    disabled: !has('inventory.reorder.manage'),
                    why: 'You need the inventory.reorder.manage permission',
                    run: () => ruleDialog(x),
                  },
                  {
                    label: 'Delete',
                    danger: true,
                    disabled: !has('inventory.reorder.manage') || x.branchId === null,
                    why:
                      x.branchId === null
                        ? 'The default level for all branches cannot be deleted; change it with Edit.'
                        : 'You need the inventory.reorder.manage permission',
                    run: async () => {
                      if (!(await confirmDialog('Delete reorder level?', `${x.skuCode} at ${x.branchName} goes back to the default level.`, 'Delete'))) return;
                      await api('DELETE', `/inventory/reorder-rules/${x.skuId}/${x.branchId}`);
                      toast('Reorder level deleted.');
                      await refresh();
                    },
                  },
                ]),
            },
          ],
        }),
      ),
    );
  }
  function ruleDialog(preset = {}) {
    return formDialog({
      title: 'Reorder level',
      intro: 'Minimum <= reorder level <= maximum. Leave the branch empty to set the default for every branch without its own rule.',
      fields: [
        { name: 'skuId', label: 'Product', type: 'select', required: true, searchable: true, options: skuOptions(), value: preset.skuId },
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
        { name: 'skuId', label: 'Product', type: 'select', required: true, searchable: true, options: skuOptions() },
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
    const viewValuation = async (x) => {
      const [st, mv] = await Promise.all([
        api('GET', `/inventory/stock${qs({ product: x.skuId, branch: x.branchId, limit: 50 })}`).catch(() => ({ items: [] })),
        recentMovements(x.skuId, x.warehouseId ?? ''),
      ]);
      await viewDialog(`${x.skuCode} - ${x.skuName}`, [
        ['Branch', x.branchName + (x.warehouseCode ? ` / ${x.warehouseCode}` : '')],
        ['As on', r.asOn],
        ['Quantity', num(x.qty)],
        ['Average cost', x.avgCost === null ? '-' : money(x.avgCost)],
        ['Value', money(x.value)],
        [
          'Batches now',
          st.items.length
            ? vTable(
                ['Warehouse', 'Batch', 'Expiry', 'On hand', 'Value'],
                st.items.map((b) => [b.warehouseCode, b.batchNo, b.expiryDate, num(b.onHand), b.value === null ? 'hidden' : money(b.value)]),
              )
            : null,
        ],
        ['Latest movements', mv],
      ]);
    };
    // a valuation is a picture of stock that existed: a date after today is refused here and by the server
    const asOnInput = h('input', {
      type: 'date',
      value: valFilter.asOn,
      max: todayStr(),
      'aria-label': 'As on date',
      onChange: (e) => {
        if (e.target.value > todayStr()) {
          e.target.value = valFilter.asOn;
          toast('The valuation date cannot be in the future', 'err');
          return;
        }
        valFilter.asOn = e.target.value;
        refresh();
      },
    });
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h('label', {}, 'As on ', asOnInput),
        h(
          'select',
          { 'aria-label': 'Group by', onChange: (e) => ((valFilter.groupBy = e.target.value), refresh()) },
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
      filteredTable({
        name: 'inventory-valuation',
        rows: r.rows,
        empty: 'No stock on that date.',
        searchPlaceholder: 'Search product code, name, branch...',
        columns: [
          { title: 'Product code', render: (x) => x.skuCode },
          { title: 'Product name', render: (x) => x.skuName },
          { title: 'Branch', render: (x) => x.branchName + (x.warehouseCode ? ` / ${x.warehouseCode}` : '') },
          { title: 'Quantity', render: (x) => num(x.qty) },
          { title: 'Average cost', render: (x) => (x.avgCost === null ? '-' : money(x.avgCost)) },
          { title: 'Value', render: (x) => money(x.value) },
          { heading: 'Actions', render: (x) => rowBtns([{ label: 'View', run: () => viewValuation(x) }]) },
        ],
      }),
    );
  }

  ctx.mount(root);
  await load();
  await show();
}
