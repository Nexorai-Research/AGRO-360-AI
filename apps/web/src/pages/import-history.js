// Bulk import history: every product import with its outcome, and the error report of each. Imports themselves are started from Products.
import { api, qs } from '../api.js';
import { accessToken } from '../auth.js';
import { config } from '../config.js';
import { action, badge, downloadBlob, fmtDate, formDialog, h, page, table, toast } from '../ui.js';
import { importDashboard } from './admin-dashboards.js';
import { viewSwitch } from './view-switch.js';

const KIND = { Applied: 'ok', Checked: 'warn', Failed: 'bad' };

/** What the person sees: Checked (validated, nothing written), Applied, or Failed (applied, but no row went in and some failed). */
export function displayStatus(j) {
  if (j.status !== 'COMMITTED') return 'Checked';
  const r = j.result;
  return r && r.failed > 0 && r.created + r.updated === 0 ? 'Failed' : 'Applied';
}
/** The local calendar day (YYYY-MM-DD) of an ISO timestamp, for the date-range filter. */
export const dayOf = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function report(job) {
  const token = await accessToken();
  const r = await fetch(`${config.apiBase}/products/import/${job.id}/report`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error('The error report could not be downloaded');
  downloadBlob(`import-report-${job.id.slice(0, 8)}.csv`, await r.blob());
}

const outcome = (j) => {
  if (!j.result) return j.status === 'VALIDATED' ? 'Checked, not applied' : '-';
  const r = j.result;
  return `${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged${r.failed ? `, ${r.failed} failed` : ''}`;
};

/** Read-only details of one import: the counts and the first problems found (the full list is in the error report). */
async function view(job) {
  const s = await api('GET', `/products/import/${job.id}`);
  const dl = (pairs) =>
    h(
      'dl',
      { class: 'kv' },
      pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v === null || v === undefined || v === '' ? '-' : v)]),
    );
  const problems = s.errors.length
    ? h(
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
              ['Row', 'Column', 'Problem'].map((t) => h('th', {}, t)),
            ),
          ),
          h(
            'tbody',
            {},
            s.errors.map((e) => h('tr', {}, h('td', {}, String(e.row)), h('td', {}, e.column), h('td', {}, e.message))),
          ),
        ),
      )
    : h('p', { class: 'muted' }, 'No problems found in this file.');
  await formDialog({
    title: job.filename ? `Import - ${job.filename}` : 'Import details',
    submitLabel: 'Close',
    intro: h(
      'div',
      {},
      dl([
        ['Status', displayStatus(job)],
        ['Uploaded', fmtDate(job.createdAt)],
        ['Applied', job.committedAt ? fmtDate(job.committedAt) : 'Not applied'],
        ['Mode', job.mode ? (job.mode === 'ROW_WISE' ? 'Valid rows only' : 'All or nothing') : '-'],
        ['Rows in file', s.totalRows],
        ['To create / update / unchanged', `${s.createRows} / ${s.updateRows} / ${s.unchangedRows}`],
        ['Rows with errors', s.errorRows],
        ['Outcome', outcome(job)],
      ]),
      h('h3', {}, s.errorsTruncated ? 'First problems (download the report for all)' : 'Problems'),
      problems,
    ),
  });
}

export async function importHistoryPage(ctx) {
  let items = [];

  // every page of the log is loaded, so the search, the filters and the pager cover the whole history
  async function loadAll() {
    const all = [];
    let cursor;
    for (let i = 0; i < 50; i++) {
      const r = await api('GET', `/products/import-jobs${qs({ limit: 200, cursor })}`);
      all.push(...r.items);
      cursor = r.next_cursor;
      if (!cursor) break;
    }
    items = all;
  }

  const statusSel = h(
    'select',
    { 'aria-label': 'Status' },
    [
      ['', 'All statuses'],
      ['Applied', 'Applied'],
      ['Checked', 'Checked'],
      ['Failed', 'Failed'],
    ].map(([v, l]) => h('option', { value: v }, l)),
  );
  const from = h('input', { type: 'date', 'aria-label': 'From date', title: 'From date' });
  const to = h('input', { type: 'date', 'aria-label': 'To date', title: 'To date' });
  const clear = h('button', { type: 'button', class: 'btn small' }, 'Clear filters');
  const res = h('div');

  // Edit: a checked file that was never applied can be fixed and checked again from Products; an applied import is a record and cannot change
  const edit = () => {
    sessionStorage.setItem('agro360.productTab', 'io');
    location.hash = '#/products';
  };

  function draw() {
    const shown = items.filter((j) => {
      if (statusSel.value && displayStatus(j) !== statusSel.value) return false;
      const day = dayOf(j.createdAt);
      if (from.value && day < from.value) return false;
      if (to.value && day > to.value) return false;
      return true;
    });
    res.replaceChildren(
      table(
        [
          { title: 'When', render: (j) => fmtDate(j.createdAt) },
          { title: 'What', render: (j) => `Products${j.filename ? ` - ${j.filename}` : ''}` },
          { title: 'Rows', render: (j) => String(j.totalRows) },
          { title: 'Rows with errors', render: (j) => String(j.errorRows) },
          { title: 'Outcome', render: outcome },
          { title: 'Status', render: (j) => badge(displayStatus(j), KIND[displayStatus(j)]) },
          {
            heading: 'Actions',
            render: (j) =>
              h(
                'span',
                { class: 'row-actions' },
                action('View', () => view(j)),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn small',
                    disabled: j.status === 'COMMITTED' ? true : null,
                    title: j.status === 'COMMITTED' ? 'An applied import is a record and cannot be edited' : 'Fix the file and check it again on Products',
                    onClick: edit,
                  },
                  'Edit',
                ),
                action('Error report', () => report(j)),
              ),
          },
        ],
        shown,
        items.length ? 'No imports match the filters.' : 'No imports yet. Use Products to import a file.',
        { name: 'import-history', search: true, pager: true, searchPlaceholder: 'Search by file name or date...' },
      ),
    );
  }

  for (const el of [statusSel, from, to]) el.addEventListener('change', draw);
  clear.addEventListener('click', () => {
    statusSel.value = '';
    from.value = '';
    to.value = '';
    draw();
  });

  const root = h('div');
  const switcher = viewSwitch('Imports', () => show());
  const SUBTITLE = 'Bulk imports of products: when, by whom, what happened. Download the report to see which rows failed and why.';
  const toolbar = h(
    'div',
    { class: 'toolbar' },
    statusSel,
    h('label', { class: 'inline-date' }, h('span', {}, 'From'), from),
    h('label', { class: 'inline-date' }, h('span', {}, 'To'), to),
    clear,
  );
  function show() {
    const body = switcher.on ? [switcher.body(() => importDashboard(ctx, switcher.back, displayStatus))] : [toolbar, res];
    root.replaceChildren(page('Import history', SUBTITLE, switcher.tabs(), ...body));
  }
  ctx.mount(root);
  show();
  try {
    await loadAll();
  } catch (e) {
    toast(e.message, 'err');
  }
  draw();
}
