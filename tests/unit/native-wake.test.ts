import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { createNativeWake, nativeWakePlugin } from '../../apps/web/src/native-wake.js';

type Fn = (e?: unknown) => void;

function rig(opts: { listen?: () => Promise<{ text: string }>; start?: () => Promise<unknown> } = {}) {
  const calls: string[] = [];
  const listeners = new Map<string, Fn>();
  const plugin = {
    start: opts.start ?? (async () => void calls.push('start')),
    stop: async () => void calls.push('stop'),
    resume: async () => void calls.push('resume'),
    cancelListen: async () => void calls.push('cancel'),
    status: async () => ({ state: 'listening' }),
    listen: opts.listen ?? (async () => ({ text: 'show low stock' })),
    addListener: async (name: string, fn: Fn) => {
      listeners.set(name, fn);
      return { remove: async () => void listeners.delete(name) };
    },
  };
  const timers: Array<() => void> = [];
  const seen = { wake: 0, texts: [] as string[], partial: [] as string[], states: [] as string[], errors: [] as string[] };
  const nw = createNativeWake({
    plugin,
    getTag: () => 'hi-IN',
    onWake: () => void seen.wake++,
    onPartial: (t: string) => void seen.partial.push(t),
    onText: (t: string) => void seen.texts.push(t),
    onState: (s: string, info?: { error?: string }) => {
      seen.states.push(s);
      if (info?.error) seen.errors.push(info.error);
    },
    setTimer: (f: () => void) => (timers.push(f), timers.length),
    clearTimer: () => {},
  });
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return { nw, plugin, calls, listeners, timers, seen, flush };
}

test('without the plugin (a plain browser) there is no native wake', () => {
  assert.equal(createNativeWake({ plugin: undefined }), null);
  assert.equal(nativeWakePlugin({ Capacitor: { isNativePlatform: () => false, Plugins: { AgroWake: {} } } }), null);
  assert.ok(nativeWakePlugin({ Capacitor: { isNativePlatform: () => true, Plugins: { AgroWake: { start() {} } } } }));
});

test('start() switches the service on and reports waiting', async () => {
  const r = rig();
  await r.nw.start();
  assert.deepEqual(r.calls, ['start']);
  assert.ok(r.listeners.has('wake') && r.listeners.has('speech'));
  assert.equal(r.seen.states.at(-1), 'waiting');
  assert.equal(r.nw.isOn(), true);
});

test('a wake takes one request, hands the text to the assistant, then resumes after a pause', async () => {
  const r = rig();
  await r.nw.start();
  r.listeners.get('wake')!();
  await r.flush();
  assert.equal(r.seen.wake, 1);
  assert.deepEqual(r.seen.texts, ['show low stock']);
  assert.equal(r.calls.includes('resume'), false, 'not resumed before the pause');
  r.timers.at(-1)!();
  await r.flush();
  assert.ok(r.calls.includes('resume'));
  assert.equal(r.seen.states.at(-1), 'waiting');
});

test('partial speech is shown, an empty or failed listen sends nothing and still resumes', async () => {
  const r = rig({ listen: async () => Promise.reject(Object.assign(new Error('x'), { code: 'no-speech' })) });
  await r.nw.start();
  r.listeners.get('speech')!({ text: 'sho' });
  assert.deepEqual(r.seen.partial, ['sho']);
  r.listeners.get('wake')!();
  await r.flush();
  assert.deepEqual(r.seen.texts, []);
  assert.deepEqual(r.seen.errors, ['no-speech']);
  assert.equal(r.timers.length, 1, 'resume is scheduled');
});

test('a second wake while one is being handled is ignored', async () => {
  let release: (v: { text: string }) => void = () => {};
  const r = rig({ listen: () => new Promise((res) => (release = res)) });
  await r.nw.start();
  r.listeners.get('wake')!();
  r.listeners.get('wake')!();
  await r.flush();
  assert.equal(r.seen.wake, 1);
  release({ text: 'hello' });
  await r.flush();
  assert.deepEqual(r.seen.texts, ['hello']);
});

test('stop() cancels listening, stops the service and nothing resumes afterwards', async () => {
  const r = rig();
  await r.nw.start();
  r.listeners.get('wake')!();
  await r.flush();
  await r.nw.stop();
  assert.ok(r.calls.includes('cancel') && r.calls.includes('stop'));
  const resumedBefore = r.calls.filter((c) => c === 'resume').length;
  r.timers.at(-1)?.();
  await r.flush();
  assert.equal(r.calls.filter((c) => c === 'resume').length, resumedBefore);
  assert.equal(r.nw.isOn(), false);
  assert.equal(r.seen.states.at(-1), 'off');
});

test('a refused start (no microphone permission) reports the code and stays off', async () => {
  const r = rig({ start: async () => Promise.reject(Object.assign(new Error('permission-denied'), { code: 'permission-denied' })) });
  await assert.rejects(r.nw.start());
  assert.equal(r.nw.isOn(), false);
  assert.deepEqual(r.seen.errors, ['permission-denied']);
});

test('dispose() removes the listeners of this mount and ignores later wakes', async () => {
  const r = rig();
  await r.nw.start();
  const wake = r.listeners.get('wake')!;
  r.nw.dispose();
  await r.flush();
  assert.equal(r.listeners.size, 0);
  wake();
  await r.flush();
  assert.equal(r.seen.wake, 0);
});

test('the wake phrase heard by the recogniser is not part of the request', async () => {
  const r = rig({ listen: async () => ({ text: 'hey agro how many customers do I have' }) });
  await r.nw.start();
  r.listeners.get('wake')!();
  await r.flush();
  assert.deepEqual(r.seen.texts, ['how many customers do i have']);
});

test('only the wake phrase heard: listens once more and sends the real request', async () => {
  const heard = ['hey agro', 'show low stock'];
  let n = 0;
  const r = rig({ listen: async () => ({ text: heard[n++] ?? '' }) });
  await r.nw.start();
  r.listeners.get('wake')!();
  await r.flush();
  assert.equal(n, 2);
  assert.deepEqual(r.seen.texts, ['show low stock']);
});

test('the phrase alone twice sends nothing and reports no-speech', async () => {
  const r = rig({ listen: async () => ({ text: 'hey agro' }) });
  await r.nw.start();
  r.listeners.get('wake')!();
  await r.flush();
  assert.deepEqual(r.seen.texts, []);
  assert.ok(r.seen.errors.includes('no-speech'));
});
