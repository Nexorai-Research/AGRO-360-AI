import { applyFieldConfig } from './fieldconfig.js';

// Tiny DOM helpers. Everything user- or server-supplied goes through text nodes and setAttribute - no raw-HTML APIs are used anywhere,
// so a hostile franchise name or incident note cannot inject markup (enforced by tests/integration/web-app.test.ts).

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const clear = (el) => el.replaceChildren();

/**
 * Shows server-rendered document HTML (print preview) inside a shadow root. The HTML is parsed by DOMParser (inert), scripts are dropped, and its CSS is applied
 * through a constructable stylesheet - so the strict page CSP (no inline styles, no inline scripts) stays in force and nothing in the preview can run code.
 */
export function htmlPreview(host, html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const s of doc.querySelectorAll('script')) s.remove();
  const shadow = host.attachShadow({ mode: 'open' });
  const css = [...doc.querySelectorAll('style')]
    .map((s) => s.textContent)
    .join('\n')
    .replace(/@page[^{]*\{[^}]*\}/g, '')
    .replace(/(^|\})\s*body\s*\{/g, '$1:host{');
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [sheet];
  } catch {
    /* very old browser: the preview is shown unstyled */
  }
  for (const n of doc.body.childNodes) shadow.append(document.importNode(n, true));
}

export function toast(message, kind = 'ok') {
  const box = document.getElementById('toasts') ?? document.body.appendChild(h('div', { id: 'toasts', 'aria-live': 'polite' }));
  const t = h('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, message);
  // a success replaces an earlier error (and a repeat replaces its twin) so "Preferences saved" never sits next to the old failure
  for (const old of box.querySelectorAll(kind === 'err' ? '.toast.err, .toast.ok' : '.toast.err'))
    if (kind === 'ok' || old.textContent === message) old.remove();
  box.append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 8000 : 3500);
}

export const badge = (text, kind) => h('span', { class: `badge ${kind ?? String(text).toLowerCase()}` }, text);

// Every date on screen goes through fmtDate so the signed-in user's "Date format" and timezone preferences apply everywhere.
let datePrefs = { dateFormat: 'DD/MM/YYYY', timezone: undefined };
export function setDatePrefs({ dateFormat, timezone } = {}) {
  datePrefs = {
    dateFormat: ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'].includes(dateFormat) ? dateFormat : datePrefs.dateFormat,
    timezone: timezone === undefined ? datePrefs.timezone : timezone || undefined, // only an explicit timezone changes it
  };
}
const pad2 = (n) => String(n).padStart(2, '0');
const layout = (y, m, d) => {
  const [dd, mm] = [pad2(d), pad2(m)];
  return datePrefs.dateFormat === 'MM/DD/YYYY' ? `${mm}/${dd}/${y}` : datePrefs.dateFormat === 'YYYY-MM-DD' ? `${y}-${mm}-${dd}` : `${dd}/${mm}/${y}`;
};
/** A date (YYYY-MM-DD, no time) or a timestamp -> text in the user's date format. A bare date never shifts with timezones and never shows a time. */
export function fmtDate(v) {
  if (!v) return '-';
  const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
  if (bare) return layout(bare[1], bare[2], bare[3]);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const opts = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: datePrefs.timezone };
  let parts;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', opts).formatToParts(d).map((p) => [p.type, p.value]));
  } catch {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: undefined }).formatToParts(d).map((p) => [p.type, p.value]));
  }
  return `${layout(parts.year, parts.month, parts.day)} ${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
}

/** CSV text for the given columns/rows. Cells that start with = + - @ get a leading quote so a spreadsheet never runs them as a formula. */
export function toCsv(titles, matrix) {
  const cell = (v) => {
    let t = String(v ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (/^[=+\-@]/.test(t)) t = `'${t}`;
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [titles, ...matrix].map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Saves a Blob as a file download. */
export function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A File as base64 (chunked, so a few MB does not blow the call stack). */
export async function fileToBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Table from column definitions: [{ title, render(row) -> string|Node }].
 * opts.tools adds a column picker and a CSV download of what is on screen (opts.name = file name); the picker is remembered per table on this device.
 */
