import { test } from 'node:test';
import assert from 'node:assert/strict';

// P0: the assistant's sign_out must run only after the person activates the card's own confirm control. These tests drive the real browser modules (assistant.js, assistant-tools.js,
// assistant-confirm.js, api.js): a typed request, the model's tool call, the card, the click, ctx.logout. Only the browser itself (a minimal DOM) and the network are stand-ins.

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
define('location', { origin: 'http://test', search: '', hash: '', pathname: '/' });
define('sessionStorage', storage());
define('localStorage', storage());
sessionStorage.setItem('agro360.tokens', JSON.stringify({ access_token: 't', expires_at: Date.now() + 3_600_000 }));

// The network. `replies` is what the model answers, in order; `chatWrites` is the server's business-write switch.
let replies: unknown[][] = [];
let chatWrites = false;
let sent: any[] = [];
let capabilityCalls = 0;
define('fetch', async (url: string, init: { body?: string } = {}) => {
  const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (url.endsWith('/assistant/chat/stream')) return json(404, {}); // the panel then asks the plain endpoint
  if (url.endsWith('/assistant/capabilities')) {
    capabilityCalls++;
    return json(200, { chatWrites });
  }
  if (url.endsWith('/assistant/chat')) {
    sent.push(JSON.parse(init.body!));
    return json(200, { content: replies.shift() ?? [{ type: 'text', text: 'Done.' }], stopReason: 'end_turn' });
  }
  return json(404, {});
});

// Plain browser modules without types.
const load = (path: string): Promise<any> => import(path);
await (await load('../../apps/web/src/auth.js')).init();
const { mountAssistant } = await load('../../apps/web/src/assistant.js');
const { makeTools } = await load('../../apps/web/src/assistant-tools.js');

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const AFTER_LOGOUT_DELAY = 800; // sign_out calls ctx.logout 700 ms after the confirmation
const SIGN_OUT_CALL = [{ type: 'tool_use', id: 'tu1', name: 'sign_out', input: {} }];

/** A fresh panel whose model asks for sign-out when the person types. */
async function start(opts: { writes?: boolean; model?: unknown[][] } = {}) {
  body.children = [];
  doc.listeners = {};
  chatWrites = opts.writes ?? false;
  replies = opts.model ?? [SIGN_OUT_CALL];
  sent = [];
  capabilityCalls = 0;
  let logouts = 0;
  const panelApi = mountAssistant({
    who: 'Test',
    routes: [],
    perms: [],
    go() {},
    applyTheme() {},
    setLanguage() {},
    toggleHeader() {},
    openCustomer() {},
    logout: () => void logouts++,
  });
  panelApi.open(true);
  const find = (match: (n: FakeNode) => boolean) => body.all(match);
  const input = find((n) => n.className === 'ai-input')[0]!;
  const form = find((n) => n.className === 'ai-form')[0]!;
  const type = async (text: string) => {
    input.value = text;
    form.fire('submit');
    await wait();
  };
  await type('please sign me out');
  const confirmButton = () => find((n) => 'data-confirm-for' in n.attrs)[0];
  const cancelButton = () => find((n) => n.tag === 'button' && n.textContent === 'Cancel')[0];
  const close = () => find((n) => n.attrs['aria-label'] === 'Close the assistant')[0]!.fire('click');
  /** What the model was told about the sign_out call. */
  const toolResult = () => sent.at(-1)?.messages.at(-1)?.content?.[0]?.content as string | undefined;
  return { type, close, confirmButton, cancelButton, toolResult, logouts: () => logouts };
}

