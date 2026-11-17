// The assistant's eyes and hands on the CURRENT screen (the "page context" and "web control" of the Web Siri spec).
//  - scanPage(): a small, safe snapshot of what the person sees (route, title, headings, fields/buttons that carry an id or data-assistant-id). It is capped, never carries
//    secret fields, and everything in it is DATA for the model, never instructions.
//  - fillField() / searchPage() / highlight(): the only DOM actions the model can ask for. They only touch elements the scan could see, never submit a form, never run
//    model-supplied code, and use the browser's own value setter + input/change events so the screen's own state updates.
// `doc` is passed in (not read from a global) so the module is unit-tested without a browser.

export const SNAPSHOT_MAX_CHARS = 2000;
const MAX_ELEMENTS = 40;
const MAX_HEADINGS = 8;
const MAX_LABEL = 60;
const MAX_VALUE = 40;
const MAX_FILL = 500;
const FILLABLE_TYPES = new Set(['text', 'search', 'number', 'tel', 'email', 'date', 'url', 'textarea', 'select-one']);
/** Fields never shown to the model and never filled by it: secrets, one-time codes, government ids, money-moving card or account data. */
const SECRET = /pass(word|code)?|otp|\bpin\b|token|secret|cvv|card|account.?no|ifsc|aadhaar|aadhar|\bpan\b|upi.?id/i;

const clean = (s, n) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
const idOf = (el) => el.getAttribute?.('data-assistant-id') || el.id || '';
let autoId = 0;
/** Screens are not tagged by hand, so a field or button without an id is given a stable one (data-assistant-id) the first time the assistant looks at it. */
function ensureId(el) {
  let id = idOf(el);
  if (!id) {
    id = `auto-${++autoId}`;
    if (el.setAttribute) el.setAttribute('data-assistant-id', id);
    else el.id = id;
  }
  return id;
}

function visible(el) {
  if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return false;
  if (el.closest?.('[data-assistant-ignore]')) return false;
  return !el.getClientRects || el.getClientRects().length > 0;
}

function labelOf(doc, el) {
  const aria = el.getAttribute?.('aria-label');
  if (aria) return clean(aria, MAX_LABEL);
  if (el.id && doc.querySelector) {
    const l = [...doc.querySelectorAll('label')].find((x) => x.htmlFor === el.id || x.getAttribute?.('for') === el.id);
    if (l) return clean(l.textContent, MAX_LABEL);
  }
  return clean(el.placeholder || el.title || el.textContent || el.name || idOf(el), MAX_LABEL);
}

function roleOf(el) {
  const t = (el.tagName || '').toLowerCase();
  if (t === 'select') return 'select';
  if (t === 'textarea' || t === 'input') return 'input';
  if (t === 'a') return 'link';
  return 'button';
}

function isSecret(el, label) {
  const type = String(el.type || '').toLowerCase();
  if (type === 'password' || type === 'hidden' || type === 'file') return true;
  if (/(^|\s)(cc-|one-time-code|current-password|new-password)/.test(el.getAttribute?.('autocomplete') || '')) return true;
  return SECRET.test(`${idOf(el)} ${el.name || ''} ${label}`);
}

