// The customer box of the billing counter: who the bill is for, a search that shows its matches right under the box as you type, and a short form to add a
// new customer without leaving the bill. Nothing here opens a dialog, so the cart, the totals and the payment boxes stay on screen.
import { api, qs } from '../api.js';
import { badge, h, money } from '../ui.js';

const MOBILE_RE = /^[6-9]\d{9}$/;
const digits = (s) => String(s ?? '').replace(/\s/g, '');

/**
 * What is sent to the search. A phone number may be typed or pasted as it is written (98765 43210, 98765-43210, +91 98765 43210, 098765 43210) while it
 * is kept as digits only, so a text made of phone characters is reduced to its digits, without the country code or the leading 0. Other text stays as typed.
 */
export function searchText(typed) {
  const q = String(typed ?? '').trim();
  if (!/^\+?[\d\s()-]+$/.test(q)) return q;
  const d = q.replace(/\D/g, '');
  if (/^\+\s*91/.test(q)) return d.slice(2) || q;
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 11 && d.startsWith('0')) return d.slice(1);
  return d || q;
}

/** Whether a number search found this customer by the second phone number, which is then shown too. */
const altMatched = (c, typed) => {
  const q = searchText(typed);
  return /^\d+$/.test(q) && !String(c.mobile ?? '').includes(q) && String(c.altMobile ?? '').includes(q);
};

/** What was typed in the search fills the right box of the new-customer form: ten digits are a mobile number, anything else is a name. */
export function prefillFrom(searched) {
  const q = searchText(searched);
  return /^\d{10}$/.test(q) ? { name: '', mobile: q } : { name: String(searched ?? '').trim(), mobile: '' };
}

/** The first thing wrong with a new customer, in words; empty when it can be sent. The server checks the same again. */
export function newCustomerProblem({ name, mobile, village }) {
  if (!String(name ?? '').trim()) return 'Enter the customer name.';
  if (!MOBILE_RE.test(digits(mobile))) return 'Enter a 10 digit mobile number starting with 6, 7, 8 or 9.';
  if (!String(village ?? '').trim()) return 'Enter the village.';
  return '';
}

/**
 * Who a refused new customer clashes with. The API says only that the mobile (or the name in this village) is taken, not by whom, so it is looked up with the
 * ordinary customer search; only an exact match counts. Null when it cannot be found.
 */
