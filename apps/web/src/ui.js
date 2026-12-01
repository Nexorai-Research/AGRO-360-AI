import { localizeDatesIn } from './date-text.js';
import { codeToWords } from './code-text.js';
import { canTotal, isMoneyTitle, plainAmount, showAmount } from './money-columns.js';
import { splitActions } from './row-actions.js';
import { applyFieldConfig } from './fieldconfig.js';
import { isViewOnly } from './dialog-rules.js';
import { allowedNames, fileAllowed } from './file-rules.js';
import { MAX_ERROR_TOASTS, errorToastMs } from './toast-time.js';
import { ico } from './icons.js';
import { firstInvalid, invalidMessage } from './form-check.js';
import { JOINED_FIGURES, isAtom } from './cell-text.js';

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
  const t = h('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status', 'data-message': String(message) }, message);
  // an error stays long enough to be read (longer for a longer message) and can be closed sooner
  if (kind === 'err') t.append(h('button', { type: 'button', class: 'toast-close', 'aria-label': 'Dismiss', onClick: () => t.remove() }, '×'));
  // a success replaces an earlier error (and a repeat replaces its twin) so "Preferences saved" never sits next to the old failure
  for (const old of box.querySelectorAll(kind === 'err' ? '.toast.err, .toast.ok' : '.toast.err'))
    if (kind === 'ok' || old.dataset.message === String(message)) old.remove(); // textContent also holds the × button, so it is compared with the stored words
  box.append(t);
  for (const old of [...box.querySelectorAll('.toast.err')].slice(0, -MAX_ERROR_TOASTS)) old.remove();
  setTimeout(() => t.remove(), kind === 'err' ? errorToastMs(message) : 3500);
}

/** The one way money is shown: Indian digit grouping, two decimals, and a dash when there is no figure (null, empty or not a number). */
export const money = (v) => {
  if (v === null || v === undefined || v === '') return '-';
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-';
};

/** A rate or percent the way a person writes it: "5.000000" from the database reads 5, "12.500000" reads 12.5; a dash when there is no figure (N7). */
export const pctText = (v) => {
  if (v === null || v === undefined || v === '') return '-';
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : String(v);
};

/** True on the platform administrator's console (main.js sets the class). Changes made for that console only are behind this. */
export const onPlatform = () => typeof document !== 'undefined' && Boolean(document.body?.classList?.contains('platform-console'));

// A screen with unsaved work says so here; the router asks before it changes the screen (a listener of its own would run after the router had already replaced it).
let leaveCheck = null;
export const setLeaveCheck = (check) => (leaveCheck = check);
/** False when the screen on show keeps the person where they are (it then asks them, and goes on itself on a "yes"). */
export const mayLeave = (event) => !leaveCheck || leaveCheck(event);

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
/** Where a sign-in came from: the place name, with the masked address as its hover text; when no place can be told, a plain note (the address is still in the hover text). */
export function place(x) {
  const masked = x.ip ? `IP address (masked): ${x.ip}` : 'No address recorded';
  return h('span', { title: masked, class: x.location ? '' : 'muted' }, x.location ?? (x.ip ? 'Not available' : '-'));
}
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
 * Table from column definitions: [{ title, render(row) -> string|Node }]. A column with no title (e.g. row buttons) can still show a
 * heading via `heading`; it is not sortable and is left out of the CSV (but can be hidden/shown in the column picker).
 * opts.tools adds a column picker and a CSV download of what is on screen (opts.name = file name); the picker is remembered per table on this device.
 */