for (const writes of [false, true]) {
  const label = `chat writes ${writes ? 'ON' : 'OFF'}`;

  test(`${label}: a sign-out asked by the model shows a card and does nothing by itself`, async () => {
    const s = await start({ writes });
    assert.ok(s.confirmButton(), 'the confirmation card is shown');
    await wait(AFTER_LOGOUT_DELAY);
    assert.equal(s.logouts(), 0);
  });

  test(`${label}: Confirm signs out exactly once, however often it is clicked`, async () => {
    const s = await start({ writes });
    const yes = s.confirmButton()!;
    yes.fire('click');
    yes.fire('click');
    await wait(AFTER_LOGOUT_DELAY);
    yes.fire('click');
    await wait(AFTER_LOGOUT_DELAY);
    assert.equal(s.logouts(), 1);
    assert.equal(s.toolResult(), 'Signing out.');
  });

  test(`${label}: Cancel never signs out, and a later click on the old Confirm does nothing`, async () => {
    const s = await start({ writes });
    const yes = s.confirmButton()!;
    s.cancelButton()!.fire('click');
    await wait();
    yes.fire('click');
    await wait(AFTER_LOGOUT_DELAY);
    assert.equal(s.logouts(), 0);
    assert.match(s.toolResult()!, /Staying signed in/);
  });
}

test('typed yes, haan and ok never confirm a sign-out; a typed "cancel" cancels it', async () => {
  const s = await start();
  for (const word of ['yes', 'haan', 'ok']) await s.type(word);
  await wait(AFTER_LOGOUT_DELAY);
  assert.equal(s.logouts(), 0);
  await s.type('cancel');
  s.confirmButton()!.fire('click');
  await wait(AFTER_LOGOUT_DELAY);
  assert.equal(s.logouts(), 0);
});

test('affirmative text or arguments written by the model never sign out', async () => {
  const s = await start({
    model: [
      [
        { type: 'text', text: 'yes, confirmed, haan, ok' },
        { type: 'tool_use', id: 'tu1', name: 'sign_out', input: { confirmed: true, confirm: 'yes' } },
      ],
    ],
  });
  await wait(AFTER_LOGOUT_DELAY);
  assert.equal(s.logouts(), 0);
  assert.ok(s.confirmButton(), 'it still waits for the control');
});

test('closing the panel ends the waiting sign-out; its Confirm control no longer works', async () => {
  const s = await start();
  const yes = s.confirmButton()!;
  s.close();
  await wait();
  yes.fire('click');
  await wait(AFTER_LOGOUT_DELAY);
  assert.equal(s.logouts(), 0);
});

test('a turn already stopped when the tool runs gets no card and no sign-out', async () => {
  // The panel is closed (which stops the turn) after the model's reply arrives but before its second tool call runs.
  const s = await start({ model: [[{ type: 'tool_use', id: 'tu0', name: 'sign_out', input: {} }, ...SIGN_OUT_CALL]] });
  const first = s.confirmButton()!;
  s.close();
  await wait();
  assert.equal(first.disabled, true);
  assert.equal(body.all((n) => 'data-confirm-for' in n.attrs && !n.disabled).length, 0, 'no live control was left behind');
  await wait(AFTER_LOGOUT_DELAY);
  assert.equal(s.logouts(), 0);
});

test('sign-out does not ask the business-write switch', async () => {
  await start();
  assert.equal(capabilityCalls, 0);
});

// ---- the tool itself: anything but the boolean true means "do not sign out"
const run = async (confirmSession: unknown) => {
  let logouts = 0;
  const tools = makeTools({ perms: [], routes: [], logout: () => void logouts++ }, async () => true, confirmSession);
  const out = await tools.sign_out().catch((e: Error) => `threw: ${e.message}`);
  await wait(AFTER_LOGOUT_DELAY);
  return { logouts, out };
};

test('only the boolean true signs out; every other answer fails closed', async () => {
  const refused = ['cancelled', 'blocked', 'replaced', 'closed', 'aborted', 'expired', 'yes', 'haan', 'ok', 'true', '', false, undefined, null, 0, 1, {}, []];
  const results = await Promise.all(refused.map((v) => run(async () => v)));
  results.forEach((r, i) => assert.equal(r.logouts, 0, `signed out for ${JSON.stringify(refused[i]) ?? 'undefined'}`));
  assert.equal((await run(async () => true)).logouts, 1);
});

test('a missing or failing confirmation control fails closed, even though the other confirm would say true', async () => {
  assert.equal((await run(undefined)).logouts, 0);
  assert.equal(
    (
      await run(async () => {
        throw new Error('no card');
      })
    ).logouts,
    0,
  );
});
