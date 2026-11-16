import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyIntent } from '../../modules/ai/src/domain/assistant-intent.ts';
import { assistantToolPolicy } from '../../modules/ai/src/domain/assistant-guard.ts';
import { TOOLS } from '../../apps/api/src/assistant-core.ts';

(globalThis as any).location ??= {
  origin: 'http://localhost',
  href: 'http://localhost/',
  search: '',
  hash: '',
  hostname: 'localhost',
  pathname: '/',
  protocol: 'http:',
};
const store = new Map<string, string>();
(globalThis as any).sessionStorage ??= {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
};
// @ts-expect-error plain-JS module without declarations
const tools: any = await import('../../apps/web/src/assistant-tools.js');

const SOON = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
const CID = '0190aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const PERMS = ['customer.create', 'receipt.create', 'customer.interaction', 'crm.greeting.manage'];
const NOT_RECORDED = /^Not done: the approval could not be recorded/;

type Call = { method: string; path: string; body?: any };
interface Opts {
  proposal?: 'ok' | 'http500' | 'network' | 'noid';
  decision?: 'ok' | 'http409' | 'http403' | 'network';
  decisionOnly?: 'APPROVE' | 'REJECT'; // restrict the failure to one decision
  result?: 'ok' | 'fail';
  write?: 'ok' | 'fail';
}
function setup(o: Opts = {}, answer = true) {
  const log: string[] = [];
  const calls: Call[] = [];
  const api = async (method: string, path: string, opts: { body?: any } = {}) => {
    calls.push({ method, path, body: opts.body });
    if (method === 'GET') {
      if (path === `/customers/${CID}`) return { id: CID, name: 'Ramesh', mobile: '9876543210' };
      if (path === '/branches') return { items: [{ id: 'b1', status: 'ACTIVE' }] };
      throw new Error(`unexpected GET ${path}`);
    }
    if (path === '/assistant/proposals') {
      log.push('proposal');
      if (o.proposal === 'http500') throw Object.assign(new Error('server error'), { status: 500 });
      if (o.proposal === 'network') throw new TypeError('Failed to fetch');
      return o.proposal === 'noid' ? {} : { id: 'prop-1' };
    }
    if (path === '/assistant/proposals/prop-1/decision') {
      const d = opts.body.decision as string;
      log.push(`decision:${d}`);
      if (o.decision && o.decision !== 'ok' && (!o.decisionOnly || o.decisionOnly === d)) {
        if (o.decision === 'network') throw new TypeError('Failed to fetch');
        throw Object.assign(new Error(o.decision), { status: o.decision === 'http409' ? 409 : 403 });
      }
      return {};
    }
    if (path === '/assistant/proposals/prop-1/result') {
      log.push(`result:${opts.body.outcome}`);
      if (o.result === 'fail') throw new Error('audit down');
      return {};
    }
    log.push(`write:${method} ${path}`);
    if (o.write === 'fail') throw new Error('write failed');
    return { id: 'new-1' };
  };
  const confirm = async () => {
    log.push('card');
    return answer;
  };
  const t = tools.makeTools({ perms: PERMS, logout: () => log.push('logout'), routes: [], go() {} }, confirm, { api, toast: () => undefined });
  return { t, log, calls };
}
const writes = (log: string[]) => log.filter((l) => l.startsWith('write:'));

const CASES: Array<[string, any, string]> = [
  ['add_customer', { name: 'Sita', mobile: '9876543210', village: 'Pune' }, 'write:POST /customers'],
  ['record_payment', { customerId: CID, amount: 500, mode: 'CASH' }, 'write:POST /receipts'],
  ['create_reminder', { title: 'Call', customerId: CID, dueDate: SOON }, `write:POST /customers/${CID}/interactions`],
  ['draft_customer_message', { customerId: CID, channel: 'SMS', text: 'Hello' }, 'write:POST /crm/comms/drafts'],
  ['sign_out', {}, 'logout'],
];