export function table(columns, rows, empty = 'Nothing to show yet.', opts = {}) {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  // Wide tables get the column picker and CSV download by default; pass { tools: false } to opt out. Unnamed tables are keyed by screen and headings.
  const tools = opts.tools ?? (columns.length >= 4 && rows.length >= 3);
  const name = opts.name ?? `${location.hash.replace(/^#\/?/, '').split('?')[0] || 'table'}-${columns.map((c) => c.title).join('-')}`.slice(0, 120);
  const key = `agro360.cols.${name}`;
  let hidden = new Set();
  if (tools) {
    try {
      hidden = new Set(JSON.parse(localStorage.getItem(key) ?? '[]'));
    } catch {
      /* blocked or corrupt storage: show every column */
    }
  }
  const shownIdx = () => columns.map((c, i) => i).filter((i) => !hidden.has(i));
  const grid = h(
    'table',
    {},
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        columns.map((c, i) => h('th', { hidden: hidden.has(i) || null }, c.title)),
      ),
    ),
    h(
      'tbody',
      {},
      rows.map((r) =>
        h(
          'tr',
          {},
          columns.map((c, i) => h('td', { 'data-label': c.title, hidden: hidden.has(i) || null }, c.render(r))),
        ),
      ),
    ),
  );
  // Click (or Enter on) a heading to sort the rows on screen by that column; again to reverse. Numbers and dates in the text sort naturally.
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  [...grid.tHead.rows[0].cells].forEach((th, i) => {
    if (!columns[i].title || rows.length < 2) return;
    th.classList.add('sortable');
    th.tabIndex = 0;
    th.setAttribute('role', 'columnheader');
    const sort = () => {
      const dir = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
      for (const other of grid.tHead.rows[0].cells) other.removeAttribute('aria-sort');
      th.setAttribute('aria-sort', dir);
      const body = grid.tBodies[0];
      const sorted = [...body.rows].sort((a, b) => collator.compare(a.cells[i].innerText, b.cells[i].innerText) * (dir === 'ascending' ? 1 : -1));
      body.append(...sorted);
    };
    th.addEventListener('click', sort);
    th.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), sort()));
  });
  const wrap = h('div', { class: 'table-wrap' }, grid);
  if (!tools) return wrap;

  const apply = () => {
    for (const tr of grid.rows) [...tr.cells].forEach((c, i) => (c.hidden = hidden.has(i)));
    if (key) {
      try {
        localStorage.setItem(key, JSON.stringify([...hidden]));
      } catch {
        /* not remembered */
      }
    }
  };
  const picker = h(
    'details',
    { class: 'col-picker' },
    h('summary', { class: 'btn small' }, 'Columns'),
    h(
      'div',
      { class: 'col-menu' },
      columns.map((c, i) =>
        c.title
          ? h(
              'label',
              { class: 'check' },
              h('input', {
                type: 'checkbox',
                checked: hidden.has(i) ? null : true,
                onChange: (e) => {
                  if (e.target.checked) hidden.delete(i);
                  else hidden.add(i);
                  apply();
                },
              }),
              h('span', {}, c.title),
            )
          : null,
      ),
    ),
  );
  const csv = h(
    'button',
    {
      type: 'button',
      class: 'btn small',
      onClick: () => {
        const idx = shownIdx().filter((i) => columns[i].title);
        const matrix = [...grid.tBodies[0].rows].map((tr) => idx.map((i) => tr.cells[i].innerText));
        download(
          `${opts.name ?? 'export'}.csv`,
          toCsv(
            idx.map((i) => columns[i].title),
            matrix,
          ),
        );
      },
    },
    'Download CSV',
  );
  return h('div', {}, h('div', { class: 'table-tools' }, picker, csv), wrap);
}