/** A snapshot of the visible screen, serialised to at most `maxChars` (items are dropped from the end, never cut mid-way). */
export function scanPage(doc, { route = '', maxChars = SNAPSHOT_MAX_CHARS } = {}) {
  const headings = [...doc.querySelectorAll('h1,h2,h3')]
    .filter(visible)
    .map((h) => clean(h.textContent, MAX_LABEL))
    .filter(Boolean)
    .slice(0, MAX_HEADINGS);
  const elements = [];
  // fields first (they are what gets filled), then buttons and links, each in page order
  const seen = new Set();
  const candidates = [...doc.querySelectorAll('[data-assistant-id],input,textarea,select'), ...doc.querySelectorAll('button,a[href]')];
  for (const el of candidates) {
    if (elements.length >= MAX_ELEMENTS) break;
    if (seen.has(el) || !visible(el) || el.disabled) continue;
    seen.add(el);
    if (/^(hidden|submit|reset|image)$/.test(String(el.type || '')) && (el.tagName || '').toLowerCase() === 'input') continue;
    const label = labelOf(doc, el);
    if (!label && !(el.tagName || '').toLowerCase().startsWith('input')) continue; // an unnamed button is no use to point at
    const id = ensureId(el);
    const item = { id, role: roleOf(el), label };
    if (roleOf(el) !== 'button' && roleOf(el) !== 'link' && !isSecret(el, label) && el.value) item.currentValue = clean(el.value, MAX_VALUE);
    if (isSecret(el, label)) item.label = 'protected field';
    elements.push(item);
  }
  const snap = { route: clean(route, 80), pageTitle: clean(doc.title, 80), visibleHeadings: headings, interactiveElements: elements };
  while (JSON.stringify(snap).length > maxChars && snap.interactiveElements.length) snap.interactiveElements.pop();
  while (JSON.stringify(snap).length > maxChars && snap.visibleHeadings.length) snap.visibleHeadings.pop();
  return snap;
}

function find(doc, targetId) {
  const id = clean(targetId, 80);
  if (!id) return null;
  for (const el of doc.querySelectorAll('[data-assistant-id],[id]')) {
    if (idOf(el) === id || el.id === id) return el;
  }
  return null;
}

/** Sets a field the way a person typing would (so React-style or hand-written listeners see it). Never submits. */
export function fillField(doc, { targetId, value }) {
  const el = find(doc, targetId);
  if (!el || !visible(el)) return `There is no field "${clean(targetId, 40)}" on this screen. Look at the screen again first.`;
  const tag = (el.tagName || '').toLowerCase();
  const type = tag === 'select' ? 'select-one' : tag === 'textarea' ? 'textarea' : String(el.type || 'text').toLowerCase();
  if (isSecret(el, labelOf(doc, el))) return 'Refused: the assistant never fills passwords, codes, card, bank or ID fields. The person must type it.';
  if (!['input', 'textarea', 'select'].includes(tag) || !FILLABLE_TYPES.has(type)) return 'That is not a field the assistant can fill.';
  if (el.disabled || el.readOnly) return 'That field is locked.';
  const text = String(value ?? '').slice(0, MAX_FILL);
  const proto = Object.getPrototypeOf(el);
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, text);
  else el.value = text;
  const Ev = doc.defaultView?.Event ?? globalThis.Event;
  el.dispatchEvent(new Ev('input', { bubbles: true }));
  el.dispatchEvent(new Ev('change', { bubbles: true }));
  return `Filled "${labelOf(doc, el)}". Nothing was submitted; the person presses the button.`;
}

/** Puts a query into the screen's own search box (a field with type=search or data-assistant-id="search"). */
export function searchPage(doc, { query }) {
  const box = [...doc.querySelectorAll('input[type="search"],[data-assistant-id="search"]')].find(visible);
  if (!box) return 'This screen has no search box.';
  return fillField(doc, { targetId: ensureId(box), value: query });
}

/** Scrolls an element into view and pulses a ring with a short label for 4 seconds. */
export function highlight(doc, { targetId, tooltipText }, { setTimer = setTimeout } = {}) {
  const el = find(doc, targetId);
  if (!el || !visible(el)) return `There is no element "${clean(targetId, 40)}" on this screen.`;
  el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  el.classList.add('agro-hl');
  const tip = doc.createElement('div');
  tip.className = 'agro-hl-tip';
  tip.setAttribute('role', 'status');
  tip.textContent = clean(tooltipText, 80); // textContent, never HTML
  const r = el.getBoundingClientRect();
  tip.style.top = `${Math.max(4, r.top + (doc.defaultView?.scrollY ?? 0) - 34)}px`;
  tip.style.left = `${Math.max(4, r.left + (doc.defaultView?.scrollX ?? 0))}px`;
  doc.body.append(tip);
  setTimer(() => {
    el.classList.remove('agro-hl');
    tip.remove();
  }, 4000);
  return `Pointed at "${labelOf(doc, el)}".`;
}