for (const [name, args, writeMark] of CASES) {
  test(`${name}: proposal, card, APPROVE, write, EXECUTED in that order, with identical args`, async () => {
    const { t, log, calls } = setup();
    await t[name](args);
    if (name === 'sign_out') await new Promise((r) => setTimeout(r, 800));
    assert.deepEqual(log.slice(0, 5), [
      'proposal',
      'card',
      'decision:APPROVE',
      name === 'sign_out' ? 'result:EXECUTED' : writeMark,
      name === 'sign_out' ? 'logout' : 'result:EXECUTED',
    ]);
    const prop = calls.find((c) => c.path === '/assistant/proposals')!;
    const dec = calls.find((c) => c.path.endsWith('/decision'))!;
    assert.equal(prop.body.tool, name);
    assert.deepEqual(dec.body.args, prop.body.args);
    assert.equal(dec.body.args, prop.body.args, 'the very same args object');
  });

  test(`${name}: No writes nothing and records REJECT`, async () => {
    const { t, log } = setup({}, false);
    const r = await t[name](args);
    assert.match(r, /said no/);
    assert.deepEqual(log, ['proposal', 'card', 'decision:REJECT']);
  });

  const fails: Array<[string, Opts]> = [
    ['proposal 500', { proposal: 'http500' }],
    ['proposal network error', { proposal: 'network' }],
    ['proposal without an id', { proposal: 'noid' }],
    ['APPROVE 409', { decision: 'http409' }],
    ['APPROVE 403', { decision: 'http403' }],
    ['APPROVE network error', { decision: 'network' }],
  ];
  for (const [label, o] of fails)
    test(`${name}: fails closed on ${label}`, async () => {
      const { t, log } = setup({ ...o, decisionOnly: 'APPROVE' });
      const r = await t[name](args);
      assert.match(r, NOT_RECORDED);
      assert.deepEqual(writes(log), []);
      assert.ok(!log.includes('logout') && !log.includes('result:EXECUTED'));
    });

  test(`${name}: a failed result record does not hide the write`, async () => {
    const { t, log } = setup({ result: 'fail' });
    const r = await t[name](args);
    assert.match(r, /audit record could not be saved/);
    assert.doesNotMatch(r, /^Not done/);
    if (name !== 'sign_out') assert.deepEqual(writes(log), [writeMark]);
  });

  test(`${name}: a failing write is recorded as FAILED and the error is raised`, async () => {
    if (name === 'sign_out') return; // sign out has no API write
    const { t, log } = setup({ write: 'fail' });
    await assert.rejects(() => t[name](args), /write failed/);
    assert.ok(log.includes('result:FAILED'));
  });
}

test('a failed REJECT record still reports that nothing was changed', async () => {
  const { t, log } = setup({ decision: 'http409', decisionOnly: 'REJECT' }, false);
  assert.match(await t.add_customer({ name: 'Sita', mobile: '9876543210' }), /said no/);
  assert.deepEqual(writes(log), []);
});

test('validation errors and missing permission create no proposal and show no card', async () => {
  const { t, log } = setup();
  assert.match(await t.add_customer({ name: 'x', mobile: '123' }), /^Not done/);
  assert.match(await t.record_payment({ customerId: CID, amount: 0, mode: 'CASH' }), /^Not done/);
  assert.match(await t.record_payment({ customerId: CID, amount: 5, mode: 'GOLD' }), /^Not done/);
  assert.match(await t.create_reminder({ title: '', customerId: CID, dueDate: SOON }), /^Not done/);
  assert.match(await t.draft_customer_message({ customerId: CID, channel: 'EMAIL', text: 'x' }), /^Not done/);
  assert.deepEqual(log, []);
  const calls: string[] = [];
  const none = tools.makeTools({ perms: [] }, async () => assert.fail('no card'), { api: async (m: string, p: string) => void calls.push(`${m} ${p}`) });
  for (const [n, a] of CASES.filter(([x]) => x !== 'sign_out')) assert.match(await none[n](a), /^Refused/);
  assert.deepEqual(calls, []);
});

test('open_voice_cart: prefills once through sessionStorage, writes nothing, needs the ai screen', async () => {
  const gone: string[] = [];
  const route = { path: 'ai', label: 'AI' };
  const t = tools.makeTools({ perms: [], routes: [route], go: (r: any) => gone.push(r.path) }, async () => assert.fail('no card'), {
    api: async () => assert.fail('no network'),
  });
  assert.match(await t.open_voice_cart({ text: 'do bag urea\u0007 ' + 'x'.repeat(600) }), /Opened the voice cart/);
  assert.deepEqual(gone, ['ai']);
  const said = store.get(tools.VOICE_CART_PREFILL_KEY)!;
  assert.equal(said.length, 500);
  assert.ok(said.startsWith('do bag urea'));
  assert.ok(!said.includes('\u0007'));
  assert.equal(store.get('agro360.tab.ai'), 'voice');
  assert.match(await t.open_voice_cart({ text: '  ' }), /^Not done/);
  const noRoute = tools.makeTools({ perms: [], routes: [], go() {} }, async () => true, { api: async () => ({}) });
  assert.match(await noRoute.open_voice_cart({ text: 'urea' }), /^Refused/);
});

test('open_voice_cart policy, TOOLS entry and the new intent rules', () => {
  assert.deepEqual(assistantToolPolicy('open_voice_cart'), { tier: 'T0', kind: 'UI', needsApproval: false });
  assert.ok(TOOLS.some((t) => t.name === 'open_voice_cart'));
  for (const s of ['prepare a purchase order for urea', 'Prepare a PO for DAP', 'draft a requisition for seeds', 'raise an indent for urea'])
    assert.equal(classifyIntent(s).intent, 'draft_action', s);
  for (const s of ['open the voice cart', 'I want to order by voice', 'voice cart please']) assert.equal(classifyIntent(s).intent, 'draft_action', s);
  assert.equal(classifyIntent('show purchase orders pending').intent, 'procurement_query');
});
