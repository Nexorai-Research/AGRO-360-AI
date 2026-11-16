// Browser speech capture for the voice cart (UC-265): the same Web Speech API and language tags as the assistant's mic (assistant.js, SPEECH_TAG from assistant-nlu.js). Only the recognised TEXT is used;
// no audio is recorded or sent anywhere by this app. Returns null when the browser has no speech recognition so the screen can fall back to typing.
import { SPEECH_TAG } from './assistant-nlu.js';

export const VOICE_LANGS = [
  ['en', 'English'],
  ['hi', 'Hindi'],
  ['mr', 'Marathi'],
];

export const speechSupported = () => Boolean(window.SpeechRecognition ?? window.webkitSpeechRecognition);

/** Same wording as the assistant's mic for the same errors. */
export const speechError = (code) =>
  ({
    'not-allowed': 'Microphone access was blocked. Allow it in the browser address bar, or type the order instead.',
    'service-not-allowed': 'Microphone access was blocked. Allow it in the browser address bar, or type the order instead.',
    'no-speech': 'I did not hear anything. Try again.',
    'audio-capture': 'No microphone was found. Type the order instead.',
    network: 'Voice input needs an internet connection.',
  })[code] ?? `Voice input stopped (${code}).`;

/** Starts listening once. `on.text(final)`, `on.interim(text)`, `on.error(message)`, `on.end()`. Returns {stop} or null when unsupported. */
export function captureSpeech(lang, on) {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
  if (!Recognition) return null;
  window.dispatchEvent(new Event('agro360:mic-request')); // only one recogniser may run on a page: the assistant hands the microphone over
  const rec = new Recognition();
  rec.lang = SPEECH_TAG[lang] ?? 'en-IN';
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.onresult = (e) => {
    let fin = '';
    let interim = '';
    for (let i = 0; i < e.results.length; i++) {
      if (e.results[i].isFinal) fin += e.results[i][0].transcript;
      else interim += e.results[i][0].transcript;
    }
    if (fin) on.text(fin.trim());
    else on.interim?.(interim.trim());
  };
  rec.onerror = (e) => on.error?.(speechError(e.error));
  rec.onend = () => on.end?.();
  try {
    rec.start();
  } catch {
    on.error?.('Voice input could not start. Type the order instead.');
    return null;
  }
  return { stop: () => rec.stop() };
}