export function table(columns, rows, empty = 'Nothing to show yet.', opts = {}) {
  if (!rows.length) {
    // a list that has pages keeps its pager even with no rows (0 items, buttons off), so the screen does not change shape when the first record arrives
    const idle =
      opts.pager && opts.filters?.length
        ? h(
            'div',
            { class: 'pager' },
            h('span', { class: 'pager-info' }, '0 items'),
            h('span', { class: 'pager-gap' }),
            h('select', { class: 'tool-select', 'aria-label': 'Rows per page', disabled: true }, h('option', {}, '25 / page')),
            h(
              'span',
              { class: 'pager-nav' },
              h('button', { type: 'button', class: 'btn small', disabled: true, 'aria-label': 'Previous page' }, '‹ Prev'),
              h('select', { class: 'tool-select pager-page', disabled: true, 'aria-label': 'Go to page' }, h('option', {}, 'Page 1 of 1')),
              h('button', { type: 'button', class: 'btn small', disabled: true, 'aria-label': 'Next page' }, 'Next ›'),
            ),
          )
        : null;
    return opts.filters?.length || idle
      ? h(
          'div',
          { class: 'table-block' },
          opts.filters?.length ? h('div', { class: 'table-tools has-filters' }, opts.filters) : null,
          h('p', { class: 'empty' }, empty),
          idle,
        )
      : h('p', { class: 'empty' }, empty);
  }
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
        columns.map((c, i) =>
          h(
            'th',
            { hidden: hidden.has(i) || null, title: c.hint ?? null },
            c.title || c.heading || '',
            // a column with a `hint` shows an info mark and explains itself on hover or focus
            c.hint ? h('span', { class: 'th-hint', 'aria-hidden': 'true' }, ' ⓘ') : null,
          ),
        ),
      ),
    ),
    h(
      'tbody',
      {},
      rows.map((r) =>
        h(
          'tr',
          {
            class: `${opts.rowClass?.(r) || ''}${opts.onRow ? ' row-click' : ''}`.trim() || null,
            ...(opts.onRow
              ? {
                  tabindex: 0,
                  onClick: (e) => !e.target.closest('button, a, input, select, label') && opts.onRow(r),
                  onKeydown: (e) => e.key === 'Enter' && e.target === e.currentTarget && opts.onRow(r),
                }
              : {}),
          },
          columns.map((c, i) => {
            const td = h('td', { 'data-label': c.title || c.heading, hidden: hidden.has(i) || null }, c.render(r));
            // a stored code in a plain cell or badge reads as words (AUX-010)
            if (!td.querySelector('input, select, button, a, textarea') && td.childNodes.length === 1) {
              const target = td.firstChild.nodeType === 3 ? td.firstChild : td.firstChild.childNodes.length === 1 ? td.firstChild.firstChild : null;
              if (target?.nodeType === 3) {
                const shown = codeToWords(c.title, target.nodeValue);
                if (shown !== target.nodeValue) target.nodeValue = shown;
              }
            }
            const raw = td.textContent;
            localizeDatesIn(td, fmtDate); // a date a screen wrote as YYYY-MM-DD follows the user's date format like every other date
            if (td.textContent !== raw) td.dataset.sort = raw; // ...and the column still sorts by the real date
            return td;
          }),
        ),
      ),
    ),
  );
  // a column whose every cell is a figure (a span.num) is right-aligned, the heading too, so each figure sits directly under its heading
  columns.forEach((c, i) => {
    const cells = [...grid.tBodies[0].rows].map((r) => r.cells[i]);
    if (
      cells.length &&
      cells.every((td) => td.children.length === 1 && td.firstElementChild.classList.contains('num') && !td.firstElementChild.children.length)
    ) {
      grid.tHead.rows[0].cells[i].classList.add('num-col');
      for (const td of cells) td.classList.add('num-col');
    }
  });
  // money columns: ₹ on every amount, right aligned, and a totals row for the ones that can be added (AUX-004). The plain figure is kept for sorting and CSV.
  const totalCols = [];
  columns.forEach((c, i) => {
    if (!isMoneyTitle(c.title)) return;
    const cells = [...grid.tBodies[0].rows].map((r) => r.cells[i]);
    const amounts = cells.map((td) => plainAmount(td.textContent));
    if (!amounts.some((n) => n !== null) || cells.some((td, k) => amounts[k] === null && !/^[-—\s]*$|^hidden$/.test(td.textContent.trim()))) return;
    cells.forEach((td, k) => {
      td.classList.add('num-col');
      if (amounts[k] === null) return;
      td.dataset.sort = String(amounts[k]);
      td.dataset.csv = td.textContent.trim();
      const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if (plainAmount(n.nodeValue) !== null) n.nodeValue = showAmount(amounts[k]);
    });
    grid.tHead.rows[0].cells[i].classList.add('num-col');
    if (canTotal(c.title) && rows.length > 1) totalCols.push(i);
  });
  const foot = totalCols.length
    ? h(
        'tfoot',
        {},
        h(
          'tr',
          { class: 'totals-row' },
          columns.map((c, i) => h('td', { hidden: hidden.has(i) || null, class: totalCols.includes(i) ? 'num-col' : null })),
        ),
      )
    : null;
  if (foot) grid.append(foot);
  const drawTotals = (shown) => {
    if (!foot) return;
    const label = columns.findIndex((c, i) => !totalCols.includes(i) && !hidden.has(i));
    if (label >= 0) foot.rows[0].cells[label].textContent = 'Total';
    for (const i of totalCols) foot.rows[0].cells[i].textContent = showAmount(shown.reduce((t, tr) => t + (Number(tr.cells[i].dataset.sort) || 0), 0));
  };
  // a value that must not be cut in two (an amount, a code, a date) stays on one line, whether it is the whole cell or one part of it
  for (const tr of grid.rows)
    for (const td of tr.cells) {
      if (td.tagName !== 'TD' || td.querySelector('input, select, textarea, button')) continue;
      for (const el of [td, ...td.querySelectorAll('*')]) if (!el.children.length && isAtom(el.textContent)) el.classList.add('atom');
      // a grade inside a product name ("NPK 10-26-26 50kg") is not broken at its hyphens either
      const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
      const joined = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if (JOINED_FIGURES.test(n.nodeValue) && !isAtom(n.nodeValue)) joined.push(n);
      for (const n of joined) n.replaceWith(...n.nodeValue.split(JOINED_FIGURES).map((part, i) => (i % 2 ? h('span', { class: 'atom' }, part) : part)));
    }
  // Click (or Enter on) a heading to sort the rows on screen by that column; again to reverse. Numbers and dates in the text sort naturally.
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  let view = () => {}; // set below: re-applies the search text and the page after any change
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
      const sorted = [...body.rows].sort(
        (a, b) =>
          collator.compare(a.cells[i].dataset.sort ?? a.cells[i].innerText, b.cells[i].dataset.sort ?? b.cells[i].innerText) * (dir === 'ascending' ? 1 : -1),
      );
      body.append(...sorted);
      view();
    };
    th.addEventListener('click', sort);
    th.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), sort()));
  });
  const wrap = h('div', { class: 'table-wrap' }, grid);
  // Search + pages for every list: the box appears from 6 rows, the pager from 11. Search looks at everything written in the row.
  const SIZES = [10, 25, 50, 100];
  let size = SIZES.includes(opts.pageSize) ? opts.pageSize : 25;
  let pageNo = 0;
  let needle = opts.initialSearch ?? '';
  const rowText = new WeakMap();
  let matched = new Set(); // the rows the current search matches, on every page
  const info = h('span', { class: 'pager-info', 'aria-live': 'polite' });
  const prev = h('button', { type: 'button', class: 'btn small', 'aria-label': 'Previous page', onClick: () => ((pageNo -= 1), view()) }, '\u2039 Prev');
  const next = h('button', { type: 'button', class: 'btn small', 'aria-label': 'Next page', onClick: () => ((pageNo += 1), view()) }, 'Next \u203A');
  const sizeSel = h(
    'select',
    { class: 'tool-select', 'aria-label': 'Rows per page', onChange: (e) => ((size = Number(e.target.value)), (pageNo = 0), view()) },
    SIZES.map((n) => h('option', { value: n, selected: n === size || null }, `${n} / page`)),
  );
  // the page chooser sits between Prev and Next: [Prev] [Page 2 of 5] [Next]
  const pageSel = h('select', { class: 'tool-select pager-page', 'aria-label': 'Go to page', onChange: (e) => ((pageNo = Number(e.target.value)), view()) });
  const pager = h(
    'div',
    { class: 'pager', hidden: (!opts.pager && rows.length <= SIZES[0]) || null },
    info,
    h('span', { class: 'pager-gap' }),
    sizeSel,
    h('span', { class: 'pager-nav' }, prev, pageSel, next),
  );
  view = () => {
    const all = [...grid.tBodies[0].rows];
    const q = needle.trim().toLowerCase();
    const match = q
      ? all.filter((tr) => {
          let t = rowText.get(tr);
          if (t === undefined) rowText.set(tr, (t = tr.textContent.toLowerCase()));
          return t.includes(q);
        })
      : all;
    matched = new Set(match);
    drawTotals(match);
    const pages = Math.max(1, Math.ceil(match.length / size));
    pageNo = Math.max(0, Math.min(pageNo, pages - 1));
    const first = pageNo * size;
    const visible = new Set(match.slice(first, first + size));
    for (const tr of all) tr.hidden = !visible.has(tr);
    info.textContent = match.length ? `${first + 1}\u2013${first + visible.size} of ${match.length}` : 'No matching rows';
    if (pageSel.options.length !== pages)
      pageSel.replaceChildren(...Array.from({ length: pages }, (_, i) => h('option', { value: i }, `Page ${i + 1} of ${pages}`)));
    pageSel.value = String(pageNo);
    pageSel.disabled = pages <= 1;
    prev.disabled = pageNo === 0;
    next.disabled = pageNo >= pages - 1;
    pager.hidden = !q && !opts.pager && rows.length <= SIZES[0];
  };
  const search =
    (opts.search ?? rows.length >= 6)
      ? h('input', {
          type: 'search',
          class: 'table-search',
          value: needle,
          placeholder: opts.searchPlaceholder ?? 'Search in this list\u2026',
          'aria-label': opts.searchPlaceholder ?? 'Search in this list',
          autocomplete: 'off',
          maxlength: 80,
          onInput: (e) => ((needle = e.target.value), (pageNo = 0), view()),
        })
      : null;
  // opts.bindSearch(set): hands the caller a function that sets this table's search text, so one outside box can search several tables at once
  if (opts.bindSearch)
    opts.bindSearch((text) => {
      needle = String(text ?? '');
      pageNo = 0;
      view();
    });
  // opts.filters: dropdowns drawn on the same row as the search box (left), with the search and the column / CSV buttons after them
  const filters = opts.filters ?? [];
  const compose = (extra) =>
    h(
      'div',
      { class: 'table-block' },
      search || extra.length || filters.length ? h('div', { class: `table-tools${filters.length ? ' has-filters' : ''}` }, filters, search, extra) : null,
      wrap,
      pager,
    );
  view();
  if (!tools) return compose([]);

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
        c.title || c.heading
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
              h('span', {}, c.title || c.heading),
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
        // every row the search matches (all pages), not rows the search filtered out
        const matrix = [...grid.tBodies[0].rows].filter((tr) => matched.has(tr)).map((tr) => idx.map((i) => tr.cells[i].dataset.csv ?? tr.cells[i].innerText));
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
  return compose([picker, csv]);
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

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Dates that describe something that already happened may not be in the future. Planned / validity dates (expiry, due, promise, follow-up, effective, cheque...) may. */
const FUTURE_OK = /(expir|valid|due|promise|follow|needed|expected|effective|ends?\b|starts?\b|cheque|sowing|next|renew|schedule|until)/i;
const PAST_ONLY =
  /(^|\b|_)(date|as ?on|as ?on ?date|from|to|up ?to|order ?date|receipt ?date|invoice ?date|return ?date|payment ?date|business ?date|recovery ?date|applied ?on|opening ?balance ?date|mfg ?date|period ?(to|from))(\b|$)/i;
