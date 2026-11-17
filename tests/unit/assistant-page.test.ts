import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { scanPage, fillField, searchPage, highlight } from '../../apps/web/src/assistant-page.js';

class El {
  events: string[] = [];
  classes = new Set<string>();
  _v = '';
  style: Record<string, string> = {};
  hidden = false;
  disabled = false;
  readOnly = false;
  tagName: string;
  attrs: Record<string, string>;
  textContent: string;
  constructor(tagName: string, attrs: Record<string, string> = {}, textContent = '') {
    this.tagName = tagName;
    this.attrs = attrs;
    this.textContent = textContent;
  }
  get id() {
    return this.attrs.id ?? '';
  }
  get type() {
    return this.attrs.type ?? (this.tagName === 'INPUT' ? 'text' : '');
  }
  get name() {
    return this.attrs.name ?? '';
  }
  get placeholder() {
    return this.attrs.placeholder ?? '';
  }
  get value() {
    return this._v;
  }
  set value(v: string) {
    this._v = v;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  closest() {
    return null;
  }
  getClientRects() {
    return [1];
  }
  getBoundingClientRect() {
    return { top: 100, left: 20 };
  }
  scrollIntoView() {}
  dispatchEvent(e: { type: string }) {
    this.events.push(e.type);
  }
  classList = { add: (c: string) => this.classes.add(c), remove: (c: string) => this.classes.delete(c) };
  remove() {}
}

function page(els: El[], heads: string[] = ['Customers']) {
  const appended: unknown[] = [];
  const doc = {
    title: 'AGRO 360',
    head: { append: () => {} },
    body: { append: (n: unknown) => appended.push(n) },
    defaultView: { Event, scrollX: 0, scrollY: 0 },
    createElement: (t: string) => Object.assign(new El(t.toUpperCase()), { className: '', setAttribute() {} }),
    querySelectorAll: (sel: string) => {
      if (sel === 'h1,h2,h3') return heads.map((h) => new El('H2', {}, h));
      if (sel === 'label') return [];
      return els;
    },
  };
  return { doc, appended };
}

test('scanPage lists visible fields with ids, hides secret values and stays under the cap', () => {
  const pw = new El('INPUT', { id: 'pw', type: 'password' });
  pw.value = 'hunter2';
  const name = new El('INPUT', { id: 'cust-name', placeholder: 'Customer name' });
  name.value = 'Ramesh';
  const { doc } = page([pw, name, new El('BUTTON', { id: 'save' }, 'Save')]);
  const s = scanPage(doc, { route: '/customers' });
  assert.equal(s.route, '/customers');
  assert.deepEqual(s.visibleHeadings, ['Customers']);
  const byId = Object.fromEntries(s.interactiveElements.map((e: { id: string }) => [e.id, e]));
  assert.equal(byId.pw.label, 'protected field');
  assert.equal(byId.pw.currentValue, undefined);
  assert.equal(byId['cust-name'].currentValue, 'Ramesh');
  assert.equal(byId.save.role, 'button');
  const many = Array.from({ length: 80 }, (_, i) => new El('INPUT', { id: `f${i}`, placeholder: 'x'.repeat(60) }));
  assert.ok(JSON.stringify(scanPage(page(many).doc)).length <= 2000);
});

test('fillField types into a field and fires input and change, without submitting', () => {
  const f = new El('INPUT', { id: 'cust-name', placeholder: 'Customer name' });
  const r = fillField(page([f]).doc, { targetId: 'cust-name', value: 'Sita' });
  assert.equal(f.value, 'Sita');
  assert.deepEqual(f.events, ['input', 'change']);
  assert.match(r, /Nothing was submitted/);
});

test('fillField refuses secret, locked, hidden and unknown targets', () => {
  const pw = new El('INPUT', { id: 'pw', type: 'password' });
  const otp = new El('INPUT', { id: 'login-otp' });
  const locked = Object.assign(new El('INPUT', { id: 'a' }), { readOnly: true });
  const gone = Object.assign(new El('INPUT', { id: 'b' }), { hidden: true });
  const btn = new El('BUTTON', { id: 'save' });
  const { doc } = page([pw, otp, locked, gone, btn]);
  for (const id of ['pw', 'login-otp']) assert.match(fillField(doc, { targetId: id, value: 'x' }), /Refused/);
  assert.match(fillField(doc, { targetId: 'a', value: 'x' }), /locked/);
  assert.match(fillField(doc, { targetId: 'b', value: 'x' }), /no field/);
  assert.match(fillField(doc, { targetId: 'save', value: 'x' }), /not a field/);
  assert.match(fillField(doc, { targetId: 'nope', value: 'x' }), /no field/);
  assert.equal(pw.value, '');
  assert.equal(pw.events.length, 0);
});

test('searchPage uses the screen search box, or says there is none', () => {
  const s = new El('INPUT', { id: 'q', type: 'search' });
  assert.match(searchPage(page([s]).doc, { query: 'urea' }), /Filled/);
  assert.equal(s.value, 'urea');
  assert.match(searchPage(page([]).doc, { query: 'urea' }), /no search box/);
});

test('highlight pulses the element with a short label as plain text, then clears it', () => {
  const el = new El('BUTTON', { id: 'save' }, 'Save');
  const { doc, appended } = page([el]);
  let later: () => void = () => {};
  const r = highlight(doc, { targetId: 'save', tooltipText: '<img src=x onerror=alert(1)>' + 'y'.repeat(200) }, { setTimer: (f: () => void) => (later = f) });
  assert.match(r, /Pointed at/);
  assert.ok(el.classes.has('agro-hl'));
  const tip = appended[0] as El;
  assert.ok(tip.textContent.length <= 80);
  later();
  assert.equal(el.classes.has('agro-hl'), false);
  assert.match(highlight(doc, { targetId: 'zzz', tooltipText: 'x' }), /no element/);
});

test('a field or button without an id is given a stable one the first time it is seen, and the panel itself is skipped', () => {
  const search = new El('INPUT', { type: 'search', placeholder: 'Search name, mobile' });
  const btn = new El('BUTTON', {}, 'Add customer');
  const unnamed = new El('BUTTON', {}, '');
  const own = Object.assign(new El('INPUT', { placeholder: 'Ask the assistant' }), { closest: () => ({}) });
  const { doc } = page([search, btn, unnamed, own]);
  const first = scanPage(doc);
  const ids = first.interactiveElements.map((e: { id: string }) => e.id);
  assert.equal(ids.length, 2, 'unnamed buttons and the assistant panel are left out');
  assert.ok(ids.every((i: string) => i.startsWith('auto-')));
  const second = scanPage(doc);
  assert.deepEqual(
    second.interactiveElements.map((e: { id: string }) => e.id),
    ids,
    'the same ids on a second look',
  );
  assert.match(searchPage(doc, { query: 'urea' }), /Filled/);
  assert.equal(search.value, 'urea');
});
