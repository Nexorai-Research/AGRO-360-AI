import { test } from 'node:test';
import assert from 'node:assert/strict';

// WP-T3b C5: the state contract of an assistant write. Stopping, cancelling or losing the connection never proves that nothing happened; only the server's state does. The panel says what
// happened to a confirmed write, never runs a request again by itself, and never makes a second proposal to recover one. Harness as in assistant-payment-write.test.ts.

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
// what toast() and api()'s "sign in again" dialog need from the page
const toasts = new FakeNode('div');
Object.assign(doc, { getElementById: () => toasts });
Object.assign(FakeNode.prototype, { querySelectorAll: () => [], showModal() {}, close() {} });
define('location', { origin: 'http://test', search: '', hash: '', pathname: '/' });
define('sessionStorage', storage());
define('localStorage', storage());
sessionStorage.setItem('agro360.tokens', JSON.stringify({ access_token: 't', expires_at: Date.now() + 3_600_000 }));

const ID = '11111111-1111-4111-8111-111111111111';
const REF = '33333333-3333-4333-8333-333333333333';
const CUSTOMER_ID = '44444444-4444-4444-8444-444444444444';
const HASH = 'a'.repeat(64);
const MAIN = { id: '55555555-5555-4555-8555-555555555555', name: 'Main Branch', code: 'BR1', status: 'ACTIVE' };
const SHUT = { id: '77777777-7777-4777-8777-777777777777', name: 'Old Yard', code: 'BR3', status: 'INACTIVE' };

let state = 'NONE';
let calls: { name: string; body?: any }[] = [];
let capabilities: unknown = { chatWrites: true, approvalRequired: true };
let branches = [MAIN];
let stepUp = { required: true, satisfied: true };
let model: unknown[][] | null = [];
let toModel: any[] = [];
let behave: Partial<Record<'propose' | 'approval' | 'execute' | 'get' | 'cancel', () => Response | Promise<Response>>> = {};

const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, title: string) => () => json(status, { title, status, detail: `detail of ${title}` });
const offline = () => Promise.reject(new TypeError('offline'));
const expiry = () => new Date(Date.now() + 600_000).toISOString();
const DEFAULT = {
  propose: () => {
    state = 'PENDING';
    return json(201, {
      proposalId: ID,
      display: [
        ['Action', 'Record payment'],
        ['Branch', 'Branch as the server holds it'],
        ['Amount', 'INR 500.00'],
      ],
      payloadHash: HASH,
      expiresAt: expiry(),
      tier: 'T3',
      stepUp,
    });
  },
  approval: () => ((state = 'APPROVED'), json(200, { approvalId: ID, expiresAt: expiry() })),
  execute: () => ((state = 'EXECUTED'), json(200, { result: { ref: REF }, verification: { verified: true, record: { id: REF, amount: '500.00' } } })),
  cancel: () => ((state = 'REJECTED'), json(200, { state: 'REJECTED' })),
  get: () =>
    json(200, {
      id: ID,
      action: 'receipt.create',
      state,
      display: [['Amount', 'INR 500.00']],
      payloadHash: HASH,
      tier: 'T3',
      branchId: MAIN.id,
      createdAt: new Date().toISOString(),
      expiresAt: expiry(),
      approvedAt: null,
      executedAt: state === 'EXECUTED' ? new Date().toISOString() : null,
      domainRef: state === 'EXECUTED' ? REF : null,
      failureCode: null,
      redacted: false,
    }),
};

define('fetch', async (url: string, init: { method?: string; body?: string } = {}) => {
  const path = url.replace(/^.*\/api\/v1/, '').split('?')[0]!;
  const body = init.body === undefined ? undefined : JSON.parse(init.body);
  if (path === '/assistant/chat/stream') return json(404, {});
  if (path === '/assistant/chat') {
    if (model === null) return json(503, {});
    toModel.push(body);
    const next = model.shift();
    if (next && next[0] === 'FAIL') return json(500, { title: 'INTERNAL' });
    return json(200, { content: next ?? [{ type: 'text', text: 'Okay.' }], stopReason: 'end_turn' });
  }
  if (path === '/branches') return json(200, { items: branches });
  if (path === `/customers/${CUSTOMER_ID}`) return json(200, { id: CUSTOMER_ID, name: 'Ramesh Patil', mobile: '9876543210' });
  if (path === '/customers' && init.method === 'GET') return json(200, { items: [{ id: CUSTOMER_ID, name: 'Ramesh Patil' }] });
  const name =
    path === '/assistant/capabilities'
      ? 'capabilities'
      : path === '/assistant/proposals'
        ? 'propose'
        : path === `/assistant/proposals/${ID}`
          ? 'get'
          : path.startsWith(`/assistant/proposals/${ID}/`)
            ? path.split('/').pop()!
            : `${init.method} ${path}`;
  calls.push({ name, body });
  if (name === 'capabilities') return json(200, capabilities);
  const k = name as keyof typeof DEFAULT;
  if (DEFAULT[k]) return (behave[k] ?? DEFAULT[k])();
  return json(404, {});
});

