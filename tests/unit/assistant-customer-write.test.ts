import { test } from 'node:test';
import assert from 'node:assert/strict';

// WP-T3b C3: adding a customer from the assistant goes through the server's proposal, approval and execution. The real browser modules run (panel, tools, flow, proposal client, api),
// against a stand-in server; nothing leaves the process. The DOM stand-in is the one of assistant-sign-out.test.ts.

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
// what toast() (ui.js) needs from the page
const toasts = new FakeNode('div');
Object.assign(doc, { getElementById: () => toasts });
Object.assign(FakeNode.prototype, { querySelectorAll: () => [] });
define('location', { origin: 'http://test', search: '', hash: '', pathname: '/' });
define('sessionStorage', storage());
define('localStorage', storage());
sessionStorage.setItem('agro360.tokens', JSON.stringify({ access_token: 't', expires_at: Date.now() + 3_600_000 }));

const ID = '11111111-1111-4111-8111-111111111111';
const REF = '33333333-3333-4333-8333-333333333333';
const HASH = 'a'.repeat(64);
const MOBILE = '9876543210';

// ---- a stand-in server with the lifecycle's states. Each test changes how one step behaves.
let state = 'NONE';
let failureCode: string | null = null;
let calls: { name: string; body?: any; key?: string }[] = [];
let capabilities: unknown = { chatWrites: true, approvalRequired: true };
let expiresInMs = 600_000;
let model: unknown[][] | null = [];
let toModel: any[] = [];
let behave: Partial<Record<'propose' | 'approval' | 'execute' | 'cancel' | 'get', () => Response | Promise<Response>>> = {};
let held = new Set<string>();
let waiting: (() => void)[] = [];

const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const problem = (status: number, title: string) => () => json(status, { title, status, detail: `detail of ${title}` });
const offline = () => Promise.reject(new TypeError('offline'));
const expiry = () => new Date(Date.now() + expiresInMs).toISOString();
const view = () => ({
  id: ID,
  action: 'customer.create',
  state,
  display: [['Name', 'x']],
  payloadHash: HASH,
  tier: null,
  branchId: null,
  createdAt: new Date().toISOString(),
  expiresAt: expiry(),
  approvedAt: null,
  executedAt: state === 'EXECUTED' ? new Date().toISOString() : null,
  domainRef: state === 'EXECUTED' ? REF : null,
  failureCode,
  redacted: false,
});
const DEFAULT = {
  propose: () => {
    state = 'PENDING';
    return json(201, {
      proposalId: ID,
      // deliberately not what was typed: the card must show what the SERVER sends
      display: [
        ['Action', 'Add customer'],
        ['Name', 'Name as the server holds it'],
        ['Mobile', MOBILE],
      ],
      payloadHash: HASH,
      expiresAt: expiry(),
      tier: null,
      stepUp: { required: false, satisfied: true },
    });
  },
  approval: () => ((state = 'APPROVED'), json(200, { approvalId: ID, expiresAt: expiry() })),
  execute: () => ((state = 'EXECUTED'), json(200, { result: { ref: REF }, verification: { verified: true, record: { id: REF } } })),
  cancel: () => (state === 'EXECUTED' ? json(409, { title: 'INVALID_TRANSITION' }) : ((state = 'REJECTED'), json(200, { state: 'REJECTED' }))),
  get: () => json(200, view()),
};