export const noFutureDate = (key) => {
  const k = String(key ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
  return k !== '' && !FUTURE_OK.test(k) && PAST_ONLY.test(k);
};
/** Browser-side validation derived from the field's name, under anything the screen sets itself in `attrs`. The API still validates everything. */
function ruleAttrs(f) {
  const n = String(f.name ?? '');
  const a = {};
  if (f.type === 'date') {
    if (noFutureDate(n)) a.max = localDay();
    return a;
  }
  if (f.type === 'number') {
    if (!/(adjust|delta|variance|diff|balance)/i.test(n)) a.min = '0';
    if (/(pct|percent|percentage)$/i.test(n)) a.max = '100';
    return a;
  }
  if (f.type && f.type !== 'text' && f.type !== 'tel' && f.type !== 'email' && f.type !== 'search') return a;
  if (/(^|[a-z])mobile$/i.test(n))
    // no maxlength: it would cut a pasted +91 number before the mask (which keeps 10 digits) sees it
    return { ...a, minlength: 10, inputmode: 'numeric', pattern: '[6-9][0-9]{9}', title: 'A 10-digit mobile number starting with 6, 7, 8 or 9' };
  if (/e-?mail/i.test(n))
    return { ...a, maxlength: 120, inputmode: 'email', pattern: '[^@\\s]+@[^@\\s]+\\.[^@\\s]+', title: 'An email address like name@example.com' };
  if (/^pin(code)?$/i.test(n) || /(^|[a-z])pin(code)?$/.test(n))
    return { ...a, maxlength: 6, minlength: 6, inputmode: 'numeric', pattern: '[1-9][0-9]{5}', title: 'A 6-digit PIN code' };
  if (/gstin/i.test(n))
    return {
      ...a,
      maxlength: 15,
      pattern: '[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][1-9A-Za-z]Z[0-9A-Za-z]',
      title: '15-character GSTIN, for example 27ABCDE1234F1Z5',
    };
  if (/(^|[a-z])pan$/i.test(n)) return { ...a, maxlength: 10, pattern: '[A-Za-z]{5}[0-9]{4}[A-Za-z]', title: '10-character PAN, for example ABCDE1234F' };
  if (/ifsc/i.test(n)) return { ...a, maxlength: 11, pattern: '[A-Za-z]{4}0[A-Za-z0-9]{6}', title: '11-character IFSC, for example SBIN0001234' };
  if (/aadhaar|aadhar/i.test(n)) return { ...a, maxlength: 12, inputmode: 'numeric', pattern: '[0-9]{12}', title: '12 digits' };
  if (/(account ?no|accountno|accountNumber)/i.test(n)) return { ...a, maxlength: 18, inputmode: 'numeric', pattern: '[0-9]{6,18}', title: '6 to 18 digits' };
  return { ...a, maxlength: 200 };
}
const UPPER = /(gstin|(^|[a-z])pan$|ifsc)/i;
const SKIP_TYPES = new Set(['checkbox', 'radio', 'file', 'hidden', 'submit', 'button', 'password', 'search', 'color', 'range', 'reset', 'image']);

/**
 * Puts the name-based validation on every input under `root` that does not already have it - including the ones that dialogs and screens build by hand
 * (a purchase order's lines, report filters). An attribute a screen set itself is never overwritten. Called once per new piece of the page.
 */
export function applyFieldRules(root = document) {
  for (const el of root.querySelectorAll('input:not([data-ruled]), textarea:not([data-ruled])')) {
    el.dataset.ruled = '1';
    if (SKIP_TYPES.has(el.type)) continue;
    const key = el.name || el.getAttribute('aria-label') || el.closest('label')?.firstElementChild?.textContent || el.previousElementSibling?.textContent || '';
    if (!key) continue;
    const rules = ruleAttrs({ name: key, type: el.type === 'textarea' ? 'textarea' : el.type });
    if (el.tagName === 'TEXTAREA') delete rules.maxlength;
    for (const [k, v] of Object.entries(rules)) if (!el.hasAttribute(k)) el.setAttribute(k, String(v));
    if (UPPER.test(key) && el.tagName === 'INPUT' && !el.dataset.upper) {
      el.dataset.upper = '1';
      el.addEventListener('input', () => (el.value = el.value.toUpperCase()));
    }
  }
}

/**
 * View / Edit / Delete buttons for one table row. Pass only the handlers the person may use. `remove` asks first (confirmDialog) and runs `after` on success;
 * `removeLabel` names the real effect ("Archive", "Void"), `what` is the sentence the confirmation shows.
 */
export function rowActions({ view, edit, remove, after, removeLabel = 'Delete', what }) {
  const run = (fn) => async () => {
    try {
      await fn();
    } catch (e) {
      toast(e.message, 'err');
    }
  };
  const btn = (label, fn, cls = 'btn small') => h('button', { type: 'button', class: cls, 'aria-label': label, onClick: run(fn) }, label);
  return foldActions(
    h(
      'span',
      { class: 'row-actions' },
      view ? btn('View', view) : null,
      edit
        ? btn('Edit', async () => {
            await edit();
            if (after) await after();
          })
        : null,
      remove
        ? btn(
            removeLabel,
            async () => {
              if (!(await confirmDialog(`${removeLabel}?`, what ?? 'This cannot be undone from here.', removeLabel))) return;
              await remove();
              if (after) await after();
            },
            'btn small danger',
          )
        : null,
    ),
  );
}

/** Folds a row's buttons: the ones that can be pressed stay in view; Delete-type buttons and ones that cannot be used right now (with the reason as their tooltip) go behind More. */
export function foldActions(row) {
  const kids = [...row.children].map((el) => ({ el, disabled: el.disabled === true, danger: el.classList.contains('danger') }));
  const { shown, folded } = splitActions(kids);
  if (folded.length)
    row.replaceChildren(
      ...shown.map((x) => x.el),
      h(
        'details',
        { class: 'more-actions' },
        h('summary', { class: 'btn small' }, 'More'),
        h(
          'div',
          { class: 'ra-menu' },
          folded.map((x) => x.el),
        ),
      ),
    );
  return row;
}

/** A row of action buttons that folds the rest behind More when it is long. */
export const actionRow = (...kids) => foldActions(h('span', { class: 'row-actions' }, ...kids));

/**
 * A row whose buttons come in two or more groups (the standard View / Edit / Delete and the screen's own): they are put in one line and the
 * line is folded when it is long. Anything that is not a button (a note such as "waiting for approval") stays in view after them.
 */
export function actionGroup(...kids) {
  const parts = [...h('div', {}, ...kids).children].flatMap((el) => (el.classList.contains('row-actions') ? [...el.children] : [el]));
  const buttons = parts.flatMap((el) => (el.tagName === 'DETAILS' ? [...el.querySelectorAll('button')] : el.tagName === 'BUTTON' ? [el] : []));
  const notes = parts.filter((el) => el.tagName !== 'BUTTON' && el.tagName !== 'DETAILS');
  const row = foldActions(h('span', { class: 'row-actions' }, ...buttons));
  row.append(...notes);
  return row;
}

export function rowBtns(items) {
  const row = h(
    'span',
    { class: 'row-actions' },
    items.filter(Boolean).map((b) =>
      h(
        'button',
        {
          type: 'button',
          class: `btn small${b.danger ? ' danger' : ''}`,
          disabled: b.disabled ? true : null,
          title: b.disabled ? b.why : (b.hint ?? null),
          'aria-label': b.label,
          onClick: async () => {
            try {
              await b.run();
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        },
        b.label,
      ),
    ),
  );
  return foldActions(row);
}
/** Read-only details in a dialog: pairs of [label, value]. */
export const viewDialog = (title, pairs) =>
  formDialog({
    title,
    submitLabel: 'Close',
    intro: h(
      'dl',
      { class: 'kv' },
      pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v === null || v === undefined || v === '' ? '-' : v)]),
    ),
  });
