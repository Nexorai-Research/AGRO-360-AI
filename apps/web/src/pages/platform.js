// M01 platform console: franchises (UC-001..008), plans and subscriptions (UC-010/011), entitlements (UC-422), audit viewer (UC-018).
// Visible only to platform operators; the API refuses everyone else regardless of what this file shows.
import { api, qs } from '../api.js';
import { action, badge, fmtDate, formDialog, h, liveSearch, page, section, table, toast } from '../ui.js';

const STATUS_KIND = { ACTIVE: 'ok', DRAFT: 'warn', SUSPENDED: 'bad', TERMINATED: 'off' };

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
            { title: 'State', render: (f) => f.stateCode ?? '-' },
            { title: 'Contact', render: (f) => (f.contact ? `${f.contact.fullName ?? '-'} ${f.contact.mobile ?? ''}` : '-') },
            { title: 'Status', render: (f) => badge(f.status, STATUS_KIND[f.status]) },
            { title: '', render: (f) => action('Open', () => detail(f.id)) },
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

  async function create() {
    const plans = await api('GET', '/platform/plans');
    const versions = plans.items.flatMap((p) =>
      p.versions.filter((v) => v.status === 'PUBLISHED').map((v) => ({ value: v.id, label: `${p.name} v${v.versionNo}` })),
    );
    if (!versions.length) return toast('Publish a plan version first (Plans).', 'err');
    let result = null;
    await formDialog({
      title: 'New franchise',
      intro: 'Creates the franchise and its day-one defaults. The first admin receives an invitation.',
      submitLabel: 'Create franchise',
      fields: [
        { name: 'legalName', label: 'Legal name', required: true },
        { name: 'displayName', label: 'Display name', required: true },
        { name: 'businessType', label: 'Business type', required: true, value: 'Agro input retailer' },
        { name: 'stateCode', label: 'State code (2 digits, e.g. 27)', required: true },
        { name: 'gstin', label: 'GSTIN (optional)' },
        { name: 'code', label: 'Franchise code (optional, 3-12 letters/digits)', hint: 'Cannot be changed later' },
        { name: 'planVersionId', label: 'Plan', type: 'select', options: versions, required: true },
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
    }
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
        ['State / GSTIN', `${d.stateCode ?? '-'} / ${d.gstin ?? '-'}`],
        ['Plan', d.subscription ? `${d.subscription.planCode} v${d.subscription.versionNo} (from ${fmtDate(d.subscription.effectiveFrom)})` : 'None'],
        ['Admin contact', d.contact ? `${d.contact.fullName ?? '-'} ${d.contact.mobile ?? ''} ${d.contact.email ?? ''}` : '-'],
        ['Created', fmtDate(d.createdAt)],
      ]),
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
        h('button', { class: 'btn', onClick: done }, 'Close'),
      ),
    );
    document.body.append(dlg);
    dlg.showModal();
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
    const versions = plans.items.flatMap((p) =>
      p.versions.filter((v) => v.status === 'PUBLISHED').map((v) => ({ value: v.id, label: `${p.name} v${v.versionNo}` })),
    );
    const r = await formDialog({
      title: 'Change plan',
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
                    { title: 'Entitlements', render: (v) => `${Object.keys(v.entitlements).length} defined` },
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
        table(
          [
            { title: 'When', render: (x) => fmtDate(x.at) },
            { title: 'Action', render: (x) => x.action },
            { title: 'Target', render: (x) => `${x.targetType}${x.targetId ? ` ${x.targetId.slice(0, 8)}` : ''}` },
            { title: 'Actor', render: (x) => (x.actorId ? x.actorId.slice(0, 8) : 'system') },
            { title: 'Outcome', render: (x) => badge(x.outcome, x.outcome === 'SUCCESS' ? 'ok' : 'bad') },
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