define('fetch', async (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
  const path = url.replace(/^.*\/api\/v1/, '').split('?')[0]!;
  const body = init.body === undefined ? undefined : JSON.parse(init.body);
  if (path === '/assistant/chat/stream') return json(404, {});
  if (path === '/assistant/chat') {
    if (model === null) return json(503, {});
    toModel.push(body);
    return json(200, { content: model.shift() ?? [{ type: 'text', text: 'Okay.' }], stopReason: 'end_turn' });
  }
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
  calls.push({ name, body, key: init.headers?.['Idempotency-Key'] });
  if (held.has(name)) await new Promise<void>((release) => waiting.push(release));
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

const MODEL_ASKS = [{ type: 'tool_use', id: 'tu1', name: 'add_customer', input: { name: 'Ramesh Patil', mobile: MOBILE, village: 'Wadgaon' } }];
const ORIGINS = [
  { origin: 'model', model: () => [MODEL_ASKS], say: 'please add him' },
  { origin: 'typed', model: () => null, say: `add customer Ramesh Patil mobile ${MOBILE} village Wadgaon` },
] as const;
type Origin = (typeof ORIGINS)[number];

let opened: string[] = [];
function start(o: Origin) {
  body.children = [];
  doc.listeners = {};
  state = 'NONE';
  failureCode = null;
  calls = [];
  capabilities = { chatWrites: true, approvalRequired: true };
  expiresInMs = 600_000;
  model = o.model() as unknown[][] | null;
  toModel = [];
  behave = {};
  held = new Set();
  waiting = [];
  opened = [];
  const panel = mountAssistant({
    who: 'Test',
    routes: [],
    perms: ['customer.create'],
    go() {},
    applyTheme() {},
    setLanguage() {},
    toggleHeader() {},
    openCustomer: (id: string) => void opened.push(id),
    logout() {},
  });
  panel.open(true);
  const find = (match: (n: FakeNode) => boolean) => body.all(match);
  const one = (className: string) => find((n) => n.className === className)[0]!;
  const cards = () => find((n) => 'data-confirm-for' in n.attrs);
  const live = () => cards().filter((b) => !b.disabled);
  const s = {
    type(text: string) {
      one('ai-input').value = text;
      one('ai-form').fire('submit');
    },
    mic: () => one('ai-mic').fire('click'),
    close: () => find((n) => n.attrs['aria-label'] === 'Close the assistant')[0]!.fire('click'),
    cards,
    live,
    cancelButton: () => find((n) => n.tag === 'button' && n.textContent === 'Cancel')[0]!,
    link: () => find((n) => n.tag === 'button' && n.textContent === 'Open Ramesh Patil')[0],
    text: () => body.textContent,
    idle: () => until(() => one('ai-status').textContent === '', 'the turn ends'),
    names: () => calls.map((c) => c.name).filter((n) => n !== 'capabilities'),
    seen: (name: string) => until(() => calls.some((c) => c.name === name), `the ${name} request`),
    /** Ask, and wait for the card. */
    async ask() {
      s.type(o.say);
      await until(() => live().length === 1, 'a card');
    },
    async confirm() {
      live()[0]!.fire('click');
      await until(() => s.names().includes('approval'), 'the approval');
      await turns();
      await s.idle();
      await turns();
    },
    /** What the model was told about its tool call. */
    toolResult: () => toModel.at(-1)?.messages.at(-1)?.content?.[0]?.content as string | undefined,
  };
  return s;
}
const ADDED = /Done\. Ramesh Patil is added|Customer created/;
const added = (s: ReturnType<typeof start>) => ADDED.test(s.text()) || /Customer created/.test(s.toolResult() ?? '');

for (const o of ORIGINS) {
  const t = (name: string, fn: (s: ReturnType<typeof start>) => Promise<void>) => test(`${o.origin}: ${name}`, async () => fn(start(o)));

  t('proposes with its origin and shows the rows the server sent; nothing is approved by showing them', async (s) => {
    await s.ask();
    const propose = calls.find((c) => c.name === 'propose')!;
    assert.deepEqual(propose.body, { action: 'customer.create', origin: o.origin, arguments: { name: 'Ramesh Patil', mobile: MOBILE, village: 'Wadgaon' } });
    assert.match(s.text(), /Name as the server holds it/);
    assert.deepEqual(s.names(), ['propose']);
    s.cancelButton().fire('click');
    await s.idle();
  });

  t('Confirm approves exactly the hash of that proposal and executes once; no direct customer write', async (s) => {
    await s.ask();
    const yes = s.live()[0]!;
    yes.fire('click');
    yes.fire('click');
    await s.seen('execute');
    await s.idle();
    await turns();
    assert.deepEqual(s.names(), ['propose', 'approval', 'execute']);
    assert.deepEqual(calls.find((c) => c.name === 'approval')!.body, { confirmation: { payloadHash: HASH } });
    assert.equal(new Set(calls.filter((c) => c.key && c.name !== 'capabilities').map((c) => c.key)).size, 3, 'one key per step');
    assert.equal(added(s), true);
    assert.doesNotMatch(s.text() + (s.toolResult() ?? ''), /did not work|^Error:/, 'success is not followed by an error');
    assert.match(toasts.textContent, /Customer Ramesh Patil added/);
    if (o.origin === 'typed') {
      s.link()!.fire('click');
      assert.deepEqual(opened, [REF]);
    } else {
      assert.equal(s.toolResult(), `Customer created (id ${REF}).`, 'no name or mobile goes back to the model');
    }
  });

  const ENDS: [string, (s: ReturnType<typeof start>) => void][] = [
    ['the Cancel control', (s) => s.cancelButton().fire('click')],
    ['typed "cancel"', (s) => s.type('cancel')],
    ['closing the panel', (s) => s.close()],
    ['the mic stopping the turn', (s) => s.mic()],
  ];
  for (const [how, end] of ENDS) {
    // a typed command's turn is over once its card is shown, so the mic has no turn to stop: the card stays, unconfirmed
    if (o.origin === 'typed' && how === 'the mic stopping the turn') continue;
    t(`${how} cancels the proposal on the server and nothing is approved`, async (s) => {
      await s.ask();
      const yes = s.live()[0]!;
      end(s);
      await s.seen('cancel');
      yes.fire('click');
      await s.idle();
      await turns();
      assert.deepEqual(s.names(), ['propose', 'cancel']);
      assert.equal(state, 'REJECTED');
      assert.equal(added(s), false);
    });
  }

  // WP-T3b C5: the browser's clock only ends the card; expiry itself is the server's, so nothing is cancelled from here
  t('a card ends when the proposal expires, and can no longer approve it', async (s) => {
    expiresInMs = 40;
    s.type(o.say);
    for (let i = 0; i < 400 && !/Expired\. Nothing was changed\./.test(s.text()); i++) await new Promise((r) => setTimeout(r, 5));
    assert.match(s.text(), /Expired\. Nothing was changed\./);
    s.cards()[0]!.fire('click');
    await s.idle();
    await turns();
    assert.equal(s.live().length, 0);
    assert.deepEqual(s.names(), ['propose']);
  });

  t('yes, haan and ok never approve', async (s) => {
    await s.ask();
    for (const word of ['yes', 'haan', 'ok']) s.type(word);
    await turns();
    assert.deepEqual(s.names(), ['propose']);
    s.cancelButton().fire('click');
    await s.idle();
  });

  t('"cancel" while the server is still preparing the proposal: it is cancelled and no card appears', async (s) => {
    held = new Set(['propose']);
    s.type(o.say);
    await until(() => waiting.length === 1, 'the proposal request');
    s.type('cancel');
    held = new Set();
    waiting.shift()!();
    await s.seen('cancel');
    await s.idle();
    await turns();
    assert.equal(s.cards().length, 0);
    assert.deepEqual(s.names(), ['propose', 'cancel']);
  });

  for (const caps of [{ chatWrites: true }, { chatWrites: true, approvalRequired: false }, { chatWrites: false, approvalRequired: true }, {}])
    t(`capabilities ${JSON.stringify(caps)}: nothing is proposed and nothing is written`, async (s) => {
      capabilities = caps;
      s.type(o.say);
      await until(() => /switched off/.test(s.text()) || /switched off/.test(s.toolResult() ?? ''), 'the refusal');
      await s.idle();
      assert.deepEqual(s.names(), []);
      assert.equal(s.cards().length, 0);
    });

  t('a refused proposal shows no card and says why', async (s) => {
    behave.propose = problem(403, 'AI_TOOL_DENIED');
    s.type(o.say);
    await until(() => /detail of AI_TOOL_DENIED/.test(s.text() + (s.toolResult() ?? '')), 'the reason');
    await s.idle();
    assert.equal(s.cards().length, 0);
    assert.deepEqual(s.names(), ['propose']);
  });

  t('a wrong or changed hash: nothing is executed', async (s) => {
    behave.approval = problem(409, 'PAYLOAD_CHANGED');
    await s.ask();
    await s.confirm();
    assert.equal(s.names().includes('execute'), false);
    assert.equal(added(s), false);
    assert.equal(state, 'REJECTED', 'the proposal was still open and is cancelled');
  });

  t('the owner module refuses (duplicate mobile): FAILED, said as not added', async (s) => {
    behave.execute = () => ((state = 'FAILED'), (failureCode = 'DUPLICATE_MOBILE'), problem(409, 'DUPLICATE_MOBILE')());
    await s.ask();
    await s.confirm();
    assert.equal(added(s), false);
    assert.match(s.text() + (s.toolResult() ?? ''), /detail of DUPLICATE_MOBILE/);
    assert.deepEqual(s.names(), ['propose', 'approval', 'execute', 'get']);
  });

  t('the execute answer is lost but the server did it: the state says added, and it is not run again', async (s) => {
    behave.execute = () => ((state = 'EXECUTED'), offline());
    await s.ask();
    await s.confirm();
    assert.equal(added(s), true);
    assert.doesNotMatch(s.text() + (s.toolResult() ?? ''), /did not work|^Error:/, 'success is not followed by an error');
    assert.match(toasts.textContent, /Customer Ramesh Patil added/);
    assert.deepEqual(s.names(), ['propose', 'approval', 'execute', 'get']);
  });

  t('an unverified 200 is not believed: the state is read', async (s) => {
    behave.execute = () => json(200, { result: { ref: REF }, verification: { verified: false } });
    await s.ask();
    await s.confirm();
    assert.equal(added(s), false);
    assert.deepEqual(s.names(), ['propose', 'approval', 'execute', 'get', 'cancel']);
  });

  const UNKNOWN: [string, () => void][] = [
    ['the state cannot be read', () => ((behave.execute = offline), (behave.get = offline))],
    ['the server will not cancel an unfinished one', () => ((behave.execute = offline), (behave.cancel = problem(409, 'INVALID_TRANSITION')))],
  ];
  for (const [how, set] of UNKNOWN)
    t(`unknown outcome (${how}): neither success nor "nothing changed" is claimed`, async (s) => {
      set();
      await s.ask();
      await s.confirm();
      assert.equal(added(s), false);
      assert.match(s.text(), /I could not confirm whether the customer was added/);
      assert.doesNotMatch(s.text(), /was not added/);
      if (o.origin === 'model') assert.match(s.toolResult()!, /^Unknown: .*Do not try again\.$/);
      assert.equal(s.names().filter((n) => n === 'execute').length, 1, 'never executed again by itself');
    });
}
