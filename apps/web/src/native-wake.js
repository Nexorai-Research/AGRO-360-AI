// Android shell only: connects the native "Hey Agro" wake word (AgroWake plugin, apps/mobile) to the assistant.
// Flow: start() -> the plugin listens in a foreground service -> 'wake' -> the plugin has released the microphone -> listen() takes ONE spoken request ->
// onText(text) hands it to the assistant (the same submit path as typing, so the confirmation card and the API's own checks still decide everything)
// -> after a short pause resume() waits for the next "Hey Agro". Nothing here executes a business action.
// A plain browser has no AgroWake plugin: createNativeWake returns null and nothing changes.

import { matchWake } from './voice-core.js';

const RESUME_MS = 1500; // a pause before listening for the next wake word, so the reply's first words are not heard as a new wake

/**
 * deps: plugin (window.Capacitor.Plugins.AgroWake), getTag() -> BCP-47 tag for the person's language,
 * onWake(), onPartial(text), onText(text), onState(state, info), setTimer(fn, ms), clearTimer(id).
 */
export function createNativeWake(deps) {
  const plugin = deps.plugin;
  if (!plugin?.start || !plugin?.listen) return null;
  const setTimer = deps.setTimer ?? ((f, ms) => setTimeout(f, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id));
  let wanted = false; // the person switched it on
  let busy = false; // a wake is being handled
  let resumeTimer = null;
  let handles = [];
  let gone = false;

  const emit = (state, info) => deps.onState?.(state, info ?? {});

  async function resumeSoon() {
    clearTimer(resumeTimer);
    if (!wanted || gone) return;
    resumeTimer = setTimer(async () => {
      if (!wanted || gone) return;
      try {
        await plugin.resume();
        emit('waiting');
      } catch (e) {
        emit('error', { error: String(e?.code ?? e?.message ?? 'resume-failed') });
      }
    }, RESUME_MS);
  }

  async function onWake() {
    if (!wanted || busy || gone) return;
    busy = true;
    deps.onWake?.();
    emit('listening');
    try {
      // The recogniser starts a moment after the wake word, so it often hears the wake phrase itself ("hey agro show stock"): that part is not the request.
      // If nothing but the phrase was heard, the person is probably still forming the request: listen once more.
      let text = '';
      for (let attempt = 0; attempt < 2 && !text && wanted && !gone; attempt++) {
        const r = await plugin.listen({ lang: deps.getTag?.() ?? 'en-IN' });
        const heard = String(r?.text ?? '').trim();
        const m = matchWake(heard);
        text = (m.hit ? m.rest : heard).trim();
        if (!text && attempt === 0) emit('listening');
      }
      if (text && wanted && !gone) deps.onText?.(text);
      else emit('error', { error: 'no-speech' });
    } catch (e) {
      const code = String(e?.code ?? e?.message ?? 'speech-failed');
      emit('error', { error: code });
    } finally {
      busy = false;
      resumeSoon();
    }
  }

  async function start() {
    if (gone) return;
    wanted = true;
    if (!handles.length) {
      handles.push(await plugin.addListener('wake', () => void onWake()));
      handles.push(await plugin.addListener('speech', (e) => e?.text && deps.onPartial?.(String(e.text))));
    }
    try {
      await plugin.start();
      emit('waiting');
    } catch (e) {
      wanted = false;
      emit('off', { error: String(e?.code ?? e?.message ?? 'start-failed') });
      throw e;
    }
  }

  async function stop() {
    wanted = false;
    clearTimer(resumeTimer);
    try {
      await plugin.cancelListen?.();
    } catch {
      /* nothing was listening */
    }
    try {
      await plugin.stop();
    } finally {
      emit('off');
    }
  }

  /** Removes the listeners of this mount (an assistant repaint mounts a new one). The foreground service keeps running only if the person left it on. */
  function dispose() {
    gone = true;
    clearTimer(resumeTimer);
    for (const hd of handles) hd?.remove?.();
    handles = [];
  }

  return {
    available: true,
    start,
    stop,
    dispose,
    isOn: () => wanted,
    status: () => plugin.status?.(),
  };
}

/** The plugin of this page, or null (plain browser, or a build without the native wake word). */
export function nativeWakePlugin(win = globalThis) {
  try {
    return win.Capacitor?.isNativePlatform?.() === true ? (win.Capacitor.Plugins?.AgroWake ?? null) : null;
  } catch {
    return null;
  }
}
