// The assistant's voice state, shared with whatever draws it (the 3D orb in phase 3): what it is doing (idle, listening, thinking, speaking, error) and how loud it is
// speaking (0 to 1). The loudness lives in a plain mutable object, not in state that triggers a repaint, so a 60 fps animation can read it for free.
//
// The browser's built-in speech (speechSynthesis) cannot be tapped for real audio levels, so while it speaks the level is a smooth envelope: each spoken word bumps it up and
// it decays between words. (A server-made voice played through an AnalyserNode can feed `amp.value` with true levels later.) The animation loop runs ONLY while speaking, so an
// idle assistant costs nothing.

/** Times one voice cycle: the person finished speaking ('heard') -> the reply starts being spoken ('speaking'). The target is under 2.5 s. */
export function createCycleTimer({ now = () => performance.now() } = {}) {
  let t0 = null;
  const done = [];
  return {
    heard() {
      t0 = now();
    },
    speaking() {
      if (t0 === null) return null;
      const ms = Math.round(now() - t0);
      t0 = null;
      done.push(ms);
      if (done.length > 20) done.shift();
      return ms;
    },
    /** drop a pending measurement (the person interrupted, or the reply was not spoken) */
    cancel() {
      t0 = null;
    },
    get last() {
      return done.at(-1) ?? null;
    },
    /** the median of the last measurements, or null */
    get median() {
      if (!done.length) return null;
      const s = [...done].sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)];
    },
  };
}

export const STATUSES = ['idle', 'listening', 'thinking', 'speaking', 'error'];
const DECAY_MS = 140; // time for the level to fall to about a third
const HOLD_MAX = 0.9;

export function createVoiceState({
  raf = (f) => requestAnimationFrame(f),
  caf = (id) => cancelAnimationFrame(id),
  now = () => performance.now(),
  onChange = () => {},
} = {}) {
  const amp = { value: 0 };
  let status = 'idle';
  let frame = 0;
  let last = 0;

  const tick = () => {
    const t = now();
    amp.value *= Math.exp(-(t - last) / DECAY_MS);
    if (amp.value < 0.01) amp.value = 0;
    last = t;
    frame = raf(tick);
  };
  const stopLoop = () => {
    if (frame) caf(frame);
    frame = 0;
    amp.value = 0;
  };
  const set = (next) => {
    if (!STATUSES.includes(next) || next === status) return;
    if (status === 'speaking') stopLoop();
    status = next;
    if (next === 'speaking') {
      last = now();
      frame = raf(tick);
    }
    onChange(status);
  };
  return {
    amp,
    get status() {
      return status;
    },
    set,
    /** a word was spoken: push the level up (strength 0 to 1) */
    bump(strength = 1) {
      if (status === 'speaking') amp.value = Math.min(1, Math.max(amp.value, 0.35 + HOLD_MAX * 0.65 * Math.max(0, Math.min(1, strength))));
    },
    /** back to idle, but only if the assistant is still just "thinking" (a reply that has already started speaking is left alone) */
    settle() {
      if (status === 'thinking') set('idle');
    },
  };
}

/** One shared timer for the page; the last cycle is also shown as data-assistant-cycle-ms on <html> so it can be read in the browser. */
export const cycleTimer = createCycleTimer();

/** One shared instance for the page. */
export const voiceState = createVoiceState({
  onChange(status) {
    document.documentElement.dataset.assistant = status;
    document.dispatchEvent(new CustomEvent('agro360:assistant-status', { detail: { status } }));
  },
});

/** Barge-in: stop speech, abandon the request in flight, and go back to listening. Pure so it can be tested: every dependency is passed in. */
export function bargeIn({ synth, turn, state, toListening = true }) {
  synth?.cancel();
  if (turn && !turn.signal.aborted) turn.abort();
  if (state.status === 'speaking' || state.status === 'thinking') state.set(toListening ? 'listening' : 'idle');
}

/** iOS and other mobile browsers keep audio locked until a tap: call this inside the mic button's click handler. */
export function unlockAudio({ synth, Utterance, AudioContextCtor } = {}) {
  try {
    if (AudioContextCtor) {
      unlockAudio.ctx ??= new AudioContextCtor();
      if (unlockAudio.ctx.state === 'suspended') unlockAudio.ctx.resume();
    }
    if (synth && Utterance && !synth.speaking) {
      const u = new Utterance('');
      u.volume = 0;
      synth.speak(u);
    }
  } catch {
    // an unlock that fails just leaves audio as it was
  }
}
