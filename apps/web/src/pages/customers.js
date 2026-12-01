// M08 Customers: the customer list and the customer page (the 360 view with its tabs): farms and crops, purchases, credit, activity, complaints, documents, consent and preferences,
// household and groups, inputs applied, loyalty. Every number comes from the API; every button is shown only when the signed-in role holds the permission (the API checks again).
import { rupees } from '../counter-bill.js';
import { words } from '../area-models.js';
import { customersDashboard } from './customers-dashboard.js';
import { findTaken } from './counter-customer.js';
import { customerNameProblem, duplicateProblem, CONTACT_RELATIONS, contactMobileProblem, personNameProblem, wholeField } from '../customer-rules.js';
import { statementViewer } from './statement-view.js';
import { api, apiText, qs } from '../api.js';
import {
  action,
  actionRow,
  badge,
  confirmDialog,
  downloadBlob,
  fileToBase64,
  fmtDate,
  formDialog,
  h,
  liveSearch,
  page,
  rowActions,
  section,
  table,
  toast,
} from '../ui.js';
import { parsePlanLines, planLinesText, shareOf, splitInstallments, territoryOptions } from '../customers-lib.js';
import { money } from '../ui.js';

const opt = (list, v, l) => list.map((x) => ({ value: typeof v === 'function' ? v(x) : x[v], label: typeof l === 'function' ? l(x) : x[l] }));
const KIND = {
  ACTIVE: 'ok',
  INACTIVE: 'off',
  MERGED: 'warn',
  ANONYMIZED: 'off',
  OPEN: 'warn',
  IN_PROGRESS: 'warn',
  RESOLVED: 'ok',
  CLOSED: 'off',
  ESCALATED_SUPPLIER: 'bad',
  PLANNED: 'off',
  SOWN: 'ok',
  GROWING: 'ok',
  HARVESTED: 'ok',
  ABANDONED: 'bad',
};
const st = (v) => {
  const words = String(v ?? '')
    .replace(/_/g, ' ')
    .toLowerCase();
  return badge(words.charAt(0).toUpperCase() + words.slice(1), KIND[v] ?? 'off');
};
const SEASONS = ['KHARIF', 'RABI', 'ZAID', 'PERENNIAL'];
const seasonOpts = SEASONS.map((s) => ({ value: s, label: s.charAt(0) + s.slice(1).toLowerCase() }));
const n = (v) => (v === null || v === undefined || v === '' ? '-' : String(Number(v)));
const today = () => new Date().toISOString().slice(0, 10);
// the person's own calendar day (the UTC day is yesterday in India before 5:30 am)
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const IRRIGATION = ['RAINFED', 'WELL', 'BOREWELL', 'CANAL', 'DRIP', 'SPRINKLER', 'RIVER_TANK', 'OTHER'];
const irrigationOpts = IRRIGATION.map((x) => ({ value: x, label: x.toLowerCase().replace('_', ' ') }));
const LANGS = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
  { value: 'mr', label: 'Marathi' },
];

/** Edit dialog used from the customer list; the customer page has its own copy beside the other profile actions. */
async function editCustomerDialog(id, cats) {
  const p = await api('GET', `/customers/${id}`);
  return formDialog({
    title: `Edit ${p.name}`,
    fields: [
      { name: 'name', label: 'Name', value: p.name, required: true, validate: customerNameProblem, attrs: { minlength: '3' } },
      { name: 'mobile', label: 'Mobile', value: p.mobile ?? '' },
      { name: 'altMobile', label: 'Alternate mobile', value: p.altMobile ?? '' },
      { name: 'village', label: 'Village', value: p.village ?? '' },
      { name: 'gstin', label: 'GSTIN', value: p.gstin ?? '' },
      { name: 'language', label: 'Language', type: 'select', value: p.language, options: LANGS },
      ...(cats?.length
        ? [
            {
              name: 'categoryId',
              label: 'Category',
              type: 'select',
              value: p.categoryId ?? '',
              options: [{ value: '', label: 'Select' }, ...cats.map((k) => ({ value: k.id, label: k.name }))],
            },
          ]
        : []),
    ],
    submit: async (x) => {
      const b = Object.fromEntries(
        Object.entries(x)
          .filter(([k, y]) => y !== '' || ['altMobile', 'gstin', 'mobile', 'village'].includes(k))
          .map(([k, y]) => [k, y === '' ? null : y]),
      );
      await api('PATCH', `/customers/${id}`, { body: b, version: p.version });
      toast('Customer updated');
    },
  });
}

/** One list screen of customers with the filters of the territory model; a row opens the customer page. */
// which of the two views of the Customers screen is open; the screen opens on its Dashboard, as the other screens do
let customersView = 'dashboard';
// leaving for another screen: the next visit starts on the Dashboard again
if (typeof window !== 'undefined')
  window.addEventListener('hashchange', () => {
    if (!/^#\/customers(\/|$)/.test(location.hash)) customersView = 'dashboard';
  });

export async function customersPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const id = ctx.sub?.[0];
  const startNew = ctx.intent === 'new' && can('customer.create'); // opened by the "Add customer" quick action
  if (startNew) customersView = 'list';
  if (id) {
    customersView = 'list'; // back from a customer goes to the list it was opened from
    return customerPage(ctx, id);
  }
  const root = h('div');
  const f = { q: '', categoryId: '', villageId: '', territoryId: '', officerId: '', status: '' };
  const [cats, villages, territories] = await Promise.all([
    api('GET', '/customer-categories'),
    api('GET', '/villages?limit=1000').catch(() => ({ items: [] })),
    api('GET', '/territories').catch(() => ({ items: [] })),
  ]);
  const viewTabs = () =>
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      [
        ['dashboard', 'Dashboard'],
        ['list', 'Customer list'],
      ].map(([key, label]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `tab${key === customersView ? ' on' : ''}`,
            'aria-selected': key === customersView ? 'true' : 'false',
            onClick: () => ((customersView = key), load()),
          },
          label,
        ),
      ),
    );
  async function load() {
    if (customersView === 'dashboard') {
      const host = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
      root.replaceChildren(page('Customers', 'Farmers and business customers of your franchise: one record for every branch.', viewTabs(), host));
      try {
        host.replaceChildren(await customersDashboard(ctx, () => ((customersView = 'list'), load())));
      } catch (e) {
        host.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
      }
      return;
    }
    const r = await api('GET', `/customers${qs({ ...f, limit: 500 })}`);
    const sel = (name, all, items) =>
      h(
        'select',
        { 'aria-label': all, onChange: (e) => ((f[name] = e.target.value), load()) },
        [{ value: '', label: all }, ...items].map((o) => h('option', { value: o.value, selected: o.value === f[name] || null }, o.label)),
      );
    const mayChange = can('customer.update');
    root.replaceChildren(
      page(
        'Customers',
        'Farmers and business customers of your franchise: one record for every branch.',
        viewTabs(),
        h(
          'div',
          { class: 'toolbar' },
          liveSearch({
            id: 'customers',
            placeholder: 'Search name, mobile, village, code',
            value: f.q,
            onSearch: (q) => ((f.q = q), load()),
          }),
          sel('categoryId', 'All categories', opt(cats.items, 'id', 'name')),
          sel(
            'villageId',
            'All villages',
            opt(villages.items, 'id', (v) => `${v.name}, ${v.taluka}, ${v.district}`),
          ),
          sel('territoryId', 'All territories', territoryOptions(territories.items)),
          can('territory.assign') || can('territory.manage')
            ? null
            : h('button', { class: 'btn', onClick: () => ((f.officerId = f.officerId ? '' : 'me'), load()) }, f.officerId ? 'All customers' : 'My villages'),
          can('customer.create') ? h('button', { class: 'btn primary', onClick: () => create(cats.items, villages.items) }, 'New customer') : null,
        ),
        table(
          [
            { title: 'Code', render: (c) => h('a', { href: `#/customers/${c.id}` }, c.code) },
            { title: 'Name', render: (c) => c.name },
            { title: 'Mobile', render: (c) => c.mobile ?? '-' },
            { title: 'Village', render: (c) => c.village || '—' }, // an empty village reads the same on every row (AUX-161)
            { title: 'Category', render: (c) => c.categoryName ?? '' },
            { title: 'Status', render: (c) => st(c.status) },
            {
              heading: 'Actions',
              render: (c) =>
                rowActions({
                  view: () => (location.hash = `#/customers/${c.id}`),
                  edit: mayChange && ['ACTIVE', 'INACTIVE'].includes(c.status) ? () => editCustomerDialog(c.id, cats.items) : null,
                  remove:
                    mayChange && c.status === 'ACTIVE'
                      ? async () => {
                          await api('POST', `/customers/${c.id}/status`, { body: { status: 'INACTIVE' } });
                          toast(`${c.name} archived`);
                        }
                      : null,
                  removeLabel: 'Delete',
                  what: `${c.name} will be archived: not offered at the counter or in pickers, but every invoice, ledger entry and record is kept. You can activate them again from their page.`,
                  after: load,
                }),
            },
          ],
          r.items,
          'No customers match.',
          { name: 'customers', pager: true, search: true, searchPlaceholder: 'Search in this page of customers…' },
        ),
      ),
    );
  }
  async function create(categories, vs) {
    const canLand = can('customer.farm');
    const crops = canLand && can('customer.crop') ? await api('GET', '/crops').catch(() => ({ items: [] })) : { items: [] };
    const farmerCats = new Set(categories.filter((c) => /farmer|grower|kisan/i.test(c.name)).map((c) => c.id));
    const steps = (n) =>
      h(
        'ol',
        { class: 'wizard-steps', 'aria-label': 'Steps' },
        h('li', { class: n === 1 ? 'on' : '' }, '1. Basic details'),
        h('li', { class: n === 2 ? 'on' : '' }, '2. Land & farm (optional)'),
      );
    let saved = false;
    const register = async (basic, land) => {
      const { promo, villageMode: _vm, addAnother, ...rest } = basic;
      const body = Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== '' && x !== false));
      if (promo) body.consents = [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }];
      let c;
      try {
        c = await api('POST', '/customers', { body });
      } catch (e) {
        // N1: plain words and the owner of the number, not the API's "send sharedMobile=true". The API does not say who it is, so it is looked up.
        if (e.body?.title !== 'DUPLICATE_MOBILE' && e.body?.title !== 'DUPLICATE_WARNING') throw e;
        throw duplicateProblem(e.body.title, await findTaken(e.body.title, body));
      }
      toast(`Customer ${c.code} registered`);
      // Land and farm details are saved with the customer so the profile opens with its acreage; a failure here never undoes the registration
      if (land && land.areaValue !== '' && Number(land.areaValue) > 0) {
        let plot = null;
        try {
          plot = await api('POST', `/customers/${c.id}/plots`, {
            body: Object.fromEntries(
              Object.entries({
                name: land.plotName || 'Main plot',
                areaValue: land.areaValue,
                areaUnit: land.areaUnit || 'ACRE',
                irrigationSource: land.irrigationSource,
                soilType: land.soilType,
              }).filter(([, x]) => x !== '' && x !== undefined),
            ),
          });
        } catch (e) {
          toast(`Customer registered, but the land details were not saved: ${e.message}. Add them from Farms & crops.`, 'err');
        }
        // C1: a crop plan needs its sowing date (the server refuses one without it); a crop that fails is reported as the crop, because the land is already saved
        if (plot?.id && land.cropId)
          try {
            await api('POST', `/customers/${c.id}/crop-plans`, {
              body: {
                season: land.season || 'KHARIF',
                seasonYear: Number(String(land.sowingDate || localToday()).slice(0, 4)),
                cropId: land.cropId,
                plotId: plot.id,
                areaValue: land.areaValue,
                areaUnit: land.areaUnit || 'ACRE',
                sowingDate: land.sowingDate || localToday(),
              },
            });
          } catch (e) {
            toast(`Customer and land saved, but the crop was not saved: ${e.message}. Add it from Farms & crops > Add crop plan.`, 'err');
          }
      }
      saved = true;
      if (addAnother) await load();
      else location.hash = `#/customers/${c.id}`;
    };
    const basicFields = [
      { name: 'name', label: 'Name', required: true, validate: customerNameProblem, attrs: { minlength: '3' } },
      { name: 'mobile', label: 'Mobile (10 digits, starts 6-9)', required: true, attrs: { placeholder: '9XXXXXXXXX' } },
      // next to the number it is about: it is the way past "this mobile already belongs to ..."
      { name: 'sharedMobile', label: 'This phone is shared by family members', type: 'checkbox' },
      { name: 'altMobile', label: 'Alternate mobile' },
      {
        name: 'villageId',
        label: 'Village (from the master)',
        type: 'select',
        options: [{ value: '', label: '- select a village -' }, ...opt(vs, 'id', (v) => `${v.name}, ${v.taluka}, ${v.district}`)],
      },
      { name: 'village', label: 'Village name (not in the master)' },
      {
        name: 'categoryId',
        label: 'Category',
        type: 'select',
        options: [
          { value: '', label: '-' },
          ...opt(
            categories.filter((c) => c.status === 'ACTIVE'),
            'id',
            'name',
          ),
        ],
      },
      { name: 'pin', label: 'PIN code' },
      { name: 'language', label: 'Preferred language', type: 'select', options: LANGS },
      { name: 'gstin', label: 'GSTIN (business customers)' },
      // shown only after the server says a customer with this name is already in the village
      { name: 'confirmDuplicate', label: 'This is a different person with the same name', type: 'checkbox', hidden: true },
      can('customer.consent') ? { name: 'promo', label: 'Agrees to offers and greetings by SMS', type: 'checkbox' } : null,
      { name: 'addAnother', label: 'Add another customer after saving', type: 'checkbox' },
    ].filter(Boolean);
    // one of the two village inputs at a time: a choice between the master list and a custom name
    const villageToggle = ({ rows, form }, mode) => {
      const mk = (value, label, on) =>
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'villageMode', value, checked: on ? true : null }), h('span', {}, label));
      const set = (mode) => {
        rows.villageId.hidden = mode !== 'master';
        rows.village.hidden = mode !== 'custom';
        if (mode === 'master') rows.village.querySelector('input').value = '';
        else {
          const sel = rows.villageId.querySelector('select');
          sel.value = '';
          sel.dispatchEvent(new Event('change'));
        }
      };
      const group = h(
        'fieldset',
        { class: 'field plain-fieldset' },
        h('span', {}, 'Village'),
        h('div', { class: 'inline-choices' }, mk('master', 'Select from master', true), mk('custom', 'Add a custom village', false)),
      );
      group.addEventListener('change', (e) => e.target.name === 'villageMode' && set(e.target.value));
      rows.villageId.before(group);
      for (const r of group.querySelectorAll('input')) r.checked = r.value === mode;
      set(mode);
      void form;
    };
    // what was typed survives going between the two steps; `refused` is a duplicate found when step 2 saved, shown on step 1 where it can be put right
    // a confirmation already ticked stays on screen, so it is never sent without being seen
    const typed = (fields, draft) =>
      fields.map((f) => (f.name in draft ? { ...f, value: draft[f.name], hidden: f.name === 'confirmDuplicate' ? !draft[f.name] : f.hidden } : f));
    // asked on "Next", so a taken number is said while its box is on screen; the server checks again when the customer is saved
    const checkMobileFree = async (v) => {
      if (v.sharedMobile) return;
      const m = await findTaken('DUPLICATE_MOBILE', v);
      if (m && !m.sharedMobile) throw duplicateProblem('DUPLICATE_MOBILE', m);
    };
    let basicDraft = {};
    let landDraft = {};
    let refused = null;
    let basic = null;
    for (;;) {
      basic = await formDialog({
        title: 'New customer',
        submitLabel: canLand ? 'Next: land & farm' : 'Register',
        screen: 'customers.create',
        intro: canLand ? steps(1) : null,
        fields: typed(basicFields, basicDraft),
        onOpen: (d) => villageToggle(d, basicDraft.village && !basicDraft.villageId ? 'custom' : 'master'),
        openError: refused,
        // with land capture the registration happens at step 2; without it step 1 registers
        submit: canLand ? checkMobileFree : (v) => register(v, null),
      });
      if (!basic) return;
      if (!canLand) return saved && basic.addAnother ? create(categories, vs) : undefined;
      basicDraft = basic;
      refused = null;
      let wentBack = false;
      // a duplicate is put right on step 1, so it closes this step; any other failure stays here with what was typed
      const finish = async (land) => {
        if (land) landDraft = land;
        try {
          await register(basic, land);
        } catch (e) {
          if (!e.field) throw e;
          refused = e;
        }
      };
      const farmer = farmerCats.has(basic.categoryId);
      await formDialog({
        title: 'New customer: land & farm',
        submitLabel: 'Register customer',
        intro: h(
          'div',
          {},
          steps(2),
          h(
            'p',
            { class: 'muted' },
            farmer
              ? 'This is a farmer category: please enter the land so the profile opens with its acreage. "Skip for now" registers without it.'
              : 'Optional. Skip it for a customer who does not farm; land can be added later from Farms & crops.',
          ),
        ),
        back: { label: 'Back', onBack: (land) => ((landDraft = land), (wentBack = true)) },
        fields: typed(
          [
            { name: 'areaValue', label: 'Land holding', type: 'number', stepBy: 0.5, required: farmer, attrs: { min: '0', inputmode: 'decimal' } },
            { name: 'areaUnit', label: 'Unit', type: 'select', options: ['ACRE', 'HECTARE', 'GUNTHA'].map((x) => ({ value: x, label: x.toLowerCase() })) },
            { name: 'plotName', label: 'Farm / plot name', value: 'Main plot' },
            { name: 'irrigationSource', label: 'Irrigation', type: 'select', options: [{ value: '', label: '-' }, ...irrigationOpts] },
            crops.items.length
              ? { name: 'cropId', label: 'Primary crop', type: 'select', options: [{ value: '', label: '-' }, ...opt(crops.items, 'id', 'name')] }
              : null,
            crops.items.length ? { name: 'season', label: 'Season', type: 'select', value: 'KHARIF', options: seasonOpts } : null,
            crops.items.length
              ? { name: 'sowingDate', label: 'Sowing date', type: 'date', value: localToday(), hint: 'Used only when a primary crop is chosen' }
              : null,
          ].filter(Boolean),
          landDraft,
        ),
        submit: finish,
        secondary: { label: 'Skip for now', submit: () => finish(null) },
      });
      if (!wentBack && !refused) break;
    }
    // reopened only after a save: closing the second step leaves the person on the list
    if (saved && basic.addAnother) await create(categories, vs);
  }
  ctx.mount(root);
  await load();
  if (startNew && root.isConnected) await create(cats.items, villages.items);
}