export async function findTaken(code, { name, mobile, village }) {
  const byMobile = code === 'DUPLICATE_MOBILE';
  const norm = (s) =>
    String(s ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  const same = (a, b) => norm(a) === norm(b);
  const r = await api('GET', `/customers${qs({ q: byMobile ? digits(mobile) : String(name).trim(), limit: 50 })}`).catch(() => null);
  return (r?.items ?? []).find((c) => (byMobile ? digits(c.mobile) === digits(mobile) : same(c.name, name) && same(c.village, village))) ?? null;
}

/**
 * `get()` is the chosen customer (or null for a walk-in sale); `choose(customer)` changes it.
 * Returns the box and `focus()`, which opens the search (the F4 key).
 */
export function counterCustomer({ can, get, choose, friendly = (m) => m }) {
  const root = h('section', { class: 'card cust-box', 'aria-label': 'Customer' });
  let searching = false; // looking for another customer while one is already chosen
  let seq = 0; // only the newest search may draw its matches

  const link = (text, onClick) => h('button', { type: 'button', class: 'pay-quick', onClick }, text);
  const head = (...right) => h('div', { class: 'cust-head' }, h('strong', {}, 'Customer'), ...right);

  const select = (c) => {
    searching = false;
    seq++;
    choose(c);
    show();
  };

  // ---- the chosen customer: name large, then mobile, village and code; what they owe, when this user may see it
  const chosen = (c) => {
    const dues = h('div', { class: 'cust-dues', hidden: true });
    if (can('customer.ledger.view'))
      api('GET', `/customers/${c.id}/credit`)
        .then((d) => {
          const a = d?.account;
          if (!a) return;
          const figure = (label, value, cls = '') => h('div', { class: cls }, h('span', {}, label), h('strong', {}, `₹${money(value)}`));
          const hasLimit = Number(a.creditLimit) > 0;
          dues.replaceChildren(
            figure('Outstanding', a.outstanding, Number(a.outstanding) > 0 ? 'owes' : ''),
            hasLimit ? figure('Credit limit left', a.available) : h('div', {}, h('span', {}, 'No credit limit set')),
          );
          dues.hidden = false;
        })
        .catch(() => {}); // the figures are an extra: the bill does not wait for them
    root.replaceChildren(
      head(
        link('Change customer', () => {
          searching = true;
          show();
          focus();
        }),
      ),
      h(
        'div',
        { class: 'cust-chosen' },
        h('span', { class: 'cust-avatar', 'aria-hidden': 'true' }, (c.name ?? '?').trim().charAt(0).toUpperCase()),
        h(
          'div',
          { class: 'cust-text' },
          h('div', { class: 'cust-name' }, c.name),
          h('div', { class: 'cust-sub' }, [c.mobile, c.village, c.code].filter(Boolean).join(' · ')),
        ),
      ),
      c.creditHold ? h('div', {}, badge('CREDIT HOLD - cash only', 'bad')) : '',
      dues,
    );
  };

  // ---- search as you type, matches listed under the box
  const search = () => {
    const current = get();
    const input = h('input', {
      type: 'search',
      class: 'cust-input',
      autocomplete: 'off',
      role: 'combobox',
      'aria-expanded': 'false',
      'aria-label': 'Search customer',
      placeholder: 'Mobile number, name or village (F4)',
    });
    const list = h('ul', { class: 'cust-list', role: 'listbox', hidden: true });
    const note = h('p', { class: 'cust-note' }, current ? '' : 'No customer chosen: walk-in sale.');
    let found = [];
    let foundFor = null;
    let active = 0;
    let timer;
    const clear = () => {
      found = [];
      foundFor = null;
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
    };
    const mark = (i) => {
      const rows = [...list.querySelectorAll('li[role="option"]')];
      if (!rows.length) return;
      active = (i + rows.length) % rows.length;
      rows.forEach((li, n) => li.classList.toggle('active', n === active));
      rows[active].scrollIntoView({ block: 'nearest' });
    };
    const run = async () => {
      const q = input.value.trim();
      const mine = ++seq;
      if (!q) return clear();
      let items;
      try {
        items = (await api('GET', `/customers${qs({ q: searchText(q), status: 'ACTIVE', limit: 8 })}`)).items ?? [];
      } catch (e) {
        if (mine === seq) {
          clear();
          note.textContent = e.message;
        }
        return;
      }
      if (mine !== seq) return;
      found = items;
      foundFor = q;
      note.textContent = '';
      list.replaceChildren(
        ...(items.length
          ? items.map((c) =>
              h(
                'li',
                // mousedown, so the choice is made before the box loses focus
                { role: 'option', onMousedown: (e) => (e.preventDefault(), select(c)) },
                h('span', { class: 'cust-name' }, c.name),
                h('span', { class: 'cust-sub' }, [c.mobile, altMatched(c, q) ? c.altMobile : null, c.village].filter(Boolean).join(' · ')),
              ),
            )
          : [h('li', { class: 'cust-none' }, 'No customer found.')]),
      );
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      mark(0);
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      seq++; // what is on the way answers an older text
      foundFor = null;
      if (!input.value.trim()) {
        note.textContent = get() ? '' : 'No customer chosen: walk-in sale.';
        return clear();
      }
      timer = setTimeout(run, 250);
    });
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        mark(active + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        mark(active - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(timer);
        // Enter never picks from the matches of an older text
        if (foundFor !== input.value.trim()) await run();
        else if (found[active]) select(found[active]);
        else if (!found.length && can('customer.create')) add(input.value);
      } else if (e.key === 'Escape' && input.value) {
        e.preventDefault();
        e.stopPropagation();
        input.value = '';
        clear();
      }
    });
    root.replaceChildren(
      head(can('customer.create') ? h('button', { type: 'button', class: 'btn small', onClick: () => add(input.value) }, '+ New customer') : ''),
      can('customer.view') ? h('div', {}, input, list) : '',
      note,
      current
        ? h(
            'div',
            { class: 'cust-links' },
            link('Keep this customer', () => {
              searching = false;
              show();
            }),
            link('Walk-in sale (no customer)', () => select(null)),
          )
        : '',
    );
  };

  // ---- a new customer, added from the counter (UC-112: name, mobile and village)
  const add = (searched) => {
    seq++;
    const start = prefillFrom(searched);
    const field = (label, attrs) => {
      const input = h('input', { type: 'text', autocomplete: 'off', ...attrs });
      return { input, row: h('label', { class: 'pay-field' }, h('span', {}, label), input) };
    };
    const name = field('Name', { value: start.name, maxlength: '120' });
    const mobile = field('Mobile', { value: start.mobile, inputmode: 'numeric', maxlength: '12' });
    const village = field('Village', { maxlength: '80' });
    const problem = h('div', { class: 'cust-problem', role: 'alert' });
    const save = h('button', { type: 'submit', class: 'btn primary small' }, 'Save and use');
    const say = (...content) => problem.replaceChildren(...content);

    // `agreed` carries what the person has already said yes to: a shared family phone, or the same name in the same village
    const send = async (agreed = {}) => {
      const body = { name: name.input.value.trim(), mobile: digits(mobile.input.value), village: village.input.value.trim() };
      const wrong = newCustomerProblem(body);
      if (wrong) return say(h('p', {}, wrong));
      say();
      save.disabled = true;
      try {
        select(await api('POST', '/customers/quick', { body: { ...body, ...agreed } }));
      } catch (e) {
        // N1: say whose number (or name) it is, and offer both ways on, instead of the API's "send sharedMobile=true"
        const code = e.body?.code ?? e.body?.title;
        if (code !== 'DUPLICATE_MOBILE' && code !== 'DUPLICATE_WARNING') return say(h('p', {}, friendly(e.message)));
        const phone = code === 'DUPLICATE_MOBILE';
        const m = await findTaken(code, body);
        const taken = phone ? 'This mobile number is already registered.' : 'A customer with this name is already registered in this village.';
        say(
          h('p', {}, taken),
          m ? h('p', { class: 'cust-sub' }, [m.name, m.code, m.village].filter(Boolean).join(' · ')) : '',
          h(
            'div',
            { class: 'cust-links' },
            m ? link([h('span', {}, 'Use this customer'), `: ${m.name}`], () => select(m)) : '',
            link(phone ? 'Add anyway: same family phone' : 'Add anyway: a different person', () =>
              send({ ...agreed, ...(phone ? { sharedMobile: true } : { confirmDuplicate: true }) }),
            ),
          ),
        );
      } finally {
        save.disabled = false;
      }
    };

    root.replaceChildren(
      head(h('span', { class: 'muted small' }, 'New customer')),
      h(
        'form',
        {
          class: 'cust-form',
          novalidate: true,
          onSubmit: (e) => (e.preventDefault(), save.disabled ? null : send()),
          onKeydown: (e) => e.key === 'Escape' && (e.preventDefault(), show()),
        },
        name.row,
        mobile.row,
        village.row,
        problem,
        h('div', { class: 'cust-actions' }, h('button', { type: 'button', class: 'btn small', onClick: () => show() }, 'Cancel'), save),
      ),
    );
    setTimeout(() => (start.name ? mobile : name).input.focus(), 0);
  };

  const show = () => {
    const c = get();
    return c && !searching ? chosen(c) : search();
  };
  const focus = () => {
    if (get() && !searching) {
      searching = true;
      show();
    }
    const input = root.querySelector('.cust-input, .cust-form input');
    input?.scrollIntoView({ block: 'nearest' });
    input?.focus();
  };

  show();
  return { box: root, focus, refresh: () => ((searching = false), show()) };
}