/**
 * The API reports field problems as "fieldName: message; other: message". Show them under the field's own label ("Mobile: must be ...") and focus the first
 * offending input, instead of leaking internal keys like "branchIds" or "limits.line_discount_pct" to the person filling the form.
 */
/** "lines[0].discountPct" -> "Line 1 discount pct"; "tenders[1].amount" -> "Payment 2 amount"; "branchIds" -> "Branch ids". */
function humanizeKey(key) {
  const words = (s) =>
    s
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[._]/g, ' ')
      .toLowerCase();
  const m = /^(\w+)\[(\d+)\]\.?(.*)$/.exec(key);
  if (!m) {
    const w = words(key);
    return w.charAt(0).toUpperCase() + w.slice(1);
  }
  const noun = { lines: 'Line', tenders: 'Payment', allocations: 'Allocation' }[m[1]] ?? words(m[1]).replace(/s$/, '');
  return `${noun} ${Number(m[2]) + 1}${m[3] ? ' ' + words(m[3]) : ''}`;
}
function friendlyFieldErrors(message, fields, inputs) {
  if (typeof message !== 'string' || !message.includes(': ')) return message;
  let focused = false;
  const parts = message.split('; ').map((part) => {
    const at = part.indexOf(': ');
    if (at < 1) return part;
    const key = part.slice(0, at);
    const f = fields.find((x) => x.name === key);
    if (!f) return `${humanizeKey(key)}: ${part.slice(at + 2)}`;
    if (!focused && inputs[f.name]) {
      inputs[f.name].setAttribute('aria-invalid', 'true');
      inputs[f.name].focus?.();
      focused = true;
    }
    return `${f.label}: ${part.slice(at + 2)}`;
  });
  return parts.join('; ');
}

/**
 * Search box that filters as you type (300 ms after the last key). Pages repaint their whole toolbar after a search, so the helper puts the cursor back
 * into the new box once `onSearch` finishes. `id` must be unique on the page.
 */
export function liveSearch({ id, placeholder, value = '', onSearch }) {
  let timer = null;
  const input = h('input', { type: 'search', placeholder, 'aria-label': placeholder, value, 'data-live-search': id, autocomplete: 'off' });
  const run = async () => {
    timer = null;
    await onSearch(input.value.trim());
    const next = document.querySelector(`[data-live-search="${id}"]`);
    if (next) {
      next.focus();
      next.setSelectionRange?.(next.value.length, next.value.length);
    }
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => run().catch((e) => toast(e.message, 'err')), 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      run().catch((x) => toast(x.message, 'err'));
    }
  });
  return input;
}

/**
 * `warn(values)` may return a sentence (or a promise of one) when the entry is allowed but unusual; the person must confirm it before `submit` runs.
 * Modal form. fields: [{ name, label, type?, required?, options?, value?, hint?, multiple?, attrs? }] (`attrs`: extra input attributes such as minlength, maxlength, pattern, inputmode). Resolves with the values, or null if cancelled.
 * `submit(values)` may throw; the message is shown inside the dialog and the dialog stays open so nothing typed is lost.
 */
