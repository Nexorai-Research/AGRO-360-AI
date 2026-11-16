import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser modules without types
import * as link from '../../apps/web/src/voice-link.js';
// @ts-expect-error plain browser module without types
import { parseCommand } from '../../apps/web/src/assistant-nlu.js';

const memory = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    size: () => m.size,
  };
};

test('the link carries the spoken request: sanitised, short, and nothing when it asks for nothing', () => {
  assert.deepEqual(link.parseLink('?ask=Low%20stock&source=shortcut'), { ask: 'Low stock', listen: false });
  assert.deepEqual(link.parseLink('?listen=1'), { ask: '', listen: true });
  assert.equal(link.parseLink('?foo=bar'), null);
  assert.equal(link.parseLink(''), null);
  assert.equal(link.parseLink('?ask=%20%20'), null);
  const messy = link.parseLink('?ask=' + encodeURIComponent('show\nsales‮\u0000 today'));
  assert.equal(messy.ask, 'show sales today', 'line breaks, control characters and bidi overrides are removed');
  assert.equal(link.parseLink('?ask=' + 'x'.repeat(2000)).ask.length, link.MAX_ASK_CHARS);
  assert.equal(link.parseLink('?listen=yes'), null, 'only listen=1 counts');
});

test('capture keeps the link for the assistant and removes it from the address bar, leaving other parameters alone', () => {
  const store = memory();
  const calls: string[] = [];
  const got = link.captureLink(
    { search: '?ask=Low%20stock&source=shortcut&code=abc&state=xyz', pathname: '/', hash: '#/home' },
    store,
    { replaceState: (_a: unknown, _b: string, u: string) => calls.push(u) },
    1000,
  );
  assert.deepEqual(got, { ask: 'Low stock', listen: false });
  assert.deepEqual(calls, ['/?code=abc&state=xyz#/home'], 'the sign-in parameters stay, the request is gone');
  assert.deepEqual(link.takeLink(store, 2000), { ask: 'Low stock', listen: false });
  assert.equal(link.takeLink(store, 2000), null, 'used once');
  assert.equal(store.size(), 0);
  assert.equal(link.captureLink({ search: '?x=1', pathname: '/', hash: '' }, store, { replaceState: () => assert.fail('no change to the address') }, 1), null);
});

test('a link that waited too long (sign-in took minutes), a forged time or broken storage gives nothing', () => {
  const store = memory();
  link.captureLink({ search: '?ask=hello', pathname: '/', hash: '' }, store, { replaceState: () => undefined }, 1000);
  assert.equal(link.takeLink(store, 1000 + 5 * 60_000 + 1), null);
  const forged = memory();
  forged.setItem('agro360.voice.link', JSON.stringify({ ask: 'hello', listen: false, at: 9_999_999_999_999 }));
  assert.equal(link.takeLink(forged, 1000), null);
  forged.setItem('agro360.voice.link', '{not json');
  assert.equal(link.takeLink(forged, 1000), null);
  const broken = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => undefined,
  };
  assert.equal(link.takeLink(broken, 1), null);
  assert.doesNotThrow(() => link.captureLink({ search: '?ask=hi', pathname: '/', hash: '' }, broken, { replaceState: () => undefined }, 1));
});

test('a request that changes data or the session is never sent from a link; reading and asking are', () => {
  const routes: unknown[] = [];
  const ok = (t: string) => link.autoSendOk(parseCommand(t, routes).intent);
  assert.equal(ok('low stock'), true);
  assert.equal(ok("today's sales"), true);
  assert.equal(ok('who owes me money'), true);
  assert.equal(ok('add customer Ramesh Patil mobile 9876543210'), false);
  assert.equal(ok('received 500 from Ramesh in cash'), false);
  assert.equal(ok('sign out'), false);
  assert.equal(ok('yes'), false, 'a link cannot answer a pending confirmation');
  assert.equal(ok('no'), false);
});
