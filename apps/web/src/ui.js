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
  box.append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 8000 : 3500);
}

export const badge = (text, kind) => h('span', { class: `badge ${kind ?? String(text).toLowerCase()}` }, text);

export function fmtDate(v) {
  if (!v) return '-';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString();
}

/** Table from column definitions: [{ title, render(row) -> string|Node }]. */
export function table(columns, rows, empty = 'Nothing to show yet.') {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  return h(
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
          columns.map((c) => h('th', {}, c.title)),
        ),
      ),
      h(
        'tbody',
        {},
        rows.map((r) =>
          h(
            'tr',
            {},
            columns.map((c) => h('td', { 'data-label': c.title }, c.render(r))),
          ),
        ),
      ),
    ),
  );
}

/**
 * Modal form. fields: [{ name, label, type?, required?, options?, value?, hint?, multiple? }]. Resolves with the values, or null if cancelled.
 * `submit(values)` may throw; the message is shown inside the dialog and the dialog stays open so nothing typed is lost.
 */
export function formDialog({ title, fields = [], submitLabel = 'Save', intro, submit }) {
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
        input = h('textarea', { name: f.name, rows: 3, required: f.required, value: f.value ?? '' });
      } else if (f.type === 'checkbox') {
        input = h('input', { type: 'checkbox', name: f.name, checked: f.value ? true : null });
      } else {
        input = h('input', { type: f.type ?? 'text', name: f.name, required: f.required, value: f.value ?? '', autocomplete: 'off' });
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
            if (submit) await submit(v);
            close(v);
          } catch (x) {
            err.textContent = x.message;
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
