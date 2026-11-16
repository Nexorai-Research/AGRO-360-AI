// Hands-free voice mode (opt-in): the browser layer around voice-core.js. It owns the ONE speech recogniser of the page (so the assistant, the wake listener and the voice cart never
// run two at once), speaks replies in short pieces, and carries out the effects the pure state machine asks for. Nothing here decides what may run: a confirmed action still goes through the
// same confirmation card and the API's own checks. Honest limits (a browser, not a phone OS): it listens only while this tab is open, Chrome sends the audio to its speech service, and
// without headphones the assistant's own voice can be picked up (hence the echo guard and no listening while it speaks).
import { CONFIRM_TTL_MS, chunkSpeech, initialSession, step } from './voice-core.js';

const RESTART_MS = 350;
const MAX_QUICK_RESTARTS = 6;

/**
 * deps: Recognition (constructor or null), synth (speechSynthesis or null), SpeechUtterance, getLang(), tag(lang) -> BCP-47 tag, speechTag(text) -> tag for a reply,
 * onSubmit(text), onConfirm(yes), onState(state, info), onActivity(), now(), setTimer(fn, ms), clearTimer(id), pickVoice(tag) -> a voice or null, rate() -> speed.
 */
export function createVoiceMode(deps) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((f, ms) => setTimeout(f, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id));
  const supported = Boolean(deps.Recognition);
  let session = initialSession();
  let rec = null;
  let wanted = null; // the mode we want running
  let quick = 0;
  let restartTimer = null;
  let ticker = null;
  let speakQueue = 0;

  const emit = (info) => deps.onState?.(session.state, info ?? {});

  function stopRec() {
    wanted = null;
    clearTimer(restartTimer);
    const r = rec;
    rec = null;
    try {
      r?.abort?.();
    } catch {
      /* already stopped */
    }
  }

  function startRec(mode) {
    wanted = mode;
    if (!supported || rec) return;
    const r = new deps.Recognition();
    r.lang = deps.tag(deps.getLang());
    r.continuous = mode === 'wake';
    r.interimResults = false;
    r.maxAlternatives = 1;
    rec = r;
    r.onresult = (e) => {
      quick = 0;
      for (let i = e.resultIndex ?? 0; i < e.results.length; i++) {
        const res = e.results[i];
        if (!res.isFinal) continue;
        const text = String(res[0]?.transcript ?? '').trim();
        if (!text) continue;
        deps.onActivity?.();
        dispatch(mode === 'wake' ? { type: 'wake-heard', text } : { type: 'heard', text, lang: deps.getLang() });
      }
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') {
        // a blocked or missing microphone is final: no restart loop
        stop();
        emit({ error: e.error === 'audio-capture' ? 'No microphone was found.' : 'Microphone access was blocked. Allow it in the browser address bar.' });
      } else if (e.error === 'network') {
        stop();
        emit({ error: 'Voice input needs an internet connection.' });
      }
    };
    r.onend = () => {
      if (rec !== r) return; // replaced or stopped on purpose
      rec = null;
      if (!wanted || session.state === 'off') return;
      // Chrome ends a session after silence: start again after a short pause, with a cap so a failing engine cannot spin
      quick += 1;
      if (quick > MAX_QUICK_RESTARTS) {
        stop();
        emit({ error: 'Voice input keeps stopping, so hands-free mode was switched off.' });
        return;
      }
      restartTimer = setTimer(() => startRec(wanted), RESTART_MS * quick);
    };
    try {
      r.start();
    } catch {
      rec = null;
    }
  }

  function speak(text, then) {
    const parts = chunkSpeech(text);
    if (!deps.synth || !parts.length) return void then?.();
    deps.synth.cancel();
    speakQueue += 1;
    const mine = speakQueue;
    const tag = deps.speechTag?.(text) ?? 'en-IN';
    let voice = null;
    let rate = 1;
    try {
      voice = deps.pickVoice?.(tag) ?? null; // the person's chosen voice (read again each time: browsers load their voices late)
      rate = deps.rate?.() ?? 1;
    } catch {
      /* the default voice and speed */
    }
    parts.forEach((p, i) => {
      const u = new deps.SpeechUtterance(p);
      u.lang = tag;
      if (voice) u.voice = voice;
      u.rate = rate;
      const last = i === parts.length - 1;
      u.onend = () => {
        if (last && mine === speakQueue) then?.();
      };
      u.onerror = () => {
        if (last && mine === speakQueue) then?.();
      };
      deps.synth.speak(u);
    });
  }

  function run(effects) {
    // the microphone is closed while the assistant speaks (its own voice is not input); it opens again after a short cooldown
    const talk = effects.find((x) => x.startsWith('say:'));
    const wantListen = effects.includes('listen');
    for (const ef of effects) {
      if (ef === 'listen-wake') startRec('wake');
      else if (ef === 'stop-listen') stopRec();
      else if (ef === 'cancel-speech') {
        speakQueue += 1;
        deps.synth?.cancel();
      } else if (ef.startsWith('send:')) deps.onSubmit(ef.slice(5));
      else if (ef === 'confirm-run') deps.onConfirm(true);
      else if (ef === 'confirm-cancel') deps.onConfirm(false);
    }
    if (talk && talk.length > 4) {
      stopRec();
      speak(talk.slice(4), () => {
        setTimer(() => {
          if (session.state === 'confirming') dispatch({ type: 'asked' });
          if (session.state === 'speaking') dispatch({ type: 'spoken-done' });
          else if (wantListen && session.state !== 'off') startRec('turn');
        }, 300);
      });
    } else if (wantListen) startRec('turn');
  }

  function dispatch(e) {
    const r = step(session, e, now());
    session = r.session;
    run(r.effects);
    emit();
  }

  function start() {
    if (!supported || session.state !== 'off') return false;
    session = initialSession();
    quick = 0;
    dispatch({ type: 'start' });
    ticker = setTimer(function tick() {
      dispatch({ type: 'tick' });
      if (session.state !== 'off') ticker = setTimer(tick, 1000);
    }, 1000);
    return true;
  }
  function stop() {
    clearTimer(ticker);
    if (session.state === 'off') return;
    dispatch({ type: 'stop' });
    stopRec();
  }

  return {
    supported,
    start,
    stop,
    state: () => session.state,
    /** Tell the mode what the assistant answered; `confirm` = a confirmation card is waiting for a spoken yes/no. */
    reply: (spoken, confirm = false) => {
      if (session.state !== 'off') dispatch({ type: 'reply', spoken, needsConfirm: confirm ? { at: now() } : undefined });
    },
    /** Barge-in by hand (mic button or key): speech stops at once and the mic opens. */
    bargeIn: () => {
      if (session.state === 'speaking') dispatch({ type: 'barge-in' });
    },
    confirmTtlMs: CONFIRM_TTL_MS,
  };
}
