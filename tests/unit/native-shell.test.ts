import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const g = globalThis as any;
let session: ReturnType<typeof mem>;
let local: ReturnType<typeof mem>;
let assigned: string[];
let opened: string[];
let closed: number;
let tokenBodies: string[];
let events: string[];

g.location = { origin: 'https://app.example', search: '', pathname: '/', assign: (u: string) => assigned.push(u) };
g.history = { replaceState() {} };
const native = () => {
  g.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      Browser: { open: async ({ url }: { url: string }) => void opened.push(url), close: async () => void closed++ },
    },
  };
};
beforeEach(() => {
  session = mem();
  local = mem();
  g.sessionStorage = session;
  g.localStorage = local;
  assigned = [];
  opened = [];
  closed = 0;
  tokenBodies = [];
  events = [];
  delete g.Capacitor;
  g.fetch = async (_u: string, init: { body: URLSearchParams }) => {
    tokenBodies.push(String(init.body));
    return { ok: true, json: async () => ({ access_token: 'a.b.c', refresh_token: 'r', expires_in: 300 }) };
  };
});

// @ts-expect-error plain browser modules without types
const auth = await import('../../apps/web/src/auth.js');
// @ts-expect-error plain browser modules without types
const links = await import('../../apps/web/src/native-links.js');
// @ts-expect-error plain browser modules without types
const { autoSendOk } = await import('../../apps/web/src/voice-link.js');
// @ts-expect-error plain browser modules without types
const { parseCommand } = await import('../../apps/web/src/assistant-nlu.js');

const win = () => ({
  location: { reload: () => events.push('reload') },
  dispatchEvent: (e: { type: string }) => void events.push(e.type),
  Event: class {
    type: string;
    constructor(t: string) {
      this.type = t;
    }
  },
  CustomEvent: class {
    type: string;
    constructor(t: string) {
      this.type = t;
    }
  },
});

test('browser mode: redirect in the same tab, verifier in sessionStorage, no native storage', async () => {
  await auth.login();
  assert.equal(assigned.length, 1);
  const q = new URL(assigned[0]!).searchParams;
  assert.equal(q.get('redirect_uri'), 'https://app.example/');
  assert.ok(session.getItem('agro360.pkce'));
  assert.equal(local.getItem('agro360.pkce'), null);
  assert.equal(opened.length, 0);
  assert.equal(auth.isNative(), false);
});

test('native login opens the system browser with the custom-scheme redirect and keeps the verifier in localStorage', async () => {
  native();
  await auth.login({ fresh: true });
  assert.equal(assigned.length, 0);
  assert.equal(opened.length, 1);
  const q = new URL(opened[0]!).searchParams;
  assert.equal(q.get('redirect_uri'), 'com.medhavya.agro360://callback');
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('prompt'), 'login');
  assert.ok(local.getItem('agro360.pkce'));
  assert.equal(session.getItem('agro360.pkce'), null);
});

test('native callback exchanges the code with the saved verifier and closes the browser', async () => {
  native();
  await auth.login();
  const saved = JSON.parse(local.getItem('agro360.pkce')!);
  const ok = await auth.completeNativeLogin(`com.medhavya.agro360://callback?code=abc&state=${saved.state}`);
  assert.equal(ok, true);
  assert.equal(closed, 1);
  const body = new URLSearchParams(tokenBodies[0]!);
  assert.equal(body.get('code'), 'abc');
  assert.equal(body.get('code_verifier'), saved.verifier);
  assert.equal(body.get('redirect_uri'), 'com.medhavya.agro360://callback');
  assert.equal(local.getItem('agro360.pkce'), null);
  assert.ok(session.getItem('agro360.tokens'));
});

test('native callback with a wrong state is rejected and no token request is made', async () => {
  native();
  await auth.login();
  await assert.rejects(auth.completeNativeLogin('com.medhavya.agro360://callback?code=abc&state=forged'), /did not match/);
  assert.equal(tokenBodies.length, 0);
  assert.equal(local.getItem('agro360.pkce'), null); // single use
  await assert.rejects(auth.completeNativeLogin('com.medhavya.agro360://callback?code=abc&state=x'), /did not match/); // nothing saved
});

test('urls that are not the login callback are not consumed', async () => {
  native();
  assert.equal(await auth.completeNativeLogin('agro360://ask?q=hi'), false);
  assert.equal(await auth.completeNativeLogin('not a url'), false);
  assert.equal(tokenBodies.length, 0);
});

test('deep links map to the voice-link contract and are sanitised', () => {
  assert.equal(links.linkToSearch('agro360://ask?q=Low%20stock'), '?ask=Low+stock');
  assert.equal(links.linkToSearch('agro360://listen'), '?listen=1');
  assert.equal(links.linkToSearch('agro360://ask?q=hi%0A%E2%80%AEthere&listen=1'), '?ask=hi+there&listen=1');
  assert.equal(links.linkToSearch('agro360://ask?q=' + 'x'.repeat(500)), `?ask=${'x'.repeat(300)}`);
  assert.equal(links.linkToSearch('agro360://delete?q=x'), null);
  assert.equal(links.linkToSearch('https://evil.example/?ask=x'), null);
  assert.equal(links.linkToSearch('agro360://ask'), null);
});

test('a received link is stored for the assistant and announced, never sent', async () => {
  const w = win();
  const r = await links.handleUrl('agro360://ask?q=Receive%20payment%20500', { win: w, store: session, complete: async () => false });
  assert.equal(r, 'link');
  assert.deepEqual(events, ['agro360:voice-link']);
  const stored = JSON.parse(session.getItem('agro360.voice.link')!);
  assert.equal(stored.ask, 'Receive payment 500');
  assert.equal(tokenBodies.length, 0);
  assert.equal(assigned.length, 0);
  // the auto-send decision stays with assistant.js: command intents are refused
  assert.equal(autoSendOk(parseCommand('receive payment 500 from Ram', []).intent), false);
});

test('a login callback reloads the app; unknown urls are ignored', async () => {
  const w = win();
  assert.equal(await links.handleUrl('com.medhavya.agro360://callback?code=1&state=2', { win: w, store: session, complete: async () => true }), 'login');
  assert.deepEqual(events, ['reload']);
  assert.equal(await links.handleUrl('agro360://nope', { win: w, store: session, complete: async () => false }), 'ignored');
});

test('initNativeLinks is a no-op in a browser and registers the listener in the shell', () => {
  assert.equal(links.initNativeLinks({ win: { Capacitor: {} }, native: false }), false);
  const added: string[] = [];
  const w: any = { Capacitor: { Plugins: { App: { addListener: (n: string) => void added.push(n) } } } };
  assert.equal(links.initNativeLinks({ win: w, native: true }), true);
  assert.deepEqual(added, ['appUrlOpen']);
});