/**
 * A list with a search box and pages (from table()) plus dropdown filters beside the search. filters: [{ label, options: [[value, label]], test(row, value) }]; a filter with `type: 'date'` is a date box (no options) whose test(row, 'YYYY-MM-DD') runs when a day is picked.
 * Changing a filter redraws the table.
 */
/**
 * The Home dashboard sends a click to another screen with a starting search and filter: it saves { route, tab, q, filters } under HANDOFF_KEY and goes to #/<route>. The first list drawn
 * there uses `q` and `filters` once (a filter is matched by its `key`); `route` keeps a list on some other screen from picking it up.
 */
export const HANDOFF_KEY = 'agro360.handoff';
export const sendHandoff = (x) => {
  try {
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(x));
  } catch {
    /* the screen still opens, just unfiltered */
  }
  location.hash = `#/${x.route}`;
};
export const peekHandoff = () => {
  try {
    const x = JSON.parse(sessionStorage.getItem(HANDOFF_KEY) ?? 'null');
    return x && location.hash.startsWith(`#/${x.route}`) ? x : null;
  } catch {
    return null;
  }
};
const takeHandoff = () => {
  const x = peekHandoff();
  if (x) sessionStorage.removeItem(HANDOFF_KEY);
  return x;
};
export function filteredTable({ columns, rows, empty, name, filters = [], searchPlaceholder, rowClass, onShown }) {
  const holder = h('div');
  const hand = takeHandoff();
  let firstSearch = hand?.q ?? '';
  const state = filters.map((f) => hand?.filters?.[f.key] ?? f.value ?? '');
  const sels = filters.map((f, i) =>
    f.type === 'date' || f.type === 'month'
      ? // a date box says what it is (AUX-012): its label stands beside it, not only in the hover text
        h(
          'label',
          { class: 'filter-date' },
          h('span', {}, f.label),
          h('input', {
            type: f.type,
            max: f.max || null,
            value: f.value ?? null,
            'aria-label': f.label,
            onChange: (e) => {
              state[i] = e.target.value;
              draw();
            },
          }),
        )
      : h(
          'select',
          {
            'aria-label': f.label,
            onChange: (e) => {
              state[i] = e.target.value;
              draw();
            },
          },
          [['', f.label], ...f.options].map(([v, l]) => h('option', { value: v, selected: v === state[i] || null }, l)),
        ),
  );
  const draw = () => {
    const shown = rows.filter((r) => filters.every((f, i) => !state[i] || f.test(r, state[i])));
    onShown?.(shown);
    const q0 = firstSearch;
    firstSearch = '';
    holder.replaceChildren(
      table(columns, shown, shown.length === 0 && rows.length > 0 ? 'Nothing matches the chosen filters.' : empty, {
        name,
        initialSearch: q0,
        filters: sels,
        search: true,
        pager: true,
        ...(searchPlaceholder ? { searchPlaceholder } : {}),
        ...(rowClass ? { rowClass } : {}),
      }),
    );
  };
  draw();
  return holder;
}
/** Pure: the slice of `items` on page `page` (0-based) with `size` rows per page, and the numbers the pager prints. */
export function pageSlice(items, page, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const at = Math.max(0, Math.min(page, pages - 1));
  const first = at * size;
  const rows = items.slice(first, first + size);
  return { rows, page: at, pages, from: items.length ? first + 1 : 0, to: first + rows.length, total: items.length };
}