async function customerPage(ctx, id) {
  const can = (p) => ctx.perms.includes(p);
  const root = h('div');
  let v;
  let tab = sessionStorage.getItem('agro360.customerTab') ?? 'overview';
  const body = h('div');
  const reload = async () => {
    v = await api('GET', `/customers/${id}/360`);
    draw();
  };
  const UNITS = ['ACRE', 'HECTARE', 'GUNTHA'].map((x) => ({ value: x, label: x.toLowerCase() }));
  const SOILS = ['ALLUVIAL', 'BLACK', 'RED', 'LATERITE', 'SANDY', 'LOAMY', 'CLAY', 'OTHER'].map((x) => ({ value: x, label: x.toLowerCase() }));
  /** Add farm: the dialog opens from the button on Farms & crops, from the profile banner and from "Add plot" when there is no farm yet. Resolves with the new farm or null. */
  async function addFarm() {
    let made = null;
    await formDialog({
      title: 'Add farm',
      fields: [
        { name: 'name', label: 'Farm name', required: true, value: 'Main farm' },
        { name: 'ownership', label: 'Ownership', type: 'select', options: ['OWNED', 'LEASED', 'SHARED'].map((x) => ({ value: x, label: x.toLowerCase() })) },
        { name: 'areaValue', label: 'Area (optional)', type: 'number', stepBy: 0.5 },
        { name: 'areaUnit', label: 'Unit', type: 'select', options: UNITS },
      ],
      submit: async (x) => {
        made = await api('POST', `/customers/${id}/farms`, {
          body: { name: x.name, ownership: x.ownership || 'OWNED', ...(x.areaValue ? { areaValue: x.areaValue, areaUnit: x.areaUnit || 'ACRE' } : {}) },
        });
        toast('Farm added');
      },
    });
    return made;
  }
  /** Add plot. A plot belongs to a farm: with no farm yet the person is asked to create one first (then the plot form opens on it). */
  async function addPlot() {
    let farmList = (await api('GET', `/customers/${id}/farms`)).items.filter((f) => f.status === 'ACTIVE');
    let preset = '';
    if (!farmList.length) {
      if (!(await confirmDialog('Add a farm first', 'A plot sits inside a farm and this customer has none yet. Add the farm now, then the plot?', 'Add farm')))
        return null;
      const farm = await addFarm();
      if (!farm) return null;
      farmList = [farm];
      preset = farm.id;
    }
    let made = null;
    await formDialog({
      title: 'Add plot',
      fields: [
        { name: 'farmId', label: 'Farm', type: 'select', required: true, value: preset || farmList[0].id, options: opt(farmList, 'id', 'name') },
        { name: 'name', label: 'Plot name', required: true },
        { name: 'areaValue', label: 'Area', type: 'number', stepBy: 0.5, required: true, attrs: { min: '0' } },
        { name: 'areaUnit', label: 'Unit', type: 'select', options: UNITS },
        { name: 'soilType', label: 'Soil', type: 'select', options: [{ value: '', label: '-' }, ...SOILS] },
        { name: 'irrigationSource', label: 'Irrigation', type: 'select', options: [{ value: '', label: '-' }, ...irrigationOpts] },
        { name: 'surveyNo', label: 'Survey / gat number (kept masked)' },
        {
          name: 'ownership',
          label: 'Ownership',
          type: 'select',
          options: [
            { value: 'OWNED', label: 'owned' },
            { value: 'LEASED', label: 'leased' },
          ],
        },
      ],
      submit: async (x) => {
        made = await api('POST', `/customers/${id}/plots`, {
          body: Object.fromEntries(Object.entries({ ...x, areaUnit: x.areaUnit || 'ACRE' }).filter(([, y]) => y !== '')),
        });
        toast('Plot added');
      },
    });
    return made;
  }
  /** Quick entry for the total landholding straight from the Land card: creates the first plot, or changes the area of the only plot. Several plots are edited in the table. */
  async function quickLand() {
    const plots = (await api('GET', `/customers/${id}/farms`)).items.flatMap((f) => f.plots.filter((x) => x.status === 'ACTIVE'));
    if (plots.length > 1) {
      toast('This customer has several plots: change them one by one under Farms & crops.');
      tab = 'farms';
      sessionStorage.setItem('agro360.customerTab', 'farms');
      draw();
      return;
    }
    const one = plots[0];
    const r = await formDialog({
      title: 'Total landholding',
      intro: one ? `Changes the area of plot "${one.name}".` : 'Records the land as a plot named "Main plot"; you can split it into plots and farms later.',
      fields: [
        { name: 'areaValue', label: 'Land holding', type: 'number', stepBy: 0.5, required: true, value: one ? Number(one.areaValue) : '', attrs: { min: '0' } },
        { name: 'areaUnit', label: 'Unit', type: 'select', value: one?.areaUnit ?? 'ACRE', options: UNITS },
      ],
      submit: async (x) => {
        if (one) await api('PATCH', `/customers/${id}/plots/${one.id}`, { body: { areaValue: x.areaValue, areaUnit: x.areaUnit }, version: one.version });
        else await api('POST', `/customers/${id}/plots`, { body: { name: 'Main plot', areaValue: x.areaValue, areaUnit: x.areaUnit || 'ACRE' } });
        toast('Land updated');
      },
    });
    if (r) await reload();
  }
  const TABS = [
    ['overview', 'Overview', true],
    ['farms', 'Farms & crops', true],
    ['purchases', 'Purchases', true],
    ['credit', 'Credit', can('customer.ledger.view')],
    ['activity', 'Activity', true],
    ['complaints', 'Complaints', true],
    ['documents', 'KYC documents', can('customer.kyc.view')],
    ['consent', 'Consent & preferences', true],
    ['family', 'Household & groups', true],
    ['inputs', 'Inputs applied', true],
    ['loyalty', 'Loyalty', true],
  ].filter((t) => t[2]);
  const show = async () => {
    body.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      body.replaceChildren(await VIEWS[tab]());
    } catch (e) {
      body.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
  };
  function draw() {
    const p = v.profile;
    root.replaceChildren(
      page(
        `${p.name}`,
        `${p.code}${p.village ? ` - ${p.village}` : ''}${p.mobile ? ` - ${p.mobile}` : ''}`,
        h('p', {}, h('a', { href: '#/customers' }, '< All customers'), ' ', st(p.status), p.categoryName ? ` ${p.categoryName}` : ''),
        h(
          'div',
          { class: 'tabs', role: 'tablist' },
          TABS.map(([k, label]) =>
            h(
              'button',
              {
                class: `tab${k === tab ? ' on' : ''}`,
                role: 'tab',
                'aria-selected': k === tab ? 'true' : 'false',
                onClick: () => {
                  tab = k;
                  sessionStorage.setItem('agro360.customerTab', k);
                  draw();
                },
              },
              label,
            ),
          ),
        ),
        body,
      ),
    );
    show();
  }
  /** A card whose body folds away: the long secondary tables of a tab stay one line each until opened. */
  const accordion = (title, open, ...body) =>
    h('details', { class: 'card accordion', open: open ? true : null }, h('summary', {}, h('h2', { class: 'accordion-title' }, title)), ...body);
  const tile = (label, value, hint) => h('div', { class: 'home-stat' }, h('span', {}, label), h('strong', {}, value), hint ? h('small', {}, hint) : null);

  // ---- overview -------------------------------------------------------------------------------------------------------------------------------------------------
  async function overview() {
    const p = v.profile;
    const actions = h('div', { class: 'actions' });
    if (can('customer.update') && ['ACTIVE', 'INACTIVE'].includes(p.status)) {
      actions.append(
        action('Edit', async () => {
          await formDialog({
            title: `Edit ${p.name}`,
            fields: [
              { name: 'name', label: 'Name', value: p.name, required: true, validate: customerNameProblem, attrs: { minlength: '3' } },
              { name: 'mobile', label: 'Mobile', value: p.mobile ?? '' },
              { name: 'altMobile', label: 'Alternate mobile', value: p.altMobile ?? '' },
              { name: 'village', label: 'Village', value: p.village ?? '' },
              { name: 'gstin', label: 'GSTIN', value: p.gstin ?? '' },
              {
                name: 'language',
                label: 'Language',
                type: 'select',
                value: p.language,
                options: [
                  { value: 'en', label: 'English' },
                  { value: 'hi', label: 'Hindi' },
                  { value: 'mr', label: 'Marathi' },
                ],
              },
            ],
            submit: async (x) => {
              const b = Object.fromEntries(
                Object.entries(x)
                  .filter(([k, y]) => y !== '' || ['altMobile', 'gstin', 'mobile', 'village'].includes(k))
                  .map(([k, y]) => [k, y === '' ? null : y]),
              );
              await api('PATCH', `/customers/${id}`, { body: b, version: p.version });
              toast('Customer updated');
            },
          }).then((r) => r && reload());
        }),
        action(
          p.status === 'ACTIVE' ? 'Deactivate' : 'Activate',
          async () => {
            const off = p.status === 'ACTIVE';
            if (
              off &&
              !(await confirmDialog(
                'Deactivate customer',
                `${p.name} will no longer be offered at the counter or in pickers. You can activate them again later.`,
                'Deactivate',
              ))
            )
              return;
            await api('POST', `/customers/${id}/status`, { body: { status: off ? 'INACTIVE' : 'ACTIVE' } });
            toast(off ? 'Customer deactivated' : 'Customer activated');
          },
          { after: reload },
        ),
      );
    }
    if (can('customer.merge') && p.status === 'ACTIVE')
      actions.append(
        action('Merge a duplicate into this record', async () => {
          const list = (await api('GET', `/customers${qs({ limit: 200 })}`)).items.filter((c) => c.id !== id && c.status === 'ACTIVE');
          await formDialog({
            title: `Merge into ${p.code}`,
            intro: 'The record you pick stops being a customer; its farms, complaints, tasks and balance move here. You can undo within 7 days.',
            submitLabel: 'Merge',
            fields: [
              {
                name: 'mergedId',
                label: 'Duplicate record',
                type: 'select',
                required: true,
                options: opt(list, 'id', (c) => `${c.code} ${c.name} ${c.mobile ?? ''}`),
              },
              { name: 'reason', label: 'Reason', required: true },
            ],
            submit: async (x) => {
              await api('POST', '/customers/merge', { body: { survivorId: id, mergedId: x.mergedId, reason: x.reason } });
              toast('Merged');
            },
          }).then((r) => r && reload());
        }),
      );
    // erasing cannot be undone, so it sits apart at the foot of the page and not among the everyday buttons
    const privacy =
      can('customer.privacy') && ['ACTIVE', 'INACTIVE'].includes(p.status)
        ? h(
            'div',
            { class: 'danger-zone' },
            h(
              'div',
              {},
              h('strong', {}, 'Privacy request'),
              h('p', { class: 'muted small' }, 'Erases the personal details of this customer for good. Bills and money stay on record.'),
            ),
            action(
              'Anonymise (erasure request)',
              async () => {
                await formDialog({
                  title: `Anonymise ${p.name}`,
                  intro: `Name, mobile, address, documents and visit notes are erased and this cannot be undone. Invoices and the money stay. Type ANONYMIZE ${p.code} to confirm.`,
                  submitLabel: 'Anonymise',
                  fields: [
                    { name: 'reason', label: 'Reason / request reference', required: true },
                    { name: 'confirm', label: `Type ANONYMIZE ${p.code}`, required: true },
                  ],
                  submit: async (x) => {
                    await api('POST', `/customers/${id}/anonymize`, { body: x });
                    toast('Customer anonymised');
                  },
                }).then((r) => r && reload());
              },
              { cls: 'btn small danger' },
            ),
          )
        : null;
    const c = v.credit;
    return h(
      'div',
      {},
      actions,
      v.land.plots === 0 && can('customer.farm') && p.status === 'ACTIVE'
        ? h(
            'div',
            { class: 'notice-bar', role: 'note' },
            h('span', {}, 'Land details not added. Click here to add farm acreage.'),
            h('button', { type: 'button', class: 'btn primary small', onClick: () => quickLand().catch((e) => toast(e.message, 'err')) }, 'Add land details'),
          )
        : null,
      h(
        'div',
        { class: 'home-stats' },
        can('customer.farm')
          ? h(
              'button',
              {
                type: 'button',
                class: 'home-stat linklike',
                title: 'Click to change the total landholding',
                onClick: () => quickLand().catch((e) => toast(e.message, 'err')),
              },
              h('span', {}, 'Land'),
              h('strong', {}, `${n(v.land.totalAcres)} acres`),
              h('small', {}, `${v.land.farms} farm(s), ${v.land.plots} plot(s) \u00b7 edit`),
            )
          : tile('Land', `${n(v.land.totalAcres)} acres`, `${v.land.farms} farm(s), ${v.land.plots} plot(s)`),
        tile(
          'This season',
          rupees(v.purchases.thisSeason.amount),
          `${v.purchases.thisSeason.invoices} bill(s), ${v.purchases.thisSeason.season.toLowerCase()} ${v.purchases.thisSeason.year}`,
        ),
        tile(
          'Last season',
          rupees(v.purchases.lastSeason.amount),
          `${v.purchases.lastSeason.invoices} bill(s), ${v.purchases.lastSeason.season.toLowerCase()} ${v.purchases.lastSeason.year}`,
        ),
        c ? tile('Outstanding', rupees(c.outstanding), `limit ${rupees(c.creditLimit)}, available ${rupees(c.available)}`) : null,
        tile('Open complaints', String(v.complaints.open), `${v.complaints.total} in all`),
        tile('Follow-ups due', String(v.followUps.length), v.followUps[0] ? `next ${v.followUps[0].dueOn}` : 'none open'),
        v.loyalty?.tier
          ? tile('Loyalty', v.loyalty.tier.name, `${v.loyalty.points} points`)
          : tile('Loyalty', v.loyalty?.eligible === false ? 'not eligible' : 'no tier yet', `${v.loyalty?.points ?? 0} points`),
      ),
      section(
        'Details',
        h(
          'dl',
          { class: 'facts' },
          ...[
            ['Mobile', p.mobile],
            ['Alternate mobile', p.altMobile],
            ['Village', [p.village, p.taluka, p.district].filter(Boolean).join(', ')],
            ['PIN', p.pin],
            ['GSTIN', p.gstin],
            ['Language', { en: 'English', hi: 'Hindi', mr: 'Marathi' }[p.language] ?? p.language],
            ['Household', v.household ? `${v.household.name} (${v.household.members.length} members)` : null],
          ].flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val || '-')]),
        ),
      ),
      v.currentCrops.length
        ? section(
            'Crops now',
            table(
              [
                { title: 'Crop', render: (x) => x.cropName },
                { title: 'Stage', render: (x) => x.stage },
                { title: 'Area (acres)', render: (x) => n(x.areaAcres) },
                { title: 'Harvest', render: (x) => `${x.expectedHarvestDate} (${x.daysToHarvest} days)` },
              ],
              v.currentCrops,
            ),
          )
        : null,
      v.aging
        ? section(
            'Dues by age',
            table(
              Object.keys(v.aging.buckets).map((b) => ({ title: b === 'NOT_DUE' ? 'Not due' : `${b} days`, render: (x) => rupees(x.buckets[b]) })),
              [v.aging],
            ),
          )
        : null,
      v.followUps.length
        ? section(
            'Open follow-ups',
            table(
              [
                { title: 'Due', render: (x) => x.dueOn },
                { title: 'Task', render: (x) => x.title },
              ],
              v.followUps,
            ),
          )
        : null,
      privacy,
    );
  }

  // ---- farms and crops ------------------------------------------------------------------------------------------------------------------------------------------
  async function farms() {
    const [fr, plans, crops, pps] = await Promise.all([
      api('GET', `/customers/${id}/farms`),
      api('GET', `/customers/${id}/crop-plans`),
      api('GET', '/crops'),
      api('GET', `/customers/${id}/purchase-plans`),
    ]);
    const plots = fr.items.flatMap((f) => f.plots.map((p) => ({ ...p, farmName: f.name })));
    return h(
      'div',
      {},
      section(
        `Land: ${n(v.land.totalAcres)} acres`,
        // the land total is the sum of the plots; a farm on its own (even with an area typed in) adds nothing until it has a plot, so say so instead of leaving 0 unexplained
        v.land.farms > 0 && v.land.plots === 0
          ? h('p', { class: 'hint' }, 'Land is counted from plots. Add a plot to each farm, or use Edit total land, to see the acreage here.')
          : null,
        can('customer.farm')
          ? h(
              'div',
              { class: 'actions' },
              action('Add farm', () => addFarm().then((r) => r && reload())),
              action('Add plot', () => addPlot().then((r) => r && reload())),
              action('Edit total land', quickLand),
            )
          : null,
        table(
          [
            { title: 'Plot', render: (p) => h('div', {}, h('strong', {}, p.name), h('div', { class: 'muted small' }, p.farmName)) },
            {
              title: 'Area',
              render: (p) => (p.areaUnit === 'ACRE' ? `${n(p.areaAcres)} acres` : `${n(p.areaValue)} ${p.areaUnit.toLowerCase()} = ${n(p.areaAcres)} acres`),
            },
            { title: 'Soil / water', render: (p) => [p.soilType, p.irrigationSource].filter(Boolean).join(' / ').toLowerCase() || '-' },
            { title: 'Survey no.', render: (p) => p.surveyNoMasked ?? '-' },
            { title: 'Ownership', render: (p) => p.ownership.toLowerCase() },
          ],
          plots,
          'No plots recorded yet.',
          { tools: false },
        ),
      ),
      section(
        'Crop plans and cycles',
        can('customer.crop')
          ? h(
              'div',
              { class: 'actions' },
              action('Add crop plan', () =>
                formDialog({
                  title: 'Add crop plan',
                  intro: 'The harvest date is worked out from the crop master unless you give it.',
                  fields: [
                    {
                      name: 'cropId',
                      label: 'Crop',
                      type: 'select',
                      required: true,
                      options: opt(
                        crops.items.filter((c) => c.status === 'ACTIVE'),
                        'id',
                        (c) => `${c.name}${c.reviewed ? '' : ' (unreviewed)'}`,
                      ),
                    },
                    { name: 'season', label: 'Season', type: 'select', options: seasonOpts },
                    { name: 'seasonYear', label: 'Year', type: 'number', value: String(new Date().getFullYear()), required: true },
                    {
                      name: 'plotId',
                      label: 'Plot',
                      type: 'select',
                      options: [{ value: '', label: '-' }, ...opt(plots, 'id', (p) => `${p.name} (${p.areaAcres} ac)`)],
                    },
                    { name: 'areaValue', label: 'Area', required: true },
                    {
                      name: 'areaUnit',
                      label: 'Unit',
                      type: 'select',
                      options: ['ACRE', 'HECTARE', 'GUNTHA'].map((x) => ({ value: x, label: x.toLowerCase() })),
                    },
                    { name: 'sowingDate', label: 'Sowing date', type: 'date', required: true, value: today() },
                    { name: 'intercrop', label: 'Intercrop (grown together with another crop on this plot)', type: 'checkbox' },
                  ],
                  submit: async (x) => {
                    const b = Object.fromEntries(
                      Object.entries({ ...x, seasonYear: Number(x.seasonYear), areaUnit: x.areaUnit || 'ACRE' }).filter(([, y]) => y !== ''),
                    );
                    await api('POST', `/customers/${id}/crop-plans`, { body: b });
                  },
                }).then((r) => r && reload()),
              ),
              action('Add a crop to the master', () =>
                formDialog({
                  title: 'Add crop locally',
                  intro: 'It stays marked "unreviewed" until the owner reviews it.',
                  fields: [
                    { name: 'name', label: 'Crop name', required: true },
                    { name: 'durationDays', label: 'Days from sowing to harvest', type: 'number', required: true },
                    { name: 'seasons', label: 'Seasons', type: 'select', multiple: true, options: seasonOpts },
                  ],
                  submit: async (x) =>
                    api('POST', '/crops', { body: { name: x.name, durationDays: Number(x.durationDays), seasons: x.seasons } }).then(() => toast('Crop added')),
                }).then((r) => r && show()),
              ),
            )
          : null,
        table(
          [
            { title: 'Crop', render: (x) => `${x.cropName}${x.varietyName ? ` (${x.varietyName})` : ''}` },
            { title: 'Season', render: (x) => `${x.season.toLowerCase()} ${x.seasonYear}` },
            { title: 'Plot', render: (x) => x.plotName ?? '-' },
            { title: 'Area', render: (x) => `${n(x.areaAcres)} ac` },
            { title: 'Sown / harvest', render: (x) => `${x.sowingDate} to ${x.actualHarvestDate ?? x.expectedHarvestDate}` },
            { title: 'Status', render: (x) => h('span', {}, st(x.status), x.stage && !['Harvested', 'Not sown yet'].includes(x.stage) ? ` ${x.stage}` : '') },
            {
              title: '',
              render: (x) =>
                can('customer.crop')
                  ? h(
                      'span',
                      { class: 'row-actions' },
                      ...{ PLANNED: ['SOWN'], SOWN: ['GROWING', 'HARVESTED'], GROWING: ['HARVESTED'], HARVESTED: [], ABANDONED: [] }[x.status].map((to) =>
                        action(to === 'SOWN' ? 'Mark sown' : to === 'GROWING' ? 'Growing' : 'Harvested', async () => {
                          const fields =
                            to === 'HARVESTED'
                              ? [
                                  { name: 'date', label: 'Harvest date', type: 'date', value: today(), required: true },
                                  { name: 'yieldQty', label: 'Yield (optional)' },
                                  { name: 'yieldUnit', label: 'Unit' },
                                ]
                              : [{ name: 'date', label: 'Date', type: 'date', value: today() }];
                          await formDialog({
                            title: `${x.cropName}: ${to.toLowerCase()}`,
                            fields,
                            submit: async (y) =>
                              api('POST', `/customers/${id}/crop-plans/${x.id}/transition`, {
                                body: { status: to, ...Object.fromEntries(Object.entries(y).filter(([, z]) => z !== '')) },
                              }),
                          }).then((r) => r && reload());
                        }),
                      ),
                      ['PLANNED', 'SOWN', 'GROWING'].includes(x.status)
                        ? action(
                            'Abandon',
                            () =>
                              formDialog({
                                title: `Abandon ${x.cropName}`,
                                fields: [{ name: 'note', label: 'Reason', required: true }],
                                submit: async (y) =>
                                  api('POST', `/customers/${id}/crop-plans/${x.id}/transition`, { body: { status: 'ABANDONED', note: y.note } }),
                              }).then((r) => r && reload()),
                            { cls: 'btn small danger' },
                          )
                        : null,
                    )
                  : '',
            },
          ],
          plans.items,
          'No crops recorded yet.',
          { tools: false },
        ),
      ),
      section(
        'Seasonal purchase plans',
        can('crm.plan.manage')
          ? action('New plan', () =>
              formDialog({
                title: 'Seasonal purchase plan',
                intro: "A plan is non-binding: it feeds reminders and the shop's demand estimate.",
                fields: [
                  { name: 'season', label: 'Season', type: 'select', options: seasonOpts },
                  {
                    name: 'seasonYear',
                    label: 'Year',
                    type: 'number',
                    value: String(new Date().getFullYear()),
                    required: true,
                    step: '1',
                    attrs: { min: '2000', max: '2100' },
                  },
                  { name: 'description', label: 'Item', required: true },
                  { name: 'qty', label: 'Quantity', type: 'number', required: true, stepBy: 1, attrs: { min: '0' } },
                  { name: 'neededBy', label: 'Needed by', type: 'date', hint: 'Any future date: a Kharif or Rabi plan can be made months ahead.' },
                ],
                submit: async (x) =>
                  api('POST', `/customers/${id}/purchase-plans`, {
                    body: {
                      season: x.season || 'KHARIF',
                      seasonYear: Number(x.seasonYear),
                      lines: [{ description: x.description, qty: x.qty, ...(x.neededBy ? { neededBy: x.neededBy } : {}) }],
                    },
                  }),
              }).then((r) => r && show()),
            )
          : null,
        table(
          [
            { title: 'Season', render: (x) => `${x.season.toLowerCase()} ${x.seasonYear}` },
            { title: 'Items', render: (x) => x.lines.map((l) => `${l.description} x ${l.qty}${l.neededBy ? ` by ${l.neededBy}` : ''}`).join('; ') },
            { title: 'Status', render: (x) => st(x.status) },
            {
              heading: 'Actions',
              render: (x) => {
                const manage = can('crm.plan.manage');
                return h(
                  'span',
                  { class: 'row-actions' },
                  rowActions({
                    view: () =>
                      formDialog({
                        title: `Purchase plan: ${x.season.toLowerCase()} ${x.seasonYear}`,
                        intro: h(
                          'div',
                          {},
                          h('p', {}, st(x.status), x.notes ? ` ${x.notes}` : ''),
                          table(
                            [
                              { title: 'Item', render: (l) => l.description },
                              { title: 'Quantity', render: (l) => l.qty },
                              { title: 'Needed by', render: (l) => l.neededBy ?? '-' },
                              { title: 'Confirmed', render: (l) => (l.confirmed ? 'yes' : 'no') },
                            ],
                            x.lines,
                            'No items.',
                            { tools: false },
                          ),
                        ),
                        submitLabel: 'Close',
                      }),
                    edit:
                      manage && x.status === 'DRAFT'
                        ? () =>
                            formDialog({
                              title: 'Edit purchase plan',
                              intro: 'Only a draft can be edited. One item per line: item | quantity | needed by (optional, like 2026-11-30).',
                              fields: [
                                { name: 'season', label: 'Season', type: 'select', value: x.season, options: seasonOpts },
                                {
                                  name: 'seasonYear',
                                  label: 'Year',
                                  type: 'number',
                                  value: String(x.seasonYear),
                                  required: true,
                                  step: '1',
                                  attrs: { min: '2000', max: '2100' },
                                },
                                { name: 'lines', label: 'Items', type: 'textarea', value: planLinesText(x.lines), required: true },
                              ],
                              submit: (v) =>
                                api('PATCH', `/customers/${id}/purchase-plans/${x.id}`, {
                                  body: { season: v.season, seasonYear: Number(v.seasonYear), lines: parsePlanLines(v.lines) },
                                  version: x.version,
                                }).then(() => toast('Plan updated')),
                            })
                        : null,
                    remove:
                      manage && x.status === 'DRAFT'
                        ? () => api('DELETE', `/customers/${id}/purchase-plans/${x.id}`).then(() => toast('Draft plan deleted'))
                        : manage && x.status === 'CONFIRMED'
                          ? () => api('POST', `/customers/${id}/purchase-plans/${x.id}/status`, { body: { status: 'CLOSED' } }).then(() => toast('Plan closed'))
                          : null,
                    removeLabel: x.status === 'DRAFT' ? 'Delete' : 'Close',
                    what:
                      x.status === 'DRAFT'
                        ? 'This draft plan and its items will be removed.'
                        : 'The plan is closed and stays on record; it can no longer be changed.',
                    after: show,
                  }),
                  manage && x.status === 'DRAFT'
                    ? action(
                        'Confirm with farmer',
                        () => api('POST', `/customers/${id}/purchase-plans/${x.id}/status`, { body: { status: 'CONFIRMED' } }).then(() => toast('Confirmed')),
                        { after: show },
                      )
                    : null,
                );
              },
            },
          ],
          pps.items,
          'No purchase plans yet.',
          { tools: false, search: true, pager: true, searchPlaceholder: 'Search season, item or status…', name: 'purchase-plans' },
        ),
      ),
    );
  }

  // ---- purchases ----------------------------------------------------------------------------------------------------------------------------------------------------
  async function purchases() {
    const f = { season: '', year: String(new Date().getFullYear()), from: '', to: '' };
    const host = h('div');
    const paint = async () => {
      // a custom date range wins over the season; either end may be left open
      const window =
        f.from || f.to ? { ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) } : f.season ? { season: f.season, year: f.year } : {};
      const r = await api('GET', `/customers/${id}/purchases${qs({ limit: 500, ...window })}`);
      host.replaceChildren(
        table(
          [
            { title: 'Bill', render: (x) => x.number },
            { title: 'Date', render: (x) => x.d },
            { title: 'Product', render: (x) => `${x.sku_code} ${x.sku_name}` },
            { title: 'Batch', render: (x) => x.batch_no ?? '-' },
            { title: 'Qty', render: (x) => `${Number(x.qty)}${Number(x.returned) ? ` (${Number(x.returned)} returned)` : ''}` },
            { title: 'Amount', render: (x) => money(x.line_total) },
            { title: 'Status', render: (x) => st(x.status) },
            {
              heading: 'Actions',
              render: (x) =>
                rowActions({
                  view: can('sales.view')
                    ? async () => {
                        const inv = await api('GET', `/sales/invoices/${x.invoice_id}`);
                        await formDialog({
                          title: `Bill ${inv.number}`,
                          intro: h(
                            'div',
                            {},
                            h('p', {}, st(inv.status), ` ${fmtDate(inv.invoiceDate ?? x.d)} \u00b7 total ${money(inv.total ?? inv.grandTotal ?? 0)}`),
                            table(
                              [
                                { title: 'Product', render: (l) => `${l.skuCode ?? ''} ${l.skuName ?? ''}`.trim() },
                                { title: 'Qty', render: (l) => String(Number(l.qty)) },
                                { title: 'Returned', render: (l) => String(Number(l.returned ?? 0)) },
                                { title: 'Amount', render: (l) => money(l.lineTotal ?? l.total ?? 0) },
                              ],
                              inv.lines ?? [],
                              'No lines.',
                              { tools: false },
                            ),
                          ),
                          submitLabel: 'Close',
                        });
                      }
                    : null,
                  // a finalized bill is a legal document and is never rewritten: "Edit" corrects it with a return (credit note)
                  edit:
                    can('sales.return') && x.status === 'FINALIZED'
                      ? async () => {
                          const inv = await api('GET', `/sales/invoices/${x.invoice_id}`);
                          const done = await formDialog({
                            title: `Correct ${inv.number}`,
                            intro:
                              'A finalized bill cannot be changed. A wrong quantity or price is corrected with a return: a credit note is issued and the amount goes to this customer\u2019s account.',
                            fields: [
                              {
                                name: 'line',
                                label: 'Line',
                                type: 'select',
                                required: true,
                                options: opt(inv.lines, 'id', (l) => `${l.skuCode} x ${Number(l.qty)} (returned ${Number(l.returned)})`),
                              },
                              { name: 'qty', label: 'Quantity returned (base unit)', type: 'number', required: true, attrs: { min: '0' } },
                              { name: 'reason', label: 'Reason', required: true },
                            ],
                            submit: (v) =>
                              api('POST', '/sales/returns', {
                                body: {
                                  invoiceId: inv.id,
                                  returnDate: today(),
                                  reason: v.reason,
                                  refundMode: 'CREDIT_TO_ACCOUNT',
                                  lines: [{ invoiceLineId: v.line, qty: v.qty, toDamaged: false }],
                                },
                              }),
                          });
                          if (done) toast('Credit note issued.');
                        }
                      : null,
                  remove:
                    can('sales.invoice.cancel') && x.status === 'FINALIZED'
                      ? async () => {
                          const done = await formDialog({
                            title: `Cancel ${x.number}`,
                            intro: 'The number is kept with status CANCELLED; stock and accounts are reversed. The record is never erased.',
                            fields: [{ name: 'reason', label: 'Reason', required: true }],
                            submitLabel: 'Cancel invoice',
                            submit: (v) => api('POST', `/sales/invoices/${x.invoice_id}/cancel`, { body: v }),
                          });
                          if (done) toast('Invoice cancelled.');
                        }
                      : null,
                  removeLabel: 'Delete',
                  what: `Bill ${x.number} will be cancelled (voided), not erased.`,
                  after: paint,
                }),
            },
          ],
          r.items,
          'No purchases in this period.',
          { name: 'customer-purchases', search: true, pager: true, searchPlaceholder: 'Search purchases (item or bill number)\u2026' },
        ),
      );
      reorder.disabled = !r.items.length;
      reorder.onclick = () => {
        // Reorder from history: the bill lines go to the counter as a new cart for this customer (quantities net of returns)
        // the signed net over all bills is added up first and floored once at the end, so a fully returned bill cannot hide an earlier purchase or invent a quantity
        const lines = new Map();
        for (const x of r.items.filter((y) => y.status !== 'CANCELLED'))
          lines.set(x.sku_code, { code: x.sku_code, qty: (lines.get(x.sku_code)?.qty ?? 0) + Number(x.qty) - Number(x.returned) });
        for (const l of lines.values()) l.qty = Math.max(l.qty, 0);
        sessionStorage.setItem(
          'agro360.reorder',
          JSON.stringify({ customer: { id, name: v.profile.name, mobile: v.profile.mobile }, lines: [...lines.values()].filter((l) => l.qty > 0) }),
        );
        location.hash = '#/sales';
      };
    };
    const reorder = h('button', { class: 'btn' }, 'Reorder at the counter');
    const sel = h(
      'select',
      { 'aria-label': 'Season', onChange: (e) => ((f.season = e.target.value), paint()) },
      [['', 'All time'], ...SEASONS.slice(0, 3).map((s) => [s, s.charAt(0) + s.slice(1).toLowerCase()])].map(([k, l]) => h('option', { value: k }, l)),
    );
    const yr = h('input', { type: 'number', value: f.year, 'aria-label': 'Year', onChange: (e) => ((f.year = e.target.value), f.season && paint()) });
    const from = h('input', { type: 'date', 'aria-label': 'From date', onChange: (e) => ((f.from = e.target.value), paint()) });
    const to = h('input', { type: 'date', 'aria-label': 'To date', onChange: (e) => ((f.to = e.target.value), paint()) });
    const clear = h('button', { type: 'button', class: 'btn', onClick: () => ((from.value = to.value = f.from = f.to = ''), paint()) }, 'Clear dates');
    await paint();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        sel,
        yr,
        h('span', { class: 'muted' }, 'or dates'),
        from,
        h('span', {}, '\u2013'),
        to,
        clear,
        can('sales.pos.use') ? reorder : null,
      ),
      host,
    );
  }

  // ---- credit (UC-161 limit, UC-166 ledger and statement, UC-170 promises, UC-172 hold, UC-174 guarantors) ------------------------------------------------------------
  async function credit() {
    const [r, led] = await Promise.all([api('GET', `/customers/${id}/credit`), api('GET', `/customers/${id}/ledger`)]);
    const a = r.account;
    const redo = async () => {
      await reload();
      await show();
    };
    const setLimit = () =>
      formDialog({
        title: 'Credit limit',
        intro: 'Zero means cash only. A limit above your own approval limit needs the franchise admin.',
        fields: [
          { name: 'creditLimit', label: 'Credit limit', type: 'number', required: true, value: Number(a.creditLimit) },
          { name: 'seasonLimit', label: 'Limit for one season (optional)', type: 'number', value: a.seasonLimit ? Number(a.seasonLimit) : '' },
          { name: 'reason', label: 'Reason for the change' },
        ],
        submit: (x) =>
          api('PUT', `/customers/${id}/credit-limit`, {
            version: a.version,
            body: { creditLimit: x.creditLimit, seasonLimit: x.seasonLimit || null, ...(x.reason ? { reason: x.reason } : {}) },
          }),
      });
    const hold = () =>
      formDialog({
        title: 'Put on credit hold',
        intro: 'No new credit sales until the hold is released. Cash sales continue.',
        fields: [{ name: 'reason', label: 'Reason', required: true }],
        submit: (x) => api('POST', `/customers/${id}/credit-hold`, { body: { reason: x.reason } }),
      });
    const release = () =>
      formDialog({
        title: 'Release the credit hold',
        intro: 'If the customer still breaks the franchise overdue rule, only a role with the override right can release the hold.',
        fields: [{ name: 'reason', label: 'Reason', required: true }],
        submit: (x) => api('POST', `/customers/${id}/credit-release`, { body: { reason: x.reason } }),
      });
    const promise = () => {
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      return formDialog({
        title: 'Promise to pay',
        intro: 'Any future date can be chosen: promises 3, 6 or 12 months out are normal when payment follows the harvest.',
        fields: [
          { name: 'amount', label: 'Amount promised', required: true, stepBy: 500, ...wholeField('Amount') },
          { name: 'promiseDate', label: 'Promised date', type: 'date', required: true, attrs: { min: tomorrow } },
          { name: 'split', label: 'Split into instalments', type: 'checkbox' },
          {
            name: 'count',
            label: 'Number of instalments',
            type: 'select',
            hidden: true,
            value: '3',
            options: Array.from({ length: 11 }, (_, i) => ({ value: String(i + 2), label: String(i + 2) })),
          },
          {
            name: 'every',
            label: 'Gap between instalments',
            type: 'select',
            hidden: true,
            value: '1',
            options: [
              { value: '1', label: 'every month' },
              { value: '2', label: 'every 2 months' },
              { value: '3', label: 'every 3 months' },
            ],
            hint: 'The promised date is the first instalment.',
          },
          { name: 'remind', label: 'Send a payment reminder to the customer 3 days before the due date', type: 'checkbox', value: true },
          { name: 'note', label: 'Note', type: 'textarea' },
        ],
        onOpen: ({ inputs, rows }) => {
          const quick = h(
            'div',
            { class: 'quick-fill' },
            [25, 50, 100].map((pc) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn small',
                  onClick: () => {
                    inputs.amount.value = shareOf(a.outstanding, pc);
                    inputs.amount.dispatchEvent(new Event('input', { bubbles: true }));
                  },
                },
                pc === 100 ? 'Full outstanding' : `${pc}%`,
              ),
            ),
          );
          rows.amount.append(quick);
          const toggle = () => {
            rows.count.hidden = rows.every.hidden = !inputs.split.checked;
          };
          inputs.split.addEventListener('change', toggle);
          toggle();
        },
        submit: (x) => {
          const body = { amount: x.amount, promiseDate: x.promiseDate, ...(x.note ? { note: x.note } : {}), ...(x.remind ? { remindDaysBefore: 3 } : {}) };
          if (x.split) {
            const list = splitInstallments(x.amount, Number(x.count), x.promiseDate, Number(x.every));
            body.installments = list;
            body.promiseDate = list.at(-1).promiseDate;
          }
          return api('POST', `/customers/${id}/promises`, { body });
        },
      });
    };
    const guarantor = async () => {
      const cs = await api('GET', '/customers?status=ACTIVE&limit=500');
      return formDialog({
        title: 'Add a guarantor',
        fields: [
          {
            name: 'guarantorCustomerId',
            label: 'An existing customer',
            type: 'select',
            options: [
              { value: '', label: '- someone who is not a customer -' },
              ...opt(
                cs.items.filter((c) => c.id !== id),
                'id',
                (c) => `${c.name} - ${c.mobile ?? ''}`,
              ),
            ],
          },
          { name: 'name', label: 'Name (if not a customer)' },
          { name: 'mobile', label: 'Mobile (10 digits, starts 6-9)' },
          { name: 'relationship', label: 'Relationship', required: true },
          { name: 'documentRef', label: 'Document reference' },
          can('customer.kyc')
            ? {
                name: 'documentFile',
                label: 'Attach the document (PDF, JPG or PNG, up to 10 MB)',
                type: 'file',
                accept: 'application/pdf,image/jpeg,image/png',
                maxMb: 10,
              }
            : null,
          { name: 'limitCovered', label: 'Amount covered', required: true, stepBy: 1000, ...wholeField('Amount Covered') },
        ].filter(Boolean),
        submit: async (x) => {
          // the file is stored like any other customer document (encrypted, access-logged, in the audit trail) and its id goes into the guarantor's document reference
          let ref = x.documentRef;
          if (x.documentFile) {
            const doc = await api('POST', `/customers/${id}/documents`, {
              body: { docType: 'OTHER', filename: x.documentFile.name, contentBase64: await fileToBase64(x.documentFile) },
            });
            ref = [ref, `file ${x.documentFile.name} (document ${doc.id})`].filter(Boolean).join(' - ').slice(0, 200);
          }
          return api('POST', `/customers/${id}/guarantors`, {
            body: {
              relationship: x.relationship,
              ...(x.guarantorCustomerId ? { guarantorCustomerId: x.guarantorCustomerId } : {}),
              ...(x.name ? { name: x.name } : {}),
              ...(x.mobile ? { mobile: x.mobile } : {}),
              ...(ref ? { documentRef: ref } : {}),
              ...(x.limitCovered ? { limitCovered: x.limitCovered } : {}),
            },
          });
        },
      });
    };
    const settle = () =>
      formDialog({
        title: 'Settle the account for less',
        intro: 'Record the payment first (Sales, Receipts). This closes everything still open on the customer; another person approves the discount.',
        fields: [{ name: 'reason', label: 'Reason', required: true }],
        submit: (x) => api('POST', '/credit/settlements', { body: { customerId: id, reason: x.reason } }),
      });
    // shown inside the app: a separate tab would inherit the app's style policy and lose the statement's own styles
    const statement = async () => statementViewer(await apiText(`/customers/${id}/statement.html`));
    const share = () =>
      formDialog({
        title: 'Share the statement',
        intro: 'Makes a private link that works for a limited time. It can also go to the customer on WhatsApp if they agreed to service messages.',
        fields: [
          {
            name: 'language',
            label: 'Language',
            type: 'select',
            options: [
              { value: '', label: "Customer's language" },
              { value: 'en', label: 'English' },
              { value: 'hi', label: 'Hindi' },
              { value: 'mr', label: 'Marathi' },
            ],
          },
          { name: 'ttlDays', label: 'Link works for (days)', type: 'number', value: 30 },
          { name: 'send', label: 'Send it on WhatsApp now', type: 'checkbox' },
        ],
        submit: async (x) => {
          const s = await api('POST', `/customers/${id}/statement/share`, {
            body: { ...(x.language ? { language: x.language } : {}), ttlDays: Number(x.ttlDays || 30), send: x.send },
          });
          try {
            await navigator.clipboard.writeText(s.url);
            toast(`Link copied. ${s.message ? `WhatsApp: ${s.message.status.toLowerCase()}${s.message.reason ? ` (${s.message.reason})` : ''}.` : ''}`);
          } catch {
            toast(s.url);
          }
        },
      });
    return h(
      'div',
      {},
      (r.warnings ?? []).map((w) => h('p', { class: 'form-error', role: 'status' }, w)),
      h(
        'div',
        { class: 'kpi-grid' },
        tile('Credit limit', rupees(a.creditLimit), a.seasonLimit ? `season limit ${rupees(a.seasonLimit)}` : ''),
        tile('Outstanding', rupees(a.outstanding), Number(a.outstanding) > 0 ? 'to collect' : 'nothing due'),
        tile('Available', rupees(a.available), Number(a.available) > 0 ? 'can still buy on credit' : 'limit reached'),
        h(
          'div',
          { class: 'home-stat' },
          h('span', {}, 'Credit status'),
          badge(a.hold ? 'ON HOLD' : 'OPEN', a.hold ? 'bad' : 'ok'),
          a.holdReason ? h('small', {}, a.holdReason) : null,
        ),
      ),
      h(
        'div',
        { class: 'toolbar' },
        can('credit.limit.manage') ? action('Set credit limit', async () => void (await setLimit()), { after: redo, cls: 'btn primary' }) : null,
        action('Open statement', statement, { cls: 'btn' }),
        action('Share statement', async () => void (await share()), { cls: 'btn' }),
        can('credit.hold') || can('credit.promise') || can('credit.guarantor') || can('credit.settlement')
          ? popMenu(
              h('summary', { class: 'btn', 'aria-haspopup': 'menu' }, 'More actions \u25be'),
              h(
                'div',
                { class: 'menu-list' },
                can('credit.hold')
                  ? a.hold
                    ? action('Release hold', async () => void (await release()), { after: redo, cls: 'btn' })
                    : action('Put on hold', async () => void (await hold()), { after: redo, cls: 'btn' })
                  : null,
                can('credit.promise') ? action('Promise to pay', async () => void (await promise()), { after: redo, cls: 'btn' }) : null,
                can('credit.guarantor') ? action('Add guarantor', async () => void (await guarantor()), { after: redo, cls: 'btn' }) : null,
                can('credit.settlement') ? action('Settle for less', async () => void (await settle()), { cls: 'btn' }) : null,
              ),
            )
          : null,
      ),
      accordion(
        'Promises to pay',
        true,
        table(
          [
            { title: 'Promised', render: (x) => money(x.promisedAmount) },
            { title: 'By', render: (x) => fmtDate(x.promiseDate) },
            { title: 'Received', render: (x) => money(x.receivedAmount) },
            { title: 'Status', render: (x) => badge(x.status, { KEPT: 'ok', PENDING: 'warn', PARTIAL: 'warn', BROKEN: 'bad' }[x.status] ?? 'off') },
            { title: 'Note', render: (x) => x.note ?? '' },
          ],
          r.promises ?? [],
          // B7: say which button adds one (the automatic hint used to point at "Set credit limit", the nearest button)
          can('credit.promise')
            ? 'No promises yet. Use More actions > Promise to pay to record one.'
            : 'No promises to pay have been recorded for this customer.',
        ),
      ),
      accordion(
        'Guarantors',
        true,
        table(
          [
            { title: 'Name', render: (x) => x.name },
            { title: 'Mobile', render: (x) => x.mobile },
            { title: 'Relationship', render: (x) => x.relationship },
            { title: 'Covers', render: (x) => (x.limitCovered ? money(x.limitCovered) : '') },
            { title: 'Overdue', render: (x) => (x.overdue ? badge(money(x.overdue), 'bad') : '') },
            { title: 'Document', render: (x) => x.documentRef ?? '' },
            {
              title: '',
              render: (x) =>
                can('credit.guarantor') ? action('Remove', async () => void (await api('DELETE', `/customers/${id}/guarantors/${x.id}`)), { after: redo }) : '',
            },
          ],
          r.guarantors ?? [],
          can('credit.guarantor') ? 'No guarantor yet. Use More actions > Add guarantor to add one.' : 'No guarantor has been recorded for this customer.',
        ),
      ),
      accordion(
        'Last payments',
        false,
        table(
          [
            { title: 'Receipt', render: (x) => x.number },
            { title: 'Date', render: (x) => x.receiptDate },
            { title: 'Mode', render: (x) => x.modeCode },
            { title: 'Amount', render: (x) => money(x.amount) },
          ],
          v.lastPayments ?? [],
          'No payments yet.',
        ),
      ),
      accordion(
        'Ledger',
        false,
        h('p', { class: 'muted' }, `Opening ${money(led.opening)} - closing ${money(led.closing)}`),
        table(
          [
            { title: 'Date', render: (x) => x.date },
            { title: 'Entry', render: (x) => x.purpose.replace(/_/g, ' ').toLowerCase() },
            { title: 'Debit', render: (x) => (Number(x.debit) ? money(x.debit) : '') },
            { title: 'Credit', render: (x) => (Number(x.credit) ? money(x.credit) : '') },
            { title: 'Balance', render: (x) => money(x.balance) },
          ],
          led.entries ?? [],
          'Nothing posted yet.',
        ),
      ),
      accordion(
        'Credit hold history',
        false,
        table(
          [
            { title: 'When', render: (x) => fmtDate(x.at) },
            { title: 'What', render: (x) => (x.action === 'HOLD' ? 'Put on hold' : 'Released') },
            {
              title: 'By',
              render: (x) =>
                ({
                  MANUAL: 'a staff member',
                  AUTO: 'the overdue rule',
                  CHEQUE_BOUNCE: 'a bounced cheque',
                  WRITE_OFF: 'a write-off',
                  OVERRIDE: 'approver over the rule',
                })[x.source] ?? x.source,
            },
            { title: 'Reason', render: (x) => x.reason ?? '' },
          ],
          r.holds ?? [],
          'No hold history.',
        ),
      ),
      accordion(
        'Limit history',
        false,
        table(
          [
            { title: 'When', render: (x) => fmtDate(x.changedAt) },
            { title: 'From', render: (x) => money(x.oldLimit) },
            { title: 'To', render: (x) => money(x.newLimit) },
            { title: 'Reason', render: (x) => x.reason ?? '' },
          ],
          r.history ?? [],
          'No changes yet.',
        ),
      ),
    );
  }

  // ---- activity (interactions, service cases, tasks, bookings) ------------------------------------------------------------------------------------------------
  async function activity() {
    const [ia, cases, tasks] = await Promise.all([
      api('GET', `/customers/${id}/interactions`),
      api('GET', `/customers/${id}/service-cases`),
      can('customer.interaction') ? api('GET', `/crm/tasks${qs({ customerId: id, status: 'OPEN' })}`) : { items: [] },
    ]);
    const log = () =>
      formDialog({
        title: 'Log a call or visit',
        fields: [
          {
            name: 'kind',
            label: 'Type',
            type: 'select',
            options: [
              { value: 'CALL', label: 'Call' },
              { value: 'VISIT', label: 'Field visit' },
              { value: 'SHOP_VISIT', label: 'Shop visit' },
            ],
          },
          { name: 'notes', label: 'Notes', type: 'textarea', required: true },
          { name: 'cropIssue', label: 'Crop issue seen' },
          { name: 'advice', label: 'Advice given' },
          { name: 'followUpOn', label: 'Follow up on', type: 'date' },
          { name: 'photo', label: 'Photo (JPEG / PNG, up to 1 MB)', type: 'file', accept: 'image/jpeg,image/png' },
        ],
        submit: async (x) => {
          const body = { kind: x.kind, notes: x.notes, ...Object.fromEntries(['cropIssue', 'advice', 'followUpOn'].filter((k) => x[k]).map((k) => [k, x[k]])) };
          if (x.photo) body.photos = [{ filename: x.photo.name, contentBase64: await fileToBase64(x.photo) }];
          await api('POST', `/customers/${id}/interactions`, { body });
          toast('Logged');
        },
      }).then((r) => r && reload());
    const advise = () =>
      formDialog({
        title: 'Service case / advice',
        intro: 'Advice must say where it comes from.',
        fields: [
          {
            name: 'kind',
            label: 'Type',
            type: 'select',
            options: [
              { value: 'QUERY', label: 'Query' },
              { value: 'VISIT', label: 'Visit' },
              { value: 'ADVICE', label: 'Advice given' },
            ],
          },
          { name: 'queryText', label: "Farmer's question / problem", type: 'textarea', required: true },
          { name: 'adviceText', label: 'Advice' },
          {
            name: 'adviceSource',
            label: 'Source',
            type: 'select',
            options: [
              { value: '', label: '-' },
              { value: 'EXPERT_PROVIDED', label: 'An expert told us' },
              { value: 'APPROVED_SOURCE', label: 'Approved document' },
            ],
          },
          { name: 'adviceReference', label: 'Expert name or document' },
          { name: 'followUpOn', label: 'Follow up on', type: 'date' },
        ],
        submit: async (x) => {
          const r = await api('POST', `/customers/${id}/service-cases`, { body: Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) });
          toast(r.priorAdvice.length ? `Logged. Earlier advice to this farmer: ${r.priorAdvice[0].adviceText}` : 'Logged');
        },
      }).then((r) => r && show());
    // search, type and date-range filters over the timeline and the service cases (client side: both lists are already loaded)
    const fl = { q: '', kind: '', from: '', to: '' };
    const host = h('div');
    const inRange = (iso) => {
      const day = String(iso).slice(0, 10);
      return (!fl.from || day >= fl.from) && (!fl.to || day <= fl.to);
    };
    const hit = (...parts) => !fl.q || parts.filter(Boolean).join(' ').toLowerCase().includes(fl.q.toLowerCase());
    const ask = (title, fields, submit) => formDialog({ title, fields, submit });
    const paintLists = () => {
      const calls = ia.items.filter(
        (x) =>
          (!fl.kind || x.kind === fl.kind) &&
          fl.kind !== 'CASE' &&
          inRange(x.occurredAt) &&
          hit(x.notes, x.cropIssue, x.advice, x.kind.replace('_', ' '), x.correctionReason),
      );
      const caseRows = cases.items.filter(
        (x) => (!fl.kind || fl.kind === 'CASE') && inRange(x.createdAt) && hit(x.caseNo, x.queryText, x.adviceText, x.adviceReference, x.status),
      );
      host.replaceChildren(
        section(
          'Timeline',
          table(
            [
              { title: 'When', render: (x) => fmtDate(x.occurredAt) },
              { title: 'Type', render: (x) => x.kind.replace('_', ' ').toLowerCase() },
              {
                title: 'Notes',
                render: (x) =>
                  x.voided
                    ? h('span', {}, h('s', {}, x.notes ?? '(erased)'), ' ', badge('made in error', 'off'))
                    : h('span', {}, x.notes ?? '(erased)', x.corrected ? [' ', badge('corrected', 'warn')] : ''),
              },
              { title: 'Issue / advice', render: (x) => [x.cropIssue, x.advice].filter(Boolean).join(' / ') || '-' },
              { title: 'Photos', render: (x) => String(x.photos.length) },
              {
                heading: 'Actions',
                render: (x) =>
                  rowActions({
                    view: () =>
                      formDialog({
                        title: `${x.kind.replace('_', ' ').toLowerCase()} on ${fmtDate(x.occurredAt)}`,
                        intro: h(
                          'dl',
                          { class: 'facts' },
                          ...[
                            ['Notes', x.notes ?? '(erased)'],
                            ['Crop issue', x.cropIssue],
                            ['Advice', x.advice],
                            ['Follow up on', x.followUpOn],
                            ['Photos', String(x.photos.length)],
                            ['Status', x.voided ? `Made in error: ${x.correctionReason}` : x.corrected ? `Corrected: ${x.correctionReason}` : 'As logged'],
                          ].flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val || '-')]),
                        ),
                        submitLabel: 'Close',
                      }),
                    edit:
                      can('customer.interaction') && !x.voided && x.notes !== null
                        ? () =>
                            ask(
                              'Correct this entry',
                              [
                                { name: 'notes', label: 'Notes', type: 'textarea', required: true, value: x.notes },
                                { name: 'cropIssue', label: 'Crop issue seen', value: x.cropIssue ?? '' },
                                { name: 'advice', label: 'Advice given', value: x.advice ?? '' },
                                { name: 'reason', label: 'Why is it being corrected?', required: true },
                              ],
                              (v) =>
                                api('PATCH', `/customers/${id}/interactions/${x.id}`, { body: v }).then(() =>
                                  toast('Entry corrected (the original stays on record)'),
                                ),
                            )
                        : null,
                    remove:
                      can('customer.interaction') && !x.voided
                        ? async () => {
                            const done = await ask('Mark as made in error', [{ name: 'reason', label: 'Reason', required: true }], (v) =>
                              api('POST', `/customers/${id}/interactions/${x.id}/void`, { body: v }),
                            );
                            if (done) toast('Entry marked as made in error');
                          }
                        : null,
                    removeLabel: 'Delete',
                    what: 'The entry is struck out and marked as made in error. It stays on record with the reason, because a call or visit log is never erased.',
                    after: reload,
                  }),
              },
            ],
            calls,
            'No calls or visits match.',
            { tools: false, search: false, pager: true, name: 'customer-timeline' },
          ),
        ),
        section(
          'Service cases and advice',
          table(
            [
              { title: 'Case', render: (x) => x.caseNo },
              { title: 'When', render: (x) => fmtDate(x.createdAt) },
              { title: 'Question', render: (x) => (x.voided ? h('s', {}, x.queryText) : x.queryText) },
              {
                title: 'Advice',
                render: (x) => (x.adviceText ? `${x.adviceText} (${x.adviceSource === 'EXPERT_PROVIDED' ? 'expert' : 'document'}: ${x.adviceReference})` : '-'),
              },
              { title: 'Status', render: (x) => (x.voided ? badge('made in error', 'off') : st(x.status)) },
              {
                heading: 'Actions',
                render: (x) =>
                  rowActions({
                    view: () =>
                      formDialog({
                        title: `Case ${x.caseNo}`,
                        intro: h(
                          'dl',
                          { class: 'facts' },
                          ...[
                            ['Question', x.queryText],
                            ['Advice', x.adviceText],
                            ['Source', x.adviceReference],
                            ['Outcome', x.outcome],
                            ['Follow up on', x.followUpOn],
                            ['Status', x.voided ? `Made in error: ${x.voidReason}` : x.status.replace(/_/g, ' ').toLowerCase()],
                          ].flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val || '-')]),
                        ),
                        submitLabel: 'Close',
                      }),
                    edit:
                      can('crm.service.manage') && !x.voided
                        ? () =>
                            ask(
                              `Update case ${x.caseNo}`,
                              [
                                { name: 'adviceText', label: 'Advice', value: x.adviceText ?? '' },
                                {
                                  name: 'adviceSource',
                                  label: 'Source',
                                  type: 'select',
                                  value: x.adviceSource ?? '',
                                  options: [
                                    { value: '', label: '-' },
                                    { value: 'EXPERT_PROVIDED', label: 'An expert told us' },
                                    { value: 'APPROVED_SOURCE', label: 'Approved document' },
                                  ],
                                },
                                { name: 'adviceReference', label: 'Expert name or document', value: x.adviceReference ?? '' },
                                { name: 'outcome', label: 'Outcome', value: x.outcome ?? '' },
                              ],
                              (v) =>
                                api('PATCH', `/customers/${id}/service-cases/${x.id}`, {
                                  body: Object.fromEntries(Object.entries(v).filter(([, y]) => y !== '')),
                                  version: x.version,
                                }).then(() => toast('Case updated')),
                            )
                        : null,
                    remove:
                      can('crm.service.manage') && !x.voided
                        ? async () => {
                            const done = await ask('Delete service case', [{ name: 'reason', label: 'Reason', required: true }], (v) =>
                              api('POST', `/customers/${id}/service-cases/${x.id}/void`, { body: v, version: x.version }),
                            );
                            if (done) toast('Service case deleted');
                          }
                        : null,
                    removeLabel: 'Delete',
                    what: `Case ${x.caseNo} is struck out and marked as made in error. It stays on record with the reason, because advice given to a farmer is never erased.`,
                    after: show,
                  }),
              },
            ],
            caseRows,
            'No service cases match.',
            { tools: false, search: false, pager: true, name: 'customer-cases' },
          ),
        ),
      );
    };
    const filterBar = h(
      'div',
      { class: 'toolbar' },
      h('input', {
        type: 'search',
        placeholder: 'Search notes, advice, case number…',
        'aria-label': 'Search the activity',
        autocomplete: 'off',
        onInput: (e) => ((fl.q = e.target.value.trim()), paintLists()),
      }),
      h(
        'select',
        { 'aria-label': 'Activity type', onChange: (e) => ((fl.kind = e.target.value), paintLists()) },
        [
          ['', 'All activity'],
          ['CALL', 'Calls'],
          ['VISIT', 'Field visits'],
          ['SHOP_VISIT', 'Shop visits'],
          ['CASE', 'Service cases'],
        ].map(([k, l]) => h('option', { value: k }, l)),
      ),
      h('input', { type: 'date', 'aria-label': 'From date', onChange: (e) => ((fl.from = e.target.value), paintLists()) }),
      h('span', {}, '–'),
      h('input', { type: 'date', 'aria-label': 'To date', onChange: (e) => ((fl.to = e.target.value), paintLists()) }),
    );
    paintLists();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'actions' },
        can('customer.interaction') ? action('Log call / visit', log) : null,
        can('crm.service.manage') ? action('Service case / advice', advise) : null,
      ),
      tasks.items.length
        ? section(
            'Follow-up tasks',
            table(
              [
                { title: 'Due', render: (x) => h('span', {}, x.dueOn, x.overdue ? ' ' : '', x.overdue ? badge('overdue', 'bad') : '') },
                { title: 'Task', render: (x) => x.title },
                {
                  title: '',
                  render: (x) => action('Done', () => api('POST', `/crm/tasks/${x.id}/done`, { body: {} }).then(() => toast('Done')), { after: show }),
                },
              ],
              tasks.items,
            ),
          )
        : null,
      filterBar,
      host,
    );
  }

  // ---- complaints ---------------------------------------------------------------------------------------------------------------------------------------------------
  async function complaints() {
    const r = await api('GET', `/complaints${qs({ customerId: id })}`);
    return h(
      'div',
      {},
      can('customer.complaint')
        ? action('Raise a complaint', () =>
            formDialog({
              title: 'New complaint',
              fields: [
                {
                  name: 'category',
                  label: 'Category',
                  type: 'select',
                  options: ['PRODUCT_QUALITY', 'GERMINATION', 'EFFICACY', 'SERVICE', 'DELIVERY', 'PRICING', 'OTHER'].map((x) => ({
                    value: x,
                    label: x.replace('_', ' ').toLowerCase(),
                  })),
                },
                {
                  name: 'severity',
                  label: 'Severity',
                  type: 'select',
                  value: 'MEDIUM',
                  options: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((x) => ({ value: x, label: x.toLowerCase() })),
                },
                { name: 'description', label: 'What happened', type: 'textarea', required: true },
                { name: 'batchNo', label: 'Batch number (must be one they bought)' },
              ],
              submit: async (x) => {
                const c = await api('POST', '/complaints', { body: { customerId: id, ...Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) } });
                toast(`Ticket ${c.ticketNo}`);
              },
            }).then((rr) => rr && reload()),
          )
        : null,
      complaintTable(r.items, can, show),
    );
  }

  // ---- documents (KYC) ---------------------------------------------------------------------------------------------------------------------------------------------
  async function documents() {
    const r = await api('GET', `/customers/${id}/documents`);
    const log = can('customer.privacy') ? await api('GET', `/customers/${id}/documents/access-log`) : null;
    return h(
      'div',
      {},
      can('customer.kyc')
        ? action('Upload KYC document', () =>
            formDialog({
              title: 'Upload KYC document',
              intro: 'The file is stored encrypted; only the last 4 characters of the number are kept. Every view is logged.',
              fields: [
                {
                  name: 'docType',
                  label: 'Type',
                  type: 'select',
                  options: ['AADHAAR', 'PAN', 'VOTER_ID', 'DRIVING_LICENCE', 'PASSPORT', 'LAND_RECORD', 'BANK_PASSBOOK', 'OTHER'].map((x) => ({
                    value: x,
                    label: x.replace('_', ' ').toLowerCase(),
                  })),
                },
                { name: 'number', label: 'Document number' },
                {
                  name: 'expiresOn',
                  label: 'Expires on',
                  type: 'date',
                  attrs: { min: today() },
                },
                { name: 'file', label: 'File (PDF / JPEG / PNG up to 10 MB)', type: 'file', required: true, accept: '.pdf,.jpg,.jpeg,.png', maxMb: 10 },
              ],
              submit: async (x) => {
                if (!x.file) throw new Error('Choose a file');
                if (x.file.size > 10 * 1024 * 1024) throw new Error('This file is larger than 10 MB. Choose a smaller PDF, JPEG or PNG.');
                await api('POST', `/customers/${id}/documents`, {
                  body: {
                    docType: x.docType,
                    ...(x.number ? { number: x.number } : {}),
                    ...(x.expiresOn ? { expiresOn: x.expiresOn } : {}),
                    filename: x.file.name,
                    contentBase64: await fileToBase64(x.file),
                  },
                });
                toast('Uploaded');
              },
            }).then((rr) => rr && show()),
          )
        : null,
      table(
        [
          { title: 'Type', render: (d) => d.docType.replace('_', ' ').toLowerCase() },
          { title: 'Number', render: (d) => d.numberMasked ?? '-' },
          { title: 'File', render: (d) => d.filename },
          { title: 'Expires', render: (d) => (d.expiresOn ? h('span', {}, d.expiresOn, d.expired ? ' ' : '', d.expired ? badge('expired', 'bad') : '') : '-') },
          {
            heading: 'Actions',
            render: (d) => {
              const download = async () => {
                const f = await api('GET', `/customers/${id}/documents/${d.id}/content`);
                downloadBlob(f.filename, new Blob([Uint8Array.from(atob(f.contentBase64), (c) => c.charCodeAt(0))], { type: f.contentType }));
              };
              // Review: open the saved file in a new tab (the tab is opened first, inside the click, so the browser does not block it)
              const review = async () => {
                const w = window.open('', '_blank');
                try {
                  const f = await api('GET', `/customers/${id}/documents/${d.id}/content`);
                  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.contentBase64), (c) => c.charCodeAt(0))], { type: f.contentType }));
                  if (w) w.location.href = url;
                  else window.open(url, '_blank');
                  setTimeout(() => URL.revokeObjectURL(url), 60000);
                } catch (e) {
                  w?.close();
                  throw e;
                }
              };
              return h(
                'span',
                { class: 'row-actions' },
                rowActions({
                  view: () =>
                    formDialog({
                      title: d.filename,
                      intro: h(
                        'div',
                        {},
                        h(
                          'dl',
                          { class: 'facts' },
                          ...[
                            ['Type', d.docType.replace('_', ' ').toLowerCase()],
                            ['Number', d.numberMasked],
                            ['Expires', d.expiresOn],
                            ['Size', d.sizeBytes ? `${Math.max(1, Math.round(d.sizeBytes / 1024))} KB` : null],
                          ].flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val || '-')]),
                          h('dt', {}, 'Document'),
                          h('dd', { class: 'doc-line' }, h('span', { class: 'file-name' }, d.filename), action('Review', review), action('Download', download)),
                        ),
                      ),
                      submitLabel: 'Close',
                    }),
                  edit: can('customer.kyc')
                    ? () =>
                        formDialog({
                          title: 'Edit document details',
                          intro: 'Changes the details written about the document, not the file itself. Any expiry date can be entered.',
                          fields: [
                            {
                              name: 'docType',
                              label: 'Type',
                              type: 'select',
                              value: d.docType,
                              options: ['AADHAAR', 'PAN', 'VOTER_ID', 'DRIVING_LICENCE', 'PASSPORT', 'LAND_RECORD', 'BANK_PASSBOOK', 'OTHER'].map((x) => ({
                                value: x,
                                label: x.replace('_', ' ').toLowerCase(),
                              })),
                            },
                            { name: 'number', label: 'Document number (leave empty to keep the stored one)' },
                            { name: 'expiresOn', label: 'Expires on', type: 'date', value: d.expiresOn ?? '' },
                          ],
                          submit: (x) =>
                            api('PATCH', `/customers/${id}/documents/${d.id}`, {
                              body: { docType: x.docType, ...(x.number ? { number: x.number } : {}), expiresOn: x.expiresOn || null },
                            }).then(() => toast('Document updated')),
                        })
                    : null,
                  remove: can('customer.kyc') ? () => api('POST', `/customers/${id}/documents/${d.id}:remove`).then(() => toast('Removed')) : null,
                  removeLabel: 'Delete',
                  what: 'The stored file is erased. The upload and this removal stay in the access log.',
                  after: show,
                }),
                action('Download', download),
              );
            },
          },
        ],
        r.items,
        'No documents.',
        { tools: false, search: true, pager: true, searchPlaceholder: 'Search documents\u2026', name: 'kyc-documents' },
      ),
      log
        ? section(
            'Who looked at these documents',
            table(
              [
                { title: 'When', render: (x) => fmtDate(x.at) },
                { title: 'Action', render: (x) => badge(x.action, x.action === 'DENIED' ? 'bad' : 'off') },
                { title: 'User', render: (x) => (x.actorId ?? '').slice(0, 8) },
              ],
              log.items,
              'No access yet.',
              { search: true, pager: true, searchPlaceholder: 'Search the access log\u2026', name: 'kyc-access-log' },
            ),
          )
        : null,
    );
  }

  // ---- consent and preferences --------------------------------------------------------------------------------------------------------------------------------
  async function consent() {
    const [c, pref, purposes] = await Promise.all([
      api('GET', `/customers/${id}/consents`),
      api('GET', `/customers/${id}/preferences`),
      api('GET', '/crm/consent/purposes'),
    ]);
    const channels = ['SMS', 'WHATSAPP', 'EMAIL', 'CALL'];
    // only active purposes are rows here; an unwanted one (e.g. made while testing) is retired in Settings > Consent purposes and then disappears for everyone
    const grid = purposes.items
      .filter((p) => p.status === 'ACTIVE')
      .map((p) => ({ p, row: channels.map((ch) => c.current.find((x) => x.purpose === p.code && x.channel === ch)) }));
    return h(
      'div',
      {},
      section(
        'Consent',
        h('p', { class: 'muted' }, 'Offers and greetings are off until the customer agrees. Every change is kept as history.'),
        table(
          [
            { title: 'Purpose', render: (g) => h('div', {}, h('strong', {}, g.p.name), h('div', { class: 'muted small' }, g.p.description ?? '')) },
            ...channels.map((ch, i) => ({
              title: ch.toLowerCase(),
              render: (g) => {
                const cur = g.row[i];
                const box = h('input', {
                  type: 'checkbox',
                  checked: cur?.granted ? true : null,
                  disabled: !can('customer.consent') || null,
                  'aria-label': `${g.p.name} by ${ch}`,
                  onChange: async (e) => {
                    try {
                      await api('PUT', `/customers/${id}/consents`, {
                        body: { consents: [{ purpose: g.p.code, channel: ch, granted: e.target.checked, source: 'STAFF' }] },
                      });
                      toast('Saved');
                    } catch (x) {
                      e.target.checked = !e.target.checked;
                      toast(x.message, 'err');
                    }
                  },
                });
                return box;
              },
            })),
          ],
          grid,
          'No purposes.',
          { tools: false },
        ),
      ),
      section(
        'History',
        table(
          [
            { title: 'When', render: (x) => fmtDate(x.capturedAt) },
            { title: 'Purpose', render: (x) => x.purpose },
            { title: 'Channel', render: (x) => x.channel },
            { title: 'Decision', render: (x) => (x.granted ? 'agreed' : 'withdrawn') },
            { title: 'Source', render: (x) => x.source.toLowerCase().replace(/_/g, ' ') },
            { title: 'Wording v', render: (x) => x.wordingVersion ?? '-' },
          ],
          c.history,
          'Nothing recorded yet.',
          { search: true, pager: true, searchPlaceholder: 'Search the history (purpose, channel, decision)\u2026', name: 'consent-history' },
        ),
      ),
      section(
        'Communication preferences',
        h(
          'dl',
          { class: 'facts' },
          ...[
            ['Preferred channel', pref.preferredChannel],
            ['Quiet hours', pref.quietStart ? `${pref.quietStart} to ${pref.quietEnd}` : null],
            ['Offers per week at most', pref.maxPerWeek],
            ['Language', pref.language],
          ].flatMap(([k, val]) => [h('dt', {}, k), h('dd', { class: val === null || val === undefined || val === '' ? 'muted' : '' }, val ?? 'Not set')]),
        ),
        can('crm.preferences.manage')
          ? action('Change preferences', () =>
              formDialog({
                title: 'Communication preferences',
                fields: [
                  {
                    name: 'preferredChannel',
                    label: 'Preferred channel',
                    type: 'select',
                    value: pref.preferredChannel ?? '',
                    options: [{ value: '', label: 'no preference' }, ...channels.map((x) => ({ value: x, label: x.toLowerCase() }))],
                  },
                  { name: 'quietStart', label: 'Quiet from (HH:MM)', value: pref.quietStart ?? '' },
                  { name: 'quietEnd', label: 'Quiet until (HH:MM)', value: pref.quietEnd ?? '' },
                  { name: 'maxPerWeek', label: 'Offers per week at most', type: 'number', value: pref.maxPerWeek ?? '' },
                ],
                submit: async (x) => {
                  const b = {
                    preferredChannel: x.preferredChannel || null,
                    quietStart: x.quietStart || null,
                    quietEnd: x.quietEnd || null,
                    maxPerWeek: x.maxPerWeek === '' ? null : Number(x.maxPerWeek),
                  };
                  await api('PUT', `/customers/${id}/preferences`, { body: b, version: pref.version });
                  toast('Saved');
                },
              }).then((r) => r && show()),
            )
          : null,
      ),
    );
  }

  // ---- household and groups -------------------------------------------------------------------------------------------------------------------------------------
  async function family() {
    const [hh, contacts, groups] = await Promise.all([
      api('GET', `/customers/${id}/household`),
      api('GET', `/customers/${id}/contacts`),
      api('GET', `/customer-groups${qs({ customerId: id })}`),
    ]);
    return h(
      'div',
      {},
      section(
        'Household',
        hh.household
          ? h(
              'div',
              {},
              h('p', {}, h('strong', {}, hh.household.name)),
              table(
                [
                  { title: 'Member', render: (m) => h('a', { href: `#/customers/${m.customerId}` }, `${m.code} ${m.name}`) },
                  { title: 'Relationship', render: (m) => m.relationship.toLowerCase() },
                  {
                    title: 'Role',
                    render: (m) =>
                      [m.customerId === hh.household.decisionMakerCustomerId ? 'decides' : '', m.customerId === hh.household.payerCustomerId ? 'pays' : '']
                        .filter(Boolean)
                        .join(', ') || '-',
                  },
                ],
                hh.household.members,
              ),
            )
          : h('p', { class: 'muted' }, 'Not part of a household.'),
        can('crm.household.manage') && !hh.household
          ? action('Create household with this customer', () =>
              formDialog({
                title: 'New household',
                fields: [{ name: 'name', label: 'Household name', required: true }],
                submit: async (x) =>
                  api('POST', '/crm/households', {
                    body: { name: x.name, decisionMakerId: id, payerId: id, members: [{ customerId: id, relationship: 'SELF' }] },
                  }),
              }).then((r) => r && show()),
            )
          : null,
      ),
      section(
        'Other phone numbers',
        can('crm.household.manage')
          ? action('Add a number', () =>
              formDialog({
                title: 'Link a phone',
                fields: [
                  { name: 'name', label: 'Name', required: true, validate: personNameProblem },
                  {
                    name: 'phone',
                    label: 'Mobile (10 digits, starts 6-9)',
                    required: true,
                    validate: contactMobileProblem,
                    attrs: { maxlength: 10, inputmode: 'numeric' },
                  },
                  {
                    name: 'relation',
                    label: 'Relation',
                    type: 'select',
                    searchable: false,
                    options: [{ value: '', label: '-' }, ...CONTACT_RELATIONS.map((x) => ({ value: x, label: x }))],
                  },
                ],
                submit: async (x) => api('POST', `/customers/${id}/contacts`, { body: Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) }),
              }).then((r) => r && show()),
            )
          : null,
        table(
          [
            { title: 'Name', render: (c) => c.name },
            { title: 'Phone', render: (c) => c.phone },
            { title: 'Relation', render: (c) => c.relation ?? '-' },
            {
              title: '',
              render: (c) =>
                can('crm.household.manage')
                  ? action('Remove', () => api('POST', `/customers/${id}/contacts/${c.id}:remove`).then(() => toast('Removed')), { after: show })
                  : '',
            },
          ],
          contacts.items,
          'No other numbers.',
          { tools: false },
        ),
      ),
      section(
        'Groups',
        table(
          [
            { title: 'Group', render: (g) => `${g.code} ${g.name}` },
            { title: 'Type', render: (g) => g.kind.replace('_', ' ').toLowerCase() },
            { title: 'Members', render: (g) => String(g.memberCount) },
          ],
          groups.items,
          'Not in any group.',
          { tools: false },
        ),
      ),
    );
  }

  // ---- inputs applied -----------------------------------------------------------------------------------------------------------------------------------------------
  async function inputs() {
    const r = await api('GET', `/customers/${id}/applications`);
    return h(
      'div',
      {},
      can('agri.application.record')
        ? action('Record an application', () =>
            formDialog({
              title: 'Crop input applied',
              fields: [
                { name: 'productName', label: 'Product', required: true },
                { name: 'batchNo', label: 'Batch number' },
                { name: 'qty', label: 'Quantity', required: true, stepBy: 1, ...wholeField('Quantity') },
                {
                  name: 'unit',
                  label: 'Unit',
                  type: 'select',
                  value: 'litre',
                  required: true,
                  options: ['litre', 'ml', 'kg', 'gram', 'packet', 'bag'].map((x) => ({ value: x, label: x })),
                },
                { name: 'appliedOn', label: 'Applied on', type: 'date', value: today(), required: true },
                {
                  name: 'method',
                  label: 'Method',
                  type: 'select',
                  options: [
                    { value: '', label: '-' },
                    ...['spray', 'broadcast', 'drenching', 'drip / fertigation', 'seed treatment', 'soil application', 'other'].map((x) => ({
                      value: x,
                      label: x,
                    })),
                  ],
                },
                { name: 'regulatedCheck', label: 'Regulated input check (licence, dose, waiting period)' },
              ],
              submit: async (x) =>
                api('POST', `/customers/${id}/applications`, { body: Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) }).then(() =>
                  toast('Recorded'),
                ),
            }).then((rr) => rr && show()),
          )
        : null,
      table(
        [
          { title: 'Date', render: (a) => a.appliedOn },
          { title: 'Product', render: (a) => `${a.productName}${a.regulated ? ' (regulated)' : ''}` },
          { title: 'Batch', render: (a) => a.batchNo ?? '-' },
          { title: 'Qty', render: (a) => `${Number(a.qty)} ${a.unit}` },
          { title: 'Method', render: (a) => a.method ?? '-' },
          { title: 'Source', render: (a) => a.source.toLowerCase().replace('_', ' ') },
          {
            title: 'Verified',
            render: (a) =>
              a.verified
                ? badge('verified', 'ok')
                : can('agri.application.record')
                  ? action('Verify', () => api('POST', `/customers/${id}/applications/${a.id}:verify`).then(() => toast('Verified')), { after: show })
                  : badge('not yet', 'off'),
          },
        ],
        r.items,
        'No applications recorded.',
        { tools: false, search: true, pager: true, searchPlaceholder: 'Search product, batch or method…', name: 'inputs-applied' },
      ),
    );
  }

  // ---- loyalty --------------------------------------------------------------------------------------------------------------------------------------------------------
  async function loyalty() {
    const [l, led] = await Promise.all([api('GET', `/customers/${id}/loyalty`), api('GET', `/customers/${id}/loyalty/ledger`)]);
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'home-stats' },
        tile('Tier', l.tier?.name ?? 'none yet', l.tier ? `${l.tier.discountPct}% - ${l.tier.benefits ?? ''}` : ''),
        tile('Points', String(l.points)),
        tile('Next tier', l.nextTier?.name ?? '-', l.nextTier ? `needs ${money(l.nextTier.minSpend)} and ${l.nextTier.minInvoices} bills` : ''),
      ),
      h('p', {}, h('strong', {}, 'Why: '), l.why),
      h(
        'p',
        { class: 'muted' },
        'Points can be used at the counter to pay part of a bill, when the franchise has switched redemption on. Points taken for a bill come back if the bill is cancelled or goods are returned.',
      ),
      can('crm.loyalty.manage')
        ? action('Adjust points', () =>
            formDialog({
              title: 'Adjust points',
              fields: [
                {
                  name: 'points',
                  label: 'Points (negative to take away)',
                  type: 'number',
                  required: true,
                  step: '1',
                  attrs: { min: '-1000000', max: '1000000' },
                },
                { name: 'reason', label: 'Reason', required: true },
              ],
              submit: async (x) => api('POST', `/customers/${id}/loyalty/points`, { body: { points: Number(x.points), reason: x.reason } }),
            }).then((r) => r && show()),
          )
        : null,
      table(
        [
          { title: 'When', render: (x) => fmtDate(x.at) },
          { title: 'Points', render: (x) => (x.points > 0 ? `+${x.points}` : String(x.points)) },
          { title: 'Reason', render: (x) => x.reason },
        ],
        led.items,
        'No points yet.',
        { tools: false },
      ),
    );
  }

  const VIEWS = { overview, farms, purchases, credit, activity, complaints, documents, consent, family, inputs, loyalty };
  ctx.mount(root);
  await reload();
}

