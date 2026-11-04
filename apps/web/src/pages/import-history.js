// Bulk import history: every product import with its outcome, and the error report of each. Imports themselves are started from Products.
import { api, qs } from '../api.js';
import { accessToken } from '../auth.js';
import { config } from '../config.js';
import { action, badge, downloadBlob, fmtDate, h, page, table, toast } from '../ui.js';

const KIND = { VALIDATED: 'warn', COMMITTED: 'ok' };

async function report(job) {
  const token = await accessToken();
  const r = await fetch(`${config.apiBase}/products/import/${job.id}/report`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error('The error report could not be downloaded');
  downloadBlob(`import-report-${job.id.slice(0, 8)}.csv`, await r.blob());
}

export async function importHistoryPage(ctx) {
  const root = h('div');
  let items = [];
  let more = null;

  async function load(cursor) {
    const r = await api('GET', `/products/import-jobs${qs({ limit: 50, cursor })}`);
    items = cursor ? [...items, ...r.items] : r.items;
    more = r.next_cursor;
    draw();
  }

  const outcome = (j) => {
    if (!j.result) return j.status === 'VALIDATED' ? 'Checked, not applied' : '-';
    const r = j.result;
    return `${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged${r.failed ? `, ${r.failed} failed` : ''}`;
  };

  function draw() {
    root.replaceChildren(
      page(
        'Import history',
        'Bulk imports of products: when, by whom, what happened. Download the report to see which rows failed and why.',
        table(
          [
            { title: 'When', render: (j) => fmtDate(j.createdAt) },
            { title: 'What', render: (j) => `Products${j.filename ? ` - ${j.filename}` : ''}` },
            { title: 'Rows', render: (j) => String(j.totalRows) },
            { title: 'Rows with errors', render: (j) => String(j.errorRows) },
            { title: 'Outcome', render: outcome },
            { title: 'Status', render: (j) => badge(j.status === 'COMMITTED' ? 'Applied' : 'Checked', KIND[j.status]) },
            { title: '', render: (j) => action('Error report', () => report(j)) },
          ],
          items,
          'No imports yet. Use Products to import a file.',
        ),
        more ? h('button', { class: 'btn', onClick: () => load(more).catch((e) => toast(e.message, 'err')) }, 'Load more') : null,
      ),
    );
  }

  ctx.mount(root);
  await load();
}
