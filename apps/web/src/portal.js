// Customer self-service portal (M08 UC-159). A farmer opens portal.html?f=<shop code>, asks for a code on their mobile, and sees only their own
// invoices, dues, loyalty and crops. The session token belongs to one customer; it is kept in sessionStorage (gone when the tab closes), never in the URL.
import { config } from './config.js';

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
};
const KEY = 'agro360.portal';
const store = {
  get: () => {
    try {
      return sessionStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set: (v) => {
    try {
      if (v) sessionStorage.setItem(KEY, v);
      else sessionStorage.removeItem(KEY);
    } catch {
      /* private mode: the session lasts until reload */
    }
  },
};
const shop = new URLSearchParams(location.search).get('f') ?? '';
const root = document.getElementById('app');
const money = (v) => Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let token = store.get();

async function call(method, path, body, auth = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (method !== 'GET') headers['Idempotency-Key'] = crypto.randomUUID();
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(config.apiBase + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = r.status === 204 ? null : await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && auth) {
      token = null;
      store.set(null);
    }
    throw new Error(j?.detail ?? j?.title ?? `request failed (${r.status})`);
  }
  return j;
}

function shell(...kids) {
  root.replaceChildren(h('main', { class: 'card', style: 'max-width:640px;margin:2rem auto;padding:1.5rem' }, h('h1', {}, 'Farmer portal'), ...kids));
}

function signIn(msg = '', mobile = '', sent = false) {
  const err = h('p', { class: 'form-error', role: 'alert' }, msg);
  const m = h('input', {
    type: 'tel',
    inputmode: 'numeric',
    maxlength: '10',
    value: mobile,
    placeholder: '10-digit mobile',
    'aria-label': 'Mobile number',
    autocomplete: 'tel',
  });
  const c = h('input', {
    type: 'text',
    inputmode: 'numeric',
    maxlength: '6',
    placeholder: '6-digit code',
    'aria-label': 'Code',
    autocomplete: 'one-time-code',
  });
  const ask = async (e) => {
    e.preventDefault();
    try {
      const r = await call('POST', '/portal/auth/otp', { franchiseCode: shop, mobile: m.value.trim() }, false);
      signIn('', m.value.trim(), true);
      if (r.devCode) document.getElementById('dev')?.append(`Development code: ${r.devCode}`);
    } catch (x) {
      err.textContent = x.message;
    }
  };
  const verify = async (e) => {
    e.preventDefault();
    try {
      const r = await call('POST', '/portal/auth/verify', { franchiseCode: shop, mobile: m.value.trim(), code: c.value.trim() }, false);
      token = r.token;
      store.set(token);
      home();
    } catch (x) {
      err.textContent = x.message;
    }
  };
  if (!shop) return shell(h('p', { class: 'form-error' }, 'This link is missing the shop code. Ask the shop for the right link.'));
  shell(
    h('p', { class: 'muted' }, 'Sign in with your mobile number. We send a one-time code by SMS.'),
    h(
      'form',
      { onSubmit: sent ? verify : ask },
      h('label', { class: 'field' }, h('span', {}, 'Mobile'), m),
      sent ? h('label', { class: 'field' }, h('span', {}, 'Code'), c) : null,
      err,
      h('p', { id: 'dev', class: 'muted' }),
      h('button', { class: 'btn primary', type: 'submit' }, sent ? 'Sign in' : 'Send code'),
    ),
  );
}

const table = (cols, rows, empty) =>
  rows.length
    ? h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            cols.map((c) => h('th', {}, c[0])),
          ),
        ),
        h(
          'tbody',
          {},
          rows.map((r) =>
            h(
              'tr',
              {},
              cols.map((c) => h('td', {}, c[1](r))),
            ),
          ),
        ),
      )
    : h('p', { class: 'muted' }, empty);

async function home() {
  try {
    const [me, due, inv, loy, crops] = await Promise.all([
      call('GET', '/portal/me'),
      call('GET', '/portal/me/outstanding'),
      call('GET', '/portal/me/invoices?limit=20'),
      call('GET', '/portal/me/loyalty'),
      call('GET', '/portal/me/crops'),
    ]);
    const owed = Number(due.outstanding);
    const pay = h('p');
    const payBtn = h(
      'button',
      {
        class: 'btn primary',
        onClick: async () => {
          try {
            const r = await call('GET', '/portal/me/pay-link');
            pay.replaceChildren(h('a', { href: r.link }, `Pay ${money(r.amount)} by UPI`));
          } catch (x) {
            pay.textContent = x.message;
          }
        },
      },
      'Pay dues',
    );
    shell(
      h('p', {}, h('strong', {}, me.name), ` (${me.code})${me.shop ? ` - ${me.shop}` : ''}`),
      h('h2', {}, 'Dues'),
      h('p', {}, owed > 0 ? `You owe ${money(owed)}.` : 'You have no dues.'),
      owed > 0 ? payBtn : null,
      pay,
      h('h2', {}, 'Loyalty'),
      h('p', {}, loy.tier ? `${loy.tier.name} tier, ${loy.points} points.` : `No tier yet, ${loy.points} points.`),
      h('p', { class: 'muted' }, loy.why),
      h('h2', {}, 'Your crops'),
      table(
        [
          ['Crop', (x) => x.cropName],
          ['Stage', (x) => x.stage],
          ['Expected harvest', (x) => x.expectedHarvestDate],
        ],
        crops.items,
        'No crops recorded.',
      ),
      h('h2', {}, 'Recent purchases'),
      table(
        [
          ['Bill', (x) => x.number],
          ['Date', (x) => x.d],
          ['Product', (x) => x.sku_name],
          ['Amount', (x) => money(x.line_total)],
        ],
        inv.items,
        'No purchases yet.',
      ),
      h(
        'p',
        {},
        h(
          'button',
          {
            class: 'btn',
            onClick: async () => {
              try {
                await call('POST', '/portal/auth/logout', undefined);
              } catch {
                /* already gone */
              }
              token = null;
              store.set(null);
              signIn();
            },
          },
          'Sign out',
        ),
      ),
    );
  } catch (x) {
    signIn(token ? x.message : 'Please sign in again.');
  }
}

if (token) home();
else signIn();