/** Shared by the customer page and the complaints board. */
/** One complaint: what was reported, who has it, the timeline of everything that happened, and the two things a handler does besides moving it on - comment and assign. */
async function complaintDetail(c0, can, refresh) {
  const c = await api('GET', `/complaints/${c0.id}`);
  const canWork = can('customer.complaint.resolve') && ['OPEN', 'IN_PROGRESS', 'ESCALATED_SUPPLIER'].includes(c.status);
  const users = canWork
    ? await api('GET', '/users')
        .then((r) => r.items.filter((u) => u.status !== 'DEACTIVATED'))
        .catch(() => null)
    : null;
  const dlg = h('dialog', { class: 'modal wide' });
  const close = () => (dlg.close(), dlg.remove());
  const reopen = async () => {
    close();
    await complaintDetail(c0, can, refresh);
    await refresh();
  };
  const KIND = {
    CREATED: 'Raised',
    COMMENT: 'Note',
    TRANSITION: 'Status change',
    ASSIGN: 'Assigned',
    CLAIM: 'Supplier claim',
    CREATE: 'Raised',
    RATING: 'Rating',
  };
  const comment = h('input', { type: 'text', placeholder: 'Add a note for the team', maxlength: 500, 'aria-label': 'Note' });
  const who = h('select', { 'aria-label': 'Assign to' }, [
    h('option', { value: '' }, '- choose a person -'),
    ...(users ?? []).map((u) => h('option', { value: u.id, selected: u.id === c.assigneeUserId || null }, u.fullName ?? u.username)),
  ]);
  const err = h('p', { class: 'form-error', role: 'alert' });
  const run = (fn) => async () => {
    err.textContent = '';
    try {
      await fn();
      await reopen();
    } catch (e) {
      err.textContent = e.message;
    }
  };
  dlg.append(
    h('h2', {}, `${c.ticketNo} - ${c.category.replace(/_/g, ' ').toLowerCase()}`),
    h(
      'p',
      {},
      st(c.status),
      ' ',
      badge(c.severity.toLowerCase(), c.severity === 'CRITICAL' || c.severity === 'HIGH' ? 'bad' : c.severity === 'MEDIUM' ? 'warn' : 'off'),
      c.overdue ? [' ', badge('late', 'bad')] : null,
    ),
    h('p', {}, c.description),
    h(
      'p',
      { class: 'muted small' },
      `Customer ${c.customerName ?? '-'} | Batch ${c.batchNo ?? '-'} | Due ${fmtDate(c.slaDueAt)} | Raised ${fmtDate(c.createdAt)}`,
    ),
    h('h3', {}, 'Timeline'),
    table(
      [
        { title: 'When', render: (e) => fmtDate(e.at) },
        { title: 'What', render: (e) => KIND[e.kind] ?? e.kind },
        {
          title: 'Status',
          render: (e) =>
            e.toStatus ? `${e.fromStatus ? e.fromStatus.replace(/_/g, ' ').toLowerCase() + ' > ' : ''}${e.toStatus.replace(/_/g, ' ').toLowerCase()}` : '',
        },
        { title: 'Note', render: (e) => e.text ?? '' },
      ],
      c.events ?? [],
      'Nothing has happened on this ticket yet.',
      { tools: false },
    ),
    can('customer.complaint.resolve')
      ? h(
          'div',
          { class: 'toolbar' },
          comment,
          action(
            'Add note',
            run(async () => {
              if (!comment.value.trim()) throw new Error('Write a note first');
              await api('POST', `/complaints/${c.id}/comments`, { body: { text: comment.value.trim() } });
            }),
          ),
        )
      : null,
    canWork && users
      ? h(
          'div',
          { class: 'toolbar' },
          who,
          action(
            'Assign',
            run(async () => {
              if (!who.value) throw new Error('Choose a person to assign this ticket to');
              await api('POST', `/complaints/${c.id}/assign`, { body: { assigneeUserId: who.value } });
            }),
          ),
        )
      : null,
    err,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onClick: close }, 'Close')),
  );
  document.body.append(dlg);
  dlg.addEventListener('cancel', close);
  dlg.showModal();
}

