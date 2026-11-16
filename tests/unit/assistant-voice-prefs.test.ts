import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const m: any = await import('../../apps/web/src/assistant-voice-prefs.js');

const V = (name: string, lang: string, localService = true) => ({ name, lang, localService });
const voices = [
  V('Net Hindi', 'hi-IN', false),
  V('Local Hindi', 'hi-IN'),
  V('US English', 'en-US'),
  V('Indian English', 'en-IN', false),
  V('Hindi generic', 'hi'),
];

test('clampRate keeps 0.7..1.4 and turns rubbish into 1', () => {
  assert.equal(m.clampRate(0.2), 0.7);
  assert.equal(m.clampRate(9), 1.4);
  assert.equal(m.clampRate('1.2'), 1.2);
  assert.equal(m.clampRate(''), 1);
  assert.equal(m.clampRate(null), 1);
  assert.equal(m.clampRate('abc'), 1);
});

test('pickVoice: exact language first, device voice before network voice, then same primary language, else null', () => {
  assert.equal((m.pickVoice(voices, 'hi-IN') as { name: string }).name, 'Local Hindi');
  assert.equal((m.pickVoice(voices, 'en-IN') as { name: string }).name, 'Indian English');
  assert.equal((m.pickVoice([V('Only US', 'en-US')], 'en-IN') as { name: string }).name, 'Only US');
  assert.equal(m.pickVoice(voices, 'mr-IN'), null);
  assert.equal(m.pickVoice([], 'hi-IN'), null);
  assert.equal(m.pickVoice(undefined, 'hi-IN'), null);
  assert.equal((m.pickVoice([V('A', 'hi_IN')], 'hi-IN') as { name: string }).name, 'A', 'an underscore tag matches');
});

test('pickVoice honours the chosen name only when it can read the language', () => {
  assert.equal((m.pickVoice(voices, 'hi-IN', 'Net Hindi') as { name: string }).name, 'Net Hindi');
  assert.equal((m.pickVoice(voices, 'hi-IN', 'US English') as { name: string }).name, 'Local Hindi');
  assert.equal((m.pickVoice(voices, 'hi-IN', 'gone') as { name: string }).name, 'Local Hindi');
});

test('voicesFor lists only the language, best first', () => {
  const names = (m.voicesFor(voices, 'hi-IN') as { name: string }[]).map((v) => v.name);
  assert.deepEqual(names, ['Local Hindi', 'Net Hindi', 'Hindi generic']);
});

test('the choice is saved and loaded; blocked or broken storage is ignored', () => {
  const mem = new Map<string, string>();
  const s = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  assert.deepEqual(m.loadVoicePrefs(s), { rate: 1, name: '' });
  m.saveVoicePrefs({ rate: 5, name: 'Local Hindi' }, s);
  assert.equal(mem.get('agro360.voice.rate'), '1.4');
  assert.equal(mem.get('agro360.voice.name'), 'Local Hindi');
  assert.deepEqual(m.loadVoicePrefs(s), { rate: 1.4, name: 'Local Hindi' });
  const bad = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.deepEqual(m.loadVoicePrefs(bad), { rate: 1, name: '' });
  assert.doesNotThrow(() => m.saveVoicePrefs({ rate: 1 }, bad));
});

test('reply length mapping', () => {
  assert.equal(m.verbosityFrom({ items: [{ key: 'verbosity', value: 'short' }] }), 'short');
  assert.equal(m.verbosityFrom({ items: [{ key: 'other', value: 'x' }] }), 'normal');
  assert.equal(m.verbosityFrom({ items: [{ key: 'verbosity', value: 'weird' }] }), 'normal');
  assert.equal(m.verbosityFrom({}), null);
  assert.equal(m.verbosityFrom(null), null);
  assert.deepEqual(m.verbosityBody('detailed'), { value: 'detailed' });
  assert.equal(m.verbosityBody('loud'), null);
});
