// Document library (M03): upload, find, preview/download, replace (keeps every version), deactivate, restore and delete. The server checks the file's real content and
// refuses a file already in the library.
import { api, qs } from '../api.js';
import { action, badge, confirmDialog, downloadBlob, fileToBase64, fmtDate, formDialog, h, iconAction, liveSearch, page, table, toast } from '../ui.js';
import { foldActions } from '../ui.js';

const STATUS = { ACTIVE: ['Active', 'ok'], EXPIRING_SOON: ['Expiring soon', 'warn'], EXPIRED: ['Expired', 'bad'], INACTIVE: ['Inactive', 'off'] };
const CATEGORIES = ['GENERAL', 'LICENCE', 'CERTIFICATE', 'CONTRACT', 'INVOICE', 'COMPLIANCE', 'OTHER'];
const label = (c) => c.charAt(0) + c.slice(1).toLowerCase();
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.jpeg,.png';

export async function documentsPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const root = h('div');
  const filter = { q: '', category: '', status: '' };
  let items = [];
  let more = null;

  async function load(cursor) {
    const [list, dash] = await Promise.all([
      api('GET', `/documents${qs({ ...filter, limit: 50, cursor })}`),
      cursor ? null : api('GET', '/documents/dashboard'),
    ]);
    items = cursor ? [...items, ...list.items] : list.items;
    more = list.next_cursor;
    if (dash) root.dash = dash;
    draw();
  }
  const show = (e) => toast(e.message, 'err');

  async function open(d, version) {
    const f = await api('GET', `/documents/${d.id}/content${qs({ version })}`);
    const bin = Uint8Array.from(atob(f.contentBase64), (c) => c.charCodeAt(0));
    downloadBlob(f.filename, new Blob([bin], { type: f.contentType }));
  }

  function upload() {
    return formDialog({
      title: 'Upload document',
      intro: 'PDF, Word, Excel, CSV, JPG or PNG up to 4 MB. The same file cannot be uploaded twice.',
      submitLabel: 'Upload',
      screen: 'documents.upload',
      fields: [
        { name: 'file', label: 'File', type: 'file', required: true, accept: ACCEPT },
        { name: 'title', label: 'Title', required: true },
        { name: 'category', label: 'Category', type: 'select', options: CATEGORIES.map((c) => ({ value: c, label: label(c) })) },
        { name: 'expiresOn', label: 'Expiry date', type: 'date' },
        { name: 'notes', label: 'Notes', type: 'textarea' },
      ],
      submit: async (v) => {
        if (!v.file) throw new Error('Choose a file');
        await api('POST', '/documents', {
          body: {
            title: v.title || v.file.name,
            category: v.category || 'GENERAL',
            expiresOn: v.expiresOn || null,
            notes: v.notes || null,
            filename: v.file.name,
            contentBase64: await fileToBase64(v.file),
          },
        });
        toast('Document uploaded');
      },
    }).then((r) => r && load());
  }

  function replace(d) {
    return formDialog({
      title: `Replace ${d.title}`,
      intro: `The current file (version ${d.currentVersion}) is kept in the history.`,
      submitLabel: 'Upload new version',
      fields: [{ name: 'file', label: 'New file', type: 'file', required: true, accept: ACCEPT }],
      submit: async (v) => {
        if (!v.file) throw new Error('Choose a file');
        await api('POST', `/documents/${d.id}/versions`, { body: { filename: v.file.name, contentBase64: await fileToBase64(v.file) } });
        toast('New version saved');
      },
    }).then((r) => r && load());
  }

  async function history(d) {
    const v = await api('GET', `/documents/${d.id}/versions`);
    const dlg = h('dialog', { class: 'modal wide' });
    const close = () => (dlg.close(), dlg.remove());
    dlg.append(
      h('h2', {}, `Versions - ${d.title}`),
      table(
        [
          { title: 'Version', render: (x) => `v${x.version}${x.version === d.currentVersion ? ' (current)' : ''}` },
          { title: 'File', render: (x) => x.filename },
          { title: 'Size', render: (x) => size(x.sizeBytes) },
          { title: 'Uploaded', render: (x) => fmtDate(x.uploadedAt) },
          { title: '', render: (x) => action('Download', () => open(d, x.version)) },
        ],
        v.items,
      ),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onClick: close }, 'Close')),
    );
    dlg.addEventListener('cancel', close);
    document.body.append(dlg);
    dlg.showModal();
  }

  function rowActions(d) {
    // icons, one compact row: every icon has a hover tooltip and an accessible name; Deactivate and Delete keep the red look
    const wrap = h(
      'div',
      { class: 'row-actions icon-row' },
      iconAction('download', 'Download', () => open(d)),
      iconAction('history', 'Versions', () => history(d)),
    );
    if (can('org.document.manage')) {
      wrap.append(iconAction('replace', 'Replace with a new version', () => replace(d)));
      wrap.append(
        d.active
          ? iconAction('ban', 'Deactivate', () => api('POST', `/documents/${d.id}:deactivate`).then(() => toast('Document deactivated')), {
              after: () => load(),
              cls: 'danger',
            })
          : iconAction('restore', 'Restore', () => api('POST', `/documents/${d.id}:restore`).then(() => toast('Document restored')), { after: () => load() }),
      );
      // the same permission that uploads and replaces may delete; the server checks it again
      wrap.append(
        iconAction(
          'trash',
          'Delete',
          async () => {
            const ok = await confirmDialog(
              'Delete document',
              `Are you sure you want to delete "${d.title}"? The file and all ${d.currentVersion} version${d.currentVersion === 1 ? '' : 's'} are removed for good and cannot be brought back. To keep the file but stop using it, choose Deactivate instead.`,
              'Delete',
            );
            if (!ok) return;
            await api('DELETE', `/documents/${d.id}`);
            toast('Document deleted');
          },
          { after: () => load(), cls: 'danger' },
        ),
      );
    }
    // Replace, Deactivate and Delete go behind More, so the red buttons do not sit next to Download (AUX-122)
    return foldActions(wrap);
  }

  const select = (name, opts, all) =>
    h(
      'select',
      {
        'aria-label': all,
        onChange: (e) => {
          filter[name] = e.target.value;
          load().catch(show);
        },
      },
      [['', all], ...opts].map(([v, l]) => h('option', { value: v, selected: v === filter[name] || null }, l)),
    );

  function draw() {
    const d = root.dash;
    const tile = (title, n, status) =>
      h(
        'button',
        // only the card that matches the filter looks chosen (AUX-121)
        {
          class: 'home-stat',
          type: 'button',
          'aria-pressed': String((filter.status ?? '') === status),
          onClick: () => ((filter.status = status), load().catch(show)),
        },
        h('span', {}, title),
        h('strong', {}, String(n ?? 0)),
      );
    root.replaceChildren(
      page(
        'Documents',
        'Licences, certificates, contracts and other files your franchise keeps. Every version is kept.',
        h(
          'div',
          { class: 'home-stats' },
          tile('All documents', d.total, ''),
          tile('Valid (no expiry soon)', d.byStatus.ACTIVE, 'ACTIVE'),
          tile('Expiring in 30 days', d.byStatus.EXPIRING_SOON, 'EXPIRING_SOON'),
          tile('Expired', d.byStatus.EXPIRED, 'EXPIRED'),
        ),
        h(
          'div',
          { class: 'toolbar' },
          liveSearch({
            id: 'documents',
            placeholder: 'Search title or file name',
            value: filter.q,
            onSearch: (q) => {
              filter.q = q;
              return load().catch(show);
            },
          }),
          select(
            'category',
            CATEGORIES.map((c) => [c, label(c)]),
            'All categories',
          ),
          select(
            'status',
            Object.entries(STATUS).map(([k, [l]]) => [k, l]),
            'All statuses',
          ),
          can('org.document.manage') ? h('button', { class: 'btn primary', onClick: upload }, 'Upload') : null,
        ),
        table(
          [
            {
              title: 'Title',
              render: (x) => h('div', {}, h('strong', {}, x.title), h('div', { class: 'muted small' }, `${x.filename} - ${size(x.sizeBytes)}`)),
            },
            { title: 'Category', render: (x) => label(x.category) },
            { title: 'Expires', render: (x) => x.expiresOn ?? '-' },
            { title: 'Version', render: (x) => `v${x.currentVersion}` },
            { title: 'Status', render: (x) => badge(STATUS[x.status][0], STATUS[x.status][1]) },
            { title: 'Updated', render: (x) => fmtDate(x.updatedAt) },
            { title: '', render: rowActions },
          ],
          items,
          'No documents match.',
          { tools: false },
        ),
        more ? h('button', { class: 'btn load-more', onClick: () => load(more).catch(show) }, 'Load more') : null,
      ),
    );
  }

  ctx.mount(root);
  await load();
}