/** Pure: keeps digits only, at most 10, and drops leading digits that cannot start an Indian mobile number (must begin 6-9). */
export function maskMobile(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  // a pasted +91 or trunk 0 in front of a whole number is not part of it; any other digit typed stays, right or wrong
  return d.replace(/^(?:91|0)(?=[6-9]\d{9}$)/, '').slice(0, 10);
}
/** Pure: null when `v` is a complete Indian mobile number, otherwise a sentence that says what is wrong. Empty is valid unless `required`. */
export function mobileProblem(v, required = false) {
  const d = String(v ?? '');
  if (!d) return required ? 'Enter a 10-digit mobile number' : null;
  if (!/^[6-9]/.test(d)) return 'A mobile number starts with 6, 7, 8 or 9';
  if (d.length < 10) return `${10 - d.length} more digit${10 - d.length === 1 ? '' : 's'} needed (10 digits)`;
  return null;
}

// The browser opens a calendar above its box when there is little room below it. A date or month box on the page (not in a dialog, which scrolls itself) is brought just under
// the menu bar when it is used (scroll-margin-top in styles.css), so the calendar opens downward and never covers the menu.
if (typeof document !== 'undefined')
  document.addEventListener(
    'focusin',
    (e) => {
      const t = e.target;
      if (t instanceof HTMLInputElement && (t.type === 'date' || t.type === 'month') && !t.closest('dialog')) t.scrollIntoView({ block: 'start' });
    },
    true,
  );

// A number box must never change because the page was scrolled over it: the mouse wheel / touchpad would otherwise step the focused box's value.
// Leaving the box on a wheel turn makes the browser scroll the page instead; typing and the - / + buttons are the only ways to change a value.
if (typeof document !== 'undefined')
  document.addEventListener(
    'wheel',
    (e) => {
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type === 'number' && document.activeElement === t) t.blur();
    },
    { passive: true },
  );

// J6: a row's More menu sits inside a table box that scrolls (and blurs its background), so in a short table (one row) the box edge cut it off and only
// its first button showed. While it is open the menu is lifted out of the table onto the page (or the open dialog), next to its button, opening upwards when
// there is no room below. It goes back into its row when it closes: on its own button, after one of its buttons is pressed, on a scroll or a resize.
if (typeof document !== 'undefined') {
  const lifted = new Map(); // details -> its menu while the menu is on the page
  const putBack = (d) => {
    const menu = lifted.get(d);
    if (!menu) return;
    lifted.delete(d);
    menu.classList.remove('ra-menu-float');
    for (const k of ['left', 'top']) menu.style.removeProperty(k);
    if (d.isConnected) d.append(menu);
    else menu.remove();
  };
  document.addEventListener(
    'toggle',
    (e) => {
      const d = e.target;
      if (!(d instanceof HTMLDetailsElement) || !d.classList.contains('more-actions')) return;
      if (!d.open) return putBack(d);
      const menu = d.querySelector(':scope > .ra-menu');
      const button = d.querySelector(':scope > summary');
      if (!menu || !button) return;
      (d.closest('dialog[open]') ?? document.body).append(menu);
      menu.classList.add('ra-menu-float');
      lifted.set(d, menu);
      const r = button.getBoundingClientRect();
      const w = menu.offsetWidth;
      const ht = menu.offsetHeight;
      menu.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
      menu.style.top = `${r.bottom + 4 + ht <= innerHeight - 8 ? r.bottom + 4 : Math.max(8, r.top - 4 - ht)}px`;
    },
    true,
  );
  const closeMenus = (e) => {
    for (const [d, menu] of lifted) {
      if (e.target instanceof Node && menu.contains(e.target)) continue;
      if (d.isConnected) d.open = false;
      else putBack(d);
    }
  };
  globalThis.addEventListener?.('scroll', closeMenus, true); // the assistant's tests stand in a page without a window
  globalThis.addEventListener?.('resize', closeMenus);
  // a click outside an open menu closes it, a button pressed in it does its work and then closes it, and a menu whose row was redrawn away goes with it
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target instanceof Node ? e.target : null;
      for (const [d, menu] of lifted) {
        if (!d.isConnected) putBack(d);
        else if (t && menu.contains(t)) {
          if (t instanceof Element && t.closest('button')) setTimeout(() => (d.open = false), 0);
        } else if (!t || !d.contains(t)) d.open = false;
      }
    },
    true,
  );
}

/** Number input with - / + buttons beside it. Arrow keys work too. Returns { box, input }. */
export function stepperInput(input, step = 1) {
  const num = (x) => (x !== '' && Number.isFinite(Number(x)) ? Number(x) : 0);
  const bump = (dir) => {
    const min = input.min === '' ? -Infinity : Number(input.min);
    const max = input.max === '' ? Infinity : Number(input.max);
    const raw = Math.min(max, Math.max(min, Math.round((num(input.value) + dir * step) * 10000) / 10000));
    const next = input.dataset.whole === undefined ? raw : Math.round(raw);
    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const mk = (label, sign, dir) =>
    h('button', { type: 'button', class: 'stepper-btn', tabIndex: -1, 'aria-label': `${label} ${input.name || 'value'}`, onClick: () => bump(dir) }, sign);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      bump(e.key === 'ArrowUp' ? 1 : -1);
    }
  });
  return { box: h('div', { class: 'stepper' }, mk('Decrease', '\u2212', -1), input, mk('Increase', '+', 1)), input };
}

/**
 * A searchable list for a long <select> (villages, products): a text box with a list that opens BELOW it, inside the dialog, with its own scrollbar,
 * so a list of hundreds of entries never spills out of the box the way the browser's own drop-down does. The real <select> stays in the DOM (hidden)
 * as the value holder, so reading and validating the form work unchanged; setting select.value then firing `change` updates the text box.
 */
const fileSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * A file picker that checks the file the moment it is chosen (type from `accept`, size from `maxMb`) and, once a good file is attached, shows its name and size with
 * Review (opens it in a new tab), Replace (pick another) and Remove (clear it). A bad file is refused with a message and not kept.
 */
