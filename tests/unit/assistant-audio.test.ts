import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { createVoiceState, bargeIn, unlockAudio } from '../../apps/web/src/assistant-audio.js';

function rig() {
  let t = 0;
  const frames: Array<() => void> = [];
  const seen: string[] = [];
  let cancelled = 0;
  const state = createVoiceState({
    raf: (f: () => void) => frames.push(f),
    caf: () => {
      cancelled++;
    },
    now: () => t,
    onChange: (s: string) => seen.push(s),
  });
  const step = (ms: number) => {
    t += ms;
    frames.pop()?.();
  };
  return { state, step, seen, frames, cancelled: () => cancelled };
}

test('status changes are reported once and unknown statuses are ignored', () => {
  const r = rig();
  r.state.set('listening');
  r.state.set('listening');
  r.state.set('dancing');
  assert.deepEqual(r.seen, ['listening']);
});

test('the speaking level jumps on each word, decays between words and is 0 outside speech', () => {
  const r = rig();
  r.state.bump(1);
  assert.equal(r.state.amp.value, 0, 'no level unless speaking');
  r.state.set('speaking');
  r.state.bump(1);
  const peak = r.state.amp.value;
  assert.ok(peak > 0.5 && peak <= 1);
  r.step(140);
  assert.ok(r.state.amp.value < peak * 0.5);
  for (let i = 0; i < 40; i++) r.step(60);
  assert.equal(r.state.amp.value, 0);
  r.state.bump(1);
  r.state.set('idle');
  assert.equal(r.state.amp.value, 0);
});

test('the animation loop runs only while speaking', () => {
  const r = rig();
  r.state.set('thinking');
  assert.equal(r.frames.length, 0);
  r.state.set('speaking');
  assert.equal(r.frames.length, 1);
  r.state.set('idle');
  assert.equal(r.cancelled(), 1);
});

test('settle() ends only a thinking state, never a reply that is being spoken', () => {
  const r = rig();
  r.state.set('thinking');
  r.state.settle();
  assert.equal(r.state.status, 'idle');
  r.state.set('speaking');
  r.state.settle();
  assert.equal(r.state.status, 'speaking');
});

test('barge-in stops speech, aborts the request in flight and goes back to listening', () => {
  const r = rig();
  let cancelled = 0;
  const turn = new AbortController();
  r.state.set('speaking');
  bargeIn({ synth: { cancel: () => cancelled++ }, turn, state: r.state });
  assert.equal(cancelled, 1);
  assert.equal(turn.signal.aborted, true);
  assert.equal(r.state.status, 'listening');
  assert.equal(r.state.amp.value, 0);
  bargeIn({ synth: null, turn: null, state: r.state, toListening: false }); // nothing to stop: harmless
  assert.equal(r.state.status, 'listening', 'only speaking or thinking are changed');
});

test('closing the panel returns to idle, not listening', () => {
  const r = rig();
  r.state.set('thinking');
  bargeIn({ synth: { cancel() {} }, turn: new AbortController(), state: r.state, toListening: false });
  assert.equal(r.state.status, 'idle');
});

test('unlockAudio resumes a suspended audio context and plays a silent utterance, and never throws', () => {
  const calls: string[] = [];
  class Ctx {
    state = 'suspended';
    resume() {
      calls.push('resume');
    }
  }
  class Utt {
    volume = 1;
    text: string;
    constructor(text: string) {
      this.text = text;
    }
  }
  unlockAudio({ synth: { speaking: false, speak: (u: Utt) => calls.push(`speak:${u.volume}`) }, Utterance: Utt, AudioContextCtor: Ctx });
  assert.deepEqual(calls, ['resume', 'speak:0']);
  assert.doesNotThrow(() =>
    unlockAudio({
      synth: {
        speak() {
          throw new Error('x');
        },
      },
      Utterance: Utt,
    }),
  );
});
