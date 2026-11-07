// Franchise audit trail: who did what and when in this franchise. Read-only; the API only ever returns this franchise's events.
import { api, qs } from '../api.js';
import { badge, fmtDate, h, page, table } from '../ui.js';

/** Start of a local day as an ISO instant; for an end date, the start of the next day (the API's `to` is exclusive). */
const day = (v, end) => new Date(new Date(`${v}T00:00:00`).getTime() + (end ? 86_400_000 : 0)).toISOString();

export async function franchiseAuditPage(ctx) {
  const root = h('div');
  const filter = { action: '', entity: '', actor: '', from: '', to: '' };
  let items = [];
  let more = null;

  async function load(cursor) {
    const a = await api(
      'GET',
      `/audit${qs({
        action: filter.action,
        entity: filter.entity,
        actor: filter.actor,
        from: filter.from ? day(filter.from, false) : '',
        to: filter.to ? day(filter.to, true) : '',
        limit: 50,
        cursor,
      })}`,
    );
    items = cursor ? [...items, ...a.items] : a.items;
    more = a.next_cursor;
    draw();
  }

  const text = (name, placeholder) =>
    h('input', {
      type: 'search',
      placeholder,
      value: filter[name],
      onChange: (e) => {
        filter[name] = e.target.value.trim();
        load().catch(show);
      },
    });
  const date = (name, label) =>
    h(
      'label',
      { class: 'inline' },
      h('span', { class: 'muted small' }, label),
      h('input', {
        type: 'date',
        value: filter[name],
        onChange: (e) => {
          filter[name] = e.target.value;
          load().catch(show);
        },
      }),
    );
  const show = (e) => root.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));

  function draw() {
    root.replaceChildren(
      page(
        'Audit trail',
        'Every change in your franchise: who, what, when and the outcome. Read-only.',
        h(
          'div',
          { class: 'toolbar' },
          text('action', 'Action, e.g. identity.user.unlock'),
          text('entity', 'Entity'),
          text('actor', 'User id (from Users)'),
          date('from', 'From'),
          date('to', 'To'),
        ),
        table(
          [
            { title: 'When', render: (x) => fmtDate(x.at) },
            { title: 'Action', render: (x) => x.action },
            { title: 'Entity', render: (x) => `${x.targetType}${x.targetId ? ` ${x.targetId.slice(0, 8)}` : ''}` },
            { title: 'User', render: (x) => (x.actorName ? `${x.actorName} (${x.actorUsername})` : x.actorId ? x.actorId.slice(0, 8) : 'system') },
            { title: 'Outcome', render: (x) => badge(x.outcome, x.outcome === 'SUCCESS' ? 'ok' : 'bad') },
            { title: 'Request id', render: (x) => x.correlationId ?? '-' },
          ],
          items,
          'No audit events match.',
          { tools: true, name: 'franchise-audit' },
        ),
        more ? h('button', { class: 'btn', onClick: () => load(more).catch(show) }, 'Load more') : null,
      ),
    );
  }

  ctx.mount(root);
  await load();
}