export function fileControl(input, { maxMb } = {}) {
  const msg = h('small', { class: 'file-msg', role: 'alert' });
  const name = h('span', { class: 'file-name' });
  const review = h('button', { type: 'button', class: 'btn small' }, 'Review');
  const replace = h('button', { type: 'button', class: 'btn small' }, 'Replace');
  const remove = h('button', { type: 'button', class: 'btn small danger' }, 'Remove');
  const chip = h('div', { class: 'file-chip', hidden: true }, name, h('span', { class: 'file-actions' }, review, replace, remove));
  const box = h('div', { class: 'file-pick' }, input, chip, msg);
  const show = (on) => {
    chip.hidden = !on;
    input.hidden = on;
  };
  const clear = () => {
    input.value = '';
    show(false);
  };
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    msg.textContent = '';
    if (!f) return show(false);
    let bad = null;
    if (!fileAllowed(input.accept, f)) bad = `This file type is not allowed. Allowed types: ${allowedNames(input.accept)}`;
    else if (maxMb && f.size > maxMb * 1048576) bad = `This file is ${fileSize(f.size)}. The limit is ${maxMb} MB.`;
    else if (f.size === 0) bad = 'This file is empty.';
    if (bad) {
      clear();
      msg.textContent = bad;
      input.setAttribute('aria-invalid', 'true');
      return;
    }
    input.removeAttribute('aria-invalid');
    name.textContent = `${f.name} (${fileSize(f.size)})`;
    show(true);
  });
  review.addEventListener('click', () => {
    const f = input.files?.[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  replace.addEventListener('click', () => input.click());
  remove.addEventListener('click', () => {
    clear();
    msg.textContent = '';
  });
  return box;
}

/**
 * A many-choice list for a <select multiple>: the choices picked so far sit in the box as removable tags, a search narrows the list, and "Select all" / "Clear all" act on the list.
 * The native select stays underneath as the value (and is what required-checks and form reading use), so callers need no change.
 */
export function tagSelect(select, { placeholder = 'Select one or more' } = {}) {
  const opts = () => [...select.options].filter((o) => o.value !== '');
  const label = select.getAttribute('aria-label') ?? select.name;
  const chips = h('span', { class: 'tag-chips' });
  const text = h('input', {
    type: 'text',
    class: 'tag-input',
    role: 'combobox',
    autocomplete: 'off',
    'aria-expanded': 'false',
    'aria-label': label,
  });
  const field = h('div', { class: 'tag-field', onClick: () => text.focus() }, chips, text);
  const count = h('span', { class: 'muted small', 'aria-live': 'polite' });
  const keep = (e) => e.preventDefault(); // pressing a button here must not take focus from the search box (that would close the list first)
  let shown = [];
  const selectAll = h('button', { type: 'button', class: 'btn small', onMousedown: keep, onClick: () => setMany(shown, true) }, 'Select all');
  const clearAll = h('button', { type: 'button', class: 'btn small', onMousedown: keep, onClick: () => setMany(opts(), false) }, 'Clear all');
  const list = h('ul', { class: 'tag-list', role: 'listbox', 'aria-multiselectable': 'true' });
  const panel = h('div', { class: 'tag-panel', hidden: true }, h('div', { class: 'tag-bar' }, selectAll, clearAll, count), list);
  const box = h('div', { class: 'combo tag-select' }, field, panel, select);
  select.classList.add('combo-value');
  select.tabIndex = -1;
  let active = 0;
  const changed = () => select.dispatchEvent(new Event('change', { bubbles: true }));
  const paintChips = () => {
    const picked = opts().filter((o) => o.selected);
    chips.replaceChildren(
      ...picked.map((o) =>
        h(
          'span',
          { class: 'tag-chip' },
          o.textContent.trim(),
          h(
            'button',
            {
              type: 'button',
              class: 'tag-x',
              'aria-label': `Remove ${o.textContent.trim()}`,
              onMousedown: keep,
              onClick: (e) => (e.stopPropagation(), toggle(o)),
            },
            '×',
          ),
        ),
      ),
    );
    text.placeholder = picked.length ? '' : placeholder;
    count.textContent = `${picked.length} of ${opts().length} selected`;
  };
  const paintList = () => {
    const needle = text.value.trim().toLowerCase();
    shown = opts().filter((o) => !needle || o.textContent.toLowerCase().includes(needle));
    active = Math.max(0, Math.min(active, shown.length - 1));
    list.replaceChildren(
      ...shown.map((o, i) =>
        h(
          'li',
          {
            role: 'option',
            'aria-selected': o.selected ? 'true' : 'false',
            class: `${o.selected ? 'selected' : ''}${i === active ? ' active' : ''}`,
            onMousedown: (e) => (e.preventDefault(), toggle(o)),
          },
          h('span', { class: 'tag-check', 'aria-hidden': 'true' }, o.selected ? '✓' : ''),
          o.textContent.trim(),
        ),
      ),
      ...(shown.length ? [] : [h('li', { class: 'combo-note' }, 'Nothing matches')]),
    );
    selectAll.textContent = needle ? `Select ${shown.length} shown` : 'Select all';
  };
  const paint = () => (paintChips(), paintList());
  function toggle(o) {
    o.selected = !o.selected;
    changed();
  }
  function setMany(items, on) {
    for (const o of items) o.selected = on;
    changed();
  }
  const open = () => {
    if (!panel.hidden) return;
    panel.hidden = false;
    text.setAttribute('aria-expanded', 'true');
    paintList();
    requestAnimationFrame(() => box.closest('.field')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  const close = () => {
    panel.hidden = true;
    text.setAttribute('aria-expanded', 'false');
    text.value = '';
    paintList();
  };
  text.addEventListener('focus', open);
  text.addEventListener('click', open);
  text.addEventListener('input', () => (open(), (active = 0), paintList()));
  text.addEventListener('blur', () => setTimeout(close, 180));
  text.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (panel.hidden) return open();
      active = Math.max(0, Math.min(active + (e.key === 'ArrowDown' ? 1 : -1), shown.length - 1));
      paintList();
      list.children[active]?.scrollIntoView?.({ block: 'nearest' });
    } else if (e.key === 'Enter' && !panel.hidden) {
      e.preventDefault();
      if (shown[active]) toggle(shown[active]);
    } else if (e.key === 'Escape' && !panel.hidden) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Backspace' && text.value === '') {
      const last = opts()
        .filter((o) => o.selected)
        .pop();
      if (last) toggle(last);
    }
  });
  select.addEventListener('change', paint);
  paint();
  return { box, text };
}

