import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser modules without types
import { keepTurns } from '../../apps/web/src/assistant-memory.js';
// @ts-expect-error plain browser modules without types
import { findScreens } from '../../apps/web/src/assistant-help.js';
// @ts-expect-error plain browser modules without types
import { readiness, permissionNotice, browserFacts, permissionState } from '../../apps/web/src/assistant-env.js';
// @ts-expect-error plain browser modules without types
import { createCycleTimer } from '../../apps/web/src/assistant-audio.js';

type M = { role: string; content: unknown };
const turn = (n: number): M[] => [
  { role: 'user', content: `q${n}` },
  { role: 'assistant', content: [{ type: 'tool_use', id: `t${n}`, name: 'get', input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'x' }] },
  { role: 'assistant', content: [{ type: 'text', text: `a${n}` }] },
];

test('memory keeps the last 8 whole turns and never starts on a tool result', () => {
  const h: M[] = [];
  for (let i = 1; i <= 12; i++) h.push(...turn(i));
  const kept = keepTurns(h) as M[];
  assert.equal(kept.length, 8 * 4);
  assert.equal(kept[0]?.content, 'q5');
  assert.equal(typeof kept[0]?.content, 'string');
  assert.equal(h.length, 48, 'input is not changed');
  assert.equal(keepTurns(h.slice(0, 12)).length, 12, 'fewer than 8 turns: all kept');
  assert.deepEqual(keepTurns([]), []);
});

const routes = [
  { path: 'home', label: 'Home', group: 'General' },
  { path: 'inventory', label: 'Inventory', group: 'Stock' },
  { path: 'collections', label: 'Collections', group: 'Sales' },
  { path: 'purchase', label: 'Purchase', group: 'Buying' },
  { path: 'customers', label: 'Customers', group: 'Sales' },
];

test('find_screen matches names and everyday words, only among the screens given', () => {
  assert.equal(findScreens(routes, 'where do I see stock')[0].path, 'inventory');
  assert.equal(findScreens(routes, 'udhaar list')[0].path, 'collections');
  assert.equal(findScreens(routes, 'supplier')[0].path, 'purchase');
  assert.deepEqual(findScreens(routes, 'payroll'), [], 'nothing invented');
  assert.deepEqual(findScreens(routes, ''), []);
  assert.ok(findScreens(routes, 'customers sales').length <= 5);
  assert.deepEqual(findScreens([{ path: 'home', label: 'Home' }], 'stock'), [], 'a screen the person cannot open is never suggested');
});

test('readiness: https first, then voice and camera notices, nothing when all is available', () => {
  const ok = { secure: true, speechInput: true, speechOutput: true, mic: true, camera: true };
  assert.deepEqual(readiness(ok), []);
  assert.deepEqual(
    readiness({ ...ok, secure: false }).map((n: { id: string }) => n.id),
    ['https'],
  );
  assert.deepEqual(
    readiness({ ...ok, speechInput: false, camera: false }).map((n: { id: string }) => n.id),
    ['stt', 'camera'],
  );
});

test('permission notices only for a refused permission, and the browser facts are read safely', async () => {
  assert.equal(permissionNotice('camera', 'granted'), null);
  assert.equal(permissionNotice('microphone', 'prompt'), null);
  assert.match(permissionNotice('camera', 'denied') ?? '', /camera is blocked/i);
  assert.match(permissionNotice('microphone', 'denied') ?? '', /microphone is blocked/i);
  assert.equal(await permissionState({ permissions: { query: async () => ({ state: 'denied' }) } }, 'camera'), 'denied');
  assert.equal(await permissionState({}, 'camera'), 'unknown');
  const f = browserFacts({ isSecureContext: true, navigator: { mediaDevices: { getUserMedia() {} } }, speechSynthesis: {} });
  assert.deepEqual(f, { secure: true, speechInput: false, speechOutput: true, mic: true, camera: true });
});

test('cycle timer measures heard -> speaking, keeps a median, and ignores a cancelled cycle', () => {
  let t = 0;
  const c = createCycleTimer({ now: () => t });
  assert.equal(c.speaking(), null);
  c.heard();
  t = 1800;
  assert.equal(c.speaking(), 1800);
  c.heard();
  t = 2000;
  c.cancel();
  assert.equal(c.speaking(), null);
  for (const ms of [900, 3000, 2100]) {
    c.heard();
    t += ms;
    c.speaking();
  }
  assert.equal(c.last, 2100);
  assert.equal(c.median, 2100);
});