const load = (path: string): Promise<any> => import(path);
await (await load('../../apps/web/src/auth.js')).init();
const { mountAssistant } = await load('../../apps/web/src/assistant.js');

async function until(what: () => unknown, label: string) {
  for (let i = 0; i < 3000; i++) {
    if (what()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`never happened: ${label}`);
}
const turns = async (n = 60) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

const ORIGINS = [
  {
    origin: 'model',
    model: (branch?: string) => [
      [{ type: 'tool_use', id: 'tu1', name: 'record_payment', input: { customerId: CUSTOMER_ID, amount: 500, mode: 'CASH', ...(branch ? { branch } : {}) } }],
    ],
    say: (branch?: string) => `he paid${branch ? ` at ${branch}` : ''}`,
  },
  { origin: 'typed', model: () => null, say: (branch?: string) => `received 500 from Ramesh in cash${branch ? ` branch ${branch}` : ''}` },
] as const;
type Origin = (typeof ORIGINS)[number];

function start(o: Origin, branch?: string) {
  body.children = [];
  doc.listeners = {};
  state = 'NONE';
  calls = [];
  capabilities = { chatWrites: true, approvalRequired: true };
  branches = [MAIN, SHUT];
  stepUp = { required: true, satisfied: true };
  model = o.model(branch) as unknown[][] | null;
  toModel = [];
  behave = {};
  const panel = mountAssistant({
    who: 'Test',
    routes: [],
    perms: ['receipt.create'],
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
  const button = (label: string) => find((n) => n.tag === 'button' && n.textContent === label)[0];
  const s = {
    type(text: string) {
      one('ai-input').value = text;
      one('ai-form').fire('submit');
    },
    send: () => s.type(o.say(branch)),
    cards,
    live,
    button,
    text: () => body.textContent,
    toolResult: () => toModel.at(-1)?.messages.at(-1)?.content?.[0]?.content as string | undefined,
    said: () => body.textContent + (s.toolResult() ?? ''),
    idle: () => until(() => one('ai-status').textContent === '', 'the turn ends'),
    names: () => calls.map((c) => c.name).filter((n) => n !== 'capabilities'),
    proposal: () => calls.find((c) => c.name === 'propose')?.body,
    async ask() {
      s.send();
      await until(() => live().length === 1, 'a card');
    },
    async confirm() {
      live()[0]!.fire('click');
      await until(() => s.names().includes('approval'), 'the approval');
      await turns();
      await s.idle();
      await turns();
    },
    async settled() {
      await turns();
      await s.idle();
      await turns();
    },
  };
  return s;
}
type Panel = ReturnType<typeof start>;
const MODEL = ORIGINS[0];
const TYPED = ORIGINS[1];
const PAY = MODEL.model()[0]!;
const FAIL = ['FAIL'];
const count = (name: string) => calls.filter((c) => c.name === name).length;
/** An answer the test releases when it likes. */
function held(make: () => Response | Promise<Response>) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  return { answer: () => gate.then(make), release: () => release() };
}
const click = (s: Panel) => s.live()[0]!.fire('click');
const mic = () => body.all((n) => n.className === 'ai-mic')[0]!.fire('click');
const closeButton = () => body.all((n) => n.attrs['aria-label'] === 'Close the assistant')[0]!.fire('click');
async function card(o: Origin, script?: unknown[][]) {
  const s = start(o);
  if (script) model = script;
  await s.ask();
  return s;
}
const SAVED = /Saved: the payment was recorded\.|is recorded and applied/;
const NOT_SAVED = /The payment was not recorded\./;

// ---- the AI service fails or the turn is stopped AFTER the person decided: nothing is run again, and the panel itself says what happened
/** The person types a sentence the typed rules also understand, and the model answers it. */
async function asModel(script: unknown[][]) {
  const s = start(MODEL);
  model = script;
  s.type('received 500 from Ramesh in cash');
  await until(() => s.live().length === 1, 'a card');
  return s;
}

test('the AI fails after an executed payment: the request is not run again, and the panel says it was recorded', async () => {
  const s = await asModel([PAY, FAIL]);
  click(s);
  await s.settled();
  assert.equal(count('propose'), 1, 'no second proposal');
  assert.equal(s.cards().length, 1, 'no second card');
  assert.equal(count('execute'), 1);
  assert.match(s.text(), SAVED);
  assert.match(s.text(), /not run your request again/);
});

test('the AI fails after a cancelled card: the request is not run again', async () => {
  const s = await asModel([PAY, FAIL]);
  s.button('Cancel')!.fire('click');
  await s.settled();
  assert.equal(count('propose'), 1);
  assert.equal(s.cards().length, 1);
  assert.equal(count('execute'), 0);
});

for (const during of ['approval', 'execute'] as const)
  for (const [how, stop] of [
    ['the mic', mic],
    ['closing the panel', closeButton],
  ] as const) {
    test(`${how} during ${during}: nothing claims it was cancelled, and the result is told`, async () => {
      const s = await card(MODEL);
      const step = held(DEFAULT[during]);
      behave[during] = step.answer;
      click(s);
      await until(() => count(during) === 1, during);
      stop();
      step.release();
      await s.settled();
      assert.equal(count('execute'), 1);
      assert.equal(count('cancel'), 0);
      assert.match(s.text(), SAVED);
      assert.doesNotMatch(s.text(), /Cancelled\. Nothing was changed\.|Stopped\. Nothing was changed\./);
    });
    test(`${how} during ${during} that then fails: told that it was not recorded`, async () => {
      const s = await card(MODEL);
      const step = held(() => ((state = 'FAILED'), problem(422, 'PAYMENT_MODE_DISABLED')()));
      behave[during] = step.answer;
      click(s);
      await until(() => count(during) === 1, during);
      stop();
      step.release();
      await s.settled();
      assert.match(s.text(), NOT_SAVED);
      assert.doesNotMatch(s.text(), SAVED);
    });
  }

test('after an unknown outcome the model cannot try the same turn again: one proposal only', async () => {
  const s = start(MODEL);
  model = [PAY, PAY];
  behave.execute = offline;
  behave.get = offline;
  await s.ask();
  click(s);
  await s.settled();
  assert.equal(count('propose'), 1);
  assert.equal(count('execute'), 1);
  assert.equal(s.live().length, 0, 'no new card');
});

// ---- typed words and new requests while a confirmed write is not settled yet
test('typed "cancel" after Confirm: says it cannot be cancelled, sends no cancel, and the result is still told', async () => {
  const s = await card(TYPED);
  const step = held(DEFAULT.execute);
  behave.execute = step.answer;
  click(s);
  await until(() => count('execute') === 1, 'execute');
  s.type('cancel');
  await turns();
  assert.match(s.text(), /already confirmed.*cannot cancel it/);
  assert.equal(count('cancel'), 0);
  step.release();
  await s.settled();
  assert.match(s.text(), SAVED);
});

test('a new write while one is being saved is not proposed; afterwards it is', async () => {
  const s = await card(TYPED);
  const step = held(DEFAULT.execute);
  behave.execute = step.answer;
  click(s);
  await until(() => count('execute') === 1, 'execute');
  s.type('received 900 from Ramesh in cash');
  await until(() => /still being saved/.test(s.text()), 'the refusal');
  await s.settled();
  assert.equal(count('propose'), 1);
  step.release();
  await until(() => SAVED.test(s.text()), 'the first result');
  s.type('received 900 from Ramesh in cash');
  await until(() => s.live().length === 1, 'the new card');
  assert.equal(count('propose'), 2);
  body.all((n) => n.tag === 'button' && n.textContent === 'Cancel' && !n.disabled)[0]!.fire('click'); // the NEW card's own Cancel
  await s.settled();
  assert.equal(s.live().length, 0);
});

// ---- reconciliation: only the server's state settles an unclear outcome
const lostThen = (states: string[]) => {
  behave.execute = offline;
  behave.get = () => ((state = states.shift() ?? state), DEFAULT.get());
  behave.cancel = problem(409, 'INVALID_TRANSITION');
};
for (const o of ORIGINS) {
  test(`${o.origin}: the execute was still running: the cancel is refused, a second read finds it recorded`, async () => {
    const s = await card(o);
    lostThen(['APPROVED', 'EXECUTED']);
    await s.confirm();
    assert.deepEqual(s.names(), ['propose', 'approval', 'execute', 'get', 'cancel', 'get']);
    assert.match(s.text(), SAVED);
  });
  test(`${o.origin}: the cancel is refused and the second read still shows it open: unknown`, async () => {
    const s = await card(o);
    lostThen(['APPROVED', 'APPROVED']);
    await s.confirm();
    assert.match(s.text(), /so that it is not recorded twice/);
    assert.doesNotMatch(s.text(), SAVED);
    assert.doesNotMatch(s.text(), NOT_SAVED);
    assert.equal(count('execute'), 1);
  });
  for (const terminal of ['EXPIRED', 'SUPERSEDED', 'REJECTED', 'FAILED'])
    test(`${o.origin}: execute is refused and the server says ${terminal}: not recorded, nothing retried`, async () => {
      const s = await card(o);
      behave.execute = () => ((state = terminal), problem(409, 'INVALID_TRANSITION')());
      await s.confirm();
      assert.match(s.said(), /not recorded|Not done: detail of INVALID_TRANSITION/);
      assert.doesNotMatch(s.text(), SAVED);
      assert.deepEqual(s.names(), ['propose', 'approval', 'execute', 'get']);
    });
}

test('an old card whose proposal the server has superseded approves nothing', async () => {
  const s = await card(TYPED);
  behave.approval = () => ((state = 'SUPERSEDED'), problem(409, 'INVALID_TRANSITION')());
  await s.confirm();
  assert.equal(count('execute'), 0);
  assert.match(s.text(), NOT_SAVED);
});

// ---- the browser's clock is for display only
const proposedWithExpiry = (ms: number) => () => {
  state = 'PENDING';
  const expiresAt = new Date(Date.now() + ms).toISOString();
  return json(201, { proposalId: ID, display: [['Amount', 'INR 500.00']], payloadHash: HASH, expiresAt, tier: 'T3', stepUp });
};
const pause = () => new Promise((r) => setTimeout(r, 5));

test("a card that ends in the browser at its expiry cancels nothing on the server: expiry is the server's", async () => {
  const s = start(TYPED);
  behave.propose = proposedWithExpiry(40);
  s.send();
  for (let i = 0; i < 400 && !/Expired\./.test(s.text()); i++) await pause();
  await s.settled();
  assert.match(s.text(), /Expired\. Nothing was changed\./);
  assert.deepEqual(s.names(), ['propose']);
  s.cards()[0]!.fire('click');
  await turns();
  assert.deepEqual(s.names(), ['propose']);
});

test('a browser clock that is ahead does not end a card the server has just made', async () => {
  const s = start(TYPED);
  behave.propose = proposedWithExpiry(-3_600_000);
  await s.ask();
  for (let i = 0; i < 10; i++) await pause();
  assert.equal(s.live().length, 1);
  s.button('Cancel')!.fire('click');
  await s.settled();
});

// ---- a page reload: what the browser knows is gone. These pin that nothing is recovered by guessing.
/** Everything written to either storage while `fn` runs. */
async function stored(fn: () => Promise<void>) {
  const kept: string[] = [];
  const stores = [sessionStorage, localStorage] as unknown as { setItem(k: string, v: string): void }[];
  const originals = stores.map((st) => st.setItem);
  stores.forEach((st, i) => (st.setItem = (k, v) => (kept.push(`${k}=${v}`), originals[i]!(k, v))));
  try {
    await fn();
  } finally {
    stores.forEach((st, i) => (st.setItem = originals[i]!));
  }
  return kept;
}

for (const during of ['approval', 'execute'] as const)
  test(`reload during ${during}: no proposal id is kept, and the fresh panel asks, retries and proposes nothing by itself`, async () => {
    let step!: ReturnType<typeof held>;
    const kept = await stored(async () => {
      const s = await card(TYPED);
      step = held(DEFAULT[during]);
      behave[during] = step.answer;
      click(s);
      await until(() => count(during) === 1, during);
    });
    assert.deepEqual(
      kept.filter((v) => v.includes(ID) || v.includes(HASH)),
      [],
      'neither the id nor the hash is stored',
    );
    const fresh = start(TYPED); // a new panel, as after a reload; its counters start empty
    await turns();
    assert.deepEqual(fresh.names(), [], 'no get, no retry, no proposal');
    assert.equal(fresh.cards().length, 0);
    step.release(); // let the abandoned request end
    await turns(200);
  });

test('reload, then the same sentence again: it is a NEW proposal that needs its own Confirm (the server is not asked about the old one)', async () => {
  const first = await card(TYPED);
  const step = held(DEFAULT.execute);
  behave.execute = step.answer;
  click(first);
  await until(() => count('execute') === 1, 'execute');
  const again = start(TYPED);
  await again.ask();
  assert.deepEqual(again.names(), ['propose'], 'nothing is approved or executed without the new Confirm');
  again.button('Cancel')!.fire('click');
  await again.settled();
  step.release();
  await turns(200);
});

// ---- leaving the page while a confirmed write has no result yet: a best-effort warning, nothing more
const leaveListeners = new Set<(e: unknown) => void>();
Object.defineProperty(globalThis, 'addEventListener', {
  configurable: true,
  value: (type: string, fn: (e: unknown) => void) => void (type === 'beforeunload' && leaveListeners.add(fn)),
});
Object.defineProperty(globalThis, 'removeEventListener', {
  configurable: true,
  value: (type: string, fn: (e: unknown) => void) => void (type === 'beforeunload' && leaveListeners.delete(fn)),
});
/** What the browser would do now if the person tried to leave: would it warn? */
const warns = () => {
  let prevented = false;
  const event = { returnValue: undefined as unknown, preventDefault: () => void (prevented = true) };
  for (const fn of leaveListeners) fn(event);
  return prevented && event.returnValue === '';
};

for (const during of ['approval', 'execute'] as const)
  for (const o of ORIGINS)
    test(`${o.origin}: the page warns before leaving only while ${during} is pending`, async () => {
      const s = await card(o);
      assert.equal(warns(), false, 'a card waiting is not a pending write');
      const step = held(DEFAULT[during]);
      behave[during] = step.answer;
      click(s);
      await until(() => count(during) === 1, during);
      assert.equal(warns(), true);
      step.release();
      await s.settled();
      assert.equal(warns(), false);
      assert.equal(leaveListeners.size, 0, 'the listener is removed');
    });

test('the warning is removed also when the write fails or ends unknown, and Cancel never adds it', async () => {
  for (const break_ of [() => (behave.execute = problem(409, 'DUPLICATE_MOBILE')), () => ((behave.execute = offline), (behave.get = offline))]) {
    const s = await card(TYPED);
    break_();
    await s.confirm();
    assert.equal(leaveListeners.size, 0);
  }
  const s = await card(TYPED);
  s.button('Cancel')!.fire('click');
  await s.settled();
  assert.equal(leaveListeners.size, 0);
});

// ---- the server's new refusals at approval and execution (C5: E1 and E2)
for (const [step, status, code] of [
  ['approval', 503, 'AI_DISABLED'],
  ['execute', 503, 'AI_DISABLED'],
  ['execute', 403, 'AI_TOOL_DENIED'],
  ['execute', 404, 'AI_TOOL_UNKNOWN'],
] as const)
  for (const o of ORIGINS)
    test(`${o.origin}: ${step} refused with ${code}: not recorded, nothing retried, no direct write`, async () => {
      const s = await card(o);
      behave[step] = problem(status, code);
      await s.confirm();
      assert.equal(count(step), 1);
      assert.equal(count('propose'), 1);
      assert.equal(count('execute'), step === 'execute' ? 1 : 0);
      assert.equal(state, 'REJECTED', 'the open proposal is cancelled');
      assert.match(s.said(), new RegExp(`detail of ${code}`));
      assert.doesNotMatch(s.text(), SAVED);
      assert.deepEqual(
        calls.filter((c) => c.name.startsWith('POST ')),
        [],
      );
    });

test('cancel then close sends one cancel, and a new request afterwards works', async () => {
  const s = await card(TYPED);
  s.button('Cancel')!.fire('click');
  closeButton();
  await s.settled();
  assert.equal(count('cancel'), 1);
  s.type('received 500 from Ramesh in cash');
  await until(() => s.live().length === 1, 'the next card');
  click(s);
  await until(() => count('execute') === 1, 'execute');
  await s.settled();
  assert.equal(count('propose'), 2);
});