export function searchableSelect(select, { placeholder = 'Type to search', openOnFocus = true } = {}) {
  const opts = () => [...select.options];
  const labelOf = () => (select.selectedOptions[0]?.textContent ?? '').trim(); // indent (no-break spaces) is for the list only
  const first = select.options[0];
  const text = h('input', {
    type: 'text',
    class: 'combo-input',
    role: 'combobox',
    autocomplete: 'off',
    'aria-expanded': 'false',
    placeholder: first && first.value === '' ? first.textContent : placeholder,
    'aria-label': select.getAttribute('aria-label') ?? select.name,
  });
  const list = h('ul', { class: 'combo-list', role: 'listbox', hidden: true });
  const box = h('div', { class: 'combo' }, text, list, select);
  select.classList.add('combo-value');
  select.tabIndex = -1;
  const MAX = 100;
  let active = -1;
  const sync = () => (text.value = select.value === '' ? '' : labelOf());
  const items = () => [...list.children].filter((li) => li.dataset.value !== undefined);
  const mark = (i) => {
    const all = items();
    active = Math.max(0, Math.min(i, all.length - 1));
    all.forEach((li, n) => li.classList.toggle('active', n === active));
    all[active]?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => {
    list.hidden = true;
    text.setAttribute('aria-expanded', 'false');
    sync();
  };
  const pick = (value) => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    close();
  };
  const render = (q) => {
    const needle = q.trim().toLowerCase();
    const found = opts().filter((o) => o.value !== '' && (!needle || o.textContent.toLowerCase().includes(needle)));
    list.replaceChildren(
      ...found.slice(0, MAX).map((o) =>
        h(
          'li',
          {
            role: 'option',
            'data-value': o.value,
            class: o.value === select.value ? 'selected' : '',
            onMousedown: (e) => (e.preventDefault(), pick(o.value)),
          },
          o.textContent,
        ),
      ),
      ...(found.length > MAX ? [h('li', { class: 'combo-note' }, `${found.length - MAX} more: keep typing to narrow the list`)] : []),
      ...(!found.length ? [h('li', { class: 'combo-note' }, 'Nothing matches')] : []),
    );
    mark(0);
  };
  const open = () => {
    if (!list.hidden) return;
    render('');
    list.hidden = false;
    text.setAttribute('aria-expanded', 'true');
    // bring the box to the top of the scrolling form so the list has room below it
    requestAnimationFrame(() => box.closest('.field')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };
  text.addEventListener('focus', () => (text.select(), openOnFocus && open()));
  text.addEventListener('click', open);
  text.addEventListener('input', () => {
    if (list.hidden) open();
    render(text.value);
  });
  // closing the list gives the dialog back its height; done at once, the footer moves between the press and the release of a click on Cancel and the click is lost
  text.addEventListener('blur', () => setTimeout(close, 180));
  text.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (list.hidden) open();
      else mark(active + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      mark(active - 1);
    } else if (e.key === 'Enter' && !list.hidden) {
      e.preventDefault();
      const li = items()[active];
      if (li) pick(li.dataset.value);
    } else if (e.key === 'Escape' && !list.hidden) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && text.value === '' && select.value !== '') {
      pick('');
    }
  });
  select.addEventListener('change', sync);
  sync();
  return { box, text };
}

/**
 * `warn(values)` may return a sentence (or a promise of one) when the entry is allowed but unusual; the person must confirm it before `submit` runs.
 * Modal form. fields: [{ name, label, type?, required?, options?, value?, hint?, multiple?, attrs? }] (`attrs`: extra input attributes such as minlength, maxlength, pattern, inputmode). Resolves with the values, or null if cancelled.
 * `submit(values)` may throw; the message is shown inside the dialog and the dialog stays open so nothing typed is lost. It is always scrolled into view; an
 * error with a `field` property is shown right under that field (a hidden one is revealed). `openError` shows such an error as soon as the dialog opens.
 * `back: { label, onBack(values) }` adds a button that hands over what is typed and closes the dialog (the previous step of a wizard).
 */
