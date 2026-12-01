// M04 Product Catalogue & Pricing screens (UC-046..063). One page with tabs. The server enforces every rule; this file collects input and shows answers.
// Cost fields need inventory.value.view, regulated controls need product.regulated (the API enforces both; the screen only hides what would be refused).
import { categoryTracking } from '../product-rules.js';
import { PRODUCT_GAPS } from '../area-models.js';
import { productsDashboard } from './products-dashboard.js';
import { openProductDashboard } from './record-dashboards.js';
import { api, qs } from '../api.js';
import {
  plainText,
  action,
  badge,
  confirmDialog,
  fileToBase64,
  filteredTable,
  fmtDate,
  formDialog,
  h,
  page,
  pctText,
  rowBtns,
  searchableSelect,
  section,
  table,
  toast,
  money,
  viewDialog,
} from '../ui.js';

/** 50.0000 -> "50", 0.5000 -> "0.5": the server keeps four decimals, a pack is read as a plain number. */
const packNum = (v) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 });

const TABS = [
  ['dashboard', 'Dashboard'],
  ['products', 'Products'],
  ['categories', 'Categories'],
  ['brands', 'Brands'],
  ['units', 'Units'],
  ['prices', 'Price lists'],
  ['tax', 'Tax mapping'],
  ['io', 'Import / Export'],
  ['labels', 'Labels'],
];
const KIND = { ACTIVE: 'ok', INACTIVE: 'off', ARCHIVED: 'off', DRAFT: 'warn', PUBLISHED: 'ok', ENDED: 'off', MERGED: 'off' };
const REGULATED = ['NONE', 'FERTILIZER', 'PESTICIDE', 'SEED'];
const nz = (v) => (v === '' || v === undefined ? null : v);
const opts = (list, label, value = (x) => x.id, blank = '-') => [{ value: '', label: blank }, ...list.map((x) => ({ value: value(x), label: label(x) }))];
const ok = (v) => toast(v ?? 'Saved');
/** ACTIVE / ON_HOLD -> "Active" / "On hold": the values stay in capitals for the API, the screen shows them in Title Case. */
const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
const enumOpts = (list) => list.map((x) => ({ value: x, label: titleCase(x) }));
/** A name typed all in lower case is shown with a capital letter on each word; anything else ("UPL", "PI Industries") is left as typed. */
const nameCase = (s) => (s && s === s.toLowerCase() ? s.replace(/(^|[\s(-])[a-z]/g, (c) => c.toUpperCase()) : s);
const notSet = () => h('span', { class: 'muted' }, 'Not set');
const orNotSet = (v) => (v === null || v === undefined || v === '' ? notSet() : v);
/** Marks the table row that contains `text` and scrolls it into view, so a record just created is easy to spot. */
function flashRow(root, text) {
  requestAnimationFrame(() => {
    const tr = [...root.querySelectorAll('tbody tr')].find((r) => r.cells[0]?.textContent.includes(text));
    if (!tr) return;
    tr.classList.add('flash');
    tr.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
}
// the person's own calendar day (not the UTC day, which is yesterday in India before 5:30 am)
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function download(name, text, type = 'text/csv') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
}
/** Calls a mutation that may answer 409 with a warning the user can acknowledge; asks, then repeats with the flag. */
async function withConfirm(run, flag, ask) {
  try {
    return await run({});
  } catch (e) {
    const code = e.body?.title;
    if (code === 'DUPLICATE_WARNING' && flag === 'confirmDuplicate') {
      const m = (e.body.matches ?? []).map((x) => x.code ?? x.name).join(', ');
      if (await confirmDialog('Possible duplicate', `${ask ?? 'Similar record exists'}${m ? `: ${m}` : ''}. Create anyway?`, 'Create anyway'))
        return run({ confirmDuplicate: true });
      return null;
    }
    if (code === 'STOCK_ON_HAND_WARNING' && flag === 'confirmStock') {
      const s = (e.body.stockByBranch ?? []).map((b) => `${b.branchCode}: ${b.qty}`).join(', ');
      if (await confirmDialog('Stock on hand', `This product has stock (${s}). Continue?`, 'Continue')) return run({ confirmStock: true });
      return null;
    }
    throw e;
  }
}
// EAN-13 symbol drawn from a validated 13-digit string with DOM/SVG nodes (no markup parsing). Standard L/G/R encodings.
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const P = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
function barcodeNode(code) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 113 72');
  svg.setAttribute('class', 'barcode');
  const t = document.createElementNS(ns, 'text');
  t.setAttribute('x', '56.5');
  t.setAttribute('y', '69');
  t.setAttribute('font-size', '9');
  t.setAttribute('text-anchor', 'middle');
  t.textContent = code;
  if (/^[0-9]{13}$/.test(code)) {
    let m = '101';
    for (let i = 0; i < 6; i++) m += (P[+code[0]][i] === 'L' ? L : G)[+code[i + 1]];
    m += '01010';
    for (let i = 0; i < 6; i++) m += R[+code[i + 7]];
    m += '101';
    [...m].forEach((c, i) => {
      if (c !== '1') return;
      const r = document.createElementNS(ns, 'rect');
      r.setAttribute('x', String(i + 9));
      r.setAttribute('y', '0');
      r.setAttribute('width', '1');
      r.setAttribute('height', '60');
      svg.append(r);
    });
  }
  svg.append(t);
  return svg;
}

export async function productsPage(ctx) {
  const perms = new Set(ctx.perms ?? []);
  const can = (p) => perms.has(p);
  const cost = can('inventory.value.view');
  // another screen (Import history) can ask to open a tab once
  let tab = sessionStorageGet('agro360.productTab') || 'products';
  sessionStorageSet('agro360.productTab', '');
  const startNew = ctx.intent === 'new' && can('product.create'); // opened by the "Add product" quick action
  if (startNew) tab = 'products';
  let listFilter = null; // set by a dashboard link, used once by the list it opens: { gap, status, priceStatus }
  const body = h('div');
  let refs = null;
  const loadRefs = async () => {
    const [categories, brands, uoms] = await Promise.all([api('GET', '/product-categories'), api('GET', '/brands'), api('GET', '/uoms')]);
    refs = { categories: categories.items ?? categories, brands: brands.items ?? brands, uoms: uoms.items ?? uoms };
    return refs;
  };
  // sub-categories are shown indented (no-break spaces survive in a <select> and in the searchable list); no dashes
  const catLabel = (c) => `${'    '.repeat(c.level - 1)}${c.name}`;

  // ---- product form --------------------------------------------------------------------------------------------------------------------
  async function productForm(p) {
    // B5: read the lists afresh each time the form opens, so a brand, category or unit added a moment ago on its own tab is already in the list
    const r = await loadRefs();
    const f = (name, label, o = {}) => ({ name, label, value: p?.[name] ?? '', ...o });
    const fields = [
      f('name', 'Name', { required: true }),
      f('localName', 'Local name (Hindi / Marathi)'),
      {
        name: 'categoryId',
        label: 'Category',
        type: 'select',
        required: true,
        searchable: true,
        value: p?.categoryId ?? '',
        options: opts(r.categories, catLabel),
      },
      { name: 'brandId', label: 'Brand', type: 'select', value: p?.brandId ?? '', options: opts(r.brands, (b) => b.name) },
      {
        name: 'baseUomId',
        label: 'Base unit',
        type: 'select',
        required: true,
        value: p?.baseUomId ?? '',
        options: opts(r.uoms, (u) => u.code),
        hint: 'The unit stock is counted in',
      },
      f('packSize', 'Pack size', { type: 'number', hint: 'What one pack holds; fill together with the pack unit' }),
      { name: 'packUomId', label: 'Pack unit', type: 'select', value: p?.packUomId ?? '', options: opts(r.uoms, (u) => u.code) },
      ...(p
        ? []
        : [
            f('code', 'SKU code', { hint: 'blank = automatic' }),
            f('hsnCode', 'HSN code'),
            f('taxCode', 'Tax category (e.g. EXEMPT)'),
            { name: 'hsnConfirmed', label: 'HSN not in library - confirm', type: 'checkbox' },
          ]),
      f(
        'mrp',
        'MRP',
        p ? { type: 'number', value: p.mrp ?? '', hint: 'change on the Prices tab' } : { type: 'number', hint: 'Needed while "MRP item" below is ticked' },
      ),
      f(
        'sellingPrice',
        'Selling price',
        p ? { type: 'number', value: p.sellingPrice ?? '', hint: 'change on the Prices tab' } : { type: 'number', required: true },
      ),
      ...(cost && !p ? [f('purchasePrice', 'Purchase price (cost)', { type: 'number' })] : []),
      f('reorderLevel', 'Reorder level', { type: 'number' }),
      f('shelfLifeMonths', 'Shelf life (months)', { type: 'number' }),
      { name: 'mrpControlled', label: 'MRP item (selling price cannot exceed MRP)', type: 'checkbox', value: p?.mrpControlled ?? true },
      { name: 'batchTracked', label: 'Batch required', type: 'checkbox', value: p?.batchTracked ?? false },
      { name: 'expiryTracked', label: 'Expiry required', type: 'checkbox', value: p?.expiryTracked ?? false },
      { name: 'sellable', label: 'Sellable', type: 'checkbox', value: p?.sellable ?? true },
      { name: 'purchasable', label: 'Purchasable', type: 'checkbox', value: p?.purchasable ?? true },
      f('grade', 'Grade'),
      f('crop', 'Crop'),
      f('variety', 'Variety'),
    ].filter((x) => !(p && ['mrp', 'sellingPrice'].includes(x.name)));
    const numeric = ['shelfLifeMonths'];
    const build = (v, extra) => {
      const out = {};
      for (const fd of fields) {
        const val = v[fd.name];
        if (fd.type === 'checkbox') out[fd.name] = val;
        else if (val !== '' && val !== undefined) out[fd.name] = numeric.includes(fd.name) ? Number(val) : val;
        else if (p && !['code'].includes(fd.name)) out[fd.name] = null;
      }
      if (!p && !out.mrpControlled) delete out.mrp;
      return { ...out, ...extra };
    };
    return formDialog({
      title: p ? `Edit ${p.code}` : 'New product',
      fields,
      // the pack unit follows the base unit by default, and a plain sentence says how the two units relate
      onOpen: ({ inputs, rows }) => {
        const note = h('small', { class: 'live-hint', 'aria-live': 'polite' });
        rows.packUomId.append(note);
        const label = (sel) => sel.selectedOptions[0]?.textContent.trim() ?? '';
        const update = () => {
          const size = inputs.packSize.value;
          note.textContent =
            size && inputs.packUomId.value
              ? `One pack = ${size} ${label(inputs.packUomId)}. Stock is counted in ${label(inputs.baseUomId) || 'the base unit'}.`
              : 'Base unit = how stock is counted. Pack size + pack unit = what is printed on one pack (for example 500 ML).';
        };
        inputs.packSize.addEventListener('input', () => {
          if (inputs.packSize.value && !inputs.packUomId.value && inputs.baseUomId.value) {
            inputs.packUomId.value = inputs.baseUomId.value;
            inputs.packUomId.dispatchEvent(new Event('change', { bubbles: true }));
          }
          update();
        });
        for (const n of ['packUomId', 'baseUomId']) inputs[n].addEventListener('change', update);
        update();
        // MRP is required only while "MRP item" is ticked, so its star comes and goes with that box
        if (!p && inputs.mrp && inputs.mrpControlled) {
          const star = h('span', { class: 'req-mark', 'aria-hidden': 'true' }, ' *');
          const mark = () => {
            const need = inputs.mrpControlled.checked;
            if (need) rows.mrp.querySelector('span').append(star);
            else star.remove();
            inputs.mrp.setAttribute('aria-required', String(need));
          };
          inputs.mrpControlled.addEventListener('change', mark);
          mark();
        }
        // a new product follows its category's batch and expiry rule; the user can still change the two boxes afterwards
        if (!p)
          inputs.categoryId.addEventListener('change', () => {
            const want = categoryTracking(r.categories.find((c) => c.id === inputs.categoryId.value));
            for (const [name, on] of Object.entries(want)) inputs[name].checked = on;
          });
      },
      submit: async (v) => {
        if ((v.packSize === '') !== (v.packUomId === '')) throw new Error('Pack size and Pack unit go together: fill in both, or leave both blank');
        if (v.packSize !== '' && !(Number(v.packSize) > 0)) throw new Error('Pack size must be more than 0');
        // an MRP item needs its MRP, otherwise the rule "selling price cannot exceed MRP" has nothing to compare with
        if (!p && v.mrpControlled && v.mrp === '') throw Object.assign(new Error('MRP is required for an MRP item (or untick "MRP item")'), { field: 'mrp' });
        if (p) {
          const patch = build(v, {});
          await withConfirm((x) => api('PATCH', `/products/${p.id}`, { version: p.version, body: { ...patch, ...x } }), 'confirmDuplicate');
        } else {
          const b = build(v, {});
          if (b.hsnConfirmed === false) delete b.hsnConfirmed;
          await withConfirm((x) => api('POST', '/products', { body: { ...b, ...x } }), 'confirmDuplicate');
        }
      },
    });
  }

  /** Change a product's HSN / tax category from a date (effective-dated, earlier documents keep their rate). Resolves with the values, or null when cancelled. */
  function taxMappingDialog(id) {
    return formDialog({
      title: 'Tax mapping',
      intro: 'Effective-dated: takes effect from the date; earlier documents keep their rate.',
      fields: [
        { name: 'effectiveFrom', label: 'Effective from', type: 'date', required: true, value: today() },
        { name: 'hsnCode', label: 'HSN code' },
        { name: 'taxCode', label: 'Tax category' },
        { name: 'hsnConfirmed', label: 'HSN not in library - confirm', type: 'checkbox' },
        { name: 'reason', label: 'Reason' },
      ],
      submit: (v) =>
        api('POST', `/products/${id}/tax`, {
          body: {
            effectiveFrom: v.effectiveFrom,
            ...(v.hsnCode ? { hsnCode: v.hsnCode } : {}),
            ...(v.taxCode ? { taxCode: v.taxCode } : {}),
            ...(v.hsnConfirmed ? { hsnConfirmed: true } : {}),
            ...(v.reason ? { reason: v.reason } : {}),
          },
        }),
    });
  }

  async function addProduct() {
    if (await productForm(null)) {
      ok('Product created');
      render();
    }
  }

  // ---- product detail ------------------------------------------------------------------------------------------------------------------
  async function detail(id) {
    const p = await api('GET', `/products/${id}`);
    const r = refs ?? (await loadRefs());
    const sub = h('div');
    let st = sessionStorageGet('agro360.productSub') || 'units';
    const subs = {
      units: async () => {
        const u = await api('GET', `/products/${id}/units`);
        const list = u.items ?? u;
        return h(
          'div',
          {},
          table(
            [
              { title: 'Unit', render: (x) => `${x.code}${x.isBase ? ' (base)' : ''}` },
              { title: '1 unit = base units', render: (x) => x.factor },
              { title: 'Precision', render: (x) => x.precision },
            ],
            list,
          ),
          can('product.uom.manage')
            ? action(
                'Edit alternate units',
                async () => {
                  const alt = list.filter((x) => !x.isBase);
                  const text = alt.map((x) => `${x.code}=${x.factor}`).join('\n');
                  const v = await formDialog({
                    title: 'Alternate units',
                    intro: 'One per line as CODE=factor, e.g. BAG=50 (1 bag = 50 of the base unit). Up to 4 decimals.',
                    fields: [{ name: 'text', label: 'Units', type: 'textarea', value: text }],
                    submit: async (v) => {
                      const units = v.text
                        .split('\n')
                        .map((l) => l.trim())
                        .filter(Boolean)
                        .map((l) => {
                          const [c, fct] = l.split('=').map((s) => s.trim());
                          const um = r.uoms.find((x) => x.code === c.toUpperCase());
                          if (!um) throw new Error(`unit ${c} not found`);
                          return { uomId: um.id, factor: fct };
                        });
                      await api('PUT', `/products/${id}/units`, { body: { units } });
                    },
                  });
                  if (v) ok();
                },
                { after: () => renderDetail() },
              )
            : null,
        );
      },
      composition: async () => {
        const c = await api('GET', `/products/${id}/composition`);
        const rows = c.items ?? c;
        return h(
          'div',
          {},
          table(
            [
              { title: 'Ingredient', render: (x) => h('span', {}, x.ingredientName, x.banned ? badge('BANNED', 'bad') : null) },
              { title: '%', render: (x) => x.percentage },
              { title: 'Formulation', render: (x) => x.formulation ?? '-' },
            ],
            rows,
            'No composition recorded.',
          ),
          can('product.update')
            ? action(
                'Edit composition',
                async () => {
                  const ing = await api('GET', '/ingredients');
                  const list = ing.items ?? ing;
                  const v = await formDialog({
                    title: 'Composition',
                    intro:
                      'One per line: Ingredient name, percentage, optional formulation (EC, WP, SC...). Ingredients come from the ingredient master (add them with the button below).',
                    fields: [
                      {
                        name: 'text',
                        label: 'Rows',
                        type: 'textarea',
                        value: rows.map((x) => `${x.ingredientName}, ${x.percentage}${x.formulation ? `, ${x.formulation}` : ''}`).join('\n'),
                      },
                    ],
                    submit: async (v) => {
                      const out = v.text
                        .split('\n')
                        .map((l) => l.trim())
                        .filter(Boolean)
                        .map((l) => {
                          const [n, pct, fm] = l.split(',').map((s) => s.trim());
                          const g = list.find((x) => x.name.toLowerCase() === n.toLowerCase());
                          if (!g) throw new Error(`ingredient "${n}" is not in the master`);
                          return { ingredientId: g.id, percentage: pct, ...(fm ? { formulation: fm.toUpperCase() } : {}) };
                        });
                      await api('PUT', `/products/${id}/composition`, { body: { rows: out } });
                    },
                  });
                  if (v) ok();
                },
                { after: () => renderDetail() },
              )
            : null,
          can('product.update')
            ? action('Add ingredient to master', async () => {
                const v = await formDialog({
                  title: 'New ingredient',
                  fields: [
                    { name: 'name', label: 'Name', required: true },
                    ...(can('product.regulated')
                      ? [
                          { name: 'banned', label: 'Banned', type: 'checkbox' },
                          { name: 'banReason', label: 'Ban reason' },
                        ]
                      : []),
                  ],
                  submit: (v) => api('POST', '/ingredients', { body: { name: v.name, ...(v.banned ? { banned: true, banReason: v.banReason } : {}) } }),
                });
                if (v) ok();
              })
            : null,
        );
      },
      barcodes: async () => {
        const b = await api('GET', `/products/${id}/barcodes`);
        const rows = b.items ?? b;
        const manage = can('product.barcode');
        return h(
          'div',
          {},
          table(
            [
              { title: 'Barcode', render: (x) => h('div', {}, barcodeNode(x.barcode)) },
              { title: 'Kind', render: (x) => `${x.kind}${x.isPrimary ? ' (primary)' : ''}` },
              {
                title: '',
                render: (x) => (manage ? action('Remove', () => api('DELETE', `/products/${id}/barcodes/${x.id}`), { after: () => renderDetail() }) : null),
              },
            ],
            rows,
            'No barcode yet.',
          ),
          manage
            ? h(
                'div',
                { class: 'toolbar' },
                action('Generate internal EAN-13', () => api('POST', `/products/${id}/barcodes`, { body: { generate: true } }), {
                  cls: 'btn primary',
                  after: () => renderDetail(),
                }),
                action(
                  'Add manufacturer barcode',
                  async () => {
                    const v = await formDialog({
                      title: 'Barcode',
                      fields: [{ name: 'barcode', label: 'Barcode', required: true }],
                      submit: (v) => api('POST', `/products/${id}/barcodes`, { body: { barcode: v.barcode } }),
                    });
                    if (v) ok();
                  },
                  { after: () => renderDetail() },
                ),
              )
            : null,
        );
      },
      tax: async () => {
        const t = await api('GET', `/products/${id}/tax`);
        return h(
          'div',
          {},
          h(
            'p',
            {},
            `Today: HSN ${t.current?.hsnCode ?? '-'}, category ${t.current?.taxCode ?? '-'}; resolved: ${t.resolved?.ratePct != null ? `${t.resolved.code} ${pctText(t.resolved.ratePct)}%` : (t.resolved?.problem ?? '-')}`,
          ),
          table(
            [
              { title: 'From', render: (x) => x.effectiveFrom },
              { title: 'HSN', render: (x) => x.hsnCode ?? '-' },
              { title: 'Tax category', render: (x) => x.taxCode ?? '-' },
              { title: 'Reason', render: (x) => x.reason ?? '' },
            ],
            t.history ?? [],
          ),
          can('product.tax.manage')
            ? action(
                'Change tax mapping',
                async () => {
                  if (await taxMappingDialog(id)) ok();
                },
                { cls: 'btn primary', after: () => renderDetail() },
              )
            : null,
        );
      },
      prices: async () => {
        const pr = await api('GET', `/products/${id}/prices`);
        const rows = pr.items ?? pr;
        return h(
          'div',
          {},
          table(
            [
              { title: 'From', render: (x) => x.effectiveFrom },
              { title: 'MRP', render: (x) => money(x.mrp) },
              { title: 'Selling', render: (x) => money(x.sellingPrice) },
              ...(cost ? [{ title: 'Cost', render: (x) => money(x.purchasePrice) }] : []),
              { title: 'Reason', render: (x) => x.reason ?? '' },
            ],
            rows,
          ),
          can('pricing.manage') || can('product.update')
            ? action(
                'Set price',
                async () => {
                  const v = await formDialog({
                    title: 'New price',
                    intro: 'Effective immediately or from a chosen date; earlier prices stay in history. Blank fields keep the current value.',
                    fields: [
                      { name: 'effectiveFrom', label: 'Effective from', type: 'date', value: today() },
                      { name: 'mrp', label: 'MRP', type: 'number' },
                      { name: 'sellingPrice', label: 'Selling price', type: 'number' },
                      ...(cost ? [{ name: 'purchasePrice', label: 'Purchase price (cost)', type: 'number' }] : []),
                      { name: 'reason', label: 'Reason' },
                    ],
                    warn: (v) =>
                      v.purchasePrice && v.sellingPrice && Number(v.purchasePrice) > Number(v.sellingPrice)
                        ? `The cost (${v.purchasePrice}) is higher than the selling price (${v.sellingPrice}), so every sale will make a loss.`
                        : null,
                    submit: (v) => {
                      const b = {};
                      for (const [k, x] of Object.entries(v)) if (x !== '') b[k] = x;
                      return api('POST', `/products/${id}/prices`, { body: b });
                    },
                  });
                  if (v) ok();
                },
                { cls: 'btn primary', after: () => renderDetail() },
              )
            : null,
        );
      },
      history: async () => {
        const hs = await api('GET', `/products/${id}/history`);
        return table(
          [
            { title: 'When', render: (x) => fmtDate(x.at) },
            { title: 'Action', render: (x) => x.action },
            { title: 'Field', render: (x) => x.field },
            { title: 'Old', render: (x) => x.oldValue ?? '-' },
            { title: 'New', render: (x) => x.newValue ?? '-' },
            { title: 'Reason', render: (x) => x.reason ?? '' },
          ],
          hs.items ?? hs,
        );
      },
      compliance: async () => {
        const manage = can('product.regulated');
        return h(
          'div',
          {},
          h(
            'p',
            {},
            `Regulated type: ${p.regulatedType}. Farmer ID required: ${p.requiresFarmerId ? 'yes' : 'no'}. Recommendation required: ${p.requiresRecommendation ? 'yes' : 'no'}. Max per customer per day: ${p.maxQtyPerCustomerDay ?? '-'}.`,
          ),
          h('p', {}, p.banned ? badge('BANNED', 'bad') : null, ' ', p.saleBlocked ? badge('SALE BLOCKED', 'bad') : null),
          manage
            ? action(
                'Edit compliance flags',
                async () => {
                  const v = await formDialog({
                    title: 'Regulated flags',
                    fields: [
                      {
                        name: 'regulatedType',
                        label: 'Regulated type',
                        type: 'select',
                        value: p.regulatedType,
                        options: enumOpts(REGULATED),
                      },
                      { name: 'requiresRecommendation', label: 'Requires recommendation capture', type: 'checkbox', value: p.requiresRecommendation },
                      { name: 'requiresFarmerId', label: 'Requires farmer identity', type: 'checkbox', value: p.requiresFarmerId },
                      { name: 'maxQtyPerCustomerDay', label: 'Max quantity per customer per day', value: p.maxQtyPerCustomerDay ?? '' },
                      { name: 'saleBlocked', label: 'Sale blocked', type: 'checkbox', value: p.saleBlocked },
                      { name: 'banned', label: 'Banned (cannot be sold or bought)', type: 'checkbox', value: p.banned },
                    ],
                    submit: (v) => api('PATCH', `/products/${id}`, { version: p.version, body: { ...v, maxQtyPerCustomerDay: nz(v.maxQtyPerCustomerDay) } }),
                  });
                  if (v) ok();
                },
                { after: () => renderDetail() },
              )
            : h('p', { class: 'muted' }, 'Changing these flags needs the product.regulated permission.'),
        );
      },
    };
    async function renderDetail() {
      await detailInto(id);
    }
    const bar = h(
      'div',
      { class: 'tabs' },
      Object.keys(subs).map((k) =>
        h(
          'button',
          {
            type: 'button',
            class: `tab${k === st ? ' on' : ''}`,
            onClick: (e) => {
              st = k;
              sessionStorageSet('agro360.productSub', k);
              // show the new tab at once: highlight it and replace the old content with a loading line while the data arrives
              for (const b of e.currentTarget.parentElement.children) b.classList.toggle('on', b === e.currentTarget);
              sub.replaceChildren(h('p', { class: 'muted', role: 'status' }, 'Loading...'));
              renderDetail();
            },
          },
          k[0].toUpperCase() + k.slice(1),
        ),
      ),
    );
    sub.append(await subs[st]());
    const lifecycle = can('product.deactivate')
      ? [
          p.status === 'ACTIVE'
            ? action('Deactivate', () => withConfirm((x) => api('POST', `/products/${id}/deactivate`, { body: x }), 'confirmStock'), { after: renderDetail })
            : null,
          p.status === 'ACTIVE' || p.status === 'INACTIVE'
            ? action('Archive', () => withConfirm((x) => api('POST', `/products/${id}/archive`, { body: x }), 'confirmStock'), { after: renderDetail })
            : null,
          p.status !== 'ACTIVE'
            ? action('Activate', () => api('POST', `/products/${id}/activate`, { body: {} }), { cls: 'btn primary', after: renderDetail })
            : null,
        ]
      : [];
    return section(
      `${p.code} - ${p.name}`,
      h(
        'p',
        {},
        badge(titleCase(p.status), KIND[p.status]),
        ` ${p.categoryName ?? ''} | ${p.brandName ?? 'no brand'} | base ${p.baseUomCode} | MRP ${p.mrp ?? '-'} | price ${p.sellingPrice ?? '-'}${cost ? ` | cost ${p.purchasePrice ?? '-'}` : ''}`,
      ),
      h(
        'div',
        { class: 'toolbar' },
        h(
          'button',
          {
            class: 'btn',
            onClick: () => {
              currentDetail = null;
              render();
            },
          },
          'Back to list',
        ),
        can('inventory.view') ? action('Dashboard', () => openProductDashboard(ctx, p)) : null,
        can('product.update')
          ? action(
              'Edit',
              async () => {
                if (await productForm(p)) ok();
              },
              { after: renderDetail },
            )
          : null,
        ...lifecycle,
      ),
      bar,
      sub,
    );
  }
  let currentDetail = null;
  /** Opens a product's page from any tab. */
  function openProduct(id) {
    tab = 'products';
    currentDetail = id;
    return render();
  }
  async function detailInto(id) {
    currentDetail = id;
    body.replaceChildren(await detail(id));
  }

  /** View / Edit / Delete for a product row. Products are never erased (their history must stay), so Delete archives: the product leaves the lists and cannot be sold. */
  function productRowActions(x, refresh) {
    const archived = x.status === 'ARCHIVED';
    return rowBtns([
      { label: 'View', run: () => detailInto(x.id) },
      {
        label: 'Edit',
        disabled: !can('product.update'),
        why: 'You need the product.update permission',
        run: async () => (await productForm(x)) && (ok(), refresh()),
      },
      {
        label: 'Delete',
        danger: true,
        disabled: !can('product.deactivate') || archived,
        why: archived ? 'Already deleted (archived)' : 'You need the product.deactivate permission',
        run: async () => {
          if (
            !(await confirmDialog(
              'Delete product?',
              `${x.code} - ${x.name} will be archived: it leaves the lists and cannot be sold. Its history is kept.`,
              'Delete',
            ))
          )
            return;
          await withConfirm((c) => api('POST', `/products/${x.id}/archive`, { body: c }), 'confirmStock');
          ok('Product deleted');
          await refresh();
        },
      },
    ]);
  }

  const sections = {
    products: async () => {
      if (currentDetail) return detail(currentDetail);
      const r = refs ?? (await loadRefs());
      // one searchable category list that always opens below the box; sub-categories are indented, not dashed
      const catSel = h(
        'select',
        { 'aria-label': 'Category' },
        opts(r.categories, catLabel, (c) => c.id, 'All categories').map((o) => h('option', { value: o.value }, o.label)),
      );
      const catBox = searchableSelect(catSel).box;
      catBox.classList.add('filter-combo');
      const stSel = h(
        'select',
        { 'aria-label': 'Status' },
        [
          ['', 'Not archived'],
          ['ACTIVE', 'Active'],
          ['INACTIVE', 'Inactive'],
          ['ARCHIVED', 'Archived'],
          ['ALL', 'All'],
        ].map(([v, l]) => h('option', { value: v }, l)),
      );
      const reg = h(
        'select',
        { 'aria-label': 'Regulation' },
        [['', 'Any regulation'], ...REGULATED.slice(1).map((s) => [s, titleCase(s)])].map(([v, l]) => h('option', { value: v }, l)),
      );
      const gapSel = h(
        'select',
        { 'aria-label': 'Needs attention' },
        [['', 'All products'], ...Object.entries(PRODUCT_GAPS).map(([k, g]) => [k, g.label])].map(([v, l]) => h('option', { value: v }, l)),
      );
      gapSel.value = listFilter?.gap ?? '';
      stSel.value = listFilter?.status ?? '';
      listFilter = null;
      const res = h('div');
      // newest first; every page of the answer is loaded so the list's own search box covers all products
      const loadAll = async () => {
        const items = [];
        let total = 0;
        for (let off = 0; off < 5000; off += 200) {
          const d = await api(
            'GET',
            `/products${qs({ categoryId: catSel.value, status: stSel.value, regulatedType: reg.value, sort: 'newest', limit: 200, offset: off })}`,
          );
          total = d.total;
          items.push(...d.items);
          if (!d.items.length || items.length >= total) break;
        }
        return { items, total };
      };
      const run = async () => {
        const d = await loadAll();
        const gap = PRODUCT_GAPS[gapSel.value];
        const shown = gap ? d.items.filter(gap.has) : d.items;
        res.replaceChildren(
          h('p', { class: 'muted' }, `${gap ? shown.length : d.total} product(s), newest first`),
          table(
            [
              {
                title: 'Code',
                render: (x) =>
                  h(
                    'a',
                    {
                      href: '#/products',
                      onClick: (e) => {
                        e.preventDefault();
                        detailInto(x.id);
                      },
                    },
                    x.code,
                  ),
              },
              { title: 'Name', render: (x) => h('div', {}, h('strong', {}, x.name), h('div', { class: 'muted small' }, x.localName ?? '')) },
              { title: 'Category', render: (x) => x.categoryName ?? '-' },
              { title: 'Brand', render: (x) => x.brandName ?? '-' },
              { title: 'Pack', render: (x) => (x.packSize ? `${packNum(x.packSize)} ${x.packUomCode}` : '-') },
              { title: 'MRP', render: (x) => money(x.mrp) },
              { title: 'Price', render: (x) => money(x.sellingPrice) },
              { title: 'HSN', render: (x) => x.hsnCode ?? x.taxCode ?? badge('missing', 'warn') },
              { title: 'Status', render: (x) => badge(titleCase(x.status), KIND[x.status]) },
              { heading: 'Actions', render: (x) => productRowActions(x, run) },
            ],
            shown,
            'No products match.',
            { name: 'products', search: true, searchPlaceholder: 'Search by name, code, category, brand...' },
          ),
        );
      };
      for (const el of [catSel, stSel, reg, gapSel]) el.addEventListener('change', () => run().catch((x) => toast(x.message, 'err')));
      const node = section(
        'Products',
        h(
          'div',
          { class: 'toolbar' },
          catBox,
          stSel,
          reg,
          gapSel,
          can('product.create')
            ? h(
                'button',
                {
                  class: 'btn primary',
                  onClick: () => addProduct(),
                },
                'New product',
              )
            : null,
        ),
        res,
      );
      await run();
      return node;
    },

    categories: async () => {
      const r = await loadRefs();
      const manage = can('product.category.manage');
      const fields = (c) => [
        { name: 'name', label: 'Name', required: true, value: c?.name ?? '' },
        {
          name: 'parentId',
          label: 'Parent',
          type: 'select',
          searchable: true,
          value: c?.parentId ?? '',
          options: opts(
            r.categories.filter((x) => x.id !== c?.id),
            catLabel,
            (x) => x.id,
            '(top level, max 4 levels)',
          ),
        },
        { name: 'sortOrder', label: 'Order', value: c?.sortOrder ?? '' },
        { name: 'defaultHsn', label: 'Default HSN', value: c?.defaultHsn ?? '' },
        { name: 'defaultTaxCode', label: 'Default tax category', value: c?.defaultTaxCode ?? '' },
        { name: 'batchRequired', label: 'Batch required', type: 'checkbox', value: c?.batchRequired },
        { name: 'expiryRequired', label: 'Expiry required', type: 'checkbox', value: c?.expiryRequired },
        {
          name: 'regulatedType',
          label: 'Regulated type',
          type: 'select',
          value: c?.regulatedType ?? 'NONE',
          options: enumOpts(REGULATED),
        },
      ];
      const pay = (v) => ({
        name: v.name,
        parentId: nz(v.parentId),
        ...(v.sortOrder !== '' ? { sortOrder: Number(v.sortOrder) } : {}),
        defaultHsn: nz(v.defaultHsn),
        defaultTaxCode: nz(v.defaultTaxCode),
        batchRequired: v.batchRequired,
        expiryRequired: v.expiryRequired,
        regulatedType: v.regulatedType,
      });
      const edit = async (c) => {
        const v = await formDialog({
          title: c ? `Edit ${c.name}` : 'New category',
          fields: fields(c),
          submit: (v) =>
            c ? api('PATCH', `/product-categories/${c.id}`, { version: c.version, body: pay(v) }) : api('POST', '/product-categories', { body: pay(v) }),
        });
        if (v) {
          ok();
          await render();
          // a new category is listed first among its siblings (newest first); mark it so it is easy to find
          if (!c) flashRow(body, v.name);
        }
      };
      const merge = async (c) => {
        const v = await formDialog({
          title: `Merge ${c.name}`,
          intro: 'Products and sub-categories move to the target; this category becomes a merged record.',
          fields: [
            {
              name: 'targetId',
              label: 'Target',
              type: 'select',
              required: true,
              searchable: true,
              options: opts(
                r.categories.filter((x) => x.id !== c.id),
                catLabel,
              ),
            },
          ],
          submit: (v) => api('POST', `/product-categories/${c.id}/merge`, { body: { targetId: v.targetId } }),
        });
        if (v) {
          ok();
          render();
        }
      };
      const remove = async (c) => {
        if (await confirmDialog('Delete category', `Delete ${c.name}?`, 'Delete')) {
          await api('DELETE', `/product-categories/${c.id}`);
          render();
        }
      };
      // the same three actions on every row; one that cannot be used says why
      const actions = (c) =>
        manage
          ? rowBtns([
              { label: 'Edit', run: () => edit(c) },
              { label: 'Merge into...', run: () => merge(c) },
              {
                label: 'Delete',
                danger: true,
                disabled: c.productCount > 0 || c.childCount > 0,
                why: c.productCount > 0 ? 'Products use this category; merge it into another instead' : 'It has sub-categories; delete or move them first',
                run: () => remove(c),
              },
            ])
          : null;
      return section(
        'Category tree',
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => edit(null) }, 'Add category')) : null,
        table(
          [
            {
              title: 'Category',
              render: (c) => h('span', { class: `cat-name level-${c.level}`, title: c.name }, plainText(c.name)),
            },
            {
              title: 'Defaults',
              render: (c) =>
                [
                  c.batchRequired ? 'Batch' : null,
                  c.expiryRequired ? 'Expiry' : null,
                  c.regulatedType !== 'NONE' ? titleCase(c.regulatedType) : null,
                  c.defaultHsn ? `HSN ${c.defaultHsn}` : null,
                ]
                  .filter(Boolean)
                  .join(', ') || '-',
            },
            { title: 'Products', render: (c) => c.productCount },
            { heading: 'Actions', render: actions },
          ],
          r.categories,
          'No categories yet.',
          { name: 'categories', search: true, pager: true },
        ),
      );
    },

    brands: async () => {
      const [b, m] = await Promise.all([api('GET', '/brands'), api('GET', '/manufacturers')]);
      const brands = b.items ?? b;
      const mans = m.items ?? m;
      const manage = can('product.brand.manage');
      const brandForm = async (x) => {
        const v = await formDialog({
          title: x ? `Edit ${x.name}` : 'New brand',
          fields: [
            { name: 'name', label: 'Brand', required: true, value: x?.name ?? '' },
            { name: 'manufacturerId', label: 'Manufacturer', type: 'select', value: x?.manufacturerId ?? '', options: opts(mans, (z) => nameCase(z.name)) },
            ...(x ? [] : [{ name: 'newManufacturer', label: 'or new manufacturer name' }]),
            { name: 'marketingCompany', label: 'Marketing company', value: x?.marketingCompany ?? '' },
            { name: 'contactName', label: 'Contact', value: x?.contactName ?? '' },
            { name: 'registrationNo', label: 'Registration no. (pesticide / seed)', value: x?.registrationNo ?? '' },
          ],
          submit: (v) => {
            const bd = { name: v.name, marketingCompany: nz(v.marketingCompany), contactName: nz(v.contactName), registrationNo: nz(v.registrationNo) };
            if (v.manufacturerId) bd.manufacturerId = v.manufacturerId;
            else if (v.newManufacturer) bd.manufacturer = { name: v.newManufacturer };
            return x
              ? withConfirm((c) => api('PATCH', `/brands/${x.id}`, { version: x.version, body: { ...bd, ...c } }), 'confirmDuplicate')
              : withConfirm((c) => api('POST', '/brands', { body: { ...bd, ...c } }), 'confirmDuplicate');
          },
        });
        if (v) {
          ok();
          render();
        }
      };
      const manForm = async (x) => {
        const v = await formDialog({
          title: x ? `Edit ${nameCase(x.name)}` : 'New manufacturer',
          fields: [
            { name: 'name', label: 'Name', required: true, value: x?.name ?? '' },
            { name: 'registrationNo', label: 'Registration no.', value: x?.registrationNo ?? '' },
            { name: 'phone', label: 'Phone', value: x?.phone ?? '' },
            ...(x
              ? [
                  { name: 'contactName', label: 'Contact', value: x.contactName ?? '' },
                  { name: 'email', label: 'Email', value: x.email ?? '' },
                  { name: 'address', label: 'Address', value: x.address ?? '' },
                ]
              : []),
          ],
          submit: (v) =>
            x
              ? withConfirm(
                  (c) =>
                    api('PATCH', `/manufacturers/${x.id}`, {
                      version: x.version,
                      body: {
                        name: v.name,
                        registrationNo: nz(v.registrationNo),
                        phone: nz(v.phone),
                        contactName: nz(v.contactName),
                        email: nz(v.email),
                        address: nz(v.address),
                        ...c,
                      },
                    }),
                  'confirmDuplicate',
                )
              : withConfirm(
                  (c) => api('POST', '/manufacturers', { body: { name: v.name, registrationNo: nz(v.registrationNo), phone: nz(v.phone), ...c } }),
                  'confirmDuplicate',
                ),
        });
        if (v) {
          ok();
          render();
        }
      };
      return h(
        'div',
        {},
        section(
          'Brands',
          manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => brandForm(null) }, 'Add brand')) : null,
          filteredTable({
            name: 'brands',
            rows: brands,
            empty: 'No brands yet.',
            filters: [
              { label: 'All manufacturers', options: mans.map((z) => [z.id, nameCase(z.name)]), test: (x, v) => x.manufacturerId === v },
              { label: 'All statuses', options: [...new Set(brands.map((x) => x.status))].map((s) => [s, titleCase(s)]), test: (x, v) => x.status === v },
            ],
            columns: [
              { title: 'Brand name', render: (x) => nameCase(x.name) },
              { title: 'Manufacturer', render: (x) => orNotSet(x.manufacturerName && nameCase(x.manufacturerName)) },
              { title: 'Registration no.', render: (x) => orNotSet(x.registrationNo) },
              { title: 'Products', render: (x) => x.productCount },
              { title: 'Status', render: (x) => badge(titleCase(x.status), KIND[x.status]) },
              {
                heading: 'Actions',
                render: (x) =>
                  rowBtns([
                    {
                      label: 'View',
                      run: () =>
                        viewDialog(nameCase(x.name), [
                          ['Manufacturer', x.manufacturerName && nameCase(x.manufacturerName)],
                          ['Marketing company', x.marketingCompany],
                          ['Contact', x.contactName],
                          ['Registration no.', x.registrationNo],
                          ['Products', x.productCount],
                          ['Status', titleCase(x.status)],
                        ]),
                    },
                    manage ? { label: 'Edit', run: () => brandForm(x) } : null,
                  ]),
              },
            ],
          }),
        ),
        section(
          'Manufacturers',
          manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn', onClick: () => manForm(null) }, 'Add manufacturer')) : null,
          filteredTable({
            name: 'manufacturers',
            rows: mans,
            empty: 'No manufacturers yet.',
            columns: [
              { title: 'Name', render: (x) => nameCase(x.name) },
              { title: 'Registration no.', render: (x) => orNotSet(x.registrationNo) },
              { title: 'Phone', render: (x) => orNotSet(x.phone) },
              {
                heading: 'Actions',
                render: (x) =>
                  rowBtns([
                    {
                      label: 'View',
                      run: () =>
                        viewDialog(nameCase(x.name), [
                          ['Registration no.', x.registrationNo],
                          ['Phone', x.phone],
                          ['Contact', x.contactName],
                          ['Email', x.email],
                          ['Address', x.address],
                          ['Status', titleCase(x.status)],
                        ]),
                    },
                    manage ? { label: 'Edit', run: () => manForm(x) } : null,
                    manage
                      ? {
                          label: 'Delete',
                          danger: true,
                          disabled: brands.some((z) => z.manufacturerId === x.id),
                          why: 'Brands use this manufacturer',
                          run: async () => {
                            if (!(await confirmDialog('Delete manufacturer?', `${nameCase(x.name)} will be removed.`, 'Delete'))) return;
                            await api('DELETE', `/manufacturers/${x.id}`);
                            ok('Manufacturer deleted');
                            render();
                          },
                        }
                      : null,
                  ]),
              },
            ],
          }),
        ),
      );
    },

    units: async () => {
      const r = await loadRefs();
      const manage = can('product.uom.manage');
      const unitForm = async (u) => {
        const v = await formDialog({
          title: u ? `Edit ${u.code}` : 'New unit',
          fields: [
            { name: 'code', label: 'Code', required: true, value: u?.code ?? '', ...(u ? { attrs: { readonly: true }, hint: 'The code never changes' } : {}) },
            { name: 'name', label: 'Name', required: true, value: u?.name ?? '' },
            { name: 'precision', label: 'Decimal places (0-6)', value: String(u?.precision ?? 3) },
            ...(u ? [{ name: 'active', label: 'Active', type: 'checkbox', value: u.active }] : []),
          ],
          submit: (v) =>
            u
              ? api('PATCH', `/uoms/${u.id}`, { body: { name: v.name, precision: Number(v.precision), active: v.active } })
              : api('POST', '/uoms', { body: { code: v.code, name: v.name, precision: Number(v.precision) } }),
        });
        if (v) {
          ok();
          render();
        }
      };
      return section(
        'Units of measure',
        h('p', { class: 'muted' }, 'Stock is always stored in the product base unit; per-product conversions are on the product Units tab.'),
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => unitForm(null) }, 'Add unit')) : null,
        filteredTable({
          name: 'units',
          rows: r.uoms,
          empty: 'No units yet.',
          filters: [
            {
              label: 'All statuses',
              options: [
                ['active', 'Active'],
                ['inactive', 'Inactive'],
              ],
              test: (u, v) => (v === 'active') === u.active,
            },
            {
              label: 'Any precision',
              options: [...new Set(r.uoms.map((u) => u.precision))].sort((a, b) => a - b).map((p) => [String(p), `${p} decimal place${p === 1 ? '' : 's'}`]),
              test: (u, v) => String(u.precision) === v,
            },
          ],
          columns: [
            { title: 'Code', render: (u) => u.code },
            { title: 'Name', render: (u) => nameCase(u.name) },
            { title: 'Precision', render: (u) => u.precision },
            { title: 'Status', render: (u) => badge(u.active ? 'Active' : 'Inactive', u.active ? 'ok' : 'off') },
            {
              heading: 'Actions',
              render: (u) =>
                rowBtns([
                  {
                    label: 'View',
                    run: () =>
                      viewDialog(`${u.code} - ${nameCase(u.name)}`, [
                        ['Code', u.code],
                        ['Name', nameCase(u.name)],
                        ['Decimal places', u.precision],
                        ['Status', u.active ? 'Active' : 'Inactive'],
                      ]),
                  },
                  manage ? { label: 'Edit', run: () => unitForm(u) } : null,
                  manage
                    ? {
                        label: 'Delete',
                        danger: true,
                        run: async () => {
                          if (!(await confirmDialog('Delete unit?', `${u.code} will be removed. A unit that products use cannot be deleted.`, 'Delete')))
                            return;
                          await api('DELETE', `/uoms/${u.id}`);
                          ok('Unit deleted');
                          render();
                        },
                      }
                    : null,
                ]),
            },
          ],
        }),
      );
    },

    prices: async () => {
      const startStatus = listFilter?.priceStatus ?? '';
      listFilter = null;
      const d = await api('GET', '/price-lists');
      const lists = d.items ?? d;
      const manage = can('pricing.manage');
      const open = async (l) => {
        const x = await api('GET', `/price-lists/${l.id}`);
        const draft = x.status === 'DRAFT';
        const pane = section(
          `${x.code} r${x.revision} - ${x.name}`,
          h(
            'p',
            {},
            badge(titleCase(x.status), KIND[x.status]),
            ` ${titleCase(x.kind)}${x.effectiveFrom ? ` | from ${x.effectiveFrom}` : ''}${x.effectiveTo ? ` to ${x.effectiveTo}` : ''}`,
          ),
          h(
            'div',
            { class: 'toolbar' },
            h('button', { class: 'btn', onClick: () => render() }, 'Back'),
            manage && draft
              ? action('Edit lines', async () => {
                  const v = await formDialog({
                    title: 'Lines',
                    intro: 'One per line: product code, then a price (e.g. DAP-50, 1200) or a percent (e.g. DAP-50, -5%).',
                    fields: [
                      { name: 'text', label: 'Lines', type: 'textarea', value: x.items.map((i) => `${i.code}, ${i.price ?? `${i.adjustPct}%`}`).join('\n') },
                    ],
                    submit: async (v) => {
                      const items = [];
                      for (const ln of v.text
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean)) {
                        const [code, val] = ln.split(',').map((s) => s.trim());
                        const f = await api('GET', `/products${qs({ q: code, limit: 20 })}`);
                        const pr = f.items.find((p) => p.code.toLowerCase() === code.toLowerCase());
                        if (!pr) throw new Error(`product ${code} not found`);
                        items.push(val.endsWith('%') ? { skuId: pr.id, adjustPct: val.slice(0, -1) } : { skuId: pr.id, price: val });
                      }
                      await api('PUT', `/price-lists/${x.id}/items`, { version: x.version, body: { items } });
                    },
                  });
                  if (v) {
                    ok();
                    open(l);
                  }
                })
              : null,
            manage && x.status !== 'ENDED'
              ? action('Assignments', async () => {
                  const v = await formDialog({
                    title: 'Assigned to',
                    intro: 'One per line: CUSTOMER:<id> or CUSTOMER_CATEGORY:<id>. The customer master arrives with M08, so ids are entered as references.',
                    fields: [{ name: 'text', label: 'Assignments', type: 'textarea', value: x.assignments.map((a) => `${a.scope}:${a.refId}`).join('\n') }],
                    submit: (v) =>
                      api('PUT', `/price-lists/${x.id}/assignments`, {
                        version: x.version,
                        body: {
                          assignments: v.text
                            .split('\n')
                            .map((s) => s.trim())
                            .filter(Boolean)
                            .map((s) => {
                              const [scope, refId] = s.split(':');
                              return { scope, refId };
                            }),
                        },
                      }),
                  });
                  if (v) {
                    ok();
                    open(l);
                  }
                })
              : null,
            manage && draft
              ? action(
                  'Publish',
                  async () => {
                    const v = await formDialog({
                      title: 'Publish',
                      intro: 'After publishing the lines never change; use Revise for changes.',
                      fields: [{ name: 'effectiveFrom', label: 'Effective from', type: 'date', value: today(), required: true }],
                      submit: (v) => api('POST', `/price-lists/${x.id}/publish`, { version: x.version, body: { effectiveFrom: v.effectiveFrom } }),
                    });
                    if (v) {
                      ok('Published');
                      open(l);
                    }
                  },
                  { cls: 'btn primary' },
                )
              : null,
            manage && !draft
              ? action('Revise', async () => {
                  const n = await api('POST', `/price-lists/${x.id}/revise`, { body: {} });
                  ok('Draft revision created');
                  open(n);
                })
              : null,
            manage && x.status === 'PUBLISHED'
              ? action('End', async () => {
                  const v = await formDialog({
                    title: 'End price list',
                    fields: [{ name: 'effectiveTo', label: 'Last day', type: 'date', value: today(), required: true }],
                    submit: (v) => api('POST', `/price-lists/${x.id}/end`, { version: x.version, body: { effectiveTo: v.effectiveTo } }),
                  });
                  if (v) {
                    ok();
                    open(l);
                  }
                })
              : null,
            manage && draft
              ? action('Delete draft', async () => {
                  if (await confirmDialog('Delete draft', 'Delete this draft?', 'Delete')) {
                    await api('DELETE', `/price-lists/${x.id}`);
                    render();
                  }
                })
              : null,
          ),
          table(
            [
              { title: 'Product', render: (i) => `${i.code} ${i.name}` },
              { title: 'Price / %', render: (i) => i.price ?? `${i.adjustPct}%` },
              { title: 'Comes to', render: (i) => i.effectivePrice ?? '-' },
              { title: 'MRP', render: (i) => money(i.mrp) },
            ],
            x.items,
            'No lines yet.',
          ),
          h(
            'p',
            { class: 'muted' },
            `Assigned to ${x.assignments.length} customer/category reference(s). Resolution: customer list, then category list, then the product default price.`,
          ),
        );
        body.replaceChildren(pane);
      };
      return section(
        'Price lists',
        manage
          ? h(
              'div',
              { class: 'toolbar' },
              h(
                'button',
                {
                  class: 'btn primary',
                  onClick: async () => {
                    const v = await formDialog({
                      title: 'New price list',
                      fields: [
                        { name: 'code', label: 'Code', required: true },
                        { name: 'name', label: 'Name', required: true },
                        {
                          name: 'kind',
                          label: 'Kind',
                          type: 'select',
                          options: enumOpts(['RETAIL', 'WHOLESALE', 'DEALER', 'SPECIAL']),
                        },
                      ],
                      submit: (v) => api('POST', '/price-lists', { body: v }),
                    });
                    if (v) {
                      ok();
                      render();
                    }
                  },
                },
                'New price list',
              ),
            )
          : null,
        filteredTable({
          name: 'price-lists',
          rows: lists,
          empty: 'No price lists yet.',
          filters: [
            { label: 'All kinds', options: ['RETAIL', 'WHOLESALE', 'DEALER', 'SPECIAL'].map((k) => [k, titleCase(k)]), test: (l, v) => l.kind === v },
            {
              label: 'All statuses',
              value: startStatus,
              options: ['DRAFT', 'PUBLISHED', 'ENDED'].map((k) => [k, titleCase(k)]),
              test: (l, v) => l.status === v,
            },
          ],
          columns: [
            {
              title: 'Code',
              render: (l) =>
                h(
                  'a',
                  {
                    href: '#/products',
                    onClick: (e) => {
                      e.preventDefault();
                      open(l);
                    },
                  },
                  `${l.code} r${l.revision}`,
                ),
            },
            { title: 'Name', render: (l) => l.name },
            { title: 'Kind', render: (l) => titleCase(l.kind) },
            { title: 'Lines', render: (l) => l.itemCount },
            { title: 'In force', render: (l) => (l.effectiveFrom ? `${l.effectiveFrom} - ${l.effectiveTo ?? 'open'}` : '-') },
            { title: 'Status', render: (l) => badge(titleCase(l.status), KIND[l.status]) },
            {
              heading: 'Actions',
              render: (l) =>
                rowBtns([
                  // the code in the first column opens the list, so there is no second "View" (AUX-133)
                  manage
                    ? {
                        label: 'Edit',
                        disabled: l.status !== 'DRAFT',
                        why: 'Only a draft can be edited; open the list and use Revise',
                        run: async () => {
                          const x = await api('GET', `/price-lists/${l.id}`);
                          const v = await formDialog({
                            title: `Edit ${x.code}`,
                            fields: [
                              { name: 'name', label: 'Name', required: true, value: x.name ?? '' },
                              { name: 'notes', label: 'Notes', type: 'textarea', value: x.notes ?? '' },
                            ],
                            submit: (v) => api('PATCH', `/price-lists/${x.id}`, { version: x.version, body: { name: v.name, notes: nz(v.notes) } }),
                          });
                          if (v) {
                            ok();
                            render();
                          }
                        },
                      }
                    : null,
                  manage
                    ? {
                        label: 'Delete',
                        danger: true,
                        disabled: l.status !== 'DRAFT',
                        why: 'Only a draft can be deleted',
                        run: async () => {
                          if (!(await confirmDialog('Delete draft', `Delete ${l.code} r${l.revision}?`, 'Delete'))) return;
                          await api('DELETE', `/price-lists/${l.id}`);
                          ok('Price list deleted');
                          render();
                        },
                      }
                    : null,
                ]),
            },
          ],
        }),
      );
    },

    tax: async () => {
      const r = await loadRefs();
      const miss = await api('GET', '/products/missing-hsn');
      const manage = can('product.tax.manage');
      const out = h('div');
      return h(
        'div',
        {},
        section(
          `Products with no tax set up (${miss.total})`,
          h('p', { class: 'muted' }, 'A bill cannot work out the tax of these products. This list must be empty before go-live.'),
          filteredTable({
            name: 'missing-hsn',
            rows: miss.items,
            empty: 'None - a bill can work out the tax of every active product.',
            filters: [
              {
                label: 'All categories',
                options: [...new Set(miss.items.map((x) => x.categoryName).filter(Boolean))].sort().map((c) => [c, c]),
                test: (x, v) => x.categoryName === v,
              },
            ],
            columns: [
              { title: 'Code', render: (x) => x.code },
              { title: 'Name', render: (x) => x.name },
              { title: 'Category', render: (x) => orNotSet(x.categoryName) },
              {
                heading: 'Actions',
                render: (x) =>
                  rowBtns([
                    { label: 'View', run: () => openProduct(x.id) },
                    manage
                      ? {
                          // the one thing this list is for: set the product's tax (AUX-130)
                          label: 'Set tax',
                          run: async () => {
                            if (await taxMappingDialog(x.id)) {
                              ok();
                              render();
                            }
                          },
                        }
                      : null,
                    {
                      label: 'Delete',
                      danger: true,
                      disabled: !can('product.deactivate'),
                      why: 'You need the product.deactivate permission',
                      run: async () => {
                        if (
                          !(await confirmDialog(
                            'Delete product?',
                            `${x.code} - ${x.name} will be archived: it leaves the lists and cannot be sold. Its history is kept.`,
                            'Delete',
                          ))
                        )
                          return;
                        await withConfirm((c) => api('POST', `/products/${x.id}/archive`, { body: c }), 'confirmStock');
                        ok('Product deleted');
                        render();
                      },
                    },
                  ]),
              },
            ],
          }),
        ),
        manage
          ? section(
              'Bulk tax update',
              h('p', { class: 'muted' }, 'Choose products by category (with sub-categories) or HSN prefix, set the new mapping from a date. Preview first.'),
              action(
                'Bulk update...',
                async () => {
                  const v = await formDialog({
                    title: 'Bulk tax update',
                    intro: 'The new mapping applies from today. Tax changes cannot be dated in the past or the future.',
                    fields: [
                      {
                        name: 'effectiveFrom',
                        label: 'Effective from',
                        type: 'date',
                        required: true,
                        value: today(),
                        attrs: { min: today(), max: today() },
                        hint: 'Today only',
                      },
                      { name: 'categoryId', label: 'Category', type: 'select', searchable: true, options: opts(r.categories, catLabel) },
                      { name: 'fromHsn', label: 'or current HSN starts with' },
                      { name: 'hsnCode', label: 'New HSN' },
                      { name: 'taxCode', label: 'New tax category' },
                      { name: 'hsnConfirmed', label: 'HSN not in library - confirm', type: 'checkbox' },
                      { name: 'dryRun', label: 'Preview only (no changes)', type: 'checkbox', value: true },
                    ],
                    submit: async (v) => {
                      const res = await api('POST', '/products/bulk-tax-update', {
                        body: {
                          effectiveFrom: v.effectiveFrom,
                          ...(v.categoryId ? { categoryId: v.categoryId } : {}),
                          ...(v.fromHsn ? { fromHsn: v.fromHsn } : {}),
                          set: { ...(v.hsnCode ? { hsnCode: v.hsnCode } : {}), ...(v.taxCode ? { taxCode: v.taxCode } : {}) },
                          ...(v.hsnConfirmed ? { hsnConfirmed: true } : {}),
                          dryRun: v.dryRun,
                        },
                      });
                      out.replaceChildren(
                        h('p', {}, `${res.dryRun ? 'Preview' : 'Done'}: ${res.matched} matched, ${res.changed} changed, ${res.unchanged} unchanged.`),
                        table([{ title: 'Sample', render: (x) => `${x.code} ${x.name}` }], res.sample ?? []),
                      );
                    },
                  });
                  void v;
                },
                { cls: 'btn primary' },
              ),
              out,
            )
          : null,
      );
    },

    io: async () => {
      const result = h('div');
      // a full-width box with its own label (AUX-132)
      const ta = h('textarea', {
        rows: 8,
        class: 'paste-box',
        'aria-label': 'Product rows (CSV)',
        placeholder: 'Paste CSV here or choose a .csv or .xlsx file',
      });
      const file = h('input', { type: 'file', accept: '.csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      let xlsx = null; // an Excel file is sent as it is (base64); a CSV file is shown in the box and can be edited
      const defaultPlaceholder = ta.placeholder;
      file.style.display = 'none';
      const fileBar = h('div', { class: 'toolbar' });
      const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
      const renderFileBar = () => {
        const f = file.files[0];
        if (!f) {
          fileBar.replaceChildren(
            h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Choose file'),
            h('span', { class: 'muted' }, 'No file selected'),
          );
          return;
        }
        fileBar.replaceChildren(
          h('strong', {}, f.name),
          h('span', { class: 'muted' }, fmtSize(f.size)),
          h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Replace'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              onclick: () => {
                file.value = '';
                xlsx = null;
                ta.value = '';
                ta.placeholder = defaultPlaceholder;
                result.replaceChildren();
                renderFileBar();
              },
            },
            'Remove',
          ),
        );
      };
      file.addEventListener('change', async () => {
        const f = file.files[0];
        xlsx = null;
        result.replaceChildren();
        if (!f) return renderFileBar();
        if (/\.xlsx$/i.test(f.name)) {
          xlsx = await fileToBase64(f);
          ta.value = '';
          ta.placeholder = `Excel file chosen: ${f.name} (the first sheet is read; the first row must be the column names)`;
        } else {
          ta.placeholder = defaultPlaceholder;
          ta.value = await f.text();
        }
        renderFileBar();
      });
      renderFileBar();
      const hsn = h('input', { type: 'checkbox' });
      const show = (s) => {
        result.replaceChildren(
          h(
            'p',
            {},
            `Rows ${s.totalRows}: create ${s.createRows}, update ${s.updateRows}, unchanged ${s.unchangedRows}, errors ${s.errorRows}${s.status === 'COMMITTED' ? ' - committed' : ''}.`,
          ),
          table(
            [
              { title: 'Row', render: (e) => e.row },
              { title: 'Column', render: (e) => e.column },
              { title: 'Problem', render: (e) => e.message },
            ],
            s.errors,
            'No errors.',
          ),
          can('product.import') && s.status === 'VALIDATED'
            ? h(
                'div',
                { class: 'toolbar' },
                action(
                  'Import all or nothing',
                  async () => show(await api('POST', `/products/import/${s.jobId}/commit`, { body: { mode: 'ALL_OR_NOTHING' } })),
                  { cls: 'btn primary' },
                ),
                action('Import valid rows only', async () => show(await api('POST', `/products/import/${s.jobId}/commit`, { body: { mode: 'ROW_WISE' } }))),
              )
            : null,
          action('Download report', async () => {
            const t = await rawText(`/products/import/${s.jobId}/report`);
            download('import-report.csv', t);
          }),
        );
      };
      return h(
        'div',
        {},
        section(
          'Export',
          h(
            'div',
            { class: 'toolbar' },
            can('product.export')
              ? action('Download products CSV', async () => download('products.csv', await rawText('/products/export')), { cls: 'btn primary' })
              : h('span', { class: 'muted' }, 'Needs product.export'),
            action('Download import template', async () => download('product-template.csv', await rawText('/products/import/template'))),
          ),
        ),
        can('product.import')
          ? section(
              'Import',
              h(
                'p',
                { class: 'muted' },
                'Up to 10,000 rows, from a CSV or an Excel (.xlsx) file in the template layout. Blank cells leave existing products unchanged. Errors are listed per row and column; nothing imports silently.',
              ),
              file,
              fileBar,
              ta,
              h('label', { class: 'check' }, hsn, ' HSN codes not in the library are confirmed'),
              action(
                'Validate',
                async () =>
                  show(
                    await api('POST', '/products/import', {
                      body: { ...(xlsx ? { xlsx } : { csv: ta.value }), filename: file.files[0]?.name, ...(hsn.checked ? { confirmUnknownHsn: true } : {}) },
                    }),
                  ),
                { cls: 'btn primary' },
              ),
              result,
            )
          : null,
      );
    },

    labels: async () => {
      const sheet = h('div', { class: 'label-sheet' });
      const ta = h('textarea', { rows: 4, class: 'paste-box', 'aria-label': 'Labels to print', placeholder: 'One per line: product code, copies' });
      return section(
        'Print labels',
        h('p', { class: 'muted' }, 'Product, price and barcode. Generate barcodes first on the product Barcodes tab, then print an A4 sheet.'),
        ta,
        h(
          'div',
          { class: 'toolbar' },
          action(
            'Build sheet',
            async () => {
              const parts = [];
              for (const ln of ta.value
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean)) {
                const [code, n] = ln.split(',').map((s) => s.trim());
                const f = await api('GET', `/products${qs({ q: code, limit: 20 })}`);
                const pr = f.items.find((p) => p.code.toLowerCase() === code.toLowerCase());
                if (!pr) throw new Error(`product ${code} not found`);
                parts.push(`${pr.id}:${n || 1}`);
              }
              const d = await api('GET', `/labels${qs({ items: parts.join(',') })}`);
              sheet.replaceChildren(
                ...d.labels.flatMap((l) =>
                  Array.from({ length: l.copies }, () =>
                    h(
                      'div',
                      { class: 'label' },
                      h('strong', {}, l.name),
                      h('div', {}, `${l.packSize ? `${packNum(l.packSize)} ${l.packUnit} ` : ''}MRP ${l.mrp ?? '-'} | ${l.sellingPrice ?? '-'}`),
                      barcodeNode(l.barcode),
                    ),
                  ),
                ),
              );
            },
            { cls: 'btn primary' },
          ),
          h('button', { class: 'btn', onClick: () => window.print() }, 'Print'),
        ),
        sheet,
      );
    },
  };

  async function rawText(path) {
    const { accessToken } = await import('../auth.js');
    const { config } = await import('../config.js');
    const r = await fetch(config.apiBase + path, { headers: { Authorization: `Bearer ${await accessToken()}` } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail ?? `request failed (${r.status})`);
    return r.text();
  }

  sections.dashboard = () =>
    productsDashboard(ctx, (k, filter) => {
      tab = k;
      listFilter = filter ?? null;
      currentDetail = null;
      render();
    });

  const root = h('div');
  async function render() {
    currentDetail = tab === 'products' ? currentDetail : null;
    root.replaceChildren(
      h(
        'div',
        { class: 'tabs', role: 'tablist' },
        TABS.map(([k, label]) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: `tab${k === tab ? ' on' : ''}`,
              onClick: () => {
                tab = k;
                currentDetail = null;
                render();
              },
            },
            label,
          ),
        ),
      ),
      body,
    );
    body.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      const node = await sections[tab]();
      body.replaceChildren(node);
    } catch (e) {
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
    }
  }
  ctx.mount(page('Products', 'Catalogue, pricing, tax mapping, import and labels', root));
  await render();
  if (startNew && root.isConnected) await addProduct(); // not when the person closed the window while it was loading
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
    /* storage unavailable */
  }
}
