import { test } from 'node:test';
import assert from 'node:assert/strict';

// the app's settings read the page address when they load
(globalThis as any).location ??= { origin: 'http://localhost' };
const file = 'platform-ui.js';
const { sheetsOn, shopLook, uiStyle } = await import(`../../apps/web/src/${file}`);

test('the platform console opens in the soft design unless nature was chosen', () => {
  assert.equal(uiStyle(null), 'soft');
  assert.equal(uiStyle('anything'), 'soft');
  assert.equal(uiStyle('nature'), 'nature');
});

test('one design sheet at a time on the console; a franchise always has the application theme', () => {
  assert.deepEqual(sheetsOn(true, 'soft'), { nature: false, soft: true });
  assert.deepEqual(sheetsOn(true, 'nature'), { nature: true, soft: false });
  assert.deepEqual(sheetsOn(false, 'soft'), { nature: true, soft: false });
});

test('a franchise person keeps the green look unless the blue one was chosen', () => {
  assert.equal(shopLook(null), 'green');
  assert.equal(shopLook('green'), 'green');
  assert.equal(shopLook('blue'), 'blue');
});