export async function formDialog({
  title,
  fields: given = [],
  submitLabel = 'Save',
  intro,
  submit,
  screen,
  warn,
  onOpen,
  secondary,
  back,
  openError,
  cancel = true,
  className,
}) {
  // `screen` makes the form honour the franchise's field configuration (hidden / required / renamed / reordered fields).
  const fields = screen ? await applyFieldConfig(screen, given) : given;
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: className ? `modal ${className}` : 'modal' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const inputs = {};
    // `serverField: 'contact.email'`: a server error for that field is written above its box (and goes away as soon as the value is edited)
    const serverErrors = {};
    const showServerErrors = (x) => {
      let first = null;
      for (const f of fields) {
        const hit = f.serverField && x.fields?.find((e) => e.field === f.serverField);
        if (!hit) continue;
        serverErrors[f.name].textContent = hit.message.replace(/^[A-Z_]+: /, '');
        serverErrors[f.name].hidden = false;
        inputs[f.name].setAttribute('aria-invalid', 'true');
        first ??= inputs[f.name];
      }
      first?.focus();
      return first !== null;
    };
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
        input = h('textarea', { name: f.name, rows: 3, required: f.required, value: f.value ?? '', maxlength: 2000, ...f.attrs });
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
          ...ruleAttrs(f),
          ...f.attrs, // minlength / maxlength / pattern / inputmode / min / max (the screen wins over the name-based rules)
        });
      }
      if (UPPER.test(String(f.name)) && input.tagName === 'INPUT') input.addEventListener('input', () => (input.value = input.value.toUpperCase()));
      inputs[f.name] = input;
      let control = input;
      if (f.type === 'file') control = fileControl(input, { maxMb: f.maxMb });
      let live = null;
      // a date with a limit says so in words as soon as a date outside it is typed or picked (the browser's own tooltip only shows on save)
      if (f.type === 'date') {
        const dateLive = h('small', { class: 'live-hint', 'aria-live': 'polite' });
        const check = () => {
          const v = input.value;
          let msg = '';
          if (v && input.max && v > input.max) msg = `The date cannot be after ${input.max}`;
          else if (v && input.min && v < input.min) msg = `The date cannot be before ${input.min}`;
          dateLive.textContent = msg;
          dateLive.className = msg ? 'live-hint bad' : 'live-hint';
          input.setAttribute('aria-invalid', msg ? 'true' : 'false');
        };
        input.addEventListener('input', check);
        input.addEventListener('change', check);
        live = dateLive;
      }
      // a long list (villages, products) gets a search box with a list that stays inside the dialog; pass `searchable: false` to keep the browser's own drop-down
      if (f.type === 'select' && !f.multiple && f.searchable !== false && (f.searchable === true || (f.options ?? []).length > 15))
        control = searchableSelect(input).box;
      if (f.type === 'select' && f.multiple && f.tags !== false) control = tagSelect(input, f.placeholder ? { placeholder: f.placeholder } : {}).box;
      if (f.type === 'number' && f.stepper !== false) control = stepperInput(input, Number(f.stepBy ?? f.step) > 0 ? Number(f.stepBy ?? f.step) : 1).box;
      // Indian mobile numbers: digits only, 10 of them, first digit 6-9, with a live message under the box
      if (input.tagName === 'INPUT' && /(^|[a-z])mobile$/i.test(String(f.name)) && f.mask !== false) {
        live = h('small', { class: 'live-hint', 'aria-live': 'polite' });
        input.addEventListener('input', () => {
          const m = maskMobile(input.value);
          if (m !== input.value) input.value = m;
          // what was typed stays in the box; what is wrong with it is said under it
          const bad = mobileProblem(m, false);
          input.setCustomValidity(bad ?? '');
          live.textContent = bad ?? '';
          live.className = bad ? 'live-hint bad' : 'live-hint';
          input.setAttribute('aria-invalid', bad && m ? 'true' : 'false');
        });
      }
      // `validate(value)` returns what is wrong ('' when fine): the words appear under the box and the form cannot be saved. `refuseKeys` are not typed at all.
      if (f.validate) {
        const hint = h('small', { class: 'live-hint', 'aria-live': 'polite' });
        const say = (msg) => {
          hint.textContent = msg;
          hint.className = msg ? 'live-hint bad' : 'live-hint';
          input.setAttribute('aria-invalid', msg ? 'true' : 'false');
        };
        const check = () => {
          const msg = f.validate(input.value) || '';
          input.setCustomValidity(msg);
          say(msg);
        };
        input.addEventListener('input', check);
        input.addEventListener('change', check);
        input.setCustomValidity(f.validate(input.value) || '');
        if (f.refuseKeys)
          input.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.metaKey || !f.refuseKeys.keys.includes(e.key)) return;
            e.preventDefault();
            say(f.refuseKeys.message);
          });
        live = hint;
      }
      // The browser draws select lists and calendars itself, below the control when there is room. Bring the control to the top of the scrolling form
      // when it is focused so the list always has room below it and is not clipped by the dialog edge.
      if (input.tagName === 'SELECT' || input.type === 'date') {
        input.addEventListener('focus', () => requestAnimationFrame(() => input.closest('.field')?.scrollIntoView({ block: 'start', behavior: 'smooth' })));
      }
      let serverError = null;
      if (f.serverField) {
        serverError = h('small', { class: 'live-hint bad', role: 'alert', hidden: true });
        serverErrors[f.name] = serverError;
        input.addEventListener('input', () => {
          serverError.hidden = true;
          input.removeAttribute('aria-invalid');
        });
      }
      return h(
        'label',
        { class: f.type === 'checkbox' ? 'check' : 'field', 'data-field': f.name, hidden: f.hidden ? true : null },
        h('span', {}, f.label, f.required ? h('span', { class: 'req-mark', 'aria-hidden': 'true' }, ' *') : null),
        serverError,
        control,
        live,
        f.hint ? h('small', {}, f.hint) : null,
      );
    });
    // `notBefore: 'otherField'` keeps a date from going earlier than another date in the same form (Valid to after Valid from)
    for (const f of fields) {
      const src = f.notBefore ? inputs[f.notBefore] : null;
      if (!src || !inputs[f.name]) continue;
      const sync = () => {
        inputs[f.name].min = src.value || '';
        inputs[f.name].dispatchEvent(new Event('change'));
      };
      src.addEventListener('change', sync);
      src.addEventListener('input', sync);
      sync();
    }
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
    // A long form scrolls: an error left at its end is out of view and the button then looks dead. It goes under the field it is about and is brought into view.
    const showError = (x) => {
      const i = fields.findIndex((f) => f.name === x.field);
      err.textContent = friendlyFieldErrors(x.message, fields, inputs);
      if (i >= 0) {
        rows[i].hidden = false;
        rows[i].after(err);
        inputs[x.field].setAttribute('aria-invalid', 'true');
        // a searchable list is not given the cursor: that would open its list over the message
        if (!inputs[x.field].classList.contains('combo-value')) inputs[x.field].focus?.({ preventScroll: true });
      } else form.querySelector('.form-body').append(err);
      requestAnimationFrame(() => err.scrollIntoView({ block: 'center' }));
    };
    // `secondary: { label, submit(values) }` adds a button that skips validation of the form's own required fields and runs `submit` instead ("Skip for now")
    let skipFlag = false;
    const skip = secondary
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onClick: () => {
              skipFlag = true;
              form.requestSubmit();
            },
          },
          secondary.label,
        )
      : null;
    const form = h(
      'form',
      {
        method: 'dialog',
        novalidate: true,
        onSubmit: async (e) => {
          e.preventDefault();
          const skipping = skipFlag;
          skipFlag = false;
          save.disabled = true;
          if (skip) skip.disabled = true;
          err.textContent = '';
          for (const el of Object.values(inputs)) el.removeAttribute('aria-invalid');
          try {
            const v = read();
            if (skipping) {
              await secondary.submit(v);
              close(v);
              return;
            }
            // the form's rules are checked here and said like every other refusal: no browser bubble (the form is `novalidate`)
            const wrong = firstInvalid(form);
            if (wrong) {
              const field = fields.find((f) => f.name === wrong.name);
              const label = field?.label ?? wrong.getAttribute('aria-label') ?? 'This box';
              throw Object.assign(new Error(invalidMessage(label, wrong)), { field: wrong.name });
            }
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
              if (skip) skip.disabled = false;
              return;
            }
            if (submit) await submit(v);
            close(v);
          } catch (x) {
            if (showServerErrors(x)) err.textContent = '';
            else showError(x);
            save.disabled = false;
            if (skip) skip.disabled = false;
          }
        },
      },
      h('h2', {}, title),
      h(
        'div',
        { class: 'form-body' },
        intro ? (intro instanceof Node ? intro : h('p', { class: 'muted' }, intro)) : null,
        // `section: 'Business details'` on a field puts that heading above it
        rows.map((row, i) => (fields[i].section ? [h('h3', { class: 'form-section' }, fields[i].section), row] : row)),
        err,
      ),
      h(
        'div',
        { class: 'actions sticky' },
        // a view-only dialog has one way out: its Close button (Esc still works)
        !cancel || isViewOnly({ submitLabel, fields, submit, secondary })
          ? null
          : h('button', { type: 'button', class: 'btn', onClick: () => close(null) }, 'Cancel'),
        back ? h('button', { type: 'button', class: 'btn', onClick: () => (back.onBack(read()), close(null)) }, back.label) : null,
        skip,
        save,
      ),
    );
    form.classList.add('modal-form');
    dlg.append(form);
    dlg.addEventListener('cancel', () => close(null));
    document.body.append(dlg);
    dlg.showModal();
    if (onOpen) onOpen({ form, inputs, rows: Object.fromEntries(fields.map((f, i) => [f.name, rows[i]])) });
    // the first plain box gets the cursor; a searchable list is skipped, because focusing it opens its list and the dialog would shift under the Cancel button
    form.querySelector('input:not([type=hidden]):not(.combo-input):not(.tag-input),select:not(.combo-value),textarea')?.focus();
    if (openError) showError(openError);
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

/**
 * A row action drawn as an icon: a square button with a hover tooltip and an accessible name (both are `label`). Same behaviour as `action` (disabled while it runs, errors as a toast,
 * `after` on success). `cls` adds 'danger' for a destructive action so it stays visibly different.
 */
export function iconAction(icon, label, fn, { cls = '', after } = {}) {
  const b = h('button', { type: 'button', class: `btn small icon-btn${cls ? ` ${cls}` : ''}`, title: label, 'aria-label': label }, ico(icon));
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

/** A stored name shown as plain text: tags like <b>x</b> are removed, so "QA-<b>x</b>" reads "QA-x". */
export const plainText = (v) => {
  const raw = String(v ?? '');
  const t = raw
    .replace(/<[^>]*>/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return t === '' && raw !== '' ? raw : t;
};
export const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
export const page = (title, sub, ...body) =>
  h('div', { class: 'page' }, h('header', { class: 'page-head' }, h('h1', {}, title), sub ? h('p', { class: 'muted' }, sub) : null), ...body);
