// M08 Customers: the customer list and the customer page (the 360 view with its tabs): farms and crops, purchases, credit, activity, complaints, documents, consent and preferences,
// household and groups, inputs applied, loyalty. Every number comes from the API; every button is shown only when the signed-in role holds the permission (the API checks again).
import { api, apiText, qs } from '../api.js';
import { action, badge, confirmDialog, downloadBlob, fileToBase64, fmtDate, formDialog, h, liveSearch, page, section, table, toast } from '../ui.js';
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
const st = (v) => badge(String(v).replace(/_/g, ' '), KIND[v] ?? 'off');
const SEASONS = ['KHARIF', 'RABI', 'ZAID', 'PERENNIAL'];
const seasonOpts = SEASONS.map((s) => ({ value: s, label: s.charAt(0) + s.slice(1).toLowerCase() }));
const n = (v) => (v === null || v === undefined || v === '' ? '-' : String(Number(v)));
const today = () => new Date().toISOString().slice(0, 10);

/** One list screen of customers with the filters of the territory model; a row opens the customer page. */
export async function customersPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const id = ctx.sub?.[0];
  if (id) return customerPage(ctx, id);
  const root = h('div');
  const f = { q: '', categoryId: '', villageId: '', territoryId: '', officerId: '', status: '' };
  const [cats, villages, territories] = await Promise.all([
    api('GET', '/customer-categories'),
    api('GET', '/villages?limit=1000').catch(() => ({ items: [] })),
    api('GET', '/territories').catch(() => ({ items: [] })),
  ]);
  async function load() {
    const r = await api('GET', `/customers${qs({ ...f, limit: 200 })}`);
    const sel = (name, all, items) =>
      h(
        'select',
        { 'aria-label': all, onChange: (e) => ((f[name] = e.target.value), load()) },
        [{ value: '', label: all }, ...items].map((o) => h('option', { value: o.value, selected: o.value === f[name] || null }, o.label)),
      );
    root.replaceChildren(
      page(
        'Customers',
        'Farmers and business customers of your franchise: one record for every branch.',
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
          sel('territoryId', 'All territories', opt(territories.items, 'id', 'name')),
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
            { title: 'Village', render: (c) => c.village ?? '-' },
            { title: 'Category', render: (c) => c.categoryName ?? '-' },
            { title: 'Status', render: (c) => st(c.status) },
          ],
          r.items,
          'No customers match.',
          { name: 'customers' },
        ),
      ),
    );
  }
  function create(categories, vs) {
    return formDialog({
      title: 'New customer',
      submitLabel: 'Register',
      screen: 'customers.create',
      fields: [
        { name: 'name', label: 'Name', required: true },
        { name: 'mobile', label: 'Mobile (10 digits, starts 6-9)', required: true },
        { name: 'altMobile', label: 'Alternate mobile' },
        {
          name: 'villageId',
          label: 'Village (from the master)',
          type: 'select',
          options: [{ value: '', label: '- type it below -' }, ...opt(vs, 'id', (v) => `${v.name}, ${v.taluka}, ${v.district}`)],
        },
        { name: 'village', label: 'Village (if not in the master)' },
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
        {
          name: 'language',
          label: 'Preferred language',
          type: 'select',
          options: [
            { value: 'en', label: 'English' },
            { value: 'hi', label: 'Hindi' },
            { value: 'mr', label: 'Marathi' },
          ],
        },
        { name: 'gstin', label: 'GSTIN (business customers)' },
        { name: 'sharedMobile', label: 'This phone is shared by family members', type: 'checkbox' },
        can('customer.consent') ? { name: 'promo', label: 'Agrees to offers and greetings by SMS', type: 'checkbox' } : null,
      ].filter(Boolean),
      submit: async (v) => {
        const { promo, ...rest } = v;
        const body = Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== '' && x !== false));
        if (promo) body.consents = [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }];
        let c;
        try {
          c = await api('POST', '/customers', { body });
        } catch (e) {
          const m = e.body?.matches?.[0];
          if (m && e.body?.title === 'DUPLICATE_MOBILE')
            throw new Error(`${e.message} Open ${m.code} ${m.name} instead, or tick "shared phone".`, { cause: e });
          if (m && e.body?.title === 'DUPLICATE_WARNING') throw new Error(`${e.message} (${m.code} ${m.name})`, { cause: e });
          throw e;
        }
        toast(`Customer ${c.code} registered`);
        location.hash = `#/customers/${c.id}`;
      },
    });
  }
  ctx.mount(root);
  await load();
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
              { name: 'name', label: 'Name', value: p.name, required: true },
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
    if (can('customer.privacy') && ['ACTIVE', 'INACTIVE'].includes(p.status))
      actions.append(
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
      );
    const c = v.credit;
    return h(
      'div',
      {},
      actions,
      h(
        'div',
        { class: 'home-stats' },
        tile('Land', `${n(v.land.totalAcres)} acres`, `${v.land.farms} farm(s), ${v.land.plots} plot(s)`),
        tile(
          'This season',
          money(v.purchases.thisSeason.amount),
          `${v.purchases.thisSeason.invoices} bill(s), ${v.purchases.thisSeason.season.toLowerCase()} ${v.purchases.thisSeason.year}`,
        ),
        tile(
          'Last season',
          money(v.purchases.lastSeason.amount),
          `${v.purchases.lastSeason.invoices} bill(s), ${v.purchases.lastSeason.season.toLowerCase()} ${v.purchases.lastSeason.year}`,
        ),
        c ? tile('Outstanding', money(c.outstanding), `limit ${money(c.creditLimit)}, available ${money(c.available)}`) : null,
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
              Object.keys(v.aging.buckets).map((b) => ({ title: b, render: (x) => money(x.buckets[b]) })),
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
        can('customer.farm')
          ? h(
              'div',
              { class: 'actions' },
              action('Add farm', () =>
                formDialog({
                  title: 'Add farm',
                  fields: [
                    { name: 'name', label: 'Farm name', required: true },
                    {
                      name: 'ownership',
                      label: 'Ownership',
                      type: 'select',
                      options: ['OWNED', 'LEASED', 'SHARED'].map((x) => ({ value: x, label: x.toLowerCase() })),
                    },
                    { name: 'areaValue', label: 'Area (optional)' },
                    {
                      name: 'areaUnit',
                      label: 'Unit',
                      type: 'select',
                      options: ['ACRE', 'HECTARE', 'GUNTHA'].map((x) => ({ value: x, label: x.toLowerCase() })),
                    },
                  ],
                  submit: async (x) => {
                    const b = {
                      name: x.name,
                      ownership: x.ownership || 'OWNED',
                      ...(x.areaValue ? { areaValue: x.areaValue, areaUnit: x.areaUnit || 'ACRE' } : {}),
                    };
                    await api('POST', `/customers/${id}/farms`, { body: b });
                  },
                }).then((r) => r && show()),
              ),
              action('Add plot', () =>
                formDialog({
                  title: 'Add plot',
                  fields: [
                    {
                      name: 'farmId',
                      label: 'Farm',
                      type: 'select',
                      options: [{ value: '', label: 'first farm / create one' }, ...opt(fr.items, 'id', 'name')],
                    },
                    { name: 'name', label: 'Plot name', required: true },
                    { name: 'areaValue', label: 'Area', required: true },
                    {
                      name: 'areaUnit',
                      label: 'Unit',
                      type: 'select',
                      options: ['ACRE', 'HECTARE', 'GUNTHA'].map((x) => ({ value: x, label: x.toLowerCase() })),
                    },
                    {
                      name: 'soilType',
                      label: 'Soil',
                      type: 'select',
                      options: [
                        { value: '', label: '-' },
                        ...['ALLUVIAL', 'BLACK', 'RED', 'LATERITE', 'SANDY', 'LOAMY', 'CLAY', 'OTHER'].map((x) => ({ value: x, label: x.toLowerCase() })),
                      ],
                    },
                    {
                      name: 'irrigationSource',
                      label: 'Irrigation',
                      type: 'select',
                      options: [
                        { value: '', label: '-' },
                        ...['RAINFED', 'WELL', 'BOREWELL', 'CANAL', 'DRIP', 'SPRINKLER', 'RIVER_TANK', 'OTHER'].map((x) => ({
                          value: x,
                          label: x.toLowerCase().replace('_', ' '),
                        })),
                      ],
                    },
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
                    const b = Object.fromEntries(Object.entries({ ...x, areaUnit: x.areaUnit || 'ACRE' }).filter(([, y]) => y !== ''));
                    await api('POST', `/customers/${id}/plots`, { body: b });
                  },
                }).then((r) => r && reload()),
              ),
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
                  { name: 'seasonYear', label: 'Year', type: 'number', value: String(new Date().getFullYear()), required: true },
                  { name: 'description', label: 'Item', required: true },
                  { name: 'qty', label: 'Quantity', required: true },
                  { name: 'neededBy', label: 'Needed by', type: 'date' },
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
              title: '',
              render: (x) =>
                can('crm.plan.manage') && x.status === 'DRAFT'
                  ? action(
                      'Confirm with farmer',
                      () => api('POST', `/customers/${id}/purchase-plans/${x.id}/status`, { body: { status: 'CONFIRMED' } }).then(() => toast('Confirmed')),
                      { after: show },
                    )
                  : '',
            },
          ],
          pps.items,
          'No purchase plans yet.',
          { tools: false },
        ),
      ),
    );
  }

  // ---- purchases ----------------------------------------------------------------------------------------------------------------------------------------------------
  async function purchases() {
    const f = { season: '', year: String(new Date().getFullYear()) };
    const host = h('div');
    const paint = async () => {
      const r = await api('GET', `/customers/${id}/purchases${qs({ limit: 200, ...(f.season ? { season: f.season, year: f.year } : {}) })}`);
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
          ],
          r.items,
          'No purchases in this period.',
          { name: 'customer-purchases' },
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
    await paint();
    return h('div', {}, h('div', { class: 'toolbar' }, sel, yr, can('sales.pos.use') ? reorder : null), host);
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
    const promise = () =>
      formDialog({
        title: 'Promise to pay',
        fields: [
          { name: 'amount', label: 'Amount promised', type: 'number', required: true },
          { name: 'promiseDate', label: 'Promised date', type: 'date', required: true },
          { name: 'note', label: 'Note', type: 'textarea' },
        ],
        submit: (x) =>
          api('POST', `/customers/${id}/promises`, { body: { amount: x.amount, promiseDate: x.promiseDate, ...(x.note ? { note: x.note } : {}) } }),
      });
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
          { name: 'limitCovered', label: 'Amount covered', type: 'number' },
        ],
        submit: (x) =>
          api('POST', `/customers/${id}/guarantors`, {
            body: {
              relationship: x.relationship,
              ...(x.guarantorCustomerId ? { guarantorCustomerId: x.guarantorCustomerId } : {}),
              ...(x.name ? { name: x.name } : {}),
              ...(x.mobile ? { mobile: x.mobile } : {}),
              ...(x.documentRef ? { documentRef: x.documentRef } : {}),
              ...(x.limitCovered ? { limitCovered: x.limitCovered } : {}),
            },
          }),
      });
    };
    const settle = () =>
      formDialog({
        title: 'Settle the account for less',
        intro: 'Record the payment first (Sales, Receipts). This closes everything still open on the customer; another person approves the discount.',
        fields: [{ name: 'reason', label: 'Reason', required: true }],
        submit: (x) => api('POST', '/credit/settlements', { body: { customerId: id, reason: x.reason } }),
      });
    const statement = async () => {
      const text = await apiText(`/customers/${id}/statement.html`);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/html' }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    };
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
        { class: 'home-stats' },
        tile('Credit limit', money(a.creditLimit), a.seasonLimit ? `season limit ${money(a.seasonLimit)}` : ''),
        tile('Outstanding', money(a.outstanding)),
        tile('Available', money(a.available)),
        tile('Credit', a.hold ? 'ON HOLD' : 'open', a.holdReason ?? ''),
      ),
      h(
        'div',
        { class: 'toolbar' },
        can('credit.limit.manage') ? action('Set credit limit', async () => void (await setLimit()), { after: redo }) : null,
        can('credit.hold')
          ? a.hold
            ? action('Release hold', async () => void (await release()), { after: redo })
            : action('Put on hold', async () => void (await hold()), { after: redo })
          : null,
        can('credit.promise') ? action('Promise to pay', async () => void (await promise()), { after: redo }) : null,
        can('credit.guarantor') ? action('Add guarantor', async () => void (await guarantor()), { after: redo }) : null,
        can('credit.settlement') ? action('Settle for less', async () => void (await settle())) : null,
        action('Open statement', statement),
        action('Share statement', async () => void (await share())),
      ),
      section(
        'Promises to pay',
        table(
          [
            { title: 'Promised', render: (x) => money(x.promisedAmount) },
            { title: 'By', render: (x) => fmtDate(x.promiseDate) },
            { title: 'Received', render: (x) => money(x.receivedAmount) },
            { title: 'Status', render: (x) => badge(x.status, { KEPT: 'ok', PENDING: 'warn', PARTIAL: 'warn', BROKEN: 'bad' }[x.status] ?? 'off') },
            { title: 'Note', render: (x) => x.note ?? '' },
          ],
          r.promises ?? [],
          'No promises recorded.',
        ),
      ),
      section(
        'Guarantors',
        table(
          [
            { title: 'Name', render: (x) => x.name },
            { title: 'Mobile', render: (x) => x.mobile },
            { title: 'Relationship', render: (x) => x.relationship },
            { title: 'Covers', render: (x) => (x.limitCovered ? money(x.limitCovered) : '') },
            { title: 'Overdue', render: (x) => (x.overdue ? badge(money(x.overdue), 'bad') : '') },
            {
              title: '',
              render: (x) =>
                can('credit.guarantor') ? action('Remove', async () => void (await api('DELETE', `/customers/${id}/guarantors/${x.id}`)), { after: redo }) : '',
            },
          ],
          r.guarantors ?? [],
          'No guarantor recorded.',
        ),
      ),
      section(
        'Last payments',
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
      section(
        'Ledger',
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
      section(
        'Credit hold history',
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
      section(
        'Limit history',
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
      section(
        'Timeline',
        table(
          [
            { title: 'When', render: (x) => fmtDate(x.occurredAt) },
            { title: 'Type', render: (x) => x.kind.replace('_', ' ').toLowerCase() },
            { title: 'Notes', render: (x) => x.notes ?? '(erased)' },
            { title: 'Issue / advice', render: (x) => [x.cropIssue, x.advice].filter(Boolean).join(' / ') || '-' },
            { title: 'Photos', render: (x) => String(x.photos.length) },
          ],
          ia.items,
          'No calls or visits logged.',
          { tools: false },
        ),
      ),
      section(
        'Service cases and advice',
        table(
          [
            { title: 'Case', render: (x) => x.caseNo },
            { title: 'When', render: (x) => fmtDate(x.createdAt) },
            { title: 'Question', render: (x) => x.queryText },
            {
              title: 'Advice',
              render: (x) => (x.adviceText ? `${x.adviceText} (${x.adviceSource === 'EXPERT_PROVIDED' ? 'expert' : 'document'}: ${x.adviceReference})` : '-'),
            },
            { title: 'Status', render: (x) => st(x.status) },
          ],
          cases.items,
          'No service cases.',
        ),
      ),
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
                { name: 'expiresOn', label: 'Expires on', type: 'date' },
                { name: 'file', label: 'File (PDF / JPEG / PNG up to 2 MB)', type: 'file', required: true, accept: '.pdf,.jpg,.jpeg,.png' },
              ],
              submit: async (x) => {
                if (!x.file) throw new Error('Choose a file');
                if (x.file.size > 2 * 1024 * 1024) throw new Error('This file is larger than 2 MB. Choose a smaller PDF, JPEG or PNG.');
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
            title: '',
            render: (d) =>
              h(
                'span',
                { class: 'row-actions' },
                action('Download', async () => {
                  const f = await api('GET', `/customers/${id}/documents/${d.id}/content`);
                  downloadBlob(f.filename, new Blob([Uint8Array.from(atob(f.contentBase64), (c) => c.charCodeAt(0))], { type: f.contentType }));
                }),
                can('customer.kyc')
                  ? action(
                      'Remove',
                      () =>
                        confirmDialog('Remove document', 'The file is erased.', 'Remove').then(
                          (ok) => ok && api('POST', `/customers/${id}/documents/${d.id}:remove`).then(() => toast('Removed')),
                        ),
                      { after: show, cls: 'btn small danger' },
                    )
                  : null,
              ),
          },
        ],
        r.items,
        'No documents.',
        { tools: false },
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
          ].flatMap(([k, val]) => [h('dt', {}, k), h('dd', {}, val ?? '-')]),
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
                  { name: 'name', label: 'Name', required: true },
                  { name: 'phone', label: 'Mobile (10 digits, starts 6-9)', required: true },
                  { name: 'relation', label: 'Relation' },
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
                { name: 'qty', label: 'Quantity', required: true },
                { name: 'unit', label: 'Unit', value: 'litre', required: true },
                { name: 'appliedOn', label: 'Applied on', type: 'date', value: today(), required: true },
                { name: 'method', label: 'Method (spray, broadcast ...)' },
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
        { tools: false },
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
        render: (c) => h('div', {}, c.category.replace('_', ' ').toLowerCase(), h('div', { class: 'muted small' }, c.description.slice(0, 80))),
      },
      { title: 'Batch', render: (c) => c.batchNo ?? '-' },
      {
        title: 'Severity',
        render: (c) => badge(c.severity.toLowerCase(), c.severity === 'CRITICAL' || c.severity === 'HIGH' ? 'bad' : c.severity === 'MEDIUM' ? 'warn' : 'off'),
      },
      { title: 'Due', render: (c) => h('span', {}, fmtDate(c.slaDueAt), c.overdue ? ' ' : '', c.overdue ? badge('late', 'bad') : '') },
      { title: 'Status', render: (c) => st(c.status) },
      {
        title: '',
        render: (c) =>
          can('customer.complaint.resolve')
            ? h(
                'span',
                { class: 'row-actions' },
                ...(NEXT[c.status] ?? []).map((to) =>
                  action(
                    to === 'IN_PROGRESS' ? (['RESOLVED', 'CLOSED'].includes(c.status) ? 'Reopen' : 'Start') : to === 'RESOLVED' ? 'Resolve' : 'Close',
                    () => move(c, to, ['RESOLVED', 'CLOSED'].includes(to) || ['RESOLVED', 'CLOSED'].includes(c.status)),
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
