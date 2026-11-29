import { test } from 'node:test';
import assert from 'node:assert/strict';

// WP-T3b C1: a business-write card may only come from the turn that asked for it. While the server is still being asked (or the record is still being read), stopping the turn (the mic),
// typing "cancel", or closing the panel means no card, ever. The real browser modules run; only a minimal DOM and the network are stand-ins, and every wait is released by the test itself.
// No request leaves the process: a "write" here is only a line in a list. The DOM stand-in is the one of assistant-sign-out.test.ts.

class FakeNode {
  children: FakeNode[] = [];
  parent: FakeNode | null = null;
  text = '';
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  listeners: Record<string, ((e: unknown) => void)[]> = {};
  disabled = false;
  hidden = false;
  value = '';
  className = '';
  scrollTop = 0;
  scrollHeight = 0;
  style = { setProperty() {} };
  classList = { add() {}, remove() {}, toggle() {} };
  tag: string;
  constructor(tag = '') {
    this.tag = tag;
  }
  append(...nodes: (FakeNode | string)[]) {
    for (const n of nodes.flat(Infinity) as (FakeNode | string)[]) {
      const node = typeof n === 'string' ? textNode(n) : n;
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: FakeNode[]) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  get firstChild() {
    return this.children[0];
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.text = v;
    this.children = [];
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  dispatchEvent(e: { type: string }) {
    for (const fn of this.listeners[e.type] ?? []) fn(e);
    return true;
  }
  fire(type: string) {
    this.dispatchEvent({ type, preventDefault() {} } as never);
  }
  focus() {}
  all(match: (n: FakeNode) => boolean): FakeNode[] {
    return [...(match(this) ? [this] : []), ...this.children.flatMap((c) => c.all(match))];
  }
}
const textNode = (t: string) => Object.assign(new FakeNode(), { text: t });

const body = new FakeNode('body');
const doc = Object.assign(new FakeNode('document'), {
  body,
  documentElement: new FakeNode('html'),
  createElement: (tag: string) => new FakeNode(tag),
  createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
  createTextNode: textNode,
});
const storage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define('Node', FakeNode);
define('document', doc);
define('window', {
  SpeechRecognition: class {
    start() {}
    stop() {}
  },
});
define('matchMedia', () => ({ matches: true, addEventListener() {} }));
define('requestAnimationFrame', () => 0);
define('cancelAnimationFrame', () => {});
define('location', { origin: 'http://test', search: '', hash: '', pathname: '/' });
define('sessionStorage', storage());
define('localStorage', storage());
sessionStorage.setItem('agro360.tokens', JSON.stringify({ access_token: 't', expires_at: Date.now() + 3_600_000 }));

const CUSTOMER_ID = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = { id: CUSTOMER_ID, name: 'Ramesh Patil', mobile: '9876543210' };

// The network. `replies` is what the model answers (null: no model, the typed rules answer). Requests named in `held` wait until the test releases them.
let replies: unknown[][] | null = [];
let writesOn = true;
let proposedFor = '';
let held = new Set<string>();
let waiting: { name: string; release: () => void }[] = [];
let writes: string[] = [];
let sent: unknown[] = [];
let reads: string[] = [];
let noBranch = false;
define('fetch', async (url: string, init: { method?: string; body?: string } = {}) => {
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const path = url.replace(/^.*\/api\/v1/, '').split('?')[0]!;
  const read = (init.method ?? 'GET') === 'GET';
  const name = path === '/assistant/capabilities' ? 'check' : path === '/branches' ? 'branches' : read && path.startsWith('/customers') ? 'customer' : '';
  if (read) reads.push(path);
  if (held.has(name)) await new Promise<void>((release) => waiting.push({ name, release }));
  if (init.method === 'POST' && (path === '/customers' || path === '/receipts')) {
    writes.push(`DIRECT ${path}`); // a direct write would break every assertion below
    return json(201, { id: CUSTOMER_ID });
  }
  // the server's proposal lifecycle (WP-T3b C3): a customer is "written" only by execute
  if (path === '/assistant/proposals') {
    const { action, arguments: args } = JSON.parse(init.body!);
    proposedFor = action === 'receipt.create' ? '/receipts' : '/customers';
    return json(201, {
      proposalId: CUSTOMER_ID,
      display: [['Detail', String(args.name ?? args.amount)]],
      payloadHash: 'a'.repeat(64),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      tier: null,
      stepUp: { required: false, satisfied: true },
    });
  }
  if (path.endsWith('/approval')) return json(200, { approvalId: CUSTOMER_ID, expiresAt: new Date(Date.now() + 600_000).toISOString() });
  if (path.endsWith('/execute')) {
    writes.push(proposedFor); // the only way a record is written
    return json(200, { result: { ref: CUSTOMER_ID }, verification: { verified: true, record: { id: CUSTOMER_ID } } });
  }
  if (path.endsWith('/cancel')) return json(200, { state: 'REJECTED' });
  if (path === '/assistant/chat/stream') return json(404, {});
  if (path === '/assistant/capabilities') return json(200, { chatWrites: writesOn, approvalRequired: writesOn });
  if (path === '/assistant/chat') {
    if (replies === null) return json(503, {});
    sent.push(JSON.parse(init.body!));
    return json(200, { content: replies.shift() ?? [{ type: 'text', text: 'Done.' }], stopReason: 'end_turn' });
  }
  if (path === '/branches') return json(200, { items: noBranch ? [] : [{ id: 'b1', name: 'Main', status: 'ACTIVE' }] });
  if (path === `/customers/${CUSTOMER_ID}`) return json(200, CUSTOMER);
  if (path === '/customers') return json(200, { items: [CUSTOMER] });
  return json(404, {});
});

// Plain browser modules without types.
const load = (path: string): Promise<any> => import(path);
await (await load('../../apps/web/src/auth.js')).init();
const { mountAssistant } = await load('../../apps/web/src/assistant.js');

/** Waits for something observable, one event-loop turn at a time (no timers, no guessed delays). */
async function until(what: () => unknown, label: string) {
  for (let i = 0; i < 2000; i++) {
    if (what()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`never happened: ${label}`);
}
const turns = async (n = 50) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

const toolUse = (name: string, input: unknown) => ({ type: 'tool_use', id: 'tu1', name, input });
const addCustomer = (who = 'Ramesh Patil') => [toolUse('add_customer', { name: who, mobile: '9876543210' })];
const recordPayment = () => [toolUse('record_payment', { customerId: CUSTOMER_ID, amount: 500, mode: 'CASH' })];

/** A fresh panel. `model` null means no model, so the typed rules answer. `hold` names the requests that wait for the test. */
function start(model: unknown[][] | null, opts: { hold?: string[]; writes?: boolean } = {}) {
  body.children = [];
  doc.listeners = {};
  replies = model;
  writesOn = opts.writes ?? true;
  held = new Set(opts.hold ?? ['check']);
  waiting = [];
  writes = [];
  sent = [];
  reads = [];
  noBranch = false;
  const panel = mountAssistant({
    who: 'Test',
    routes: [],
    perms: ['customer.create', 'receipt.create'],
    go() {},
    applyTheme() {},
    setLanguage() {},
    toggleHeader() {},
    openCustomer() {},
    logout() {},
  });
  panel.open(true);
  const find = (match: (n: FakeNode) => boolean) => body.all(match);
  const one = (className: string) => find((n) => n.className === className)[0]!;
  const cards = () => find((n) => 'data-confirm-for' in n.attrs);
  const live = () => cards().filter((b) => !b.disabled);
  return {
    type(text: string) {
      one('ai-input').value = text;
      one('ai-form').fire('submit');
    },
    mic: () => one('ai-mic').fire('click'),
    close: () => find((n) => n.attrs['aria-label'] === 'Close the assistant')[0]!.fire('click'),
    reopen: () => panel.open(true),
    cards,
    live,
    cancelButton: () => find((n) => n.tag === 'button' && n.textContent === 'Cancel')[0]!,
    text: () => body.textContent,
    asked: (name = 'check') => until(() => waiting.some((w) => w.name === name), `the ${name} request`),
    release(name = 'check') {
      const i = waiting.findIndex((w) => w.name === name);
      assert.ok(i >= 0, `no ${name} request is waiting`);
      waiting.splice(i, 1)[0]!.release();
    },
    /** The turn is over: the panel says nothing is being worked on. */
    idle: () => until(() => one('ai-status').textContent === '', 'the turn ends'),
    card: () => until(() => live().length === 1, 'a card'),
  };
}
type Panel = ReturnType<typeof start>;

const MODEL_PATHS = [
  { name: 'model add_customer', model: () => [addCustomer()], say: 'please add him', wait: 'check' },
  { name: 'model record_payment', model: () => [recordPayment()], say: 'he paid', wait: 'check' },
];
const TYPED_PATHS = [
  { name: 'typed add customer', model: () => null, say: 'add customer Ramesh Patil mobile 9876543210', wait: 'check' },
  { name: 'typed payment', model: () => null, say: 'received 500 from Ramesh in cash', wait: 'check' },
];
const ALL = [
  ...MODEL_PATHS,
  ...TYPED_PATHS,
  { name: 'typed payment, permission given, branches still being read', model: () => null, say: 'received 500 from Ramesh in cash', wait: 'branches' },
];
const STOPS: { name: string; run: (s: Panel) => void }[] = [
  { name: 'the mic stops the turn', run: (s) => s.mic() },
  { name: 'typed "cancel"', run: (s) => s.type('cancel') },
  { name: 'the panel is closed', run: (s) => s.close() },
  { name: 'the panel is closed and opened again', run: (s) => (s.close(), s.reopen()) },
  {
    name: 'every stop, twice over',
    run: (s) => {
      for (let i = 0; i < 2; i++) {
        s.mic();
        s.type('cancel');
        s.close();
        s.reopen();
      }
    },
  },
];

for (const p of ALL)
  for (const stop of STOPS)
    test(`${p.name}: ${stop.name} while waiting, then the late answer makes no card`, async () => {
      const s = start(p.model(), { hold: [p.wait] });
      s.type(p.say);
      await s.asked(p.wait);
      stop.run(s);
      assert.equal(s.cards().length, 0);
      s.release(p.wait); // the answer arrives after the turn was given up
      await s.idle();
      await turns();
      assert.equal(s.cards().length, 0, 'the stale answer created no card');
      assert.deepEqual(writes, []);
    });

for (const p of ALL)
  test(`${p.name}: without a stop the card appears, and only Confirm writes, once`, async () => {
    const s = start(p.model(), { hold: [p.wait] });
    s.type(p.say);
    await s.asked(p.wait);
    held = new Set(); // later checks of the same flow are not held
    s.release(p.wait);
    await s.card();
    assert.deepEqual(writes, [], 'showing the card writes nothing');
    const yes = s.live()[0]!;
    yes.fire('click');
    yes.fire('click');
    await until(() => writes.length > 0, 'the write');
    await s.idle();
    await turns();
    assert.equal(writes.length, 1);
  });

for (const p of [...MODEL_PATHS, ...TYPED_PATHS])
  test(`${p.name}: yes, haan and ok typed while the check is pending never confirm`, async () => {
    const s = start(p.model());
    s.type(p.say);
    await s.asked();
    for (const word of ['yes', 'haan', 'ok']) s.type(word);
    held = new Set();
    s.release();
    await s.card();
    await turns();
    assert.deepEqual(writes, []);
    s.cancelButton().fire('click');
    await s.idle();
    await turns();
    assert.deepEqual(writes, []);
  });

for (const p of [...MODEL_PATHS, ...TYPED_PATHS])
  test(`${p.name}: with writes off there is no card, and a later "cancel" is an ordinary message`, async () => {
    const s = start(p.model(), { hold: [], writes: false });
    s.type(p.say);
    await until(() => sent.length >= 2 || /switched off/.test(s.text()), 'the refusal');
    await s.idle();
    s.type('cancel');
    await s.idle();
    await turns();
    assert.equal(s.cards().length, 0);
    assert.doesNotMatch(s.text(), /Cancelled\. Nothing was changed\./);
    assert.deepEqual(writes, []);
  });

test('a card already shown stops being actionable when its turn is stopped, and stopping again is harmless', async () => {
  const s = start([addCustomer()], { hold: [] });
  s.type('please add him');
  await s.card();
  const yes = s.live()[0]!;
  s.mic();
  s.mic();
  s.close();
  s.close();
  yes.fire('click');
  await s.idle();
  await turns();
  assert.equal(s.live().length, 0);
  assert.equal(s.text().split('Nothing was changed.').length - 1, 1, 'the card says once that nothing was changed');
  assert.deepEqual(writes, []);
});

test('a newer request after a stopped turn: the old answer is ignored and the newer card is its own', async () => {
  const s = start([addCustomer('Old Person'), addCustomer('New Person')]);
  s.type('add the first');
  await s.asked();
  s.mic(); // the first turn is given up
  s.type('add the second'); // waits until the first one has unwound
  s.release();
  await s.asked(); // the second turn's own check
  assert.equal(s.cards().length, 0, 'nothing from the first turn');
  s.release();
  await s.card();
  assert.match(s.text(), /Add customer New Person\?/);
  assert.doesNotMatch(s.text(), /Add customer Old Person\?/);
  s.live()[0]!.fire('click');
  await until(() => writes.length > 0, 'the write');
  await s.idle();
  assert.equal(writes.length, 1);
});

test('cleaning up an old turn does not end the card of a newer one', async () => {
  const s = start([addCustomer('Old Person'), addCustomer('New Person')], { hold: [] });
  s.type('add the first');
  await s.card();
  const old = s.live()[0]!;
  s.mic(); // ends the first turn and its card
  await s.idle();
  s.type('add the second');
  await s.card();
  const newer = s.live()[0]!;
  old.fire('click'); // the old control, clicked again
  await turns();
  assert.equal(newer.disabled, false);
  assert.deepEqual(writes, []);
  newer.fire('click');
  await until(() => writes.length > 0, 'the write');
  await s.idle();
  assert.equal(writes.length, 1);
});

test('"cancel" also stops a write being prepared while an older card is still waiting', async () => {
  const s = start(null, { hold: [] });
  s.type('add customer Ramesh Patil mobile 9876543210');
  await s.card(); // an earlier typed card, still waiting
  await s.idle();
  held = new Set(['check']);
  s.type('add customer Suresh Patil mobile 9876543211');
  await s.asked();
  s.type('cancel');
  assert.equal(s.live().length, 0, 'the waiting card is cancelled as before');
  s.release();
  await s.idle();
  await turns();
  assert.equal(s.live().length, 0, 'and the one being prepared never appears');
  assert.deepEqual(writes, []);
});

// ---- C1 follow-up: the reads that come BEFORE the permission check (the customer, then the branches) are part of preparing the write too.
const PAYMENTS = [
  { name: 'model payment', model: () => [recordPayment()], say: 'he paid' },
  { name: 'typed payment', model: () => null, say: 'received 500 from Ramesh in cash' },
];
/** Lets every held request go and lets the flow run on. */
async function drain() {
  held = new Set();
  while (waiting.length) waiting.shift()!.release();
  await turns();
}

for (const p of PAYMENTS)
  for (const word of ['cancel', 'nahi'])
    for (const during of ['customer', 'branches', 'check'])
      test(`${p.name}: "${word}" during the ${during} request ends the preparation; the late answer goes no further`, async () => {
        const s = start(p.model(), { hold: [during] });
        s.type(p.say);
        await s.asked(during);
        s.type(word);
        assert.match(s.text(), /Cancelled\. Nothing was changed\./, 'said at once, before the request answers');
        const before = reads.length;
        s.release(during);
        await s.idle();
        await turns();
        const after = reads.slice(before).filter((r) => r === '/branches' || r === '/assistant/capabilities' || r.startsWith('/customers'));
        assert.deepEqual(after, [], 'no further read or permission check');
        assert.equal(s.cards().length, 0);
        assert.deepEqual(writes, []);
      });

for (const p of PAYMENTS)
  for (const during of ['customer', 'branches'])
    test(`${p.name}: stopped during the ${during} request, then a newer request: the late answer is ignored and the newer one works`, async () => {
      const s = start(p.model() ? [recordPayment(), addCustomer('Suresh Jadhav')] : null, { hold: [during] });
      s.type(p.say);
      await s.asked(during);
      s.mic();
      s.type(p.model() ? 'add a person' : 'add customer Suresh Jadhav mobile 9876543210');
      held = new Set();
      s.release(during);
      await s.card();
      assert.match(s.text(), /Add customer Suresh Jadhav/);
      assert.equal(s.cards().length, 1, 'only the newer card was ever made');
      s.live()[0]!.fire('click');
      await until(() => writes.length > 0, 'the write');
      await s.idle();
      assert.deepEqual(writes, ['/customers']);
    });

for (const p of PAYMENTS)
  test(`${p.name}: after a cancelled preparation the next payment is prepared and confirmed normally`, async () => {
    const s = start(p.model() ? [recordPayment(), [{ type: 'text', text: 'Okay.' }], recordPayment()] : null, { hold: ['customer'] });
    s.type(p.say);
    await s.asked('customer');
    s.type('cancel');
    await drain();
    await s.idle();
    s.type(p.say);
    await s.card();
    s.live()[0]!.fire('click');
    await until(() => writes.length > 0, 'the write');
    await s.idle();
    assert.deepEqual(writes, ['/receipts']);
  });

for (const p of PAYMENTS)
  test(`${p.name}: every request held in turn and released, without a cancel, still gives one card`, async () => {
    const s = start(p.model(), { hold: ['customer', 'branches', 'check'] });
    s.type(p.say);
    while (s.live().length === 0) {
      await until(() => waiting.length > 0 || s.live().length === 1, 'a held request or the card');
      waiting.shift()?.release();
    }
    await s.card();
    assert.deepEqual(writes, []);
    s.live()[0]!.fire('click');
    await until(() => writes.length > 0, 'the write');
    await s.idle();
    assert.deepEqual(writes, ['/receipts']);
  });

test('a cancelled turn makes no card for a second write the model asked for in the same answer', async () => {
  const s = start([[...recordPayment(), { type: 'tool_use', id: 'tu2', name: 'add_customer', input: { name: 'Second Person', mobile: '9876543210' } }]], {
    hold: ['customer'],
  });
  s.type('he paid, and add a person');
  await s.asked('customer');
  s.type('cancel');
  await drain();
  await s.idle();
  await turns();
  assert.equal(s.cards().length, 0);
  assert.deepEqual(writes, []);
});

test('a preparation that ends on its own (no active branch) leaves "cancel" an ordinary message', async () => {
  for (const p of PAYMENTS) {
    const s = start(p.model(), { hold: [] });
    noBranch = true;
    s.type(p.say);
    await until(() => /no active branch|Done\./.test(s.text()), 'the answer');
    await s.idle();
    s.type('cancel');
    await s.idle();
    await turns();
    assert.doesNotMatch(s.text(), /Cancelled\. Nothing was changed\./, p.name);
    assert.equal(s.cards().length, 0, p.name);
  }
});
