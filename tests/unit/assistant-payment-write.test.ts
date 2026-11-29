import { test } from 'node:test';
import assert from 'node:assert/strict';

// WP-T3b C4: a payment asked of the assistant goes through the server's proposal, approval and execution, and its branch is never chosen for the person. The real browser modules run against
// a stand-in server; nothing leaves the process. The DOM stand-in is the one of assistant-sign-out.test.ts.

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
define('window', {});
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
const PUNE = { id: '66666666-6666-4666-8666-666666666666', name: 'Pune', code: 'BR2', status: 'ACTIVE' };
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
    return json(200, { content: model.shift() ?? [{ type: 'text', text: 'Okay.' }], stopReason: 'end_turn' });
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
const { pickBranch } = await load('../../apps/web/src/assistant-write-flow.js');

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
const recorded = (s: Panel) => /is recorded and applied|Receipt recorded \(id/.test(s.said());

test('pickBranch: only one active branch, or exactly one match of what was said; otherwise none', () => {
  const two = [MAIN, PUNE, SHUT];
  assert.equal(pickBranch([MAIN, SHUT], undefined).branch, MAIN);
  assert.equal(pickBranch([PUNE, MAIN], '  ').branch, null, 'never the first of several');
  for (const said of ['Pune', 'pune', 'BR2', 'br2', 'Pune branch', PUNE.id]) assert.equal(pickBranch(two, said).branch, PUNE, said);
  for (const said of ['main', 'Main Branch']) assert.equal(pickBranch(two, said).branch, MAIN, said);
  for (const said of ['Nagpur', 'Pun', 'Old Yard', 'BR3', 'branch']) assert.equal(pickBranch(two, said).branch, null, said);
  assert.equal(pickBranch([MAIN], 'Pune').branch, null, 'a name that does not match is not replaced by the only branch');
  assert.equal(pickBranch([PUNE, { ...PUNE, id: 'x' }], 'Pune').branch, null, 'two matches are not a choice');
  assert.equal(pickBranch([], undefined).branch, null);
  assert.deepEqual(pickBranch(two, undefined).active, [MAIN, PUNE]);
});

for (const o of ORIGINS) {
  const t = (name: string, fn: (s: Panel) => Promise<void>, branch?: string) => test(`${o.origin}: ${name}`, async () => fn(start(o, branch)));

  t('one active branch: proposes exactly the accepted arguments, shows the server rows, writes only on Confirm, once', async (s) => {
    await s.ask();
    assert.deepEqual(s.proposal(), {
      action: 'receipt.create',
      origin: o.origin,
      arguments: { customerId: CUSTOMER_ID, branchId: MAIN.id, modeCode: 'CASH', amount: 500 },
    });
    assert.match(s.text(), /Branch as the server holds it/);
    assert.deepEqual(s.names(), ['propose']);
    const yes = s.live()[0]!;
    yes.fire('click');
    yes.fire('click');
    await until(() => s.names().includes('execute'), 'execute');
    await s.settled();
    assert.deepEqual(s.names(), ['propose', 'approval', 'execute'], 'no direct receipt write');
    assert.equal(recorded(s), true);
    assert.doesNotMatch(s.said(), /did not work|^Error:/);
    if (o.origin === 'model') assert.equal(s.toolResult(), `Receipt recorded (id ${REF}); it was applied to the oldest dues first.`);
  });

  t('several branches and none said: asks, proposes nothing', async (s) => {
    branches = [PUNE, MAIN];
    s.send();
    await until(() => /which branch/i.test(s.said()), 'the question');
    await s.settled();
    assert.deepEqual(s.names(), []);
    assert.equal(s.cards().length, 0);
    assert.match(s.said(), /Pune/);
    assert.match(s.said(), /Main Branch/);
  });

  t(
    'several branches and one named: that one, not the first',
    async (s) => {
      branches = [MAIN, PUNE];
      await s.ask();
      assert.equal(s.proposal().arguments.branchId, PUNE.id);
      s.button('Cancel')!.fire('click');
      await s.idle();
    },
    'Pune',
  );

  t(
    'a named branch that does not match is not swapped for the only one',
    async (s) => {
      s.send();
      await until(() => /which branch/i.test(s.said()), 'the question');
      await s.settled();
      assert.deepEqual(s.names(), []);
    },
    'Nagpur',
  );

  t('a stale sign-in: no card, the proposal is cancelled, and the person is asked to sign in', async (s) => {
    stepUp = { required: true, satisfied: false };
    s.send();
    await until(() => s.names().includes('cancel'), 'the cancel');
    await s.settled();
    assert.equal(s.cards().length, 0);
    assert.deepEqual(s.names(), ['propose', 'cancel']);
    assert.ok(s.button('Sign in again'));
    assert.match(s.said(), /needs a recent sign-in/);
    assert.equal(recorded(s), false);
  });

  t('the sign-in goes stale between card and Confirm: nothing is executed', async (s) => {
    behave.approval = problem(403, 'FRESH_AUTH_REQUIRED');
    await s.ask();
    await s.confirm();
    assert.equal(s.names().includes('execute'), false);
    assert.equal(state, 'REJECTED');
    assert.equal(recorded(s), false);
  });

  t('above the chat limit: refused at propose, no card, the reason is said', async (s) => {
    behave.propose = problem(403, 'AI_TOOL_DENIED');
    s.send();
    await until(() => /detail of AI_TOOL_DENIED/.test(s.said()), 'the reason');
    await s.settled();
    assert.equal(s.cards().length, 0);
    assert.deepEqual(s.names(), ['propose']);
  });

  t('Cancel and typed words: words never approve; Cancel ends it on the server', async (s) => {
    await s.ask();
    for (const word of ['yes', 'haan', 'ok']) s.type(word);
    await turns();
    assert.deepEqual(s.names(), ['propose']);
    s.button('Cancel')!.fire('click');
    await until(() => s.names().includes('cancel'), 'the cancel');
    await s.settled();
    assert.deepEqual(s.names(), ['propose', 'cancel']);
    assert.equal(recorded(s), false);
  });

  t('the owner module refuses: said as not recorded', async (s) => {
    behave.execute = () => ((state = 'FAILED'), problem(422, 'PAYMENT_MODE_DISABLED')());
    await s.ask();
    await s.confirm();
    assert.equal(recorded(s), false);
    assert.match(s.said(), /detail of PAYMENT_MODE_DISABLED/);
  });

  t('the answer is lost but the receipt exists: said as recorded, never executed again', async (s) => {
    behave.execute = () => ((state = 'EXECUTED'), offline());
    await s.ask();
    await s.confirm();
    assert.equal(recorded(s), true);
    assert.equal(s.names().filter((n) => n === 'execute').length, 1);
  });

  t('the answer is lost and the server will not cancel (it may still be running): unknown, not "not recorded"', async (s) => {
    behave.execute = offline;
    behave.cancel = problem(409, 'INVALID_TRANSITION');
    await s.ask();
    await s.confirm();
    assert.match(s.text(), /so that it is not recorded twice/);
    assert.doesNotMatch(s.text(), /was not recorded/);
    assert.equal(recorded(s), false);
  });

  t('unknown outcome: warns against recording it twice, claims nothing, retries nothing', async (s) => {
    behave.execute = offline;
    behave.get = offline;
    await s.ask();
    await s.confirm();
    assert.match(s.text(), /so that it is not recorded twice/);
    assert.equal(recorded(s), false);
    assert.doesNotMatch(s.text(), /was not recorded/);
    if (o.origin === 'model') assert.match(s.toolResult()!, /^Unknown: .*Do not try again\.$/);
    assert.equal(s.names().filter((n) => n === 'execute').length, 1);
  });

  for (const caps of [{ chatWrites: true }, { chatWrites: false, approvalRequired: false }, {}])
    t(`capabilities ${JSON.stringify(caps)}: nothing is proposed`, async (s) => {
      capabilities = caps;
      s.send();
      await until(() => /switched off/.test(s.said()), 'the refusal');
      await s.settled();
      assert.deepEqual(s.names(), []);
      assert.equal(s.cards().length, 0);
    });
}

// ---- check 1, branch integrity: with several branches, the MODEL's choice counts only if the person's own words in this request name that branch (enforced in code, not by the prompt).
const MODEL = ORIGINS[0];
const payWith = (branch: string) => [
  { type: 'tool_use', id: 'tu1', name: 'record_payment', input: { customerId: CUSTOMER_ID, amount: 500, mode: 'CASH', branch } },
];
async function modelSays(words: string, modelBranch: string, list = [MAIN, PUNE]) {
  const s = start(MODEL);
  branches = list;
  model = [payWith(modelBranch)];
  s.type(words);
  await until(() => s.live().length === 1 || /which branch/i.test(s.toolResult() ?? ''), 'a card or the question');
  return s;
}
const REFUSED: [string, string, string][] = [
  ['a branch the person never mentioned, by name', 'he paid', 'Pune'],
  ['a branch the person never mentioned, by code', 'he paid', 'BR2'],
  ['a branch the person never mentioned, by id', 'he paid', PUNE.id],
  ['another branch than the one the person named', 'he paid at Pune', 'Main Branch'],
  ['one of two branches the person mentioned', 'not Main, take it at Pune', 'Main'],
  ['a branch whose name is only part of a word', 'the Punekar family paid', 'Pune'],
];
for (const [how, words, chosen] of REFUSED)
  test(`branch integrity: the model picks ${how}: nothing is proposed and the person is asked`, async () => {
    const s = await modelSays(words, chosen);
    await s.settled();
    assert.deepEqual(s.names(), []);
    assert.equal(s.cards().length, 0);
    assert.match(s.toolResult()!, /which branch/i);
  });

for (const [words, chosen] of [
  ['he paid at Pune', 'Pune'],
  ['he paid at Pune', PUNE.id],
  ['Pune', 'Pune'],
  ['br2 branch, he paid', 'BR2'],
  ['he paid, pune branch.', 'pune'],
] as const)
  test(`branch integrity: "${words}" and the model's ${chosen === PUNE.id ? 'id' : chosen}: that branch is proposed`, async () => {
    const s = await modelSays(words, chosen);
    assert.equal(s.proposal().arguments.branchId, PUNE.id);
    s.button('Cancel')!.fire('click');
    await s.idle();
  });

test('branch integrity: a name said in an earlier request does not count for a later payment', async () => {
  const s = start(MODEL);
  branches = [MAIN, PUNE];
  model = [[{ type: 'text', text: 'Pune stock is fine.' }], payWith('Pune')];
  s.type('how is stock at Pune');
  await s.idle();
  await turns();
  s.type('he paid');
  await until(() => /which branch/i.test(s.toolResult() ?? ''), 'the question');
  await s.settled();
  assert.deepEqual(s.names(), []);
});

// ---- check 2, approval integrity: what is approved and executed is the stored proposal, whatever changes in the browser's world after the card is shown.
for (const o of ORIGINS)
  test(`approval integrity (${o.origin}): after the card, changed data changes nothing: only that proposal's hash is sent, execute sends nothing`, async () => {
    const s = start(o);
    await s.ask();
    const readsBefore = calls.length;
    branches = [PUNE]; // the browser's world changes while the card waits
    await s.confirm();
    const after = calls.slice(readsBefore);
    assert.deepEqual(
      after.map((c) => c.name),
      ['approval', 'execute'],
      'nothing is read or proposed again after Confirm',
    );
    assert.deepEqual(after[0]!.body, { confirmation: { payloadHash: HASH } });
    assert.deepEqual(after[1]!.body, {}, 'amount, customer, branch and mode are not sent again');
  });

test('approval integrity: a newer payment replaces the card; the old control cannot approve either one', async () => {
  const typed = ORIGINS[1];
  const s = start(typed);
  await s.ask();
  const old = s.live()[0]!;
  const NEWER = 'b'.repeat(64);
  behave.propose = () =>
    json(201, {
      proposalId: ID,
      display: [['Amount', 'INR 900.00']],
      payloadHash: NEWER,
      expiresAt: expiry(),
      tier: 'T3',
      stepUp: { required: true, satisfied: true },
    });
  s.type('received 900 from Ramesh in upi');
  await until(() => s.cards().length === 2 && s.live().length === 1, 'the newer card');
  old.fire('click');
  await turns();
  assert.equal(s.names().includes('approval'), false, 'the old control approves nothing');
  assert.equal(calls.filter((c) => c.name === 'propose').at(-1)!.body.arguments.amount, 900);
  await s.confirm();
  const approvals = calls.filter((c) => c.name === 'approval');
  assert.deepEqual(
    approvals.map((c) => c.body.confirmation.payloadHash),
    [NEWER],
  );
});
