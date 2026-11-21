// Franchise audit trail: who did what and when in this franchise. Read-only; the API only ever returns this franchise's events.
import { api, qs } from '../api.js';
import { badge, fmtDate, h, liveSearch, page, table, toast, viewDialog } from '../ui.js';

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

  // filters as you type, like every other list; a failed search leaves the filters and the table as they were and says why in a toast
  const text = (name, placeholder) =>
    liveSearch({
      id: `audit-${name}`,
      placeholder,
      value: filter[name],
      onSearch: async (v) => {
        filter[name] = v;
        await load().catch(show);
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
  const show = (e) => toast(e.message, 'err');
  // the technical reference of the request is not in the table; it is here, to quote when asking for support
  const details = (x) =>
    viewDialog('Audit event', [
      ['When', fmtDate(x.at)],
      ['Action', x.action],
      ['Entity', `${x.targetType}${x.targetId ? ` ${x.targetId}` : ''}`],
      ['User', x.actorName ? `${x.actorName} (${x.actorUsername})` : (x.actorId ?? 'system')],
      ['Outcome', badge(x.outcome, x.outcome === 'SUCCESS' ? 'ok' : 'bad')],
      ['Request id (for support)', x.correlationId ?? '-'],
    ]);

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
            { title: 'When', hint: 'Time the action happened.', render: (x) => fmtDate(x.at) },
            { title: 'Action', hint: 'The event or operation that was run, for example identity.user.create.', render: (x) => x.action },
            {
              title: 'Entity',
              hint: 'The record the action was done to: its type and the start of its id.',
              render: (x) => `${x.targetType}${x.targetId ? ` ${x.targetId.slice(0, 8)}` : ''}`,
            },
            {
              title: 'User',
              hint: 'Who ran the action: the person, or system for a background job.',
              render: (x) => (x.actorName ? `${x.actorName} (${x.actorUsername})` : x.actorId ? x.actorId.slice(0, 8) : 'system'),
            },
            {
              title: 'Outcome',
              hint: 'How it ended: Success, or Failed / Denied when it was refused.',
              render: (x) => badge(x.outcome, x.outcome === 'SUCCESS' ? 'ok' : 'bad'),
            },
            {
              title: '',
              heading: 'Details',
              render: (x) => h('button', { type: 'button', class: 'btn small', onClick: () => details(x) }, 'Details'),
            },
          ],
          items,
          'No audit events match.',
          { tools: true, name: 'franchise-audit', onRow: details },
        ),
        more ? h('button', { class: 'btn', onClick: () => load(more).catch(show) }, 'Load more') : null,
      ),
    );
  }

  ctx.mount(root);
  draw();
  await load().catch(show);
}