export async function formDialog({ title, fields: given = [], submitLabel = 'Save', intro, submit, screen, warn }) {
  // `screen` makes the form honour the franchise's field configuration (hidden / required / renamed / reordered fields).
  const fields = screen ? await applyFieldConfig(screen, given) : given;
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'modal' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const inputs = {};
    const rows = fields.map((f) => {
      let input;
      if (f.type === 'select') {
        input = h(
          'select',
          { name: f.name, multiple: f.multiple, required: f.required },
          (f.options ?? []).map((o) =>
            h('option', { value: o.value, selected: (f.multiple ? (f.value ?? []).includes(o.value) : f.value === o.value) || null }, o.label),
          ),
        );
      } else if (f.type === 'textarea') {
        input = h('textarea', { name: f.name, rows: 3, required: f.required, value: f.value ?? '', ...f.attrs });
      } else if (f.type === 'file') {
        input = h('input', { type: 'file', name: f.name, required: f.required, accept: f.accept });
      } else if (f.type === 'checkbox') {
        input = h('input', { type: 'checkbox', name: f.name, checked: f.value ? true : null });
      } else {
        // Number inputs default to step="any": the browser's implicit step=1 blocks paise (2500.50) and decimal rates (12.5).
        // The server still enforces whole-number fields; pass `step` on a field to tighten it.
        input = h('input', {
          type: f.type ?? 'text',
          name: f.name,
          required: f.required,
          value: f.value ?? '',
          autocomplete: 'off',
          step: f.type === 'number' ? (f.step ?? 'any') : undefined,
          ...f.attrs, // minlength / maxlength / pattern / inputmode / min / max
        });
      }
      inputs[f.name] = input;
      return h(
        'label',
        { class: f.type === 'checkbox' ? 'check' : 'field' },
        h('span', {}, f.label, f.required ? ' *' : ''),
        input,
        f.hint ? h('small', {}, f.hint) : null,
      );
    });
    const read = () => {
      const v = {};
      for (const f of fields) {
        const el = inputs[f.name];
        if (f.type === 'checkbox') v[f.name] = el.checked;
        else if (f.type === 'file') v[f.name] = el.files?.[0] ?? null;
        else if (f.multiple) v[f.name] = [...el.selectedOptions].map((o) => o.value);
        else v[f.name] = el.value.trim();
      }
      return v;
    };
    const close = (val) => {
      dlg.close();
      dlg.remove();
      resolve(val);
    };
    const save = h('button', { type: 'submit', class: 'btn primary' }, submitLabel);
    const form = h(
      'form',
      {
        method: 'dialog',
        onSubmit: async (e) => {
          e.preventDefault();
          save.disabled = true;
          err.textContent = '';
          try {
            const v = read();
            // `required` passes for spaces; the values are trimmed, so catch the empty ones here with the field's own label
            const blank = fields.find((f) => f.required && !f.multiple && !['checkbox', 'file', 'select'].includes(f.type) && v[f.name] === '');
            if (blank) {
              inputs[blank.name].setAttribute('aria-invalid', 'true');
              inputs[blank.name].focus?.();
              throw new Error(`${blank.label} is required`);
            }
            const warning = warn ? await warn(v) : null;
            if (warning && !(await confirmDialog('Please check', warning, 'Yes, continue'))) {
              save.disabled = false;
              return;
            }
            if (submit) await submit(v);
            close(v);
          } catch (x) {
            err.textContent = friendlyFieldErrors(x.message, fields, inputs);
            save.disabled = false;
          }
        },
      },
      h('h2', {}, title),
      intro ? h('p', { class: 'muted' }, intro) : null,
      rows,
      err,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onClick: () => close(null) }, 'Cancel'), save),
    );
    dlg.append(form);
    dlg.addEventListener('cancel', () => close(null));
    document.body.append(dlg);
    dlg.showModal();
    form.querySelector('input,select,textarea')?.focus();
  });
}

export const confirmDialog = (title, message, label = 'Confirm') => formDialog({ title, intro: message, submitLabel: label }).then((v) => v !== null);

/** Wraps a button action: disables the button, shows errors as a toast, runs `after` on success. */
export function action(label, fn, { cls = 'btn small', after } = {}) {
  const b = h('button', { type: 'button', class: cls }, label);
  b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await fn();
      if (after) await after();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      b.disabled = false;
    }
  });
  return b;
}

export const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
export const page = (title, sub, ...body) =>
  h('div', { class: 'page' }, h('header', { class: 'page-head' }, h('h1', {}, title), sub ? h('p', { class: 'muted' }, sub) : null), ...body);