export function complaintTable(items, can, refresh) {
  const move = (c, to, needsText) =>
    formDialog({
      title: `${c.ticketNo}: ${to.replace('_', ' ').toLowerCase()}`,
      fields: needsText
        ? [
            {
              name: 'text',
              label: to === 'IN_PROGRESS' && ['RESOLVED', 'CLOSED'].includes(c.status) ? 'Why is it reopened?' : 'Resolution',
              type: 'textarea',
              required: true,
            },
            ...(to === 'RESOLVED'
              ? [
                  {
                    name: 'resolutionType',
                    label: 'Resolution',
                    type: 'select',
                    options: ['REPLACEMENT', 'CREDIT_NOTE', 'ADVICE', 'REFUND', 'OTHER'].map((x) => ({ value: x, label: x.replace('_', ' ').toLowerCase() })),
                  },
                ]
              : []),
          ]
        : [{ name: 'text', label: 'Note (optional)' }],
      submit: async (x) =>
        api('POST', `/complaints/${c.id}/transition`, { body: { to, ...Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')) } }),
    }).then((r) => r && refresh());
  const NEXT = {
    OPEN: ['IN_PROGRESS', 'RESOLVED'],
    IN_PROGRESS: ['RESOLVED'],
    ESCALATED_SUPPLIER: ['IN_PROGRESS', 'RESOLVED'],
    RESOLVED: ['CLOSED', 'IN_PROGRESS'],
    CLOSED: [],
  };
  return table(
    [
      {
        title: 'Ticket',
        render: (c) =>
          h('button', { type: 'button', class: 'link', onClick: () => complaintDetail(c, can, refresh).catch((e) => toast(e.message, 'err')) }, c.ticketNo),
      },
      { title: 'Customer', render: (c) => (c.customerName ? h('a', { href: `#/customers/${c.customerId}` }, c.customerName) : '-') },
      {
        title: 'Problem',
        render: (c) => h('div', {}, words(c.category), h('div', { class: 'muted small' }, c.description.slice(0, 80))),
      },
      { title: 'Batch', render: (c) => c.batchNo ?? '-' },
      {
        title: 'Severity',
        render: (c) => badge(words(c.severity), c.severity === 'CRITICAL' || c.severity === 'HIGH' ? 'bad' : c.severity === 'MEDIUM' ? 'warn' : 'off'),
      },
      { title: 'Due', render: (c) => h('span', {}, fmtDate(c.slaDueAt), c.overdue ? ' ' : '', c.overdue ? badge('Late', 'bad') : '') },
      { title: 'Status', render: (c) => st(c.status) },
      {
        title: '',
        render: (c) =>
          can('customer.complaint.resolve')
            ? actionRow(
                ...(NEXT[c.status] ?? []).map((to, i) =>
                  action(
                    to === 'IN_PROGRESS' ? (['RESOLVED', 'CLOSED'].includes(c.status) ? 'Reopen' : 'Start') : to === 'RESOLVED' ? 'Resolve' : 'Close',
                    () => move(c, to, ['RESOLVED', 'CLOSED'].includes(to) || ['RESOLVED', 'CLOSED'].includes(c.status)),
                    { cls: i === 0 ? 'btn small primary' : 'btn small' }, // the next step stands out (AUX-170)
                  ),
                ),
                ['OPEN', 'IN_PROGRESS'].includes(c.status)
                  ? action('Supplier claim', () =>
                      formDialog({
                        title: `Claim for ${c.ticketNo}`,
                        fields: [{ name: 'reference', label: 'Claim reference', required: true }],
                        submit: async (x) => api('POST', `/complaints/${c.id}/claim`, { body: x }),
                      }).then((r) => r && refresh()),
                    )
                  : null,
              )
            : '',
      },
    ],
    items,
    'No complaints.',
    { name: 'complaints' },
  );
}

// Dropdown with a toggle: click the button to show/hide the list; it also closes
// on outside click, Escape, or after an item is chosen.
function popMenu(summary, list) {
  const d = h('details', { class: 'menu-pop' }, summary, list);
  const close = () => {
    d.open = false;
  };
  d.addEventListener('toggle', () => summary.setAttribute('aria-expanded', String(d.open)));
  list.addEventListener('click', (e) => {
    if (e.target.closest('button')) close();
  });
  document.addEventListener('click', (e) => {
    if (d.open && !d.contains(e.target)) close();
  });
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      close();
      summary.focus();
    }
  });
  return d;
}
